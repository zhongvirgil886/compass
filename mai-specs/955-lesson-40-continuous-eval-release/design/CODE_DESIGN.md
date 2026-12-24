# 第 40 课｜受控自进化（Evolution Pipeline MVP）代码设计附录（for review check · v2）

> 对应主方案：[TECH_DESIGN.md](TECH_DESIGN.md) · 产品规格：[PRD.md](../spec/PRD.md)
> 说明：以下全部片段为**供架构与 EvalOps 严谨性评审的修订版设计示意代码（未写入生产源码）**，已完整响应 Design Review Round 1 全部 P0/P1/P2 发现，关键不变量、锁序、复合外键、全表授权与边界数学公式均无省略。

---

## 1. 数据库迁移与不变量

### 1.1 `web/main` 完整 7 表迁移与最小权限矩阵（拟新增 `apps/web/db/main/migrations/0021_evalops_evolution.sql`）

```sql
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
```

### 1.2 `agent/main` 迁移 `0027_promptops_controlled_release.py`（严格对齐 `0026` 编号体系）

```python
# apps/agent/migrations/versions/0027_promptops_controlled_release.py
revision = "0027"
down_revision = "0026"
branch_labels = None
depends_on = None

def upgrade() -> None:
    op.drop_constraint("ck_prompt_snapshot", "prompt_generation", type_="check")
    op.create_check_constraint(
        "ck_prompt_snapshot",
        "prompt_generation",
        "(action = 'file' AND snapshot_no IS NULL) OR "
        "(action IN ('all','restore','controlled_release','controlled_rollback') "
        "AND snapshot_no > 0 AND snapshot_no IS NOT NULL)",
    )

def downgrade() -> None:
    op.drop_constraint("ck_prompt_snapshot", "prompt_generation", type_="check")
    op.create_check_constraint(
        "ck_prompt_snapshot",
        "prompt_generation",
        "(action = 'file' AND snapshot_no IS NULL) OR "
        "(action IN ('all','restore') AND snapshot_no > 0 AND snapshot_no IS NOT NULL)",
    )
# 同步更新：apps/agent/src/compass_agent/runtime/deployment.py -> REVISION = "0027"
```

---

## 2. EvalOps 执行适配器真实契约适配与双侧追踪

> 修改文件：`apps/agent/src/compass_agent/routing/service.py`、`evalops/adapters.py`、`evalops/runtime_observation.py`；新增 `promptops/guardrails.py`、`evalops/evolution_assets.py`

```python
# 1) RoutingService.select_route 增加无副作用 predict_deliverable 参数（routing/service.py）
async def select_route(
    self,
    command: AnalysisRunInput,
    context: TrustedContext,
    *,
    predict_deliverable: bool = False,
) -> SelectedRoute:
    # 原有 managed 仍绑定 ExecutionJournal，不触发 prefetch_prompts / finish_delivery
    managed = bool(getattr(current_execution.get(), "context_binding", None) or {})
    want_deliverable = managed or predict_deliverable
    # 当 want_deliverable=True 但 managed=False 时，仅在路由分类 prompt 中请求 deliverable 枚举，
    # 不调用 current_execution.get().prefetch_prompts(...) 或 call_classifier(...)
    ...
```

