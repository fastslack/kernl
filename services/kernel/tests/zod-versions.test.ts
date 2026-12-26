/**
 * The kernel is on zod 4; extensions already installed bring their own zod 3.
 * Both must publish the same JSON Schema and get the same help with arguments
 * an LLM got slightly wrong. `zod/v3` is the zod 3 code, shipped inside zod 4.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { z as z4 } from "zod";
import { z as z3 } from "zod/v3";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { ModuleRegistry } from "../src/core/module-registry.js";
import type { ToolDefinition } from "../src/core/types.js";
import { outputJsonSchema, zodToJsonSchema } from "../src/core/zod-to-json.js";
import { createMcpServer } from "../src/server.js";
import { coerceCommonZodIssues, defineTool } from "../src/sdk/tool-builder.js";

type Z = typeof z4;
/** The same source text built by each version. What it uses exists in both. */
const VERSIONS: Array<[string, Z]> = [["zod 3", z3 as unknown as Z], ["zod 4", z4]];

const everyKind = (z: Z) => z.object({
  id: z.string().min(1).describe("The id"),
  count: z.number().int().min(1).max(5).describe("How many"),
  force: z.boolean().optional().describe("Skip the check"),
  kind: z.enum(["cv", "letter"]).describe("Which document"),
  tags: z.array(z.string()).describe("Labels"),
  rows: z.array(z.object({ sku: z.string(), qty: z.number().optional() })),
  params: z.record(z.string(), z.unknown()).optional().describe("Parameters"),
  totals: z.record(z.string(), z.number()),
  note: z.string().nullable(),
  parent: z.string().nullable().optional().describe("Null detaches"),
  page: z.number().default(1).describe("Page"),
  limit: z.number().optional().default(20),
  labels: z.array(z.string()).default([]),
  meta: z.object({ a: z.string().default("x") }).strict().optional(),
  clamped: z.number().transform((n) => Math.min(n, 9)).describe("Clamped").optional(),
  even: z.number().refine((n) => n % 2 === 0, "must be even"),
  piped: z.string().pipe(z.string().min(2)),
  ids: z.preprocess((v) => (typeof v === "string" ? v.split(",") : v), z.array(z.string())).optional().describe("Ids"),
  extra: z.unknown().optional(),
  raw: z.any().optional(),
  either: z.union([z.string(), z.number()]).describe("One or the other"),
  yes: z.literal(true),
});

describe("JSON Schema of a tool, whichever zod built it", () => {
  it("is the same for zod 3 and zod 4", () => {
    const [three, four] = VERSIONS.map(([, z]) => zodToJsonSchema(everyKind(z)));
    expect(four).toEqual(three);
  });

  for (const [name, z] of VERSIONS) {
    it(`${name}: loses no type, description, default or required key`, () => {
      const json = zodToJsonSchema(everyKind(z)) as { properties: Record<string, unknown>; required: string[] };
      expect(json.properties).toMatchObject({
        id: { type: "string", description: "The id" },
        count: { type: "number", description: "How many" },
        force: { type: "boolean", description: "Skip the check" },
        kind: { type: "string", enum: ["cv", "letter"], description: "Which document" },
        tags: { type: "array", items: { type: "string" }, description: "Labels" },
        rows: { type: "array", items: { type: "object", properties: { sku: { type: "string" }, qty: { type: "number" } }, required: ["sku"] } },
        params: { type: "object", description: "Parameters" },
        totals: { type: "object", additionalProperties: { type: "number" } },
        note: { type: "string" },
        page: { type: "number", default: 1, description: "Page" },
        limit: { type: "number", default: 20 },
        labels: { type: "array", items: { type: "string" }, default: [] },
        clamped: { type: "number", description: "Clamped" },
        piped: { type: "string" },
        ids: { type: "array", items: { type: "string" }, description: "Ids" },
      });
      expect(json.required).toEqual(["id", "count", "kind", "tags", "rows", "totals", "note", "even", "piped", "either", "yes"]);
    });

    it(`${name}: a bridged MCP tool keeps its raw schema, and z.unknown() / z.any() advertise no output`, () => {
      const raw = { type: "object", properties: { q: { type: "string" } }, required: ["q"] };
      expect(zodToJsonSchema(z.any().describe(JSON.stringify(raw)))).toEqual(raw);
      expect(outputJsonSchema(z.unknown())).toBeUndefined();
      expect(outputJsonSchema(z.any())).toBeUndefined();
      expect(outputJsonSchema(z.object({ n: z.number() }))).toMatchObject({ required: ["n"] });
    });

    it(`${name}: requires exactly the keys the schema rejects an object without`, () => {
      const fields = {
        unknown: z.unknown(), any: z.any(), optionalUnknown: z.unknown().optional(), string: z.string(),
        nullable: z.string().nullable(), defaulted: z.string().default("x"), caught: z.string().catch("x"),
      };
      for (const [key, field] of Object.entries(fields)) {
        const schema = z.object({ [key]: field });
        const required = (zodToJsonSchema(schema).required as string[] | undefined)?.includes(key) ?? false;
        expect([key, required]).toEqual([key, !schema.safeParse({}).success]);
      }
    });
  }
});

