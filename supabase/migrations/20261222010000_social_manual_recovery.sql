-- Interrupted manual social sends are terminal, never a retry queue.
-- Apply before the matching dashboard release. No provider calls or data resets.
BEGIN;
ALTER TABLE public.social_messages
 ADD COLUMN delivery_reviewed_at timestamptz,
 ADD COLUMN delivery_reviewed_by uuid,
 ADD CONSTRAINT social_delivery_reviewer_tenant_fk FOREIGN KEY(company_id,delivery_reviewed_by)
  REFERENCES public.broker_accounts(company_id,id),
 ADD CONSTRAINT social_delivery_review_pair CHECK(
  (delivery_reviewed_at IS NULL AND delivery_reviewed_by IS NULL)
  OR (delivery_reviewed_at IS NOT NULL AND delivery_reviewed_by IS NOT NULL
   AND direction='outgoing' AND source IN ('human','workflow')));
CREATE INDEX social_manual_stale ON public.social_messages(updated_at,id)
 WHERE direction='outgoing' AND source IN ('human','workflow') AND status IN ('pending','sending');
CREATE INDEX social_manual_unresolved ON public.social_messages(company_id,thread_id,status)
 WHERE direction='outgoing' AND source IN ('human','workflow')
  AND (status IN ('pending','sending') OR (status='unknown' AND delivery_reviewed_at IS NULL));

-- All send entry points serialize on the thread. Only the internal batch helper
-- may exclude pending siblings from its own, already authorized batch.
CREATE OR REPLACE FUNCTION public.enqueue_social_message_in_batch(p_company_id uuid,p_thread_id uuid,p_actor_id uuid,p_key text,p_content text,p_media jsonb,p_source text,p_reply_to uuid,p_batch_key text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET lock_timeout='3s' AS $$
DECLARE t public.social_threads%ROWTYPE; m public.social_messages%ROWTYPE; actor public.broker_accounts%ROWTYPE; mid uuid;
BEGIN
 SELECT * INTO t FROM public.social_threads WHERE company_id=p_company_id AND id=p_thread_id FOR UPDATE;
 IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM public.social_accounts a WHERE a.id=t.account_id AND a.company_id=p_company_id AND public.social_account_is_ready(a)) THEN RAISE EXCEPTION 'social_connection_unavailable'; END IF;
 IF p_source='ai' THEN
  IF p_actor_id IS NOT NULL OR t.mode<>'automatic' OR p_reply_to IS NULL OR t.last_inbound_message_id IS DISTINCT FROM p_reply_to THEN RAISE EXCEPTION 'social_handoff'; END IF;
  IF EXISTS(SELECT 1 FROM public.crm_evolution_workspaces WHERE company_id=p_company_id AND document#>>'{settings,ai,automaticMode}'='human') THEN RAISE EXCEPTION 'social_handoff'; END IF;
 ELSE
  SELECT * INTO actor FROM public.broker_accounts WHERE company_id=p_company_id AND id=p_actor_id AND active;
  IF NOT FOUND OR t.assigned_broker_id IS DISTINCT FROM p_actor_id OR t.mode='automatic' OR p_source NOT IN ('human','workflow') THEN RAISE EXCEPTION 'social_claim_required'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.leads WHERE company_id=p_company_id AND id=t.lead_id AND (actor.role='owner' OR nullif(btrim(assigned_to),'') IS NULL OR assigned_to=actor.name)) THEN RAISE EXCEPTION 'social_forbidden'; END IF;
 END IF;
 SELECT * INTO m FROM public.social_messages WHERE company_id=p_company_id AND request_key=p_key;
 IF FOUND THEN
  IF m.thread_id<>t.id OR m.content IS DISTINCT FROM p_content OR m.media_urls IS DISTINCT FROM p_media OR m.source IS DISTINCT FROM p_source OR m.actor_id IS DISTINCT FROM p_actor_id THEN RAISE EXCEPTION 'social_idempotency_conflict'; END IF;
  RETURN m.id;
 END IF;
 IF p_batch_key IS NOT NULL AND (p_key IS NULL OR NOT EXISTS(
  SELECT 1 FROM generate_series(0,5) part WHERE p_key=p_batch_key||':'||part::text)) THEN RAISE EXCEPTION 'social_invalid'; END IF;
 IF EXISTS(SELECT 1 FROM public.social_messages WHERE company_id=p_company_id AND thread_id=t.id
  AND direction='outgoing' AND source IN ('human','workflow') AND status='unknown' AND delivery_reviewed_at IS NULL)
 THEN RAISE EXCEPTION 'social_delivery_review_required'; END IF;
 IF EXISTS(SELECT 1 FROM public.social_messages WHERE company_id=p_company_id AND thread_id=t.id
  AND direction='outgoing' AND source IN ('human','workflow') AND (status='sending'
   OR (status='pending' AND (p_batch_key IS NULL OR batch_key IS DISTINCT FROM p_batch_key))))
 THEN RAISE EXCEPTION 'social_delivery_pending'; END IF;
 IF p_key IS NULL OR length(p_key) NOT BETWEEN 1 AND 255 OR p_content IS NULL OR length(p_content)>2000 OR jsonb_typeof(p_media)<>'array' OR jsonb_array_length(p_media)>1 OR (btrim(p_content)='' AND jsonb_array_length(p_media)=0) OR (btrim(p_content)<>'' AND jsonb_array_length(p_media)>0) THEN RAISE EXCEPTION 'social_invalid'; END IF;
 IF t.last_inbound_at IS NULL OR t.last_inbound_at<now()-interval '24 hours' THEN RAISE EXCEPTION 'social_window_closed'; END IF;
 IF (SELECT count(*) FROM public.social_messages WHERE thread_id=t.id AND direction='outgoing' AND created_at>now()-interval '1 minute')>=20 THEN RAISE EXCEPTION 'social_rate_limited'; END IF;
 INSERT INTO public.social_messages(company_id,thread_id,direction,content,media_urls,media_type,request_key,status,source,actor_id,reply_to_id)
 VALUES(p_company_id,t.id,'outgoing',p_content,p_media,CASE WHEN jsonb_array_length(p_media)>0 THEN 'image' ELSE NULL END,p_key,'pending',p_source,p_actor_id,p_reply_to) RETURNING id INTO mid;
 RETURN mid;
