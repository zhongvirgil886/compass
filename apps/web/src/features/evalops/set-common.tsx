import type {
  SetCommand,
  SetResult,
  SetDetail,
  SetCandidate,
  Fields,
} from "@/contracts/evalops-sets";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button, ConfigProvider, Drawer, Radio, Select as AntSelect } from "antd";
import { ChartPie, ListChecks, SquareEqual, TableProperties } from "lucide-react";
import { ApiError } from "@/client/request-scope";
import { useDocumentSession } from "@/components/shell/session-boundary";
import { valueSets, type ValueSet } from "@/contracts/evalops-values";
import { agentTaskMethod, targetNames } from "@/contracts/evalops-targets";
import type { Kind } from "@/contracts/evalops-policy";
import { messageFor, type SetClient } from "./client";

export const purposeNames: Record<string, string> = {
  smoke: "冒烟评测",
  regression: "回归评测",
  benchmark: "基准评测",
  specialized: "专项评测",
  comparison: "对比评测",
  challenge: "挑战评测",
  safety: "安全评测",
  online: "线上评测",
};
export const groupNames: Record<string, string> = {
  validation: "验证集",
  test: "测试集",
  unassigned: "待划分",
};
export const methodNames: Record<string, string> = { ...targetNames, manual: "人工整理" };
export const agentTaskName = "Agent 任务";
export const agentTaskMethodId = agentTaskMethod;
// 评测集页面只展示统一协议名称。历史集合仍按内部 method 运行。
export function setMethodName(method: string, profile?: string) {
  return profile?.trim() || (method === "manual" ? "人工整理" : agentTaskName);
}
export { scoringKey } from "@/contracts/evalops-policy";
export const scoringIcons = {
  match: SquareEqual,
  rubric: TableProperties,
  weighted: ChartPie,
  checklist: ListChecks,
} satisfies Record<Kind, typeof SquareEqual>;
export const scoringNames: Record<Kind, string> = {
  match: "标准答案匹配",
  rubric: "评分量规（Rubric）",
  weighted: "多指标加权评分",
  checklist: "检查项评分（Checklist）",
};
export const evalopsAntTheme = {
  token: {
    colorPrimary: "#1c5145",
    colorPrimaryHover: "#153e35",
    colorPrimaryActive: "#12362e",
    colorLink: "#1c5145",
    colorLinkHover: "#153e35",
    controlHeight: 40,
    controlHeightSM: 32,
    controlHeightLG: 44,
    borderRadius: 6,
    fontSize: 14,
  },
};
export const sourceNames: Record<string, string> = {
  run: "业务运行",
  synthetic: "模型生成",
  manual: "人工编写",
  import: "外部导入",
};
export function featureName(key: ValueSet, value?: string | null) {
  return valueSets[key].find((v) => v.value === value)?.label ?? value ?? "未知";
}
export function setUrl(id: string, gold = false, version?: number) {
  return (
    "#sets/" +
    encodeURIComponent(id) +
    (gold ? "/gold" : "/samples") +
    (version ? "/" + version : "")
  );
}

export function Select({
  disabled,
  title,
  value,
  options,
  change,
  empty,
}: {
  disabled?: boolean;
  title: string;
  value: string;
  options: Record<string, string>;
  change: (v: string) => void;
  empty?: string;
}) {
  const entries = Object.entries(options);
  const choices = [
    ...(empty ? [{ value: "", label: empty }] : []),
    ...entries.map(([key, label]) => ({ value: key, label })),
  ];
  if (choices.length <= 3) {
    return (
      <Radio.Group
        disabled={disabled}
        aria-label={title}
        className="compass-enum-radio-group"
        optionType="button"
        buttonStyle="outline"
        value={value}
        options={choices}
        onChange={(event) => change(event.target.value)}
      />
    );
  }
  return (
    <AntSelect
      disabled={disabled}
      aria-label={title}
      value={value || undefined}
      placeholder={empty}
      options={entries.map(([key, label]) => ({ value: key, label }))}
      onChange={change}
    />
  );
}

export function useSetWrite(client: SetClient) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const active = useRef<AbortController | null>(null);
  const last = useRef<{ payload: string; id: string } | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  async function run(command: Omit<SetCommand, "requestId">, success: (value: SetResult) => void) {
    if (active.current) return;
    const c = new AbortController();
    active.current = c;
    setBusy(true);
    setError("");
    // 网络中断后重试相同内容使用原请求号，编辑内容后另起一次提交。
    const payload = JSON.stringify(command);
    if (last.current?.payload !== payload) last.current = { payload, id: crypto.randomUUID() };
    try {
      const value = await client.writeSet<SetResult>(
        { ...command, requestId: last.current.id },
        c.signal,
      );
      if (!c.signal.aborted) {
        last.current = null;
        setStale(false);
        success(value);
      }
    } catch (error) {
      if (!c.signal.aborted) {
        setError(messageFor(error));
        setStale(error instanceof ApiError && error.status === 409);
      }
    } finally {
      active.current = null;
      if (!c.signal.aborted) setBusy(false);
    }
  }
  return { busy, error, stale, setError, run };
}

