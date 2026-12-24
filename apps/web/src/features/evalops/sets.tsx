import { useEffect, useId, useRef, useState } from "react";
import Image from "next/image";
import { Button } from "antd";
import {
  Route,
  BrainCircuit,
  SearchCheck,
  MessagesSquare,
  ClipboardCheck,
  Layers,
  type LucideIcon,
  ArrowLeft,
  Plus,
} from "lucide-react";
import { turnLabel } from "@/contracts/evalops-sets";
import { canRunStandard } from "@/contracts/evalops-experiment-policy";
import type { PreviewOptions } from "@/contracts/evalops-preview";
import { UiPageHeading } from "@/components/ui/page-heading";
import { UiButton } from "@/components/ui/button";
import type {
  SetResponse,
  SetSummary,
  SetDetail,
  SetMember,
  SetResult,
} from "@/contracts/evalops-sets";
import { useRead, type SetClient } from "./client";
import { SearchBox, Reading } from "./widgets";
import { formatTime } from "./fields";
import {
  Select,
  SetDialog,
  purposeNames,
  groupNames,
  sourceNames,
  setMethodName,
  setUrl,
  setTarget,
  describe,
  useSetWrite,
  matches,
} from "./set-common";
import { SetConfig, type ConfigAction } from "./set-config";
import { MemberEdit, SetDistribution } from "./set-members";
import { GoldEditor } from "./set-gold";

function Badge({ s }: { s: SetSummary }) {
  return (
    <span className="eval-tag" data-tone={s.status === "frozen" ? "P0" : "B"}>
      {s.status === "frozen" ? "已冻结" : "编辑中"} · v{s.version}
    </span>
  );
}
function Classification({ s }: { s: SetSummary }) {
  return (
    <div className="sets-meta">
      {s.purposes.map((p) => (
        <span key={p} className="eval-tag" data-tone="P0">
          {purposeNames[p] ?? p}
        </span>
      ))}
      <small>
        验证集 {s.split.validation_ratio}% · 测试集 {s.split.test_ratio}% · 最少 {s.split.min_cases}{" "}
        条发布
      </small>
    </div>
  );
}
function DifficultyBar({ s }: { s: SetSummary }) {
  const parts = Object.entries(s.difficulty)
    .filter(([, n]) => n > 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, n]) => ({ key, n, label: key === "unknown" ? "未知" : key }));
  const title =
    "难度分布 · " + (parts.map(({ label, n }) => label + " " + n + " 条").join("，") || "暂无样本");
  return (
    <div className="sets-difficulty" role="img" aria-label={title} title={title}>
      <div>
        {parts.map(({ key, n }) => (
          <i key={key} data-level={key} style={{ flex: n }} />
        ))}
      </div>
      {parts.map(({ key, label, n }) => (
        <span key={key}>
          <i data-level={key} />
          {label} {n}
        </span>
      ))}
    </div>
  );
}

const methodIcons: Record<string, LucideIcon> = {
  route_intent: Route,
  search_memory: BrainCircuit,
  run_search: SearchCheck,
  run_answer: MessagesSquare,
  manual: ClipboardCheck,
};

function SetCard({ s }: { s: SetSummary }) {
  const Icon = methodIcons[s.method] ?? Layers;
  // 用 UUID 的随机位固定渐变，筛选和刷新时卡片配色保持一致。
  const seed = Number.parseInt(s.setId.slice(0, 8), 16);
  const hue = 130 + (seed % 42);
  const angle = 110 + ((seed >>> 8) % 50);
  return (
    <article
      className="sets-card"
      style={{
        backgroundImage: `linear-gradient(${angle}deg, transparent 28%, hsl(${hue} 54% 97%) 65%, hsl(${hue} 48% 91%))`,
      }}
    >
      <a className="sets-card-link" href={setUrl(s.setId)}>
        <div className="sets-row">
          <h3>{s.name}</h3>
          <Badge s={s} />
        </div>
        <p>{s.description}</p>
        <div className="sets-row sets-total">
          <span>
            <strong>{s.count}</strong> 条样本
          </span>
          <span>
            金标准已确认 {s.confirmed} / {s.count}
          </span>
        </div>
        <DifficultyBar s={s} />
      </a>
      <CardActivity s={s} />
      <Icon className="sets-watermark" aria-hidden="true" strokeWidth={1.35} />
    </article>
  );
}

