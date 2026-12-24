-- Owner web/main. Feature 954. 0017 -> 0018. Existing releases and jobs remain unchanged.
-- Up Migration
SET LOCAL lock_timeout = '2s';

CREATE TABLE web.evalops_set_default (
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  set_id uuid NOT NULL,
  standard_id uuid,
  standard_version integer,
  updated_by uuid NOT NULL REFERENCES web.app_user(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,workspace_id,set_id),
  FOREIGN KEY (tenant_id,workspace_id,set_id)
    REFERENCES web.evalops_set (tenant_id,workspace_id,set_id),
  FOREIGN KEY (tenant_id,workspace_id,standard_id,standard_version)
    REFERENCES web.evalops_standard_version (tenant_id,workspace_id,standard_id,version),
  CHECK ((standard_id IS NULL) = (standard_version IS NULL))
);

GRANT SELECT, INSERT, UPDATE (standard_id,standard_version,updated_by,updated_at)
  ON web.evalops_set_default TO compass_web_runtime;

-- Down Migration
DO $$ BEGIN RAISE EXCEPTION 'Restore the verified web/main backup to recover the previous version'; END $$;
