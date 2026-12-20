import { useState, type ReactNode } from "react";
import { Checkbox, Input, InputNumber, Radio, Select } from "antd";
import { actions, targetFor } from "@/contracts/evalops-targets";
import { supportsExpectations } from "@/contracts/evalops-expectations";
import { executionDetails, goldLabel, intentOptions } from "@/contracts/evalops-gold-display";
import { valueSets } from "@/contracts/evalops-values";
import { isOutputSchema } from "@/contracts/evalops-output-schema";
import { UiButton } from "@/components/ui/button";
import type {
  Fields,
  GoldDraft,
  SetDetail,
  SetMember,
  SetResponse,
  MemberReview,
} from "@/contracts/evalops-sets";
import { type SetClient, useRead } from "./client";
import { Reading } from "./widgets";
import { formatTime } from "./fields";
import { Question, SetDialog, setTarget, useSetWrite, strings } from "./set-common";
import { CaseExpectations } from "./set-expectations";

const names: Record<string, string> = {
  checks: "旧版检查规则",
  state_probes: "采集资源",
  tool_budget: "工具预算",
  expected_action: "预期动作",
  first_business_action: "首个业务动作",
  required_slots: "必需澄清项",
  forbidden_before_clarification: "澄清前禁止动作",
  target: "金标字段",
  role: "用途",
  evaluator: "核验方式",
  answer_type: "回答类型",
  terminal: "终态",
  category_id: "一级类别",
  scene_id: "二级场景",
  alternative_scene_id: "易混场景",
  required_turn_ids: "需要的前文",
  pair_id: "对照组",
  reason: "判定理由",
  relevant: "相关项",
  distractors: "干扰项",
  forbidden: "禁止召回项",
  rank_before: "排序约束",
  higher: "在前",
  lower: "在后",
  item_id: "记忆编号",
  relevance: "相关等级",
  version: "版本",
  forbidden_content_ref: "禁返内容引用",
  empty_reason: "空集原因",
  required_facts: "必要信息点",
  allowed_sources: "可用来源",
  forbidden_actions: "禁止行为",
  checkpoints: "关键检查点",
  stop_conditions: "停止条件",
  when: "触发时机",
  until: "截止条件",
  requires: "必要动作",
  forbids: "禁止动作",
  max_business_dispatches: "最多业务派发次数",
  id: "编号",
  claim: "判定内容",
  match: "匹配方式",
  source_refs: "来源引用",
  facts: "复算明细",
  metric: "指标口径",
  dimension: "范围",
  period: "期间",
  time_field: "时间依据",
  as_of_ref: "快照引用",
  kind: "类型",
  value: "取值",
  unit: "单位",
  precision: "精度",
  verification_ref: "独立复算引用",
  numerator: "分子",
  denominator: "分母",
  reference_paths: "参考路径",
  attribution: "归因边界",
  observed_facts: "已知事实",
  supported_explanations: "有依据的解释",
  unverified_hypotheses: "待验证假设",
  required_points: "必备要点",
  accepted_variants: "可接受说法",
  clarify_slots: "澄清项",
  forbidden_claims: "错误表述",
  trigger: "触发条件",
  must_explain: "必须说明",
  amount_status: "数值状态",
  status: "状态",
  ref: "引用",
  action: "动作",
  scope_ref: "权限范围",
  fixture_refs: "固定资料",
  timezone: "时区",
  as_of: "受理时间",
  snapshots: "数据快照",
  return: "退回",
  confirm: "确认金标准",
  revise: "更新金标准",
};
const entries = (v: unknown) =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? Object.entries(v) : [];
const fieldOrder = Object.keys(names);
const object = (v: unknown): Fields => Object.fromEntries(entries(v));

type OutputField = {
  id: string;
  path: string;
  label: string;
  type:
    "text" | "number" | "boolean" | "enum" | "date" | "date_range" | "array" | "object" | "json";
  required?: boolean;
  dictionary?: string;
  options?: { value: string; label: string }[];
  default?: unknown;
  description?: string;
};
type OutputSchema = {
  fields: OutputField[];
  dictionaries?: Record<string, { value: string; label: string }[]>;
};

function outputSchema(value: Fields): OutputSchema {
  const raw = value.output_schema;
  if (!isOutputSchema(raw)) return { fields: [] };
  const fields = raw.fields;
  const valid = fields.filter(
    (field): field is OutputField =>
      !!field &&
      typeof field === "object" &&
      typeof (field as Fields).id === "string" &&
      typeof (field as Fields).path === "string" &&
      typeof (field as Fields).label === "string" &&
      typeof (field as Fields).type === "string",
  );
  return { ...raw, fields: valid };
}

