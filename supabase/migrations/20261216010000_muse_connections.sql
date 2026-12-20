BEGIN;
SET LOCAL lock_timeout = '5s';

-- This grant is independent of browser logout. It never stores a usable key.
-- A rotation replaces the one grant for this broker, never those of a colleague.
CREATE TABLE public.muse_connections (
  company_id uuid NOT NULL,
  broker_id uuid NOT NULL,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  scope text NOT NULL CHECK (scope IN ('read', 'agenda')),
  issued_role text NOT NULL CHECK (issued_role IN ('owner', 'broker')),
  auth_version integer NOT NULL CHECK (auth_version >= 0),
  issued_at timestamptz NOT NULL,
  first_query_at timestamptz,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (company_id, broker_id),
  FOREIGN KEY (company_id, broker_id) REFERENCES public.broker_accounts(company_id, id) ON DELETE CASCADE,
  CHECK (expires_at > issued_at AND expires_at <= issued_at + interval '720 hours')
);
ALTER TABLE public.muse_connections ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.muse_connections FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.manage_muse_connection(
  p_company_id uuid, p_broker_id uuid, p_session_hash text, p_action text,
  p_token_hash text DEFAULT NULL, p_scope text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  actor_role text;
  actor_version integer;
  grant_info jsonb;
BEGIN
  -- Use the same lock order as password changes: account first, then session.
  -- Recheck the original browser session in this transaction so a password
  -- reset between the HTTP check and this RPC cannot mint a fresh grant.
  SELECT b.role, b.auth_version INTO actor_role, actor_version
    FROM public.broker_accounts b
    WHERE b.company_id = p_company_id AND b.id = p_broker_id AND b.active
    FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'session_required'; END IF;
  PERFORM 1 FROM public.account_sessions s
    WHERE s.broker_id = p_broker_id AND s.token_hash = p_session_hash
      AND s.expires_at > clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'session_required'; END IF;

  IF p_action = 'revoke' THEN
    DELETE FROM public.muse_connections WHERE company_id = p_company_id AND broker_id = p_broker_id;
    RETURN NULL;
  ELSIF p_action = 'issue' THEN
    IF p_scope IS NULL OR p_scope NOT IN ('read', 'agenda')
      OR p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid_muse_grant';
    END IF;
    -- The account lock serializes rotations. The cascade also removes the
    -- previous key's previews and receipts, without touching saved CRM tasks.
    DELETE FROM public.muse_connections WHERE company_id = p_company_id AND broker_id = p_broker_id;
    INSERT INTO public.muse_connections
      (company_id, broker_id, token_hash, scope, issued_role, auth_version, issued_at, expires_at)
    VALUES
      (p_company_id, p_broker_id, p_token_hash, p_scope, actor_role, actor_version, now(), now() + interval '720 hours');
  ELSIF p_action IS DISTINCT FROM 'status' THEN
    RAISE EXCEPTION 'invalid_muse_action';
  END IF;

  SELECT jsonb_build_object('scope', m.scope, 'expiresAt', m.expires_at, 'firstQueryAt', m.first_query_at) INTO grant_info
    FROM public.muse_connections m
    WHERE m.company_id = p_company_id AND m.broker_id = p_broker_id
      AND m.expires_at > now() AND m.auth_version = actor_version AND m.issued_role = actor_role;
  RETURN grant_info;
END;
$$;

-- The connector supplies only a hash. Identity and permissions always come
-- from the live account. Changing role must not silently widen an old grant.
CREATE FUNCTION public.authenticate_muse(p_token_hash text)
RETURNS TABLE (company_id uuid, broker_id uuid, name text, company text, role text, scope text, first_query_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT b.company_id, b.id, b.name, c.name, b.role, m.scope, m.first_query_at
  FROM public.muse_connections m
  JOIN public.broker_accounts b ON b.company_id = m.company_id AND b.id = m.broker_id
  JOIN public.account_companies c ON c.company_id = b.company_id
  WHERE m.token_hash = p_token_hash AND m.expires_at > now() AND b.active
    AND b.auth_version = m.auth_version AND b.role = m.issued_role;
$$;

-- The panel's owner can edit the whole team. A personal connector cannot.
-- Resolve assignments across channels without exposing any conversation to
-- the caller. A conflicting label or UUID, even on another channel, fails closed.
CREATE FUNCTION public.muse_personal_leads(p_token_hash text, p_lead_id uuid)
RETURNS TABLE(company_id uuid, id uuid, last_contact_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  WITH actor AS (
    SELECT a.company_id, a.broker_id, a.role,
      regexp_replace(public.match_normalize(a.name),'\s+',' ','g') AS identity_name
    FROM public.authenticate_muse(p_token_hash) a
  ), assignments AS (
    SELECT l.id, l.company_id, NULL::uuid AS broker_id, l.assigned_to
    FROM public.leads l JOIN actor a USING (company_id)
    WHERE p_lead_id IS NULL OR l.id=p_lead_id
    UNION ALL
    SELECT c.lead_id, c.company_id, c.assigned_broker_id, c.assigned_to
    FROM public.conversations c JOIN actor a USING (company_id)
    WHERE p_lead_id IS NULL OR c.lead_id=p_lead_id
    UNION ALL
    SELECT t.lead_id, t.company_id, t.assigned_broker_id, t.assigned_to
    FROM public.social_threads t JOIN actor a USING (company_id)
    WHERE p_lead_id IS NULL OR t.lead_id=p_lead_id
  ), ownership AS (
    SELECT s.company_id, s.id, bool_or(s.broker_id IS NOT NULL) AS has_id,
      bool_or(s.label<>'') AS has_label
    FROM (
      SELECT r.*, regexp_replace(public.match_normalize(r.assigned_to),'\s+',' ','g') AS label
      FROM assignments r
    ) s JOIN actor a USING (company_id)
    GROUP BY s.company_id, s.id
    HAVING bool_and(s.broker_id IS NULL OR s.broker_id=a.broker_id)
      AND bool_and(s.label='' OR s.label=a.identity_name)
  )
  SELECT l.company_id, l.id, l.last_contact_at
  FROM ownership o JOIN public.leads l USING (company_id,id) JOIN actor a USING (company_id)
  WHERE o.has_id OR (NOT o.has_label AND a.role='owner')
    OR (o.has_label AND (SELECT count(*)=1 FROM public.broker_accounts b
      WHERE b.company_id=a.company_id AND b.active
        AND regexp_replace(public.match_normalize(b.name),'\s+',' ','g')=a.identity_name));
$$;
REVOKE ALL ON FUNCTION public.muse_personal_leads(text,uuid) FROM PUBLIC, anon, authenticated, service_role;

-- A scalar JSON map avoids PostgREST's row cap. Only authorized contact IDs
-- and dates leave SQL. Match the verified contact rules of social_notifications.
CREATE FUNCTION public.muse_portfolio(p_token_hash text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  WITH leads AS (
    SELECT * FROM public.muse_personal_leads(p_token_hash,NULL)
  ), contacts AS (
    SELECT l.id, l.last_contact_at AS at FROM leads l
    UNION ALL
    SELECT l.id, CASE WHEN m.direction IN ('incoming','Entrada') THEN m.created_at
      ELSE greatest(m.created_at, CASE WHEN o.state='sent' THEN o.updated_at END) END
    FROM leads l
    JOIN public.conversations c ON c.company_id=l.company_id AND c.lead_id=l.id
    JOIN public.messages m ON m.company_id=c.company_id AND m.conversation_id=c.id
    LEFT JOIN public.message_outbox o ON o.company_id=m.company_id AND o.id=m.id
    WHERE m.direction IN ('incoming','Entrada') OR (m.direction IN ('outgoing','Saída')
      AND m.sender_type IN ('human','Corretor')
      AND (m.delivery_status='sent' OR (m.delivery_status IS NULL AND m.external_message_id IS NOT NULL)))
    UNION ALL
    SELECT l.id, CASE WHEN m.direction='incoming' THEN m.occurred_at
      WHEN isfinite(m.occurred_at) AND isfinite(m.updated_at) THEN greatest(m.occurred_at,m.updated_at) END
    FROM leads l
    JOIN public.social_threads t ON t.company_id=l.company_id AND t.lead_id=l.id
    JOIN public.social_accounts a ON a.company_id=t.company_id AND a.id=t.account_id
    JOIN public.social_messages m ON m.company_id=t.company_id AND m.thread_id=t.id
    WHERE a.channel IN ('instagram','facebook') AND nullif(m.external_id,'') IS NOT NULL
      AND ((m.direction='incoming' AND m.status='received' AND m.notification_eligible)
        OR (m.direction='outgoing' AND m.source IN ('human','workflow') AND m.actor_id IS NOT NULL AND m.status='sent'))
  )
  SELECT CASE WHEN EXISTS(SELECT 1 FROM public.authenticate_muse(p_token_hash))
    THEN coalesce(jsonb_object_agg(id,latest),'{}'::jsonb) END FROM (
    SELECT id, max(at) FILTER (WHERE isfinite(at) AND at<=now()) AS latest FROM contacts GROUP BY id
  ) dates;
$$;
REVOKE ALL ON FUNCTION public.muse_portfolio(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.muse_portfolio(text) TO service_role;

-- Only a successful consultation records a first use. Do not retain query
-- arguments, tool responses or the client device's identity.
CREATE FUNCTION public.mark_muse_query(p_token_hash text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  UPDATE public.muse_connections m SET first_query_at = coalesce(m.first_query_at,clock_timestamp())
  FROM public.authenticate_muse(p_token_hash) a
  WHERE m.company_id=a.company_id AND m.broker_id=a.broker_id AND m.token_hash=p_token_hash;
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.mark_muse_query(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_muse_query(text) TO service_role;

-- A preview may be followed by a revocation, reassignment or password reset.
-- Never rely on the earlier HTTP authentication when committing a reminder.
CREATE FUNCTION public.commit_muse_reminder(
  p_company_id uuid, p_actor_id uuid, p_expected_version bigint,
  p_document jsonb, p_writes jsonb, p_token_hash text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public SET lock_timeout = '5s' AS $$
DECLARE
  actor_role text;
  actor_version integer;
  grant_expiry timestamptz;
  lead_id_to_lock uuid;
BEGIN
  -- The bridge may lock and compare exactly one contact. A reminder is an
  -- internal workspace task, so it never needs to modify canonical data.
  IF jsonb_typeof(p_writes) IS DISTINCT FROM 'array' THEN RETURN false; END IF;
  IF jsonb_array_length(p_writes) <> 1
    OR p_writes #>> '{0,table}' IS DISTINCT FROM 'leads'
    OR p_writes #>> '{0,operation}' IS DISTINCT FROM 'update'
    OR p_writes #> '{0,data}' IS DISTINCT FROM '{}'::jsonb
    OR p_writes #>> '{0,expected,company_id}' IS DISTINCT FROM p_company_id::text
    OR p_writes #>> '{0,expected,id}' IS DISTINCT FROM p_writes #>> '{0,id}'
    OR p_writes #>> '{0,id}' IS NULL
  THEN RETURN false; END IF;

  -- Same order as manage_muse_connection. Keep both locks through the CRM
  -- transaction to serialize this action with rotation and revocation.
  SELECT b.role, b.auth_version INTO actor_role, actor_version
    FROM public.broker_accounts b
    WHERE b.company_id = p_company_id AND b.id = p_actor_id AND b.active
    FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT m.expires_at INTO grant_expiry
    FROM public.muse_connections m
    WHERE m.company_id = p_company_id AND m.broker_id = p_actor_id AND m.token_hash = p_token_hash
      AND m.scope = 'agenda' AND m.auth_version = actor_version AND m.issued_role = actor_role
    FOR SHARE;
  IF NOT FOUND OR grant_expiry <= clock_timestamp() THEN RETURN false; END IF;

  -- Recheck the personal portfolio even for an owner. The parent lock also
  -- blocks new FK references while each channel's existing rows are checked.
  lead_id_to_lock := (p_writes #>> '{0,id}')::uuid;
  PERFORM 1 FROM public.leads
    WHERE company_id=p_company_id AND id=lead_id_to_lock FOR UPDATE NOWAIT;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM 1 FROM public.conversations
    WHERE company_id=p_company_id AND lead_id=lead_id_to_lock FOR SHARE NOWAIT;
  PERFORM 1 FROM public.social_threads
    WHERE company_id=p_company_id AND lead_id=lead_id_to_lock FOR SHARE NOWAIT;
  IF NOT EXISTS (SELECT 1 FROM public.muse_personal_leads(p_token_hash,lead_id_to_lock))
    THEN RETURN false; END IF;

  RETURN public.commit_crm_evolution_changes(
    p_company_id, p_actor_id, p_expected_version, p_document, p_writes
  );
EXCEPTION WHEN insufficient_privilege OR lock_not_available OR invalid_text_representation OR deadlock_detected THEN
  -- A concurrent portfolio transfer or pending access change cannot leave a
  -- partially committed task, or disclose the new assignment to Muse.
  RETURN false;
END;
$$;

REVOKE ALL ON FUNCTION public.manage_muse_connection(uuid, uuid, text, text, text, text),
  public.authenticate_muse(text), public.commit_muse_reminder(uuid, uuid, bigint, jsonb, jsonb, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.manage_muse_connection(uuid, uuid, text, text, text, text),
  public.authenticate_muse(text), public.commit_muse_reminder(uuid, uuid, bigint, jsonb, jsonb, text)
  TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