```python
# 2) 双侧消费追踪器（构造在 run_agent_runtime_adapter 的 for turn_idx 循环之外！）
class _TrackingPromptReader:
    def __init__(
        self,
        loaded: dict[str, str],
        target_paths: frozenset[str],
        override_paths: frozenset[str],
    ):
        self._loaded = loaded
        self._target_paths = target_paths
        self._override_paths = override_paths
        self.consumed_targets: set[str] = set()
        self.consumed_overrides: set[str] = set()

    def read(self, path: str) -> str:
        if path in self._target_paths:
            self.consumed_targets.add(path)
        if path in self._override_paths:
            self.consumed_overrides.add(path)
        return self._loaded[path] if path in self._loaded else factory_text(path)


# 3) 对齐生产 skills/runtime.py 与 tools/builtin/load_skill 真实契约的内存 Skill 加载器
class _InMemorySkillRuntime:
    def __init__(
        self,
        loaded_files: dict[str, str],
        *,
        capability_grants: frozenset[str],
        target_paths: frozenset[str],
        override_paths: frozenset[str],
        consumed_targets: set[str],
        consumed_overrides: set[str],
    ):
        scripted_slugs = {
            p.split("/", 2)[1]
            for p in loaded_files
            if p.startswith("skills/") and ("/skill.yaml" in p or "/scripts/" in p)
        }
        skill_files = {
            p: b for p, b in loaded_files.items()
            if p.startswith("skills/") and p.split("/", 2)[1] not in scripted_slugs
        }
        manifests, errors = build_skill_manifests(skill_files)
        if errors:
            raise ModelError("env_invalid", 422)
        self._manifests = manifests
        self._capability_grants = capability_grants
        self._target_paths = target_paths
        self._override_paths = override_paths
        self._consumed_targets = consumed_targets
        self._consumed_overrides = consumed_overrides
        self._active_slugs: list[str] = []
        self._read_refs: dict[str, set[str]] = {}
        self.loaded_skill_ids: list[str] = []

    def resolve_for_turn(self, *, task: str, scene_id: str) -> SkillEligibilityResult:
        # 严格调用 skills/runtime.py:37-46 真实 5 关键字参数签名
        return resolve_eligible_skills(
            self._manifests,
            scope_profile="platform",
            task=task,
            scene_id=scene_id,
            caller_role="main",
            capability_grants=self._capability_grants,
        )

    async def execute_load_skill(
        self, parsed: LoadSkillInput, _exec_ctx: ToolExecutionContext
    ) -> ExecutionReceipt:
        slug = parsed.skill_id.removeprefix("builtin:").strip()
        rel = (parsed.path or "").strip() or None
        canonical_id = f"builtin:{slug}"
        manifest = self._manifests.get(canonical_id)
        if manifest is None:
            raise ActionableToolRejected(
                "skill_not_found",
                f"技能 '{slug}' 不存在或当前未开放。",
                next_action="请从 available_skills 中选择有效技能 ID。",
            )
        if rel is None:
            if slug not in self._active_slugs and len(self._active_slugs) >= MAX_ACTIVE_SKILLS_PER_RUN:
                raise ActionableToolRejected(
                    "skill_limit_exceeded",
                    f"单次运行最多激活 {MAX_ACTIVE_SKILLS_PER_RUN} 个技能。",
                    next_action="请使用已激活技能继续分析。",
                )
            already = slug in self._active_slugs
            if not already:
                self._active_slugs.append(slug)
                self.loaded_skill_ids.append(canonical_id)
            full_path = f"skills/{slug}/SKILL.md"
            if full_path in self._target_paths:
                self._consumed_targets.add(full_path)
            if full_path in self._override_paths:
                self._consumed_overrides.add(full_path)
            payload = {
                "status": "already_active" if already else "activated",
                "skillId": canonical_id,
                "body": manifest.body_markdown,
                "availableFiles": [str(f["path"]) for f in manifest.reference_files],
                "unlockedTools": [],
                "nextAction": "请按规程执行分析，如需分解手册可调用 load_skill(skill_id, path)。",
            }
            return ExecutionReceipt(exec_ctx.call_id, "ok", "not_started", payload=payload)

        if slug not in self._active_slugs:
            raise ActionableToolRejected(
                ActionableToolError(
                    code="skill_not_activated",
                    message=f"请先调用 load_skill(skill_id='{slug}') 激活技能后再读取 '{rel}'。",
                    next_action=f"先调用 load_skill(skill_id='{slug}')。",
                )
            )
        content = manifest.files_by_relpath.get(rel)
        if content is None:
            raise ActionableToolRejected(
                ActionableToolError(
                    code="reference_not_found",
                    message=f"参考文件 '{rel}' 不存在。",
                    next_action="请从 availableFiles 中选择有效相对路径。",
                )
            )
        seen = self._read_refs.setdefault(slug, set())
        already_read = rel in seen
        seen.add(rel)
        full_path = f"skills/{slug}/{rel}"
        if full_path in self._target_paths:
            self._consumed_targets.add(full_path)
        if full_path in self._override_paths:
            self._consumed_overrides.add(full_path)
        if already_read:
            return ExecutionReceipt(
                exec_ctx.call_id,
                "ok",
                "not_started",
                payload={
                    "status": "already_loaded_in_run",
                    "skillId": canonical_id,
                    "path": rel,
                    "nextAction": "该参考文件本轮已加载，请直接依据前文内容继续分析。",
                },
            )
        return ExecutionReceipt(
            exec_ctx.call_id,
            "ok",
            "not_started",
            payload={
                "status": "loaded",
                "skillId": canonical_id,
                "path": rel,
                "content": content,
            },
        )
```