function pointerParts(path: string) {
  if (!path || path === "/") return [];
  if (!path.startsWith("/")) return null;
  return path
    .slice(1)
    .split("/")
    .map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"));
}

function pointerGet(root: unknown, path: string): unknown {
  const parts = pointerParts(path);
  if (!parts) return undefined;
  let current = root as unknown;
  for (const part of parts) {
    if (current === null || current === undefined || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function pointerSet(root: unknown, path: string, next: unknown): unknown {
  const parts = pointerParts(path);
  if (!parts || !parts.length) return next;
  const copy = root && typeof root === "object" ? structuredClone(root) : {};
  let current: Record<string, unknown> = copy as Record<string, unknown>;
  parts.forEach((part, index) => {
    if (index === parts.length - 1) {
      current[part] = next;
      return;
    }
    const child = current[part];
    if (!child || typeof child !== "object")
      current[part] = /^\d+$/.test(parts[index + 1]) ? [] : {};
    current = current[part] as Record<string, unknown>;
  });
  return copy;
}

function fieldOptions(
  field: OutputField,
  schema: OutputSchema,
): { value: string; label: string }[] {
  if (field.options?.length) return field.options;
  if (field.dictionary) {
    const custom = schema.dictionaries?.[field.dictionary];
    if (custom?.length) return custom;
  }
  const builtIn =
    field.dictionary && Object.hasOwn(valueSets, field.dictionary)
      ? (valueSets[field.dictionary as keyof typeof valueSets] as readonly {
          value: string;
          label: string;
        }[])
      : undefined;
  return builtIn ? builtIn.map((item) => ({ value: item.value, label: item.label })) : [];
}

function fieldDefault(field: OutputField): unknown {
  if (field.default !== undefined) return field.default;
  if (field.type === "boolean") return false;
  if (field.type === "number") return 0;
  if (field.type === "array") return [];
  if (field.type === "object" || field.type === "json") return {};
  if (field.type === "date_range") return { from: "", to: "" };
  return "";
}

function jsonText(value: unknown) {
  return JSON.stringify(value ?? null, null, 2) ?? "null";
}

function GenericJsonField({
  field,
  value,
  change,
}: {
  field: OutputField;
  value: unknown;
  change: (value: unknown) => void;
}) {
  const [error, setError] = useState("");
  return (
    <label>
      {field.label}
      <Input.TextArea
        rows={Math.max(
          3,
          Math.min(8, jsonText(value ?? fieldDefault(field)).split("\n").length + 1),
        )}
        defaultValue={jsonText(value ?? fieldDefault(field))}
        aria-label={field.label}
        aria-invalid={!!error}
        onChange={(event) => {
          const next = event.target.value;
          setError("");
          try {
            change(JSON.parse(next));
          } catch {
            setError("JSON 格式尚未完整");
          }
        }}
      />
      {error && <small role="alert">{error}，完成后再保存。</small>}
      {field.description && <small>{field.description}</small>}
    </label>
  );
}

function GenericOutputFields({
  schema,
  value,
  change,
  resetKey,
}: {
  schema: OutputSchema;
  value: Fields;
  change: (value: Fields) => void;
  resetKey: string;
}) {
  return (
    <div className="sets-tree">
      {schema.fields.map((field) => {
        const current = pointerGet(value, field.path);
        const update = (next: unknown) => change(pointerSet(value, field.path, next) as Fields);
        const title = field.required ? `${field.label}（必填）` : field.label;
        if (["array", "object", "json"].includes(field.type))
          return (
            <GenericJsonField
              key={`${resetKey}:${field.id}`}
              field={{ ...field, label: title }}
              value={current}
              change={update}
            />
          );
        if (field.type === "boolean")
          return (
            <label key={field.id}>
              {title}
              <Checkbox
                checked={current === true}
                aria-label={field.label}
                onChange={(event) => update(event.target.checked)}
              />
              {field.description && <small>{field.description}</small>}
            </label>
          );
        if (field.type === "enum")
          return (
            <label key={field.id}>
              {title}
              <Select
                value={current === undefined || current === "" ? undefined : String(current)}
                aria-label={field.label}
                placeholder="请选择"
                options={fieldOptions(field, schema)}
                onChange={(value) => update(value)}
              />
              {field.description && <small>{field.description}</small>}
            </label>
          );
        if (field.type === "date_range") {
          const range = object(current);
          return (
            <fieldset key={field.id} className="sets-inline-fields">
              <legend>{title}</legend>
              <label>
                开始
                <Input
                  type="date"
                  value={String(range.from ?? "")}
                  onChange={(event) => update({ ...range, from: event.target.value })}
                />
              </label>
              <label>
                结束
                <Input
                  type="date"
                  value={String(range.to ?? "")}
                  onChange={(event) => update({ ...range, to: event.target.value })}
                />
              </label>
              {field.description && <small>{field.description}</small>}
            </fieldset>
          );
        }
        return (
          <label key={field.id}>
            {title}
            {field.type === "number" ? (
              <InputNumber
                value={typeof current === "number" ? current : undefined}
                aria-label={field.label}
                onChange={(next) => update(next)}
              />
            ) : (
              <Input
                type={field.type === "date" ? "date" : "text"}
                value={String(current ?? "")}
                aria-label={field.label}
                onChange={(event) => update(event.target.value)}
              />
            )}
            {field.description && <small>{field.description}</small>}
          </label>
        );
      })}
    </div>
  );
}

function GenericOutputReview({ schema, value }: { schema: OutputSchema; value: Fields }) {
  return (
    <div className="sets-tree">
      {schema.fields.map((field) => {
        const current = pointerGet(value, field.path);
        return (
          <div className="sets-pair" key={field.id}>
            <b>{field.label}</b>
            <span>{typeof current === "object" ? jsonText(current) : String(current ?? "无")}</span>
          </div>
        );
      })}
    </div>
  );
}

function GenericExecutionFields({
  value,
  change,
  resetKey,
}: {
  value: Fields;
  change: (value: Fields) => void;
  resetKey: string;
}) {
  const update = (key: string, next: unknown) => change({ ...value, [key]: next });
  return (
    <div className="sets-tree">
      <GenericJsonField
        key={`${resetKey}:trajectory`}
        field={{ id: "trajectory", path: "/trajectory", label: "轨迹规则", type: "json" }}
        value={value.trajectory ?? []}
        change={(next) => update("trajectory", next)}
      />
      <GenericJsonField
        key={`${resetKey}:state`}
        field={{ id: "state", path: "/state", label: "环境状态", type: "json" }}
        value={value.state ?? {}}
        change={(next) => update("state", next)}
      />
      <GenericJsonField
        key={`${resetKey}:constraints`}
        field={{ id: "constraints", path: "/constraints", label: "约束规则", type: "json" }}
        value={value.constraints ?? []}
        change={(next) => update("constraints", next)}
      />
    </div>
  );
}
const skeletons: Record<string, Fields> = {
  relevant: { item_id: "", version: 1, relevance: 2 },
  distractors: { item_id: "", version: 1 },
  forbidden: { item_id: "", version: 1, reason: "" },
  rank_before: { higher: { item_id: "", version: 1 }, lower: { item_id: "", version: 1 } },
  required_facts: { id: "", claim: "", source_refs: [], match: "all_of" },
  checkpoints: { when: "", until: "", requires: [], forbids: [], max_business_dispatches: 0 },
  stop_conditions: { when: "", terminal: "completed", reason: "" },
  facts: {
    metric: "",
    dimension: "",
    period: [],
    time_field: "",
    as_of_ref: "",
    kind: "amount",
    value: "",
    unit: "元",
    precision: 2,
    verification_ref: "",
  },
};
const choices: Record<string, Record<string, string>> = {
  first_business_action: actions,
  role: { gate: "强制约束", score: "评分依据", diagnostic: "仅诊断" },
  evaluator: {
    event_match: "匹配禁用行为",
    exact_match: "精确匹配",
    semantic_judge: "语义裁判",
    human_review: "人工核验",
  },
  terminal: {
    delivered: "正常交付",
    denied: "权限不足",
    revoked: "权限撤回",
    canceled: "取消",
    missing_data: "资料不足",
  },
  match: { all_of: "同时满足", any_of: "任一即可" },
  kind: { amount: "金额", count: "计数", ratio: "比率", decimal: "小数" },
  relevance: { 1: "相关", 2: "高度相关" },
  answer_type: { plain: "普通回答", evidence: "循证回答" },
  amount_status: { not_applicable: "不适用" },
  status: {
    pending: "待核验",
    passed: "通过",
    failed: "未通过",
  },
};

function ChoiceControl({
  value,
  choices: values,
  onChange,
}: {
  value: string;
  choices: Record<string, string>;
  onChange: (value: string) => void;
}) {
  const options = Object.entries(values).map(([id, label]) => ({ value: id, label }));
  if (options.length <= 3)
    return (
      <Radio.Group
        optionType="button"
        buttonStyle="outline"
        value={value || undefined}
        options={options}
        onChange={(event) => onChange(event.target.value)}
      />
    );
  return <Select value={value || undefined} options={options} onChange={onChange} />;
}
function editableFields(input: Fields) {
  const fields = { ...input };
  if ("relevant" in fields && Array.isArray(fields.relevant) && fields.relevant.length === 0)
    fields.empty_reason ??= "";
  if ("item_id" in fields && "reason" in fields) fields.forbidden_content_ref ??= "";
  if (fields.answer_type === "evidence") fields.checkpoints ??= [];
  if ("stop_conditions" in fields) fields.reference_paths ??= [];
  if (fields.first_business_action === "clarify") {
    fields.required_slots ??= [];
    fields.forbidden_before_clarification ??= [];
  }
  return fields;
}
function updateField(input: Fields, key: string, item: unknown): Fields {
  const next = { ...input, [key]: item };
  if (key === "first_business_action" && item !== "clarify") {
    delete next.required_slots;
    delete next.forbidden_before_clarification;
  }
  if (key === "relevant" && Array.isArray(item) && item.length) delete next.empty_reason;
  if (key === "forbidden_content_ref") {
    if (!item) delete next[key];
  }
  if (key === "terminal" && input.answer_type === "evidence") {
    if (item === "delivered")
      return {
        answer_type: "evidence",
        terminal: item,
        facts: [],
        checkpoints: input.checkpoints ?? [],
      };
    if (input.terminal === "delivered")
      return {
        answer_type: "evidence",
        terminal: item,
        trigger: "",
        reason: "",
        must_explain: [],
        forbidden_actions: [],
        amount_status: "not_applicable",
        checkpoints: input.checkpoints ?? [],
      };
  }
  if (key === "kind" && "metric" in input) {
    delete next.numerator;
    delete next.denominator;
    if (item === "ratio") return { ...next, numerator: "", denominator: "" };
    if (item === "amount") return { ...next, unit: "元", precision: 2 };
    if (item === "count") return { ...next, precision: 0 };
  }
  return next;
}
function lines(text: string) {
  return text ? text.split("\n") : [];
}

function GoldSection({
  title,
  description,
  children,
  className = "",
}: {
  title: string;
  description?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`gold-section ${className}`.trim()}>
      <div className="gold-section-heading">
        <h3>{title}</h3>
        {description && <p>{description}</p>}
      </div>
      {children}
    </section>
  );
}

// 表单和历史详情共用同一份带中文说明的判定结构，保留布尔、数值和列表的类型。
function Structure({ value, change }: { value: Fields; change?: (fields: Fields) => void }) {
  return (
    <div className="sets-tree">
      {entries(change ? editableFields(value) : value)
        .sort(([a], [b]) => fieldOrder.indexOf(a) - fieldOrder.indexOf(b))
        .map(([k, v]) => {
          if (!change && Array.isArray(v) && !v.length) return null;
          const title = names[k] ?? k;
          const update = (item: unknown) => change?.(updateField(value, k, item));
          if (Array.isArray(v) && k === "reference_paths") {
            return (
              <section key={k}>
                <b>{title}</b>
                {v.map((path, i) =>
                  change ? (
                    <div key={i}>
                      <label>
                        路径 {i + 1}（每行一步）
                        <Input.TextArea
                          rows={3}
                          value={path.join("\n")}
                          onChange={(e) =>
                            update(v.map((p, j) => (i === j ? lines(e.target.value) : p)))
                          }
                        />
                      </label>
                      <UiButton variant="quiet" onClick={() => update(v.filter((_, j) => i !== j))}>
                        移除路径 {i + 1}
                      </UiButton>
                    </div>
                  ) : (
                    <p key={i}>{path.join(" → ")}</p>
                  ),
                )}
                {change && (
                  <UiButton variant="secondary" onClick={() => update([...v, []])}>
                    添加参考路径
                  </UiButton>
                )}
              </section>
            );
          }
          if (Array.isArray(v) && (skeletons[k] || v.some((x) => typeof x === "object"))) {
            return (
              <section key={k}>
                <b>{title}</b>
                {!change && !v.length && <small>无</small>}
                {v.map((row, i) => (
                  <div key={i} className="sets-branch">
                    <Structure
                      value={object(row)}
                      change={
                        change ? (next) => update(v.map((x, j) => (i === j ? next : x))) : undefined
                      }
                    />
                    {change && (
                      <UiButton variant="quiet" onClick={() => update(v.filter((_, j) => i !== j))}>
                        移除第 {i + 1} 项
                      </UiButton>
                    )}
                  </div>
                ))}
                {change && skeletons[k] && (
                  <UiButton variant="secondary" onClick={() => update([...v, skeletons[k]])}>
                    添加{title}
                  </UiButton>
                )}
              </section>
            );
          }
          if (entries(v).length)
            return (
              <section key={k}>
                <b>{title}</b>
                <Structure value={object(v)} change={change ? update : undefined} />
              </section>
            );
          const text = Array.isArray(v) ? v.join("\n") : String(v ?? "");
          const values = choices[k];
          if (!change || k === "answer_type" || k === "amount_status")
            return (
              <div className="sets-pair" key={k}>
                <b>{title}</b>
                <span>{values?.[text] || goldLabel(k, text) || "无"}</span>
              </div>
            );
          return (
            <label key={k}>
              {title}
              {Array.isArray(v) ? "（每行一项）" : ""}
              {k === "forbidden_content_ref" ? "（选填）" : ""}
              {values && (k !== "terminal" || value.answer_type === "evidence") ? (
                <ChoiceControl
                  value={text}
                  choices={values}
                  onChange={(x) => {
                    if (
                      k === "terminal" &&
                      (text === "delivered" || x === "delivered") &&
                      !window.confirm("切换交付状态将清空当前明细，保留检查点。继续切换？")
                    )
                      return;
                    update(typeof v === "number" ? Number(x) : x);
                  }}
                />
              ) : typeof v === "number" ? (
                <InputNumber value={v} onChange={(next) => update(Number(next ?? 0))} />
              ) : typeof v === "boolean" ? (
                <Checkbox checked={v} onChange={(event) => update(event.target.checked)} />
              ) : (
                <Input.TextArea
                  rows={Array.isArray(v) || text.length > 40 ? 3 : 1}
                  value={text}
                  onChange={(event) =>
                    update(Array.isArray(v) ? lines(event.target.value) : event.target.value)
                  }
                />
              )}
            </label>
          );
        })}
    </div>
  );
}

const extraKeys = ["checks", "trajectory", "state", "constraints", "expected_action"];
function answerPart(expected: Fields) {
  return Object.fromEntries(entries(expected).filter(([key]) => !extraKeys.includes(key)));
}

function ExpectedReview({ payload, schema }: { payload: Fields; schema?: OutputSchema }) {
  const expected = object(payload.expected ?? payload);
  if (schema) {
    const output = object(expected.output);
    const execution = Object.fromEntries(
      entries(expected).filter(([key]) => ["trajectory", "state", "constraints"].includes(key)),
    );
    return (
      <div className="gold-review">
        <GoldSection title="预期输出">
          <GenericOutputReview schema={schema} value={output} />
        </GoldSection>
        {!!entries(execution).length && (
          <GoldSection title="执行要求">
            <Structure value={execution} />
          </GoldSection>
        )}
      </div>
    );
  }
  const details = executionDetails(expected);
  return (
    <div className="gold-review">
      <GoldSection title="答案要求">
        <Structure value={answerPart(expected)} />
      </GoldSection>
      {expected.expected_action ? (
        <GoldSection title="首个业务动作">
          <Structure value={{ expected_action: expected.expected_action }} />
        </GoldSection>
      ) : null}
      {details.length > 0 && (
        <GoldSection title="执行要求">
          {details.map(({ label, text }, i) => (
            <div key={i} className="sets-pair">
              <b>{label}</b>
              <span>{text}</span>
            </div>
          ))}
        </GoldSection>
      )}
      {expected.checks ? (
        <GoldSection title="历史检查规则">
          <Structure value={{ checks: expected.checks }} />
        </GoldSection>
      ) : null}
    </div>
  );
}

function focusAnswer(section: HTMLElement | null) {
  section?.querySelector<HTMLElement>("textarea, input, select")?.focus({ preventScroll: true });
}

function IntentFields({
  expected,
  row,
  change,
}: {
  expected: Fields;
  row: SetMember;
  change: (value: Fields) => void;
}) {
  const selected = strings(expected.required_turn_ids);
  const turns = row.history.flatMap((turn) =>
    turn.turn_id ? [{ ...turn, id: turn.turn_id }] : [],
  );
  const catalog = strings(row.environment?.fixture_refs).includes("J-41-v1");
  return (
    <>
      {Object.entries(intentOptions).map(([key, options]) => {
        const value = String(expected[key] ?? "");
        return (
          <label key={key}>
            {names[key]}
            {catalog ? (
              <Select
                value={value || undefined}
                placeholder="请选择"
                options={[
                  ...(value && !Object.hasOwn(options, value) ? [{ value, label: value }] : []),
                  ...Object.entries(options).map(([id, label]) => ({ value: id, label })),
                ]}
                onChange={(next) => change({ ...expected, [key]: next })}
              />
            ) : (
              <Input
                value={value}
                onChange={(event) => change({ ...expected, [key]: event.target.value })}
              />
            )}
          </label>
        );
      })}
      <label>
        判定理由
        <Input.TextArea
          rows={3}
          value={String(expected.reason ?? "")}
          onChange={(event) => change({ ...expected, reason: event.target.value })}
        />
      </label>
      {turns.length > 0 && (
        <details open={selected.length > 0}>
          <summary>需要的前文（选填）</summary>
          <div className="eval-options">
            {turns.map(({ id, role, text }) => (
              <label key={id}>
                <Checkbox
                  checked={selected.includes(id)}
                  onChange={(event) =>
                    change({
                      ...expected,
                      required_turn_ids: event.target.checked
                        ? [...selected, id]
                        : selected.filter((turn) => turn !== id),
                    })
                  }
                />
                <span>
                  {role === "user" ? "用户" : "助手"}　{text}
                </span>
              </label>
            ))}
          </div>
        </details>
      )}
    </>
  );
}

function AnswerFields({
  expected,
  change,
}: {
  expected: Fields;
  change: (fields: Fields) => void;
}) {
  if (expected.answer_type !== "plain") return <Structure value={expected} change={change} />;
  const { required_points, answer_type, ...optional } = expected;
  return (
    <>
      <Structure
        value={{ required_points }}
        change={(value) => change({ ...expected, ...value })}
      />
      <details open={Object.values(optional).some((v) => Array.isArray(v) && v.length)}>
        <summary>其他回答要求（选填）</summary>
        <Structure
          value={optional}
          change={(value) => change({ answer_type, required_points, ...value })}
        />
      </details>
    </>
  );
}

function References({
  review,
  refs,
  change,
}: {
  review: MemberReview;
  refs: string[];
  change?: (refs: string[]) => void;
}) {
  const count = refs.filter(Boolean).length;
  const environment = Object.fromEntries(
    entries(review.environment).filter(([key]) => key !== "review_level"),
  );
  if (
    !review.materials.length &&
    !entries(environment).length &&
    !refs.length &&
    !review.script.length
  )
    return null;
  return (
    <div className="gold-references">
      <div className="gold-reference-summary">
        <strong>参考材料</strong>
        <span>{count ? "已引用 " + count + " 条" : "尚未引用材料"}</span>
      </div>
      {review.materials.map(({ ref, text }) => (
        <div key={ref} className="sets-pair">
          <b>{ref}</b>
          <span>
            {text}
            {change && (
              <UiButton
                variant="quiet"
                aria-pressed={refs.includes(ref)}
                onClick={() =>
                  change(
                    refs.includes(ref)
                      ? refs.filter((item) => item !== ref)
                      : [...refs.filter(Boolean), ref],
                  )
                }
              >
                {refs.includes(ref) ? "取消引用" : "引用"}
              </UiButton>
            )}
          </span>
        </div>
      ))}
      {change && (
        <label>
          引用编号（每行一个）
          <Input.TextArea
            rows={2}
            value={refs.join("\n")}
            onChange={(event) => change(lines(event.target.value))}
          />
        </label>
      )}
      {!!entries(environment).length && (
        <details>
          <summary>环境与可见条件</summary>
          <Structure value={environment} />
        </details>
      )}
      {!!review.script.length && (
        <details>
          <summary>条件事件</summary>
          {review.script.map((step, i) => (
            <Structure key={i} value={step} />
          ))}
        </details>
      )}
      {!review.current &&
        review.proposal?.checks.map((check, i) => <Structure key={i} value={check} />)}
    </div>
  );
}

type Props = {
  client: SetClient;
  s: SetDetail;
  row: SetMember;
  close: () => void;
  reload: () => void;
};
export function GoldEditor(props: Props) {
  const { client, s: collection, row: selected, reload, close } = props;
  const params = new URLSearchParams({
    setId: collection.setId,
    version: String(collection.version),
    memberId: selected.memberId,
  });
  const { value, error, retry } = useRead<SetResponse>(client, "sets?" + params);
  const write = useSetWrite(client);
  const [modify, setModify] = useState(false);
  const [edited, change] = useState<GoldDraft>();
  if (!value?.review)
    return (
      <SetDialog title="金标准" close={close} write={write} controls={null}>
        <Reading error={error} retry={retry} />
      </SetDialog>
    );

  const r = value.review;
  const s = value.detail ?? collection;
  const row = s.members.find((m) => m.memberId === selected.memberId) ?? selected;
  const source = r.current ?? r.proposal;
  const readOnly = r.readOnly || s.status === "frozen";
  const confirmed = row.status === "confirmed";
  const editing = !readOnly && (!source || modify);
  const draft = edited ??
    source ?? {
      payload: r.template,
      evidenceRefs: strings(r.environment.fixture_refs),
    };
  const schema = outputSchema(s.invocation);
  const rawExpected = object(draft.payload.expected);
  const storedExpected = Object.fromEntries(
    entries(rawExpected).filter(([key]) =>
      ["output", "trajectory", "state", "constraints"].includes(key),
    ),
  );
  const expected = object(storedExpected.output);
  function updateExpected(value: Fields) {
    change({
      evidenceRefs: draft.evidenceRefs,
      payload: {
        ...draft.payload,
        expected_schema_version: 4,
        expected: { ...storedExpected, output: value },
      },
    });
  }
  function updateExecution(value: Fields) {
    change({
      evidenceRefs: draft.evidenceRefs,
      payload: {
        ...draft.payload,
        expected_schema_version: 4,
        expected: { ...storedExpected, ...value, output: expected },
      },
    });
  }
  function updateAnswer(value: Fields) {
    const next = { ...value };
    for (const key of extraKeys) if (key in expected) next[key] = expected[key];
    updateExpected(next);
  }
  function toggleSection(key: string, initial: Fields | string[]) {
    const next = { ...expected };
    if (key in next) {
      if (!window.confirm("移除这一项以及已填写的内容？")) return;
      delete next[key];
    } else next[key] = initial;
    updateExpected(next);
  }
  function save() {
    if (source && !edited && (confirmed || !r.canConfirm)) return close();
    const changed = editing && (!source || !!edited);
    const evidenceRefs = [...new Set(draft.evidenceRefs.map((ref) => ref.trim()).filter(Boolean))];
    let payload = draft.payload;
    if (changed) {
      const missing = schema.fields.find(
        (field) =>
          field.required &&
          (pointerGet(expected, field.path) === undefined ||
            pointerGet(expected, field.path) === ""),
      );
      if (missing) return write.setError(`请填写必填字段“${missing.label}”。`);
      payload = {
        ...payload,
        expected_schema_version: 4,
        expected: { ...storedExpected, output: expected },
      };
    }
    void write.run(
      {
        ...setTarget(s),
        memberId: row.memberId,
        action: r.canConfirm ? "confirm" : "revise",
        goldRevision: row.goldRevision,
        proposalId: r.current ? undefined : r.proposal?.proposalId,
        draft: changed ? { payload, evidenceRefs } : undefined,
      },
      reload,
    );
  }
  const footer = readOnly ? null : (
    <>
      {!editing && (r.canConfirm || !confirmed) && (
        <UiButton
          variant={confirmed ? "primary" : "secondary"}
          disabled={write.busy}
          onClick={() => setModify(true)}
        >
          修改
        </UiButton>
      )}
      {(editing || (!confirmed && r.canConfirm)) && (
        <UiButton busy={write.busy} onClick={save}>
          {write.busy ? "保存中…" : r.canConfirm ? "确定" : "保存"}
        </UiButton>
      )}
    </>
  );
  const protocolLabel = s.method === "manual" ? "人工整理" : "Agent 任务";
  const answerDescription = schema
    ? "按评测集定义的字段填写评测对象应产生的原始输出。"
    : s.method === "manual"
      ? "写下人工核验时应当接受的关键答案要点。"
      : "先填写这道题的业务答案，再按需补充执行过程和环境状态。";
  return (
    <SetDialog
      title="金标准"
      write={write}
      reload={reload}
      dirty={!!edited}
      close={close}
      controls={footer}
    >
      <div className="gold-editor-content">
        <div className="gold-protocol-card">
          <div>
            <span>评测协议</span>
            <strong>{protocolLabel}</strong>
          </div>
          <div>
            <span>金标准状态</span>
            <strong>{confirmed ? "已确认" : source ? "待复核" : "待填写"}</strong>
          </div>
          <p>当前题目沿用评测集的统一 Agent 任务协议。这里专注填写本题的正确结果和执行要求。</p>
        </div>
        <GoldSection
          title="题面"
          description="先确认本题的输入和前文，再填写金标准。"
          className="gold-question-section"
        >
          <Question item={row} />
        </GoldSection>
        {editing ? (
          <div ref={focusAnswer}>
            {schema ? (
              <>
                <GoldSection title="1. 预期输出" description={answerDescription}>
                  <GenericOutputFields
                    schema={schema}
                    value={expected}
                    change={updateExpected}
                    resetKey={`${row.memberId}:${row.goldRevision}`}
                  />
                </GoldSection>
                <GoldSection
                  title="2. 执行要求"
                  description="按需填写轨迹、状态和约束。空置表示本题没有额外过程要求。"
                >
                  <GenericExecutionFields
                    value={Object.fromEntries(
                      entries(storedExpected).filter(([key]) =>
                        ["trajectory", "state", "constraints"].includes(key),
                      ),
                    )}
                    change={updateExecution}
                    resetKey={`${row.memberId}:${row.goldRevision}`}
                  />
                </GoldSection>
              </>
            ) : s.method === "manual" ? (
              <GoldSection title="1. 答案要求" description={answerDescription}>
                <label>
                  标准答案（每行一个要点）
                  <Input.TextArea
                    rows={5}
                    value={strings(expected.required_points).join("\n")}
                    onChange={(event) =>
                      updateExpected({ required_points: lines(event.target.value) })
                    }
                    placeholder="写下这道题的标准答案"
                  />
                </label>
              </GoldSection>
            ) : s.method === "route_intent" ? (
              <GoldSection title="1. 答案要求" description={answerDescription}>
                <IntentFields expected={expected} row={row} change={updateExpected} />
              </GoldSection>
            ) : (
              <>
                <GoldSection title="1. 答案要求" description={answerDescription}>
                  <AnswerFields expected={answerPart(expected)} change={updateAnswer} />
                  {expected.answer_type === "evidence" && expected.terminal === "delivered" && (
                    <div className="sets-meta gold-inline-actions">
                      <UiButton
                        variant="secondary"
                        onClick={() => toggleSection("required_points", [])}
                      >
                        {"required_points" in expected ? "移除必备要点" : "添加必备要点"}
                      </UiButton>
                      <UiButton
                        variant="secondary"
                        onClick={() =>
                          toggleSection("attribution", {
                            observed_facts: [],
                            supported_explanations: [],
                            unverified_hypotheses: [],
                          })
                        }
                      >
                        {"attribution" in expected ? "移除归因边界" : "添加归因边界"}
                      </UiButton>
                    </div>
                  )}
                </GoldSection>
                <GoldSection
                  title="2. 执行要求"
                  description="按需添加工具、动作、状态和资源约束。留空表示本题不要求额外过程。"
                >
                  {expected.expected_action ? (
                    <Structure
                      value={{ expected_action: expected.expected_action }}
                      change={(action) => updateExpected({ ...expected, ...action })}
                    />
                  ) : null}
                  {expected.checks ? (
                    <section className="sets-material">
                      <Structure value={{ checks: expected.checks }} />
                      <p className="eval-muted">移除旧版规则后，可重新设置工具调用和状态要求。</p>
                      <UiButton variant="secondary" onClick={() => toggleSection("checks", [])}>
                        移除旧版检查规则
                      </UiButton>
                    </section>
                  ) : (
                    supportsExpectations(s.method) && (
                      <>
                        {targetFor(s.method)?.observations.includes("first_business_action") && (
                          <UiButton
                            variant="secondary"
                            onClick={() =>
                              toggleSection("expected_action", {
                                first_business_action: "clarify",
                                required_slots: [],
                                forbidden_before_clarification: [],
                              })
                            }
                          >
                            {expected.expected_action ? "移除预期动作" : "添加预期动作"}
                          </UiButton>
                        )}
                        <CaseExpectations
                          expected={expected}
                          environment={r.environment}
                          change={updateExpected}
                        />
                      </>
                    )
                  )}
                </GoldSection>
              </>
            )}
          </div>
        ) : (
          <GoldSection title="金标准内容" description="以下内容会用于核对 Agent 输出和执行结果。">
            <ExpectedReview payload={draft.payload} schema={schema} />
          </GoldSection>
        )}
        {!readOnly && !r.canConfirm && !confirmed && (
          <p className="gold-review-hint">保存后，请有专项权限的人员确认金标准。</p>
        )}
        <GoldSection
          title="3. 参考依据"
          description="引用题目使用的固定材料，帮助复核者判断金标准是否有依据。"
        >
          <References
            review={r}
            refs={draft.evidenceRefs}
            change={
              editing ? (refs) => change({ payload: draft.payload, evidenceRefs: refs }) : undefined
            }
          />
        </GoldSection>
        {r.independent && (
          <GoldSection title="独立回答" description="用于辅助复核，不会直接写入金标准。">
            <p>{r.independent}</p>
          </GoldSection>
        )}
        {r.history.length > 0 && (
          <GoldSection title="4. 修改记录" description="保留每次提交和复核的历史版本。">
            {r.history.map((h, i) => (
              <article className="sets-record" key={i}>
                <b>{names[h.action] || h.action}</b>
                <small>
                  {h.actor} · {formatTime(h.time, "Asia/Shanghai")}
                </small>
                {h.note && h.note !== names[h.action] && <p>{h.note}</p>}
                {h.payload && <ExpectedReview payload={h.payload} schema={schema} />}
              </article>
            ))}
          </GoldSection>
        )}
      </div>
    </SetDialog>
  );
}
