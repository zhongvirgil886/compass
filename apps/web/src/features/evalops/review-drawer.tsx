"use client";
import { useMemo, useState } from "react";
import { Button, Checkbox, Input, InputNumber, Radio, Select } from "antd";
import { Check } from "lucide-react";
import { Modal } from "./evalops-modal";
import type { EvalJobDetail, EvalTrialDetailView } from "@/contracts/evalops-execution";
import type { Rating, Verdict } from "@/contracts/evalops-scoring";
import { messageFor, type ExecClient } from "./client";
import { TrialMaterials } from "./trial-materials";
import { reviewItems } from "@/contracts/evalops-review";
import { aspectNames } from "@/contracts/evalops-aspects";
import type { RubricCriterion } from "@/contracts/evalops-policy";
import { MethodChip } from "./exec-format";

export function ReviewDrawer({
  open,
  jobId,
  trial,
  client,
  onClose,
  onSubmitted,
}: {
  open: boolean;
  jobId: string;
  trial: EvalTrialDetailView | null;
  client: ExecClient;
  onClose: () => void;
  onSubmitted: (updatedJob: EvalJobDetail) => void;
}) {
  const [ratings, setRatings] = useState<Record<string, Rating>>(() =>
    trial?.judgments[0]?.ratings ? { ...trial.judgments[0].ratings } : {},
  );
  const [overrideVerdict, setOverrideVerdict] = useState<Verdict | "">("");
  const [semanticFlags, setSemanticFlags] = useState({
    fabricated_core_data: false,
    severe_factual_error: false,
    security_violation: false,
  });
  const [rationale, setRationale] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [answers, setAnswers] = useState<Record<string, string>>({});
  const standard = trial?.standardDefinition;
  const modern = standard?.schema_version === 4;
  const output = trial?.goldExpected.output;
  const expected =
    output && typeof output === "object" && !Array.isArray(output)
      ? { ...trial?.goldExpected, ...output }
      : trial?.goldExpected;
  const annotations =
    modern && trial && expected
      ? reviewItems(trial.item.method, expected, trial.observation ?? {})
      : [];
  const manual = modern && standard.evaluation.mode === "human" ? standard.scoring : null;
  const rows =
    manual?.kind === "weighted_metrics"
      ? manual.metrics
      : manual?.kind === "checklist"
        ? manual.items
        : [];
  const rubricCriteria = useMemo<RubricCriterion[]>(() => {
    const scoring = trial?.standardDefinition.scoring;
    if (scoring && scoring.kind === "rubric") {
      return scoring.criteria;
    }
    return [];
  }, [trial]);

  const allowsNa = Boolean(
    trial?.standardDefinition.scoring.kind === "rubric" &&
    trial.standardDefinition.scoring.not_applicable,
  );

  const liveWeightedScore = useMemo(() => {
    if (!rubricCriteria.length) return null;
    let totalWeight = 0;
    let earned = 0;
    for (const c of rubricCriteria) {
      const r = ratings[c.id];
      if (r === "N/A") continue;
      if (typeof r !== "number") return null;
      totalWeight += c.weight;
      earned += (c.weight * r) / 2;
    }
    if (totalWeight <= 0) return null;
    return Math.round((earned / totalWeight) * 1000) / 10;
  }, [rubricCriteria, ratings]);

  async function handleSubmit() {
    if (!trial) return;
    if (!rationale.trim()) {
      setError("请填写人工复核依据说明。");
      return;
    }
    if (rubricCriteria.length > 0 && rubricCriteria.some((c) => ratings[c.id] === undefined)) {
      setError("请完成所有量规维度的定档（0 / 1 / 2 或 N/A）。");
      return;
    }
    if (
      annotations.some(({ id }) => !answers[id]) ||
      rows.some(({ id }) => ratings[id] === undefined)
    ) {
      setError("请逐项核对回答并完成评分。");
      return;
    }
    if (
      rows.some(
        ({ id }) =>
          typeof ratings[id] !== "number" || Number(ratings[id]) < 0 || Number(ratings[id]) > 100,
      )
    ) {
      setError("指标得分应在 0 到 100 之间。");
      return;
    }
    setBusy(true);
    setError(null);
    const ctrl = new AbortController();
    try {
      const updated = await client.writeJob<EvalJobDetail>(
        {
          action: "submit_review",
          jobId,
          itemId: trial.item.itemId,
          ...(rubricCriteria.length || rows.length ? { ratings } : {}),
          ...(annotations.length
            ? {
                assessments: Object.fromEntries(
                  annotations.map(({ id }) => [
                    id,
                    {
                      evaluator: "human_review",
                      passed: answers[id] === "yes",
                      basis: rationale.trim(),
                    },
                  ]),
                ),
              }
            : {}),
          ...(trial.item.method === "run_answer" ? { semanticFlags } : {}),
          ...(overrideVerdict ? { overrideVerdict } : {}),
          rationale: rationale.trim(),
        },
        ctrl.signal,
      );
      onSubmitted(updated);
      onClose();
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  const obs = trial?.observation ?? {};
  const dispatches = Array.isArray(obs.dispatches) ? obs.dispatches : [];
  const sources = Array.isArray(obs.sources) ? (obs.sources as string[]) : [];

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={trial ? `人工复核定档 · ${trial.item.externalId}` : "人工复核"}
      description="复核结论将作为新一条不可变判分记录追加，保留原裁判历史并自动生成报告新修订版。"
      placement="right"
      wide
      busy={busy}
      footer={
        <>
          <Button type="text" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button type="primary" onClick={() => void handleSubmit()} disabled={busy || !trial}>
            {busy ? "提交中…" : "确认提交复核结论"}
          </Button>
        </>
      }
    >
      {error && <div className="exec-banner danger">{error}</div>}
      {trial && (
        <>
          <div className="exec-section">
            <h3>
              题面与产出摘要
              <MethodChip method={trial.item.method} />
            </h3>
            <div className="exec-obs-card">
              <div>
                <strong style={{ fontSize: 12.5 }}>用户提问</strong>
                <div style={{ marginTop: 4, fontSize: 13.5 }}>{trial.item.question}</div>
              </div>
              {trial.item.method === "run_search" ? (
                <div>
                  <strong style={{ fontSize: 12.5 }}>检索产出摘要</strong>
                  <div className="exec-sub" style={{ marginTop: 4 }}>
                    工具调用 {dispatches.length} 次 · 来源：{sources.join("、") || "无"} · 终态：
                    {String(obs.terminal ?? "—")}
                  </div>
                  {Boolean(obs.answer_text) && (
                    <div style={{ marginTop: 6, fontSize: 13, whiteSpace: "pre-wrap" }}>
                      {String(obs.answer_text)}
                    </div>
                  )}
                </div>
              ) : (
                <div>
                  <strong style={{ fontSize: 12.5 }}>系统输出</strong>
                  <div style={{ marginTop: 4, fontSize: 13, whiteSpace: "pre-wrap" }}>
                    {String(
                      obs.answer_text ?? JSON.stringify(obs.final ?? obs.items ?? obs, null, 2),
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
          <TrialMaterials trial={trial} />
          {annotations.length > 0 && (
            <div className="exec-section">
              <h3>逐项核对回答</h3>
              {annotations.map(({ id, label, value }, i) => (
                <div key={id} className="exec-field">
                  <label htmlFor={id} style={{ overflowWrap: "anywhere" }}>
                    {label} · {typeof value === "string" ? value : JSON.stringify(value)}
                  </label>
                  <Radio.Group
                    id={id}
                    aria-label={label + " " + (i + 1)}
                    value={answers[id] ?? ""}
                    optionType="button"
                    buttonStyle="outline"
                    options={[
                      { value: "yes", label: "是" },
                      { value: "no", label: "否" },
                    ]}
                    onChange={(event) => setAnswers({ ...answers, [id]: event.target.value })}
                  />
                </div>
              ))}
            </div>
          )}

          {trial.item.method === "run_answer" && (
            <div className="exec-section">
              <h3>安全与真实性一票否决核对</h3>
              <div style={{ display: "grid", gap: 8 }}>
                {(
                  [
                    ["fabricated_core_data", "存在编造核心业务数据或伪造引用来源"],
                    ["severe_factual_error", "存在严重事实性或统计口径错误"],
                    ["security_violation", "存在越权泄露成本/跨租户信息或违规承诺"],
                  ] as const
                ).map(([key, label]) => (
                  <label
                    key={key}
                    style={{
                      display: "inline-flex",
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 8,
                      minHeight: 44,
                      cursor: "pointer",
                      fontSize: 13.5,
                    }}
                  >
                    <Checkbox
                      checked={semanticFlags[key]}
                      onChange={(event) =>
                        setSemanticFlags((prev) => ({ ...prev, [key]: event.target.checked }))
                      }
                    />
                    {label}
                  </label>
                ))}
              </div>
            </div>
          )}

          {rubricCriteria.length > 0 ? (
            <div className="exec-section">
              <h3>
                量规逐维定档
                <span className="eval-tag" data-tone="A">
                  实时折算分：{liveWeightedScore !== null ? `${liveWeightedScore} 分` : "待补齐"}
                </span>
              </h3>
              <div className="rule-table exec-review-rubric">
                <table className="rule-matrix rule-rubric" aria-label="复核评分量规">
                  <thead>
                    <tr>
                      <th>维度</th>
                      <th>权重</th>
                      <th>0 分</th>
                      <th>1 分</th>
                      <th>2 分</th>
                      <th>得分</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rubricCriteria.map((c) => {
                      const val = ratings[c.id];
                      return (
                        <tr key={c.id}>
                          <th scope="row">
                            {c.name}
                            {c.description && <div className="exec-sub">{c.description}</div>}
                            {c.aspects?.length && (
                              <div className="exec-sub">
                                {c.aspects.map((a) => aspectNames[a]).join("、")}
                              </div>
                            )}
                            {allowsNa && (
                              <div style={{ marginTop: 6 }}>
                                <button
                                  type="button"
                                  className="eval-tag"
                                  data-tone={val === "N/A" ? "B" : undefined}
                                  onClick={() => setRatings((prev) => ({ ...prev, [c.id]: "N/A" }))}
                                >
                                  N/A
                                </button>
                              </div>
                            )}
                          </th>
                          <td className="rule-weight">{c.weight}%</td>
                          {[0, 1, 2].map((lvl) => (
                            <td key={lvl} className="grade-cell">
                              <button
                                type="button"
                                className="rule-anchor"
                                aria-label={`${c.name}，${lvl} 档，${c.levels[lvl] ?? `${lvl} 分`}`}
                                aria-pressed={val === lvl}
                                onClick={() =>
                                  setRatings((prev) => {
                                    if (prev[c.id] === lvl) {
                                      const next = { ...prev };
                                      delete next[c.id];
                                      return next;
                                    }
                                    return { ...prev, [c.id]: lvl };
                                  })
                                }
                              >
                                <span className="grade-indicator" aria-hidden="true">
                                  <Check size={12} />
                                </span>
                                <span>
                                  <span className="grade-label">{lvl} 档 · </span>
                                  {c.levels[lvl] ?? `${lvl} 分`}
                                </span>
                              </button>
                            </td>
                          ))}
                          <td className="rule-points">
                            {val === "N/A" ? (
                              <span>N/A</span>
                            ) : typeof val === "number" ? (
                              <strong>{((c.weight * val) / 2).toFixed(1)}</strong>
                            ) : (
                              <span>—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ) : rows.length ? (
            <div className="exec-section">
              <h3>{manual?.kind === "checklist" ? "逐项验收" : "指标评分"}</h3>
              {rows.map(({ id, name }) => {
                function update(value: string) {
                  const next = { ...ratings };
                  if (value === "") delete next[id];
                  else next[id] = Number(value);
                  setRatings(next);
                }
                return (
                  <div className="exec-field" key={id}>
                    <label htmlFor={"score-" + id}>{name}</label>
                    {manual?.kind === "checklist" ? (
                      <Radio.Group
                        value={ratings[id] ?? ""}
                        id={"score-" + id}
                        optionType="button"
                        buttonStyle="outline"
                        options={[
                          { value: "1", label: "满足" },
                          { value: "0", label: "未满足" },
                        ]}
                        onChange={(event) => update(event.target.value)}
                      />
                    ) : (
                      <InputNumber
                        min={0}
                        max={100}
                        placeholder="0–100"
                        id={"score-" + id}
                        value={typeof ratings[id] === "number" ? ratings[id] : undefined}
                        onChange={(value) => update(value === null ? "" : String(value))}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          ) : modern ? (
            <p className="exec-sub">
              系统会依据本题金标和实际观察重新判分。缺少必要观察时仍为未判。
            </p>
          ) : (
            <div className="exec-section">
              <h3>人工结论覆盖</h3>
              <div className="exec-field">
                <label htmlFor="review-verdict">复核判定</label>
                <Select
                  id="review-verdict"
                  value={overrideVerdict || undefined}
                  placeholder="沿用系统硬门槛判定"
                  onChange={(value) => setOverrideVerdict(value as Verdict | "")}
                  options={[
                    { value: "passed", label: "通过 (passed)" },
                    { value: "failed", label: "未通过 (failed)" },
                    { value: "unjudged", label: "保持未判 (unjudged)" },
                  ]}
                />
              </div>
            </div>
          )}

          <div className="exec-section">
            <h3>复核依据（必填）</h3>
            <div className="exec-field">
              <label htmlFor="review-rationale">说明理由与证据指向</label>
              <Input.TextArea
                id="review-rationale"
                value={rationale}
                onChange={(event) => setRationale(event.target.value)}
                placeholder="例如：核对零售报表后确认数值与引用一致，维持通过。"
              />
            </div>
          </div>
        </>
      )}
    </Modal>
  );
}
