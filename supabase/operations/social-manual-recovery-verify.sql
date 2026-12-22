-- READ ONLY: metadata, privileges and aggregated counts only.
-- Never invoke recovery, dispatchers, claims, review or provider operations.
-- No message content, company/client IDs, tokens, HTTP queues or secret values.
-- Before applying the migration run BLOCK 1 only. BLOCK 2 requires its columns.
-- Optional blocks stay commented: run only when their relations are present.

-- BLOCK 1 — preflight metadata; safe before/after this migration.
SELECT to_regclass('public.social_messages') IS NOT NULL AS messages_table_present,
 to_regrole('anon') IS NOT NULL AS anon_role_present,
 to_regrole('authenticated') IS NOT NULL AS authenticated_role_present,
 to_regrole('service_role') IS NOT NULL AS service_role_present;

WITH expected(column_name,type_name) AS (
 VALUES ('delivery_reviewed_at','timestamp with time zone'),('delivery_reviewed_by','uuid')
)
SELECT expected.column_name,
 attribute.attnum IS NOT NULL AS present,
 pg_catalog.format_type(attribute.atttypid,attribute.atttypmod) AS actual_type,
 pg_catalog.format_type(attribute.atttypid,attribute.atttypmod)=expected.type_name AS expected_type,
 NOT attribute.attnotnull AS nullable
FROM expected LEFT JOIN pg_catalog.pg_attribute attribute
 ON attribute.attrelid=to_regclass('public.social_messages')
 AND attribute.attname=expected.column_name AND attribute.attnum>0 AND NOT attribute.attisdropped
ORDER BY expected.column_name;

WITH expected(signature,service_should_execute) AS (
 VALUES
 ('public.claim_social_message(uuid,uuid)',true),
 ('public.enqueue_social_message(uuid,uuid,uuid,text,text,jsonb,text,uuid)',true),
 ('public.enqueue_social_batch(uuid,uuid,uuid,text,jsonb,text,uuid)',true),
 ('public.enqueue_social_message_in_batch(uuid,uuid,uuid,text,text,jsonb,text,uuid,text)',false),
 ('public.recover_stale_social_manual(uuid,integer)',true),
 ('public.finish_social_message(uuid,uuid,text,text,text,text)',true),
 ('public.review_social_message(uuid,uuid,uuid,uuid)',true)
)
SELECT expected.signature,procedure.oid IS NOT NULL AS present,
 procedure.prosecdef AS security_definer,
 coalesce(has_function_privilege(to_regrole('anon'),procedure.oid,'EXECUTE'),false) AS anon_execute,
 coalesce(has_function_privilege(to_regrole('authenticated'),procedure.oid,'EXECUTE'),false) AS authenticated_execute,
 coalesce(has_function_privilege(to_regrole('service_role'),procedure.oid,'EXECUTE'),false) AS service_execute,
 expected.service_should_execute,
 EXISTS(SELECT 1 FROM pg_catalog.aclexplode(coalesce(procedure.proacl,pg_catalog.acldefault('f',procedure.proowner))) privilege
  WHERE privilege.grantee=0 AND privilege.privilege_type='EXECUTE') AS public_execute
FROM expected LEFT JOIN pg_catalog.pg_proc procedure ON procedure.oid=to_regprocedure(expected.signature)
ORDER BY expected.signature;

-- Inspect only the source marker; do not execute claim_social_message.
SELECT to_regprocedure('public.claim_social_message(uuid,uuid)') IS NOT NULL AS claim_present,
 coalesce(pg_catalog.pg_get_functiondef(to_regprocedure('public.claim_social_message(uuid,uuid)'))
  ~ $marker$'deliveryProtocol'[[:space:]]*,[[:space:]]*'manual-review-v1'$marker$,false) AS delivery_protocol_marker_present;

WITH expected(constraint_name) AS (
 VALUES ('social_delivery_reviewer_tenant_fk'),('social_delivery_review_pair')
)
SELECT expected.constraint_name,constraint_row.oid IS NOT NULL AS present,
 constraint_row.contype AS constraint_type,constraint_row.convalidated AS validated
FROM expected LEFT JOIN pg_catalog.pg_constraint constraint_row
 ON constraint_row.conrelid=to_regclass('public.social_messages') AND constraint_row.conname=expected.constraint_name
ORDER BY expected.constraint_name;

WITH expected(index_name) AS (
 VALUES ('social_manual_stale'),('social_manual_unresolved')
)
SELECT expected.index_name,index_row.indexrelid IS NOT NULL AS present,
 index_row.indisvalid AS valid,index_row.indisready AS ready,
 pg_catalog.pg_get_expr(index_row.indpred,index_row.indrelid) AS predicate
