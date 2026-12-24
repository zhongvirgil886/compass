-- Owner web/main. Feature 956. Evaluation execution jobs, append-only judgments and immutable reports.
-- Up Migration
SET LOCAL lock_timeout = '2s';

CREATE TABLE web.evalops_job (
  job_id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  job_code text NOT NULL CHECK (char_length(btrim(job_code)) BETWEEN 1 AND 64),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 1 AND 128),
  comparison_mode text NOT NULL CHECK (comparison_mode IN ('single', 'compare')),
  is_pilot boolean NOT NULL DEFAULT false,
  sampling_config jsonb NOT NULL CHECK (jsonb_typeof(sampling_config) = 'object'),
  repeat_count integer NOT NULL CHECK (repeat_count BETWEEN 1 AND 3),
  target_config jsonb NOT NULL CHECK (jsonb_typeof(target_config) = 'object'),
  budget_config jsonb NOT NULL CHECK (jsonb_typeof(budget_config) = 'object'),
  status text NOT NULL CHECK (status IN ('queued', 'running', 'review_required', 'partial_failed', 'completed', 'cancelled')),
  cancel_reason text CHECK (cancel_reason IS NULL OR cancel_reason IN ('user_cancelled', 'budget_exceeded:token', 'budget_exceeded:cost', 'env_invalid', 'auth_revoked', 'dispatch_failed')),
  judgment_epoch integer NOT NULL DEFAULT 1 CHECK (judgment_epoch >= 1),
  cloned_from_report_id uuid,
  created_by uuid NOT NULL REFERENCES web.app_user(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, workspace_id, job_id),
  UNIQUE (tenant_id, workspace_id, idempotency_key),
  UNIQUE (tenant_id, workspace_id, job_code),
  FOREIGN KEY (tenant_id, workspace_id) REFERENCES web.workspace(tenant_id, id),
  CHECK ((status = 'cancelled' AND cancel_reason IS NOT NULL) OR status IN ('queued', 'running') OR cancel_reason IS NULL)
);

CREATE INDEX evalops_job_list_idx ON web.evalops_job (tenant_id, workspace_id, created_at DESC, job_id DESC);
CREATE INDEX evalops_job_active_idx ON web.evalops_job (tenant_id, workspace_id, status) WHERE status IN ('queued', 'running');

CREATE TABLE web.evalops_job_binding (
  binding_id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  job_id uuid NOT NULL,
  set_id uuid NOT NULL,
  set_version integer NOT NULL CHECK (set_version >= 1),
  method text NOT NULL CHECK (method IN ('route_intent', 'search_memory', 'run_search', 'run_answer')),
  method_version integer NOT NULL CHECK (method_version >= 1),
  partition text NOT NULL CHECK (partition IN ('validation', 'test')),
  standard_id uuid NOT NULL,
  standard_version integer NOT NULL CHECK (standard_version >= 1),
  judge_mode text NOT NULL CHECK (judge_mode IN ('rule', 'llm_judge', 'human')),
  pass_score numeric(5, 2) NOT NULL CHECK (pass_score BETWEEN 0 AND 100),
  selected_member_ids jsonb NOT NULL CHECK (jsonb_typeof(selected_member_ids) = 'array'),
  sample_count integer NOT NULL CHECK (sample_count >= 1),
  binding_snapshot jsonb NOT NULL CHECK (jsonb_typeof(binding_snapshot) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, workspace_id, job_id, binding_id),
  UNIQUE (job_id, set_id, set_version, partition),
  FOREIGN KEY (tenant_id, workspace_id, job_id) REFERENCES web.evalops_job(tenant_id, workspace_id, job_id),
  FOREIGN KEY (tenant_id, workspace_id, set_id, set_version) REFERENCES web.evalops_set_release(tenant_id, workspace_id, set_id, version),
  FOREIGN KEY (tenant_id, workspace_id, standard_id, standard_version) REFERENCES web.evalops_standard_version(tenant_id, workspace_id, standard_id, version)
);

