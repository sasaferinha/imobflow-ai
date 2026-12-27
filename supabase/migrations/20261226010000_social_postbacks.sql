BEGIN;
SET LOCAL lock_timeout='5s';

-- The normal receiver may import a legacy transcript on the first contact.
-- Neither those rows nor the click itself should start a turn. The setting
-- below only lasts for the duration of the postback RPC, including on errors.
CREATE OR REPLACE TRIGGER social_ai_job_on_incoming AFTER INSERT ON public.social_messages
FOR EACH ROW WHEN (NEW.media_type IS DISTINCT FROM 'postback'
 AND current_setting('imobflow.receiving_postback',true) IS DISTINCT FROM 'on')
EXECUTE FUNCTION public.schedule_social_ai_job();

CREATE FUNCTION public.receive_social_postback(
 p_company_id uuid,p_account_id uuid,p_channel text,p_login_provider text,
 p_lead_id uuid,p_recipient_id text,p_external_id text,p_content text,p_occurred_at timestamptz
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public
 SET imobflow.receiving_postback='on' AS $$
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
