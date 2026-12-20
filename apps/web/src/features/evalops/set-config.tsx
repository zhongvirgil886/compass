import { useState } from "react";
import {
  Button,
  Checkbox,
  Divider,
  Form,
  Input,
  InputNumber,
  Radio,
  Select as AntSelect,
  Slider,
} from "antd";
import {
  BarChart3,
  Flame,
  GitCompareArrows,
  RadioTower,
  RotateCcw,
  ShieldCheck,
  Target,
  Trophy,
} from "lucide-react";
import { UiButton } from "@/components/ui/button";
import { Modal } from "./evalops-modal";
import { outputFieldTypes } from "@/contracts/evalops-output-schema";
import type { OutputFieldType } from "@/contracts/evalops-output-schema";
import type {
  Fields,
  SetDetail,
  SetMeta,
  SetResponse,
  SetCandidate,
} from "@/contracts/evalops-sets";
import { useRead, type Client, type SetClient } from "./client";
import { Reading } from "./widgets";
import {
  SetDialog,
  purposeNames,
  agentTaskMethodId,
  sourceNames,
  matches,
  describe,
  setTarget,
  setUrl,
  useSetWrite,
} from "./set-common";

const toggle = (values: string[], key: string) =>
  values.includes(key) ? values.filter((v) => v !== key) : [...values, key];

const purposeIcons = {
  smoke: Flame,
  regression: RotateCcw,
  benchmark: BarChart3,
  specialized: Target,
  comparison: GitCompareArrows,
  challenge: Trophy,
  safety: ShieldCheck,
  online: RadioTower,
} as const;

function CandidateList({
  client,
  offline = false,
  excluded = [],
  selected = [],
  change,
}: {
  client: Client;
  offline?: boolean;
  excluded?: string[];
  selected?: string[];
  change?: (v: string[]) => void;
}) {
  const [source, pick] = useState(offline ? "offline" : "all");
  const [q, search] = useState("");
  const { value, error, retry } = useRead<SetResponse>(client, "sets?candidates=" + source);
  const rows = value?.candidates?.filter((c) => !excluded.includes(c.caseId) && matches(c, q));
  function preview(c: SetCandidate) {
    return (
      <span>
        <strong>{c.question}</strong>
        <small>
          {c.externalId || c.caseId} · v{c.caseVersion} · {sourceNames[c.sourceKind]} ·{" "}
          {describe(c, "scenes")} · {describe(c, "difficulty")} · {describe(c, "risk")}
        </small>
        {c.history.map((turn, i) => (
          <small key={i}>前文　{turn.text}</small>
        ))}
      </span>
    );
  }
  return (
    <>
      <div className="eval-line">
        <Input.Search
          aria-label="搜索问题、编号、场景、指标或风险"
          placeholder="搜索问题、编号、场景、指标或风险"
          allowClear
          value={q}
          onChange={(event) => search(event.target.value)}
          className="candidate-search"
        />
        {!offline && (
          <Radio.Group
            aria-label="候选来源"
            className="compass-candidate-source"
            optionType="button"
            buttonStyle="outline"
            value={source}
            onChange={(event) => pick(event.target.value)}
            options={[
              { value: "all", label: "全部来源" },
              { value: "offline", label: "离线样本" },
              { value: "run", label: "业务运行" },
            ]}
          />
        )}
      </div>
      {!rows ? (
        <Reading error={error} retry={retry} />
      ) : (
        <>
          <small role="status">
            匹配 {rows.length} 条 {change && " · 已选择 " + selected.length + " 条"}
          </small>
          {!rows.length && (
            <p className="eval-muted">没有匹配的候选样本。可调整搜索范围或先导入样本。</p>
          )}
          <div className="eval-options ant-candidate-options">
            {rows.map((c) =>
              change ? (
                <div key={c.caseId} data-picked={selected.includes(c.caseId)}>
                  <Checkbox
                    checked={selected.includes(c.caseId)}
                    onChange={() => change(toggle(selected, c.caseId))}
                  />
                  <span>{preview(c)}</span>
                </div>
              ) : (
                <article className="sets-question" key={c.caseId}>
                  {preview(c)}
                </article>
              ),
            )}
          </div>
        </>
      )}
    </>
  );
}