CREATE TABLE web.evalops_job_item (
  job_item_id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  job_id uuid NOT NULL,
  binding_id uuid NOT NULL,
  trial_key text NOT NULL CHECK (char_length(trial_key) BETWEEN 1 AND 128),
  variant_id text NOT NULL CHECK (variant_id IN ('baseline', 'candidate')),
  membership_id uuid NOT NULL,
  case_id uuid NOT NULL,
  case_version integer NOT NULL CHECK (case_version >= 1),
  external_case_ref text,
  stratum text NOT NULL DEFAULT '',
  repeat_index integer NOT NULL CHECK (repeat_index BETWEEN 1 AND 3),
  input_env_digest text NOT NULL CHECK (char_length(input_env_digest) BETWEEN 1 AND 128),
  gold_id uuid NOT NULL,
  expectation_revision integer NOT NULL CHECK (expectation_revision >= 1),
  execution_status text NOT NULL CHECK (execution_status IN ('pending', 'queued', 'running', 'succeeded', 'failed', 'timed_out', 'cancelled')),
  grading_status text CHECK (grading_status IS NULL OR grading_status IN ('pending', 'running', 'completed', 'review_required', 'failed')),
  active_judgment_id uuid,
  latest_attempt_no integer NOT NULL DEFAULT 0 CHECK (latest_attempt_no >= 0),
  failure_code text,
  latency_ms integer CHECK (latency_ms IS NULL OR latency_ms >= 0),
  total_tokens integer NOT NULL DEFAULT 0 CHECK (total_tokens >= 0),
  exec_cost_microusd bigint NOT NULL DEFAULT 0 CHECK (exec_cost_microusd >= 0),
  retry_cost_microusd bigint NOT NULL DEFAULT 0 CHECK (retry_cost_microusd >= 0),
  judge_cost_microusd bigint NOT NULL DEFAULT 0 CHECK (judge_cost_microusd >= 0),
  cost_unknown boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, workspace_id, job_id, job_item_id),
  UNIQUE (job_id, trial_key),
  CHECK (execution_status = 'succeeded' OR grading_status IS NULL),
  FOREIGN KEY (tenant_id, workspace_id, job_id, binding_id) REFERENCES web.evalops_job_binding(tenant_id, workspace_id, job_id, binding_id),
  FOREIGN KEY (gold_id, expectation_revision) REFERENCES web.evalops_gold_revision(gold_id, expectation_revision)
);

CREATE INDEX evalops_job_item_state_idx ON web.evalops_job_item (job_id, execution_status, grading_status);
CREATE INDEX evalops_job_item_pair_idx ON web.evalops_job_item (job_id, binding_id, membership_id, repeat_index, variant_id);

CREATE TABLE web.evalops_judgment (
  judgment_id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  job_id uuid NOT NULL,
  job_item_id uuid NOT NULL,
  judgment_no integer NOT NULL CHECK (judgment_no >= 1),
  attempt_no integer NOT NULL CHECK (attempt_no >= 1),
  standard_id uuid NOT NULL,
  standard_version integer NOT NULL CHECK (standard_version >= 1),
  standard_digest text NOT NULL CHECK (char_length(standard_digest) BETWEEN 1 AND 128),
  source_kind text NOT NULL CHECK (source_kind IN ('rule', 'llm_judge', 'human_review')),
  judge_model text,
  judge_prompt_version text,
  reviewer_id uuid REFERENCES web.app_user(id),
  verdict text NOT NULL CHECK (verdict IN ('passed', 'failed', 'unjudged')),
  validity text NOT NULL CHECK (validity IN ('valid', 'invalid', 'unknown')),
  score numeric(5, 2) CHECK (score IS NULL OR score BETWEEN 0 AND 100),
  pass_score numeric(5, 2) NOT NULL CHECK (pass_score BETWEEN 0 AND 100),
  hard_gate_failed boolean NOT NULL DEFAULT false,
  confidence numeric(4, 3) CHECK (confidence IS NULL OR confidence BETWEEN 0 AND 1),
  review_trigger text,
  gates_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  checks_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  parts_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  ratings_json jsonb,
  reasons_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  evidence_refs_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  rationale text NOT NULL DEFAULT '',
  judge_tokens integer NOT NULL DEFAULT 0 CHECK (judge_tokens >= 0),
  judge_cost_microusd bigint NOT NULL DEFAULT 0 CHECK (judge_cost_microusd >= 0),
  judge_cost_unknown boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (job_item_id, judgment_id),
  UNIQUE (job_item_id, judgment_no),
  FOREIGN KEY (tenant_id, workspace_id, job_id, job_item_id) REFERENCES web.evalops_job_item(tenant_id, workspace_id, job_id, job_item_id),
  FOREIGN KEY (tenant_id, workspace_id, standard_id, standard_version) REFERENCES web.evalops_standard_version(tenant_id, workspace_id, standard_id, version)
);

