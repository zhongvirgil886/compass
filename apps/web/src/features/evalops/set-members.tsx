import { useState } from "react";
import { Checkbox, Input } from "antd";
import { UiButton } from "@/components/ui/button";
import { valueSets, type ValueSet } from "@/contracts/evalops-values";
import {
  turnDistribution,
  turnLabel,
  type SetMember,
  type SetDetail,
  type Fields,
} from "@/contracts/evalops-sets";
import type { SetClient } from "./client";
import { TurnChart } from "./turn-chart";
import { MetricFields, extraLabels, extraValues, prepareLabels } from "./set-metrics";
import {
  Select,
  SetDialog,
  useSetWrite,
  groupNames,
  setTarget,
  Question,
  codes,
  describe,
} from "./set-common";

type Props = { s: SetDetail; client: SetClient; reload: () => void; close: () => void };
const singles = {
  scenes: "业务场景",
  difficulty: "任务难度",
  domain: "业务域",
  memory_dependency: "记忆依赖",
  context_dependency: "上下文依赖",
  tool_dependency: "工具依赖",
  skill_dependency: "技能依赖",
} as const;
const multis = {
  environment: "环境条件",
  risk: "风险标签",
  subsystems: "子系统",
  outputs: "期望产物",
} as const;
const names = { ...singles, ...multis, ...extraLabels, history_turns: "历史对话轮数" };
const entries = <T extends Record<string, string>>(o: T) =>
  Object.entries(o) as [keyof T & ValueSet, string][];
const options = (key: ValueSet) =>
  Object.fromEntries(valueSets[key].map((v) => [v.value, v.label]));
function valuesFor(m: SetMember, key: string) {
  if (key === "history_turns") return [turnLabel(m.features.history_turns)];
  if (key === "primary") return describe(m, "scenes").split("、").slice(0, 1);
  return key in extraLabels ? extraValues(m, key) : describe(m, key as ValueSet).split("、");
}
function distribution(rows: SetMember[], key: string) {
  if (key === "history_turns") return turnDistribution(rows);
  const counts = new Map<string, number>();
  for (const m of rows)
    for (const v of new Set(valuesFor(m, key))) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts].sort(([, a], [, b]) => b - a);
}
function DifficultyChart({
  buckets,
  total,
  choice,
  choose,
}: {
  buckets: [string, number][];
  total: number;
  choice?: string;
  choose?: (v: string) => void;
}) {
  const Legend = choose ? "button" : "div";
  const labels = buckets.toSorted(([a], [b]) => a.localeCompare(b));
  return (
    <div className="sets-ring">
      <svg viewBox="0 0 100 100" aria-hidden="true">
        {labels.map(([name, count], index) => {
          const offset = (labels.slice(0, index).reduce((n, [, v]) => n + v, 0) * 100) / total;
          const size = (count * 100) / total;
          return (
            <circle
              key={name}
              cx="50"
              cy="50"
              r="40"
              pathLength="100"
              fill="none"
              strokeWidth="14"
              data-level={name.split(" ")[0]}
              transform="rotate(-90 50 50)"
              strokeDasharray={
                String(size - (labels.length > 1 ? Math.min(size / 4, 0.7) : 0)) + " 100"
              }
              strokeDashoffset={-offset}
              onClick={choose ? () => choose(name) : undefined}
            />
          );
        })}
        <text x="50" y="54" textAnchor="middle">
          {total} 条
        </text>
      </svg>
      <div>
        {labels.map(([name, count]) => (
          <Legend
            className="sets-legend"
            key={name}
            type={choose ? "button" : undefined}
            aria-pressed={choose ? choice === name : undefined}
            onClick={choose ? () => choose(name) : undefined}
          >
            <i data-level={name.split(" ")[0]} />
            {name}
            <strong>{count}</strong>
            {!choose && <small>{Math.round((count * 100) / total)}%</small>}
          </Legend>
        ))}
      </div>
    </div>
  );
}
const dimensions = { ...names, matrix: "主场景 × 核心子系统" };

function DistributionBars({
  total,
  buckets,
  selected,
  choose,
}: {
  total: number;
  buckets: [string, number][];
  selected?: string;
  choose?: (label: string) => void;
}) {
  const Bar = choose ? "button" : "div";
  return (
    <div className="sets-bars">
      {!total && <small>暂无样本可统计</small>}
      {buckets.map(([label, count]) => (
        <Bar
          type={choose ? "button" : undefined}
          key={label}
          aria-pressed={choose ? selected === label : undefined}
          className="eval-bucket"
          onClick={choose ? () => choose(label) : undefined}
        >
          <span>{label}</span>
          <strong>{count}</strong>
          <small>{Math.round((count * 100) / total)}%</small>
          <span className="eval-bar">
            <i style={{ width: (count * 100) / total + "%" }} />
          </span>
        </Bar>
      ))}
    </div>
  );
}

