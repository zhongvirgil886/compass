import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { z } from "zod";
import { reject } from "../../../platform/errors.ts";
type Scope = { tenantId: string; workspaceId: string };
const register = z.object({
  tenantId: z.string(),
  workspaceId: z.string(),
  readers: z.array(z.string()),
  expiresAt: z.iso.datetime({ offset: true }),
  materials: z.array(
    z.object({
      ref: z.string().min(1),
      text: z.string().min(1),
      testOnly: z.boolean().optional(),
      revoked: z.boolean().optional(),
      digest: z.string().optional(),
      runtimeText: z.string().min(1).optional(),
      runtimeDigest: z.string().min(1).optional(),
    }),
  ),
  roster: z
    .array(
      z.object({ actor: z.string(), methods: z.array(z.string()), revision: z.string().min(1) }),
    )
    .optional(),
});
function read(scope: Scope, actor: string) {
  const file = process.env.COMPASS_EVALOPS_MATERIALS;
  if (!file || !isAbsolute(file)) reject("conflict", "当前工作区未挂载核验材料。");
  let data: z.infer<typeof register>;
  try {
    data = register.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    reject("unavailable", "核验材料清单不可用。");
  }
  if (
    data.tenantId !== scope.tenantId ||
    data.workspaceId !== scope.workspaceId ||
    !data.readers.includes(actor)
  )
    reject("forbidden");
  if (
    Date.parse(data.expiresAt) <= Date.now() ||
    new Set(data.materials.map((i) => i.ref)).size !== data.materials.length
  )
    reject("conflict", "核验清单过期或引用重复。");
  return data;
}
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
function registeredMaterials(scope: Scope, actor: string, refs: string[]) {
  if (refs.length === 0) return [];
  const index = new Map(read(scope, actor).materials.map((item) => [item.ref, item]));
  return [...new Set(refs)].sort().map((ref) => {
    const item = index.get(ref);
    if (!item || item.revoked || (item.digest && sha(item.text) !== item.digest))
      reject("conflict", "核验资料已变更、撤销或缺失。");
    return item;
  });
}
export function readMaterials(scope: Scope, actor: string, refs: string[]) {
  return registeredMaterials(scope, actor, refs).map(({ ref, text }) => ({ ref, text }));
}
export function verifyMaterials(scope: Scope, actor: string, refs: string[]): string {
  return sha(JSON.stringify(readMaterials(scope, actor, refs)));
}

// The reviewer copy and the execution excerpt have separate permissions and digests.
export function readRuntimeMaterials(
  scope: Scope,
  actor: string,
  environment: Record<string, unknown>,
  partition: "validation" | "test",
) {
  const refs = environment.fixture_refs ?? [];
  if (
    !Array.isArray(refs) ||
    !refs.every((ref) => typeof ref === "string" && ref.trim() && !/^CC37-/i.test(ref.trim()))
  )
    reject("validation_failed", "执行材料引用不合法或包含核验专用材料。");
  const excerpts: { ref: string; text: string }[] = [];
  let total = 0;
  for (const { ref, testOnly, runtimeText, runtimeDigest } of registeredMaterials(
    scope,
    actor,
    refs,
  )) {
    if (testOnly && partition !== "test") reject("conflict", "验证集不可使用测试专用材料。");
    if (runtimeText === undefined && runtimeDigest === undefined) continue;
    if (!runtimeText?.trim() || !runtimeDigest || sha(runtimeText) !== runtimeDigest)
      reject("conflict", "执行材料授权不完整或摘要校验失败。");
    total += [...runtimeText].length;
    if (total > 4000 || excerpts.length >= 16)
      reject("validation_failed", "每题执行材料上限为 16 条、合计 4000 字。");
    excerpts.push({ ref, text: runtimeText });
  }
  return excerpts;
}
export function specialty(scope: Scope, actor: string, method: string) {
  if (!process.env.COMPASS_EVALOPS_MATERIALS) return null;
  return (
    read(scope, actor).roster?.find(
      (entry) => entry.actor === actor && entry.methods.includes(method),
    )?.revision ?? null
  );
}