CREATE INDEX evalops_judgment_job_idx ON web.evalops_judgment (job_id, created_at DESC);

ALTER TABLE web.evalops_job_item
  ADD CONSTRAINT evalops_job_item_active_judgment_fk
  FOREIGN KEY (job_item_id, active_judgment_id)
  REFERENCES web.evalops_judgment(job_item_id, judgment_id)
  DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE web.evalops_report (
  report_id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  report_code text NOT NULL CHECK (char_length(btrim(report_code)) BETWEEN 1 AND 64),
  job_id uuid NOT NULL,
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 160),
  comparison_mode text NOT NULL CHECK (comparison_mode IN ('single', 'compare')),
  is_pilot boolean NOT NULL,
  latest_revision integer NOT NULL DEFAULT 1 CHECK (latest_revision >= 1),
  conclusion text NOT NULL DEFAULT '',
  conclusion_updated_by uuid REFERENCES web.app_user(id),
  conclusion_updated_at timestamptz,
  created_by uuid NOT NULL REFERENCES web.app_user(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, workspace_id, report_id),
  UNIQUE (tenant_id, workspace_id, report_code),
  UNIQUE (job_id),
  FOREIGN KEY (tenant_id, workspace_id, job_id) REFERENCES web.evalops_job(tenant_id, workspace_id, job_id)
);

CREATE INDEX evalops_report_list_idx ON web.evalops_report (tenant_id, workspace_id, created_at DESC, report_id DESC);

ALTER TABLE web.evalops_job
  ADD CONSTRAINT evalops_job_cloned_report_fk
  FOREIGN KEY (tenant_id, workspace_id, cloned_from_report_id)
  REFERENCES web.evalops_report(tenant_id, workspace_id, report_id);

CREATE TABLE web.evalops_report_revision (
  report_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision >= 1),
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  judgment_epoch integer NOT NULL CHECK (judgment_epoch >= 1),
  recommendation text NOT NULL CHECK (recommendation IN ('go', 'hold', 'no_go')),
  recommendation_reason text NOT NULL,
  snapshot_json jsonb NOT NULL CHECK (jsonb_typeof(snapshot_json) = 'object'),
  created_by uuid NOT NULL REFERENCES web.app_user(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (report_id, revision),
  FOREIGN KEY (tenant_id, workspace_id, report_id) REFERENCES web.evalops_report(tenant_id, workspace_id, report_id)
);

GRANT SELECT, INSERT, UPDATE ON web.evalops_job, web.evalops_job_item TO compass_web_runtime;
GRANT SELECT, INSERT ON web.evalops_job_binding, web.evalops_judgment, web.evalops_report_revision TO compass_web_runtime;
GRANT SELECT, INSERT ON web.evalops_report TO compass_web_runtime;
GRANT UPDATE (latest_revision, conclusion, conclusion_updated_by, conclusion_updated_at) ON web.evalops_report TO compass_web_runtime;

-- Down Migration
DO $$ BEGIN RAISE EXCEPTION 'Restore the verified web/main backup to recover the previous version'; END $$;
