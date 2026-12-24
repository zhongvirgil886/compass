import { Fragment, useEffect, useRef, useState, type FormEvent } from "react";
import { Button, Checkbox, Input, InputNumber, Radio, Select } from "antd";
import { Plus, Trash2 } from "lucide-react";
import { useDocumentSession } from "@/components/shell/session-boundary";
import { Modal } from "./evalops-modal";
import { standardTemplates, type StandardMethod } from "@/contracts/evalops-scoring";
import {
  blankStandard,
  type RubricCriterion,
  judgeNames,
  type ScopedDefinition,
  definitionError,
  fromTemplate,
  scoringKey,
  type Kind,
  type Item,
} from "@/contracts/evalops-policy";
import type { ComparisonRule, GenericOperator } from "@/contracts/evalops-generic-grader";
import { aspectNames, type Aspect } from "@/contracts/evalops-aspects";
import type { StandardVersion, StandardRef } from "@/contracts/evalops-standards";
import { GradeHeaders } from "./rule-trial";
import { targetMethods, targets, observationNames } from "@/contracts/evalops-targets";
import { ruleConsumers } from "@/contracts/evalops-checks";
import { scoringIcons, scoringNames } from "./set-common";
import { useStandardWrite, type RuleClient } from "./client";

export type ActionProps = {
  client: RuleClient;
  route: string;
  close: () => void;
  reload: () => void;
  saved: (value: StandardRef) => void;
};

const guides: Record<Kind, string> = {
  match: "与标准答案逐项比对，全部匹配得 100 分，否则得 0 分。",
  rubric: "给每个维度定义 0、1、2 档，按档位和权重折算总分。",
  weighted: "各项指标采用百分制，按权重相加。权重合计须为 100%。",
  checklist: "逐项检查是否满足，得分等于满足项数占全部检查项的百分比。",
};
const judgeDescriptions: Record<keyof typeof judgeNames, string> = {
  rule: "系统按金标准和规则自动判断",
  human: "由评审人员逐题打分",
  llm_judge: "由模型依据评分量规判断",
};
type Draft = ScopedDefinition;
type Issue = { key: string; message: string };
function universalDraft(draft: Draft): Draft {
  return { ...draft, applicable_methods: [...targetMethods] };
}
const validNumber = (n: unknown) =>
  typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 100;
const comparisonOperators: Record<GenericOperator, string> = {
  eq: "相等",
  neq: "不相等",
  exists: "存在",
  contains: "包含",
  set_equal: "集合相等",
  numeric_tolerance: "数值容差",
  ordered_subset: "有序子序列",
};
function validate(d: Draft): Issue | undefined {
  if (!d.name) return { key: "title", message: "请填写标准名称。" };
  if (!d.description) return { key: "desc", message: "请填写检查目标。" };
  const s = d.scoring;
  if (!validNumber(s.pass_score)) return { key: "pass", message: "通过线须为 1 到 100 的整数。" };
  const rows =
    s.kind === "rubric"
      ? s.criteria
      : s.kind === "weighted_metrics"
        ? s.metrics
        : s.kind === "checklist"
          ? s.items
          : [];
  const names = new Set<string>();
  for (const [i, row] of rows.entries()) {
    if (!row.name || names.has(row.name))
      return { key: "name" + i, message: "请填写不重复的名称。" };
    names.add(row.name);
    if ("weight" in row && !validNumber(row.weight))
      return { key: "weight" + i, message: "权重须为 1 到 100 的整数。" };
    if (s.kind === "rubric") {
      const levels = s.criteria[i].levels;
      for (const [j, text] of levels.entries()) {
        if (!text || levels.indexOf(text) !== j)
          return { key: "level" + i + j, message: "请填写各不相同的三档描述。" };
      }
    }
  }
  if (
    (s.kind === "weighted_metrics" || s.kind === "rubric") &&
    (s.kind === "weighted_metrics" ? s.metrics : s.criteria).reduce(
      (sum, k) => sum + k.weight,
      0,
    ) !== 100
  )
    return { key: "weight0", message: "权重之和须为 100%。" };
  if (!d.change_note) return { key: "note", message: "请说明此次修订。" };
  if (d.comparison_rules?.some((rule) => !rule.field.trim()))
    return { key: "comparison", message: "请填写比较规则的字段 ID 或 JSON Pointer。" };
  const message = definitionError(d);
  if (message) return { key: "note", message };
}

