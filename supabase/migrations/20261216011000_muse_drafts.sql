BEGIN;
SET LOCAL lock_timeout = '5s';

-- Muse only has to echo an opaque reference, not reproduce the note, time or
-- client. Only the service can redeem it, with the same live agenda grant.
CREATE TABLE public.muse_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL,
  broker_id uuid NOT NULL,
  token_hash text NOT NULL,
  payload jsonb,
  expires_at timestamptz NOT NULL,
  task_id uuid,
  FOREIGN KEY (company_id, broker_id) REFERENCES public.muse_connections(company_id, broker_id) ON DELETE CASCADE,
  CHECK ((payload IS NULL) = (task_id IS NOT NULL))
);
CREATE INDEX muse_drafts_expiry ON public.muse_drafts(expires_at);
CREATE INDEX muse_drafts_grant ON public.muse_drafts(company_id, broker_id);
ALTER TABLE public.muse_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.muse_drafts FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.prepare_muse_draft(p_token_hash text, p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  grant_row record;
  draft public.muse_drafts;
BEGIN
  SELECT * INTO grant_row FROM public.authenticate_muse(p_token_hash) WHERE scope = 'agenda';
  IF NOT FOUND OR jsonb_typeof(p_payload) IS DISTINCT FROM 'object' OR octet_length(p_payload::text) > 8192
    OR coalesce(p_payload->>'caseId', '') = '' OR coalesce(p_payload->>'dueAt', '') = ''
    OR (p_payload->>'dueAt')::timestamptz <= clock_timestamp() THEN RETURN NULL; END IF;
  IF p_payload->>'leadId' IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.muse_personal_leads(p_token_hash,(p_payload->>'leadId')::uuid)
  ) THEN RETURN NULL; END IF;
  -- Expiry is enforced on every redemption, even if the next sweep is delayed.
  DELETE FROM public.muse_drafts WHERE expires_at <= now();
  INSERT INTO public.muse_drafts(company_id,broker_id,token_hash,payload,expires_at)
    VALUES(grant_row.company_id,grant_row.broker_id,p_token_hash,p_payload,now()+interval '10 minutes')
    RETURNING * INTO draft;
  RETURN jsonb_build_object('id',draft.id,'expiresAt',draft.expires_at);
END;
$$;

CREATE FUNCTION public.read_muse_draft(p_token_hash text, p_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT jsonb_build_object('payload',d.payload,'taskId',d.task_id)
  FROM public.muse_drafts d
  JOIN public.authenticate_muse(p_token_hash) a ON a.company_id=d.company_id AND a.broker_id=d.broker_id
  WHERE d.id=p_id AND d.token_hash=p_token_hash AND a.scope='agenda' AND d.expires_at>now();
$$;

CREATE FUNCTION public.confirm_muse_draft(
  p_token_hash text, p_id uuid, p_company_id uuid, p_actor_id uuid, p_expected_version bigint,
  p_document jsonb, p_writes jsonb, p_task_id uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public SET lock_timeout = '5s' AS $$
DECLARE
  draft public.muse_drafts;
  task jsonb;
BEGIN
  -- Lock the account and grant first, matching revocation and rotation.
  PERFORM 1 FROM public.broker_accounts WHERE company_id=p_company_id AND id=p_actor_id AND active FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM 1 FROM public.muse_connections WHERE company_id=p_company_id AND broker_id=p_actor_id
    AND token_hash=p_token_hash AND scope='agenda' FOR SHARE;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM public.authenticate_muse(p_token_hash)) THEN RETURN NULL; END IF;
  SELECT * INTO draft FROM public.muse_drafts
    WHERE id=p_id AND token_hash=p_token_hash AND company_id=p_company_id AND broker_id=p_actor_id FOR UPDATE;
  IF NOT FOUND OR draft.expires_at <= clock_timestamp() THEN RETURN NULL; END IF;
  IF draft.task_id IS NOT NULL THEN
    RETURN jsonb_build_object('estado','ja_salvo','atividadeId',draft.task_id);
  END IF;

  SELECT item INTO task FROM jsonb_array_elements(p_document->'records') AS item
    WHERE item->>'id'=p_task_id::text AND item->>'kind'='tasks';
  IF task IS NULL OR task->>'createdBy' IS DISTINCT FROM p_actor_id::text
    OR task#>>'{data,assignedTo}' IS DISTINCT FROM p_actor_id::text
    OR task#>>'{data,type}' IS DISTINCT FROM 'Tarefa' OR task#>>'{data,status}' IS DISTINCT FROM 'Pendente'
    OR task#>>'{data,caseId}' IS DISTINCT FROM draft.payload->>'caseId'
    OR task#>>'{data,dueAt}' IS DISTINCT FROM draft.payload->>'dueAt'
    OR task#>>'{data,name}' IS DISTINCT FROM draft.payload->>'name'
    OR task#>>'{data,notes}' IS DISTINCT FROM draft.payload->>'notes'
    OR p_writes#>>'{0,id}' IS DISTINCT FROM draft.payload->>'leadId'
    OR (draft.payload->>'dueAt')::timestamptz <= clock_timestamp() THEN RETURN NULL; END IF;
  IF public.commit_muse_reminder(p_company_id,p_actor_id,p_expected_version,p_document,p_writes,p_token_hash)
    IS DISTINCT FROM true THEN RETURN NULL; END IF;

  -- The receipt and task are one transaction. On success immediately discard
  -- the temporary note; keep only an idempotency receipt for a day.
  UPDATE public.muse_drafts SET task_id=p_task_id,payload=NULL,expires_at=now()+interval '24 hours' WHERE id=p_id;
  RETURN jsonb_build_object('estado','salvo','atividadeId',p_task_id);
END;
$$;

REVOKE ALL ON FUNCTION public.prepare_muse_draft(text,jsonb), public.read_muse_draft(text,uuid),
  public.confirm_muse_draft(text,uuid,uuid,uuid,bigint,jsonb,jsonb,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.prepare_muse_draft(text,jsonb), public.read_muse_draft(text,uuid),
  public.confirm_muse_draft(text,uuid,uuid,uuid,bigint,jsonb,jsonb,uuid) TO service_role;
-- The grant check is an internal subroutine, never an alternative to confirming a draft.
REVOKE EXECUTE ON FUNCTION public.commit_muse_reminder(uuid,uuid,bigint,jsonb,jsonb,text) FROM service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
