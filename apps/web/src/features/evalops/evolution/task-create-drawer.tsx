"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Drawer } from "antd";
import type {
  BadcaseSummary,
  EvolutionMethod,
  EvolutionPromptAssetCatalog,
  EvolutionPromptAssetContent,
  EvolutionTaskDetail,
  EvolutionTaskPreflightResult,
} from "@/contracts/evalops-evolution";
import type { EvalExecutionOptions } from "@/contracts/evalops-execution";
import { messageFor, useRead, type SetClient } from "../client";
import { METHOD_LABELS } from "../exec-format";
import { EVOLUTION_COPY, RUBRIC_CRITERION_LABELS } from "./evolution-labels";

export function TaskCreateDrawer({
  client,
  open,
  prefill,
  onClose,
  onCreated,
}: {
  client: SetClient;
  open: boolean;
  prefill?: { assetPath?: string | null; badcaseIds?: string[] } | null;
  onClose: () => void;
  onCreated: (detail: EvolutionTaskDetail) => void;
}) {
  const assetsQuery = useRead<EvolutionPromptAssetCatalog>(client, "evolution/assets");
  const optionsQuery = useRead<EvalExecutionOptions>(client, "jobs/options");
  const badcasesQuery = useRead<{ items: BadcaseSummary[] }>(client, "badcases?status=confirmed");

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [targetAssetPath, setTargetAssetPath] = useState(() => prefill?.assetPath ?? "");
  const [setKey, setSetKey] = useState("");
  const [standardKey, setStandardKey] = useState("");
  const [providerId, setProviderId] = useState("");
  const [judgeProviderId, setJudgeProviderId] = useState("");
  const [primaryMetric, setPrimaryMetric] = useState("pass_rate");
  const [minTargetDelta, setMinTargetDelta] = useState(0.05);
  const [maxRegressionCases, setMaxRegressionCases] = useState(0);
  const [holdoutMaxDrop, setHoldoutMaxDrop] = useState(0);
  const [smokeCap, setSmokeCap] = useState(10);
  const [candidatesPerRound, setCandidatesPerRound] = useState<2 | 3>(3);
  const [maxRounds, setMaxRounds] = useState(3);
  const [protectedCriterionIds, setProtectedCriterionIds] = useState<string[]>([]);
  const [sourceBadcaseIds, setSourceBadcaseIds] = useState<string[]>(
    () => prefill?.badcaseIds ?? [],
  );
  const createKeyRef = useRef<{ sig: string; key: string } | null>(null);

  const [assetContentEntry, setAssetContentEntry] = useState<{
    key: string;
    asset: EvolutionPromptAssetContent;
  } | null>(null);
  const [preflight, setPreflight] = useState<EvolutionTaskPreflightResult | null>(null);
  const [busy, setBusy] = useState<"preflight" | "create" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const catalog = assetsQuery.value;
  const promptAssets = useMemo(
    () => (catalog?.items ?? []).filter((a) => a.assetType === "prompt"),
    [catalog],
  );
  const skillAssets = useMemo(
    () => (catalog?.items ?? []).filter((a) => a.assetType === "skill"),
    [catalog],
  );
  const effectiveAssetPath = useMemo(
    () => targetAssetPath || catalog?.items.find((a) => a.editable)?.path || "",
    [targetAssetPath, catalog],
  );
  const selectedAsset = useMemo(
    () => (catalog?.items ?? []).find((a) => a.path === effectiveAssetPath) ?? null,
    [catalog, effectiveAssetPath],
  );

  // Only show frozen sets with run_answer or run_search (or show all so C-07 incompatibility is visible!)
  const allSets = useMemo(() => optionsQuery.value?.sets ?? [], [optionsQuery.value]);
  const effectiveSetKey = useMemo(() => {
    if (setKey) return setKey;
    const preferred =
      allSets.find(
        (s) => (s.method === "run_answer" || s.method === "run_search") && s.validation > 0,
      ) ?? allSets[0];
    return preferred ? `${preferred.setId}@${preferred.version}` : "";
  }, [setKey, allSets]);
  const selectedSet = useMemo(
    () => allSets.find((s) => `${s.setId}@${s.version}` === effectiveSetKey) ?? null,
    [allSets, effectiveSetKey],
  );

  const llmModels = useMemo(
    () => (optionsQuery.value?.models ?? []).filter((m) => m.kind === "llm"),
    [optionsQuery.value],
  );
  const effectiveProviderId = providerId || llmModels[0]?.providerId || "";
  const effectiveJudgeProviderId = judgeProviderId || llmModels[0]?.providerId || "";

  const compatibleStandards = useMemo(() => {
    const all = optionsQuery.value?.standards ?? [];
    if (!selectedSet) return all.filter((s) => s.judgeMode !== "human");
    return all.filter((s) => s.method === selectedSet.method && s.judgeMode !== "human");
  }, [optionsQuery.value, selectedSet]);

  const effectiveStandardKey = useMemo(() => {
    if (
      standardKey &&
      compatibleStandards.some((s) => `${s.standardId}@${s.version}` === standardKey)
    ) {
      return standardKey;
    }
    if (selectedSet?.defaultStandard) {
      const k = `${selectedSet.defaultStandard.standardId}@${selectedSet.defaultStandard.version}`;
      if (compatibleStandards.some((s) => `${s.standardId}@${s.version}` === k)) {
        return k;
      }
    }
    return compatibleStandards[0]
      ? `${compatibleStandards[0].standardId}@${compatibleStandards[0].version}`
      : "";
  }, [standardKey, selectedSet, compatibleStandards]);

  const selectedStandard = useMemo(
    () =>
      compatibleStandards.find((s) => `${s.standardId}@${s.version}` === effectiveStandardKey) ??
      null,
    [compatibleStandards, effectiveStandardKey],
  );

  const rubricCriteria = useMemo(() => {
    const def = selectedStandard?.definition;
    if (!def || def.scoring.kind !== "rubric") return [];
    return def.scoring.criteria.map((c) => ({
      id: c.id,
      label: RUBRIC_CRITERION_LABELS[c.id] ?? c.name ?? c.id,
    }));
  }, [selectedStandard]);

  const effectivePrimaryMetric = useMemo(() => {
    if (primaryMetric === "pass_rate" || primaryMetric === "avg_score") return primaryMetric;
    if (primaryMetric.startsWith("rubric_rating:")) {
      const dim = primaryMetric.slice("rubric_rating:".length);
      if (rubricCriteria.some((c) => c.id === dim)) return primaryMetric;
    }
    return "pass_rate";
  }, [primaryMetric, rubricCriteria]);

  const effectiveProtectedCriteria = useMemo(() => {
    const valid = new Set(rubricCriteria.map((c) => c.id));
    return protectedCriterionIds.filter((id) => valid.has(id));
  }, [protectedCriterionIds, rubricCriteria]);

  const confirmedBadcases = badcasesQuery.value?.items ?? [];

  const assetContentKey =
    open && catalog?.snapshotNo && effectiveAssetPath
      ? `${catalog.snapshotNo}:${effectiveAssetPath}`
      : "";
  const assetContent =
    assetContentKey && assetContentEntry?.key === assetContentKey ? assetContentEntry.asset : null;

  // Fetch read-only published asset body preview
  useEffect(() => {
    if (!assetContentKey || !catalog?.snapshotNo || !effectiveAssetPath) return;
    const ctrl = new AbortController();
    const qs = new URLSearchParams({
      snapshotNo: String(catalog.snapshotNo),
      path: effectiveAssetPath,
    });
    client
      .get<{ asset: EvolutionPromptAssetContent }>(`evolution/assets/content?${qs}`, ctrl.signal)
      .then((res) => {
        if (!ctrl.signal.aborted) {
          setAssetContentEntry({ key: assetContentKey, asset: res.asset });
        }
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setAssetContentEntry(null);
      });
    return () => ctrl.abort();
  }, [assetContentKey, catalog?.snapshotNo, effectiveAssetPath, client]);

  // Client-side immediate C-07 asset x method incompatibility banner
  const methodMismatchMsg = useMemo(() => {
    if (!selectedAsset || !selectedSet) return null;
    const isSupportedMethod =
      selectedSet.method === "run_answer" || selectedSet.method === "run_search";
    if (
      !isSupportedMethod ||
      !selectedAsset.compatibleMethods.includes(selectedSet.method as EvolutionMethod)
    ) {
      const mLabel = METHOD_LABELS[selectedSet.method] ?? selectedSet.method;
      return EVOLUTION_COPY.C07_INCOMPATIBLE(selectedAsset.path, mLabel);
    }
    return null;
  }, [selectedAsset, selectedSet]);

  function buildPayload() {
    if (!catalog?.snapshotNo || !selectedAsset || !selectedSet || !selectedStandard) return null;
    return {
      name: name.trim() || `优化 ${selectedAsset.path.split("/").slice(-2).join("/")}`,
      description: description.trim(),
      targetAssetPath: selectedAsset.path,
      baselineSnapshotNo: catalog.snapshotNo,
      setId: selectedSet.setId,
      setVersion: selectedSet.version,
      method: selectedSet.method,
      standardId: selectedStandard.standardId,
      standardVersion: selectedStandard.version,
      providerId: effectiveProviderId,
      judgeProviderId: effectiveJudgeProviderId,
      objectiveConfig: {
        primaryMetric: effectivePrimaryMetric,
        minTargetDelta: Number(minTargetDelta),
        maxRegressionCases: Number(maxRegressionCases),
        holdoutMaxDrop: Number(holdoutMaxDrop),
        protectedDimensions: effectiveProtectedCriteria.map((criterionId) => ({
          criterionId,
          maxDrop: 0.1,
        })),
        smokeCap: Number(smokeCap),
        smokeSeed: "evo-smoke-v1",
        candidatesPerRound,
      },
      sourceBadcaseIds,
      maxRounds,
    };
  }

  async function runPreflight() {
    const payload = buildPayload();
    if (!payload || busy) return;
    setBusy("preflight");
    setError(null);
    try {
      const res = await client.post<EvolutionTaskPreflightResult>(
        "evolution/tasks/preflight",
        payload,
      );
      setPreflight(res);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(null);
    }
  }

  async function handleCreate() {
    const payload = buildPayload();
    if (!payload || busy) return;
    setBusy("create");
    setError(null);
    const sig = JSON.stringify(payload);
    if (!createKeyRef.current || createKeyRef.current.sig !== sig) {
      createKeyRef.current = { sig, key: `evo-create:${crypto.randomUUID()}` };
    }
    try {
      const res = await client.post<{ detail: EvolutionTaskDetail }>(
        "evolution/tasks",
        {
          ...payload,
          idempotencyKey: createKeyRef.current.key,
        },
        { timeoutMs: 30_000 },
      );
      createKeyRef.current = null;
      setName("");
      setDescription("");
      setPreflight(null);
      onCreated(res.detail);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Drawer
      open={open}
      onClose={() => {
        if (!busy) onClose();
      }}
      closable={!busy}
      keyboard={!busy}
      maskClosable={!busy}
      size={960}
      rootClassName="evalops-drawer"
      title="新建受控进化任务（先选定 PromptOps 资产）"
      footer={
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 10,
          }}
        >
          <span style={{ fontSize: 12.5, color: "var(--muted)" }}>
            当前基线快照：{catalog ? `v${catalog.snapshotNo}` : "加载中…"}
            （全过程零污染生产草稿与版本）
          </span>
          <div style={{ display: "flex", gap: 8 }}>
            <Button onClick={onClose} disabled={Boolean(busy)}>
              取消
            </Button>
            <Button
              loading={busy === "preflight"}
              disabled={Boolean(busy) || Boolean(methodMismatchMsg) || !selectedAsset?.editable}
              onClick={() => void runPreflight()}
            >
              执行预检
            </Button>
            <Button
              type="primary"
              loading={busy === "create"}
              disabled={
                Boolean(busy) ||
                Boolean(methodMismatchMsg) ||
                !selectedAsset?.editable ||
                !selectedSet ||
                !selectedStandard ||
                !effectiveProviderId ||
                !effectiveJudgeProviderId
              }
              onClick={() => void handleCreate()}
            >
              创建进化任务
            </Button>
          </div>
        </div>
      }
    >
      {error && (
        <div className="evo-banner tone-danger" role="alert">
          {error}
        </div>
      )}

      {/* 1. Target PromptOps Asset Selection (Core Trade-off!) */}
      <section className="evo-section-card">
        <div className="evo-section-header">
          <h3>1. 选定具体循环优化的资产（Prompt / 内置 Skill）</h3>
          {catalog && <span className="eval-tag">已发布快照 v{catalog.snapshotNo}</span>}
        </div>
        <div className="evo-field">
          <label htmlFor="evo-target-asset">{EVOLUTION_COPY.C06_ASSET_LABEL} *</label>
          <select
            id="evo-target-asset"
            value={effectiveAssetPath}
            onChange={(e) => {
              setTargetAssetPath(e.target.value);
              setPreflight(null);
            }}
          >
            <option value="">请选择 PromptOps 中的具体资产…</option>
            <optgroup label="Prompt 资产">
              {promptAssets.map((a) => (
                <option key={a.path} value={a.path} disabled={!a.editable}>
                  {a.path} · v{a.version}
                  {a.editable ? "" : EVOLUTION_COPY.C06_READONLY_SUFFIX}
                </option>
              ))}
            </optgroup>
            <optgroup label="内置 Skill 资产（无脚本 Markdown）">
              {skillAssets.map((a) => (
                <option key={a.path} value={a.path} disabled={!a.editable}>
                  {a.path} · v{a.version}
                  {a.editable ? "" : EVOLUTION_COPY.C06_READONLY_SUFFIX}
                </option>
              ))}
            </optgroup>
          </select>
        </div>
        {selectedAsset && !selectedAsset.editable && (
          <div className="evo-banner tone-warn">
            {selectedAsset.readOnlyReason ?? "该资产为只读资产，不允许自动优化。"}
          </div>
        )}
        {assetContent && (
          <div className="evo-field">
            <label>
              基线正文预览（v{assetContent.version} · SHA {assetContent.sha256.slice(0, 10)}）
            </label>
            <pre className="evo-preview-pre">{assetContent.body}</pre>
          </div>
        )}
      </section>

      {/* 2. Task Metadata + Dataset / Standard / Models */}
      <section className="evo-section-card">
        <div className="evo-section-header">
          <h3>2. 绑定冻结评测集、评估标准与模型</h3>
        </div>
        <div className="evo-form-grid">
          <div className="evo-field">
            <label htmlFor="evo-task-name">任务名称 *</label>
            <input
              id="evo-task-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={
                selectedAsset
                  ? `优化 ${selectedAsset.path.split("/").slice(-2).join("/")}`
                  : "输入受控进化任务名称"
              }
            />
          </div>
          <div className="evo-field">
            <label htmlFor="evo-task-desc">优化背景说明（可选）</label>
            <input
              id="evo-task-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="简述要解决的核心 Badcase 现象"
            />
          </div>
          <div className="evo-field">
            <label htmlFor="evo-set-select">冻结评测集（支持综合回答 / 检索分析）*</label>
            <select
              id="evo-set-select"
              value={effectiveSetKey}
              onChange={(e) => {
                setSetKey(e.target.value);
                setPreflight(null);
              }}
            >
              <option value="">请选择已冻结评测集</option>
              {allSets.map((s) => (
                <option key={`${s.setId}@${s.version}`} value={`${s.setId}@${s.version}`}>
                  {s.name} v{s.version}（{METHOD_LABELS[s.method] ?? s.method} · Val {s.validation}{" "}
                  / Test {s.test}）
                </option>
              ))}
            </select>
          </div>
          <div className="evo-field">
            <label htmlFor="evo-std-select">配套 v4 评估标准（规则或 LLM 裁判）*</label>
            <select
              id="evo-std-select"
              value={effectiveStandardKey}
              onChange={(e) => {
                setStandardKey(e.target.value);
                setPreflight(null);
              }}
            >
              <option value="">请选择配套 v4 标准</option>
              {compatibleStandards.map((s) => (
                <option key={`${s.standardId}@${s.version}`} value={`${s.standardId}@${s.version}`}>
                  {s.name} v{s.version}（{s.judgeMode === "rule" ? "规则判分" : "LLM 裁判"}）
                </option>
              ))}
            </select>
          </div>
          <div className="evo-field">
            <label htmlFor="evo-target-model">被测运行模型（LLM）*</label>
            <select
              id="evo-target-model"
              value={effectiveProviderId}
              onChange={(e) => setProviderId(e.target.value)}
            >
              {llmModels.map((m) => (
                <option key={m.providerId} value={m.providerId}>
                  {m.apiModel}（{m.vendor}）
                </option>
              ))}
            </select>
          </div>
          <div className="evo-field">
            <label htmlFor="evo-judge-model">裁判与反思生成模型（LLM）*</label>
            <select
              id="evo-judge-model"
              value={effectiveJudgeProviderId}
              onChange={(e) => setJudgeProviderId(e.target.value)}
            >
              {llmModels.map((m) => (
                <option key={m.providerId} value={m.providerId}>
                  {m.apiModel}（{m.vendor}）
                </option>
              ))}
            </select>
          </div>
        </div>
        {methodMismatchMsg && (
          <div className="evo-banner tone-danger" role="alert">
            {methodMismatchMsg}
          </div>
        )}
      </section>

      {/* 3. Objective & Guardrails */}
      <section className="evo-section-card">
        <div className="evo-section-header">
          <h3>3. 结构化优化目标与串行实验预算</h3>
        </div>
        <div className="evo-form-grid">
          <div className="evo-field">
            <label htmlFor="evo-primary-metric">主优化指标</label>
            <select
              id="evo-primary-metric"
              value={effectivePrimaryMetric}
              onChange={(e) => {
                const next = e.target.value;
                setPrimaryMetric(next);
                if (next === "pass_rate") setMinTargetDelta(0.05);
                else if (next === "avg_score") setMinTargetDelta(5);
                else setMinTargetDelta(0.2);
              }}
            >
              <option value="pass_rate">通过率（pass_rate）</option>
              <option value="avg_score">综合均分（avg_score）</option>
              {rubricCriteria.map((c) => (
                <option key={c.id} value={`rubric_rating:${c.id}`}>
                  量规分项 · {c.label}（rubric_rating:{c.id}）
                </option>
              ))}
            </select>
          </div>
          <div className="evo-field">
            <label htmlFor="evo-min-delta">
              最小提升阈值（
              {effectivePrimaryMetric === "pass_rate"
                ? "0~0.5 小数"
                : effectivePrimaryMetric === "avg_score"
                  ? "0~50 分"
                  : "0~2.0 分"}
              ）
            </label>
            <input
              id="evo-min-delta"
              type="number"
              step={effectivePrimaryMetric === "avg_score" ? 1 : 0.05}
              min={0}
              max={
                effectivePrimaryMetric === "pass_rate"
                  ? 0.5
                  : effectivePrimaryMetric === "avg_score"
                    ? 50
                    : 2
              }
              value={minTargetDelta}
              onChange={(e) => setMinTargetDelta(Number(e.target.value))}
            />
          </div>
          <div className="evo-field">
            <label htmlFor="evo-max-reg">最大允许退化题数（默认 0）</label>
            <input
              id="evo-max-reg"
              type="number"
              min={0}
              max={50}
              value={maxRegressionCases}
              onChange={(e) => setMaxRegressionCases(Number(e.target.value))}
            />
          </div>
          {rubricCriteria.length > 0 && (
            <div className="evo-field">
              <label>防退化保护维度（单维度降幅上限 0.1）</label>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                {rubricCriteria.map((c) => {
                  const checked = effectiveProtectedCriteria.includes(c.id);
                  return (
                    <label
                      key={c.id}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 4,
                        fontSize: 12.5,
                        fontWeight: 400,
                      }}
                    >
                      <input
                        type="checkbox"
                        style={{ width: "auto", minHeight: "auto" }}
                        checked={checked}
                        onChange={(e) =>
                          setProtectedCriterionIds((prev) =>
                            e.target.checked ? [...prev, c.id] : prev.filter((id) => id !== c.id),
                          )
                        }
                      />
                      <span>{c.label}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <details className="evo-advanced-details">
          <summary>高级串行策略与 Holdout 门禁参数（Smoke 上限 / 轮次 / Holdout 容忍度）</summary>
          <div className="evo-form-grid" style={{ marginTop: 12 }}>
            <div className="evo-field">
              <label htmlFor="evo-holdout-drop">Holdout 允许最大降幅（默认 0，严格不退化）</label>
              <input
                id="evo-holdout-drop"
                type="number"
                step={0.01}
                min={0}
                max={10}
                value={holdoutMaxDrop}
                onChange={(e) => setHoldoutMaxDrop(Number(e.target.value))}
              />
            </div>
            <div className="evo-field">
              <label htmlFor="evo-smoke-cap">Smoke 初筛题数上限 / 每轮候选数 / 最大轮次</label>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8 }}>
                <input
                  id="evo-smoke-cap"
                  type="number"
                  aria-label="Smoke 题数上限"
                  min={1}
                  max={50}
                  value={smokeCap}
                  onChange={(e) => setSmokeCap(Number(e.target.value))}
                />
                <select
                  aria-label="每轮候选数"
                  value={candidatesPerRound}
                  onChange={(e) => setCandidatesPerRound(Number(e.target.value) as 2 | 3)}
                >
                  <option value={2}>2 候选/轮</option>
                  <option value={3}>3 候选/轮</option>
                </select>
                <select
                  aria-label="最大轮次"
                  value={maxRounds}
                  onChange={(e) => setMaxRounds(Number(e.target.value))}
                >
                  <option value={1}>最多 1 轮</option>
                  <option value={2}>最多 2 轮</option>
                  <option value={3}>最多 3 轮</option>
                </select>
              </div>
            </div>
          </div>
        </details>

        <div className="evo-field" style={{ marginTop: 12 }}>
          <label>关联已确认 Badcase（可选，最多 20 条）</label>
          <div
            style={{
              maxHeight: 110,
              overflowY: "auto",
              border: "1px solid var(--border)",
              borderRadius: 6,
              padding: 8,
              background: "var(--surface-subtle)",
            }}
          >
            {confirmedBadcases.length === 0 ? (
              <span style={{ fontSize: 12.5, color: "var(--muted)" }}>暂无已确认 Badcase</span>
            ) : (
              confirmedBadcases.map((bc) => {
                const checked = sourceBadcaseIds.includes(bc.badcaseId);
                return (
                  <label
                    key={bc.badcaseId}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      fontSize: 12.5,
                      fontWeight: 400,
                      marginBottom: 4,
                    }}
                  >
                    <input
                      type="checkbox"
                      style={{ width: "auto", minHeight: "auto" }}
                      checked={checked}
                      onChange={(e) => {
                        setSourceBadcaseIds((prev) =>
                          e.target.checked
                            ? [...prev, bc.badcaseId].slice(0, 20)
                            : prev.filter((id) => id !== bc.badcaseId),
                        );
                      }}
                    />
                    <span>
                      [{bc.badcaseCode}] {bc.title}
                    </span>
                  </label>
                );
              })
            )}
          </div>
        </div>
      </section>

      {preflight && (
        <section className="evo-section-card">
          <div className="evo-section-header">
            <h3>4. 预检结果</h3>
            <span className={`evo-badge tone-${preflight.ok ? "ok" : "danger"}`}>
              {preflight.ok ? "预检通过" : "存在阻断项"}
            </span>
          </div>
          <p style={{ margin: "0 0 8px", fontSize: 13 }}>
            Validation 题目 {preflight.validationCount} 题（Smoke 锁定{" "}
            {preflight.smokeCaseIds.length} 题） · Holdout（Test）题目 {preflight.testCount} 题 ·
            该版本 Holdout 累计终检 {preflight.setVersionHoldoutRuns} 次
          </p>
          {preflight.blockers.map((b, i) => (
            <div key={i} className="evo-banner tone-danger">
              阻断：{b}
            </div>
          ))}
          {preflight.warnings.map((w, i) => (
            <div key={i} className="evo-banner tone-warn">
              提醒：{w}
            </div>
          ))}
        </section>
      )}
    </Drawer>
  );
}
