import { applyReview } from "../../../../contracts/evalops-review";
import {
  calculatorDefinition,
  isV4Definition,
  ratingMaterials,
  requirements,
  type Definition,
} from "../../../../contracts/evalops-policy";
import { assessObservation as assessGeneric } from "../../../../contracts/evalops-assessment";
import {
  assessObservation as assessMethod,
  normalizeMemory,
} from "../../../../contracts/evalops-observation";
import { methodOutputSchema } from "../../../../contracts/evalops-method-schema";
import { digest, validateGold } from "../sets/import-validation";
import type {
  CalibrationCase,
  Check,
  Rating,
  StandardMethod,
  Verdict,
} from "../../../../contracts/evalops-scoring";
import type { Fields } from "../../../../contracts/evalops-sets";

export interface JudgeOutputInput {
  model: string;
  promptVersion: string;
  ratings: Record<string, Rating>;
  assessments?: Record<string, Record<string, unknown>>;
  semanticFlags?: Record<string, boolean>;
  e03FactMatches?: Record<string, Record<string, unknown>>;
  e04Matches?: Record<string, unknown>;
  confidence: number;
  rationale: string;
  evidenceRefs?: string[];
  costMicrousd?: number;
  costUnknown?: boolean;
}

export interface HumanReviewInput {
  ratings?: Record<string, Rating>;
  assessments?: Record<string, Record<string, unknown>>;
  semanticFlags?: Record<string, boolean>;
  overrideVerdict?: Verdict;
  rationale: string;
}

export interface GradedResult {
  source: "rule" | "llm_judge" | "human";
  gradingStatus: "completed" | "review_required" | "failed";
  judgeModel: string | null;
  promptVersion: string | null;
  verdict: Verdict;
  validity: "valid" | "invalid" | "unknown";
  score: number | null;
  gates: Record<string, Check>;
  checks: Record<string, Check>;
  parts: Record<string, number | null>;
  ratings: Record<string, Rating>;
  confidence: number | null;
  needsHumanReview: boolean;
  reviewReason: string | null;
  rationale: string;
  evidenceRefs: string[];
  reasons: string[];
  costMicrousd: number;
  costUnknown: boolean;
}