END $$;

CREATE OR REPLACE FUNCTION public.enqueue_social_message(p_company_id uuid,p_thread_id uuid,p_actor_id uuid,p_key text,p_content text,p_media jsonb,p_source text,p_reply_to uuid)
RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT public.enqueue_social_message_in_batch(p_company_id,p_thread_id,p_actor_id,p_key,p_content,p_media,p_source,p_reply_to,NULL);
$$;

CREATE OR REPLACE FUNCTION public.enqueue_social_batch(p_company_id uuid,p_thread_id uuid,p_actor_id uuid,p_key text,p_parts jsonb,p_source text,p_reply_to uuid)
RETURNS uuid[] LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET lock_timeout='3s' AS $$
DECLARE old_parts jsonb; ids uuid[]; part jsonb; mid uuid; index integer:=0;
BEGIN
 IF p_key IS NULL OR length(p_key) NOT BETWEEN 1 AND 240 OR jsonb_typeof(p_parts)<>'array' OR jsonb_array_length(p_parts) NOT BETWEEN 1 AND 6 THEN RAISE EXCEPTION 'social_invalid'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('social-batch:'||p_company_id::text||':'||p_key,0));
 SELECT jsonb_agg(jsonb_build_object('content',content,'media',media_urls) ORDER BY request_key),array_agg(id ORDER BY request_key) INTO old_parts,ids FROM public.social_messages WHERE company_id=p_company_id AND batch_key=p_key;
 IF old_parts IS NOT NULL THEN
  IF old_parts IS DISTINCT FROM p_parts OR EXISTS(SELECT 1 FROM public.social_messages WHERE company_id=p_company_id AND batch_key=p_key AND (thread_id<>p_thread_id OR source IS DISTINCT FROM p_source OR actor_id IS DISTINCT FROM p_actor_id)) THEN RAISE EXCEPTION 'social_idempotency_conflict'; END IF;
  -- Replay still requires the current portfolio/attendance permission.
  PERFORM public.enqueue_social_message(p_company_id,p_thread_id,p_actor_id,p_key||':0',p_parts->0->>'content',p_parts->0->'media',p_source,p_reply_to);
  RETURN ids;
 END IF;
 ids:='{}'::uuid[];
 FOR part IN SELECT value FROM jsonb_array_elements(p_parts) LOOP
  mid:=public.enqueue_social_message_in_batch(p_company_id,p_thread_id,p_actor_id,p_key||':'||index::text,part->>'content',part->'media',p_source,p_reply_to,p_key);
  UPDATE public.social_messages SET batch_key=p_key WHERE id=mid;
  ids:=array_append(ids,mid); index:=index+1;
 END LOOP;
 RETURN ids;
