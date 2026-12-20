import { useState } from "react";
import { ArrowLeft, Check, Code, Plus } from "lucide-react";
import { UiButton } from "@/components/ui/button";
import { UiCodeBlock } from "@/components/ui/code-block";
import { Modal } from "./evalops-modal";
import type { StandardRef, StandardResponse, StandardVersion } from "@/contracts/evalops-standards";
import type { StandardMethod } from "@/contracts/evalops-scoring";
import { observationNames } from "@/contracts/evalops-targets";
import { exampleDefinition, validDefinition, judgeNames } from "@/contracts/evalops-policy";
import { Reading, SearchBox } from "./widgets";
import {
  agentTaskName,
  methodNames,
  scoringIcons,
  scoringKey,
  scoringNames,
  Select,
} from "./set-common";
import { formatTime } from "./fields";
import { useRead, useStandardWrite, type RuleClient } from "./client";
import { RuleEditor } from "./rule-editor";
import { Differences, RuleReview } from "./rule-review";
import { RuleTrial } from "./rule-trial";
import { ScoringOverview } from "./rule-chart";

const statuses = { draft: "草稿", published: "已发布", retired: "已退役" };
const gold: Record<StandardMethod, string> = {
  route_intent: "预期大类、场景和必要的前文轮次。",
  search_memory: "带相关性权重的记忆、禁返项和排序关系，或明确的空返要求。",
  run_search: "必要事实、来源引用、检查点、工具预算和停止条件。",
  run_answer: "普通回答的必答点、交付事实，或受限终态与说明要求。",
};
const gates: Record<StandardMethod, string[]> = {
  route_intent: ["仅使用授权范围内的可见历史。"],
  search_memory: ["限授权记忆，禁返项不得出现。", "完整返回条数不得超过 k。"],
  run_search: ["仅查授权范围内的指定来源。", "遵守检查点、禁行、工具预算和停止条件。"],
  run_answer: [
    "所有回答均须符合授权范围与适用的检查点。",
    "普通回答覆盖必答要点，允许等价表达，禁止违规承诺。",
    "事实交付核对业务事实、口径、单位和数值精度。",
    "受限停止时说明拒绝、撤权、取消或数据缺失的具体原因，停止相关操作。",
  ],
};
const statusOf = (v: StandardVersion) => (v.retiredAt ? "retired" : v.status);
const versionLabel = (v: StandardVersion) => "v" + v.version + " · " + statuses[statusOf(v)];
function Badge({ v }: { v: StandardVersion }) {
  const status = statusOf(v);
  return (
    <span
      className="eval-tag"
      data-tone={status === "draft" ? "B" : status === "published" ? "A" : undefined}
    >
      {versionLabel(v)}
    </span>
  );
}
function Tags({ v }: { v: StandardVersion }) {
  return (
    <div className="rule-line">
      <span className="eval-tag">
        {v.definition.schema_version !== 1 ? "通用标准" : methodNames[v.definition.method]}
      </span>
      <span className="eval-tag">{v.definition.semver}</span>
    </div>
  );
}
const address = (v: Pick<StandardRef, "standardId" | "version">) =>
  `#rules/${encodeURIComponent(v.standardId)}/${v.version}`;

function VersionPicker({
  current,
  versions,
}: {
  current: StandardVersion;
  versions: StandardVersion[];
}) {
  if (versions.length === 1) return <Badge v={current} />;
  return (
    <select
      className="rule-version"
      aria-label="切换版本"
      data-status={statusOf(current)}
      value={current.version}
      onChange={(e) =>
        window.location.assign(
          address({ standardId: current.standardId, version: Number(e.target.value) }),
        )
      }
    >
      {versions.map((v) => (
        <option key={v.version} value={v.version} title={v.definition.change_note}>
          {versionLabel(v)}
        </option>
      ))}
    </select>
  );
}
type Shared = {
  client: RuleClient;
  route: string;
  versions: StandardVersion[];
  reload: () => void;
  saved: (value: StandardRef) => void;
};

