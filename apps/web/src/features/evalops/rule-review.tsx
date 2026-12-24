import { useEffect, useRef, useState } from "react";
import { Button, Input, Select } from "antd";
import { Modal } from "./evalops-modal";
import { UiCodeBlock } from "@/components/ui/code-block";
import { useDocumentSession } from "@/components/shell/session-boundary";
import { calibrationCases, type Decision, type Criterion } from "@/contracts/evalops-scoring";
import { definitionDiff } from "@/contracts/evalops-policy";
import { calibrate } from "@/contracts/evalops-policy";
import type { StandardVersion } from "@/contracts/evalops-standards";
import { useStandardWrite } from "./client";
import { CriterionLabel, Verdict, type Ratings } from "./rule-trial";
import type { ActionProps } from "./rule-editor";

type Review = { current: StandardVersion; prior: StandardVersion[] };
export function Differences({ current, prior }: Review) {
  if (!prior.length) return null;
  const d = current.definition;
  return (
    <div className="rule-differences">
      {prior.map((v) => {
        const diff = definitionDiff(v.definition, d);
        const previous = v.definition.scoring;
        return (
          <div key={v.version}>
            <strong>
              与{v.version === current.baseVersion ? "来源" : "上一发布版"} v{v.version} 对比
            </strong>
            <p>{diff.changes.join("，") || "名称、目标和判法未变"}</p>
            {diff.anchorsChanged &&
              previous.kind === "rubric" &&
              d.scoring.kind === "rubric" &&
              d.scoring.criteria.map((criterion, i) =>
                criterion.levels.map(
                  (text, j) =>
                    previous.criteria[i]?.levels[j] !== text && (
                      <p key={criterion.id + j}>
                        {criterion.name} · {j} 档　{previous.criteria[i]?.levels[j]} → {text}
                      </p>
                    ),
                ),
              )}
          </div>
        );
      })}
    </div>
  );
}
function DisplayDecision({ decision }: { decision: Decision | null }) {
  if (!decision) return <>—</>;
  return (
    <>
      <Verdict decision={decision} /> {decision.score !== null && decision.score + " 分"}
      {decision.reasons.length > 0 && <small>{decision.reasons.join("，")}</small>}
    </>
  );
}
function Regrade({
  id,
  allowNA,
  criteria,
  ratings,
  onChange,
}: {
  id: string;
  allowNA: boolean;
  criteria: Criterion[];
  ratings: Ratings;
  onChange: (v: Ratings) => void;
}) {
  const [caseId, index] = id.split("/");
  const example = calibrationCases.find((c) => c.id === caseId);
  const title = example?.title ?? (index === "0" ? "全部满足" : "部分或全部未满足");
  const observed = { ...example?.trials[Number(index)]?.observed };
  delete observed.ratings;
  return (
    <div className="rule-regrade">
      <strong>{title}</strong>
      {typeof observed.answer === "string" && (
        <p className="rule-answer">示例回答　{observed.answer}</p>
      )}
      {example && (
        <details>
          <summary>查看样例输入</summary>
          <UiCodeBlock
            title="样例与观察值"
            code={JSON.stringify({ expected: example?.gold.expected, observed }, null, 2)}
            language="JSON"
          />
        </details>
      )}
      {criteria.map((k) => (
        <label key={k.id}>
          <CriterionLabel criterion={k} />
          <Select
            aria-label={title + " · " + k.name}
            data-trial={id}
            data-rating={k.id}
            value={ratings[k.id] ?? undefined}
            placeholder="请选择档位"
            options={[
              ...(allowNA ? [{ value: "N/A", label: "N/A 不适用" }] : []),
              ...k.levels.map((desc, i) => ({ value: i, label: `${i} 档 · ${desc}` })),
            ]}
            onChange={(value) => {
              const next = { ...ratings };
              if (value === undefined) delete next[k.id];
              else next[k.id] = value === "N/A" ? "N/A" : Number(value);
              onChange(next);
            }}
          />
        </label>
      ))}
    </div>
  );
}

