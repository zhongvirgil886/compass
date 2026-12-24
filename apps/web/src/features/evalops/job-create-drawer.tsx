"use client";

import { useEffect, useRef, useState } from "react";
import { Button, Checkbox, Form, Input, InputNumber, Radio, Select } from "antd";
import { Play } from "lucide-react";
import type {
  EvalClonePrepared,
  EvalExecutionOptions,
  EvalExecutionSetOption,
  EvalExperiment,
  EvalJobDetail,
  EvalMetric,
  EvalPreflightInput,
  EvalPreflightResult,
  EvalSampleStrategy,
  EvalTargetConfig,
} from "@/contracts/evalops-execution";
import { judgeNames } from "@/contracts/evalops-policy";
import { messageFor, useRead, type ExecClient } from "./client";
import { Modal } from "./evalops-modal";
import { formatCost, METHOD_LABELS } from "./exec-format";
import {
  kMetrics,
  metricDescriptions,
  metricLabels,
  routeNames,
  samplingNames,
  singleMetrics,
} from "./experiment-format";
import { Reading } from "./widgets";

export type EditorInit = {
  experiment?: EvalExperiment;
  copy?: boolean;
  clone?: EvalClonePrepared;
  setKey?: string;
};

type Props = {
  client: ExecClient;
  initial: EditorInit;
  onClose: () => void;
  onSaved: (experiment: EvalExperiment) => void;
  onCreated: (job: EvalJobDetail) => void;
};

function setKey(set: EvalExecutionSetOption) {
  return set.setId + ":" + set.version;
}

function matchingStandard(options: EvalExecutionOptions, set: EvalExecutionSetOption) {
  return options.standards.find(
    (s) =>
      s.standardId === set.defaultStandard?.standardId && s.version === set.defaultStandard.version,
  );
}

const availability = (options: EvalExecutionOptions, set: EvalExecutionSetOption) =>
  set.unavailableReason ||
  (!matchingStandard(options, set) ? "缺少有效的配套标准，请重新发布评测集。" : "");

