BEGIN;
SET LOCAL lock_timeout='5s';

-- Preserve the existing receiver and mark only restored rows in its legacy loop.
-- A fresh webhook can arrive out of order. It still participates in the same AI
-- turn even when it does not advance last_inbound_message_id.
CREATE OR REPLACE FUNCTION public.receive_social_message(p_account_id uuid,p_lead_id uuid,p_recipient_id text,p_external_id text,p_content text,p_media jsonb,p_media_type text,p_occurred_at timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE a public.social_accounts%ROWTYPE; t public.social_threads%ROWTYPE; mid uuid; observed timestamptz; event_time timestamptz; origin text; legacy jsonb; legacy_at timestamptz;
BEGIN
 SELECT * INTO a FROM public.social_accounts WHERE id=p_account_id AND enabled FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'social_connection_unavailable'; END IF;
 IF p_recipient_id IS NULL OR p_recipient_id !~ '^\d{1,40}$' OR p_recipient_id=a.account_id OR p_external_id IS NULL OR length(p_external_id) NOT BETWEEN 1 AND 255 OR p_content IS NULL OR length(p_content)>2000 OR jsonb_typeof(p_media)<>'array' OR jsonb_array_length(p_media)>1 THEN RAISE EXCEPTION 'social_invalid'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('social-thread:'||a.id::text||':'||p_recipient_id,0));
 observed:=CASE WHEN p_occurred_at IS NOT NULL AND isfinite(p_occurred_at) AND p_occurred_at>='2000-01-01' AND p_occurred_at<=now()+interval '5 minutes' THEN least(p_occurred_at,now()) ELSE NULL END;
 event_time:=coalesce(observed,now()); origin:=CASE WHEN a.channel='instagram' THEN 'Instagram Direct' ELSE 'Facebook Messenger' END;
 SELECT * INTO t FROM public.social_threads WHERE account_id=a.id AND recipient_id=p_recipient_id FOR UPDATE;
 IF NOT FOUND THEN
  IF EXISTS(SELECT 1 FROM public.leads WHERE id=p_lead_id AND company_id<>a.company_id) THEN RAISE EXCEPTION 'social_forbidden'; END IF;
  IF EXISTS(SELECT 1 FROM public.social_threads WHERE company_id=a.company_id AND lead_id=p_lead_id AND (account_id<>a.id OR recipient_id<>p_recipient_id))
   OR EXISTS(SELECT 1 FROM public.leads WHERE company_id=a.company_id AND id=p_lead_id AND
    (coalesce(interest_profile->>'socialLoginProvider','facebook')<>a.login_provider
     OR (interest_profile->>'socialAccountId' IS NOT NULL AND interest_profile->>'socialAccountId'<>a.account_id)))
  THEN RAISE EXCEPTION 'social_identity_conflict'; END IF;
  INSERT INTO public.leads(id,company_id,name,phone,goal,property_type,region,details,summary,score,temperature,source,lifecycle_status,interest_profile)
  VALUES(p_lead_id,a.company_id,CASE WHEN a.channel='instagram' THEN 'Contato do Instagram' ELSE 'Contato do Facebook' END,'','Não informado','Não informado','Não informado',p_content,'Contato recebido pelo canal '||origin,0,'Frio',origin,'Novo',jsonb_build_object('socialChannel',a.channel,'socialLoginProvider',a.login_provider,'socialAccountId',a.account_id,'socialSenderId',p_recipient_id))
  ON CONFLICT(id) DO NOTHING;
  INSERT INTO public.social_threads(company_id,account_id,lead_id,recipient_id,mode) VALUES(a.company_id,a.id,p_lead_id,p_recipient_id,a.default_mode) RETURNING * INTO t;
  -- The deterministic lead identity includes the company, Instagram account
  -- and scoped sender. Preserve its retained history without treating an old
  -- display timestamp as a fresh interaction or triggering retrospective AI.
  IF a.channel='instagram' AND a.login_provider='facebook' THEN
   FOR legacy IN SELECT value FROM public.leads l CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(l.interest_profile->'socialMessages')='array' THEN l.interest_profile->'socialMessages' ELSE '[]'::jsonb END) WHERE l.company_id=a.company_id AND l.id=t.lead_id LIMIT 40 LOOP
    BEGIN
     legacy_at:=(legacy->>'at')::timestamptz;
     IF isfinite(legacy_at) AND legacy_at<=now()+interval '5 minutes' AND length(legacy->>'id') BETWEEN 1 AND 255 AND length(legacy->>'text') BETWEEN 1 AND 2000 THEN
      INSERT INTO public.social_messages(company_id,thread_id,direction,content,external_id,status,occurred_at,media_type) VALUES(a.company_id,t.id,'incoming',legacy->>'text',legacy->>'id','received',legacy_at,'legacy_history') ON CONFLICT(thread_id,external_id) DO NOTHING;
     END IF;
    EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN NULL;
    END;
   END LOOP;
  END IF;
 END IF;
 INSERT INTO public.social_messages(company_id,thread_id,direction,content,media_urls,media_type,external_id,status,occurred_at)
 VALUES(a.company_id,t.id,'incoming',p_content,p_media,p_media_type,p_external_id,'received',event_time)
 ON CONFLICT(thread_id,external_id) DO NOTHING RETURNING id INTO mid;
 IF mid IS NULL THEN RETURN jsonb_build_object('saved',false,'threadId',t.id,'leadId',t.lead_id); END IF;
 UPDATE public.social_threads SET last_message_at=greatest(last_message_at,event_time),last_inbound_at=greatest(last_inbound_at,observed),
 last_inbound_message_id=CASE WHEN observed IS NOT NULL AND (last_inbound_at IS NULL OR observed>=last_inbound_at) THEN mid ELSE last_inbound_message_id END WHERE id=t.id;
 UPDATE public.leads SET last_contact_at=greatest(last_contact_at,observed),interest_profile=coalesce(interest_profile,'{}'::jsonb)||jsonb_build_object('socialChannel',a.channel,'socialLoginProvider',a.login_provider,'socialAccountId',a.account_id,'socialSenderId',p_recipient_id) WHERE company_id=a.company_id AND id=t.lead_id;
 RETURN jsonb_build_object('saved',true,'companyId',a.company_id,'threadId',t.id,'leadId',t.lead_id,'messageId',mid,'mode',t.mode);
