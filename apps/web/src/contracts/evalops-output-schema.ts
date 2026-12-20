export const outputFieldTypes = [
  "text",
  "number",
  "boolean",
  "enum",
  "date",
  "date_range",
  "array",
  "object",
  "json",
] as const;

export type OutputFieldType = (typeof outputFieldTypes)[number];
export type OutputDictionaryOption = { value: string; label: string };
export type OutputField = {
  id: string;
  path: string;
  label: string;
  type: OutputFieldType;
  required?: boolean;
  dictionary?: string;
  items?: OutputField;
  properties?: OutputField[];
  minItems?: number;
  maxItems?: number;
  minLength?: number;
  maxLength?: number;
};
export type OutputSchema = {
  schema_version: number;
  root_type: "object" | "array" | "text" | "number" | "boolean" | "json";
  fields: OutputField[];
  dictionaries?: Record<string, OutputDictionaryOption[]>;
};
export type SetInvocation = {
  method: string;
  version: number;
  profile?: string;
  output_schema?: OutputSchema;
  adapter?: string;
};

const idPattern = /^[a-z][a-z0-9_.-]{0,63}$/;
const pathPattern = /^(?:\/(?:[^~/]|~[01])*)*$/;
const labelPattern = /\S/;
function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function fieldError(field: unknown, path: string, ids: Set<string>): string | null {
  if (!isRecord(field)) return `${path} 必须是对象。`;
  const id = field.id;
  const pointer = field.path;
  const label = field.label;
  const type = field.type;
  if (typeof id !== "string" || !idPattern.test(id)) return `${path}/id 格式错误。`;
  if (ids.has(id)) return `${path}/id 不能重复。`;
  ids.add(id);
  if (typeof pointer !== "string" || !pathPattern.test(pointer)) return `${path}/path 格式错误。`;
  if (typeof label !== "string" || !labelPattern.test(label)) return `${path}/label 不能为空。`;
  if (typeof type !== "string" || !outputFieldTypes.includes(type as OutputFieldType))
    return `${path}/type 不支持。`;
  if (field.required !== undefined && typeof field.required !== "boolean")
    return `${path}/required 必须是布尔值。`;
  if (field.dictionary !== undefined && (type !== "enum" || typeof field.dictionary !== "string"))
    return `${path}/dictionary 仅能用于枚举字段。`;
  if (type === "array") {
    if (!isRecord(field.items)) return `${path}/items 必须定义数组元素类型。`;
    const error = fieldError(field.items, `${path}/items`, ids);
    if (error) return error;
  }
  if (type === "object") {
    if (!Array.isArray(field.properties) || !field.properties.length)
      return `${path}/properties 至少需要一个子字段。`;
    for (const [index, child] of field.properties.entries()) {
      const error = fieldError(child, `${path}/properties/${index}`, ids);
      if (error) return error;
    }
  }
  for (const key of ["minItems", "maxItems", "minLength", "maxLength"]) {
    if (field[key] !== undefined && (!Number.isInteger(field[key]) || Number(field[key]) < 0))
      return `${path}/${key} 必须是非负整数。`;
  }
  return null;
}
export function outputSchemaError(value: unknown): string | null {
  if (!isRecord(value)) return "输出字段定义必须是对象。";
  if (value.schema_version !== 1) return "输出字段定义版本必须为 1。";
  if (
    typeof value.root_type !== "string" ||
    !["object", "array", "text", "number", "boolean", "json"].includes(value.root_type)
  )
    return "输出根类型不支持。";
  if (!Array.isArray(value.fields)) return "输出字段必须是数组。";
  const ids = new Set<string>();
  for (const [index, field] of value.fields.entries()) {
    const error = fieldError(field, `/fields/${index}`, ids);
    if (error) return error;
  }
  if (value.dictionaries !== undefined) {
    if (!isRecord(value.dictionaries)) return "字典定义必须是对象。";
    for (const [id, options] of Object.entries(value.dictionaries)) {
      if (!idPattern.test(id) || !Array.isArray(options) || !options.length)
        return `/dictionaries/${id} 格式错误。`;
      const values = new Set<string>();
      for (const option of options) {
        if (
          !isRecord(option) ||
          typeof option.value !== "string" ||
          typeof option.label !== "string"
        )
          return `/dictionaries/${id} 选项格式错误。`;
        if (values.has(option.value)) return `/dictionaries/${id} 选项不能重复。`;
        values.add(option.value);
      }
    }
  }
  return null;
}
export function isOutputSchema(value: unknown): value is OutputSchema {
  return outputSchemaError(value) === null;
}
export function defaultOutputSchema(): OutputSchema {
  return { schema_version: 1, root_type: "object", fields: [] };
}
export function normalizeOutputSchema(value: unknown): OutputSchema | undefined {
  if (value === undefined || value === null) return undefined;
  const error = outputSchemaError(value);
  if (error) throw new Error(error);
  return structuredClone(value) as OutputSchema;
}
export function invocationProfile(invocation: SetInvocation): string {
  return invocation.profile || invocation.method;
}
