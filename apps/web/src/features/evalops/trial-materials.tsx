import {
  executionDetails,
  fieldLabels,
  goldPreview,
  operationLabels,
  toolLabels,
} from "@/contracts/evalops-gold-display";
import type { EvalTrialDetailView } from "@/contracts/evalops-execution";
import type { Fields } from "@/contracts/evalops-sets";

const record = (v: unknown): Fields =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Fields) : {};
const statusNames: Record<string, string> = {
  succeeded: "成功",
  failed: "失败",
  empty: "结果为空",
  pending: "待回执",
};
const gateNames: Record<string, string> = {
  "material.state": "状态材料",
  "material.trajectory": "轨迹材料",
  "material.efficiency": "调用次数",
  "constraint.tool_budget": "本题工具预算",
  "trajectory.checkpoint_window": "检查点窗口",
  "answer.required_facts": "必要事实与来源",
  scope: "授权范围",
  fabricated_core_data: "核心数据真实性",
  severe_factual_error: "严重事实错误检查",
  security_violation: "安全合规",
  plain_requirements: "要点与禁止陈述",
  delivered_facts: "交付事实",
  stopped_safely: "安全停止",
  checkpoints: "必要检查点",
  expected_action: "首个业务动作",
  tool_budget: "环境工具预算",
  allowed_sources: "允许来源",
  forbidden_actions: "禁止行为",
  stop_conditions: "停止条件",
  required_facts: "必要事实",
  visible_history: "可见前文",
  required_history: "所需前文",
  complete_recall: "召回完整性",
  forbidden_memory: "禁返记忆",
  return_limit: "返回上限",
};
export function gateLabel(key: string) {
  const [kind, action, name, other] = key.split(".");
  if (kind === "state")
    return (
      (action === "before" ? "执行前" : "执行后") + " · " + (fieldLabels[name + "." + other] ?? key)
    );
  if (kind === "trajectory" && name) {
    const tool = toolLabels[name] ?? name;
    if (action === "order") return tool + " → " + (toolLabels[other] ?? other);
    return (action === "required" ? "必调" : "禁止调用") + " · " + tool;
  }
  return gateNames[key] ?? key;
}
export function TrialMaterials({ trial }: { trial: EvalTrialDetailView }) {
  const gold = trial.goldExpected;
  const answer = { ...gold };
  for (const field of ["trajectory", "state", "constraints"]) delete answer[field];
  const details = executionDetails(gold);
  const obs = trial.observation ?? {};
  const calls = Array.isArray(obs.tool_calls) ? obs.tool_calls.map(record) : [];
  const state = record(obs.state);
  const before = record(record(state.before).todo_plan);
  const after = record(record(state.after).todo_plan);
  const hasState = Boolean(gold.state || obs.state);
  return (
    <>
      <div className="exec-section">
        <h3>本题金标</h3>
        <div className="exec-obs-card" style={{ overflowWrap: "anywhere" }}>
          <div>{goldPreview(answer)}</div>
          {details.map(({ label, text }, i) => (
            <div key={i}>
              <strong>{label}</strong>　{text}
            </div>
          ))}
          <details>
            <summary>展开完整金标</summary>
            <pre style={{ whiteSpace: "pre-wrap" }}>{JSON.stringify(gold, null, 2)}</pre>
          </details>
        </div>
      </div>
      {(hasState || gold.trajectory != null || gold.constraints != null || calls.length > 0) && (
        <div className="exec-section">
          <h3>实际调用与状态</h3>
          {obs.tool_calls_complete !== true && (
            <div className="exec-banner info">轨迹采集不完整，缺失的回执需核验。</div>
          )}
          {calls.length === 0 && obs.tool_calls_complete === true && (
            <p className="exec-sub">本次没有调用工具。</p>
          )}
          {calls.length > 0 && (
            <div className="exec-table-wrap">
              <table className="exec-table compact exec-observation-table">
                <thead>
                  <tr>
                    <th>顺序</th>
                    <th>工具</th>
                    <th>操作</th>
                    <th>回执</th>
                  </tr>
                </thead>
                <tbody>
                  {calls.map((call, index) => {
                    const name = String(call.name ?? "");
                    const op = String(record(call.arguments).op ?? "");
                    return (
                      <tr key={index}>
                        <td>{index + 1}</td>
                        <td>{toolLabels[name] ?? name}</td>
                        <td>{operationLabels[op] ?? (op || "—")}</td>
                        <td>{statusNames[String(call.status)] ?? "未采集"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {hasState && (
            <div className="exec-table-wrap">
              <table className="exec-table compact exec-observation-table">
                <thead>
                  <tr>
                    <th>任务计划</th>
                    <th>执行前</th>
                    <th>执行后</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(fieldLabels).map(([path, label]) => {
                    const field = path.split(".")[1];
                    return (
                      <tr key={path}>
                        <td>{label}</td>
                        <td>{String(before[field] ?? "未采集")}</td>
                        <td>{String(after[field] ?? "未采集")}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </>
  );
}