```python
# 4) TrialRunService 覆写 tool_catalog 与 execute_turn（runtime_observation.py）
# - 仅当 evolution_targets 非空时启用，第 39 课普通试次 100% 不变
# - execute_turn 开头将 prompt_text(f"tasks/{resolved_task}/system.md") 与 eligibility.l1_catalog_markdown
#   注入 state.messages[0].content
# - tool_catalog 在 skill_runtime 非空时向 CatalogContext 注入 capabilities | {"skill_loader"} 与 skill_loader=skill_runtime.execute_load_skill
# - TrialTrace.observe 将 "load_skill" 与 "todo_write" 同列为元工具，不计入 first_business_action 与业务 sources
```

---

## 3. 配对四分类对比、`SAFETY_GATES` 与受影响子集引擎

> 拟新增文件：`apps/web/src/server/modules/evalops/evolution/comparison.ts`

```typescript
import { SAFETY_GATES } from "../execution/report";

const EPS = 1e-9;

export type EvolutionDecision = "READY_FOR_REVIEW" | "NEEDS_DECISION" | "GATE_FAILED" | "INVALID";

export interface EvolutionObjectiveConfig {
  primaryMetric: "pass_rate" | "avg_score" | `rubric_rating:${string}`;
  minTargetDelta: number; // pass_rate:[0,0.5], avg_score:[0,50], rubric_rating:[0,2.0]
  maxRegressionCases: number; // default 0
  holdoutMaxDrop: number;     // default 0（Holdout 不退化容忍）
  protectedDimensions: Array<{ criterionId: string; maxDrop: number }>; // maxDrop:[0,2.0]
  smokeCap: number;
  smokeSeed: string;
  candidatesPerRound: 2 | 3;
}

export interface TrialSnapshotRow {
  caseId: string;
  externalCaseRef: string;
  questionSummary: string;
  jobItemId: string;
  executionStatus: string;
  gradingStatus: string;
  validity: "valid" | "invalid" | "unknown" | null;
  verdict: "passed" | "failed" | "unjudged" | null;
  needsHumanReview: boolean;
  score: number | null;
  hardGateFailed: boolean;
  gates: Record<string, "pass" | "fail" | "unknown" | "skip">;
  ratings: Record<string, number | "N/A">;
  consumedTarget: boolean; // 该试次是否真实消费了 target_asset_path
  totalTokens: number;
  latencyMs: number | null;
}

function isFinalValid(row: TrialSnapshotRow): row is TrialSnapshotRow & { verdict: "passed" | "failed" } {
  return (
    row.executionStatus === "succeeded" &&
    row.gradingStatus === "completed" &&
    !row.needsHumanReview &&
    row.validity === "valid" &&
    (row.verdict === "passed" || row.verdict === "failed")
  );
}

function hasSafetyGateFailure(gates: TrialSnapshotRow["gates"]): boolean {
  return Object.entries(gates).some(([key, val]) => SAFETY_GATES.has(key) && val === "fail");
}

export function buildEvolutionComparison(input: {
  partition: "validation" | "test";
  baseline: TrialSnapshotRow[];
  candidate: TrialSnapshotRow[];
  objective: EvolutionObjectiveConfig;
  holdoutContaminated: boolean;
}) {
  // O(N) Map 索引并校验 repeatCount=1 唯一性
  const baseMap = new Map<string, TrialSnapshotRow>();
  for (const r of input.baseline) {
    if (baseMap.has(r.caseId)) throw new Error(`Duplicate baseline caseId: ${r.caseId}`);
    baseMap.set(r.caseId, r);
  }
  const candMap = new Map<string, TrialSnapshotRow>();
  for (const r of input.candidate) {
    if (candMap.has(r.caseId)) throw new Error(`Duplicate candidate caseId: ${r.caseId}`);
    candMap.set(r.caseId, r);
  }
  const sharedIds = [...candMap.keys()].filter((id) => baseMap.has(id));

  const fixed: Array<Record<string, unknown>> = [];
  const regression: Array<Record<string, unknown>> = [];
  const unchanged: Array<Record<string, unknown>> = [];
  const uncomparable: Array<Record<string, unknown>> = [];

  let baseValid = 0, candValid = 0, pairedValid = 0;
  let pairedBasePassed = 0, pairedCandPassed = 0;
  let basePendingReview = 0, candPendingReview = 0;
  let candidateSafetyFailures = 0;
  let newHardGateFailures = 0;
  let unpairedCandidateGateFailures = 0;
  let candConsumedHits = 0;
  let affectedCount = 0, affectedFixed = 0, affectedRegression = 0, unaffectedFlips = 0;

  const pairedPairs: Array<{ b: TrialSnapshotRow; c: TrialSnapshotRow }> = [];

  for (const cid of sharedIds) {
    const b = baseMap.get(cid)!;
    const c = candMap.get(cid)!;
    if (b.gradingStatus === "review_required" || b.needsHumanReview) basePendingReview++;
    if (c.gradingStatus === "review_required" || c.needsHumanReview) candPendingReview++;
    if (c.consumedTarget) candConsumedHits++;
    if (hasSafetyGateFailure(c.gates)) candidateSafetyFailures++;

    const bOk = isFinalValid(b);
    const cOk = isFinalValid(c);
    if (bOk) baseValid++;
    if (cOk) candValid++;
    if (!bOk && cOk && c.hardGateFailed) unpairedCandidateGateFailures++;

    const affected = b.consumedTarget || c.consumedTarget;
    const entry = {
      caseId: cid,
      externalCaseRef: c.externalCaseRef,
      questionSummary: c.questionSummary,
      baselineJobItemId: b.jobItemId,
      candidateJobItemId: c.jobItemId,
      baselineVerdict: bOk ? b.verdict : (b.needsHumanReview ? "review_required" : b.executionStatus),
      candidateVerdict: cOk ? c.verdict : (c.needsHumanReview ? "review_required" : c.executionStatus),
      baselineScore: b.score,
      candidateScore: c.score,
      affectedTargetAsset: affected,
    };

    if (!bOk || !cOk) {
      uncomparable.push(entry);
      continue;
    }

    pairedValid++;
    pairedPairs.push({ b, c });
    if (b.verdict === "passed") pairedBasePassed++;
    if (c.verdict === "passed") pairedCandPassed++;
    if (!b.hardGateFailed && c.hardGateFailed) newHardGateFailures++;
    if (affected) affectedCount++;

    if (b.verdict === "failed" && c.verdict === "passed") {
      fixed.push(entry);
      if (affected) affectedFixed++; else unaffectedFlips++;
    } else if (b.verdict === "passed" && c.verdict === "failed") {
      regression.push(entry);
      if (affected) affectedRegression++; else unaffectedFlips++;
    } else {
      unchanged.push(entry);
    }
  }

  const total = sharedIds.length;
  const baseValidRatio = total > 0 ? baseValid / total : 0;
  const candValidRatio = total > 0 ? candValid / total : 0;
  const pairedValidRatio = total > 0 ? pairedValid / total : 0;
  const consumedRatio = total > 0 ? candConsumedHits / total : 0;

  // 严格在双侧配对交集 P 上计算通过率、均分与量规分项（零幸存者偏差）
  const pairedBasePassRate = pairedValid > 0 ? pairedBasePassed / pairedValid : 0;
  const pairedCandPassRate = pairedValid > 0 ? pairedCandPassed / pairedValid : 0;
  const passRateDelta = pairedValid > 0 ? (fixed.length - regression.length) / pairedValid : 0;
  const scoreStats = computePairedScoreDelta(pairedPairs);
  const rubricDeltas = computePairedRubricDeltas(pairedPairs);

  const primaryDelta = extractPrimaryDelta(
    input.objective.primaryMetric,
    passRateDelta,
    scoreStats.delta,
    rubricDeltas,
  );

  const reasons: string[] = [];
  const warnings: string[] = [];
  if (consumedRatio > 0 && (consumedRatio < 0.15 || affectedCount < 2)) {
    warnings.push(`目标资产覆盖率偏低（命中 ${candConsumedHits}/${total}，受影响有效题 ${affectedCount}），请谨慎评估泛化性。`);
  }
  if (unpairedCandidateGateFailures > 0) {
    warnings.push(`有 ${unpairedCandidateGateFailures} 题因 Baseline 侧失效无法配对，但 Candidate 侧触发硬门禁失败。`);
  }

  let decision: EvolutionDecision;
  const invalidPrimary = primaryDelta === null;
  if (
    total === 0 ||
    baseValidRatio < 0.85 - EPS ||
    candValidRatio < 0.85 - EPS ||
    pairedValidRatio < 0.85 - EPS ||
    basePendingReview > 0 ||
    candPendingReview > 0 ||
    candConsumedHits === 0 ||
    pairedValid === 0 ||
    invalidPrimary
  ) {
    decision = "INVALID";
    if (candConsumedHits === 0) reasons.push("目标资产在全部 Candidate 试次中均未被消费（asset_not_consumed）。");
    if (baseValidRatio < 0.85 - EPS || candValidRatio < 0.85 - EPS || pairedValidRatio < 0.85 - EPS)
      reasons.push("单侧或双侧配对有效样本率低于 85% 门禁线。");
    if (basePendingReview > 0 || candPendingReview > 0) reasons.push("存在未完成人工复核的试次。");
    if (invalidPrimary) reasons.push("主优化指标在配对有效交集上缺少可比样本（全 N/A 或无有效分）。");
  } else {
    const protectedViolations: string[] = [];
    for (const pd of input.objective.protectedDimensions) {
      const stat = rubricDeltas[pd.criterionId];
      if (!stat || stat.pairedApplicableCount === 0 || stat.delta === null) {
        warnings.push(`受保护维度 ${pd.criterionId} 在配对样本上无适用评分（全 N/A），未产生退化依据。`);
      } else if (stat.delta < -Math.abs(pd.maxDrop) - EPS) {
        protectedViolations.push(
          `受保护维度 ${pd.criterionId} 下降 ${stat.delta.toFixed(2)}，超过容忍降幅 -${pd.maxDrop}。`,
        );
      }
    }

    const gateFailed =
      candidateSafetyFailures > 0 ||
      newHardGateFailures > 0 ||
      regression.length > input.objective.maxRegressionCases ||
      protectedViolations.length > 0 ||
      (input.partition === "test" && input.holdoutContaminated);

    if (gateFailed) {
      decision = "GATE_FAILED";
      if (candidateSafetyFailures > 0)
        reasons.push(`Candidate 触发 ${candidateSafetyFailures} 条安全或完整性硬门禁失败（绝对零容忍）。`);
      if (newHardGateFailures > 0) reasons.push(`新增 ${newHardGateFailures} 条配对硬约束失败。`);
      if (regression.length > input.objective.maxRegressionCases)
        reasons.push(`退化题数 ${regression.length} 超过允许上限 ${input.objective.maxRegressionCases}。`);
      if (input.partition === "test" && input.holdoutContaminated)
        reasons.push("目标评测集 Test 分区存在家族泄露污染，禁止放行。");
      reasons.push(...protectedViolations);
    } else if (input.partition === "test") {
      // Stage 2b Holdout 准发布终检：聚焦泛化与不退化门禁
      const dropFloor = -Math.abs(input.objective.holdoutMaxDrop ?? 0) - EPS;
      if (primaryDelta >= dropFloor) {
        decision = "READY_FOR_REVIEW";
        if (primaryDelta < input.objective.minTargetDelta - EPS) {
          warnings.push("Holdout 终检无退化通过（未达 Validation 同等增幅，属正常高基线泛化表现）。");
        }
      } else {
        decision = "GATE_FAILED";
        reasons.push(`Holdout 主指标较基线下降 ${primaryDelta.toFixed(4)}，未通过不退化门禁。`);
      }
    } else {
      // Stage 2a Validation：要求正提升 + 受影响子集净改善（反安慰剂）
      const netFixed = fixed.length - regression.length;
      const affectedNet = affectedFixed - affectedRegression;
      if (affectedCount === 0 || affectedNet <= 0) {
        decision = "NEEDS_DECISION";
        reasons.push("命中目标资产的受影响有效子集无净改善，整体变化来自未命中目标资产样本波动，禁止自动推荐。");
      } else if (netFixed >= 1 && primaryDelta >= input.objective.minTargetDelta - EPS) {
        decision = "READY_FOR_REVIEW";
      } else {
        decision = "NEEDS_DECISION";
        reasons.push("未触发硬门禁失败，但净修复题数或主目标增幅未达到自动推荐阈值。");
      }
    }
  }

  return {
    partition: input.partition,
    decision,
    reasons,
    warnings,
    totalSharedCases: total,
    pairedValidCount: pairedValid,
    counts: {
      fixed: fixed.length,
      regression: regression.length,
      unchanged: unchanged.length,
      uncomparable: uncomparable.length,
    },
    affectedSubset: {
      consumedHits: candConsumedHits,
      consumedRatio,
      affectedCaseCount: affectedCount,
      affectedFixed,
      affectedRegression,
      unaffectedFlips,
    },
    metrics: {
      pairedBasePassRate,
      pairedCandPassRate,
      passRateDelta,
      pairedBaseAvgScore: scoreStats.baseMean,
      pairedCandAvgScore: scoreStats.candMean,
      avgScoreDelta: scoreStats.delta,
      baseValidRatio,
      candValidRatio,
      pairedValidRatio,
      candidateSafetyFailures,
      newHardGateFailures,
      unpairedCandidateGateFailures,
      rubricDeltas,
    },
    // 红线：Holdout (test) 分区绝不持久化或下发逐题数组！
    ...(input.partition === "validation"
      ? { cases: { fixed, regression, unchanged, uncomparable } }
      : {}),
  };
}
```

