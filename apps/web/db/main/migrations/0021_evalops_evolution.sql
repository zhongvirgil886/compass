-- Owner web/main. Feature 955. PostgreSQL 17. 0020 -> 0021.
-- Up Migration
SET LOCAL lock_timeout = '2s';

-- 1) Badcase 主表（无独立簇表，由三元组索引实时 GROUP BY）
CREATE TABLE web.evalops_badcase (
  badcase_id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  badcase_code text NOT NULL CHECK (char_length(btrim(badcase_code)) BETWEEN 1 AND 64),
  source_kind text NOT NULL CHECK (source_kind IN ('prod_anomaly', 'user_feedback', 'eval_failure', 'manual')),
  source_ref text NOT NULL CHECK (char_length(btrim(source_ref)) BETWEEN 1 AND 256),
  source_run_id uuid NULL,
  source_job_id uuid NULL,
  source_job_item_id uuid NULL,
  source_set_id uuid NULL,
  source_case_id uuid NULL,
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 200),
  question text NOT NULL CHECK (char_length(btrim(question)) BETWEEN 1 AND 4000),
  question_norm_hash char(64) NOT NULL,
  actual_answer text NOT NULL DEFAULT '' CHECK (char_length(actual_answer) <= 12000),
  expected_behavior text NOT NULL DEFAULT '' CHECK (char_length(expected_behavior) <= 4000),
  context_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  failure_type text NULL CHECK (
    failure_type IS NULL OR failure_type IN ('intent','semantic','retrieval','sql','reasoning','tool','output')
  ),
  root_cause_category text NULL CHECK (
    root_cause_category IS NULL OR root_cause_category IN ('prompt','skill','tool','semantic_data','model','runtime')
  ),
  affected_asset_path text NULL CHECK (affected_asset_path IS NULL OR char_length(affected_asset_path) <= 512),
  severity text NOT NULL DEFAULT 'medium' CHECK (severity IN ('low','medium','high','critical')),
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','analyzing','pending_review','confirmed','rejected')),
  evaluability text NOT NULL DEFAULT 'unassessed' CHECK (evaluability IN ('unassessed','evaluable','diagnostic_only')),
  promoted_set_id uuid NULL,
  promoted_case_id uuid NULL,
  promoted_membership_id uuid NULL,
  latest_analysis_id uuid NULL,
  reviewed_by uuid NULL REFERENCES web.app_user(id),
  reviewed_at timestamptz NULL,
  review_note text NOT NULL DEFAULT '' CHECK (char_length(review_note) <= 2000),
  created_by uuid NOT NULL REFERENCES web.app_user(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, workspace_id, badcase_id),
  UNIQUE (tenant_id, workspace_id, badcase_code),
  UNIQUE (tenant_id, workspace_id, source_kind, source_ref),
  FOREIGN KEY (tenant_id, workspace_id) REFERENCES web.workspace(tenant_id, id)
);

CREATE INDEX evalops_badcase_list_idx
  ON web.evalops_badcase(tenant_id, workspace_id, status, updated_at DESC, badcase_id);
CREATE INDEX evalops_badcase_cluster_idx
  ON web.evalops_badcase(tenant_id, workspace_id, affected_asset_path, failure_type, root_cause_category);

-- 2) Chat 用户反馈（仅需 module.analysis + Agent 权威归属核验）
CREATE TABLE web.analysis_run_feedback (
  feedback_id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  run_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES web.app_user(id),
  attitude text NOT NULL CHECK (attitude IN ('helpful', 'issue')),
  reason_code text NULL CHECK (
    reason_code IS NULL OR reason_code IN (
      'inaccurate_number', 'metric_mismatch', 'overclaim_reasoning', 'delivery_gap', 'other'
    )
  ),
  expected_behavior text NOT NULL DEFAULT '' CHECK (char_length(expected_behavior) <= 4000),
  question_excerpt text NOT NULL DEFAULT '' CHECK (char_length(question_excerpt) <= 2000),
  answer_excerpt text NOT NULL DEFAULT '' CHECK (char_length(answer_excerpt) <= 4000),
  badcase_id uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, workspace_id, run_id, user_id),
  FOREIGN KEY (tenant_id, workspace_id) REFERENCES web.workspace(tenant_id, id),
  FOREIGN KEY (tenant_id, workspace_id, badcase_id)
    REFERENCES web.evalops_badcase(tenant_id, workspace_id, badcase_id)
);

