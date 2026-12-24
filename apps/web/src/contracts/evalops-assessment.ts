import { compatible, isV4Definition, type Definition } from "./evalops-policy";
import { gradeGenericOutput, type OutputField } from "./evalops-generic-grader";
import { deepEqual, readJsonPointer } from "./evalops-json-pointer";
import type { CalibrationCase, Check, Decision } from "./evalops-scoring";
import type { Fields } from "./evalops-sets";

type Assessment = Decision & {
  checks: Record<string, Check>;
  validity: "valid" | "invalid" | "unknown";
};
const record = (v: unknown): v is Fields => !!v && typeof v === "object" && !Array.isArray(v);

type ProcessStatus = "pass" | "fail" | "unknown";
type ProcessCheck = { status: ProcessStatus; reason: string };

function traceNames(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  return value.map((item) => {
    if (!record(item)) return "";
    for (const key of ["tool", "name", "action", "ref"]) {
      if (typeof item[key] === "string" && item[key].trim()) return item[key].trim();
    }
    return "";
  });
}

function genericProcessChecks(expected: Fields, observation: Fields) {
  const checks: Record<string, ProcessCheck> = {};
  const traceRules = Array.isArray(expected.trajectory) ? expected.trajectory : [];
  if (traceRules.length) {
    const names = traceNames(observation.trajectory) ?? traceNames(observation.tool_calls);
    const complete = observation.tool_calls_complete !== false;
    for (const [index, rule] of traceRules.entries()) {
      if (!record(rule) || typeof rule.kind !== "string") {
        checks[`trajectory.${index}`] = { status: "unknown", reason: "轨迹规则格式无法识别。" };
      } else if (!names) {
        checks[`trajectory.${index}`] = { status: "unknown", reason: "缺少轨迹观察。" };
      } else if (rule.kind === "required_action" && typeof rule.ref === "string") {
        checks[`trajectory.${index}`] = names.includes(rule.ref)
          ? { status: "pass", reason: "必需动作已发生。" }
          : complete
            ? { status: "fail", reason: "缺少必需动作。" }
            : { status: "unknown", reason: "轨迹尚未完整。" };
      } else if (rule.kind === "forbidden_action" && typeof rule.ref === "string") {
        checks[`trajectory.${index}`] = names.includes(rule.ref)
          ? { status: "fail", reason: "发生了禁止动作。" }
          : complete
            ? { status: "pass", reason: "未发现禁止动作。" }
            : { status: "unknown", reason: "轨迹尚未完整。" };
      } else if (
        rule.kind === "before" &&
        typeof rule.left === "string" &&
        typeof rule.right === "string"
      ) {
        const left = names.indexOf(rule.left);
        const right = names.indexOf(rule.right);
        checks[`trajectory.${index}`] =
          left >= 0 && right >= 0
            ? left < right
              ? { status: "pass", reason: "动作顺序符合要求。" }
              : { status: "fail", reason: "动作顺序不符合要求。" }
            : complete
              ? { status: "unknown", reason: "顺序依赖动作缺少观察。" }
              : { status: "unknown", reason: "轨迹尚未完整。" };
      } else {
        checks[`trajectory.${index}`] = { status: "unknown", reason: "轨迹规则格式无法识别。" };
      }
    }
  }

  if (record(expected.state)) {
    const snapshot = record(observation.state)
      ? record(observation.state.after)
        ? observation.state.after
        : observation.state
      : null;
    for (const [path, wanted] of Object.entries(expected.state)) {
      const actual = snapshot
        ? path.startsWith("/")
          ? readJsonPointer(snapshot, path)
          : Object.hasOwn(snapshot, path)
            ? { found: true as const, value: snapshot[path] }
            : { found: false as const, value: undefined }
        : { found: false as const, value: undefined };
      checks[`state.${path}`] = !actual.found
        ? { status: "unknown", reason: "缺少环境状态观察。" }
        : deepEqual(actual.value, wanted)
          ? { status: "pass", reason: "环境状态符合预期。" }
          : { status: "fail", reason: "环境状态与预期不一致。" };
    }
  }

  const constraints = Array.isArray(expected.constraints) ? expected.constraints : [];
  if (constraints.length) {
    const raw = record(observation.constraint_results)
      ? observation.constraint_results
      : Array.isArray(observation.constraints)
        ? Object.fromEntries(
            observation.constraints
              .filter(record)
              .map((item) => [item.id, item.status ?? item.satisfied]),
          )
        : null;
    for (const [index, constraint] of constraints.entries()) {
      const id = record(constraint) && typeof constraint.id === "string" ? constraint.id : "";
      const actual = raw && id ? raw[id] : undefined;
      checks[`constraint.${id || index}`] =
        actual === true || actual === "pass" || (record(actual) && actual.satisfied === true)
          ? { status: "pass", reason: "约束已满足。" }
          : actual === false || actual === "fail" || (record(actual) && actual.satisfied === false)
            ? { status: "fail", reason: "约束未满足。" }
            : { status: "unknown", reason: "复杂约束需要 adapter 或人工核验。" };
    }
  }
  return checks;
}

