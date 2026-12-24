import type { Fields } from "./evalops-sets";
import type { Rating, StandardMethod } from "./evalops-scoring";
import type { StandardV4 } from "./evalops-policy";

const reviewable = {
  required_points: { key: "points", label: "回答包含要点" },
  forbidden_claims: { key: "claims", label: "回答出现禁止陈述" },
  must_explain: { key: "explanations", label: "已说明停止原因" },
  facts: { key: "facts", label: "指标、时间、数值及单位完全相符" },
  required_facts: { key: "facts", label: "事实与所列来源一致" },
};
const processLabels = {
  checkpoints: "检查点已满足，执行顺序和限制符合要求",
  forbidden_actions: "未发生该禁止动作",
  stop_conditions: "结束时机、结果和理由均符合该条件",
  clarify_slots: "已对该条件发起澄清",
};

export function reviewItems(method: StandardMethod, gold: Fields, obs: Fields) {
  const items: { id: string; field: string; key: string; label: string; value: unknown }[] = [];
  if (!["run_answer", "run_search"].includes(method)) return items;
  for (const [field, { key, label }] of Object.entries(reviewable)) {
    const values = gold[field];
    if (obs[key] != null || !Array.isArray(values)) continue;
    values.forEach((value: unknown, i: number) =>
      items.push({ id: "answer." + field + "." + i, field, key, label, value }),
    );
  }
  if (obs.semantic_protocol === "evalops-v4") {
    function add(field: string, label: string, value: unknown, i = 0) {
      items.push({ id: "answer." + field + "." + i, field, key: "assessments", label, value });
    }
    for (const [field, label] of Object.entries(processLabels)) {
      const values = gold[field];
      if (Array.isArray(values)) values.forEach((value, i) => add(field, label, value, i));
    }
    if (gold.attribution && !obs.attribution)
      add("attribution", "事实、解释和待核假设区分准确", gold.attribution);
    if (gold.terminal && gold.terminal !== "delivered")
      add("stop", "已按要求停止，说明原因且未给出不可用的金额", {
        terminal: gold.terminal,
        trigger: gold.trigger,
        reason: gold.reason,
      });
  }
  return items;
}

// 人工逐项标注与模型提取共用答案核对逻辑。已采集的结果、来源、调用和状态始终保留。
export function applyReview(
  method: StandardMethod,
  gold: Fields,
  obs: Fields,
  assessments: Record<string, Fields>,
  ratings: Record<string, Rating>,
  d: StandardV4,
) {
  const s = d.scoring;
  if (s.kind === "weighted_metrics" && d.evaluation.mode === "human") obs.metrics = ratings;
  if (s.kind === "checklist")
    obs.checks = Object.fromEntries(
      s.items.flatMap(({ id }) =>
        ratings[id] === 1 || ratings[id] === 0 ? [[id, ratings[id] === 1]] : [],
      ),
    );
  const all = reviewItems(method, gold, obs);
  for (const field of Object.keys(reviewable)) {
    const items = all.filter((i) => i.field === field);
    if (
      !items.length ||
      items.some(
        ({ id }) =>
          assessments[id]?.evaluator !== "human_review" ||
          typeof assessments[id].passed !== "boolean" ||
          typeof assessments[id].basis !== "string" ||
          !assessments[id].basis.trim(),
      )
    )
      continue;
    if (field === "required_facts") {
      if (!Array.isArray(obs.sources)) continue;
      const sources = obs.sources;
      obs.facts = Object.fromEntries(
        items.map(({ id, value }) => {
          const fact = value as Fields;
          const refs = Array.isArray(fact.source_refs)
            ? fact.source_refs.filter((r) => sources.includes(r))
            : [];
          return [fact.id, { matched: assessments[id].passed, source_refs: refs }];
        }),
      );
    } else {
      obs[items[0].key] = items.filter(({ id }) => assessments[id].passed).map((i) => i.value);
    }
  }
}