export function OfflinePool({ client }: { client: Client }) {
  const [open, set] = useState(false);
  return (
    <>
      <UiButton variant="secondary" onClick={() => set(true)}>
        离线样本
      </UiButton>
      {open && (
        <Modal
          open
          placement="right"
          title="离线样本"
          onClose={() => set(false)}
          footer={<UiButton onClick={() => set(false)}>关闭</UiButton>}
        >
          <div className="eval-drawer">
            <CandidateList client={client} offline />
          </div>
        </Modal>
      )}
    </>
  );
}

export type ConfigAction = "create" | "config" | "copy" | "add";
type OutputFieldDraft = {
  id: string;
  path: string;
  label: string;
  type: OutputFieldType;
  required: boolean;
  dictionary?: string;
  items?: OutputFieldDraft;
  properties?: OutputFieldDraft[];
};
const outputFieldLabels: Record<OutputFieldType, string> = {
  text: "文本",
  number: "数字",
  boolean: "布尔",
  enum: "枚举",
  date: "日期",
  date_range: "日期范围",
  array: "数组",
  object: "对象",
  json: "JSON",
};
const defaultOutputField = (): OutputFieldDraft => ({
  id: "output",
  path: "/output",
  label: "输出",
  type: "json",
  required: true,
});
function outputFields(value?: Fields): OutputFieldDraft[] {
  const raw = value?.output_schema;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [defaultOutputField()];
  const fields = (raw as Fields).fields;
  if (!Array.isArray(fields) || !fields.length) return [defaultOutputField()];
  const normalize = (field: unknown): OutputFieldDraft => {
    const value = field as Fields;
    return {
      id: String(value.id ?? ""),
      path: String(value.path ?? ""),
      label: String(value.label ?? ""),
      type: String(value.type ?? "text") as OutputFieldType,
      required: value.required !== false,
      dictionary: typeof value.dictionary === "string" ? value.dictionary : undefined,
      items: value.items && typeof value.items === "object" ? normalize(value.items) : undefined,
      properties: Array.isArray(value.properties) ? value.properties.map(normalize) : undefined,
    };
  };
  return fields.map(normalize);
}
function fieldWithType(field: OutputFieldDraft, type: OutputFieldType): OutputFieldDraft {
  const next = { ...field, type };
  if (type === "array" && !next.items)
    next.items = {
      id: `${field.id || "field"}.item`,
      path: `${field.path || "/field"}/0`,
      label: "数组元素",
      type: "json",
      required: true,
    };
  if (type === "object" && !next.properties?.length)
    next.properties = [
      {
        id: `${field.id || "field"}.value`,
        path: `${field.path || "/field"}/value`,
        label: "对象字段",
        type: "json",
        required: false,
      },
    ];
  if (type !== "array") delete next.items;
  if (type !== "object") delete next.properties;
  return next;
}

function escapeJsonPointerPart(value: string) {
  return value.replaceAll("~", "~0").replaceAll("/", "~1");
}

function fieldIdPart(value: string) {
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  if (normalized && /^[a-z]/.test(normalized)) return normalized;
  const code = [...value].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 100000, 0);
  return `field_${code.toString(36)}`;
}

function outputTypeOf(value: unknown): OutputFieldType {
  if (Array.isArray(value)) return "array";
  if (value !== null && typeof value === "object") return "object";
  if (typeof value === "string") return "text";
  if (typeof value === "number") return "number";
  if (typeof value === "boolean") return "boolean";
  return "json";
}

function outputFieldFromExample(
  key: string,
  value: unknown,
  parentPath = "",
  parentId = "",
): OutputFieldDraft {
  const path = `${parentPath}/${escapeJsonPointerPart(key)}`;
  const idPart = fieldIdPart(key);
  const id = parentId ? `${parentId}.${idPart}` : idPart;
  const type = outputTypeOf(value);
  const field: OutputFieldDraft = { id, path, label: key, type, required: true };
  if (type === "array") {
    const first = Array.isArray(value) ? value[0] : undefined;
    field.items =
      first === undefined
        ? {
            id: `${id}.item`,
            path: `${path}/0`,
            label: "数组元素",
            type: "json",
            required: true,
          }
        : outputFieldFromExample("item", first, path, id);
  }
  if (type === "object" && value && typeof value === "object" && !Array.isArray(value)) {
    field.properties = Object.entries(value).map(([childKey, childValue]) =>
      outputFieldFromExample(childKey, childValue, path, id),
    );
  }
  return field;
}

