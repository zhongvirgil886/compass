import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import { expect, test } from "@playwright/test";

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

async function seedEvolutionE2EFixtures() {
  const mgmtUrl = process.env.WEB_TEST_MIGRATION_DATABASE_URL;
  if (!mgmtUrl) throw new Error("WEB_TEST_MIGRATION_DATABASE_URL is required");
  const client = new pg.Client({ connectionString: mgmtUrl });
  await client.connect();
  try {
    await client.query("SET ROLE compass_web_owner");
    const { rows: tRows } = await client.query<{ id: string }>(
      "SELECT id FROM web.tenant WHERE slug = 'yuanshan'",
    );
    const tenantId = tRows[0].id;
    const { rows: wRows } = await client.query<{ id: string }>(
      "SELECT id FROM web.workspace WHERE tenant_id=$1 AND slug = 'zongbu'",
      [tenantId],
    );
    const workspaceId = wRows[0].id;
    const { rows: uRows } = await client.query<{ id: string; login_name: string }>(
      "SELECT id, login_name FROM web.app_user WHERE login_name IN ('teaching.platform', 'teaching.admin')",
    );
    const platformId = uRows.find((u) => u.login_name === "teaching.platform")!.id;
    const tenantAdminId = uRows.find((u) => u.login_name === "teaching.admin")!.id;

    // Ensure teaching.admin (non-platform-admin) has evalops.manage on zongbu workspace
    const { rows: tmRows } = await client.query<{ id: string }>(
      "SELECT id FROM web.tenant_member WHERE tenant_id=$1 AND user_id=$2",
      [tenantId, tenantAdminId],
    );
    if (tmRows[0]) {
      await client.query(
        `INSERT INTO web.workspace_member(id,tenant_id,workspace_id,tenant_member_id,role_key,permission_keys)
         VALUES($1,$2,$3,$4,'analyst',ARRAY['module.analysis','evalops.manage']::text[])
         ON CONFLICT (tenant_id,workspace_id,tenant_member_id)
         DO UPDATE SET permission_keys = ARRAY['module.analysis','evalops.manage']::text[]`,
        [randomUUID(), tenantId, workspaceId, tmRows[0].id],
      );
      await client.query("UPDATE web.tenant SET authz_version=authz_version+1 WHERE id=$1", [
        tenantId,
      ]);
    }

    // Seed frozen set (run_answer) + published v4 standard + Holdout job/report + ready_for_release & released tasks
    const sentinel = "HOLDOUT_SENTINEL_955";
    const setId = randomUUID();
    const stdId = randomUUID();
    const valCaseId = randomUUID();
    const testCaseId = randomUUID();

    for (const [cid, extId, q] of [
      [valCaseId, "E2E-VAL-1", "华东区昨日退货率异常原因分析"],
      [testCaseId, `E2E-${sentinel}`, `机密测试题 ${sentinel}`],
    ] as const) {
      const d = sha256(`${extId}:${q}`);
      await client.query(
        `INSERT INTO web.evalops_case
           (tenant_id,workspace_id,source_kind,task_id,namespace,external_id,source_revision,
            source_digest,case_id,case_version,created_at,payload)
         VALUES ($1,$2,'manual',NULL,'e2e.evo',$3,1,$4,$5,1,now(),$6::jsonb)`,
        [
          tenantId,
          workspaceId,
          extId,
          d,
          cid,
          JSON.stringify({
            schema_version: 3,
            dictionary_version: 2,
            tenant_id: tenantId,
            workspace_id: workspaceId,
            case_id: cid,
            case_version: 1,
            state: "candidate",
            gold: null,
            origin: "manual",
            source_ref: {
              kind: "manual",
              namespace: "e2e.evo",
              external_id: extId,
              source_revision: 1,
              digest: d,
            },
            visible_input: { question: q, history: [] },
            features: { difficulty: "L2" },
            missing: {},
            provenance: { material_refs: [] },
          }),
        ],
      );
    }

    await client.query(
      `INSERT INTO web.evalops_set
         (tenant_id,workspace_id,set_id,name,description,purposes,sampling_goal,
          version,revision,status,invocation,created_by,updated_by)
       VALUES ($1,$2,$3,$4,'E2E 受控进化评测集','{regression}','business',
               1,1,'frozen','{"method":"run_answer","version":1}'::jsonb,$5,$5)`,
      [tenantId, workspaceId, setId, `E2E进化集-${setId.slice(0, 6)}`, platformId],
    );
    await client.query(
      `INSERT INTO web.evalops_set_release
         (tenant_id,workspace_id,set_id,version,revision,bundle_schema_version,
          manifest,companion,content_digest,published_by)
       VALUES ($1,$2,$3,1,1,1,'{}'::jsonb,$4::jsonb,$5,$6)`,
      [
        tenantId,
        workspaceId,
        setId,
        JSON.stringify({ head: { name: "E2E进化集", invocation: { method: "run_answer" } } }),
        sha256(`rel:${setId}`),
        platformId,
      ],
    );

    const memberIds: Record<"validation" | "test", { mId: string; gId: string; cId: string }> = {
      validation: { mId: randomUUID(), gId: randomUUID(), cId: valCaseId },
      test: { mId: randomUUID(), gId: randomUUID(), cId: testCaseId },
    };

    for (const part of ["validation", "test"] as const) {
      const { mId, gId, cId } = memberIds[part];
      const subRev = randomUUID();
      const confRev = randomUUID();
      const matD = sha256(`mat:${mId}`);
      const basD = sha256(`bas:${gId}`);
      const q = part === "test" ? `机密测试题 ${sentinel}` : "华东区昨日退货率异常原因分析";
      await client.query(
        `INSERT INTO web.evalops_set_member
           (tenant_id,workspace_id,set_id,membership_id,case_id,case_version,
            added_by,added_in_version,family_id,family_status,partition,exposure,
            visible_input,environment,script,labels,material_digest,updated_by)
         VALUES ($1,$2,$3,$4,$5,1,$6,1,$7,'verified',$8,'clear',
                 $9::jsonb,'{}'::jsonb,'[]'::jsonb,'{}'::jsonb,$10,$6)`,
        [
          tenantId,
          workspaceId,
          setId,
          mId,
          cId,
          platformId,
          `fam-${part}`,
          part,
          JSON.stringify({ question: q, history: [] }),
          matD,
        ],
      );
      await client.query(
        `INSERT INTO web.evalops_gold_standard
           (tenant_id,workspace_id,set_id,gold_id,membership_id,created_in_version,
            created_by,updated_by,review_round,review_status)
         VALUES ($1,$2,$3,$4,$5,1,$6,$6,1,'pending')`,
        [tenantId, workspaceId, setId, gId, mId, platformId],
      );
      await client.query(
        `INSERT INTO web.evalops_gold_revision
           (tenant_id,workspace_id,set_id,gold_id,expectation_revision,created_in_version,
            review_round,method,method_version,expected_schema_version,expected,
            material_snapshot,material_digest,evidence_refs,provenance,basis_digest,
            change_reason,created_by)
         VALUES ($1,$2,$3,$4,1,1,1,'run_answer',1,4,$5::jsonb,$6::jsonb,$7,'[]'::jsonb,'{}'::jsonb,$8,'e2e',$9)`,
        [
          tenantId,
          workspaceId,
          setId,
          gId,
          JSON.stringify({ output: { summary: q } }),
          JSON.stringify({ visible_input: { question: q, history: [] }, environment: {} }),
          matD,
          basD,
          platformId,
        ],
      );
      await client.query(
        `INSERT INTO web.evalops_gold_review
           (tenant_id,workspace_id,set_id,review_id,version,gold_id,review_round,actor_id,
            action,material_digest,independent_answer)
         VALUES ($1,$2,$3,$4,1,$5,1,$6,'submit',$7,'{"ok":true}'::jsonb)`,
        [tenantId, workspaceId, setId, subRev, gId, platformId, matD],
      );
      await client.query(
        `INSERT INTO web.evalops_gold_review
           (tenant_id,workspace_id,set_id,review_id,version,gold_id,review_round,actor_id,
            action,material_digest,submission_id,expectation_revision,basis_digest,justification)
         VALUES ($1,$2,$3,$4,1,$5,1,$6,'confirm',$7,$8,1,$9,'confirmed')`,
        [tenantId, workspaceId, setId, confRev, gId, platformId, matD, subRev, basD],
      );
      await client.query(
        `UPDATE web.evalops_gold_standard SET review_status='confirmed', current_revision=1, confirmed_review_id=$1 WHERE gold_id=$2`,
        [confRev, gId],
      );
      await client.query(
        `INSERT INTO web.evalops_set_release_member
           (tenant_id,workspace_id,set_id,version,case_id,case_version,membership_id,
            partition,gold_id,expectation_revision,review_id,basis_digest)
         VALUES ($1,$2,$3,1,$4,1,$5,$6,$7,1,$8,$9)`,
        [tenantId, workspaceId, setId, cId, mId, part, gId, confRev, basD],
      );
    }

    // Seed published v4 standard (minimal inline JSON avoiding Playwright JSON import attribute issue)
    const stdDef = {
      schema_version: 4,
      id: stdId,
      name: "E2E 综合回答评估标准",
      method: "run_answer",
      method_version: 1,
      judge_mode: "llm_judge",
      gates: [],
      checks: [],
      scoring: {
        kind: "rubric",
        pass_score: 75,
        criteria: [
          {
            id: "correctness",
            name: "事实准确性",
            weight: 1,
            description: "回答内容与口径事实一致",
            aspects: ["factual"],
          },
        ],
      },
      policy: {
        missing_observation: "unjudged",
        missing_expected: "skip",
      },
    };
    await client.query(
      `INSERT INTO web.evalops_standard_version
         (tenant_id,workspace_id,standard_id,version,base_version,status,revision,definition,created_by,updated_by)
       VALUES ($1,$2,$3,1,NULL,'draft',1,$4::jsonb,$5,$5)`,
      [tenantId, workspaceId, stdId, JSON.stringify(stdDef), platformId],
    );
    await client.query(
      `UPDATE web.evalops_standard_version SET status='published', published_at=now(), revision=2
       WHERE tenant_id=$1 AND workspace_id=$2 AND standard_id=$3 AND version=1`,
      [tenantId, workspaceId, stdId],
    );

    // Seed ready_for_release task (with 2 candidates: R1-C1 selected, R1-C2 rejected) + released task
    const readyTaskId = randomUUID();
    const releasedTaskId = randomUUID();
    const provId = randomUUID();
    const selectedCandId = randomUUID();
    const otherCandId = randomUUID();

    const sampleComparison = {
      partition: "validation",
      decision: "READY_FOR_REVIEW",
      reasons: [],
      warnings: [],
      totalSharedCases: 5,
      pairedValidCount: 5,
      counts: { fixed: 2, regression: 0, unchanged: 2, uncomparable: 1 },
      metrics: {
        pairedBasePassRate: 0.6,
        pairedCandPassRate: 0.9,
        passRateDelta: 0.3,
        pairedBaseAvgScore: 72.5,
        pairedCandAvgScore: 88.0,
        avgScoreDelta: 15.5,
        pairedValidRatio: 1.0,
        candidateSafetyFailures: 0,
        newHardGateFailures: 0,
        rubricDeltas: {},
      },
      affectedSubset: {
        consumedHits: 5,
        consumedRatio: 1.0,
        affectedFixed: 2,
        affectedRegression: 0,
        unaffectedFlips: 0,
      },
      cases: {
        fixed: [
          {
            caseId: valCaseId,
            externalCaseRef: "E2E-VAL-1",
            questionSummary: "华东区昨日退货率异常原因分析",
            baselineJobItemId: randomUUID(),
            candidateJobItemId: randomUUID(),
            baselineVerdict: "failed",
            candidateVerdict: "passed",
            baselineScore: 65,
            candidateScore: 90,
            affectedTargetAsset: true,
          },
        ],
        regression: [],
        unchanged: [],
        uncomparable: [
          {
            caseId: randomUUID(),
            externalCaseRef: "E2E-UNC-1",
            questionSummary: "基础设施超时不可比样本",
            baselineJobItemId: randomUUID(),
            candidateJobItemId: randomUUID(),
            baselineVerdict: "passed",
            candidateVerdict: null,
            baselineScore: 80,
            candidateScore: null,
            affectedTargetAsset: true,
          },
        ],
      },
    };
    const holdoutComparison = {
      ...sampleComparison,
      partition: "test",
      cases: undefined,
    };

    await client.query(
      `INSERT INTO web.evalops_evolution_task
         (task_id,tenant_id,workspace_id,task_code,idempotency_key,name,target_asset_type,
          target_asset_path,baseline_snapshot_no,baseline_generation_id,baseline_file_version,
          baseline_file_sha256,baseline_context_digest,baseline_body,set_id,set_version,method,
          standard_id,standard_version,provider_id,judge_provider_id,objective_config,
          status,current_round,holdout_runs_count,created_by,updated_by)
       VALUES ($1,$2,$3,$4,$5,'E2E待发布受控进化任务','prompt','tasks/data_analysis/system.md',
               1,1,1,$6,$7,'基线正文',$8,1,'run_answer',$9,1,$10,$10,
               '{"primaryMetric":"pass_rate","minTargetDelta":0.05,"maxRegressionCases":0,"holdoutMaxDrop":0,"protectedDimensions":[],"smokeCap":10,"smokeSeed":"s","candidatesPerRound":2}'::jsonb,
               'ready_for_release',1,1,$11,$11)`,
      [
        readyTaskId,
        tenantId,
        workspaceId,
        `EVO-READY-${readyTaskId.slice(0, 6)}`,
        `e2e-ready:${readyTaskId}`,
        sha256("base"),
        sha256("ctx"),
        setId,
        stdId,
        provId,
        platformId,
      ],
    );
    await client.query(
      `INSERT INTO web.evalops_evolution_candidate
         (candidate_id,tenant_id,workspace_id,task_id,round_no,candidate_code,operation,
          hypothesis,candidate_body,content_sha256,diff_unified,guardrail_passed,status,
          validation_comparison_json,holdout_comparison_json)
       VALUES
         ($1,$2,$3,$4,1,'R1-C1','revise','精准补充华东净退货率口径','新正文C1',$5,'--- base\n+++ cand\n@@ -1 +1 @@\n-基线正文\n+新正文C1',true,'selected',$6::jsonb,$7::jsonb),
         ($8,$2,$3,$4,1,'R1-C2','revise','备选方案（未中选）','新正文C2',$9,'--- base\n+++ cand\n@@ -1 +1 @@\n-基线正文\n+新正文C2',true,'evaluated',$6::jsonb,NULL)`,
      [
        selectedCandId,
        tenantId,
        workspaceId,
        readyTaskId,
        sha256("c1"),
        JSON.stringify(sampleComparison),
        JSON.stringify(holdoutComparison),
        otherCandId,
        sha256("c2"),
      ],
    );
    await client.query(
      `UPDATE web.evalops_evolution_task SET selected_candidate_id=$1 WHERE task_id=$2`,
      [selectedCandId, readyTaskId],
    );

    // Released task (for C-10 Rollback modal verification)
    await client.query(
      `INSERT INTO web.evalops_evolution_task
         (task_id,tenant_id,workspace_id,task_code,idempotency_key,name,target_asset_type,
          target_asset_path,baseline_snapshot_no,baseline_generation_id,baseline_file_version,
          baseline_file_sha256,baseline_context_digest,baseline_body,set_id,set_version,method,
          standard_id,standard_version,provider_id,judge_provider_id,objective_config,
          status,current_round,holdout_runs_count,previous_snapshot_no,released_snapshot_no,
          released_file_version,released_by,released_at,created_by,updated_by)
       VALUES ($1,$2,$3,$4,$5,'E2E已发布可回滚任务','prompt','tasks/data_analysis/system.md',
               1,1,1,$6,$7,'基线正文',$8,1,'run_answer',$9,1,$10,$10,
               '{"primaryMetric":"pass_rate","minTargetDelta":0.05,"maxRegressionCases":0,"holdoutMaxDrop":0,"protectedDimensions":[],"smokeCap":10,"smokeSeed":"s","candidatesPerRound":2}'::jsonb,
               'released',1,1,1,2,2,$11,now(),$11,$11)`,
      [
        releasedTaskId,
        tenantId,
        workspaceId,
        `EVO-REL-${releasedTaskId.slice(0, 6)}`,
        `e2e-rel:${releasedTaskId}`,
        sha256("base"),
        sha256("ctx"),
        setId,
        stdId,
        provId,
        platformId,
      ],
    );

    // Seed Holdout Job & Report containing HOLDOUT_SENTINEL_955
    const holdoutJobId = randomUUID();
    const holdoutBindingId = randomUUID();
    const holdoutItemId = randomUUID();
    const holdoutReportId = randomUUID();
    const holdoutTargetConfig = {
      targetA: {
        label: "EVO-H · R1-C1",
        provider_id: provId,
        prompt_snapshot_no: 1,
        memory_policy: "disabled",
        evolution: {
          task_id: readyTaskId,
          task_code: "EVO-READY",
          stage: "candidate_holdout",
          candidate_id: selectedCandId,
          candidate_code: "R1-C1",
          target_asset_type: "prompt",
          target_asset_paths: ["tasks/data_analysis/system.md"],
        },
      },
    };
    await client.query(
      `INSERT INTO web.evalops_job
         (job_id,tenant_id,workspace_id,job_code,name,idempotency_key,comparison_mode,
          sampling_config,repeat_count,target_config,budget_config,status,created_by)
       VALUES ($1,$2,$3,$4,'E2E Holdout 防泄漏任务',$5,'single','{}'::jsonb,1,$6::jsonb,
               '{"max_concurrency":2,"max_tokens":100000,"max_cost_microusd":1000000}'::jsonb,
               'completed',$7)`,
      [
        holdoutJobId,
        tenantId,
        workspaceId,
        `JOB-H-${holdoutJobId.slice(0, 6)}`,
        `idem-h:${holdoutJobId}`,
        JSON.stringify(holdoutTargetConfig),
        platformId,
      ],
    );
    await client.query(
      `INSERT INTO web.evalops_job_binding
         (binding_id,tenant_id,workspace_id,job_id,set_id,set_version,method,method_version,
          partition,standard_id,standard_version,judge_mode,pass_score,selected_member_ids,
          sample_count,binding_snapshot)
       VALUES ($1,$2,$3,$4,$5,1,'run_answer',1,'test',$6,1,'llm_judge',75,$7::jsonb,1,$8::jsonb)`,
      [
        holdoutBindingId,
        tenantId,
        workspaceId,
        holdoutJobId,
        setId,
        stdId,
        JSON.stringify([memberIds.test.mId]),
        JSON.stringify({
          setName: "E2E进化集",
          setDigest: sha256("set"),
          standardName: "Std",
          standardDigest: sha256("std"),
          sampleStrategy: "full",
          sampleCap: null,
          sampleSeed: null,
          explicitCaseIds: [testCaseId],
          repeatCount: 1,
          metrics: ["pass_rate"],
          plannedCases: 1,
          plannedTrials: 1,
        }),
      ],
    );
    await client.query(
      `INSERT INTO web.evalops_job_item
         (job_item_id,tenant_id,workspace_id,job_id,binding_id,trial_key,variant_id,
          membership_id,case_id,case_version,external_case_ref,repeat_index,input_env_digest,
          gold_id,expectation_revision,execution_status,grading_status)
       VALUES ($1,$2,$3,$4,$5,$6,'baseline',$7,$8,1,$9,1,$10,$11,1,'succeeded','completed')`,
      [
        holdoutItemId,
        tenantId,
        workspaceId,
        holdoutJobId,
        holdoutBindingId,
        `tk-${holdoutItemId.slice(0, 8)}`,
        memberIds.test.mId,
        testCaseId,
        `E2E-${sentinel}`,
        sha256("env"),
        memberIds.test.gId,
      ],
    );
    await client.query(
      `INSERT INTO web.evalops_report
         (report_id,tenant_id,workspace_id,report_code,job_id,title,comparison_mode,
          is_pilot,latest_revision,created_by)
       VALUES ($1,$2,$3,$4,$5,'E2E Holdout 验收报告','single',false,1,$6)`,
      [
        holdoutReportId,
        tenantId,
        workspaceId,
        `RPT-H-${holdoutReportId.slice(0, 6)}`,
        holdoutJobId,
        platformId,
      ],
    );
    await client.query(
      `INSERT INTO web.evalops_report_revision
         (report_id,revision,tenant_id,workspace_id,judgment_epoch,recommendation,
          recommendation_reason,snapshot_json,created_by)
       VALUES ($1,1,$2,$3,1,'PASS','auto_freeze',$4::jsonb,$5)`,
      [
        holdoutReportId,
        tenantId,
        workspaceId,
        JSON.stringify({
          recommendation: "PASS",
          recommendationReasons: ["Holdout 聚合通过"],
          denominator: {
            totalPlanned: 1,
            eligibleCount: 1,
            cancelledCount: 0,
            validCount: 1,
            judgedCount: 1,
            unjudgedCount: 0,
            passedCount: 1,
            failedCount: 0,
            reviewPendingCount: 0,
            invalidCount: 0,
            infraFailedCount: 0,
          },
          gradingCoverage: 1,
          passRate: 1,
          avgScore: 92,
          passAtK: 1,
          passPowK: 1,
          p50LatencyMs: 220,
          p95LatencyMs: 220,
          misClarifyRate: null,
          missedClarifyRate: null,
          totalTokens: 120,
          execCostMicrousd: 10,
          retryCostMicrousd: 0,
          judgeCostMicrousd: 5,
          totalCostMicrousd: 15,
          costUnknown: false,
          dimensions: [
            { key: "accuracy", label: "准确性", score: 92, status: "pass", summary: "通过" },
          ],
          byMethod: [],
          compareSummary: null,
          gateFailures: [{ gate: "G01", count: 0, sampleRefs: [sentinel] }],
          topFailures: [
            {
              itemId: holdoutItemId,
              caseId: testCaseId,
              externalId: `E2E-${sentinel}`,
              method: "run_answer",
              question: `机密考题 ${sentinel}`,
              verdict: "failed",
              score: 40,
              rationale: `泄露检测 ${sentinel}`,
              failedGates: ["G01"],
            },
          ],
          manifest: {
            jobId: holdoutJobId,
            jobName: "E2E Holdout 防泄漏任务",
            mode: "single",
            targetA: holdoutTargetConfig.targetA,
            targetB: null,
            judgeModel: "gpt-4o",
            bindings: [
              {
                setId,
                setVersion: 1,
                setName: "E2E进化集",
                setContentDigest: sha256("set"),
                partition: "test",
                standardId: stdId,
                standardVersion: 1,
                standardName: "Std",
                standardDigest: sha256("std"),
                sampleStrategy: "full",
                sampleCap: null,
                sampleSeed: null,
                explicitCaseIds: [testCaseId, sentinel],
                repeatCount: 1,
                metrics: ["pass_rate"],
                plannedCases: 1,
                plannedTrials: 1,
              },
            ],
          },
        }),
        platformId,
      ],
    );

    return { readyTaskId, releasedTaskId, holdoutJobId, holdoutReportId, sentinel };
  } finally {
    await client.end();
  }
}

