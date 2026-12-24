import { canBind, requirements, type Definition } from "./evalops-policy";
import type { StandardMethod } from "./evalops-scoring";

export function canRunStandard(
  definition: Definition,
  method: string,
  version: number,
): method is StandardMethod {
  if (!canBind(definition, method, version)) return false;
  const expected = method === "run_search" || method === "run_answer" ? "llm_judge" : "rule";
  return requirements(definition, method).mode === expected;
}