export function SetDialog({
  title,
  close,
  children,
  controls,
  write,
  reload,
  dirty = false,
  description,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  controls: ReactNode;
  write: ReturnType<typeof useSetWrite>;
  reload?: () => void;
  dirty?: boolean;
  description?: string;
}) {
  const session = useDocumentSession();
  const firstField = useRef<HTMLElement>(null);
  useEffect(() => {
    session.setDirty(dirty);
    return () => session.setDirty(false);
  }, [session, dirty]);
  function exit(next: () => void) {
    if (!write.busy && (!dirty || window.confirm("放弃未保存的修改？"))) next();
  }
  return (
    <ConfigProvider theme={evalopsAntTheme}>
      <Drawer
        open
        title={
          <div className="compass-set-drawer-title">
            <strong>{title}</strong>
            {description && <small>{description}</small>}
          </div>
        }
        onClose={() => exit(close)}
        placement="right"
        rootClassName="compass-set-drawer"
        size="large"
        destroyOnHidden={false}
        afterOpenChange={(open) => {
          if (open) firstField.current?.focus();
        }}
        keyboard={!write.busy}
        closable={{ disabled: write.busy }}
        mask={{ closable: !write.busy }}
        styles={{
          body: { padding: 24 },
          footer: { padding: 0, borderTop: 0 },
        }}
        footer={
          <div className="dialog-footer">
            {write.error && (
              <div role="alert" className="eval-alert eval-failure">
                {write.error}{" "}
                {write.stale && reload && (
                  <Button type="link" onClick={() => exit(reload)}>
                    重新加载
                  </Button>
                )}
              </div>
            )}
            <Button disabled={write.busy} type="text" onClick={() => exit(close)}>
              取消
            </Button>
            {controls}
          </div>
        }
      >
        <fieldset
          ref={(el) => {
            const field = el?.querySelector<HTMLElement>(
              "input:not([disabled]),textarea:not([disabled]),select:not([disabled])",
            );
            const body = el?.closest(".ant-drawer-body");
            // 复核材料可能很长。打开时保留题面，避免自动滚到后面的判定表单。
            firstField.current =
              field &&
              body &&
              field.getBoundingClientRect().bottom <= body.getBoundingClientRect().bottom
                ? field
                : null;
          }}
          disabled={write.busy}
          className="eval-drawer sets-editor"
        >
          {children}
        </fieldset>
      </Drawer>
    </ConfigProvider>
  );
}

export function setTarget(s: SetDetail) {
  return { setId: s.setId, expectedRevision: s.revision, version: s.version };
}
export function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string")
    : typeof value === "string"
      ? [value]
      : [];
}
export function codes(f: Fields, key: string) {
  if (key === "scenes") {
    if (f.scene === null) return [];
    return [...new Set([...strings(f.scene), ...strings(f.scenarios)])];
  }
  return strings(key === "outputs" ? f.requested_outputs : f[key]);
}
export function describe(c: SetCandidate, key: ValueSet) {
  const names = codes(c.features, key).map((v) => featureName(key, v));
  return names.join("、") || (key === "risk" && Array.isArray(c.features.risk) ? "无" : "未知");
}
export function matches(c: SetCandidate, q: string) {
  return [
    c.question,
    c.caseId,
    c.externalId,
    c.familyId,
    sourceNames[c.sourceKind],
    ...strings(c.features.metric_terms),
    describe(c, "scenes"),
    describe(c, "risk"),
    describe(c, "difficulty"),
  ]
    .join(" ")
    .toLowerCase()
    .includes(q.trim().toLowerCase());
}

export function Question({ item }: { item: SetCandidate }) {
  return (
    <div className="sets-question">
      <small>
        {item.externalId || item.caseId} · v{item.caseVersion} ·{" "}
        {sourceNames[item.sourceKind] ?? item.sourceKind}
      </small>
      <p className="eval-question">{item.question}</p>
      {item.history.map(({ role, text, turn_id }, i) => (
        <p key={i}>
          {role === "user" ? "用户" : role === "assistant" ? "助手" : "前文"}
          {turn_id && <small> · {turn_id}</small>}　{text}
        </p>
      ))}
    </div>
  );
}