function fieldsFromExample(value: unknown): OutputFieldDraft[] | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return Object.entries(value).map(([key, child]) => outputFieldFromExample(key, child));
}

function newOutputField(fields: OutputFieldDraft[]): OutputFieldDraft {
  let suffix = 0;
  let id = "field";
  while (fields.some((field) => field.id === id)) {
    suffix += 1;
    id = `field_${suffix}`;
  }
  return {
    ...defaultOutputField(),
    id,
    path: `/${id}`,
    label: suffix ? `新字段 ${suffix + 1}` : "新字段",
  };
}

function OutputSchemaEditor({
  fields,
  change,
  example,
  changeExample,
}: {
  fields: OutputFieldDraft[];
  change: (fields: OutputFieldDraft[]) => void;
  example: string;
  changeExample: (example: string) => void;
}) {
  const [exampleError, setExampleError] = useState("");
  function generateFields() {
    try {
      const parsed = JSON.parse(example);
      const next = fieldsFromExample(parsed);
      if (!next) {
        setExampleError('示例需要是一个 JSON 对象，例如 { "answer": "..." }。');
        return;
      }
      change(next);
      changeExample(JSON.stringify(parsed, null, 2));
      setExampleError("");
    } catch {
      setExampleError("示例 JSON 格式有误，请检查引号、逗号和括号。");
    }
  }
  return (
    <section className="sets-editor-section">
      <h3>输出结构</h3>
      <p className="eval-muted">粘贴一段 Agent 可能返回的 JSON，系统会自动识别字段和类型。</p>
      <Form.Item label="Agent 输出示例" extra="字段列表会用于金标准填写和结果校验。">
        <Input.TextArea
          value={example}
          rows={6}
          onChange={(event) => {
            changeExample(event.target.value);
            if (exampleError) setExampleError("");
          }}
          placeholder={'{\n  "answer": "GMV 为 120 万元",\n  "confidence": 0.92\n}'}
          spellCheck={false}
        />
      </Form.Item>
      <div className="compass-output-example-actions">
        <Button type="primary" onClick={generateFields} disabled={!example.trim()}>
          从示例生成字段
        </Button>
        {exampleError && (
          <span className="compass-output-example-error" role="alert">
            {exampleError}
          </span>
        )}
      </div>
      <div className="compass-output-fields-heading">
        <div>
          <strong>评测字段</strong>
          <small>这些字段会出现在每道题的金标准表单中</small>
        </div>
        <span>{fields.length} 个字段</span>
      </div>
      <div className="sets-tree compass-output-fields">
        {fields.map((field, index) => (
          <div className="sets-branch compass-output-field" key={`${field.id}-${index}`}>
            <div className="compass-output-field-head">
              <Form.Item label="字段名称">
                <Input
                  value={field.label}
                  placeholder="如 回答内容、GMV、风险等级"
                  onChange={(event) =>
                    change(
                      fields.map((item, i) =>
                        i === index ? { ...item, label: event.target.value } : item,
                      ),
                    )
                  }
                />
              </Form.Item>
              <Form.Item label="类型">
                <AntSelect
                  className="sets-output-type-select"
                  value={field.type}
                  options={outputFieldTypes.map((id) => ({
                    value: id,
                    label: outputFieldLabels[id],
                  }))}
                  onChange={(value) =>
                    change(
                      fields.map((item, i) =>
                        i === index ? fieldWithType(item, value as OutputFieldType) : item,
                      ),
                    )
                  }
                />
              </Form.Item>
              <Checkbox
                checked={field.required}
                onChange={(event) =>
                  change(
                    fields.map((item, i) =>
                      i === index ? { ...item, required: event.target.checked } : item,
                    ),
                  )
                }
              >
                必填
              </Checkbox>
              {fields.length > 1 && (
                <Button
                  type="text"
                  danger
                  onClick={() => change(fields.filter((_, i) => i !== index))}
                >
                  移除
                </Button>
              )}
            </div>
            <code className="compass-output-field-path">路径 {field.path}</code>
            {field.type === "enum" && (
              <Form.Item label="枚举字典（选填）">
                <Input
                  value={field.dictionary ?? ""}
                  placeholder="可暂不填写"
                  onChange={(event) =>
                    change(
                      fields.map((item, i) =>
                        i === index
                          ? { ...item, dictionary: event.target.value || undefined }
                          : item,
                      ),
                    )
                  }
                />
              </Form.Item>
            )}
            {(field.type === "array" || field.type === "object") && (
              <div className="eval-muted compass-output-field-summary">
                {field.type === "array" && field.items
                  ? `数组元素类型：${outputFieldLabels[field.items.type]}`
                  : `对象字段数：${field.properties?.length ?? 0}`}
              </div>
            )}
          </div>
        ))}
      </div>
      <Button type="default" onClick={() => change([...fields, newOutputField(fields)])}>
        添加输出字段
      </Button>
    </section>
  );
}
export function SetConfig({
  client,
  s,
  action,
  close,
  reload,
}: {
  client: SetClient;
  s?: SetDetail;
  action: ConfigAction;
  close: () => void;
  reload: () => void;
}) {
  const draft = action === "create" || action === "add";
  const [name, naming] = useState((s?.name ?? "") + (action === "copy" ? " · 副本" : ""));
  const [description, explain] = useState(s?.description ?? "");
  const [purposes, choose] = useState(s?.purposes ?? []);
  const profile = s?.invocation?.profile ?? (s?.method === "manual" ? "人工整理" : "Agent 任务");
  const [validationRatio, setValidationRatio] = useState(s?.split?.validation_ratio ?? 20);
  const [minCases, setMinCases] = useState(s?.split?.min_cases ?? 10);
  const testRatio = 100 - validationRatio;
  const [outputFieldsConfig, setOutputFieldsConfig] = useState<OutputFieldDraft[]>(() =>
    outputFields(s?.invocation),
  );
  const [outputExample, setOutputExample] = useState("");
  const showOutputSchema =
    action === "create" || action === "copy" || !!s?.invocation?.output_schema;
  const [caseIds, select] = useState<string[]>([]);
  const [dirty, mark] = useState(false);
  const title = { create: "新建评测集", config: "编辑评测集", copy: "复制评测集", add: "添加样本" }[
    action
  ];
  const write = useSetWrite(client);
  function commit() {
    const split = {
      min_cases: Math.trunc(minCases),
      validation_ratio: Math.trunc(validationRatio),
      test_ratio: Math.trunc(testRatio),
    };
    const meta: SetMeta = {
      name: name.trim(),
      description: description.trim(),
      purposes,
      split,
    };
    if (action !== "add") {
      if (!meta.name || !meta.description || !purposes.length)
        return write.setError("请填写名称、描述，至少选择一项用途。");
    }
    if (split.validation_ratio < 1 || split.validation_ratio > 99)
      return write.setError("验证集比例需在 1% 到 99% 之间。");
    if (split.min_cases <= 0) return write.setError("最小发布样本数需为正整数。");
    if (draft && !caseIds.length) return write.setError("请至少选择一条样本。");
    if (action !== "add") {
      if (!outputFieldsConfig.length) return write.setError("请至少定义一个预期输出字段。");
      if (
        outputFieldsConfig.some(
          (field) => !field.label.trim() || !field.id.trim() || !field.path.trim(),
        )
      )
        return write.setError("请填写每个评测字段的名称。");
      if (
        new Set(outputFieldsConfig.map((field) => field.id.trim())).size !==
        outputFieldsConfig.length
      )
        return write.setError("字段 ID 不能重复。");
    }
    const outputSchema = {
      schema_version: 1,
      root_type: "object" as const,
      fields: outputFieldsConfig.map((field) => ({
        ...field,
        id: field.id.trim(),
        path: field.path.trim(),
        label: field.label.trim(),
      })),
    };
    void write.run(
      {
        action,
        ...(s ? setTarget(s) : {}),
        ...(action !== "add" ? { meta } : {}),
        ...(draft ? { caseIds } : {}),
        ...(action === "create" ? { method: agentTaskMethodId } : {}),
        ...(action !== "add" ? { profile: profile.trim() } : {}),
        ...(showOutputSchema ? { outputSchema } : {}),
      },
      (result) => {
        if (s && action !== "copy") reload();
        else location.hash = setUrl(result.setId);
      },
    );
  }
  return (
    <SetDialog
      title={title}
      close={close}
      write={write}
      reload={reload}
      dirty={dirty}
      controls={
        <Button type="primary" onClick={commit} loading={write.busy}>
          {write.busy
            ? "保存中…"
            : action === "add"
              ? "添加所选"
              : action === "config"
                ? "保存评测集"
                : "创建评测集"}
        </Button>
      }
    >
      <div className="compass-set-config" onChange={() => mark(true)}>
        <Form component={false} layout="vertical" requiredMark={false}>
          {action !== "add" && (
            <>
              <section className="sets-editor-section">
                <h3>基本信息</h3>
                <Form.Item label="评测集名称" required>
                  <Input
                    value={name}
                    maxLength={48}
                    onChange={(e) => naming(e.target.value)}
                    placeholder="如门店对账与差异分析"
                  />
                </Form.Item>
                <Form.Item label="描述" required>
                  <Input.TextArea
                    value={description}
                    maxLength={120}
                    rows={2}
                    onChange={(e) => explain(e.target.value)}
                    placeholder="要评估什么能力？"
                  />
                </Form.Item>
                <Form.Item label="评测用途 · 可多选" required>
                  <Checkbox.Group
                    value={purposes}
                    onChange={(values) => choose(values.map(String))}
                    className="compass-purpose-group"
                  >
                    {Object.entries(purposeNames).map(([id, label]) => {
                      const Icon = purposeIcons[id as keyof typeof purposeIcons];
                      return (
                        <Checkbox
                          key={id}
                          value={id}
                          className={`compass-purpose-card${purposes.includes(id) ? " is-selected" : ""}`}
                        >
                          <Icon size={18} strokeWidth={2.2} aria-hidden="true" />
                          <span>{label}</span>
                        </Checkbox>
                      );
                    })}
                  </Checkbox.Group>
                </Form.Item>
              </section>
              <Divider />
              <section className="sets-editor-section">
                <div className="sets-split-inline">
                  <Form.Item
                    label={`拆分比例 · 验证集 ${validationRatio}% / 测试集 ${100 - validationRatio}%`}
                  >
                    <Slider
                      className="sets-split-slider"
                      min={1}
                      max={99}
                      step={1}
                      value={validationRatio}
                      tooltip={{
                        formatter: (value) => `验证集 ${value}% · 测试集 ${100 - Number(value)}%`,
                      }}
                      onChange={(value) =>
                        setValidationRatio(Math.min(99, Math.max(1, Number(value))))
                      }
                      aria-label="验证集和测试集比例"
                    />
                  </Form.Item>
                  <Form.Item label="最小发布样本数" required>
                    <InputNumber
                      min={1}
                      precision={0}
                      value={minCases}
                      onChange={(value) => setMinCases(value ?? 0)}
                      className="sets-min-cases"
                    />
                  </Form.Item>
                </div>
              </section>
            </>
          )}
          {action === "copy" && (
            <p className="eval-muted">副本沿用原评测集的样本与金标准，拆分比例可以重新调整。</p>
          )}
          {action === "create" && (
            <OutputSchemaEditor
              fields={outputFieldsConfig}
              change={setOutputFieldsConfig}
              example={outputExample}
              changeExample={setOutputExample}
            />
          )}
          {action === "config" && showOutputSchema && (
            <OutputSchemaEditor
              fields={outputFieldsConfig}
              change={setOutputFieldsConfig}
              example={outputExample}
              changeExample={setOutputExample}
            />
          )}
          {action === "copy" && (
            <OutputSchemaEditor
              fields={outputFieldsConfig}
              change={setOutputFieldsConfig}
              example={outputExample}
              changeExample={setOutputExample}
            />
          )}
          {draft && (
            <>
              <h3>候选样本库</h3>
              {action === "add" && (
                <p className="eval-muted">已入选样本已隐藏，新增样本发布时统一划分。</p>
              )}
              <CandidateList
                client={client}
                excluded={s?.members.map((m) => m.caseId)}
                selected={caseIds}
                change={select}
              />
            </>
          )}
        </Form>
      </div>
    </SetDialog>
  );
}