const levels = {
  initial: "首次发布",
  none: "内容重复",
  patch: "补丁版本",
  minor: "次版本",
  major: "主版本",
};
export function RuleReview({
  client,
  route,
  current,
  prior,
  close,
  reload,
  saved,
  retire,
}: ActionProps & Review & { retire: boolean }) {
  const d = current.definition;
  const [ratings, setRatings] = useState<Record<string, Ratings>>({});
  const [reason, setReason] = useState("");
  const session = useDocumentSession();
  const dirty = !!reason || !!Object.keys(ratings).length;
  useEffect(() => {
    session.setDirty(dirty);
    return () => session.setDirty(false);
  }, [dirty, session]);
  const write = useStandardWrite(client, route);
  const cancel = useRef<HTMLButtonElement>(null);
  const latest = prior[0]?.definition ?? null;
  const diff = definitionDiff(latest, d);
  const report = retire ? null : calibrate(d, latest, ratings);
  const required = report?.rows.filter((r) => r.needsRating) ?? [];
  const blocked = retire ? !reason.trim() : !!report?.errors.length || diff.level === "none";
  const target = {
    standardId: current.standardId,
    version: current.version,
    expectedRevision: current.revision,
  };
  function confirm() {
    if (blocked || write.busy) return;
    void write.run(
      retire
        ? { ...target, action: "retire", reason: reason.trim() }
        : { ...target, action: "publish", ...(required.length ? { ratingsByTrial: ratings } : {}) },
      saved,
    );
  }
  function exit(next: () => void) {
    if (!write.busy && (!dirty || window.confirm("放弃未提交的修改？"))) next();
  }
  return (
    <Modal
      open
      title={retire ? "退役版本" : "发布版本"}
      onClose={() => exit(close)}
      busy={write.busy}
      placement="right"
      initialFocus={cancel}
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
          <Button type="text" ref={cancel} disabled={write.busy} onClick={() => exit(close)}>
            取消
          </Button>
          <Button
            type="primary"
            danger={retire}
            onClick={confirm}
            loading={write.busy}
            disabled={blocked}
          >
            {retire ? "确认退役" : "确认发布"}
          </Button>
        </>
      }
    >
      <div className="eval-drawer rule-review">
        <strong>
          {d.name} · v{current.version}
        </strong>
        {retire ? (
          <>
            <p>退役后新任务无法选择此版本，历史引用仍可查阅。此操作无法撤销。</p>
            <label>
              退役原因
              <Input.TextArea
                id="r-reason"
                required
                value={reason}
                maxLength={500}
                disabled={write.busy}
                onChange={(event) => setReason(event.target.value)}
                placeholder="请说明不再使用此版本的原因"
              />
            </label>
          </>
        ) : (
          <>
            <p>
              {levels[diff.level]} · {diff.semver} · 通过线 {d.scoring.pass_score} 分
            </p>
            <p>变更说明　{d.change_note}</p>
            <Differences current={current} prior={prior} />
            {diff.level === "none" ? (
              <div role="alert" className="rule-error">
                与最新发布的 v{prior[0].version} 内容相同。请修改标准名称、检查目标或计分规则。
              </div>
            ) : (
              <>
                {required.length > 0 && d.scoring.kind === "rubric" && (
                  <fieldset disabled={write.busy}>
                    <h3>按新档位重新评分</h3>
                    <p>请逐项复核以下样例。两版档位相同时共用本次定档，关闭后清除试评数据。</p>
                    {required.map(
                      (row) =>
                        d.scoring.kind === "rubric" && (
                          <Regrade
                            key={row.id}
                            id={row.id}
                            allowNA={!!d.scoring.not_applicable}
                            criteria={d.scoring.criteria}
                            ratings={ratings[row.id] ?? {}}
                            onChange={(value) => setRatings({ ...ratings, [row.id]: value })}
                          />
                        ),
                    )}
                  </fieldset>
                )}
                <h3>样例校准</h3>
                <div className="rule-table">
                  <table className="rule-comparison" aria-label="发布前样例校准">
                    <thead>
                      <tr>
                        <th>样例</th>
                        <th>{prior.length ? "上一版 v" + prior[0].version : "上一版"}</th>
                        <th>草稿 v{current.version}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report?.rows.map((row) => (
                        <tr key={row.id}>
                          <td>{row.label}</td>
                          <td>
                            <DisplayDecision decision={row.before} />
                          </td>
                          <td>
                            <DisplayDecision decision={row.after} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {report?.errors.length ? (
                  <div role="alert" className="rule-error">
                    {report.errors.join(" ")}
                  </div>
                ) : (
                  <p>请确认差异和校准结果。发布后此版本只读，历史任务仍引用原版本。</p>
                )}
              </>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