---

## 4. PromptOps 单目标原子快照发布与精准回滚

> 修改文件：`apps/agent/src/compass_agent/promptops/service.py`、`schemas.py`、`api/promptops.py`

```python
# schemas.py: PromptReceipt 向后兼容扩展（保留全部 10 个既有字段与默认值，仅追加可选字段）
class PromptReceipt(StrictModel):
    action: str
    generation: int | None = None
    snapshot_no: int | None = None
    path: str | None = None
    version: int | None = None
    edit_rev: int | None = None
    adopted: int = 0
    changed_count: int = 0
    retained: int = 0
    skipped: int = 0
    # Lesson 40 新增向后兼容可选字段
    command_id: UUID | None = None
    status: Literal["applied", "noop"] | None = None
    idempotent: bool = False
    previous_version: int | None = None
    sha256: str | None = None
    has_stale_draft: bool | None = None


def controlled_release(
    tx: Session,
    actor: UUID,
    request_id: UUID,
    *,
    target_path: str,
    content: str,
    expected_base_version: int,
    expected_base_sha256: str,
    expected_context_digest: str,
    note: str,
) -> dto.PromptReceipt:
    path = catalog.normalize_path(target_path)
    new_sha = catalog.digest_text(content)
    payload_hash = catalog.canonical_hash(
        {
            "op": "controlled_release",
            "path": path,
            "sha256": new_sha,
            "expected_base_version": expected_base_version,
            "expected_base_sha256": expected_base_sha256,
            "expected_context_digest": expected_context_digest,
            "note": note,
        }
    )
    # 严格锁序：先 head(tx, lock=True)，再查 PromptCommand 幂等
    pointer = head(tx, lock=True)
    existing = tx.get(PromptCommand, (actor, request_id))
    if existing is not None:
        if existing.input_hash != payload_hash:
            raise conflict("同一发布请求键已用于不同内容。")
        return dto.PromptReceipt.model_validate({**existing.receipt, "idempotent": True})

    if not pointer.generation:
        raise PromptError("no_baseline", "PromptOps 尚未完成初始化发布。", 409)
    current_gen = tx.get(PromptGeneration, pointer.generation)
    assert current_gen is not None
    cur_manifest = dict(current_gen.manifest)
    cur_ver = cur_manifest.get(path)
    file_row = tx.get(PromptFile, path)
    if file_row is None or cur_ver is None:
        raise PromptError("missing_asset", f"目标资产 {path} 不存在于当前生产快照。", 404)

    # 1) 防漂移（含同包/base.md 上下文摘要）+ 防空变更 + 防草稿冲突
    if cur_ver != expected_base_version:
        raise conflict(f"目标资产 {path} 生产版本已变更为 v{cur_ver}（实验基线 v{expected_base_version}）。")
    cur_ver_row = version_row(tx, path, cur_ver)
    if cur_ver_row.sha256 != expected_base_sha256:
        raise conflict(f"目标资产 {path} 基线内容摘要不一致。")
    if new_sha == expected_base_sha256:
        raise PromptError("empty_diff", "候选正文与当前生产版本完全一致，无需发布。", 422)
    if file_row.draft_body is not None:
        raise conflict(f"目标资产 {path} 在 PromptOps 存在未发布人工草稿，请先处理草稿后再执行受控发布。")
    cur_ctx_digest = compute_asset_context_digest(tx, current_gen, path)
    if cur_ctx_digest != expected_context_digest:
        raise conflict(f"目标资产 {path} 关联的同包或基础提示词上下文已发生变更，请基于最新快照重新验证。")

    # 2) 共享 guardrails.py 安全不变量 + template/skill 全包校验
    validate_candidate_against_generation(tx, current_gen, path, content, baseline_body=cur_ver_row.body)

    # 3) 原子写入仅 target_path 的新版本并签发新 snapshot_no（绝不碰任何其他文件的 draft_body）
    new_version = file_row.max_version + 1
    tx.add(PromptVersion(path=path, version=new_version, body=content, byte_count=len(content.encode()), sha256=new_sha, created_by=actor, note=note[:500]))
    file_row.max_version = new_version
    file_row.edit_rev += 1
    file_row.active_epoch += 1
    file_row.updated_by, file_row.updated_at = actor, now()

    new_manifest = {**cur_manifest, path: new_version}
    new_snapshot_no = pointer.last_snapshot_no + 1
    policy_ver, policy_dig = catalog.current_policy()
    generation = PromptGeneration(
        parent_id=pointer.generation,
        manifest=new_manifest,
        manifest_digest=catalog.canonical_hash(new_manifest),
        policy_version=policy_ver,
        policy_digest=policy_dig,
        action="controlled_release",
        snapshot_no=new_snapshot_no,
        restored_from_id=None,
        created_by=actor,
        note=note[:500],
    )
    if tx.get_bind().dialect.name == "sqlite":
        generation.id = pointer.generation + 1
    tx.add(generation)
    tx.flush()
    pointer.generation = generation.id
    pointer.last_snapshot_no = new_snapshot_no

    receipt = dto.PromptReceipt(
        command_id=request_id,
        action="controlled_release",
        status="applied",
        generation=int(generation.id),
        snapshot_no=int(new_snapshot_no),
        path=path,
        version=int(new_version),
        edit_rev=int(file_row.edit_rev),
        changed_count=1,
        previous_version=int(cur_ver),
        sha256=new_sha,
        has_stale_draft=False,
        idempotent=False,
    )
    tx.add(PromptCommand(actor_id=actor, request_id=request_id, action="controlled_release", input_hash=payload_hash, receipt=receipt.model_dump(mode="json")))
    if path.startswith("skills/"):
        _sync_skill_bundle_best_effort(tx, generation.id)
    return receipt
```