END $$;

CREATE OR REPLACE FUNCTION public.claim_social_message(p_company_id uuid,p_message_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET lock_timeout='3s' AS $$
DECLARE t public.social_threads%ROWTYPE; m public.social_messages%ROWTYPE;
BEGIN
 PERFORM 1 FROM public.social_accounts a WHERE a.company_id=p_company_id AND a.id=(
  SELECT thread.account_id FROM public.social_threads thread JOIN public.social_messages message ON message.company_id=thread.company_id AND message.thread_id=thread.id WHERE message.company_id=p_company_id AND message.id=p_message_id
 ) FOR SHARE;
 SELECT * INTO t FROM public.social_threads WHERE company_id=p_company_id AND id=(SELECT thread_id FROM public.social_messages WHERE company_id=p_company_id AND id=p_message_id) FOR UPDATE;
 SELECT * INTO m FROM public.social_messages WHERE company_id=p_company_id AND id=p_message_id FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF m.status='sending' AND m.updated_at<=now()-interval '2 minutes' THEN
  UPDATE public.social_messages SET status='unknown',error_code='dispatch_interrupted',error_message='O envio pode ter ocorrido. Confira no canal e registre a conferência antes de preparar outro envio.',updated_at=clock_timestamp() WHERE company_id=p_company_id AND id=m.id;
  IF m.source IN ('human','workflow') AND m.batch_key IS NOT NULL THEN
   UPDATE public.social_messages SET status='failed',error_code='manual_interrupted',error_message='Esta parte não foi enviada porque o envio anterior foi interrompido.',updated_at=clock_timestamp()
    WHERE company_id=p_company_id AND thread_id=t.id AND batch_key=m.batch_key AND direction='outgoing' AND source IN ('human','workflow') AND status='pending';
  END IF;
  RETURN NULL;
 END IF;
 IF m.status<>'pending' THEN RETURN NULL; END IF;
 IF m.source IN ('human','workflow') AND m.updated_at<=clock_timestamp()-interval '2 minutes' THEN
  UPDATE public.social_messages SET status='failed',error_code='manual_interrupted',error_message='Esta parte não foi enviada porque o tempo do envio manual terminou. Prepare outro envio se necessário.',updated_at=clock_timestamp()
   WHERE company_id=p_company_id AND thread_id=t.id AND direction='outgoing' AND source IN ('human','workflow') AND status='pending'
    AND (id=m.id OR (m.batch_key IS NOT NULL AND batch_key=m.batch_key));
  RETURN NULL;
 END IF;
 -- This applies to AI too: changing mode cannot bypass an uncertain manual send.
 IF EXISTS(SELECT 1 FROM public.social_messages other WHERE other.company_id=p_company_id AND other.thread_id=t.id AND other.id<>m.id
  AND other.direction='outgoing' AND other.source IN ('human','workflow')
  AND (other.status='sending' OR (other.status='unknown' AND other.delivery_reviewed_at IS NULL)
   OR (m.batch_key IS NOT NULL AND other.batch_key=m.batch_key AND other.status IN ('unknown','failed'))
   OR (other.status='pending' AND (m.batch_key IS NULL OR other.batch_key IS DISTINCT FROM m.batch_key)))) THEN
  UPDATE public.social_messages SET status='failed',error_code='manual_delivery_blocked',error_message='Um envio anterior precisa ser concluído ou conferido antes de preparar outro.',updated_at=clock_timestamp()
   WHERE company_id=p_company_id AND id=m.id;
  RETURN NULL;
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.social_accounts a WHERE a.id=t.account_id AND a.company_id=p_company_id AND public.social_account_is_ready(a))
  OR (m.source='ai' AND (t.mode<>'automatic' OR t.last_inbound_message_id IS DISTINCT FROM m.reply_to_id OR EXISTS(SELECT 1 FROM public.crm_evolution_workspaces WHERE company_id=p_company_id AND document#>>'{settings,ai,automaticMode}'='human')))
  OR (m.source<>'ai' AND (t.assigned_broker_id IS DISTINCT FROM m.actor_id OR t.mode='automatic' OR NOT EXISTS(SELECT 1 FROM public.broker_accounts b JOIN public.leads l ON l.company_id=b.company_id AND l.id=t.lead_id WHERE b.id=m.actor_id AND b.company_id=p_company_id AND b.active AND (b.role='owner' OR nullif(btrim(l.assigned_to),'') IS NULL OR l.assigned_to=b.name))))
  OR t.last_inbound_at IS NULL OR t.last_inbound_at<now()-interval '24 hours' THEN
  UPDATE public.social_messages SET status='failed',error_code='dispatch_precondition',error_message='O atendimento, a conexão ou a janela de resposta mudou.',updated_at=now() WHERE id=m.id; RETURN NULL;
 END IF;
 UPDATE public.social_messages SET status='sending',updated_at=now() WHERE id=m.id;
 RETURN jsonb_build_object('messageId',m.id,'threadId',t.id,'accountId',t.account_id,'recipientId',t.recipient_id,'content',m.content,'mediaUrls',m.media_urls,'deliveryProtocol','manual-review-v1');
END $$;

-- A bounded scan only classifies interrupted work. It never claims or dispatches.
CREATE FUNCTION public.recover_stale_social_manual(p_company_id uuid DEFAULT NULL,p_limit integer DEFAULT 100)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET lock_timeout='3s' SET statement_timeout='5s' AS $$
DECLARE candidate record; m public.social_messages%ROWTYPE; cutoff timestamptz:=clock_timestamp()-interval '2 minutes';
 uncertain_count integer:=0; cancelled_count integer:=0; changed integer;
BEGIN
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'social_invalid'; END IF;
 FOR candidate IN SELECT company_id,thread_id,id FROM public.social_messages
  WHERE (p_company_id IS NULL OR company_id=p_company_id) AND direction='outgoing' AND source IN ('human','workflow')
   AND status IN ('pending','sending') AND updated_at<=cutoff ORDER BY updated_at,id LIMIT p_limit
 LOOP
  -- Match claim/finish lock order; never request the account lock after this.
  PERFORM 1 FROM public.social_threads WHERE company_id=candidate.company_id AND id=candidate.thread_id FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN CONTINUE; END IF;
  SELECT * INTO m FROM public.social_messages WHERE company_id=candidate.company_id AND id=candidate.id FOR UPDATE SKIP LOCKED;
  IF NOT FOUND OR m.direction<>'outgoing' OR m.source NOT IN ('human','workflow') OR m.status NOT IN ('pending','sending') OR m.updated_at>cutoff THEN CONTINUE; END IF;
  -- A legacy request can still be active during rollout. Let its fresh send finish.
  IF m.batch_key IS NOT NULL AND EXISTS(SELECT 1 FROM public.social_messages WHERE company_id=m.company_id AND thread_id=m.thread_id
   AND batch_key=m.batch_key AND status='sending' AND updated_at>cutoff) THEN CONTINUE; END IF;
  IF m.status='sending' THEN
   UPDATE public.social_messages SET status='unknown',error_code='dispatch_interrupted',
    error_message='O envio pode ter ocorrido. Confira no canal e registre a conferência antes de preparar outro envio.',updated_at=clock_timestamp()
    WHERE company_id=m.company_id AND id=m.id AND status='sending';
   GET DIAGNOSTICS changed=ROW_COUNT; uncertain_count:=uncertain_count+changed;
  END IF;
  UPDATE public.social_messages SET status='failed',error_code='manual_interrupted',
   error_message='Esta parte não foi enviada porque o envio manual foi interrompido. Prepare outro envio se necessário.',updated_at=clock_timestamp()
   WHERE company_id=m.company_id AND thread_id=m.thread_id AND direction='outgoing' AND source IN ('human','workflow') AND status='pending'
    AND (id=m.id OR (m.batch_key IS NOT NULL AND batch_key=m.batch_key));
  GET DIAGNOSTICS changed=ROW_COUNT; cancelled_count:=cancelled_count+changed;
 END LOOP;
 RETURN jsonb_build_object('recovered',uncertain_count+cancelled_count,'uncertain',uncertain_count,'cancelled',cancelled_count);
END $$;

-- One provider attempt per message: there is no retry lease to reclaim.
-- A late confirmed receipt may refine unknown, never restart the rest of a batch.
CREATE FUNCTION public.finish_social_message(p_company_id uuid,p_message_id uuid,p_status text,p_external_id text DEFAULT NULL,p_error_code text DEFAULT NULL,p_error_message text DEFAULT NULL)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET lock_timeout='3s' AS $$
DECLARE t public.social_threads%ROWTYPE; m public.social_messages%ROWTYPE;
BEGIN
 IF p_status IS NULL OR p_status NOT IN ('sent','failed','unknown')
  OR (p_status='sent' AND (p_external_id IS NULL OR length(btrim(p_external_id)) NOT BETWEEN 1 AND 255))
  OR (p_status<>'sent' AND p_external_id IS NOT NULL) OR length(p_error_code)>100 OR length(p_error_message)>2000 THEN RAISE EXCEPTION 'social_invalid'; END IF;
 SELECT * INTO t FROM public.social_threads WHERE company_id=p_company_id AND id=(SELECT thread_id FROM public.social_messages WHERE company_id=p_company_id AND id=p_message_id) FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO m FROM public.social_messages WHERE company_id=p_company_id AND thread_id=t.id AND id=p_message_id FOR UPDATE;
 IF NOT FOUND OR m.direction<>'outgoing' THEN RETURN NULL; END IF;
 IF m.status<>'sending' AND NOT(m.status='unknown' AND p_status='sent') THEN RETURN m.status; END IF;
 UPDATE public.social_messages SET status=p_status,external_id=p_external_id,
  error_code=CASE WHEN p_status='sent' THEN NULL ELSE p_error_code END,
  error_message=CASE WHEN p_status='sent' THEN NULL ELSE p_error_message END,updated_at=clock_timestamp()
  WHERE company_id=p_company_id AND id=m.id;
 IF p_status='sent' THEN
  UPDATE public.social_threads SET last_message_at=greatest(coalesce(last_message_at,m.occurred_at),m.occurred_at)
   WHERE company_id=p_company_id AND id=t.id;
 END IF;
 -- Older releases could persist unknown before cancelling pending siblings.
 -- A late receipt must close those siblings too, even when recovery has not run.
 IF (m.status='unknown' OR p_status<>'sent') AND m.source IN ('human','workflow') AND m.batch_key IS NOT NULL THEN
  UPDATE public.social_messages SET status='failed',error_code='previous_part_failed',
   error_message='Esta parte não foi enviada porque o envio anterior não foi confirmado.',updated_at=clock_timestamp()
   WHERE company_id=p_company_id AND thread_id=t.id AND batch_key=m.batch_key AND direction='outgoing' AND source IN ('human','workflow') AND status='pending';
 END IF;
 RETURN p_status;
END $$;

CREATE FUNCTION public.review_social_message(p_company_id uuid,p_actor_id uuid,p_thread_id uuid,p_message_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET lock_timeout='3s' AS $$
DECLARE actor public.broker_accounts%ROWTYPE; t public.social_threads%ROWTYPE; m public.social_messages%ROWTYPE;
BEGIN
 -- Keep revocation and takeover serialized with the same order as handoff.
 SELECT * INTO actor FROM public.broker_accounts WHERE company_id=p_company_id AND id=p_actor_id AND active FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'social_forbidden'; END IF;
 SELECT * INTO t FROM public.social_threads WHERE company_id=p_company_id AND id=p_thread_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'social_forbidden'; END IF;
 IF t.assigned_broker_id IS DISTINCT FROM actor.id OR t.mode='automatic' THEN RAISE EXCEPTION 'social_claim_required'; END IF;
 PERFORM 1 FROM public.leads WHERE company_id=p_company_id AND id=t.lead_id
  AND (actor.role='owner' OR nullif(btrim(assigned_to),'') IS NULL OR assigned_to=actor.name) FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'social_forbidden'; END IF;
 SELECT * INTO m FROM public.social_messages WHERE company_id=p_company_id AND thread_id=t.id AND id=p_message_id FOR UPDATE;
 IF NOT FOUND OR m.direction<>'outgoing' OR m.source NOT IN ('human','workflow') OR m.status NOT IN ('unknown','sent','failed') THEN RAISE EXCEPTION 'social_review_changed'; END IF;
 IF m.status='unknown' AND m.batch_key IS NOT NULL THEN
  UPDATE public.social_messages SET status='failed',error_code='manual_interrupted',
   error_message='Esta parte não foi enviada porque o envio anterior foi interrompido.',updated_at=clock_timestamp()
   WHERE company_id=p_company_id AND thread_id=t.id AND batch_key=m.batch_key AND direction='outgoing' AND source IN ('human','workflow') AND status='pending';
 END IF;
 IF m.status='unknown' AND m.delivery_reviewed_at IS NULL THEN
  UPDATE public.social_messages SET delivery_reviewed_at=clock_timestamp(),delivery_reviewed_by=actor.id
   WHERE company_id=p_company_id AND id=m.id RETURNING * INTO m;
 END IF;
 -- The review is not a receipt. Preserve status, external_id, error and first reviewer.
 RETURN jsonb_build_object('messageId',m.id,'status',m.status,'reviewedAt',m.delivery_reviewed_at);
END $$;

CREATE OR REPLACE FUNCTION public.read_social_inbox(p_company_id uuid,p_actor_id uuid,p_channel text,p_thread_id uuid DEFAULT NULL,p_before_at timestamptz DEFAULT NULL,p_before_id uuid DEFAULT NULL,p_contacts_before_at timestamptz DEFAULT NULL,p_contacts_before_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor public.broker_accounts%ROWTYPE; result jsonb;
BEGIN
 SELECT * INTO actor FROM public.broker_accounts WHERE company_id=p_company_id AND id=p_actor_id AND active;
 IF NOT FOUND OR p_channel NOT IN ('instagram','facebook') THEN RAISE EXCEPTION 'social_forbidden'; END IF;
 SELECT coalesce(jsonb_agg(item),'[]'::jsonb) INTO result FROM (
  SELECT jsonb_build_object('id',t.id,'leadId',t.lead_id,'channel',a.channel,'loginProvider',a.login_provider,'name',l.name,'assignedTo',t.assigned_to,'assignedBrokerId',t.assigned_broker_id,'lastMessageAt',t.last_message_at,'lastInboundAt',t.last_inbound_at,'mode',t.mode,'enabled',public.social_account_is_ready(a),
   'deliveryPending',EXISTS(SELECT 1 FROM public.social_messages pending WHERE pending.company_id=p_company_id AND pending.thread_id=t.id
    AND pending.direction='outgoing' AND pending.source IN ('human','workflow') AND pending.status IN ('pending','sending')),
   'deliveryReviewCount',(SELECT count(*) FROM public.social_messages uncertain WHERE uncertain.company_id=p_company_id AND uncertain.thread_id=t.id
    AND uncertain.direction='outgoing' AND uncertain.source IN ('human','workflow') AND uncertain.status='unknown' AND uncertain.delivery_reviewed_at IS NULL),
   'deliveryReviewMessages',(SELECT coalesce(jsonb_agg(uncertain),'[]'::jsonb) FROM (
    SELECT id,content,occurred_at,created_at,direction,status,error_message,media_urls,media_type,source,delivery_reviewed_at
     FROM public.social_messages WHERE company_id=p_company_id AND thread_id=t.id AND direction='outgoing' AND source IN ('human','workflow')
      AND status='unknown' AND delivery_reviewed_at IS NULL ORDER BY occurred_at,id LIMIT 6) uncertain),
   'leadProfile',jsonb_build_object('goal',l.goal,'region',l.region,'propertyType',l.property_type,'budgetMin',l.budget_min,'budgetMax',l.budget_max,'interestProfile',l.interest_profile),
   'messages',(SELECT coalesce(jsonb_agg(m),'[]'::jsonb) FROM (
    SELECT id,content,occurred_at,created_at,direction,status,error_message,media_urls,media_type,source,delivery_reviewed_at
    FROM public.social_messages WHERE company_id=p_company_id AND thread_id=t.id
     AND (p_thread_id IS NULL OR p_before_at IS NULL OR (occurred_at,id)<(p_before_at,p_before_id))
    ORDER BY occurred_at DESC,id DESC LIMIT 41) m)) item
  FROM public.social_threads t JOIN public.social_accounts a ON a.id=t.account_id AND a.company_id=t.company_id
  JOIN public.leads l ON l.id=t.lead_id AND l.company_id=t.company_id
  WHERE t.company_id=p_company_id AND a.channel=p_channel AND (p_thread_id IS NULL OR t.id=p_thread_id)
   AND (actor.role='owner' OR ((t.assigned_broker_id IS NULL OR t.assigned_broker_id=actor.id) AND (nullif(btrim(l.assigned_to),'') IS NULL OR l.assigned_to=actor.name)))
   AND (p_contacts_before_at IS NULL OR (coalesce(t.last_message_at,t.created_at),t.id)<(p_contacts_before_at,p_contacts_before_id))
  ORDER BY coalesce(t.last_message_at,t.created_at) DESC,t.id DESC LIMIT 101
 ) q;
 RETURN result;
END $$;

REVOKE ALL ON FUNCTION public.enqueue_social_message_in_batch(uuid,uuid,uuid,text,text,jsonb,text,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.recover_stale_social_manual(uuid,integer),public.finish_social_message(uuid,uuid,text,text,text,text),public.review_social_message(uuid,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.recover_stale_social_manual(uuid,integer),public.finish_social_message(uuid,uuid,text,text,text,text),public.review_social_message(uuid,uuid,uuid,uuid) TO service_role;

-- Extend the existing minute worker only where it was already provisioned.
-- No scheduler, extension or credential is invented by this migration.
DO $install$
BEGIN
 IF to_regprocedure('public.dispatch_message_recovery()') IS NOT NULL THEN
  EXECUTE $function$
   CREATE OR REPLACE FUNCTION public.dispatch_message_recovery()
   RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $body$
   DECLARE worker_secret text; request_id_value bigint; previous_id bigint; previous_status integer;
   BEGIN
    IF NOT pg_try_advisory_xact_lock(9212210,1) THEN RETURN; END IF;
    SELECT last_request_id INTO previous_id FROM public.message_recovery_scheduler WHERE id;
    SELECT status_code INTO previous_status FROM net._http_response WHERE id=previous_id;
    UPDATE public.message_recovery_scheduler SET last_tick_at=now(),last_http_status=coalesce(previous_status,last_http_status),
     last_success_at=CASE WHEN previous_status=200 THEN coalesce((SELECT created FROM net._http_response WHERE id=previous_id),now()) ELSE last_success_at END WHERE id;
    IF NOT EXISTS(SELECT 1 FROM public.message_outbox WHERE state='pending' AND next_attempt_at<=now())
     AND NOT EXISTS(SELECT 1 FROM public.message_outbox WHERE state='sending' AND updated_at<now()-interval '2 minutes')
     AND NOT EXISTS(SELECT 1 FROM public.inbound_reply_jobs WHERE state='pending' AND next_attempt_at<=now())
     AND NOT EXISTS(SELECT 1 FROM public.social_messages WHERE direction='outgoing' AND source IN ('human','workflow') AND status IN ('pending','sending') AND updated_at<=now()-interval '2 minutes')
     AND NOT EXISTS(SELECT 1 FROM public.social_ai_jobs WHERE (status='pending' AND next_attempt_at<=now()) OR (status='running' AND lease_until<now())) THEN RETURN; END IF;
    SELECT decrypted_secret INTO worker_secret FROM vault.decrypted_secrets WHERE name='imobflow_message_recovery_secret';
    IF worker_secret IS NULL OR length(worker_secret)<32 THEN RAISE EXCEPTION 'message_recovery_secret_missing'; END IF;
    SELECT net.http_post(url:='https://www.imobflow.net.br/api/automations/recover',headers:=jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||worker_secret),body:='{}'::jsonb,timeout_milliseconds:=55000) INTO request_id_value;
    UPDATE public.message_recovery_scheduler SET last_request_id=request_id_value,last_request_at=now() WHERE id;
   END $body$;
  $function$;
  REVOKE ALL ON FUNCTION public.dispatch_message_recovery() FROM PUBLIC,anon,authenticated,service_role;
 END IF;
END $install$;
COMMIT;