CREATE INDEX analysis_run_feedback_run_idx
  ON web.analysis_run_feedback(tenant_id, workspace_id, run_id, updated_at DESC);

-- 3) AI 诊断不可变快照（append-only：仅授 SELECT, INSERT）
CREATE TABLE web.evalops_badcase_analysis (
  analysis_id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  badcase_id uuid NOT NULL,
  provider_id uuid NOT NULL,
  model_label text NOT NULL CHECK (char_length(btrim(model_label)) BETWEEN 1 AND 160),
  is_badcase boolean NOT NULL,
  failure_type text NOT NULL CHECK (failure_type IN ('intent','semantic','retrieval','sql','reasoning','tool','output')),
  root_cause_category text NOT NULL CHECK (root_cause_category IN ('prompt','skill','tool','semantic_data','model','runtime')),
  root_cause_description text NOT NULL CHECK (char_length(btrim(root_cause_description)) BETWEEN 1 AND 4000),
  affected_asset_type text NULL CHECK (affected_asset_type IS NULL OR affected_asset_type IN ('prompt','skill')),
  affected_asset_path text NULL CHECK (affected_asset_path IS NULL OR char_length(affected_asset_path) <= 512),
  evidence_json jsonb NOT NULL CHECK (jsonb_typeof(evidence_json) = 'array'),
  severity text NOT NULL CHECK (severity IN ('low','medium','high','critical')),
  confidence numeric(4,3) NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  low_confidence boolean NOT NULL,
  suggested_action_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid NOT NULL REFERENCES web.app_user(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, workspace_id, badcase_id)
    REFERENCES web.evalops_badcase(tenant_id, workspace_id, badcase_id)
);

CREATE INDEX evalops_badcase_analysis_bc_idx
  ON web.evalops_badcase_analysis(tenant_id, workspace_id, badcase_id, created_at DESC);

-- 4) Badcase → 评测集晋升提案追溯（append-only：仅授 SELECT, INSERT）
CREATE TABLE web.evalops_dataset_proposal (
  proposal_id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  badcase_id uuid NOT NULL,
  evaluability text NOT NULL CHECK (evaluability IN ('evaluable', 'diagnostic_only')),
  target_set_id uuid NULL,
  target_set_version integer NULL CHECK (target_set_version IS NULL OR target_set_version > 0),
  created_case_id uuid NULL,
  created_membership_id uuid NULL,
  status text NOT NULL CHECK (status IN ('promoted', 'diagnostic_only', 'rejected')),
  note text NOT NULL DEFAULT '' CHECK (char_length(note) <= 2000),
  created_by uuid NOT NULL REFERENCES web.app_user(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    status <> 'promoted' OR (
      target_set_id IS NOT NULL AND created_case_id IS NOT NULL AND created_membership_id IS NOT NULL
    )
  ),
  FOREIGN KEY (tenant_id, workspace_id, badcase_id)
    REFERENCES web.evalops_badcase(tenant_id, workspace_id, badcase_id),
  FOREIGN KEY (tenant_id, workspace_id, target_set_id)
    REFERENCES web.evalops_set(tenant_id, workspace_id, set_id)
);

CREATE INDEX evalops_dataset_proposal_bc_idx
  ON web.evalops_dataset_proposal(tenant_id, workspace_id, badcase_id, created_at DESC);
