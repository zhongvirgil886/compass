import type {
  EvalMetric,
  EvalSampleStrategy,
  EvalTargetConfig,
} from "@/contracts/evalops-execution";
import type { StandardMethod } from "@/contracts/evalops-scoring";

export const routeNames = {
  jev_with_flash: "JEV + Flash 兜底",
  jev_only: "仅 JEV",
  flash_only: "仅生成模型",
};
export const samplingNames = {
  full: "全量",
  stratified_cap: "分层限量",
  explicit_ids: "指定题号",
};
export const metricLabels: Record<EvalMetric, string> = {
  pass_rate: "通过率",
  mean_score: "平均分",
  pass_at_k: "Pass@K",
  pass_pow_k: "Pass^K",
};
export const metricDescriptions: Record<EvalMetric, string> = {
  pass_rate: "通过试次占已判试次的比例",
  mean_score: "有效试次得分的平均值",
  pass_at_k: "至少通过一次的题目占比",
  pass_pow_k: "每次都通过的题目占比",
};
export const singleMetrics: EvalMetric[] = ["pass_rate", "mean_score"];
export const kMetrics: EvalMetric[] = ["pass_at_k", "pass_pow_k"];

export function targetSummary(method: StandardMethod, target: EvalTargetConfig) {
  if (method === "route_intent") {
    if (target.e01_mode === "flash_only") {
      const model = target.provider_id ? target.model_label || "指定模型" : "平台默认（Flash）";
      return routeNames.flash_only + " · " + model;
    }
    return routeNames[target.e01_mode ?? "jev_with_flash"];
  }
  if (method === "search_memory")
    return target.memory_top_k ? "检索 Top K " + target.memory_top_k : "按题设检索";
  const prompt =
    target.prompt_label ||
    (target.prompt_snapshot_no ? "快照 #" + target.prompt_snapshot_no : "当前快照");
  return [target.model_label, prompt].filter(Boolean).join(" · ");
}

export function sampleSummary(binding: {
  partition: string;
  sampleStrategy?: EvalSampleStrategy;
  sampleCap?: number | null;
  sampleSeed?: string | null;
  repeatCount?: number;
}) {
  const sampling =
    binding.sampleStrategy === "stratified_cap"
      ? "分层上限 " + binding.sampleCap + " 题 · 种子 " + binding.sampleSeed
      : samplingNames[binding.sampleStrategy ?? "full"];
  return [
    binding.partition === "test" ? "测试集" : "验证集",
    sampling,
    "每题 " + binding.repeatCount + " 次",
  ].join(" · ");
}
