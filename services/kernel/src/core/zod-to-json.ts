import type { ZodType } from "zod";

/**
 * Minimal Zod → JSON Schema converter for MCP tool input schemas.
 * Handles the subset of Zod types we actually use in tool definitions.
 *
 * Types are told apart by the node's own definition, never `instanceof`: the
 * kernel's bundle carries its own copy of zod and every extension resolves
 * another, so `instanceof ZodObject` was false for every extension tool and
 * each one was published with an empty schema — agents had to guess parameter
 * names. That other copy may also be another major: the kernel is on zod 4,
 * extensions already installed bring zod 3. `kindOf` reads both.
 */
export function zodToJsonSchema(schema: ZodType<unknown>): Record<string, unknown> {
  return convertType(schema);
}

/**
 * The output schema to advertise for a tool, if it declares a real one.
 * `z.unknown()` and `z.any()` say nothing about the result, yet advertising
 * them makes MCP clients demand a `structuredContent` the tool never sends.
 */
export function outputJsonSchema(schema: ZodType<unknown> | undefined): Record<string, unknown> | undefined {
  if (!schema) return undefined;
  const kind = kindOf(schema as unknown as ZodNode);
  if (kind === "unknown" || kind === "any") return undefined;
  return zodToJsonSchema(schema);
}

/** The bits of a zod node read here, from whichever zod copy (3 or 4) built it. */
interface ZodNode {
  _def: {
    /** zod 3: "ZodString", "ZodObject", … */
    typeName?: string;
    /** zod 4: the kind itself ("string", "object", …). zod 3: an array's element. */
    type?: string | ZodNode;
    innerType?: ZodNode;
    valueType?: ZodNode;
    /** zod 3 keeps a function here, zod 4 the value. */
    defaultValue?: unknown;
    /** zod 3: what an effect (refine, transform, preprocess) wraps. */
    schema?: ZodNode;
    /** zod 3: an enum's options. */
    values?: readonly string[];
    /** zod 4: an enum's options. */
    entries?: Record<string, string>;
    /** zod 4: an array's element. */
    element?: ZodNode;
    /** Both ends of a pipe. zod 4 builds transform and preprocess out of one. */
    in?: ZodNode;
    out?: ZodNode;
  };
  /** zod 4 only. `optin` is unset when an object must carry the key. */
  _zod?: { optin?: string };
  description?: string;
  shape?: Record<string, ZodNode>;
  isOptional?: () => boolean;
}

/** What a node is, in zod 4's words. Undefined for anything that is not a zod node. */
function kindOf(node: ZodNode | undefined): string | undefined {
  const def = node?._def;
  if (def?.typeName) {
    const kind = def.typeName.replace(/^Zod/, "").toLowerCase();
    return kind === "pipeline" ? "pipe" : kind;
  }
  return typeof def?.type === "string" ? def.type : undefined;
}

/**
 * Whether an object may leave the key out. `isOptional()` asks if `undefined`
 * is accepted, which in zod 4 is no longer the same thing: a bare `z.unknown()`
 * takes `undefined` but rejects an object without the key.
 */
function mayBeAbsent(node: ZodNode): boolean {
  return node._zod ? node._zod.optin !== undefined : node.isOptional?.() ?? false;
}

function convertType(schema: ZodType<unknown>): Record<string, unknown> {
  const node = schema as unknown as ZodNode;
  const result = convertNode(node);
  if (node.description && !result.description && kindOf(node) !== "any") {
    result.description = node.description;
  }
  return result;
}

function convertNode(node: ZodNode): Record<string, unknown> {
  const def = node?._def ?? {};
  const inner = (n: ZodNode | undefined) => (n ? convertType(n as unknown as ZodType<unknown>) : {});

  switch (kindOf(node)) {
    // A transform/refine (e.g. the SDK's limitArg) accepts what its inner type accepts.
    case "effects":
      return inner(def.schema);
    // The caller sends the input end, unless that end is a preprocess function.
    case "pipe":
      return inner(kindOf(def.in) === "transform" ? def.out : def.in);
    // `.optional().default(n)` nests an optional inside the default; object
    // properties unwrap their own optionals below.
    case "optional":
    case "nullable":
      return inner(def.innerType);
    case "default": {
      const result = inner(def.innerType);
      result.default = typeof def.defaultValue === "function" ? def.defaultValue() : def.defaultValue;
      return result;
    }
    case "object": {
      const shape = node.shape ?? {};
      const properties: Record<string, unknown> = {};
      const required: string[] = [];
      for (const [key, value] of Object.entries(shape)) {
        properties[key] = convertType(value as unknown as ZodType<unknown>);
        // A field with a default is optional to the caller too.
        if (!mayBeAbsent(value)) required.push(key);
      }
      const result: Record<string, unknown> = { type: "object", properties };
      if (required.length > 0) result.required = required;
      return result;
    }
    case "string":
      return { type: "string" };
    case "number":
      return { type: "number" };
    case "boolean":
      return { type: "boolean" };
    case "enum":
      return { type: "string", enum: [...(def.values ?? Object.values(def.entries ?? {}))] };
    case "array":
      return { type: "array", items: inner(def.element ?? (def.type as ZodNode | undefined)) };
    case "record":
      return { type: "object", additionalProperties: def.valueType ? inner(def.valueType) : true };
    case "any": {
      // MCP Bridge tools store the raw JSON Schema in the description field.
      // If description is valid JSON, use it directly as the input schema.
      const desc = node.description;
      if (desc) {
        try {
          const raw = JSON.parse(desc);
          if (raw && typeof raw === "object") {
            const parsed = raw as Record<string, unknown>;
            // Anthropic API requires input_schema.type — ensure it's always present.
            if (!("type" in parsed)) parsed.type = "object";
            if (!("properties" in parsed)) parsed.properties = {};
            return parsed;
          }
        } catch {
          // not JSON — ignore
        }
      }
      return { type: "object", properties: {}, additionalProperties: true };
    }
    default:
      // Always emit a valid typed schema, never an empty {}.
      return { type: "object", properties: {}, additionalProperties: true };
  }
}