export function JobCreateDrawer({ client, initial, onClose, onSaved, onCreated }: Props) {
  const { value, retry, error: loadError } = useRead<EvalExecutionOptions>(client, "jobs/options");
  const { experiment, copy, clone } = initial;
  const drawer = {
    open: true,
    wide: true,
    placement: "right" as const,
    title: copy || clone ? "复制实验" : experiment ? "编辑与复跑实验" : "新建实验",
    description: "每次运行锁定一套评测集、一份配套标准和一个被测目标。",
    onClose,
  };
  const original = experiment?.input ?? clone?.draft;
  const saved = original?.bindings[0];
  const origin = saved ? saved.setId + ":" + saved.setVersion : initial.setKey;
  const [name, setName] = useState(
    copy
      ? (experiment?.name + " 副本").slice(0, 120)
      : (experiment?.name ?? clone?.draft.name ?? ""),
  );
  const [description, describe] = useState(
    experiment?.description ?? clone?.draft.description ?? "",
  );
  const [selectedKey, select] = useState(origin);
  const [chosenPartition, partitionBy] = useState(saved?.partition);
  const [strategy, sampleBy] = useState<EvalSampleStrategy>(saved?.sampleStrategy ?? "full");
  const [chosenCap, setCap] = useState<number | null | undefined>(saved?.sampleCap);
  const [seed, setSeed] = useState(saved?.sampleSeed ?? "sample-1");
  const [ids, chooseCases] = useState(saved?.explicitCaseIds ?? []);
  const [count, repeat] = useState(saved?.repeatCount ?? 1);
  const [metrics, measure] = useState<EvalMetric[]>(saved?.metrics ?? singleMetrics);
  const [route, setRoute] = useState(original?.targetA.e01_mode ?? "jev_with_flash");
  const [routeModel, setRouteModel] = useState(
    original?.targetA.e01_mode === "flash_only" ? (original.targetA.provider_id ?? "") : "",
  );
  const [tokenBudget, setTokenBudget] = useState<number | null>(
    original?.budget.max_tokens ?? 300_000,
  );
  const [override, setOverride] = useState(original?.targetA.memory_top_k != null);
  const [limit, setLimit] = useState<number | null>(original?.targetA.memory_top_k ?? 5);
  const [chosenModel, setModel] = useState(
    original?.targetA.e01_mode ? undefined : original?.targetA.provider_id,
  );
  const [chosenPrompt, setPrompt] = useState(original?.targetA.prompt_snapshot_no);
  const [chosenJudge, setJudge] = useState(original?.judgeProviderId);
  const [busy, pending] = useState<"preflight" | "save_experiment" | "create" | null>(null);
  const [error, fail] = useState("");
  const [lastCheck, checked] = useState<{ key: string; result: EvalPreflightResult }>();
  const request = useRef<AbortController | null>(null);
  const idempotency = useRef<{ body: string; key: string } | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  if (!value)
    return (
      <Modal {...drawer}>
        <Reading error={loadError} retry={retry} label="正在读取评测集、配套标准与模型…" />
      </Modal>
    );

  // 选项异步到达后再计算默认值，加载和编辑共用同一个抽屉。
  const options = value;
  const selected = options.sets.find((s) =>
    selectedKey ? setKey(s) === selectedKey : !availability(options, s),
  );
  const partition = chosenPartition ?? (selected?.validation ? "validation" : "test");
  const cap = chosenCap === undefined ? Math.min(5, selected?.validation || 5) : chosenCap;
  const llms = options.models.filter((m) => m.kind === "llm");
  const defaultModel = (llms.find((m) => m.chatVisible) ?? llms[0])?.providerId;
  const model = chosenModel ?? defaultModel;
  const judge = chosenJudge ?? defaultModel;
  const prompt =
    chosenPrompt === null
      ? undefined
      : (chosenPrompt ?? options.promptSnapshots.find((s) => s.compatible)?.snapshotNo);
  const modelChoices = llms.map((m) => ({
    value: m.providerId,
    label: m.vendor + "/" + m.apiModel + (m.hasPricing ? "" : " · 费用未知"),
  }));
  const visibleModels = modelChoices.filter((_, i) => llms[i].chatVisible);
  const standard = selected && matchingStandard(options, selected);
  const method = selected?.method;
  const usesAgent = method === "run_search" || method === "run_answer";
  const directRoute = method === "route_intent" && route === "flash_only";
  const missingRouteModel = !!routeModel && !visibleModels.some((m) => m.value === routeModel);
  const needsJudge = standard?.judgeMode === "llm_judge";
  const cases = selected?.cases?.filter((c) => c.partition === "validation") ?? [];
  const available = selected?.[partition] ?? 0;
  const planned =
    strategy === "full"
      ? available
      : strategy === "explicit_ids"
        ? ids.length
        : Math.min(cap ?? 0, available);
  const lockedMismatch = !!(
    saved &&
    selected &&
    setKey(selected) === origin &&
    (saved.standardId !== standard?.standardId || saved.standardVersion !== standard.version)
  );
  const blocked =
    !selected || !standard || !!selected.unavailableReason || lockedMismatch || !available;
  const key = JSON.stringify([
    name,
    description,
    selected && setKey(selected),
    partition,
    strategy,
    cap,
    seed,
    ids,
    count,
    metrics,
    route,
    routeModel,
    tokenBudget,
    override,
    limit,
    model,
    prompt,
    judge,
  ]);
  if (lastCheck && lastCheck.key !== key) checked(undefined);
  const result = lastCheck?.key === key ? lastCheck.result : undefined;
  const ready = result?.ok === true;

  function changeSet(key: string) {
    const choice = options.sets.find((s) => setKey(s) === key);
    if (!choice) return;
    select(key);
    partitionBy(choice.validation ? "validation" : "test");
    sampleBy("full");
    chooseCases([]);
    setCap(undefined);
  }

  function changeCount(n: number) {
    repeat(n);
    if (n === 1)
      measure((previous) => {
        const eligible = previous.filter((metric) => singleMetrics.includes(metric));
        return eligible.length ? eligible : singleMetrics;
      });
    else if (count === 1) measure((previous) => [...previous, ...kMetrics]);
  }

  async function submit(action: "preflight" | "save_experiment" | "create") {
    if (!selected || !standard || blocked || request.current || (action === "create" && !ready))
      return;
    fail("");
    if (!name.trim()) return fail("请填写实验名称。");
    if (!metrics.length) return fail("请至少选择一项统计指标。");
    if (strategy === "stratified_cap" && (!cap || cap < 1 || cap > available || !seed.trim()))
      return fail("请填写有效的抽样上限和种子。");
    if (
      strategy === "explicit_ids" &&
      (!ids.length || ids.some((id) => !cases.some((c) => c.caseId === id)))
    )
      return fail("请在当前验证集内选择有效题号。");
    if (method === "search_memory" && override && (!limit || limit < 1 || limit > 10))
      return fail("检索 Top K 需为 1 到 10 之间的整数。");
    if (
      !tokenBudget ||
      !Number.isInteger(tokenBudget) ||
      tokenBudget < 1_000 ||
      tokenBudget > 50_000_000
    )
      return fail("Token 预算需为 1,000 到 50,000,000 之间的整数。");
    if (directRoute && missingRouteModel) return fail("原路由模型不可用，请重新选择。");
    if (usesAgent && (!model || !llms.some((m) => m.providerId === model && m.chatVisible)))
      return fail("请选择可用的主执行模型。");
    if (
      usesAgent &&
      prompt != null &&
      !options.promptSnapshots.some((s) => s.snapshotNo === prompt && s.compatible)
    )
      return fail("原 PromptOps 快照不可用，请重新选择。");
    if (needsJudge && (!judge || !llms.some((m) => m.providerId === judge)))
      return fail("请选择可用的裁判模型。");

    const targetA: EvalTargetConfig = {
      label: METHOD_LABELS[selected.method],
      memory_policy: "disabled",
      ...(method === "route_intent" ? { e01_mode: route } : {}),
      ...(directRoute && routeModel ? { provider_id: routeModel } : {}),
      ...(method === "search_memory" && override && limit ? { memory_top_k: limit } : {}),
      ...(usesAgent ? { provider_id: model, prompt_snapshot_no: prompt ?? null } : {}),
    };
    const input: EvalPreflightInput = {
      mode: "single",
      bindings: [
        {
          setId: selected.setId,
          setVersion: selected.version,
          partition,
          standardId: standard.standardId,
          standardVersion: standard.version,
          sampleStrategy: strategy,
          ...(strategy === "stratified_cap" ? { sampleCap: cap!, sampleSeed: seed.trim() } : {}),
          ...(strategy === "explicit_ids" ? { explicitCaseIds: ids } : {}),
          repeatCount: count,
          metrics,
        },
      ],
      targetA,
      judgeProviderId: needsJudge ? judge : null,
      budget: {
        max_concurrency: original?.budget.max_concurrency ?? 4,
        max_tokens: tokenBudget,
        max_cost_microusd: original?.budget.max_cost_microusd ?? 5_000_000,
      },
    };
    const controller = new AbortController();
    request.current = controller;
    pending(action);
    try {
      if (action === "preflight") {
        checked(undefined);
        const preview = await client.writeJob<EvalPreflightResult>(
          { action, ...input },
          controller.signal,
        );
        if (!controller.signal.aborted) checked({ key, result: preview });
        return;
      }
      const config = {
        ...input,
        action,
        name: name.trim(),
        description: description.trim(),
        ...(experiment && !copy
          ? { experimentId: experiment.experimentId, expectedRevision: experiment.revision }
          : {}),
      };
      if (action === "save_experiment") {
        const persisted = await client.writeJob<EvalExperiment>(config, controller.signal);
        if (!controller.signal.aborted) onSaved(persisted);
      } else {
        const body = JSON.stringify(config);
        if (idempotency.current?.body !== body)
          idempotency.current = { body, key: crypto.randomUUID() };
        const created = await client.writeJob<EvalJobDetail>(
          {
            ...config,
            idempotencyKey: idempotency.current.key,
            ...(clone ? { clonedFromJobId: clone.draft.clonedFromJobId } : {}),
          },
          controller.signal,
        );
        if (!controller.signal.aborted) onCreated(created);
      }
    } catch (err) {
      if (!controller.signal.aborted) fail(messageFor(err));
    } finally {
      request.current = null;
      if (!controller.signal.aborted) pending(null);
    }
  }

  return (
    <Modal
      {...drawer}
      busy={!!busy}
      footer={
        <div className="exec-editor-footer">
          {error && (
            <div role="alert" className="exec-banner danger">
              {error}
            </div>
          )}
          {result && (
            <div
              role={ready ? "status" : "alert"}
              className={`exec-preflight ${ready ? "" : "blocked"}`}
            >
              <strong>{ready ? "预检通过" : "预检未通过"}</strong>
              {ready && (
                <span>
                  {" "}
                  {result.totalCases} 题 · {result.totalTrials} 试次 · 约{" "}
                  {result.estimatedTokens.toLocaleString()} Tokens ·{" "}
                  {formatCost(
                    result.estimatedCostMicrousd ?? 0,
                    result.costUnknown || result.estimatedCostMicrousd == null,
                  )}
                </span>
              )}
              {[...result.blockers, ...result.warnings].map((text, i) => (
                <div key={i}>{text}</div>
              ))}
            </div>
          )}
          <div className="dialog-footer">
            <span className="exec-plan" aria-live="polite">
              {selected ? (
                <>
                  <strong>
                    {planned} 题 × {count} 次 = {planned * count} 试次
                  </strong>
                  {strategy !== "full" && " · 抽样评测"}
                </>
              ) : (
                "请选择评测集"
              )}
            </span>
            <Button type="text" disabled={!!busy} onClick={onClose}>
              取消
            </Button>
            <Button
              aria-label="保存实验"
              disabled={!!busy || blocked}
              loading={busy === "save_experiment"}
              onClick={() => void submit("save_experiment")}
            >
              保存实验
            </Button>
            <Button
              aria-label="执行预检"
              type={ready ? "default" : "primary"}
              disabled={!!busy || blocked}
              loading={busy === "preflight"}
              onClick={() => void submit("preflight")}
            >
              执行预检
            </Button>
            <Button
              aria-label="启动评测"
              type={ready ? "primary" : "default"}
              icon={<Play size={15} aria-hidden="true" />}
              disabled={!!busy || !ready || blocked}
              loading={busy === "create"}
              onClick={() => void submit("create")}
            >
              启动评测
            </Button>
          </div>
        </div>
      }
    >
      <Form
        component="div"
        layout="vertical"
        className="exec-editor"
        disabled={!!busy}
        colon={false}
      >
        {clone &&
          [...clone.driftBlockers, ...clone.driftWarnings].map((m, i) => (
            <div role="alert" key={i} className="exec-banner warn">
              {m}
            </div>
          ))}
        <div className="exec-form-2">
          <Form.Item label="实验名称" htmlFor="exec-name">
            <Input
              id="exec-name"
              autoFocus
              maxLength={120}
              value={name}
              placeholder="如 记忆召回上限优化"
              onChange={(e) => setName(e.target.value)}
            />
          </Form.Item>
          <Form.Item label="实验说明" htmlFor="exec-description">
            <Input
              id="exec-description"
              maxLength={1000}
              value={description}
              placeholder="本次想验证的假设（选填）"
              onChange={(e) => describe(e.target.value)}
            />
          </Form.Item>
        </div>
        <Form.Item
          label="选择评测集"
          extra={!options.sets.length ? "请先在评测集发布预检中绑定评估标准并冻结版本。" : null}
        >
          <Radio.Group
            aria-label="选择评测集"
            className="exec-datasets"
            value={selected && setKey(selected)}
            onChange={(e) => changeSet(e.target.value)}
          >
            {options.sets.map((set) => {
              const reason = availability(options, set);
              return (
                <Radio key={setKey(set)} value={setKey(set)} disabled={!!busy || !!reason}>
                  <strong>
                    {set.name} v{set.version}
                  </strong>
                  <small>{reason || `验证 ${set.validation} 题 · 测试 ${set.test} 题`}</small>
                </Radio>
              );
            })}
          </Radio.Group>
        </Form.Item>
        {blocked && (
          <div role="alert" className="exec-banner warn">
            {lockedMismatch
              ? "原标准与当前发布版本不符。"
              : selected?.unavailableReason || "当前没有可用的配套版本。"}{" "}
            请核对<a href="#sets">评测集</a>与<a href="#rules">评估标准</a>。
          </div>
        )}

        {selected && standard && !blocked && (
          <>
            <div className="exec-protocol">
              <span>
                被测对象 <strong>{METHOD_LABELS[selected.method]}</strong>
              </span>
              <span>
                配套评估标准{" "}
                <strong>
                  {standard.name} v{standard.version}
                </strong>
              </span>
              <span>{judgeNames[standard.judgeMode]} · 跟随发布版本</span>
            </div>
            {method === "route_intent" && (
              <div className={directRoute ? "exec-form-2" : undefined}>
                <Form.Item label="路由策略">
                  <Radio.Group
                    aria-label="路由策略"
                    value={route}
                    onChange={(e) => setRoute(e.target.value)}
                    optionType="button"
                    options={Object.entries(routeNames).map(([value, label]) => ({ value, label }))}
                  />
                </Form.Item>
                {directRoute && (
                  <Form.Item label="路由模型" htmlFor="exec-route-model">
                    <Select
                      id="exec-route-model"
                      value={routeModel}
                      onChange={setRouteModel}
                      options={[
                        { value: "", label: "平台默认（Flash）" },
                        ...(missingRouteModel
                          ? [
                              {
                                value: routeModel,
                                label: "原路由模型不可用，请重新选择",
                                disabled: true,
                              },
                            ]
                          : []),
                        ...visibleModels,
                      ]}
                    />
                  </Form.Item>
                )}
              </div>
            )}
            {method === "search_memory" && (
              <div className="exec-form-2">
                <Form.Item label="记忆检索上限">
                  <Radio.Group
                    aria-label="记忆检索上限"
                    value={override}
                    onChange={(e) => setOverride(e.target.value)}
                    optionType="button"
                    options={[
                      { value: false, label: "沿用题设" },
                      { value: true, label: "指定 Top K" },
                    ]}
                  />
                </Form.Item>
                {override && (
                  <Form.Item label="检索 Top K" htmlFor="exec-top-k">
                    <InputNumber
                      id="exec-top-k"
                      min={1}
                      max={10}
                      precision={0}
                      value={limit}
                      onChange={setLimit}
                    />
                  </Form.Item>
                )}
              </div>
            )}
            {(usesAgent || needsJudge) && (
              <div className="exec-models">
                {usesAgent && (
                  <>
                    <Form.Item label="主执行模型" htmlFor="exec-model">
                      <Select
                        id="exec-model"
                        placeholder="请选择可用模型"
                        value={model}
                        onChange={setModel}
                        options={visibleModels}
                      />
                    </Form.Item>
                    <Form.Item label="PromptOps 快照" htmlFor="exec-prompt">
                      <Select
                        id="exec-prompt"
                        placeholder="当前快照"
                        value={prompt}
                        onChange={setPrompt}
                        options={options.promptSnapshots.map((s) => ({
                          value: s.snapshotNo,
                          label: s.label,
                          disabled: !s.compatible,
                        }))}
                      />
                    </Form.Item>
                  </>
                )}
                {needsJudge && (
                  <Form.Item label="裁判模型" htmlFor="exec-judge">
                    <Select
                      id="exec-judge"
                      placeholder="请选择可用模型"
                      value={judge}
                      onChange={setJudge}
                      options={modelChoices}
                    />
                  </Form.Item>
                )}
              </div>
            )}

            <div className="exec-form-2">
              <Form.Item label="样本分区">
                <Radio.Group
                  aria-label="样本分区"
                  optionType="button"
                  value={partition}
                  onChange={(e) => {
                    partitionBy(e.target.value);
                    sampleBy("full");
                    chooseCases([]);
                  }}
                  options={[
                    {
                      value: "validation",
                      label: `验证集 (${selected.validation})`,
                      disabled: !selected.validation,
                    },
                    { value: "test", label: `测试集 (${selected.test})`, disabled: !selected.test },
                  ]}
                />
              </Form.Item>
              <Form.Item label="抽样方式">
                {partition === "test" ? (
                  <div className="exec-read-only">测试集仅允许全量执行</div>
                ) : (
                  <Radio.Group
                    aria-label="抽样方式"
                    optionType="button"
                    value={strategy}
                    options={Object.entries(samplingNames).map(([value, label]) => ({
                      value,
                      label,
                    }))}
                    onChange={(e) => sampleBy(e.target.value)}
                  />
                )}
              </Form.Item>
            </div>
            {strategy === "stratified_cap" && (
              <div className="exec-form-2">
                <Form.Item label="抽样上限" htmlFor="exec-cap">
                  <InputNumber
                    id="exec-cap"
                    min={1}
                    precision={0}
                    max={Math.min(1000, available)}
                    value={cap}
                    onChange={setCap}
                  />
                </Form.Item>
                <Form.Item label="抽样种子" htmlFor="exec-seed">
                  <Input
                    id="exec-seed"
                    value={seed}
                    maxLength={80}
                    onChange={(e) => setSeed(e.target.value)}
                  />
                </Form.Item>
              </div>
            )}
            {strategy === "explicit_ids" && (
              <Form.Item label={`选择验证题号（已选 ${ids.length}）`}>
                <Checkbox.Group<string>
                  className="exec-cases"
                  aria-label="选择验证题号"
                  value={ids}
                  onChange={chooseCases}
                  options={cases.map((c) => ({ value: c.caseId, label: c.externalId }))}
                />
                {!cases.length && (
                  <span role="alert">当前验证集没有可选题号，请检查样本权限。</span>
                )}
              </Form.Item>
            )}

            <div className="exec-form-2">
              <Form.Item label="执行方式">
                <Radio.Group
                  aria-label="执行方式"
                  optionType="button"
                  value={count > 1}
                  onChange={(e) => changeCount(e.target.value ? 2 : 1)}
                  options={[
                    { value: false, label: "单次执行" },
                    { value: true, label: "重复执行" },
                  ]}
                />
              </Form.Item>
              <Form.Item label="每题执行次数">
                {count > 1 ? (
                  <Radio.Group
                    aria-label="每题执行次数"
                    optionType="button"
                    value={count}
                    onChange={(e) => changeCount(e.target.value)}
                    options={[
                      { value: 2, label: "2 次" },
                      { value: 3, label: "3 次" },
                    ]}
                  />
                ) : (
                  <div className="exec-read-only">1 次 · 重复执行可统计稳定性</div>
                )}
              </Form.Item>
            </div>
            <Form.Item label="Token 预算" htmlFor="exec-token-budget">
              <InputNumber
                id="exec-token-budget"
                min={1_000}
                max={50_000_000}
                precision={0}
                value={tokenBudget}
                onChange={setTokenBudget}
              />
            </Form.Item>
            <Form.Item
              label="报告指标"
              extra="勾选项在报告中优先展示。发布门槛独立核算，技术重试沿用原试次。"
            >
              <Checkbox.Group<EvalMetric>
                className="exec-measures"
                aria-label="报告指标"
                value={metrics}
                onChange={measure}
                options={[...singleMetrics, ...kMetrics].map((metric) => ({
                  value: metric,
                  disabled: !!busy || (count === 1 && kMetrics.includes(metric)),
                  label: (
                    <>
                      <strong>{metricLabels[metric]}</strong>
                      <small>{metricDescriptions[metric]}</small>
                    </>
                  ),
                }))}
              />
            </Form.Item>
          </>
        )}
      </Form>
    </Modal>
  );
}