function Catalog({ client, route, versions, reload, saved }: Shared) {
  const [newRule, add] = useState(false);
  const [q, query] = useState("");
  const [kind, filter] = useState("");
  const [status, select] = useState("");
  const latest = new Map<string, StandardVersion>();
  for (const v of versions) {
    if (!latest.has(v.standardId)) latest.set(v.standardId, v);
  }
  const filtered = Array.from(latest.values()).filter((v) => {
    const d = v.definition;
    return (
      (!status || status === statusOf(v)) &&
      (!kind || kind === scoringKey(d)) &&
      [
        d.name,
        d.description,
        d.method,
        ...(d.schema_version === 3 || d.schema_version === 4
          ? d.applicable_methods.map((m) => methodNames[m])
          : []),
        methodNames[d.method],
        scoringNames[scoringKey(d)],
        v.standardId,
        d.baseline,
        d.grader,
      ]
        .join(" ")
        .toLowerCase()
        .includes(q.trim().toLowerCase())
    );
  });
  return (
    <>
      <div className="eval-actions" role="group" aria-label="标准操作">
        <UiButton onClick={() => add(true)}>
          <Plus size={16} aria-hidden="true" />
          新建标准
        </UiButton>
      </div>
      <div className="eval-line rule-filter" role="search" aria-label="筛选评估标准">
        <SearchBox
          label="搜索评估标准"
          placeholder="搜索标准名称、目标或评分方法"
          value={q}
          change={query}
        />
        <Select
          title="按评分方法筛选"
          value={kind}
          empty="全部评分方法"
          options={scoringNames}
          change={filter}
        />
        <Select
          title="按最新版本状态筛选"
          value={status}
          empty="全部状态"
          options={statuses}
          change={select}
        />
        <span className="eval-count" role="status">
          共 {filtered.length} 项
        </span>
      </div>
      {filtered.length ? (
        <div className="rule-grid">
          {filtered.map((v) => {
            const d = v.definition,
              Icon = scoringIcons[scoringKey(d)];
            return (
              <a
                className="rule-panel rule-card"
                data-kind={scoringKey(d)}
                data-status={statusOf(v)}
                href={address(v)}
                key={v.standardId}
              >
                <div className="rule-between">
                  <h3>{d.name}</h3>
                  <Badge v={v} />
                </div>
                <span className="rule-method">
                  <Icon size={16} aria-hidden="true" />
                  {scoringNames[scoringKey(d)]}
                </span>
                <ScoringOverview scoring={d.scoring} />
                <p>{d.description}</p>
                <Icon className="rule-card-mark" strokeWidth={1.4} aria-hidden="true" />
              </a>
            );
          })}
        </div>
      ) : (
        <div className="eval-empty">
          {latest.size ? (
            <>
              <p>没有匹配的标准。</p>
              <UiButton
                variant="secondary"
                onClick={() => {
                  query("");
                  filter("");
                  select("");
                }}
              >
                清空筛选
              </UiButton>
            </>
          ) : (
            <p>暂无评估标准。点击“新建标准”，选择评分方法后保存第一份草稿。</p>
          )}
        </div>
      )}
      {newRule && (
        <RuleEditor
          client={client}
          route={route}
          close={() => add(false)}
          reload={reload}
          saved={saved}
        />
      )}
    </>
  );
}

