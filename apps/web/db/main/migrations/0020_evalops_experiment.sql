-- Owner web/main. Feature 956. PostgreSQL 17. 0019 -> 0020.
-- Up Migration
SET LOCAL lock_timeout = '2s';

CREATE TABLE web.evalops_experiment (
  experiment_id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  description text NOT NULL CHECK (char_length(description) <= 1000),
  input jsonb NOT NULL CHECK (
    jsonb_typeof(input) = 'object' AND input ?& ARRAY['bindings','mode','targetA','budget']
    AND input->>'mode' = 'single' AND jsonb_typeof(input->'bindings') = 'array'
    AND jsonb_array_length(input->'bindings') = 1
  ),
  created_by uuid NOT NULL REFERENCES web.app_user(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid NOT NULL REFERENCES web.app_user(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id,workspace_id) REFERENCES web.workspace(tenant_id,id)
);

CREATE INDEX evalops_experiment_list_idx
  ON web.evalops_experiment(tenant_id,workspace_id,updated_at DESC,experiment_id);
GRANT SELECT, INSERT, UPDATE (revision,name,description,input,updated_by,updated_at)
  ON web.evalops_experiment TO compass_web_runtime;

-- Down Migration
DO $$ BEGIN RAISE EXCEPTION 'Restore the verified web/main backup to recover the previous version'; END $$;