CREATE UNIQUE INDEX uq_evalops_dataset_proposal_promoted
  ON web.evalops_dataset_proposal(tenant_id, workspace_id, badcase_id, target_set_id)
  WHERE status = 'promoted';

-- 5) 进化任务主表（锁死基线指纹、smoke_case_ids、Holdout 限 1 次与最大 3 轮）
CREATE TABLE web.evalops_evolution_task (
  task_id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  task_code text NOT NULL CHECK (char_length(btrim(task_code)) BETWEEN 1 AND 64),
  idempotency_key text NOT NULL CHECK (char_length(btrim(idempotency_key)) BETWEEN 1 AND 128),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 1000),
  target_asset_type text NOT NULL CHECK (target_asset_type IN ('prompt', 'skill')),
  target_asset_path text NOT NULL CHECK (char_length(btrim(target_asset_path)) BETWEEN 1 AND 512),
  baseline_snapshot_no integer NOT NULL CHECK (baseline_snapshot_no > 0),
  baseline_generation_id bigint NOT NULL CHECK (baseline_generation_id > 0),
  baseline_file_version bigint NOT NULL CHECK (baseline_file_version > 0),
  baseline_file_sha256 char(64) NOT NULL,
  baseline_context_digest char(64) NOT NULL,
  baseline_body text NOT NULL,
  set_id uuid NOT NULL,
  set_version integer NOT NULL CHECK (set_version > 0),
  method text NOT NULL CHECK (method IN ('run_answer', 'run_search')),
  standard_id uuid NOT NULL,
  standard_version integer NOT NULL CHECK (standard_version > 0),
  provider_id uuid NOT NULL,
  judge_provider_id uuid NOT NULL,
  smoke_case_ids uuid[] NOT NULL DEFAULT '{}',
  objective_config jsonb NOT NULL CHECK (jsonb_typeof(objective_config) = 'object'),
  source_badcase_ids uuid[] NOT NULL DEFAULT '{}',
  holdout_contaminated boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'created' CHECK (
    status IN (
      'created','generating','evaluating','candidate_selected','human_review',
      'holdout_evaluating','ready_for_release','released','failed','rejected','cancelled','rolled_back'
    )
  ),
  current_round integer NOT NULL DEFAULT 0 CHECK (current_round BETWEEN 0 AND 3),
  max_rounds integer NOT NULL DEFAULT 3 CHECK (max_rounds BETWEEN 1 AND 3),
  selected_candidate_id uuid NULL,
  holdout_runs_count integer NOT NULL DEFAULT 0 CHECK (holdout_runs_count BETWEEN 0 AND 1),
  holdout_failed_locked boolean NOT NULL DEFAULT false,
  baseline_smoke_job_id uuid NULL,
  baseline_validation_job_id uuid NULL,
  baseline_holdout_job_id uuid NULL,
  human_guidance text NOT NULL DEFAULT '' CHECK (char_length(human_guidance) <= 2000),
  last_error text NULL,
  review_checklist_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  review_note text NOT NULL DEFAULT '' CHECK (char_length(review_note) <= 2000),
  reviewed_by uuid NULL REFERENCES web.app_user(id),
  reviewed_at timestamptz NULL,
  previous_snapshot_no integer NULL CHECK (previous_snapshot_no IS NULL OR previous_snapshot_no > 0),
  released_snapshot_no integer NULL CHECK (released_snapshot_no IS NULL OR released_snapshot_no > 0),
  released_file_version bigint NULL CHECK (released_file_version IS NULL OR released_file_version > 0),
  released_by uuid NULL REFERENCES web.app_user(id),
  released_at timestamptz NULL,
  rollback_snapshot_no integer NULL CHECK (rollback_snapshot_no IS NULL OR rollback_snapshot_no > 0),
  rollback_reason text NULL CHECK (rollback_reason IS NULL OR char_length(rollback_reason) <= 2000),
  rolled_back_by uuid NULL REFERENCES web.app_user(id),
  rolled_back_at timestamptz NULL,
  created_by uuid NOT NULL REFERENCES web.app_user(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid NOT NULL REFERENCES web.app_user(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (current_round <= max_rounds),
  CHECK (
    status <> 'released' OR (
      released_snapshot_no IS NOT NULL AND released_file_version IS NOT NULL AND released_by IS NOT NULL
    )
  ),
  UNIQUE (tenant_id, workspace_id, task_id),
  UNIQUE (tenant_id, workspace_id, task_code),
  UNIQUE (tenant_id, workspace_id, idempotency_key),
  FOREIGN KEY (tenant_id, workspace_id) REFERENCES web.workspace(tenant_id, id),
  FOREIGN KEY (tenant_id, workspace_id, set_id, set_version)
    REFERENCES web.evalops_set_release(tenant_id, workspace_id, set_id, version),
  FOREIGN KEY (tenant_id, workspace_id, standard_id, standard_version)
    REFERENCES web.evalops_standard_version(tenant_id, workspace_id, standard_id, version)
);

CREATE INDEX evalops_evolution_task_list_idx
  ON web.evalops_evolution_task(tenant_id, workspace_id, created_at DESC, task_id);
CREATE INDEX evalops_evolution_task_poll_idx
  ON web.evalops_evolution_task(status, updated_at)
  WHERE status IN ('evaluating', 'holdout_evaluating');
CREATE INDEX evalops_evolution_task_set_holdout_idx
  ON web.evalops_evolution_task(tenant_id, workspace_id, set_id, set_version)
  WHERE holdout_runs_count > 0;

-- 6) 进化候选表（Diff 始终相对 task.baseline_body）
CREATE TABLE web.evalops_evolution_candidate (
  candidate_id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  task_id uuid NOT NULL,
  round_no integer NOT NULL CHECK (round_no BETWEEN 1 AND 3),
  candidate_code text NOT NULL CHECK (char_length(btrim(candidate_code)) BETWEEN 1 AND 32),
  operation text NOT NULL DEFAULT 'revise' CHECK (operation IN ('revise', 'skip')),
  suggested_target_path text NULL CHECK (suggested_target_path IS NULL OR char_length(suggested_target_path) <= 512),
  hypothesis text NOT NULL CHECK (char_length(btrim(hypothesis)) BETWEEN 1 AND 2000),
  lesson_summary text NULL CHECK (lesson_summary IS NULL OR char_length(lesson_summary) <= 2000),
  candidate_body text NOT NULL,
  content_sha256 char(64) NOT NULL,
  diff_unified text NOT NULL,
  guardrail_passed boolean NOT NULL,
  guardrail_errors jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(guardrail_errors) = 'array'),
  status text NOT NULL DEFAULT 'generated' CHECK (
    status IN (
      'generated','rejected_guardrail','smoke_failed','incomplete_eval',
      'evaluated','selected','released','rejected'
    )
  ),
  smoke_comparison_json jsonb NULL,
  validation_comparison_json jsonb NULL,
  holdout_comparison_json jsonb NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, workspace_id, candidate_id),
  UNIQUE (task_id, round_no, candidate_code),
  FOREIGN KEY (tenant_id, workspace_id, task_id)
    REFERENCES web.evalops_evolution_task(tenant_id, workspace_id, task_id)
);

