-- Owner web/main. Feature 957. Standard definitions only, no historical backfill.
-- Up Migration
SET LOCAL lock_timeout = '2s';

CREATE TABLE web.evalops_standard_version (
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  standard_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  base_version integer,
  status text NOT NULL CHECK (status IN ('draft', 'published')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  definition jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
  created_by uuid NOT NULL REFERENCES web.app_user(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid NOT NULL REFERENCES web.app_user(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  retired_at timestamptz,
  retired_reason text,
  PRIMARY KEY (tenant_id, workspace_id, standard_id, version),
  FOREIGN KEY (tenant_id, workspace_id) REFERENCES web.workspace(tenant_id,id),
  FOREIGN KEY (tenant_id, workspace_id, standard_id, base_version)
    REFERENCES web.evalops_standard_version (tenant_id, workspace_id, standard_id, version),
  CHECK ((version = 1 AND base_version IS NULL) OR
         (version > 1 AND base_version IS NOT NULL AND base_version BETWEEN 1 AND version - 1)),
  CHECK ((status = 'draft' AND published_at IS NULL AND retired_at IS NULL) OR
         (status = 'published' AND published_at IS NOT NULL)),
  CHECK ((retired_at IS NULL AND retired_reason IS NULL) OR
         (retired_at IS NOT NULL AND retired_reason IS NOT NULL AND length(btrim(retired_reason)) BETWEEN 1 AND 500))
);

CREATE UNIQUE INDEX evalops_standard_one_draft ON web.evalops_standard_version
  (tenant_id, workspace_id, standard_id) WHERE status = 'draft';

CREATE FUNCTION web.protect_standard_version() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' OR NEW.revision <> 1 OR
       (NEW.base_version IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM web.evalops_standard_version p
          WHERE (p.tenant_id,p.workspace_id,p.standard_id,p.version) =
                (NEW.tenant_id,NEW.workspace_id,NEW.standard_id,NEW.base_version)
            AND p.status = 'published' AND p.definition->>'method' = NEW.definition->>'method'
       )) THEN
      RAISE EXCEPTION 'Invalid standard draft origin' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD.status = 'published' THEN
    IF OLD.retired_at IS NOT NULL OR NEW.retired_at IS NULL OR NEW.revision <> OLD.revision + 1
       OR (to_jsonb(NEW) - ARRAY['retired_at','retired_reason','revision'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['retired_at','retired_reason','revision']) THEN
      RAISE EXCEPTION 'Published standard is immutable' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.retired_at IS NOT NULL OR NEW.revision <> OLD.revision + 1 OR
        (NEW.tenant_id,NEW.workspace_id,NEW.standard_id,NEW.version,NEW.base_version,
         NEW.created_by,NEW.created_at,NEW.definition->>'method')
    IS DISTINCT FROM
        (OLD.tenant_id,OLD.workspace_id,OLD.standard_id,OLD.version,OLD.base_version,
         OLD.created_by,OLD.created_at,OLD.definition->>'method') THEN
    RAISE EXCEPTION 'Invalid standard revision' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$;

CREATE TRIGGER evalops_standard_immutable BEFORE INSERT OR UPDATE ON web.evalops_standard_version
  FOR EACH ROW EXECUTE FUNCTION web.protect_standard_version();

GRANT SELECT, INSERT, UPDATE ON web.evalops_standard_version TO compass_web_runtime;

-- Down Migration
DO $$ BEGIN RAISE EXCEPTION 'Restore the verified web/main backup to recover the previous version'; END $$;