const forgiving = (z: Z) => z.object({
  n: z.number().int().optional(),
  page: z.number().default(1),
  b: z.boolean().optional(),
  at: z.array(z.number()).optional(),
  size: z.tuple([z.number(), z.number()]).optional(),
  material: z.object({ color: z.string() }).optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  track: z.object({ keys: z.array(z.number()) }).optional(),
  shape: z.enum(["box", "ball"]).optional(),
});

const RESCUED: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
  ["a number", { n: "7", page: " 2 " }, { n: 7, page: 2 }],
  ["a boolean", { b: "true" }, { b: true, page: 1 }],
  ["an array", { at: "[5, 8, 4]" }, { at: [5, 8, 4], page: 1 }],
  ["a tuple", { size: "[3, 2]" }, { size: [3, 2], page: 1 }],
  ["an object", { material: '{"color":"red"}' }, { material: { color: "red" }, page: 1 }],
  ["a record", { params: '{"a":1}' }, { params: { a: 1 }, page: 1 }],
  ["a nested array", { track: { keys: "[1,2]" } }, { track: { keys: [1, 2] }, page: 1 }],
];
const REFUSED: Array<[string, Record<string, unknown>]> = [
  ["prose where a number goes", { n: "soon" }],
  ["an object where an array goes", { at: '{"x":1}' }],
  ["an array where a record goes", { params: "[1]" }],
  ["an invented enum value", { shape: "dodecahedron" }],
  ["a fraction where an integer goes", { n: 1.5 }],
];

describe("arguments sent as text, whichever zod built the tool", () => {
  let client: Client | undefined;
  afterEach(async () => { await client?.close(); client = undefined; });

  /** Over MCP, through the kernel's real dispatch. */
  async function call(tool: ToolDefinition, args: Record<string, unknown>) {
    const registry = { getAllTools: () => [tool], getAllResourceProviders: () => [] } as unknown as ModuleRegistry;
    const server = createMcpServer(registry, undefined, { enableTasks: false });
    client = new Client({ name: "zod-versions-test", version: "1.0.0" });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    return client.callTool({ name: tool.name, arguments: args });
  }

  for (const [name, z] of VERSIONS) {
    const seen: unknown[] = [];
    const tool: ToolDefinition = {
      name: "kernel_demo_args",
      description: "demo",
      inputSchema: forgiving(z),
      async handler(args) { seen.push(args); return { content: [{ type: "text", text: "ok" }] }; },
    };

    for (const [what, sent, received] of RESCUED) {
      it(`${name}: rescues ${what}`, async () => {
        seen.length = 0;
        await call(tool, sent);
        expect(seen).toEqual([received]);
      });
    }

    for (const [what, sent] of REFUSED) {
      it(`${name}: still refuses ${what}`, async () => {
        seen.length = 0;
        const failed = await call(tool, sent).then((r) => r.isError === true, () => true);
        expect([failed, seen]).toEqual([true, []]);
      });
    }

    it(`${name}: a missing field is not something to rescue`, () => {
      const r = z.object({ id: z.string() }).safeParse({});
      expect(coerceCommonZodIssues({}, r.error!.issues)).toBeNull();
    });
  }

  it("defineTool rescues on the paths that call its handler directly, and explains what it cannot", async () => {
    const tool = defineTool({
      name: "kernel_demo_direct",
      description: "demo",
      schema: forgiving(z4),
      handler: async (input) => ({ content: [{ type: "text", text: JSON.stringify(input) }] }),
    });
    expect((await tool.handler({ params: '{"a":1}', n: "3" })).content[0]).toEqual({ type: "text", text: '{"n":3,"page":1,"params":{"a":1}}' });
    const bad = await tool.handler({ n: "soon" });
    expect(bad.isError).toBe(true);
    expect(bad.content[0]).toEqual({ type: "text", text: "Invalid input: n: Invalid input: expected number, received string" });
  });
});