CREATE INDEX evalops_evolution_candidate_task_idx
  ON web.evalops_evolution_candidate(tenant_id, workspace_id, task_id, round_no, candidate_code);

-- 7) 串行实验映射表（部分唯一索引强制单任务同时至多 1 个活跃 EvalOps Job）
CREATE TABLE web.evalops_evolution_experiment (
  evo_exp_id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  task_id uuid NOT NULL,
  candidate_id uuid NULL,
  round_no integer NOT NULL CHECK (round_no BETWEEN 1 AND 3),
  stage text NOT NULL CHECK (
    stage IN (
      'baseline_smoke','candidate_smoke','baseline_validation',
      'candidate_validation','baseline_holdout','candidate_holdout'
    )
  ),
  queue_order integer NOT NULL CHECK (queue_order >= 0),
  status text NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending','dispatched','completed','failed','incomplete','cancelled')
  ),
  evalops_job_id uuid NULL,
  evalops_report_id uuid NULL,
  consumed_hits integer NULL,
  total_trials integer NULL,
  error_message text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((stage LIKE 'baseline_%') = (candidate_id IS NULL)),
  FOREIGN KEY (tenant_id, workspace_id, task_id)
    REFERENCES web.evalops_evolution_task(tenant_id, workspace_id, task_id),
  FOREIGN KEY (tenant_id, workspace_id, candidate_id)
    REFERENCES web.evalops_evolution_candidate(tenant_id, workspace_id, candidate_id),
  FOREIGN KEY (tenant_id, workspace_id, evalops_job_id)
    REFERENCES web.evalops_job(tenant_id, workspace_id, job_id),
  FOREIGN KEY (tenant_id, workspace_id, evalops_report_id)
    REFERENCES web.evalops_report(tenant_id, workspace_id, report_id)
);