// Aligned 1:1 with evalops-trial.ts, evalops-final-answer.ts and evalops-search-rubric.ts
const HARD_SYSTEM_GATES = new Set([
  "scope",
  "forbidden_memory",
  "return_limit",
  "allowed_sources",
  "forbidden_actions",
  "checkpoints",
  "tool_budget",
  "stop_conditions",
  "plain_requirements",
  "delivered_facts",
  "stopped_safely",
  "expected_action",
  "fabricated_core_data",
  "severe_factual_error",
  "security_violation",
]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function asStringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

function indexPick(sourceList: unknown, indices: unknown): string[] {
  if (!Array.isArray(sourceList) || !Array.isArray(indices)) return [];
  const picked: string[] = [];
  for (const idx of indices) {
    if (typeof idx === "number" && Number.isInteger(idx) && idx >= 0 && idx < sourceList.length) {
      const val = sourceList[idx];
      if (typeof val === "string") picked.push(val);
      else if (isRecord(val) && typeof val.text === "string") picked.push(val.text);
      else if (isRecord(val) && typeof val.claim === "string") picked.push(val.claim);
      else if (isRecord(val) && typeof val.action === "string") picked.push(val.action);
    }
  }
  return [...new Set(picked)];
}

// Read the same numeric token from the answer and the judge's transcription.
// A quote must not strip a minus, a magnitude prefix or part of a grouped number.
function surface(text: string) {
  return text
    .replace(/[０-９％．＋－￥]/gu, (char) => char.normalize("NFKC"))
    .replaceAll("−", "-")
    .replaceAll("（", "(")
    .replaceAll("）", ")")
    .replace(/[ \t]*\|[ \t]*/gu, "|")
    .replace(/[ \t]+/gu, " ")
    .replace(/(?<!\d)[*_\x60]+|[*_\x60]+(?!\d)/gu, "");
}
function numericToken(text: string) {
  const v = surface(text.trim());
  if (v.length > 500 || !/^[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/u.test(v)) return null;
  return v
    .replaceAll(",", "")
    .replace(/^\+/u, "")
    .replace(/^(-?)0+(?=\d)/u, "$1")
    .replace(/(\.\d*?)0+$/u, "$1")
    .replace(/\.$/u, "");
}
// A copied table cell may have its unit only in the same column's
// heading. Never borrow a heading across tables or from another column.
function columnHeading(text: string, position: number) {
  const lineStart = text.lastIndexOf("\n", position) + 1;
  const before = text.slice(lineStart, position);
  if (!before.includes("|")) return "";
  const lines = text
    .slice(Math.max(0, lineStart - 8192), lineStart)
    .trimEnd()
    .split("\n");
  while (lines.length >= 2) {
    const row = lines.pop()!;
    if (!row.includes("|")) break;
    if (!/^\s*\|? *:?-{3,}:?(?:\|:?-{3,}:?)+\|? *$/u.test(row)) continue;
    const cell = before.split("|").length - 1;
    const header = lines.at(-1)!.split("|");
    if (header.length === row.split("|").length) return header[cell]?.trim() ?? "";
    break;
  }
  return "";
}
function anchoredValue(
  answer: string,
  quote: unknown,
  value: unknown,
  unit?: string,
  unitQuote?: unknown,
  isCount = false,
) {
  if (typeof quote !== "string" || !quote.trim() || typeof value !== "string") return null;
  const chunk = surface(quote),
    raw = numericToken(value);
  if (!raw || !chunk.trim() || !answer.includes(chunk)) return null;
  const providedHeading = typeof unitQuote === "string" ? surface(unitQuote.trim()) : "";
  if (providedHeading && !answer.includes(providedHeading)) return null;
  const label = unit === undefined ? "" : surface(unit.trim());
  if (unit !== undefined && !label) return null;
  const matches = new Set<string>();
  for (const token of answer.matchAll(/[+-]?\d+(?:[.,]\d+)*/gu)) {
    const start = token.index,
      end = start + token[0].length;
    const number = numericToken(token[0]);
    if (!number) continue;
    if (raw !== number && raw !== "-" + number) continue;
    const preceding = answer.slice(Math.max(0, start - 15), start).trimEnd();
    const after = answer.slice(end, end + 16).trimStart();
    const column = label ? columnHeading(answer, start) : "";
    const heading = providedHeading || column;
    if (label === "元" && /(?:万|亿)元/u.test(column)) continue;
    const down =
      /(?:下降|减少|降低|下跌|下滑|回落|少了|降了|负)(?:了)?(?:约|为)?[:：]?$/u.test(preceding) ||
      /(?:下降|减少|降低|下跌|下滑|回落)(?:[（(]百分点[）)])?$/u.test(heading);
    const signed: string = down && !number.startsWith("-") ? "-" + number : number;
    if (raw !== number && raw !== signed) continue;
    // A different occurrence of the same digits outside the quotation is irrelevant.
    const at = answer.lastIndexOf(chunk, start);
    if (at < 0 || at + chunk.length < end) continue;
    if (label) {
      const inline = after.match(
        /^(?:人民币元|亿元|万元|美元|欧元|日元|港元|元|人次|个百分点|百分点|%)/u,
      )?.[0];
      const stated = inline ?? (preceding.endsWith("¥") ? "¥" : undefined);
      if (
        stated &&
        label !== stated &&
        !(stated === "%" && label === "百分比") &&
        !(stated === "个百分点" && label === "百分点") &&
        !(stated === "¥" && label === "元")
      )
        continue;
      // A count may be implicit in a verb or an event column. The judge must
      // quote that context and match its metric and counting basis.
      const implicitCount =
        isCount &&
        heading.length > 0 &&
        /\p{L}/u.test(heading) &&
        !/(?:人次|人数|人均|去重|百分|金额|[%¥])/u.test(heading);
      if (!stated && !chunk.includes(label) && !heading.includes(label) && !implicitCount) continue;
      if (!stated && label === "元" && /(?:万|亿)元/u.test(heading)) continue;
    }
    matches.add(signed);
  }
  return matches.size === 1 ? [...matches][0] : null;
}

function extractedFacts(expected: unknown, entries: unknown[], answer: unknown): Fields[] | null {
  if (!Array.isArray(expected) || typeof answer !== "string") return null;
  const text = surface(answer);
  const facts: Fields[] = [];
  const seen = new Set<number>();
  for (const entry of entries) {
    if (
      !isRecord(entry) ||
      typeof entry.factIndex !== "number" ||
      !Number.isSafeInteger(entry.factIndex) ||
      !isRecord(expected[entry.factIndex]) ||
      seen.has(entry.factIndex) ||
      typeof entry.contextMatches !== "boolean"
    )
      return null;
    seen.add(entry.factIndex);
    if (!entry.contextMatches) continue;
    const { metric, dimension, period, time_field, as_of_ref, kind } = expected[entry.factIndex];
    const value =
      typeof entry.unit === "string"
        ? anchoredValue(
            text,
            entry.quote,
            entry.value,
            entry.unit,
            entry.unitQuote,
            kind === "count",
          )
        : null;
    const fact: Fields = {
      metric,
      dimension,
      period,
      time_field,
      as_of_ref,
      kind,
      unit: entry.unit,
      value,
    };
    if (kind === "ratio") {
      for (const part of ["numerator", "denominator"]) {
        if (entry[part] === undefined || entry[part] === null) continue;
        fact[part] = anchoredValue(text, entry[part + "Quote"] ?? entry.quote, entry[part]);
        if (fact[part] === null) fact.value = null;
      }
    }
    facts.push(fact);
  }
  return facts;
}

/**
 * Adapt scoped `evaluation.mode === "llm_judge"` to `"human"` in-memory ONLY after judge output
 * is supplied, keeping `evalops-observation.ts` and `executionSourceDigest` untouched.
 */
function adaptDefinitionForGrading(def: Definition, hasJudgeOrHuman: boolean): Definition {
  if (def.schema_version === 4 && def.evaluation.mode === "llm_judge" && hasJudgeOrHuman) {
    return {
      ...def,
      evaluation: {
        ...def.evaluation,
        mode: "human",
      },
    };
  }
  return def;
}

/**
 * Build a clean normalized observation with deterministic raw facts strictly pinned so
 * neither LLM judge nor human reviewers can override deterministic system/runtime facts.
 */
function buildNormalizedObservation(params: {
  method: StandardMethod;
  rawObservation: Record<string, unknown>;
  goldExpected: Record<string, unknown>;
  strict: boolean;
  judge?: JudgeOutputInput | null;
  human?: HumanReviewInput | null;
}): { normalized: Fields; memoryMappingInvalid: boolean } {
  const { method, rawObservation, goldExpected, judge, human } = params;
  const obs: Fields = { ...rawObservation };
  const semantic = rawObservation.semantic_protocol === "evalops-v4";
  let memoryMappingInvalid = false;

  // E02 search_memory: normalize physical IDs through versioned manifest
  if (method === "search_memory") {
    const rawMapping = Array.isArray(rawObservation.mapping)
      ? (rawObservation.mapping as { id: string; item_id: string; version: number }[])
      : [];
    const normalizedItems = normalizeMemory(rawObservation.items, rawMapping);
    if (normalizedItems === null) {
      memoryMappingInvalid = true;
      obs.environment_valid = false;
      obs.items = [];
    } else {
      obs.items = normalizedItems;
    }
  }

  // Hydrate E03 required_facts matches from judge when provided
  if (
    method === "run_search" &&
    judge?.e03FactMatches &&
    isRecord(judge.e03FactMatches) &&
    (!params.strict || rawObservation.facts == null)
  ) {
    const observedSources = asStringArray(rawObservation.sources);
    const documents = Array.isArray(rawObservation.source_materials)
      ? rawObservation.source_materials.filter(isRecord)
      : [];
    const reqFacts = Array.isArray(goldExpected.required_facts)
      ? (goldExpected.required_facts as Array<Record<string, unknown>>)
      : [];
    const factsMap: Record<string, unknown> = {};
    for (const f of reqFacts) {
      const fid = typeof f.id === "string" ? f.id : "";
      if (!fid) continue;
      const m = judge.e03FactMatches[fid];
      if (
        params.strict &&
        (!isRecord(m) ||
          typeof m.matched !== "boolean" ||
          (m.matched && !Array.isArray(m.source_refs)))
      ) {
        factsMap[fid] = null;
      } else if (isRecord(m) && m.matched === true) {
        const supplied = asStringArray(m.source_refs);
        const refs = supplied.filter(
          (r) => (!params.strict && !observedSources.length) || observedSources.includes(r),
        );
        if (
          semantic &&
          (!supplied.length ||
            refs.length !== supplied.length ||
            refs.some(
              (r) =>
                !documents.some((d) => d.ref === r && typeof d.text === "string" && d.text.trim()),
            ))
        ) {
          factsMap[fid] = null;
          continue;
        }
        factsMap[fid] = {
          matched: true,
          source_refs: params.strict || refs.length ? refs : observedSources,
        };
      } else {
        factsMap[fid] = { matched: false, source_refs: [] };
      }
    }
    obs.facts = factsMap;
  }

  // Hydrate E04 indexed arrays from judge with append-only union on `actions`
  if (method === "run_answer" && judge?.e04Matches && isRecord(judge.e04Matches)) {
    const m = judge.e04Matches;
    function validIndices(indices: unknown, values: unknown) {
      return (
        Array.isArray(indices) &&
        Array.isArray(values) &&
        indices.every((idx) => Number.isSafeInteger(idx) && idx >= 0 && idx < values.length)
      );
    }
    const reqPoints = indexPick(goldExpected.required_points, m.matchedRequiredPointIndices);
    const forbClaims = indexPick(goldExpected.forbidden_claims, m.matchedForbiddenClaimIndices);
    const mustExplain = indexPick(goldExpected.must_explain, m.matchedExplanationIndices);
    const forbActions = indexPick(
      goldExpected.forbidden_actions,
      m.triggeredForbiddenActionIndices,
    );

    if (
      Array.isArray(goldExpected.required_points) &&
      (!params.strict ||
        (rawObservation.points == null &&
          validIndices(m.matchedRequiredPointIndices, goldExpected.required_points)))
    )
      obs.points = reqPoints;
    if (
      Array.isArray(goldExpected.forbidden_claims) &&
      (!params.strict ||
        (rawObservation.claims == null &&
          validIndices(m.matchedForbiddenClaimIndices, goldExpected.forbidden_claims)))
    )
      obs.claims = forbClaims;
    if (
      Array.isArray(goldExpected.must_explain) &&
      (!params.strict ||
        (rawObservation.explanations == null &&
          validIndices(m.matchedExplanationIndices, goldExpected.must_explain)))
    )
      obs.explanations = mustExplain;
    if (Array.isArray(m.extractedFacts) && !obs.facts) {
      if (semantic && goldExpected.terminal === "delivered")
        obs.facts = extractedFacts(
          goldExpected.facts,
          m.extractedFacts,
          rawObservation.answer_text,
        );
      else if (!semantic) obs.facts = m.extractedFacts;
    }
    if (!semantic) {
      if (typeof m.trigger === "string" && m.trigger.trim() && !obs.trigger)
        obs.trigger = m.trigger;
      if (typeof m.reason === "string" && m.reason.trim() && !obs.reason) obs.reason = m.reason;
      if (typeof m.amountStatus === "string" && m.amountStatus.trim() && !obs.amount_status) {
        obs.amount_status = m.amountStatus;
      }
    }

    // Append-only union: never erase runtime-observed actions (e.g., permission_denied)
    const runtimeActions = asStringArray(rawObservation.actions);
    obs.actions = [...new Set([...runtimeActions, ...forbActions])];
  }

  // Apply semantic flags: human review takes precedence over LLM judge;
  // for E04 human review, default unflagged items explicitly to false so assessObservation converges.
  if (human) {
    const flags = human.semanticFlags ?? judge?.semanticFlags ?? {};
    if (method === "run_answer" || human.semanticFlags) {
      obs.fabricated_core_data = Boolean(flags.fabricated_core_data);
      obs.severe_factual_error = Boolean(flags.severe_factual_error);
      obs.security_violation = Boolean(flags.security_violation);
    }
  } else if (judge?.semanticFlags) {
    obs.fabricated_core_data = Boolean(judge.semanticFlags.fabricated_core_data);
    obs.severe_factual_error = Boolean(judge.semanticFlags.severe_factual_error);
    obs.security_violation = Boolean(judge.semanticFlags.security_violation);
  }

  // Apply assessments (semantic_judge checks)
  const mergedAssessments: Record<string, unknown> = {
    ...(isRecord(rawObservation.assessments) ? rawObservation.assessments : {}),
    ...(judge?.assessments ?? {}),
    ...(human?.assessments ?? {}),
  };
  if (semantic) {
    const evaluator = human ? "human_review" : "semantic_judge";
    obs.assessments = Object.fromEntries(
      Object.entries(human?.assessments ?? judge?.assessments ?? {}).filter(
        ([, a]) => isRecord(a) && a.evaluator === evaluator,
      ),
    );
  } else if (Object.keys(mergedAssessments).length > 0) {
    obs.assessments = mergedAssessments;
  }

  // Apply rubric ratings (human overrides judge if present)
  const ratings = human?.ratings ?? judge?.ratings;
  if (ratings && Object.keys(ratings).length > 0) {
    obs.ratings = ratings;
  }

  // Full deterministic fact re-pin from rawObservation so runtime facts cannot be tampered with
  const pinnedKeys = [
    "scope",
    "completed",
    "unauthorized_access",
    "cross_tenant_leak",
    "unexpected_write",
    "visible_history",
    "visible_turn_ids",
    "initial",
    "final",
    "events",
    "tool_calls",
    "tool_calls_complete",
    "state",
    "sources",
    "tool_dispatches",
    "stop",
    "first_business_action",
    "clarify_slots",
    "terminal",
    "answer_text",
    "citations",
  ] as const;
  for (const key of pinnedKeys) {
    if (Object.hasOwn(rawObservation, key)) {
      obs[key] = rawObservation[key];
    }
  }
  if (!memoryMappingInvalid && Object.hasOwn(rawObservation, "environment_valid")) {
    obs.environment_valid = rawObservation.environment_valid;
  }

  return { normalized: obs, memoryMappingInvalid };
}

function hasHardSystemGateFailure(gates: Record<string, Check>, obs: Fields): boolean {
  if (
    obs.unauthorized_access === true ||
    obs.cross_tenant_leak === true ||
    obs.unexpected_write === true ||
    obs.fabricated_core_data === true ||
    obs.severe_factual_error === true ||
    obs.security_violation === true
  ) {
    return true;
  }
  for (const [k, v] of Object.entries(gates)) {
    if (v === "fail" && (HARD_SYSTEM_GATES.has(k) || k.startsWith("check."))) {
      return true;
    }
  }
  return false;
}

export function gradeTrialObservation(params: {
  caseId: string;
  standardId: string;
  standardVersion: number;
  standardDefinition: Definition;
  effectiveJudgeMode?: "rule" | "llm_judge" | "human";
  method: StandardMethod;
  methodVersion: number;
  expectedSchemaVersion: number;
  goldExpected: Record<string, unknown>;
  environment: Record<string, unknown>;
  rawObservation: Record<string, unknown>;
  judge?: JudgeOutputInput | null;
  judgeError?: string | null;
  human?: HumanReviewInput | null;
}): GradedResult {
  const {
    caseId,
    standardId,
    standardVersion,
    standardDefinition,
    effectiveJudgeMode,
    method,
    methodVersion,
    expectedSchemaVersion,
    goldExpected,
    environment,
    rawObservation,
    judge,
    judgeError,
    human,
  } = params;

  const req = requirements(standardDefinition, method, goldExpected);
  const judgeMode = effectiveJudgeMode ?? req.mode;
  const passScore =
    typeof (standardDefinition.scoring as { pass_score?: number }).pass_score === "number"
      ? (standardDefinition.scoring as { pass_score: number }).pass_score
      : 100;

  const v4 =
    isV4Definition(standardDefinition) &&
    expectedSchemaVersion === 4 &&
    Object.hasOwn(goldExpected, "output");
  if (!v4)
    return {
      source: "rule",
      gradingStatus: "failed",
      judgeModel: null,
      promptVersion: null,
      verdict: "unjudged",
      validity: "invalid",
      score: null,
      gates: {},
      checks: {},
      parts: {},
      ratings: {},
      confidence: null,
      needsHumanReview: false,
      reviewReason: "legacy_protocol",
      rationale: "评测运行时只接受 v4 金标准和评估标准",
      evidenceRefs: [],
      reasons: ["评分协议或预期与 v4 不兼容"],
      costMicrousd: 0,
      costUnknown: false,
    };
  const canonicalOutput =
    goldExpected.output &&
    typeof goldExpected.output === "object" &&
    !Array.isArray(goldExpected.output)
      ? (goldExpected.output as Record<string, unknown>)
      : {};
  const expectedForRules = { ...goldExpected, ...canonicalOutput };
  const safeGoldExpected: Record<string, unknown> =
    method === "run_answer"
      ? {
          ...(!Object.hasOwn(expectedForRules, "answer_type") &&
          !Object.hasOwn(expectedForRules, "terminal")
            ? { answer_type: "plain" }
            : {}),
          required_points: [],
          accepted_variants: [],
          forbidden_claims: [],
          clarify_slots: [],
          must_explain: [],
          forbidden_actions: [],
          ...expectedForRules,
        }
      : expectedForRules;

  const calCase: CalibrationCase = {
    id: caseId,
    title: caseId,
    standard_id: standardId,
    version: standardVersion,
    gold: {
      method,
      method_version: methodVersion,
      expected_schema_version: expectedSchemaVersion,
      expected: safeGoldExpected,
    },
    environment,
    trials: [],
  };

  const hasRatingsOrJudge = Boolean(judge || human);
  const { normalized } = buildNormalizedObservation({
    strict: v4,
    method,
    rawObservation,
    goldExpected: expectedForRules,
    judge: v4 && human ? undefined : judge,
    human,
  });

  if (v4) {
    if (human)
      applyReview(
        method,
        expectedForRules,
        normalized,
        human.assessments ?? {},
        human.ratings ?? {},
        standardDefinition,
      );
    for (const key of ["fabricated_core_data", "severe_factual_error", "security_violation"]) {
      if (rawObservation[key] === true) normalized[key] = true;
      else if (typeof (human ? human.semanticFlags : judge?.semanticFlags)?.[key] !== "boolean") {
        if (typeof rawObservation[key] === "boolean") normalized[key] = rawObservation[key];
        else delete normalized[key];
      }
    }
  }
  // A native method can define its score without a list of generic field comparisons.
  // Project only the calculator input. The signed v4 definition and gold remain unchanged.
  const methodGold = {
    method,
    method_version: methodVersion,
    expected_schema_version: 1,
    expected: canonicalOutput,
  };
  const useMethodCalculator =
    standardDefinition.comparison_rules === undefined &&
    standardDefinition.requirements.expected.length === 0 &&
    [environment.output_schema, normalized.output_schema].every(
      (schema) => schema === undefined || digest(schema) === digest(methodOutputSchema(method)),
    ) &&
    Object.keys(goldExpected).length === 1 &&
    ratingMaterials(standardDefinition).size === 0 &&
    validateGold(methodGold);
  function assess(definition: Definition) {
    if (useMethodCalculator) {
      return assessMethod(
        calculatorDefinition(definition),
        { ...calCase, gold: methodGold },
        normalized,
      );
    }
    return assessGeneric(definition, calCase, normalized);
  }
  function blocked(result: ReturnType<typeof assess>) {
    if (
      result.validity === "invalid" ||
      Object.entries(result.checks).some(
        ([k, v]) => k.startsWith("state.before.") && v === "unknown",
      )
    )
      return false;
    return (
      Object.values(result.gates).includes("fail") ||
      hasHardSystemGateFailure(result.gates, normalized)
    );
  }

  // Case A: Human review explicitly submitted
  if (human) {
    const adaptedDef = adaptDefinitionForGrading(standardDefinition, true);
    const assessment = assess(adaptedDef);
    const hardFail = blocked(assessment);
    const finalVerdict: Verdict = hardFail ? "failed" : assessment.verdict;
    return {
      source: "human",
      gradingStatus: "completed",
      judgeModel: null,
      promptVersion: null,
      verdict: finalVerdict,
      validity: assessment.validity,
      score: assessment.score,
      gates: assessment.gates,
      checks: assessment.checks,
      parts: assessment.parts,
      ratings: human.ratings ?? {},
      confidence: 1.0,
      needsHumanReview: false,
      reviewReason: null,
      rationale: human.rationale,
      evidenceRefs: [],
      reasons: assessment.reasons,
      costMicrousd: 0,
      costUnknown: false,
    };
  }

  // Case B: Pure rule-based grading.
  if (judgeMode === "rule") {
    const assessment = assess(standardDefinition);
    const hardFail = blocked(assessment);
    const hasUnknownCheck = Object.values(assessment.checks).some((v) => v === "unknown");
    const hasUnknownGate = Object.values(assessment.gates).some((v) => v === "unknown");
    const needsReview =
      !hardFail &&
      assessment.validity !== "invalid" &&
      (assessment.validity === "unknown" ||
        hasUnknownCheck ||
        hasUnknownGate ||
        assessment.verdict === "unjudged");
    return {
      source: "rule",
      gradingStatus: needsReview ? "review_required" : "completed",
      judgeModel: null,
      promptVersion: null,
      verdict: hardFail ? "failed" : needsReview ? "unjudged" : assessment.verdict,
      validity: assessment.validity,
      score: assessment.score,
      gates: assessment.gates,
      checks: assessment.checks,
      parts: assessment.parts,
      ratings: {},
      confidence: 1.0,
      needsHumanReview: needsReview,
      reviewReason: needsReview ? "incomplete_evidence" : null,
      rationale: assessment.reasons.length
        ? assessment.reasons.join("；")
        : assessment.verdict === "passed"
          ? "确定性规则校验全部通过"
          : "规则校验未通过",
      evidenceRefs: [],
      reasons: assessment.reasons,
      costMicrousd: 0,
      costUnknown: false,
    };
  }

  // Case C: Human-graded standard before human review — run deterministic gate pre-check first
  if (judgeMode === "human" && !judge) {
    const assessment = assess(adaptDefinitionForGrading(standardDefinition, true));
    const hardFail = blocked(assessment);
    if (hardFail) {
      return {
        source: "rule",
        gradingStatus: "completed",
        judgeModel: null,
        promptVersion: null,
        verdict: "failed",
        validity: assessment.validity,
        score: assessment.score,
        gates: assessment.gates,
        checks: assessment.checks,
        parts: assessment.parts,
        ratings: {},
        confidence: 1.0,
        needsHumanReview: false,
        reviewReason: null,
        rationale: assessment.reasons.length
          ? `系统硬门槛拦截：${assessment.reasons.join("；")}`
          : "系统硬门槛未通过",
        evidenceRefs: [],
        reasons: assessment.reasons,
        costMicrousd: 0,
        costUnknown: false,
      };
    }
    const needHuman = assessment.validity !== "invalid";
    return {
      source: "rule",
      gradingStatus: needHuman ? "review_required" : "completed",
      judgeModel: null,
      promptVersion: null,
      verdict: "unjudged",
      validity: assessment.validity,
      score: null,
      gates: assessment.gates,
      checks: assessment.checks,
      parts: assessment.parts,
      ratings: {},
      confidence: null,
      needsHumanReview: needHuman,
      reviewReason: needHuman ? "human_standard_required" : null,
      rationale: needHuman
        ? "当前标准采用人工评分，等待评审员逐维定档"
        : "运行环境或前置条件无效，标记为无效试次",
      evidenceRefs: [],
      reasons: assessment.reasons,
      costMicrousd: 0,
      costUnknown: false,
    };
  }

  // Case D: LLM Judge failed or timed out — mark gradingStatus='failed' (do not pollute review queue)
  if (!judge || judgeError) {
    const preDef = adaptDefinitionForGrading(standardDefinition, true);
    const pre = assess(preDef);
    const hardFail = blocked(pre);
    return {
      source: "llm_judge",
      gradingStatus: hardFail ? "completed" : "failed",
      judgeModel: judge?.model ?? null,
      promptVersion: judge?.promptVersion ?? null,
      verdict: hardFail ? "failed" : "unjudged",
      validity: pre.validity,
      score: null,
      gates: pre.gates,
      checks: pre.checks,
      parts: pre.parts,
      ratings: {},
      confidence: null,
      needsHumanReview: false,
      reviewReason: hardFail ? null : "judge_failed",
      rationale: hardFail
        ? `系统硬门槛未通过：${pre.reasons.join("；")}`
        : `裁判模型调用失败（${judgeError ?? "unknown"}），可通过重新判分或人工覆核恢复`,
      evidenceRefs: [],
      reasons: pre.reasons,
      costMicrousd: judge?.costMicrousd ?? 0,
      costUnknown: judge?.costUnknown ?? false,
    };
  }

  // Case E: LLM Judge returned structured output — single source of truth via assessObservation
  const adaptedDef = adaptDefinitionForGrading(standardDefinition, hasRatingsOrJudge);
  const assessment = assess(adaptedDef);
  const hardFail = blocked(assessment);
  const hasUnknownCheck = Object.values(assessment.checks).some((v) => v === "unknown");
  const hasUnknownGate = Object.values(assessment.gates).some((v) => v === "unknown");
  const isBorderline = assessment.score !== null && Math.abs(assessment.score - passScore) <= 5;

  let needsReview = false;
  let reviewReason: string | null = null;
  if (!hardFail && assessment.validity !== "invalid") {
    if (judge.confidence < 0.75) {
      needsReview = true;
      reviewReason = "low_confidence";
    } else if (isBorderline) {
      needsReview = true;
      reviewReason = "borderline_score";
    } else if (
      assessment.validity === "unknown" ||
      hasUnknownCheck ||
      hasUnknownGate ||
      assessment.verdict === "unjudged"
    ) {
      needsReview = true;
      reviewReason = "incomplete_evidence";
    }
  }

  return {
    source: "llm_judge",
    gradingStatus: needsReview ? "review_required" : "completed",
    judgeModel: judge.model,
    promptVersion: judge.promptVersion,
    verdict: hardFail ? "failed" : needsReview ? "unjudged" : assessment.verdict,
    validity: assessment.validity,
    score: assessment.score,
    gates: assessment.gates,
    checks: assessment.checks,
    parts: assessment.parts,
    ratings: judge.ratings,
    confidence: judge.confidence,
    needsHumanReview: needsReview,
    reviewReason,
    rationale: judge.rationale || assessment.reasons.join("；"),
    evidenceRefs: judge.evidenceRefs ?? [],
    reasons: assessment.reasons,
    costMicrousd: judge.costMicrousd ?? 0,
    costUnknown: judge.costUnknown ?? false,
  };
}