END $$;

CREATE OR REPLACE TRIGGER social_ai_job_on_incoming AFTER INSERT ON public.social_messages
FOR EACH ROW WHEN (NEW.media_type IS DISTINCT FROM 'postback'
 AND NEW.media_type IS DISTINCT FROM 'legacy_history')
EXECUTE FUNCTION public.schedule_social_ai_job();

CREATE FUNCTION public.receive_social_postback(
 p_company_id uuid,p_account_id uuid,p_channel text,p_login_provider text,
 p_lead_id uuid,p_recipient_id text,p_external_id text,p_content text,p_occurred_at timestamptz
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE result jsonb; thread uuid; event_time timestamptz;
BEGIN
 PERFORM 1 FROM public.social_accounts WHERE company_id=p_company_id AND id=p_account_id
  AND channel=p_channel AND login_provider=p_login_provider AND enabled FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'social_connection_unavailable'; END IF;
 IF p_external_id IS NULL OR p_external_id !~ '^postback:[0-9a-f]{64}$'
  OR p_content IS NULL OR length(btrim(p_content)) NOT BETWEEN 1 AND 2000 OR length(p_content)>2000
 THEN RAISE EXCEPTION 'social_invalid'; END IF;

 -- Reuse identity, locking and deduplication. A NULL inbound timestamp keeps
 -- the reply window, notification evidence and last answerable message intact.
 -- Leave the new lead's free-text details empty. The click belongs in history.
 result:=public.receive_social_message(p_account_id,p_lead_id,p_recipient_id,p_external_id,'','[]','postback',NULL);
 IF result->>'saved'='false' THEN RETURN result; END IF;
 thread:=(result->>'threadId')::uuid;
 event_time:=CASE WHEN isfinite(p_occurred_at) AND p_occurred_at>='2000-01-01'
  AND p_occurred_at<=now()+interval '5 minutes' THEN least(p_occurred_at,now()) ELSE now() END;
 UPDATE public.social_messages SET content=p_content,occurred_at=event_time
  WHERE company_id=p_company_id AND thread_id=thread AND id=(result->>'messageId')::uuid AND media_type='postback';
 IF NOT FOUND THEN RAISE EXCEPTION 'social_invalid'; END IF;
 -- The receiver still holds the thread lock. Replace its display fallback
 -- with provider time without promoting a delayed delivery above newer rows.
 UPDATE public.social_threads SET last_message_at=(
  SELECT m.occurred_at FROM public.social_messages m
  WHERE m.company_id=p_company_id AND m.thread_id=thread AND m.status IN ('received','sent')
  ORDER BY m.occurred_at DESC LIMIT 1
 ) WHERE company_id=p_company_id AND id=thread;
 RETURN result;
END $$;

REVOKE ALL ON FUNCTION public.receive_social_postback(uuid,uuid,text,text,uuid,text,text,text,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.receive_social_postback(uuid,uuid,text,text,uuid,text,text,text,timestamptz) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
