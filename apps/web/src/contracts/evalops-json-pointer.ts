export type JsonPointerResult =
  { found: true; value: unknown } | { found: false; value: undefined };

function decodeToken(token: string) {
  let result = "";
  for (let index = 0; index < token.length; index += 1) {
    const char = token[index];
    if (char !== "~") {
      result += char;
      continue;
    }
    const escape = token[index + 1];
    if (escape === "0") result += "~";
    else if (escape === "1") result += "/";
    else throw new Error(`无效的 JSON Pointer 转义：${token}`);
    index += 1;
  }
  return result;
}

export function parseJsonPointer(pointer: string): string[] {
  if (pointer === "") return [];
  if (!pointer.startsWith("/")) throw new Error("JSON Pointer 必须以 / 开头。");
  return pointer.slice(1).split("/").map(decodeToken);
}

export function readJsonPointer(root: unknown, pointer: string): JsonPointerResult {
  let current = root;
  try {
    for (const token of parseJsonPointer(pointer)) {
      if (Array.isArray(current)) {
        if (token === "-") return { found: false, value: undefined };
        if (!/^(0|[1-9][0-9]*)$/.test(token)) return { found: false, value: undefined };
        const index = Number(token);
        if (index >= current.length) return { found: false, value: undefined };
        current = current[index];
      } else if (current !== null && typeof current === "object") {
        if (!Object.hasOwn(current, token)) return { found: false, value: undefined };
        current = (current as Record<string, unknown>)[token];
      } else {
        return { found: false, value: undefined };
      }
    }
    return { found: true, value: current };
  } catch {
    return { found: false, value: undefined };
  }
}

export function hasJsonPointer(root: unknown, pointer: string) {
  return readJsonPointer(root, pointer).found;
}

export function deepEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== typeof right || left === null || right === null) return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    return left.every((item, index) => deepEqual(item, right[index]));
  }
  if (typeof left !== "object" || typeof right !== "object") return false;
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  return (
    keysA.length === keysB.length &&
    keysA.every((key) => Object.hasOwn(b, key) && deepEqual(a[key], b[key]))
  );
}