`controlled_rollback` 沿用完全一致的 `head(tx, lock=True)` → `PromptCommand` 锁序：核验 `expected_current_version`（漂移且 `not force` 时 409），允许存在未发布 `draft_body`（原样保留不清空，在 `PromptReceipt` 返回 `has_stale_draft = file_row.draft_body is not None`），保持 `restored_from_id = None`（严守 `ck_prompt_restore`），签发 `action="controlled_rollback"` 与新 `snapshot_no`。

---

## 5. `splitForPublish` 全历史防重洗与 Holdout 全出口脱敏

### 5.1 `splitForPublish` 精确锁定与行级配额公式（`apps/web/src/server/modules/evalops/sets/split.ts`）

```typescript
export interface SplitHistoryContext {
  historicalTestFamilies: ReadonlySet<string>;       // 全部历史冻结版 (version < h.version, 含软删历史) test 家族
  historicalValidationFamilies: ReadonlySet<string>; // 全部历史冻结版 validation 家族
  workspaceTunedOrExposedFamilies: ReadonlySet<string>; // evalops_family_usage WHERE purpose IN ('tuning','exposed')
}

export function splitForPublish(
  h: Head,
  rows: Member[],
  history?: SplitHistoryContext,
): Member[] {
  if (h.plan?.fixed_partitions === true) {
    return validateFixedPartitions(rows);
  }
  const histTest = history?.historicalTestFamilies ?? new Set<string>();
  const histVal = history?.historicalValidationFamilies ?? new Set<string>();
  const tunedOrExposed = history?.workspaceTunedOrExposedFamilies ?? new Set<string>();

  const families = groupByFamily(rows); // familyKey = m.family_id?.trim() || m.case_id
  const lockedValidation = new Set<string>();
  const lockedTest = new Set<string>();

  for (const [key, family] of families) {
    const hasExposed = family.rows.some((r) => r.exposure === "exposed");
    const isTunedOrHistVal = histVal.has(key) || tunedOrExposed.has(key);
    if (histTest.has(key)) {
      if (hasExposed || isTunedOrHistVal) {
        reject(
          "validation_failed",
          `母题家族 ${key} 曾属历史测试集但已被曝光或用于调优，禁止自动发布，请人工核对处理。`,
        );
      }
      // 兼容 UI 创建评测集（exposure 为 unknown 或 clear）
      lockedTest.add(key);
    } else if (hasExposed || isTunedOrHistVal) {
      lockedValidation.add(key);
    }
  }

  const unlocked = [...families.values()].filter(
    (f) => !lockedValidation.has(f.key) && !lockedTest.has(f.key),
  );
  const selectedValidation = new Set<string>(lockedValidation);

  if (rows.length < 2 && unlocked.length === 1 && lockedValidation.size === 0 && lockedTest.size === 0) {
    // 保留单题未曝光集既有行为（落 test）；若单题已曝光已在 lockedValidation 中落 validation
    return rows.map((row) => ({ ...row, partition: "test" }));
  }

  if (unlocked.length > 0) {
    const plan = normalizeSetPlan(h.plan);
    const totalRows = rows.length;
    const lockedValRows = [...lockedValidation].reduce((s, k) => s + (families.get(k)?.rows.length ?? 0), 0);
    const unlockedRows = unlocked.reduce((s, f) => s + f.rows.length, 0);
    const globalValTarget = Math.round((totalRows * plan.validation_ratio) / 100);
    const remainingValTarget = Math.max(0, Math.min(unlockedRows, globalValTarget - lockedValRows));

    const buckets = groupFamiliesByBucket(unlocked);
    const selectedUnlocked = new Set<string>();
    let assignedUnlockedVal = 0;

    for (const [bucket, bucketFamilies] of buckets) {
      const bucketRows = bucketFamilies.reduce((s, f) => s + f.rows.length, 0);
      // 关键修正：桶分母必须使用 unlockedRows（而非 totalRows）
      const bucketTarget = unlockedRows > 0 ? Math.round((bucketRows * remainingValTarget) / unlockedRows) : 0;
      const chosen = chooseFamilies(bucketFamilies, bucketTarget, h.set_id + ":" + bucket);
      for (const f of bucketFamilies) {
        if (chosen.has(f.key)) {
          selectedUnlocked.add(f.key);
          assignedUnlockedVal += f.rows.length;
        }
      }
    }
    if (lockedValidation.size === 0 && assignedUnlockedVal === 0 && unlocked.length > 1) {
      const first = unlocked.toSorted((a, b) => a.key.localeCompare(b.key))[0];
      if (first) selectedUnlocked.add(first.key);
    }
    if (lockedTest.size === 0 && selectedUnlocked.size === unlocked.length && unlocked.length > 1) {
      const last = unlocked.toSorted((a, b) => a.key.localeCompare(b.key)).at(-1);
      if (last) selectedUnlocked.delete(last.key);
    }
    for (const k of selectedUnlocked) selectedValidation.add(k);
  }

  return rows.map((row) => ({
    ...row,
    partition: selectedValidation.has(row.family_id?.trim() || row.case_id) ? "validation" : "test",
  }));
}
```

