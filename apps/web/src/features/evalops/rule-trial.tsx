import { useState } from "react";
import { Button, Input, InputNumber, Radio, Select } from "antd";
import { Check, Play } from "lucide-react";
import { Modal } from "./evalops-modal";
import { UiButton } from "@/components/ui/button";
import { UiCodeBlock } from "@/components/ui/code-block";
import {
  type CalibrationCase,
  type Trial,
  type Decision,
  casesFor,
  type Rating,
  calibrationLabels,
  templateFor,
} from "@/contracts/evalops-scoring";
import {
  type Definition,
  exampleDefinition,
  definitionDiff,
  type Scoring,
  type ScoringV4,
  type RubricCriterion,
} from "@/contracts/evalops-policy";
import { scoreBound, scoreInputs, inputExamples } from "@/contracts/evalops-policy";
import { aspectNames } from "@/contracts/evalops-aspects";
import { applicableWeight } from "@/contracts/evalops-search-rubric";
import type { StandardVersion } from "@/contracts/evalops-standards";
import { scoringIcons, scoringKey } from "./set-common";

export const metrics = { recall: "召回", precision: "准确率", order: "顺序" };
export type Ratings = Record<string, Rating>;
const verdicts = { passed: "通过", failed: "未通过", unjudged: "未判定" };
const tones = { passed: "A", failed: "D", unjudged: "B" };