function OverviewBars({
  total,
  dimension,
  buckets,
  selected,
  choose,
}: {
  total: number;
  dimension: "scenes" | "risk";
  buckets: [string, number][];
  selected?: string;
  choose?: (label: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <section aria-label={names[dimension]}>
      <div className="sets-row">
        <h4>{names[dimension]}</h4>
        {buckets.length > 4 && (
          <UiButton variant="quiet" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? "收起" : "全部 " + buckets.length + " 项"}
          </UiButton>
        )}
      </div>
      <DistributionBars
        total={total}
        buckets={expanded ? buckets : buckets.slice(0, 4)}
        selected={selected}
        choose={choose}
      />
    </section>
  );
}

export function SetDistribution({ rows }: { rows: SetMember[] }) {
  const [key, select] = useState<keyof typeof dimensions>("domain");
  return (
    <>
      {rows.length ? (
        <>
          <div className="sets-charts sets-overview-charts">
            <OverviewBars
              total={rows.length}
              dimension="scenes"
              buckets={distribution(rows, "scenes")}
            />
            <section aria-label="任务难度">
              <div className="sets-row">
                <h4>任务难度</h4>
              </div>
              <DifficultyChart buckets={distribution(rows, "difficulty")} total={rows.length} />
            </section>
            <OverviewBars
              total={rows.length}
              dimension="risk"
              buckets={distribution(rows, "risk")}
            />
          </div>
          <section className="sets-charts sets-turns" aria-label={names.history_turns}>
            <h4>{names.history_turns}</h4>
            <TurnChart total={rows.length} buckets={turnDistribution(rows)} />
          </section>
        </>
      ) : (
        <p className="eval-muted">当前筛选下暂无样本可统计</p>
      )}
      <details className="sets-analysis">
        <summary>更多特征与交叉分析</summary>
        <div className="sets-row">
          <strong>当前样本 · {rows.length} 条</strong>
          <Select
            title="分布维度"
            value={key}
            change={(v) => select(v as keyof typeof dimensions)}
            options={dimensions}
          />
        </div>
        {key === "matrix" ? (
          <div className="eval-table" tabIndex={0}>
            <table>
              <thead>
                <tr>
                  <th>主场景</th>
                  {valueSets.subsystems.map((v) => (
                    <th key={v.value}>{v.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {[...new Set(rows.map((m) => describe(m, "scenes").split("、")[0]))].map(
                  (scene) => (
                    <tr key={scene}>
                      <th>{scene}</th>
                      {valueSets.subsystems.map((v) => {
                        const n = rows.filter(
                          (m) =>
                            describe(m, "scenes").split("、")[0] === scene &&
                            codes(m.features, "subsystems").includes(v.value),
                        ).length;
                        return <td key={v.value}>{n}</td>;
                      })}
                    </tr>
                  ),
                )}
              </tbody>
            </table>
          </div>
        ) : key === "history_turns" ? (
          <TurnChart total={rows.length} buckets={turnDistribution(rows)} />
        ) : key === "difficulty" && rows.length ? (
          <DifficultyChart buckets={distribution(rows, "difficulty")} total={rows.length} />
        ) : (
          <DistributionBars total={rows.length} buckets={distribution(rows, key)} />
        )}
      </details>
    </>
  );
}

export function MemberEdit({
  client,
  s,
  row,
  close,
  reload,
  next,
}: Props & { row: SetMember; next?: () => void }) {
  const [values, set] = useState<Fields>({});
  const [note, explain] = useState(row.note ?? "");
  const write = useSetWrite(client);
  const frozen = s.status === "frozen";
  const command = { ...setTarget(s), memberId: row.memberId };
  const labels = { ...row.features, ...values };
  const [primary, ...secondary] = codes(labels, "scenes");
  function setScenes(main: string, extra: string[]) {
    set({
      ...values,
      scene: main || null,
      scenarios: main ? [...new Set([main, ...extra])] : null,
    });
  }
  function save(after: () => void) {
    const checked = prepareLabels(values, labels);
    if (checked.error) {
      write.setError(checked.error);
      const field = document.querySelector<HTMLElement>(
        '.sets-editor [aria-label="' + checked.field + '"]',
      );
      const details = field?.closest("details");
      if (details) details.open = true;
      field?.focus();
      return;
    }
    if (
      row.status === "confirmed" &&
      Object.keys(values).length &&
      !window.confirm("修改这些特征后，需要重新确认金标准。保存修改？")
    )
      return;
    void write.run(
      { ...command, action: "annotate", labels: checked.result, note: note.trim() },
      after,
    );
  }
  function remove() {
    if (window.confirm("从本集移除该成员？再次加入时需要重新制标。"))
      void write.run({ ...command, action: "remove" }, reload);
  }
  return (
    <SetDialog
      title={frozen ? "成员详情" : "标注特征"}
      write={write}
      close={close}
      reload={reload}
      dirty={Object.keys(values).length > 0 || note !== (row.note ?? "")}
      controls={
        !frozen && (
          <>
            <UiButton variant="secondary" disabled={s.count === 1 || write.busy} onClick={remove}>
              移除成员
            </UiButton>
            {next && (
              <UiButton variant="secondary" disabled={write.busy} onClick={() => save(next)}>
                保存并下一条
              </UiButton>
            )}
            <UiButton busy={write.busy} onClick={() => save(reload)}>
              {write.busy ? "保存中…" : "保存标注"}
            </UiButton>
          </>
        )
      }
    >
      <Question item={row} />
      <p className="eval-muted">
        {row.partition === "unassigned" ? "发布时自动分组" : groupNames[row.partition]} ·{" "}
        {row.familyId || row.caseId}
      </p>
      <details>
        <summary>{frozen ? "已冻结特征" : "当前特征与来源"}</summary>
        {Object.entries(names).map(([k, title]) => (
          <div key={k} className="sets-pair">
            <b>{title}</b>
            <span>{[...new Set(valuesFor(row, k))].join("、")}</span>
          </div>
        ))}
      </details>
      {frozen ? (
        <p>{note}</p>
      ) : (
        <>
          <h3>场景与难度</h3>
          <div className="sets-singles">
            {entries(singles).map(([k, label]) => {
              const name = k === "scenes" ? "主场景" : label;
              const field = k === "scenes" ? "scene" : k;
              const selected =
                field in values ? String(values[field] ?? "") : (codes(labels, k)[0] ?? "");
              return (
                <label key={k}>
                  {name}
                  <Select
                    title={name}
                    empty="未知"
                    options={options(k)}
                    value={selected}
                    change={(v) =>
                      k === "scenes"
                        ? setScenes(v, secondary)
                        : set({ ...values, [field]: v || null })
                    }
                  />
                </label>
              );
            })}
          </div>
          {primary && (
            <fieldset className="sets-checks">
              <legend>次场景（可多选）</legend>
              {valueSets.scenes
                .filter((v) => v.value !== primary)
                .map((v) => (
                  <label key={v.value}>
                    <Checkbox
                      checked={secondary.includes(v.value)}
                      onChange={(event) =>
                        setScenes(
                          primary,
                          event.target.checked
                            ? [...secondary, v.value]
                            : secondary.filter((x) => x !== v.value),
                        )
                      }
                    />
                    {v.label}
                  </label>
                ))}
            </fieldset>
          )}
          <MetricFields f={labels} patch={(patch) => set({ ...values, ...patch })} />
          <h3>能力与风险</h3>
          {entries(multis).map(([k, name]) => {
            const field = k === "outputs" ? "requested_outputs" : k;
            const active = codes(labels, field);
            return (
              <fieldset className="sets-checks" key={k}>
                <legend>{name}</legend>
                {k === "risk" && (
                  <>
                    <label>
                      <Checkbox
                        checked={Array.isArray(labels.risk) && !active.length}
                        onChange={(event) =>
                          set({ ...values, risk: event.target.checked ? [] : null })
                        }
                      />
                      无风险
                    </label>
                    <label>
                      <Checkbox
                        checked={labels.risk == null}
                        onChange={(event) =>
                          set({ ...values, risk: event.target.checked ? null : [] })
                        }
                      />
                      未知
                    </label>
                  </>
                )}
                {valueSets[k].map((v) => (
                  <label key={v.value}>
                    <Checkbox
                      checked={active.includes(v.value)}
                      onChange={(event) => {
                        const next = event.target.checked
                          ? k === "environment" && v.value === "normal"
                            ? ["normal"]
                            : [
                                ...active.filter((x) => k !== "environment" || x !== "normal"),
                                v.value,
                              ]
                          : active.filter((x) => x !== v.value);
                        set({ ...values, [field]: next });
                      }}
                    />
                    {v.label}
                  </label>
                ))}
              </fieldset>
            );
          })}
          <label>
            标注备注（选填）
            <Input.TextArea
              value={note}
              onChange={(event) => explain(event.target.value)}
              rows={2}
              maxLength={500}
            />
          </label>
        </>
      )}
    </SetDialog>
  );
}