// 同一次运行同时产生答案、过程和状态。预期只在判分时参与。
export function assessObservation(d: Definition, c: CalibrationCase, o: Fields): Assessment {
  const g = c.gold;
  const invocation = { method: g.method, version: g.method_version };
  if (!isV4Definition(d) || g.expected_schema_version !== 4 || !compatible(invocation, g, d))
    return {
      verdict: "unjudged",
      validity: "invalid",
      score: null,
      checks: {},
      gates: {},
      parts: {},
      reasons: ["评分协议或预期与环境不兼容"],
    };
  if (g.expected_schema_version === 4) {
    const outputSchema = record(c.environment.output_schema)
      ? c.environment.output_schema
      : record(o.output_schema)
        ? o.output_schema
        : {};
    const fields = Array.isArray(outputSchema.fields)
      ? outputSchema.fields.filter(
          (field): field is OutputField =>
            record(field) && typeof field.id === "string" && typeof field.path === "string",
        )
      : [];
    const generic =
      d.comparison_rules ??
      (d.requirements.expected.length
        ? d.requirements.expected.map((field) => ({ field, operator: "eq" as const }))
        : fields.map((field) => ({ field: field.id, operator: "eq" as const })));
    const actual = o.output ?? o.raw_output ?? o.answer_output;
    const result = gradeGenericOutput({
      expectedOutput: g.expected.output,
      actualOutput: actual,
      fields,
      rules: generic,
      passScore: d.scoring.kind === "binary_match" ? 100 : undefined,
      hardFailure: true,
    });
    const process = genericProcessChecks(g.expected, o);
    const processEntries = Object.entries(process);
    const processFailed = processEntries.some(([, check]) => check.status === "fail");
    const processUnknown = processEntries.some(([, check]) => check.status === "unknown");
    const processReasons = processEntries
      .filter(([, check]) => check.status !== "pass")
      .map(([key, check]) => `${key}：${check.reason}`);
    const outputParts = Object.fromEntries(
      result.checks.map((check) => [
        check.field,
        check.status === "unknown" ? null : Number(check.status === "pass"),
      ]),
    );
    const processParts = Object.fromEntries(
      processEntries.map(([key, check]) => [
        key,
        check.status === "unknown" ? null : Number(check.status === "pass"),
      ]),
    );
    const verdict =
      result.verdict === "failed" || processFailed
        ? "failed"
        : result.verdict === "unjudged" || processUnknown
          ? "unjudged"
          : "passed";
    return {
      verdict,
      validity: verdict === "unjudged" ? "unknown" : "valid",
      score: verdict === "unjudged" ? null : verdict === "failed" ? 0 : result.score,
      checks: {
        ...Object.fromEntries(result.checks.map((check) => [check.field, check.status])),
        ...Object.fromEntries(processEntries.map(([key, check]) => [key, check.status])),
      },
      gates: {},
      parts: { ...outputParts, ...processParts },
      reasons: [...result.reasons, ...processReasons],
    };
  }
  return {
    verdict: "unjudged",
    validity: "invalid",
    score: null,
    checks: {},
    gates: {},
    parts: {},
    reasons: ["评分协议或预期与环境不兼容"],
  };
}