FROM expected LEFT JOIN pg_catalog.pg_index index_row
 ON index_row.indexrelid=to_regclass('public.'||expected.index_name)
 AND index_row.indrelid=to_regclass('public.social_messages')
ORDER BY expected.index_name;

SELECT coalesce(has_table_privilege(to_regrole('anon'),to_regclass('public.social_messages'),'SELECT'),false) AS anon_messages_select,
 coalesce(has_table_privilege(to_regrole('authenticated'),to_regclass('public.social_messages'),'SELECT'),false) AS authenticated_messages_select,
 coalesce(has_table_privilege(to_regrole('service_role'),to_regclass('public.social_messages'),'SELECT'),false) AS service_messages_select;

SELECT to_regprocedure('public.dispatch_message_recovery()') IS NOT NULL AS dispatcher_present,
 to_regclass('public.message_recovery_scheduler') IS NOT NULL AS scheduler_metadata_present,
 to_regclass('cron.job') IS NOT NULL AS cron_metadata_present,
 to_regclass('vault.secrets') IS NOT NULL AS vault_metadata_present,
 EXISTS(SELECT 1 FROM pg_catalog.pg_extension WHERE extname='pg_cron') AS pg_cron_present,
 EXISTS(SELECT 1 FROM pg_catalog.pg_extension WHERE extname='pg_net') AS pg_net_present,
 to_regclass('supabase_migrations.schema_migrations') IS NOT NULL AS migration_ledger_present;

-- A marker in the dispatcher source is a metadata check, not proof it ran.
SELECT coalesce(position('public.social_messages' IN pg_catalog.pg_get_functiondef(to_regprocedure('public.dispatch_message_recovery()')))>0,false)
  AS dispatcher_mentions_social_messages,
 coalesce(has_function_privilege(to_regrole('anon'),to_regprocedure('public.dispatch_message_recovery()'),'EXECUTE'),false) AS anon_dispatch_execute,
 coalesce(has_function_privilege(to_regrole('authenticated'),to_regprocedure('public.dispatch_message_recovery()'),'EXECUTE'),false) AS authenticated_dispatch_execute,
 coalesce(has_function_privilege(to_regrole('service_role'),to_regprocedure('public.dispatch_message_recovery()'),'EXECUTE'),false) AS service_dispatch_execute;

-- BLOCK 2 — run only after BLOCK 1 confirms both review columns are present.
-- All counts are global aggregates. Unknown is not proof of failed delivery.
SELECT count(*) FILTER(WHERE status='pending') AS manual_pending,
 count(*) FILTER(WHERE status='sending') AS manual_sending,
 count(*) FILTER(WHERE status='pending' AND updated_at<=clock_timestamp()-interval '2 minutes') AS stale_pending,
 count(*) FILTER(WHERE status='sending' AND updated_at<=clock_timestamp()-interval '2 minutes') AS stale_sending,
 count(*) FILTER(WHERE status='unknown' AND delivery_reviewed_at IS NULL) AS awaiting_review,
 count(*) FILTER(WHERE status='unknown' AND delivery_reviewed_at IS NOT NULL) AS reviewed_still_unknown
FROM public.social_messages
WHERE direction='outgoing' AND source IN ('human','workflow') AND status IN ('pending','sending','unknown');

-- OPTIONAL A — only if cron.job exists. Do not return the raw command or headers.
/*
SELECT jobname,active,schedule,
 command ~ '^[[:space:]]*SELECT[[:space:]]+public[.]dispatch_message_recovery[(][)][;]?[[:space:]]*$' AS expected_target
FROM cron.job WHERE jobname='imobflow-message-recovery';
*/

-- OPTIONAL B — only if public.message_recovery_scheduler exists.
-- A successful HTTP response does not confirm delivery in any channel.
/*
SELECT last_tick_at,last_request_at,last_http_status,last_success_at
FROM public.message_recovery_scheduler WHERE id;
*/

-- OPTIONAL C — only if vault.secrets exists and metadata access is authorized.
-- Presence alone does not prove equality with Vercel's MESSAGE_RECOVERY_SECRET.
/*
SELECT count(*)=1 AS recovery_secret_present_once
FROM vault.secrets WHERE name='imobflow_message_recovery_secret';
*/

-- OPTIONAL D — only if the Supabase migration ledger exists. A manually applied
-- SQL change might not be recorded there; check the schema/protocol above too.
/*
SELECT EXISTS(SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261222010000') AS migration_recorded;
*/