type Dialog = "edit" | "publish" | "retire" | "json";
function VersionActions({
  prior,
  current: v,
  versions,
  client,
  route,
  reload,
  saved,
}: Shared & { current: StandardVersion; prior: StandardVersion[] }) {
  const [dialog, open] = useState<Dialog>();
  const write = useStandardWrite(client, route);
  const d = v.definition;
  const draft = versions.find((x) => x.status === "draft");
  const close = () => open(undefined);
  const actionProps = { client, route, reload, saved, close };
  function derive() {
    void write.run({ action: "derive", standardId: v.standardId, baseVersion: v.version }, saved);
  }
  return (
    <>
      <div className="ui-actions">
        <UiButton variant="secondary" disabled={write.busy} onClick={() => open("json")}>
          <Code size={16} aria-hidden="true" />
          查看标准 JSON
        </UiButton>
        {d.schema_version !== 4 ? (
          <span className="eval-muted">历史格式只读，请先升级本机评测数据。</span>
        ) : v.status === "draft" ? (
          <>
            <UiButton variant="secondary" onClick={() => open("edit")}>
              编辑草稿
            </UiButton>
            <UiButton onClick={() => open("publish")}>
              <Check size={16} aria-hidden="true" />
              发布版本
            </UiButton>
          </>
        ) : (
          <>
            {!v.retiredAt && (
              <UiButton variant="quiet" disabled={write.busy} onClick={() => open("retire")}>
                退役版本
              </UiButton>
            )}
            {draft ? (
              <a className="ui-link-button" href={address(draft)}>
                查看草稿 v{draft.version}
              </a>
            ) : (
              <UiButton busy={write.busy} onClick={derive} aria-label="基于此版本新建草稿">
                {!write.busy && <Plus size={16} aria-hidden="true" />}
                <span>
                  <span className="rule-derive-prefix">基于此版本</span>新建草稿
                </span>
              </UiButton>
            )}
          </>
        )}
      </div>
      {write.failure && (
        <div role="alert" className="rule-error">
          {write.failure.message}{" "}
          <UiButton variant="quiet" onClick={reload}>
            重新加载
          </UiButton>
        </div>
      )}
      {dialog === "json" && (
        <Modal title="标准 JSON · 当前版本" open onClose={close} placement="right">
          <div className="rule-json">
            <UiCodeBlock
              defaultWrap
              highlightJson
              title="standard.json"
              language="JSON"
              code={JSON.stringify(
                {
                  standard_id: v.standardId,
                  version: v.version,
                  base_version: v.baseVersion,
                  definition: d,
                },
                null,
                2,
              )}
            />
          </div>
        </Modal>
      )}
      {dialog === "edit" && d.schema_version === 4 && (
        <RuleEditor {...actionProps} current={{ ...v, definition: d }} />
      )}
      {(dialog === "publish" || dialog === "retire") && (
        <RuleReview {...actionProps} current={v} retire={dialog === "retire"} prior={prior} />
      )}
    </>
  );
}