function nextId(rows: Item[]) {
  let i = 1;
  while (rows.some((x) => x.id === "row_" + i)) i++;
  return "row_" + i;
}

export function RuleEditor({
  client,
  route,
  current,
  close,
  reload,
  saved,
}: ActionProps & {
  current?: StandardVersion & { definition: Draft };
}) {
  const [draft, setDraft] = useState<Draft>(() => {
    return current?.definition ?? universalDraft(blankStandard("match"));
  });
  const [template, setTemplate] = useState("");
  const cache = useRef(new Map<string, Draft>());
  const lastTemplate = useRef<Partial<Record<Kind, string>>>({});
  const [dirty, mark] = useState(false);
  const [error, report] = useState<Issue>();
  const first = useRef<HTMLElement>(null);
  const session = useDocumentSession();
  const write = useStandardWrite(client, route);
  useEffect(() => {
    session.setDirty(dirty);
    return () => session.setDirty(false);
  }, [dirty, session]);
  const kind = scoringKey(draft),
    s = draft.scoring;
  const rows =
    s.kind === "rubric"
      ? s.criteria
      : s.kind === "weighted_metrics"
        ? s.metrics
        : s.kind === "checklist"
          ? s.items
          : [];
  const weighted = s.kind === "weighted_metrics" || s.kind === "rubric";
  const total = (
    s.kind === "weighted_metrics" ? s.metrics : s.kind === "rubric" ? s.criteria : []
  ).reduce((sum, x) => sum + x.weight, 0);
  const title = s.kind === "rubric" ? "维度" : s.kind === "weighted_metrics" ? "指标" : "检查项";
  const limit = s.kind === "checklist" ? 20 : 10;

  function change(next: Draft) {
    setDraft(next);
    report(undefined);
    mark(true);
  }
  function update(fn: (copy: Draft["scoring"]) => void) {
    const next = structuredClone(draft);
    fn(next.scoring);
    change(next);
  }
  function editCriterion(i: number, fn: (criterion: RubricCriterion) => void) {
    const next = structuredClone(draft);
    if (next.scoring.kind !== "rubric") return;
    fn(next.scoring.criteria[i]);
    change(next);
  }
  function switchKind(next: Kind) {
    applyPreset(lastTemplate.current[next] ?? "", next);
  }
  function applyPreset(value: string, requested = kind) {
    cache.current.set(template || kind, draft);
    lastTemplate.current[kind] = template;
    const cached = cache.current.get(value || requested);
    const next =
      cached ??
      (value ? fromTemplate(value as StandardMethod) : universalDraft(blankStandard(requested)));
    setTemplate(value);
    if (!value && !template)
      change({
        ...next,
        name: draft.name,
        description: draft.description,
        change_note: draft.change_note,
      });
    else change(next);
  }
  function exit(next: () => void) {
    if (!write.busy && (!dirty || window.confirm("放弃未保存的修改？"))) next();
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const d = structuredClone(draft);
    d.name = d.name.trim();
    d.description = d.description.trim();
    d.change_note = d.change_note.trim();
    const c = d.scoring;
    if (c.kind === "weighted_metrics" || c.kind === "rubric" || c.kind === "checklist") {
      for (const row of c.kind === "weighted_metrics"
        ? c.metrics
        : c.kind === "rubric"
          ? c.criteria
          : c.items)
        row.name = row.name.trim();
      if (c.kind === "rubric")
        for (const row of c.criteria) row.levels = row.levels.map((t) => t.trim());
    }
    if (d.scoring.kind === "rubric") {
      for (const row of d.scoring.criteria) {
        if (row.description?.trim()) row.description = row.description.trim();
        else delete row.description;
      }
    }
    const issue = validate(d);
    if (issue) {
      report(issue);
      const el = e.currentTarget.elements.namedItem(issue.key);
      if (el instanceof HTMLElement) el.focus();
      return;
    }
    void write.run(
      current
        ? {
            action: "save",
            standardId: current.standardId,
            version: current.version,
            expectedRevision: current.revision,
            definition: d,
          }
        : { action: "create", definition: d },
      saved,
    );
  }
  function field(key: string) {
    return {
      name: key,
      id: "r-" + key,
      required: true,
      ...(error?.key === key
        ? { "aria-invalid": true, "aria-describedby": "rule-field-error" }
        : {}),
    };
  }
  function hint(key: string) {
    return error?.key === key ? (
      <span role="alert" id="rule-field-error" className="rule-error">
        {error.message}
      </span>
    ) : null;
  }
  function number(key: string, label: string, value: number, onChange: (v: number) => void) {
    return (
      <>
        <Input
          {...field(key)}
          aria-label={label}
          min={1}
          max={100}
          step={1}
          value={value || undefined}
          onChange={(event) => onChange(Number(event.target.value))}
        />
        {hint(key)}
      </>
    );
  }
  function nameInput(row: Item, i: number) {
    return (
      <>
        <Input
          {...field("name" + i)}
          aria-label={title + (i + 1) + "名称"}
          placeholder={title + "名称"}
          maxLength={64}
          value={row.name}
          onChange={(event) =>
            update((c) => {
              if (c.kind === "rubric") c.criteria[i].name = event.target.value;
              if (c.kind === "weighted_metrics") c.metrics[i].name = event.target.value;
              if (c.kind === "checklist") c.items[i].name = event.target.value;
            })
          }
        />
        {hint("name" + i)}
      </>
    );
  }
  function weight(i: number, n: number) {
    return number("weight" + i, (rows[i].name || title + (i + 1)) + "权重（%）", n, (v) =>
      update((c) => {
        if (c.kind === "weighted_metrics") c.metrics[i].weight = v;
        if (c.kind === "rubric") c.criteria[i].weight = v;
      }),
    );
  }
  function remove(i: number) {
    return (
      <Button
        type="text"
        aria-label={"删除" + title + (i + 1)}
        disabled={rows.length === 1}
        onClick={() =>
          update((c) => {
            if (c.kind === "weighted_metrics") c.metrics.splice(i, 1);
            if (c.kind === "rubric") c.criteria.splice(i, 1);
            if (c.kind === "checklist") c.items.splice(i, 1);
          })
        }
      >
        <Trash2 size={16} aria-hidden="true" />
      </Button>
    );
  }
  function add() {
    const row = { id: nextId(rows), name: "" };
    update((c) => {
      if (c.kind === "weighted_metrics")
        c.metrics.push({ ...row, weight: Math.max(0, 100 - total) });
      if (c.kind === "rubric")
        c.criteria.push({ ...row, weight: Math.max(0, 100 - total), levels: ["", "", ""] });
      if (c.kind === "checklist") c.items.push(row);
    });
  }
  return (
    <Modal
      title={current ? "编辑草稿" : "新建标准"}
      placement="right"
      wide
      open
      onClose={() => exit(close)}
      busy={write.busy}
      initialFocus={first}
      footer={
        <>
          {write.failure && (
            <div role="alert" className="rule-error">
              {write.failure.message}
              {write.failure.conflict && (
                <Button type="link" onClick={() => exit(reload)}>
                  重新加载
                </Button>
              )}
            </div>
          )}
          <Button type="text" disabled={write.busy} onClick={() => exit(close)}>
            取消
          </Button>
          <Button type="primary" htmlType="submit" form="rule-form" loading={write.busy}>
            保存草稿
          </Button>
        </>
      }
    >
      <form id="rule-form" className="eval-drawer rule-form" noValidate onSubmit={submit}>
        <fieldset disabled={write.busy}>
          {current ? (
            <div className="rule-method-row" data-kind={kind}>
              <span>
                评分方法 <strong>{scoringNames[kind]}</strong>
              </span>
              {current && (
                <span>
                  v{current.version} 草稿 · 修订 {current.revision}
                </span>
              )}
            </div>
          ) : (
            <fieldset className="rule-methods">
              <legend>评分方法</legend>
              <Radio.Group
                className="rule-method-choice"
                optionType="button"
                buttonStyle="outline"
                value={kind}
                onChange={(event) => switchKind(event.target.value)}
              >
                {(Object.keys(scoringNames) as Kind[]).map((k) => {
                  const Icon = scoringIcons[k];
                  return (
                    <Radio.Button key={k} value={k} data-kind={k}>
                      <Icon size={28} strokeWidth={1.8} aria-hidden="true" />
                      <span>{scoringNames[k]}</span>
                    </Radio.Button>
                  );
                })}
              </Radio.Group>
            </fieldset>
          )}
          <div className="rule-fields">
            <label>
              标准名称
              <Input
                {...field("title")}
                maxLength={64}
                value={draft.name}
                onChange={(event) => change({ ...draft, name: event.target.value })}
              />
              {hint("title")}
            </label>
            <label>
              检查目标
              <Input.TextArea
                {...field("desc")}
                rows={2}
                maxLength={500}
                value={draft.description}
                onChange={(event) => change({ ...draft, description: event.target.value })}
              />
              {hint("desc")}
            </label>
            {!current && (
              <label className="rule-presets">
                套用模板（可选）
                <Select
                  id="r-template"
                  value={template || undefined}
                  placeholder="从空白标准开始"
                  onChange={(value) => applyPreset(value ?? "")}
                  options={Object.entries(standardTemplates).map(([key, t]) => ({
                    value: key,
                    label: `${t.name} · ${scoringNames[scoringKey(t)]}`,
                  }))}
                />
              </label>
            )}
            <ExecutionFields draft={draft} change={change} />
            <div id="r-fields">
              <div className="rule-between edit-title">
                <h3>
                  {s.kind === "rubric"
                    ? "评分量规"
                    : s.kind === "weighted_metrics"
                      ? "指标与权重"
                      : s.kind === "checklist"
                        ? "检查项"
                        : "答案判定"}
                </h3>
                {s.kind === "binary_match" && (
                  <span className="eval-tag">固定规则 · 通过线 100 分</span>
                )}
                {s.kind !== "binary_match" && (
                  <label>
                    通过线（分）
                    {number("pass", "通过线（分）", s.pass_score, (v) =>
                      update((c) => {
                        c.pass_score = v;
                      }),
                    )}
                  </label>
                )}
              </div>
              <p className="eval-muted">{guides[kind]}</p>
              {s.kind === "binary_match" &&
                (draft.sample_pack === "jev" || s.stage === "initial") && (
                  <label>
                    计分阶段
                    <Radio.Group
                      name="stage"
                      id="r-stage"
                      value={s.stage}
                      optionType="button"
                      buttonStyle="outline"
                      options={[
                        { value: "final", label: "最终结果" },
                        { value: "initial", label: "原判（需要初判记录）" },
                      ]}
                      onChange={(event) =>
                        update((c) => {
                          if (c.kind === "binary_match")
                            c.stage = event.target.value === "initial" ? "initial" : "final";
                        })
                      }
                    />
                  </label>
                )}
              {s.kind === "rubric" && (
                <>
                  <p className="eval-muted" id="r-criteria-guide">
                    评分材料可多选，题目级预期由金标准维护。
                  </p>
                  <div className="rule-table">
                    <table className="rule-matrix rule-edit" aria-label="编辑评分量规">
                      <thead>
                        <tr>
                          <GradeHeaders />
                        </tr>
                      </thead>
                      <tbody>
                        {s.criteria.map((row, i) => (
                          <Fragment key={row.id}>
                            <tr>
                              <th scope="row">
                                {nameInput(row, i)}
                                {remove(i)}
                              </th>
                              <td className="rule-weight">
                                <label htmlFor={"r-weight" + i}>权重</label>
                                {weight(i, row.weight)}
                              </td>
                              {row.levels.map((txt, j) => (
                                <td key={j}>
                                  <label htmlFor={"r-level" + i + j}>{j} 档</label>
                                  <Input.TextArea
                                    {...field("level" + i + j)}
                                    aria-label={(row.name || "维度" + (i + 1)) + j + " 档"}
                                    maxLength={500}
                                    rows={s.not_applicable ? 6 : 3}
                                    value={txt}
                                    onChange={(event) =>
                                      update((c) => {
                                        if (c.kind === "rubric")
                                          c.criteria[i].levels[j] = event.target.value;
                                      })
                                    }
                                  />
                                  {hint("level" + i + j)}
                                </td>
                              ))}
                            </tr>
                            <tr className="rule-criterion-row">
                              <td colSpan={5}>
                                <CriterionFields
                                  criterion={row}
                                  index={i}
                                  edit={(fn) => editCriterion(i, fn)}
                                />
                              </td>
                            </tr>
                          </Fragment>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <label className="rule-allow-na">
                    <Checkbox
                      checked={!!s.not_applicable}
                      onChange={(event) =>
                        update((c) => {
                          if (c.kind === "rubric") {
                            if (event.target.checked) c.not_applicable = "renormalize";
                            else delete c.not_applicable;
                          }
                        })
                      }
                    />
                    允许选择 N/A，按适用维度重新分配权重
                  </label>
                </>
              )}
              {(s.kind === "weighted_metrics" || s.kind === "checklist") &&
                rows.map((row, i) => (
                  <div className="rule-item" key={row.id}>
                    <label>
                      {title} {i + 1}
                      {nameInput(row, i)}
                    </label>
                    {s.kind === "weighted_metrics" && (
                      <label>权重（%）{weight(i, s.metrics[i].weight)}</label>
                    )}
                    {remove(i)}
                  </div>
                ))}
              {rows.length > 0 && (
                <div className="rule-between rule-item-actions">
                  <Button htmlType="button" onClick={add} disabled={rows.length >= limit}>
                    <Plus size={15} aria-hidden="true" />
                    添加{title}
                  </Button>
                  {weighted && (
                    <span
                      id="weight-total"
                      className={total === 100 ? "" : "invalid-weight"}
                      role="status"
                    >
                      权重合计 {total}%
                    </span>
                  )}
                </div>
              )}
            </div>
            {current && (
              <label>
                变更说明
                <Input.TextArea
                  {...field("note")}
                  rows={2}
                  maxLength={500}
                  value={draft.change_note}
                  onChange={(event) => change({ ...draft, change_note: event.target.value })}
                />
                {hint("note")}
              </label>
            )}
          </div>
        </fieldset>
      </form>
    </Modal>
  );
}

function ExecutionFields({
  draft,
  change,
}: {
  draft: ScopedDefinition;
  change: (d: ScopedDefinition) => void;
}) {
  const methods = draft.applicable_methods;
  const { observations, expected } = draft.requirements;
  const comparisonRules = draft.comparison_rules ?? [];
  const common = (key: "expected" | "observations") =>
    !methods.length
      ? []
      : targets[methods[0]][key].filter((k) =>
          methods.every((m) => (targets[m][key] as string[]).includes(k)),
        );
  const toggle = <T extends string>(values: T[], k: T) =>
    values.includes(k) ? values.filter((x) => x !== k) : [...values, k];
  return (
    <div className="rule-scope">
      <label>
        判分方式
        <Radio.Group
          value={draft.evaluation.mode}
          optionType="button"
          buttonStyle="outline"
          options={Object.entries(judgeNames).map(([key, value]) => ({ value: key, label: value }))}
          onChange={(event) =>
            change({
              ...draft,
              evaluation: {
                ...draft.evaluation,
                mode: event.target.value as keyof typeof judgeNames,
              },
            })
          }
        />
        <small className="eval-muted">{judgeDescriptions[draft.evaluation.mode]}</small>
      </label>
      {!!methods.length && (observations.length > 0 || expected.length > 0) && (
        <details>
          <summary>附加评分输入 · 已选 {observations.length + expected.length} 项</summary>
          <p className="eval-muted">
            这些字段用于兼容历史适配器。题目级回答、工具轨迹和环境状态预期在金标准中维护。
          </p>
          <h4>必需观察</h4>
          <div className="eval-options">
            {common("observations").map((v) => {
              const k = v as keyof typeof observationNames;
              return (
                <label key={k}>
                  <Checkbox
                    checked={observations.includes(k)}
                    onChange={() =>
                      change({
                        ...draft,
                        requirements: { expected, observations: toggle(observations, k) },
                      })
                    }
                  />
                  {observationNames[k]}
                </label>
              );
            })}
          </div>
          <h4>必需金标字段</h4>
          <div className="eval-options">
            {common("expected").map((k) => (
              <label key={k}>
                <Checkbox
                  checked={expected.includes(k)}
                  onChange={() =>
                    change({
                      ...draft,
                      requirements: { observations, expected: toggle(expected, k) },
                    })
                  }
                />
                {ruleConsumers[k] ?? k}
              </label>
            ))}
          </div>
        </details>
      )}
      <details>
        <summary>字段比较（可选） · 已选 {comparisonRules.length} 项</summary>
        <p className="eval-muted">默认按金标准判定。只有需要字段级比较或数值容差时才添加规则。</p>
        {comparisonRules.map((rule, index) => (
          <div className="sets-branch" key={`${rule.field}-${index}`}>
            <div className="eval-line">
              <label>
                字段 ID / JSON Pointer
                <Input
                  value={rule.field}
                  placeholder="如 answer.value 或 /answer/value"
                  onChange={(event) => {
                    const next = structuredClone(comparisonRules);
                    next[index].field = event.target.value;
                    change({ ...draft, comparison_rules: next });
                  }}
                />
              </label>
              <label>
                比较方式
                <Select
                  value={rule.operator}
                  options={Object.entries(comparisonOperators).map(([key, label]) => ({
                    value: key,
                    label,
                  }))}
                  onChange={(value) => {
                    const next = structuredClone(comparisonRules);
                    next[index].operator = value as GenericOperator;
                    change({ ...draft, comparison_rules: next });
                  }}
                />
              </label>
            </div>
            {rule.operator === "numeric_tolerance" && (
              <div className="eval-line">
                <label>
                  绝对容差
                  <InputNumber
                    min={0}
                    step="any"
                    value={rule.absolute_tolerance ?? ""}
                    onChange={(value) => {
                      const next = structuredClone(comparisonRules);
                      if (value === null) delete next[index].absolute_tolerance;
                      else next[index].absolute_tolerance = Number(value);
                      change({ ...draft, comparison_rules: next });
                    }}
                  />
                </label>
                <label>
                  相对容差
                  <InputNumber
                    min={0}
                    step="any"
                    value={rule.relative_tolerance ?? ""}
                    onChange={(value) => {
                      const next = structuredClone(comparisonRules);
                      if (value === null) delete next[index].relative_tolerance;
                      else next[index].relative_tolerance = Number(value);
                      change({ ...draft, comparison_rules: next });
                    }}
                  />
                </label>
              </div>
            )}
            <Button
              type="text"
              onClick={() =>
                change({
                  ...draft,
                  comparison_rules: comparisonRules.filter((_, i) => i !== index),
                })
              }
            >
              移除规则
            </Button>
          </div>
        ))}
        <Button
          onClick={() =>
            change({
              ...draft,
              comparison_rules: [
                ...comparisonRules,
                { field: "", operator: "eq" } satisfies ComparisonRule,
              ],
            })
          }
        >
          添加比较规则
        </Button>
      </details>
    </div>
  );
}

function CriterionFields({
  criterion,
  index,
  edit,
}: {
  criterion: RubricCriterion;
  index: number;
  edit: (fn: (criterion: RubricCriterion) => void) => void;
}) {
  const title = criterion.name || "维度" + (index + 1);
  const selected = criterion.aspects ?? [];
  return (
    <div className="rule-criterion-fields">
      <label>
        维度说明（可选）
        <Input.TextArea
          id={"r-description" + index}
          aria-label={title + "维度说明"}
          rows={2}
          maxLength={500}
          value={criterion.description ?? ""}
          placeholder="说明评分时需要关注的内容"
          onChange={(event) =>
            edit((k) => {
              k.description = event.target.value;
            })
          }
        />
      </label>
      <fieldset aria-describedby="r-criteria-guide">
        <legend>
          评分材料{selected.length ? "（已选 " + selected.length + " 项）" : "（通用）"}
        </legend>
        <div className="eval-options">
          {(Object.keys(aspectNames) as Aspect[]).map((key) => (
            <label key={key}>
              <Checkbox
                value={key}
                checked={selected.includes(key)}
                onChange={() =>
                  edit((k) => {
                    const next = selected.includes(key)
                      ? selected.filter((v) => v !== key)
                      : [...selected, key];
                    if (next.length) k.aspects = next;
                    else delete k.aspects;
                  })
                }
              />
              {aspectNames[key]}
            </label>
          ))}
        </div>
      </fieldset>
    </div>
  );
}