function CardActivity({ s }: { s: SetSummary }) {
  const id = useId();
  const [visible, show] = useState(false);
  const [failedImage, fail] = useState<string>();
  useEffect(() => {
    if (!visible) return;
    function dismiss(event: KeyboardEvent) {
      if (event.key === "Escape") show(false);
    }
    document.addEventListener("keydown", dismiss);
    return () => document.removeEventListener("keydown", dismiss);
  }, [visible]);
  const created = formatTime(s.createdAt, "Asia/Shanghai");
  const updated = formatTime(s.updatedAt, "Asia/Shanghai");
  const date = new Date(s.updatedAt).toLocaleDateString("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "numeric",
    day: "numeric",
  });
  return (
    <div
      className="sets-activity"
      onPointerEnter={(e) => {
        if (e.pointerType === "mouse") show(true);
      }}
      onPointerLeave={(e) => {
        if (e.pointerType === "mouse") show(false);
      }}
    >
      <button
        type="button"
        aria-label={s.author + "，最近更新于" + date}
        aria-describedby={visible ? id : undefined}
        onFocus={(e) => {
          if (e.currentTarget.matches(":focus-visible")) show(true);
        }}
        onBlur={() => show(false)}
        onClick={(e) => {
          e.currentTarget.focus({ preventScroll: true });
          show(true);
        }}
      >
        <span className="sets-avatar" aria-hidden="true">
          {s.authorAvatarUrl && failedImage !== s.authorAvatarUrl ? (
            <Image
              unoptimized
              src={s.authorAvatarUrl}
              alt=""
              width={28}
              height={28}
              onError={() => fail(s.authorAvatarUrl)}
            />
          ) : (
            (Array.from(s.author.trim())[0] ?? "?")
          )}
        </span>
        <time dateTime={s.updatedAt}>{date}</time>
      </button>
      {visible && (
        <div className="sets-activity-tip" id={id} role="tooltip">
          <strong>{s.author}</strong>
          <span>
            创建时间 <time dateTime={s.createdAt}>{created}</time>
          </span>
          <span>
            最近更新 <time dateTime={s.updatedAt}>{updated}</time>
          </span>
        </div>
      )}
    </div>
  );
}

function Catalog({
  sets,
  client,
  reload,
}: {
  sets: SetSummary[];
  client: SetClient;
  reload: () => void;
}) {
  const [q, search] = useState(""),
    [purpose, choose] = useState(""),
    [status, state] = useState(""),
    [level, difficulty] = useState("");
  const [panel, open] = useState("");
  const filtered = sets.filter(
    (s) =>
      (!status || s.status === status) &&
      (!level || s.difficulty[level]) &&
      [s.name, s.author, s.description, ...s.purposes.map((p) => purposeNames[p])]
        .join(" ")
        .toLowerCase()
        .includes(q.trim().toLowerCase()),
  );
  const rows = filtered.filter((s) => !purpose || s.purposes.includes(purpose));
  function clear() {
    search("");
    choose("");
    state("");
    difficulty("");
  }
  return (
    <>
      <div className="eval-actions" role="group" aria-label="评测集操作">
        <UiButton onClick={() => open("create")}>
          <Plus size={17} />
          新建评测集
        </UiButton>
      </div>
      <div className="eval-line" role="search" aria-label="筛选评测集">
        <SearchBox label="搜索名称、用途或作者" value={q} change={search} />
        <Select
          title="包含的任务难度"
          options={{
            L1: "L1 原子任务",
            L2: "L2 多步任务",
            L3: "L3 复杂分析",
            L4: "L4 长程任务",
            unknown: "未知",
          }}
          value={level}
          change={difficulty}
          empty="全部难度"
        />
        <Select
          title="评测集状态"
          options={{ draft: "编辑中", frozen: "已冻结" }}
          value={status}
          change={state}
          empty="全部状态"
        />
        <UiButton variant="quiet" onClick={clear}>
          清空筛选
        </UiButton>
      </div>
      <div className="eval-line sets-purpose" aria-label="按用途筛选">
        {Object.entries({ "": "全部", ...purposeNames }).map(([key, title]) => (
          <UiButton
            key={key}
            aria-pressed={key === purpose}
            variant="quiet"
            onClick={() => choose(key)}
          >
            {title} <small>{filtered.filter((s) => !key || s.purposes.includes(key)).length}</small>
          </UiButton>
        ))}
        <span className="sr-only" role="status">
          共 {rows.length} 个评测集
        </span>
      </div>
      {!rows.length ? (
        <div className="eval-empty">
          {sets.length ? (
            <>
              <strong>没有符合筛选条件的评测集</strong>
              <UiButton variant="quiet" onClick={clear}>
                清空筛选
              </UiButton>
            </>
          ) : (
            <>
              <strong>还没有评测集</strong>
              <p>从候选样本库选题，建立第一份评测集。</p>
            </>
          )}
        </div>
      ) : (
        <div className="sets-grid">
          {rows.map((s) => (
            <SetCard key={s.setId} s={s} />
          ))}
        </div>
      )}
      {panel === "create" && (
        <SetConfig action="create" client={client} close={() => open("")} reload={reload} />
      )}
    </>
  );
}