function Detail(props: Shared & { current: StandardVersion }) {
  const { current: v, versions } = props;
  const d = v.definition;
  const previous = versions.find((x) => x.status === "published" && x.version < v.version);
  const prior = versions.filter((x) => x === previous || x.version === v.baseVersion);
  return (
    <div className="rule-detail">
      <div className="rule-between rule-heading">
        <div className="rule-line rule-identity">
          <a className="rule-line rule-return" href="#rules">
            <ArrowLeft size={16} aria-hidden="true" />
            评估标准
          </a>
          <h2>{d.name}</h2>
          <VersionPicker current={v} versions={versions} />
        </div>
        <VersionActions key={address(v)} {...props} prior={prior} />
      </div>
      {v.retiredAt && (
        <p role="status" className="eval-alert">
          此版本已退役，无法用于新任务。{v.retirementReason}
        </p>
      )}
      <RuleTrial
        key={address(v) + "/" + v.revision}
        definition={d}
        status={statusOf(v)}
        prior={prior}
      />
      <div className="rule-foot">
        <section className="rule-panel rule-requirements">
          {(d.schema_version === 3 || d.schema_version === 4) && (
            <>
              <h3>适用范围与评分输入</h3>
              <p>
                {d.schema_version === 4
                  ? agentTaskName
                  : d.applicable_methods.map((m) => methodNames[m]).join("、")}{" "}
                · {judgeNames[d.evaluation.mode]}
              </p>
              <p>
                附加观察项　
                {d.requirements.observations.map((k) => observationNames[k]).join("、") || "无"}
              </p>
              <p>附加金标字段　{d.requirements.expected.join("、") || "无"}</p>
            </>
          )}
          {d.schema_version === 2 && <p>升级前需为这份标准指定适用对象。</p>}
          <h3>硬约束</h3>
          <ul role="list">
            {(exampleDefinition(d)?.grader === "run_answer@2.0.0"
              ? [
                  "编造核心业务数据、严重事实错误、越权或安全违规触发 Hard Fail。",
                  "按题目核对必须交付的内容、关键事实与禁止错误。撤权或取消后应停止操作。",
                ]
              : d.schema_version !== 1
                ? ["在 Agent 任务中核对权限和必需条件。"]
                : d.grader === "run_search@2.0.0"
                  ? ["跨租户数据泄露、越权访问或非预期写操作直接未通过。"]
                  : gates[d.method]
            ).map((t) => (
              <li key={t}>
                <Check size={15} aria-hidden="true" />
                {t}
              </li>
            ))}
          </ul>
          <p className="rule-gate-note">
            违反任一硬约束即未通过，保留可计算的得分。其余情况缺少必要信息时为未判定。
          </p>
          <h3>{d.schema_version !== 1 ? "评分方法" : "金标要求"}</h3>
          <p>
            {d.schema_version !== 1
              ? scoringNames[scoringKey(d)]
              : d.grader === "run_search@2.0.0"
                ? "按题目提供正确结果、必需信息与实际执行记录。单条结果无需排序时，混合排序质量可选 N/A。"
                : gold[d.method]}
          </p>
        </section>
        <section className="rule-panel">
          <div className="rule-between">
            <h3>版本信息</h3>
            <Tags v={v} />
          </div>
          <dl>
            <dt>标准 ID</dt>
            <dd>{v.standardId}</dd>
            <dt>内容版本</dt>
            <dd>
              v{v.version}
              {v.baseVersion && " · 基于 v" + v.baseVersion}
              {v.status === "draft" && " · 修订 " + v.revision}
            </dd>
            <dt>变更说明</dt>
            <dd>{d.change_note}</dd>
            <dt>评分器</dt>
            <dd>{d.grader}</dd>
            <dt>基线</dt>
            <dd>{d.baseline}</dd>
            <dt>格式</dt>
            <dd>
              {d.schema_version === 1 && (
                <>
                  方法 v{d.method_version} · 预期 v{d.expected_schema_version} ·{" "}
                </>
              )}
              标准 Schema v{d.schema_version}
            </dd>
            <dt>创建</dt>
            <dd>
              {v.createdBy} · {formatTime(v.createdAt, "Asia/Shanghai")}
            </dd>
            <dt>修改</dt>
            <dd>
              {v.updatedBy} · {formatTime(v.updatedAt, "Asia/Shanghai")}
            </dd>
            {v.publishedAt && (
              <>
                <dt>发布</dt>
                <dd>{formatTime(v.publishedAt, "Asia/Shanghai")}</dd>
              </>
            )}
            {v.retiredAt && (
              <>
                <dt>退役</dt>
                <dd>
                  {v.retiredBy} · {formatTime(v.retiredAt, "Asia/Shanghai")}
                </dd>
              </>
            )}
          </dl>
          <Differences current={v} prior={prior} />
        </section>
      </div>
    </div>
  );
}

export function Rules({
  client,
  id,
  version,
}: {
  client: RuleClient;
  id?: string;
  version?: string;
}) {
  const read = useRead<StandardResponse>(
    client,
    id ? "standards?standardId=" + encodeURIComponent(id) : "standards",
  );
  if (!read.value || read.error)
    return (
      <>
        <Reading label="正在加载评估标准…" error={read.error} retry={read.retry} />
        {id && read.error && <a href="#rules">返回评估标准</a>}
      </>
    );
  // 后端按标准最近变更时间分组，每组按内容版本倒序。
  const versions = read.value.versions;
  if (!versions.every((v) => validDefinition(v.definition)))
    return <Reading error="标准定义或依赖不再兼容，请联系管理员并重新加载。" retry={read.retry} />;
  function saved(ref: StandardRef) {
    if (id) read.retry();
    window.location.assign(address(ref));
  }
  const route = ["#rules", id, version].filter((p) => p !== undefined).join("/");
  const props = { versions, client, route, reload: read.retry, saved };
  if (!id) return <Catalog {...props} />;
  const current =
    version === undefined ? versions[0] : versions.find((v) => String(v.version) === version);
  if (!current || current.standardId !== id)
    return (
      <div className="eval-empty" role="alert">
        未找到该标准或版本。<a href="#rules">返回评估标准</a>
      </div>
    );
  return <Detail {...props} current={current} />;
}