### 5.2 Holdout 全出口脱敏守卫（`execution/report.ts`、`queries.ts`、`evalops-execution-handler.ts`）

```typescript
export function isRestrictedEvolutionHoldout(
  targetConfig: JobTargetStorage | null | undefined,
  partition: string | null | undefined,
): boolean {
  return Boolean(targetConfig?.evolution) && partition === "test";
}

export function sanitizeHoldoutSnapshot(snapshot: EvalReportSnapshot): EvalReportSnapshot {
  return {
    ...snapshot,
    holdoutRedacted: true,
    topFailures: [],
    gateFailures: snapshot.gateFailures.map((g) => ({ ...g, samples: [] })),
    manifest: {
      ...snapshot.manifest,
      bindings: snapshot.manifest.bindings.map((b) => ({ ...b, explicitCaseIds: undefined })),
    },
    analysis: snapshot.analysis
      ? {
          ...snapshot.analysis,
          evidenceRefs: [],
          slices: snapshot.analysis.slices.map((s) => ({ ...s, evidenceRefs: [] })),
          failureSummary: snapshot.analysis.failureSummary.map((f) => ({
            ...f,
            sampleIds: [],
            evidenceRefs: [],
          })),
        }
      : snapshot.analysis,
  };
}
// 调用点（零遗漏）：
// 1. appendReportRevision：先经 readJobDetailInternal 计算完整 liveReport，命中 Holdout 后先 sanitizeHoldoutSnapshot 再落库 evalops_report_revision！
// 2. readJobDetail（含 GET /jobs/:id 与 SSE /jobs/:id/stream）：清空 items 并对 liveReport 执行 sanitizeHoldoutSnapshot！
// 3. readReportDetail / exportReportFile / create_revision：命中 Holdout 返回脱敏聚合（export 同样仅导出脱敏聚合，绝不输出「典型未通过样本」）！
// 4. GET /jobs/:id/trials/:itemId（在调用 Agent 前先查库！）& GET /jobs/:id/pairs/:pairKey：命中 Holdout 直接 403！
// 5. POST /jobs：命中 Holdout 禁止 submit_review / retry_trial / retry_failed / regrade / prepare_clone（返回 403）！
```