test("Lesson 40 受控进化全链路浏览器端到端验收（1440px & 390px + 权限 + Holdout 脱敏 + C-01..C-10）", async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(120000);
  const origin = baseURL!;
  const fixtures = await seedEvolutionE2EFixtures();

  // 1. Login as Platform Admin
  const login = await page.request.post("/api/web/v1/auth/login", {
    headers: { origin },
    data: { loginName: "teaching.platform", password: process.env.WEB_TEST_PASSWORD },
  });
  expect(login.status()).toBe(200);

  await page.setViewportSize({ width: 1440, height: 960 });

  // Track assets API header (FE-P0-1 regression: MUST have X-Compass-View-Revision, zero reload loop!)
  const assetsRespPromise = page.waitForResponse(
    (resp) =>
      resp.url().includes("/api/web/v1/evalops/evolution/assets") &&
      resp.request().method() === "GET",
  );

  await page.goto("/t/yuanshan/w/zongbu/admin/evalops#evolution");

  // Verify C-01 7th tab, C-02 subtabs, C-04 sync button
  await expect(page.getByRole("link", { name: "受控进化" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "问题中心" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page.getByRole("tab", { name: "进化任务" })).toBeVisible();
  await expect(page.getByRole("button", { name: "同步异常问题" })).toBeVisible();

  const assetsResp = await assetsRespPromise;
  expect(assetsResp.status(), await assetsResp.text()).toBe(200);
  expect(assetsResp.headers()["x-compass-view-revision"]).toBeTruthy();

  // 2. Manual Badcase creation -> Detail Drawer (640px) -> Confirm as prompt -> One-click Launch Evolution (FE-P0-3!)
  await page.getByRole("button", { name: "手工录入问题" }).click();
  await page.getByLabel("问题标题 *").fill("E2E 华东退货率口径偏差");
  await page.getByLabel("用户提问 / 复现输入 *").fill("华东区近 7 天净退货率是多少？");
  await page.getByLabel("期望行为（可选）").fill("应按实付口径扣除满减后计算退货率");
  await page.getByRole("button", { name: "保存录入" }).click();

  // Detail drawer opens with verbatim C-05 notice
  await expect(
    page.getByText(
      "新样本仅锁定写入目标评测集的 Validation 草稿分区，须在既有金标准抽屉完成复核并发布新版本后生效，绝不自动变更 Holdout 测试集。",
    ),
  ).toBeVisible();
  await page.getByLabel("失败分类").selectOption("semantic");
  await page.getByLabel("根因归属（仅 Prompt / Skill 允许自动优化）").selectOption("prompt");
  await page
    .getByLabel("建议关联 PromptOps 白名单资产")
    .selectOption("tasks/data_analysis/system.md");
  await page.getByRole("button", { name: "确认问题" }).click();
  await expect(page.getByText("已确认该 Badcase，原始 AI 诊断记录已完整保留。")).toBeVisible();

  // Click "基于此问题发起进化" -> MUST switch to #evolution/tasks AND keep TaskCreateDrawer open with prefill!
  await page.getByRole("button", { name: "基于此问题发起进化" }).click();
  await expect(page).toHaveURL(/#evolution\/tasks/);
  await expect(page.getByText("新建受控进化任务（先选定 PromptOps 资产）")).toBeVisible();

  // Verify C-06 PromptOps asset selector & read-only disabled suffix
  const assetSelect = page.getByLabel("目标优化资产（来自 PromptOps） *");
  await expect(assetSelect).toHaveValue("tasks/data_analysis/system.md");
  const readonlyOptions = await assetSelect.locator("option[disabled]").allTextContents();
  expect(readonlyOptions.some((t) => t.includes("（只读不可优化）"))).toBe(true);
  // Real PromptOps body preview loaded from live Agent
  await expect(page.locator(".evo-preview-pre")).toBeVisible();

  // Close drawer with Escape
  await page.keyboard.press("Escape");
  await expect(page.getByText("新建受控进化任务（先选定 PromptOps 资产）")).toBeHidden();

  // Check zero horizontal overflow at 1440px
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  // 3. Open ready_for_release Task Detail as Platform Admin -> 4-category filter, 4 unchecked checkboxes, C-09 modal binds R1-C1 even when previewing R1-C2!
  await page.goto(`/t/yuanshan/w/zongbu/admin/evalops#evolution/tasks/${fixtures.readyTaskId}`);
  await expect(page.getByText("E2E待发布受控进化任务")).toBeVisible();
  // Verify 4-category filter pills including Uncomparable
  await expect(page.getByRole("button", { name: /不可比 \(1\)/ })).toBeVisible();
  await page.getByRole("button", { name: /不可比 \(1\)/ }).click();
  await expect(page.getByText("E2E-UNC-1")).toBeVisible();

  // Preview non-selected candidate R1-C2 -> verify release banner warns & C-09 modal still binds R1-C1 (FE-P1-2!)
  await page.getByRole("button", { name: /R1 · R1-C2/ }).click();
  await expect(page.getByText(/将严格发布已通过 Holdout 终检的选定候选/)).toBeVisible();

  // All 4 review checkboxes MUST initially be unchecked & release button disabled
  const checkboxes = page.locator(".evo-checklist input[type='checkbox']");
  await expect(checkboxes).toHaveCount(4);
  for (let i = 0; i < 4; i++) {
    await expect(checkboxes.nth(i)).not.toBeChecked();
  }
  const releaseBtn = page.getByRole("button", { name: "批准并发布到 PromptOps" });
  await expect(releaseBtn).toBeDisabled();

  for (let i = 0; i < 4; i++) {
    await checkboxes.nth(i).check();
  }
  await expect(releaseBtn).toBeEnabled();
  await releaseBtn.click();

  // Verbatim C-09 modal MUST show R1-C1 (NOT R1-C2!)
  await expect(page.getByText("确认发布到 PromptOps")).toBeVisible();
  await expect(
    page.getByText(
      /将以候选 R1-C1 仅覆盖 tasks\/data_analysis\/system\.md 并生成新的 PromptOps 生产快照/,
    ),
  ).toBeVisible();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /取\s*消/ })
    .click();

  // 4. Open released Task Detail as Platform Admin -> verify verbatim C-10 Rollback modal
  await page.goto(`/t/yuanshan/w/zongbu/admin/evalops#evolution/tasks/${fixtures.releasedTaskId}`);
  await page.getByRole("button", { name: "回滚目标资产" }).click();
  await expect(page.getByText("确认回滚目标资产")).toBeVisible();
  await expect(
    page.getByText(
      /将 tasks\/data_analysis\/system\.md 恢复至发布前版本 v1 并生成新的 PromptOps 恢复快照/,
    ),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "确认精准回滚" })).toBeDisabled();
  await page.getByLabel("回滚原因（必填）*").fill("上线后发现回归指标异常");
  await expect(page.getByRole("button", { name: "确认精准回滚" })).toBeEnabled();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /取\s*消/ })
    .click();

  // 5. Verify Holdout Job & Report pages show aggregate-only banners, hide Clone, and ZERO HOLDOUT_SENTINEL_955
  await page.goto(`/t/yuanshan/w/zongbu/admin/evalops#jobs/${fixtures.holdoutJobId}`);
  await expect(page.getByText(/Holdout 防过拟合验收任务/)).toBeVisible();
  await expect(page.getByRole("button", { name: "复制为新实验" })).toHaveCount(0);
  expect(await page.content()).not.toContain(fixtures.sentinel);

  await page.goto(`/t/yuanshan/w/zongbu/admin/evalops#reports/${fixtures.holdoutReportId}`);
  await expect(page.getByText("Holdout 脱敏聚合报告")).toBeVisible();
  await expect(page.getByRole("button", { name: "复制为新实验" })).toHaveCount(0);
  expect(await page.content()).not.toContain(fixtures.sentinel);

  // 6. Narrow viewport (390px) overflow check on #evolution
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/t/yuanshan/w/zongbu/admin/evalops#evolution");
  await expect(page.getByRole("tab", { name: "问题中心" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  // 7. Non-platform-admin (teaching.admin) in a fresh context -> verify verbatim C-08 notice & disabled Release/Rollback buttons!
  const adminContext = await browser.newContext({
    baseURL: origin,
    viewport: { width: 1440, height: 960 },
  });
  try {
    const adminPage = await adminContext.newPage();
    const adminLogin = await adminPage.request.post("/api/web/v1/auth/login", {
      headers: { origin },
      data: { loginName: "teaching.admin", password: process.env.WEB_TEST_PASSWORD },
    });
    expect(adminLogin.status()).toBe(200);
    await adminPage.goto(
      `/t/yuanshan/w/zongbu/admin/evalops#evolution/tasks/${fixtures.readyTaskId}`,
    );
    await expect(
      adminPage.getByText(
        "仅平台管理员可执行 PromptOps 生产发布与回滚；当前可完成实验验证与审阅意见记录。",
      ),
    ).toBeVisible();
    await expect(adminPage.getByRole("button", { name: "批准并发布到 PromptOps" })).toBeDisabled();
    await expect(adminPage.getByRole("button", { name: "回滚目标资产" })).toBeDisabled();

    await adminPage.goto(
      `/t/yuanshan/w/zongbu/admin/evalops#evolution/tasks/${fixtures.releasedTaskId}`,
    );
    await expect(
      adminPage.getByText(
        "仅平台管理员可执行 PromptOps 生产发布与回滚；当前可完成实验验证与审阅意见记录。",
      ),
    ).toBeVisible();
    await expect(adminPage.getByRole("button", { name: "回滚目标资产" })).toBeDisabled();
  } finally {
    await adminContext.close();
  }
});