export function Verdict({ decision }: { decision: Decision }) {
  return (
    <span className="eval-tag" data-tone={tones[decision.verdict]}>
      {verdicts[decision.verdict]}
    </span>
  );
}
export function GradeHeaders() {
  return (
    <>
      <th scope="col">维度</th>
      <th scope="col">权重</th>
      {[0, 1, 2].map((level) => (
        <th key={level} scope="col">
          {level} 档
        </th>
      ))}
    </>
  );
}
export function CriterionLabel({ criterion }: { criterion: RubricCriterion }) {
  return (
    <>
      {criterion.name}
      {criterion.description && (
        <small className="rule-criterion-note">{criterion.description}</small>
      )}
      {criterion.aspects?.length ? (
        <small className="rule-criterion-note">
          {criterion.aspects.map((k) => aspectNames[k]).join("、")}
        </small>
      ) : null}
    </>
  );
}
function Rubric({
  scoring,
  ratings,
  change,
  decision,
}: {
  scoring: Extract<Definition["scoring"], { kind: "rubric" }>;
  ratings: Ratings;
  change: (ratings: Ratings) => void;
  decision: Decision;
}) {
  const { criteria, not_applicable: allowNA } = scoring;
  const weight = applicableWeight(scoring, ratings);
  function pick(id: string, grade: Rating) {
    const next = { ...ratings };
    if (next[id] === grade) delete next[id];
    else next[id] = grade;
    change(next);
  }
  return (
    <div className="rule-table">
      <table className="rule-matrix rule-rubric" aria-label="评分量规试评">
        <thead>
          <tr>
            <GradeHeaders />
            <th scope="col">得分 / 满分</th>
          </tr>
        </thead>
        <tbody>
          {criteria.map((k, i) => (
            <tr key={k.id}>
              <th scope="row">
                <CriterionLabel criterion={k} />
              </th>
              <td className="rule-weight">{k.weight}%</td>
              {k.levels.map((text, j) => (
                <td key={j} className="grade-cell">
                  <button
                    type="button"
                    className="rule-anchor"
                    data-row={i}
                    data-grade={j}
                    aria-pressed={ratings[k.id] === j}
                    aria-label={`${k.name}，${j} 档，${text}`}
                    onClick={() => pick(k.id, j)}
                  >
                    <span className="grade-indicator">
                      <Check size={14} aria-hidden="true" />
                    </span>
                    <span>
                      <span className="grade-label">{j} 档 · </span>
                      {text}
                    </span>
                  </button>
                </td>
              ))}
              <td className="rule-points" id={"r-points" + i}>
                {ratings[k.id] === "N/A" ? (
                  <span>不适用</span>
                ) : ratings[k.id] === undefined ? (
                  <span className="eval-tag" data-tone="B">
                    未评分
                  </span>
                ) : (
                  <>
                    <strong>{decision.parts[k.id] ?? "—"}</strong> /{" "}
                    {Math.round((k.weight * 10000) / weight) / 100}
                  </>
                )}
                {allowNA && (
                  <button
                    type="button"
                    className="rule-na"
                    aria-label={k.name + "，N/A 不适用"}
                    aria-pressed={ratings[k.id] === "N/A"}
                    onClick={() => pick(k.id, "N/A")}
                  >
                    N/A
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">合计</th>
            <td>100%</td>
            <td colSpan={3}>
              {allowNA
                ? `适用权重 ${weight}%，排除 N/A 后按比例折算为百分制。`
                : "各维度得分 = 档位 ÷ 2 × 权重分值"}
            </td>
            <td id="rule-total">{decision.score ?? "—"} / 100</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

function Checks({ scoring: c, generic }: { scoring: Definition["scoring"]; generic?: boolean }) {
  const rows: string[][] = [];
  if (c.kind === "weighted" || c.kind === "weighted_metrics") {
    for (const m of c.metrics)
      rows.push([m.name, "指标分数 × 权重", m.weight + "%", "指标须在 0–100 分之间。"]);
  } else if (c.kind === "checklist") {
    for (const item of c.items)
      rows.push([
        item.name,
        "满足计 1 项，未满足计 0 项。",
        "1 / " + c.items.length,
        "所有检查项均需确认。",
      ]);
  } else if ((c.kind === "match" || c.kind === "binary_match") && generic) {
    rows.push([
      c.stage === "initial" ? "原判" : "最终结果",
      "全部符合标准答案得满分，否则得 0 分。",
      "100 或 0 分",
      "缺少判定依据时为未判定。",
    ]);
  } else if (c.kind === "match" || c.kind === "binary_match") {
    rows.push(
      [
        c.stage === "final" ? "最终路由" : "原判",
        "category_id 与 scene_id 同时命中得满分，否则得 0 分。",
        "100 或 0 分",
        "仅使用授权范围内的可见历史。",
      ],
      [
        c.stage === "final" ? "原判" : "最终路由",
        "核对大类、场景与预期的差异，用于定位路由偏差。",
        "仅诊断",
        "仅使用授权范围内的可见历史。",
      ],
    );
  } else if (c.kind === "retrieval") {
    rows.push(
      [
        "召回",
        "命中的相关性权重之和 ÷ 全部相关性权重之和。相关性取 1 或 2。",
        c.weights.recall + "%",
        "仅限授权范围，命中禁项直接失败。",
      ],
      [
        "准确率",
        "去重命中的相关项数 ÷ 实际返回条数。前 k 个位置内重复项占位。",
        c.weights.precision + "%",
        "返回条数不得超过 k。",
      ],
      [
        "顺序",
        "顺序正确的关系数 ÷ 要求的关系数。缺少一端记 0，无顺序要求时权重并入召回。",
        c.weights.order + "%",
        "沿用检索范围与条数限制。",
      ],
      [
        "空目标",
        "无相关项时单独判分。完整返回列表为空得满分，否则得 0 分。",
        "100 或 0 分",
        "仍须检查禁项与授权范围。",
      ],
    );
  } else if (c.kind === "coverage") {
    rows.push(
      [
        "事实覆盖",
        "有效必要事实数 ÷ 必要事实总数 × 100。逐条核对内容和来源。",
        "0–100 分",
        "仅允许使用授权范围内的指定来源。",
      ],
      [
        "关键动作",
        "逐项核对必经检查点及禁止动作，允许不同的检索路径。",
        "不计分",
        "遗漏检查点或执行禁止动作即失败。",
      ],
      [
        "预算与停止",
        "累计计算工具调用，核对是否在满足条件后停止。",
        "不计分",
        "超出预算或未按时停止即失败。",
      ],
    );
  }
  return (
    <div className="rule-table">
      <table className="rule-matrix rule-checks" aria-label="客观评分规则">
        <thead>
          <tr>
            <th>检查项</th>
            <th>计分规则</th>
            <th>权重 / 分数</th>
            <th>硬约束</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([title, rule, weight, gate]) => (
            <tr key={title}>
              <th scope="row">{title}</th>
              <td data-label="计分规则">{rule}</td>
              <td data-label="权重 / 分数">{weight}</td>
              <td data-label="硬约束">{gate}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
function breakdown(decision: Decision, c: Definition["scoring"]) {
  if (decision.score === null) return "缺少判定依据";
  const { parts, score } = decision;
  if (c.kind === "rubric" && c.not_applicable && c.criteria.some((k) => parts[k.id] === null))
    return "按适用权重折算 " + score + " 分";
  if (c.kind === "rubric")
    return c.criteria.map((k) => parts[k.id]).join(" + ") + " = " + score + " 分";
  if (c.kind === "retrieval" && parts.recall !== undefined)
    return [parts.recall, parts.precision, parts.order].join(" + ") + " = " + score + " 分";
  if (
    (c.kind === "weighted" || c.kind === "weighted_metrics") &&
    c.metrics.every((m) => typeof parts[m.id] === "number")
  )
    return c.metrics.map((m) => parts[m.id]).join(" + ") + " = " + score + " 分";
  if (c.kind === "checklist")
    return (
      Object.values(parts).filter((n) => n === 1).length +
      " / " +
      c.items.length +
      " 项 · " +
      score +
      " 分"
    );
  if (c.kind === "coverage") return parts.hits + " / " + parts.required + " 项 · " + score + " 分";
  return score + " 分";
}
type Fields = Record<string, unknown>;
function TrialInputs({
  scoring: s,
  values,
  change,
}: {
  scoring: Scoring | ScoringV4;
  values: Fields;
  change: (value: Fields) => void;
}) {
  const metrics = (values.metrics ?? {}) as Fields;
  const checks = (values.checks ?? {}) as Fields;
  return (
    <div className="rule-input-list">
      {(s.kind === "weighted" || s.kind === "weighted_metrics") &&
        s.metrics.map((m) => (
          <label key={m.id}>
            {m.name}（{m.weight}%）
            <InputNumber
              min={0}
              max={100}
              step="any"
              value={typeof metrics[m.id] === "number" ? (metrics[m.id] as number) : null}
              onChange={(value) =>
                change({
                  metrics: {
                    ...metrics,
                    [m.id]: value === null ? undefined : Number(value),
                  },
                })
              }
            />
          </label>
        ))}
      {s.kind === "checklist" &&
        s.items.map((m) => (
          <label key={m.id}>
            {m.name}
            <Radio.Group
              optionType="button"
              buttonStyle="outline"
              value={checks[m.id] === undefined ? undefined : checks[m.id] ? "true" : "false"}
              options={[
                { label: "待确认", value: "" },
                { label: "满足", value: "true" },
                { label: "未满足", value: "false" },
              ]}
              onChange={(e) =>
                change({
                  checks: {
                    ...checks,
                    [m.id]: e.target.value === "" ? undefined : e.target.value === "true",
                  },
                })
              }
            />
          </label>
        ))}
      {(s.kind === "match" || s.kind === "binary_match") &&
        (["expected", "actual"] as const).map((k) => (
          <label key={k}>
            {k === "expected" ? "标准答案" : "实际答案"}
            <Input
              maxLength={256}
              value={String(values[k] ?? "")}
              onChange={(e) => change({ ...values, [k]: e.target.value || undefined })}
            />
          </label>
        ))}
    </div>
  );
}
type Example = { item?: CalibrationCase; trial: Pick<Trial, "observed">; label: string };
export function RuleTrial({
  definition: d,
  status,
  prior,
}: {
  definition: Definition;
  status: StandardVersion["status"] | "retired";
  prior: StandardVersion[];
}) {
  const c = d.scoring;
  const kind = scoringKey(d);
  const Icon = scoringIcons[kind];
  const [open, setOpen] = useState(false);
  const base = exampleDefinition(d);
  const examples: Example[] = base
    ? casesFor(base)
        .flatMap((item) =>
          item.trials.map((trial, i) => ({
            item,
            trial,
            label: calibrationLabels[item.id + "/" + i] ?? trial.label,
          })),
        )
        .filter(
          ({ item, trial }) =>
            !trial.version ||
            !item.trials.some(
              (other) =>
                other !== trial &&
                !other.version &&
                JSON.stringify(other.observed) === JSON.stringify(trial.observed),
            ),
        )
    : d.schema_version !== 1
      ? inputExamples(d).map((trial) => ({ trial, label: trial.label }))
      : [];
  const guide = base?.scoring.kind === "rubric" ? base.scoring.guidance : undefined;
  const custom = base && definitionDiff(templateFor(base), base).anchorsChanged;
  const initial = base?.scoring.kind === "retrieval" ? 1 : 0;
  const [index, setIndex] = useState(initial);
  const [manual, change] = useState<Ratings>();
  const [values, setValues] = useState<Fields>();
  const { item, trial } = examples[index] ?? examples[initial];
  const ratings = manual ?? (custom ? {} : (trial.observed.ratings ?? {}));
  const observed =
    c.kind === "rubric" ? { ...trial.observed, ratings } : (values ?? trial.observed);
  function score(def: Definition): Decision {
    if (item) return scoreBound(def, item, observed);
    if (def.schema_version !== 1) return scoreInputs(def.scoring, observed);
    throw Error("缺少评分样例");
  }
  const decision = score(d);
  function choose(i: number) {
    setValues(undefined);
    setIndex(i);
    change(undefined);
  }
  return (
    <section
      className="rule-panel rule-scoring"
      data-kind={kind}
      data-status={status}
      aria-label="评分标准与试评"
    >
      <Icon className="rule-watermark" aria-hidden="true" strokeWidth={1.4} />
      <div className="rule-line rule-score-title">
        <h3>
          <Icon size={22} aria-hidden="true" />
          {c.kind === "rubric" ? "评分量规" : "评分标准"}
        </h3>
        <span className="eval-tag">通过线 {c.pass_score} 分</span>
        <UiButton variant="secondary" className="rule-try" onClick={() => setOpen(true)}>
          <Play size={15} aria-hidden="true" />
          试评示例
        </UiButton>
      </div>
      {guide && (
        <details className="rule-input">
          <summary>五个维度的指标描述与八类任务验收重点</summary>
          <p>
            每题分别核对用户问题、金标、实际回答与执行记录。重点维度只提示复核顺序，所有任务使用同一组权重。
          </p>
          {c.kind === "rubric" &&
            c.criteria.map((k) => (
              <p key={k.id}>
                <strong>{k.name}　</strong>
                {guide.descriptions[k.id]}
              </p>
            ))}
          <div className="rule-table">
            <table aria-label="八类任务验收重点">
              <thead>
                <tr>
                  <th>任务类型</th>
                  <th>验收重点</th>
                  <th>重点评价维度</th>
                </tr>
              </thead>
              <tbody>
                {guide.tasks.map((t) => (
                  <tr key={t.type}>
                    <th scope="row">{t.type}</th>
                    <td>{t.acceptance}</td>
                    <td>{t.focus}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
      {c.kind === "rubric" ? (
        <div className="rule-table">
          <table className="rule-matrix rule-reference" aria-label="评分量规">
            <thead>
              <tr>
                <GradeHeaders />
              </tr>
            </thead>
            <tbody>
              {c.criteria.map((k) => (
                <tr key={k.id}>
                  <th scope="row">
                    <CriterionLabel criterion={k} />
                  </th>
                  <td className="rule-weight">{k.weight}%</td>
                  {k.levels.map((text, i) => (
                    <td key={i} className="rule-level">
                      <span className="grade-label">{i} 档 · </span>
                      {text}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Checks scoring={base?.scoring ?? c} generic={!base} />
      )}
      {open && (
        <Modal
          title="示例试评"
          description={`${d.name} · 通过线 ${c.pass_score} 分`}
          open
          placement="right"
          onClose={() => setOpen(false)}
        >
          <div className="eval-drawer rule-trial-drawer">
            <div className="rule-scoring" data-kind={kind}>
              <div className="rule-toolbar">
                <div className="ui-actions">
                  <label htmlFor="r-case">试评示例</label>
                  <Select
                    id="r-case"
                    value={index}
                    onChange={(value) => choose(Number(value))}
                    options={examples.map((example, i) => ({ value: i, label: example.label }))}
                  />
                  {c.kind === "rubric" && (
                    <Button
                      type="text"
                      data-rule="clear-grades"
                      disabled={!Object.keys(ratings).length}
                      onClick={() => change({})}
                    >
                      清空评分
                    </Button>
                  )}
                  <Button type="text" onClick={() => choose(initial)}>
                    还原示例
                  </Button>
                </div>
              </div>
              <div className="rule-between rule-case">
                <p>
                  {item?.title ?? "可调整以下输入，查看试评结果。"}
                  {typeof observed.trace === "string" && (
                    <span className="rule-answer">{observed.trace}</span>
                  )}
                  {typeof observed.answer === "string" && (
                    <span className="rule-answer">示例回答　{observed.answer}</span>
                  )}
                </p>
                {c.kind === "rubric" && (
                  <small>
                    {custom ? "档位描述已调整，请重新定档。" : "点选档位试评，再次点击取消。"}
                  </small>
                )}
              </div>
              {c.kind === "rubric" ? (
                <Rubric scoring={c} ratings={ratings} change={change} decision={decision} />
              ) : !base && d.schema_version !== 1 ? (
                <TrialInputs scoring={d.scoring} values={observed} change={setValues} />
              ) : (
                <Checks scoring={base?.scoring ?? c} />
              )}
              <div role="status" id="rule-result">
                <div className="rule-outcome rule-line">
                  <Verdict decision={decision} />
                  <strong>{breakdown(decision, c)}</strong>
                  {decision.reasons.length > 0 && <span>{decision.reasons.join("，")}</span>}
                </div>
                {prior.map((v) => {
                  const old = v.definition;
                  if (definitionDiff(old, d).anchorsChanged)
                    return (
                      <p key={v.version}>与 v{v.version} 的评分档位不同，需按该版描述重新定档。</p>
                    );
                  const before = score(old);
                  return (
                    <p key={v.version}>
                      同一示例按 v{v.version} 试评，
                      {before.score !== null && before.score + " 分，"}通过线{" "}
                      {old.scoring.pass_score} 分，{verdicts[before.verdict]}。
                    </p>
                  );
                })}
              </div>
              <details className="rule-input">
                <summary>查看本地试评输入</summary>
                <UiCodeBlock
                  title="试评示例"
                  language="JSON"
                  code={JSON.stringify(
                    { gold: item?.gold, environment: item?.environment, observed },
                    null,
                    2,
                  )}
                />
              </details>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}
