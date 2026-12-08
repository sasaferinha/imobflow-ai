BEGIN;
SET LOCAL lock_timeout='5s';

-- Real-property generation stays opt-in. No entitlement is enabled here.
-- Production stores images as text[]; legacy installations may use JSONB.
-- Preserve the existing type, default and rows. Only RPC payloads use JSONB.
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid='public.properties'::regclass
   AND attname='images' AND NOT attisdropped AND atttypid IN ('text[]'::regtype,'jsonb'::regtype))
 THEN RAISE EXCEPTION 'property_images_configuration_conflict'; END IF;
END $$;
ALTER TABLE public.properties ADD COLUMN IF NOT EXISTS video_url text;
ALTER TABLE public.media_ai_jobs ADD COLUMN source_images jsonb;
ALTER TABLE public.media_ai_jobs ADD COLUMN source_video_url text;
ALTER TABLE public.media_ai_jobs ADD COLUMN approved_url text;
ALTER TABLE public.media_ai_jobs ADD COLUMN approved_at timestamptz;
ALTER TABLE public.media_ai_jobs DROP CONSTRAINT media_ai_jobs_property_id_check;
-- PostgreSQL names the original multi-column photo-index check after the table.
ALTER TABLE public.media_ai_jobs DROP CONSTRAINT media_ai_jobs_check;
ALTER TABLE public.media_ai_jobs ADD CONSTRAINT media_ai_jobs_property_id_check CHECK (
 property_id IN ('demo-casa-jardim','demo-apartamento-centro','demo-casa-verde','demo-apartamento-serra')
 OR property_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$');
ALTER TABLE public.media_ai_jobs ADD CONSTRAINT media_ai_jobs_photo_index_check CHECK (
 photo_index>=0 AND photo_index < CASE WHEN property_id LIKE 'demo-%' THEN CASE WHEN property_id='demo-casa-jardim' THEN 3 ELSE 2 END ELSE 20 END);
ALTER TABLE public.media_ai_jobs ADD CONSTRAINT media_ai_jobs_source_images_check CHECK(source_images IS NULL OR (jsonb_typeof(source_images)='array' AND jsonb_array_length(source_images)<=20));
ALTER TABLE public.media_ai_jobs ADD CONSTRAINT media_ai_jobs_approval_check CHECK((approved_url IS NULL)=(approved_at IS NULL));

CREATE OR REPLACE FUNCTION public.media_ai_job_keep_identity()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF ROW(NEW.id,NEW.company_id,NEW.actor_id,NEW.request_id,NEW.request_hash,NEW.kind,NEW.property_id,NEW.photo_index,NEW.format,NEW.provider,NEW.model,NEW.created_at,NEW.expires_at,NEW.source_images,NEW.source_video_url)
 IS DISTINCT FROM ROW(OLD.id,OLD.company_id,OLD.actor_id,OLD.request_id,OLD.request_hash,OLD.kind,OLD.property_id,OLD.photo_index,OLD.format,OLD.provider,OLD.model,OLD.created_at,OLD.expires_at,OLD.source_images,OLD.source_video_url)
 OR (OLD.approved_at IS NOT NULL AND ROW(NEW.approved_url,NEW.approved_at) IS DISTINCT FROM ROW(OLD.approved_url,OLD.approved_at))
 THEN RAISE EXCEPTION 'media_identity_immutable'; END IF;
 NEW.updated_at:=now(); RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.reserve_media_ai_job(
  p_company_id uuid, p_actor_id uuid, p_request_id uuid, p_request_hash text,
  p_kind text, p_property_id text, p_photo_index integer, p_format text, p_provider text, p_model text, p_source_image_url text
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  entitlement public.media_ai_entitlements%ROWTYPE;
  job public.media_ai_jobs%ROWTYPE;
  day_start timestamptz := date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  daily_limit integer;
  gallery jsonb;
  previous_video text;
BEGIN
  IF p_company_id IS NULL OR p_actor_id IS NULL OR p_request_id IS NULL
    OR p_request_hash IS NULL OR p_request_hash !~ '^[a-f0-9]{64}$'
    OR p_kind IS NULL OR p_kind NOT IN ('photo', 'video')
    OR p_property_id IS NULL OR (p_property_id NOT IN ('demo-casa-jardim', 'demo-apartamento-centro', 'demo-casa-verde', 'demo-apartamento-serra') AND (p_property_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' OR p_source_image_url IS NULL))
    OR p_photo_index IS NULL OR p_photo_index < 0 OR p_photo_index >= (CASE WHEN p_property_id LIKE 'demo-%' THEN CASE WHEN p_property_id='demo-casa-jardim' THEN 3 ELSE 2 END ELSE 20 END)
    OR p_format IS NULL OR p_format NOT IN ('landscape', 'portrait')
    OR p_provider IS NULL OR p_provider <> (CASE WHEN p_kind = 'photo' THEN 'openai' ELSE 'runway' END)
    OR p_model IS NULL OR p_model !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$'
  THEN RAISE EXCEPTION 'media_invalid_request'; END IF;

  -- Always global(kind/UTC-day) then tenant. The global cap is shared by all
  -- companies and both kinds share the tenant/idempotency lock.
  PERFORM pg_advisory_xact_lock(hashtextextended('media-ai-global:' || p_kind || ':' || (day_start AT TIME ZONE 'UTC')::date::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('media-ai-company:' || p_company_id::text, 0));
  PERFORM 1 FROM public.broker_accounts
    WHERE company_id = p_company_id AND id = p_actor_id AND active AND role = 'owner' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'media_forbidden'; END IF;
  SELECT * INTO entitlement FROM public.media_ai_entitlements WHERE company_id = p_company_id FOR SHARE;
  IF NOT FOUND OR NOT entitlement.enabled THEN RAISE EXCEPTION 'media_not_enabled'; END IF;
  IF (p_kind = 'photo' AND NOT entitlement.photo_enabled) OR (p_kind = 'video' AND NOT entitlement.video_enabled)
  THEN RAISE EXCEPTION 'media_feature_disabled'; END IF;

  SELECT * INTO job FROM public.media_ai_jobs
    WHERE company_id = p_company_id AND actor_id = p_actor_id AND request_id = p_request_id;
  IF FOUND THEN
    IF job.request_hash <> p_request_hash OR ROW(job.kind, job.property_id, job.photo_index, job.format, job.provider, job.model)
      IS DISTINCT FROM ROW(p_kind, p_property_id, p_photo_index, p_format, p_provider, p_model)
    THEN RAISE EXCEPTION 'media_request_conflict'; END IF;
    RETURN jsonb_build_object('job', to_jsonb(job), 'reused', true);
  END IF;

  IF p_property_id NOT LIKE 'demo-%' THEN
    SELECT coalesce(to_jsonb(images),'[]'::jsonb),video_url INTO gallery,previous_video FROM public.properties
      WHERE company_id=p_company_id AND id=p_property_id::uuid FOR SHARE;
    IF NOT FOUND OR jsonb_typeof(gallery)<>'array' OR jsonb_array_length(gallery)>20
      OR p_photo_index >= greatest(1,jsonb_array_length(gallery))
      OR coalesce(gallery->>p_photo_index,'') IS DISTINCT FROM p_source_image_url
    THEN RAISE EXCEPTION 'media_property_changed'; END IF;
  END IF;

  daily_limit := CASE WHEN p_kind = 'photo' THEN entitlement.photo_daily_limit ELSE entitlement.video_daily_limit END;
  IF (SELECT count(*) FROM public.media_ai_jobs WHERE company_id = p_company_id AND kind = p_kind
      AND created_at >= day_start AND created_at < day_start + interval '24 hours') >= daily_limit
  THEN RAISE EXCEPTION 'media_daily_limit'; END IF;
  -- Every reservation consumes quota, including failed/unknown/expired jobs.
  IF (SELECT count(*) FROM public.media_ai_jobs WHERE kind = p_kind
      AND created_at >= day_start AND created_at < day_start + interval '24 hours') >= 100
  THEN RAISE EXCEPTION 'media_global_limit'; END IF;
  INSERT INTO public.media_ai_jobs(company_id, actor_id, request_id, request_hash, kind, property_id, photo_index, format, provider, model, source_images, source_video_url)
    VALUES(p_company_id, p_actor_id, p_request_id, p_request_hash, p_kind, p_property_id, p_photo_index, p_format, p_provider, p_model, gallery, previous_video)
    RETURNING * INTO job;
  RETURN jsonb_build_object('job', to_jsonb(job), 'reused', false);
END $$;

-- Preserve the demo signature. A real property must supply its original slot URL.
CREATE OR REPLACE FUNCTION public.reserve_media_ai_job(
 p_company_id uuid,p_actor_id uuid,p_request_id uuid,p_request_hash text,p_kind text,p_property_id text,p_photo_index integer,p_format text,p_provider text,p_model text
) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT public.reserve_media_ai_job(p_company_id,p_actor_id,p_request_id,p_request_hash,p_kind,p_property_id,p_photo_index,p_format,p_provider,p_model,NULL::text)
$$;

CREATE FUNCTION public.media_studio_properties(p_company_id uuid,p_actor_id uuid,p_property_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE result jsonb;
BEGIN
 PERFORM 1 FROM public.broker_accounts WHERE company_id=p_company_id AND id=p_actor_id AND active AND role='owner';
 IF NOT FOUND THEN RAISE EXCEPTION 'media_forbidden'; END IF;
 SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.title,p.id),'[]'::jsonb) INTO result FROM (
  SELECT id,code,title,coalesce(to_jsonb(images),'[]'::jsonb) AS images,video_url,status FROM public.properties
  WHERE company_id=p_company_id AND (p_property_id IS NULL OR id=p_property_id) ORDER BY title,id LIMIT 10001
 ) p;
 RETURN result;
END $$;

-- Explicit approval is idempotent and never overwrites a concurrent gallery edit.
CREATE FUNCTION public.approve_media_ai_job(p_company_id uuid,p_actor_id uuid,p_job_id uuid,p_public_url text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE j public.media_ai_jobs%ROWTYPE; p public.properties%ROWTYPE; suffix text; next_gallery jsonb;
BEGIN
 PERFORM 1 FROM public.broker_accounts WHERE company_id=p_company_id AND id=p_actor_id AND active AND role='owner' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'media_forbidden'; END IF;
 SELECT * INTO j FROM public.media_ai_jobs WHERE company_id=p_company_id AND actor_id=p_actor_id AND id=p_job_id FOR UPDATE;
 IF NOT FOUND OR j.property_id LIKE 'demo-%' THEN RAISE EXCEPTION 'media_not_found'; END IF;
 SELECT * INTO p FROM public.properties WHERE company_id=p_company_id AND id=j.property_id::uuid FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'media_not_found'; END IF;
 IF j.approved_at IS NOT NULL THEN RETURN to_jsonb(j); END IF;
 IF j.expires_at<=now() OR j.purged_at IS NOT NULL THEN RAISE EXCEPTION 'media_expired'; END IF;
 IF j.status<>'completed' THEN RAISE EXCEPTION 'media_not_ready'; END IF;
 suffix:='/storage/v1/object/public/'||CASE WHEN j.kind='photo' THEN 'property-images' ELSE 'property-videos' END||'/'||p_company_id::text||'/'||j.id::text||CASE WHEN j.kind='photo' THEN '.jpg' ELSE '.mp4' END;
 IF p_public_url IS NULL OR length(p_public_url)>2048 OR p_public_url !~ '^https://[a-zA-Z0-9.-]+/storage/v1/object/public/' OR right(p_public_url,length(suffix))<>suffix
 THEN RAISE EXCEPTION 'media_invalid_request'; END IF;
 IF j.source_images IS NULL OR coalesce(to_jsonb(p.images),'[]'::jsonb) IS DISTINCT FROM j.source_images
   OR (j.kind='video' AND p.video_url IS DISTINCT FROM j.source_video_url)
 THEN RAISE EXCEPTION 'media_property_changed'; END IF;
 IF j.kind='photo' THEN
  next_gallery:=jsonb_set(coalesce(to_jsonb(p.images),'[]'::jsonb),ARRAY[j.photo_index::text],to_jsonb(p_public_url),true);
  -- Populate only the images field through the actual table row type. PostgreSQL
  -- reconstructs text[] or JSONB without ALTER TYPE, array-literal concatenation,
  -- or updating any other property fields from the incomplete record.
  UPDATE public.properties SET images=(jsonb_populate_record(NULL::public.properties,jsonb_build_object('images',next_gallery))).images,
    updated_at=now() WHERE company_id=p_company_id AND id=p.id;
 ELSE
  UPDATE public.properties SET video_url=p_public_url,updated_at=now() WHERE company_id=p_company_id AND id=p.id;
 END IF;
 UPDATE public.media_ai_jobs SET approved_url=p_public_url,approved_at=now() WHERE company_id=p_company_id AND actor_id=p_actor_id AND id=j.id RETURNING * INTO j;
 RETURN to_jsonb(j);
END $$;
REVOKE ALL ON FUNCTION public.reserve_media_ai_job(uuid,uuid,uuid,text,text,text,integer,text,text,text,text),public.media_studio_properties(uuid,uuid,uuid),public.approve_media_ai_job(uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_media_ai_job(uuid,uuid,uuid,text,text,text,integer,text,text,text,text),public.media_studio_properties(uuid,uuid,uuid),public.approve_media_ai_job(uuid,uuid,uuid,text) TO service_role;

INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
VALUES('property-videos','property-videos',true,30000000,ARRAY['video/mp4'])
ON CONFLICT(id) DO NOTHING;
-- Never turn an existing private bucket public or expose its old objects.
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM storage.buckets WHERE id='property-videos' AND public=true AND file_size_limit=30000000 AND allowed_mime_types=ARRAY['video/mp4'])
 THEN RAISE EXCEPTION 'property_videos_configuration_conflict'; END IF;
END $$;
CREATE POLICY property_videos_no_browser_insert ON storage.objects AS RESTRICTIVE FOR INSERT TO anon,authenticated WITH CHECK(bucket_id<>'property-videos');
CREATE POLICY property_videos_no_browser_update ON storage.objects AS RESTRICTIVE FOR UPDATE TO anon,authenticated USING(bucket_id<>'property-videos') WITH CHECK(bucket_id<>'property-videos');
CREATE POLICY property_videos_no_browser_delete ON storage.objects AS RESTRICTIVE FOR DELETE TO anon,authenticated USING(bucket_id<>'property-videos');

CREATE OR REPLACE FUNCTION public.website_catalog(p_company_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
WITH overlays AS (
 SELECT r FROM public.crm_evolution_workspaces w CROSS JOIN LATERAL jsonb_array_elements(w.document->'records') r
 WHERE w.company_id=p_company_id AND r->>'kind'='properties'
), catalog AS (
 SELECT p.id::text id,jsonb_build_object('id',p.id,'code',p.code,'title',p.title,'description',p.description,'purpose',p.purpose,'price',p.price,
  'district',p.district,'city',p.city,'property_type',p.property_type,'bedrooms',p.bedrooms,'parking_spaces',p.parking_spaces,'area',p.area,
  'images',coalesce(to_jsonb(p.images),'[]'::jsonb),'video_url',p.video_url,'status',p.status,'features',coalesce((SELECT r->'data'->>'features' FROM overlays WHERE r->>'id'='property:'||p.id::text LIMIT 1),'')) item
 FROM public.properties p WHERE p.company_id=p_company_id AND p.status='Disponível'
 UNION ALL
 SELECT r->>'id',jsonb_build_object('id',r->>'id','code',r->'data'->>'code','title',r->'data'->>'name','description',r->'data'->>'description',
  'purpose',r->'data'->>'purpose','price',r->'data'->'price','district',r->'data'->>'district','city',r->'data'->>'city',
  'property_type',r->'data'->>'propertyType','bedrooms',r->'data'->'bedrooms','parking_spaces',r->'data'->'parkingSpaces','area',r->'data'->'area',
  'images',jsonb_build_array(r->'data'->>'photoUrl'),'status',r->'data'->>'status','features',r->'data'->>'features')
 FROM overlays WHERE NOT(r ? 'legacy') AND r->>'id' NOT LIKE 'property:%' AND r->'data'->>'status'='Disponível'
), bounded AS (SELECT * FROM catalog ORDER BY id LIMIT 10001)
SELECT coalesce(jsonb_agg(item ORDER BY id),'[]'::jsonb) FROM bounded
$$;

NOTIFY pgrst,'reload schema';
COMMIT;