CREATE UNIQUE INDEX uq_evolution_exp_single_active
  ON web.evalops_evolution_experiment(task_id)
  WHERE status = 'dispatched';
CREATE INDEX evalops_evolution_exp_task_idx
  ON web.evalops_evolution_experiment(tenant_id, workspace_id, task_id, queue_order);
CREATE INDEX evalops_evolution_exp_job_idx
  ON web.evalops_evolution_experiment(evalops_job_id)
  WHERE evalops_job_id IS NOT NULL;

-- 全部 7 张表的 compass_web_runtime 精确最小列级授权（无 DELETE / 无 DDL）
GRANT SELECT, INSERT, UPDATE (
  actual_answer, expected_behavior, context_json, failure_type, root_cause_category,
  affected_asset_path, severity, status, evaluability, promoted_set_id, promoted_case_id,
  promoted_membership_id, latest_analysis_id, reviewed_by, reviewed_at, review_note, updated_at
) ON web.evalops_badcase TO compass_web_runtime;

GRANT SELECT, INSERT, UPDATE (
  attitude, reason_code, expected_behavior, question_excerpt, answer_excerpt, badcase_id, updated_at
) ON web.analysis_run_feedback TO compass_web_runtime;

GRANT SELECT, INSERT ON web.evalops_badcase_analysis TO compass_web_runtime;
GRANT SELECT, INSERT ON web.evalops_dataset_proposal TO compass_web_runtime;

GRANT SELECT, INSERT, UPDATE (
  revision, holdout_contaminated, status, current_round, selected_candidate_id,
  holdout_runs_count, holdout_failed_locked, baseline_smoke_job_id,
  baseline_validation_job_id, baseline_holdout_job_id, human_guidance, last_error,
  review_checklist_json, review_note, reviewed_by, reviewed_at,
  previous_snapshot_no, released_snapshot_no, released_file_version, released_by, released_at,
  rollback_snapshot_no, rollback_reason, rolled_back_by, rolled_back_at,
  updated_by, updated_at
) ON web.evalops_evolution_task TO compass_web_runtime;

GRANT SELECT, INSERT, UPDATE (
  status, smoke_comparison_json, validation_comparison_json, holdout_comparison_json, updated_at
) ON web.evalops_evolution_candidate TO compass_web_runtime;

GRANT SELECT, INSERT, UPDATE (
  status, evalops_job_id, evalops_report_id, consumed_hits, total_trials, error_message, updated_at
) ON web.evalops_evolution_experiment TO compass_web_runtime;

-- Down Migration
DO $$ BEGIN RAISE EXCEPTION 'Restore the verified web/main backup to recover the previous version'; END $$;