type DetailProps = { s: SetDetail; client: SetClient; reload: () => void; close: () => void };
function ReleaseOptions(props: DetailProps & { locate: () => void }) {
  const { value, error, retry } = useRead<PreviewOptions>(props.client, "standards/options");
  return <Release {...props} options={value} loadError={error} retry={retry} />;
}
function Release({
  loadError,
  retry,
  options,
  s,
  client,
  close,
  reload,
  locate,
}: {
  options?: PreviewOptions;
  loadError?: string;
  retry?: () => void;
  s: SetDetail;
  client: SetClient;
  close: () => void;
  reload: () => void;
  locate: () => void;
}) {
  const [report, set] = useState<SetResult>();
  const write = useSetWrite(client);
  const blocked = Boolean(report?.blockers?.length);
  const next = s.status === "frozen";
  const submitLabel = next ? "创建下一版" : report ? "确认发布" : "开始预检";
  const [choice, choose] = useState("");
  const available =
    options?.standards.filter((v) =>
      canRunStandard(v.definition, s.invocation.method, s.invocation.version),
    ) ?? [];
  const key = (v: PreviewOptions["standards"][number]) => v.standardId + ":" + v.version;
  const selected = available.length === 1 ? available[0] : available.find((v) => key(v) === choice);
  const binding = selected
    ? { standardId: selected.standardId, standardVersion: selected.version }
    : {};
  function commit() {
    if (!next && !report)
      return void write.run({ action: "preflight", ...setTarget(s), ...binding }, set);
    void write.run(
      {
        action: next ? "next" : "publish",
        ...setTarget(s),
        ...(!next ? { digest: report?.digest, ...binding } : {}),
      },
      (result) => {
        const hash = setUrl(result.setId);
        if (location.hash === hash) reload();
        else location.hash = hash;
      },
    );
  }
  return (
    <SetDialog
      title={next ? "新建下一版" : "发布预检"}
      close={close}
      write={write}
      reload={reload}
      controls={
        <Button
          type="primary"
          aria-label={submitLabel}
          loading={write.busy}
          disabled={
            blocked ||
            (!next &&
              (!options || (available.length > 0 && !selected) || (!!report && !report.digest)))
          }
          onClick={commit}
        >
          {write.busy ? "处理中…" : submitLabel}
        </Button>
      }
    >
      <h3>
        {s.name} · v{s.version}
      </h3>
      <p>
        共 {s.count} 条 · 已确认 {s.confirmed} 条 · 验证集 {s.validation} · 测试集 {s.test}
      </p>
      {next ? (
        <p>保留当前冻结版，下一版沿用已确认的金标准。</p>
      ) : (
        <>
          {!options && retry && (
            <Reading label="正在核对已发布的评估标准…" error={loadError} retry={retry} />
          )}
          <p className="eval-muted">
            发布后，本版的样本、分区、金标准与配套评估标准将锁定。后续修改进入下一版。
          </p>
          {available.length > 0 ? (
            <div className="exec-stack">
              <strong>配套评估标准</strong>
              {available.length === 1 ? (
                <span>
                  {available[0].definition.name} v{available[0].version} · 已自动匹配
                </span>
              ) : (
                <Select
                  title="配套评估标准"
                  value={choice}
                  disabled={write.busy}
                  empty={available.length > 3 ? "选择一个已发布版本" : undefined}
                  options={Object.fromEntries(
                    available.map((v) => [key(v), v.definition.name + " v" + v.version]),
                  )}
                  change={(value) => {
                    choose(value);
                    set(undefined);
                    write.setError("");
                  }}
                />
              )}
            </div>
          ) : (
            options && (
              <p className="exec-banner warn" role="status">
                暂无兼容的已发布标准。
                {s.method === "run_search" || s.method === "run_answer"
                  ? "搜索与回答需选择模型裁判标准。"
                  : "意图分流与记忆检索需选择规则判分标准。"}{" "}
                本次只能冻结题库，无法启动实验。请先到
                <a href="#rules">评估标准</a>发布适用的标准。
              </p>
            )
          )}
          {s.gaps.map((g, i) => (
            <p key={i}>{g}</p>
          ))}
          {report &&
            (blocked ? (
              <div role="alert">
                <h3>发布前还需处理</h3>
                {s.count > s.confirmed && (
                  <UiButton variant="secondary" onClick={locate}>
                    查看未确认的样本
                  </UiButton>
                )}
                <ul>
                  {report.blockers?.map((b, i) => (
                    <li key={i}>{b}</li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className="eval-message" role="status">
                当前版本已通过预检，可确认发布。
              </p>
            ))}
        </>
      )}
    </SetDialog>
  );
}

const states = { pending: "待填写", review: "待确认", confirmed: "已确认" };
function goldState(m: SetMember) {
  if (m.status === "confirmed") return "confirmed";
  return m.goldSource || m.goldRevision ? "review" : "pending";
}
type Panel = ConfigAction | "release" | { kind: "gold" | "edit"; row: SetMember };
const emptyFilters = {
  q: "",
  status: "",
};
type ResumeTarget =
  { kind: "edit"; memberId: string } | { kind: "gold"; memberId: string; index: number };
function Detail({
  client,
  s,
  reload,
  filters,
  update,
  target,
  resume,
}: {
  client: SetClient;
  s: SetDetail;
  reload: () => void;
  filters: typeof emptyFilters;
  update: (v: typeof emptyFilters) => void;
  target?: ResumeTarget;
  resume: (target: ResumeTarget) => void;
}) {
  const frozen = s.status === "frozen";
  const ReleasePanel = frozen ? Release : ReleaseOptions;
  const [panel, open] = useState<Panel | undefined>(() => {
    const row = target?.kind === "edit" && s.members.find((m) => m.memberId === target.memberId);
    if (row && !frozen) return { kind: "edit", row };
  });
  const { q, status } = filters;
  const groupSize = s.members.length;
  const search = (q: string) => update({ ...filters, q });
  const state = (status: string) => update({ ...filters, status });
  const rows = s.members.filter(
    (m) =>
      matches(m, q) &&
      (!status ||
        (status === "done"
          ? m.annotated
          : status === "open"
            ? !m.annotated
            : status === "unconfirmed"
              ? m.status !== "confirmed"
              : goldState(m) === status)),
  );
  // 保存后列表重新挂载。若筛选隐藏了刚确认的样本，继续定位同一位置的下一条。
  const goldButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    goldButton.current?.focus();
  }, []);
  const focusRow =
    target?.kind === "gold"
      ? (rows.find((row) => row.memberId === target.memberId) ??
        rows[Math.min(target.index, rows.length - 1)])
      : undefined;
  const latest = Math.max(...s.versions, s.version);
  const complete = rows.filter((m) => m.status === "confirmed").length;
  const index =
    typeof panel === "object" ? rows.findIndex((m) => m.memberId === panel.row.memberId) : -1;
  const next = index >= 0 ? rows[index + 1] : undefined;
  const close = () => open(undefined);
  const props: DetailProps = { client, s, reload, close };
  const filtered = !!(q || status);
  function show(m: SetMember) {
    open({ kind: "edit", row: m });
  }
  return (
    <>
      <a className="sets-back" href="#sets">
        <ArrowLeft size={16} />
        评测集
      </a>
      <UiPageHeading title={s.name}>
        <Badge s={s} />
        <span className="eval-count">{s.count} 条样本</span>
        {s.versions.length > 1 && (
          <Select
            title="查看版本"
            value={String(s.version)}
            options={Object.fromEntries(
              s.versions.map((v) => [v, "v" + v + (v === latest ? " · 当前版" : " · 已冻结")]),
            )}
            change={(v) => {
              location.hash = setUrl(s.setId, false, +v === latest ? undefined : +v);
            }}
          />
        )}
        {frozen ? (
          <>
            <UiButton variant="secondary" onClick={() => open("copy")}>
              复制评测集
            </UiButton>
            {s.version === latest && (
              <UiButton onClick={() => open("release")}>新建下一版</UiButton>
            )}
          </>
        ) : (
          <>
            <UiButton variant="quiet" onClick={() => open("config")}>
              编辑分类
            </UiButton>
            <UiButton onClick={() => open("add")}>
              <Plus size={16} />
              添加样本
            </UiButton>
            <UiButton variant="secondary" onClick={() => open("release")}>
              发布预检
            </UiButton>
          </>
        )}
      </UiPageHeading>

      {frozen && (
        <div className="exec-subline">
          <strong>配套评估标准</strong>
          {s.standard ? (
            <>
              <a href={`#rules/${s.standard.standardId}/${s.standard.version}`}>
                {s.standard.name} v{s.standard.version}
              </a>
              <a href={`#jobs/new/${s.setId}/${s.version}`}>用此版本新建实验</a>
            </>
          ) : (
            <span>此版只冻结题库。请在下一版发布预检时选择标准。</span>
          )}
        </div>
      )}

      {!!s.unavailable && (
        <p role="alert" className="eval-error">
          {s.unavailable} 条样本来源不可用。请核对权限或重试。
          <UiButton variant="secondary" onClick={reload}>
            重新加载
          </UiButton>
        </p>
      )}
      <details className="sets-overview" open>
        <summary>
          <strong>样本分布</strong>
          <span>
            {filtered
              ? "匹配 " + rows.length + " / " + groupSize + " 条"
              : "全量 " + s.count + " 条 · 验证集 " + s.validation + " · 测试集 " + s.test}
          </span>
        </summary>
        <SetDistribution rows={rows} />
        <details className="sets-info">
          <summary>评测集信息与建设缺口</summary>
          <div>
            <strong>
              全量样本 {s.count} 条 · 达到 {s.split.min_cases} 条后允许发布
            </strong>
            <p>
              发布比例 {s.split.validation_ratio}% 验证集 · {s.split.test_ratio}% 测试集
            </p>
            <p>{s.description}</p>
            <small>
              {setMethodName(s.method, s.profile)} · {s.author} ·{" "}
              {formatTime(s.createdAt, "Asia/Shanghai").slice(0, 16)} 创建
            </small>
            <Classification s={s} />
            {!!s.gaps.length && (
              <>
                <h3>建设缺口 · {s.gaps.length} 项</h3>
                <ul>
                  {s.gaps.map((gap, i) => (
                    <li key={i}>{gap}</li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </details>
      </details>
      <div className="sets-row sets-list-heading">
        <strong>样本列表</strong>
        <div className="sets-progress" role="status">
          {filtered && (
            <span>
              匹配 {rows.length} / {groupSize} 条
            </span>
          )}
          <span>
            金标准已确认 {complete} / {rows.length}
          </span>
          <progress max={rows.length || 1} value={complete} aria-label="确认进度" />
        </div>
      </div>
      <div className="eval-line sets-toolbar">
        <SearchBox label="搜索问题、编号或指标" value={q} change={search} />
        <Select
          title="标注或金标准状态"
          options={{ done: "已标注", open: "待标注", ...states, unconfirmed: "全部未确认" }}
          value={status}
          change={state}
          empty="全部状态"
        />
        {filtered && (
          <UiButton variant="quiet" onClick={() => update(emptyFilters)}>
            清空筛选
          </UiButton>
        )}
      </div>
      {!rows.length ? (
        <div className="eval-empty">
          <strong>没有符合条件的样本</strong>
          <UiButton variant="secondary" onClick={() => update(emptyFilters)}>
            查看全部样本
          </UiButton>
        </div>
      ) : (
        <div className="eval-table sets-table" tabIndex={0}>
          <table>
            <thead>
              <tr>
                {["用户问题", "业务场景", "难度", "金标准", "操作"].map((t) => (
                  <th key={t}>{t}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((m) => (
                <tr key={m.memberId}>
                  <td>
                    <div className="sets-prompt">{m.question}</div>
                    <small>
                      {m.externalId || m.caseId} ·{" "}
                      {m.partition === "unassigned" ? "发布时自动分组" : groupNames[m.partition]} ·{" "}
                      {sourceNames[m.sourceKind]} · 历史 {turnLabel(m.features.history_turns)} ·{" "}
                      {m.annotated ? "已标注" : "待标注"}
                      {m.readiness?.status === "incomplete" && " · 待补全"}
                      {m.partition === "test" &&
                        (m.usage?.includes("validation") ||
                          m.usage?.includes("exposed") ||
                          m.exposure === "exposed") &&
                        " · 曾曝光或用于验证"}
                    </small>
                  </td>
                  <td>
                    <div className="sets-scenes">
                      {describe(m, "scenes")
                        .split("、")
                        .map((scene) => (
                          <span
                            key={scene}
                            className="eval-tag"
                            data-tone={scene === "未知" ? undefined : "scene"}
                          >
                            {scene}
                          </span>
                        ))}
                    </div>
                  </td>
                  <td>
                    <span
                      className="eval-tag sets-level"
                      data-level={String(m.features.difficulty ?? "unknown")}
                    >
                      {describe(m, "difficulty")}
                    </span>
                  </td>
                  <td>
                    {m.goldAnswer && (
                      <div className="sets-answer" title={m.goldAnswer}>
                        {m.goldAnswer}
                      </div>
                    )}
                    <small>
                      <span
                        className="eval-tag"
                        data-tone={
                          m.status === "confirmed"
                            ? "A"
                            : goldState(m) === "review"
                              ? "B"
                              : undefined
                        }
                      >
                        {states[goldState(m)]}
                      </span>
                    </small>
                  </td>
                  <td>
                    <div className="sets-actions">
                      <UiButton variant="quiet" onClick={() => show(m)}>
                        {frozen ? "查看标注" : m.annotated ? "编辑标注" : "标注"}
                      </UiButton>
                      <UiButton
                        ref={m === focusRow ? goldButton : undefined}
                        variant="quiet"
                        onClick={() => open({ kind: "gold", row: m })}
                      >
                        金标准
                      </UiButton>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {panel === "release" ? (
        <ReleasePanel
          {...props}
          locate={() => {
            close();
            update({
              ...emptyFilters,
              status: "unconfirmed",
            });
          }}
        />
      ) : typeof panel === "object" ? (
        panel.kind === "gold" ? (
          <GoldEditor
            {...props}
            row={panel.row}
            reload={() => resume({ kind: "gold", memberId: panel.row.memberId, index })}
          />
        ) : (
          <MemberEdit
            {...props}
            row={panel.row}
            next={next ? () => resume({ kind: "edit", memberId: next.memberId }) : undefined}
          />
        )
      ) : panel ? (
        <SetConfig action={panel} {...props} />
      ) : null}
    </>
  );
}

export function Sets({
  client,
  id,
  view,
  version,
}: {
  client: SetClient;
  id?: string;
  view?: string;
  version?: string;
}) {
  const params = new URLSearchParams();
  if (id) params.set("setId", id);
  if (id && view === "gold") params.set("view", "gold");
  if (version) params.set("version", version);
  const [filters, update] = useState(emptyFilters);
  const [target, remember] = useState<ResumeTarget>();
  const { value, error, retry } = useRead<SetResponse>(
    client,
    "sets" + (params.size ? "?" + params : ""),
  );
  if (!value)
    return (
      <>
        <a href="#sets" className="sets-back">
          评测集
        </a>
        <Reading error={error} retry={retry} />
      </>
    );
  if (!id) return <Catalog client={client} sets={value.sets} reload={retry} />;
  const current = value.sets.find((s) => s.setId === id);
  // versions 只列冻结版。历史页仍需能回到当前草稿，复制时校验集合头修订。
  return value.detail && current ? (
    <Detail
      s={{
        ...value.detail,
        versions: [...new Set([current.version, ...value.detail.versions])],
        revision: current.revision,
      }}
      client={client}
      filters={filters}
      update={update}
      target={target}
      resume={(next) => {
        remember(next);
        retry();
      }}
      reload={() => {
        remember(undefined);
        retry();
      }}
    />
  ) : (
    <div className="eval-empty">
      该评测集版本不可用。<a href="#sets">返回评测集</a>
    </div>
  );
}
