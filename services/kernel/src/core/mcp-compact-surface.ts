/**
 * The compact MCP tool surface.
 *
 * LifeKernl registers well over a hundred tools. A client that lists them all
 * pays for every schema in its context before the first question, and a
 * model choosing among that many confuses neighbours. With
 * `LIFEKERNL_MCP_TOOLS=compact` the server lists three tools instead: search the
 * catalog, describe one tool, call one tool. Every other tool stays callable
 * — through `kernel_tool_call`, or directly by name — and goes through the
 * same dispatch (permissions, budget, audit, receipts) as before.
 *
 * The descriptions here are written for that client: they name the other two
 * tools, which the full surface does not list as a trio.
 */
import { brandEnv } from "../sdk/brand-env.js";
import { z } from "zod";

export type ToolSurface = "all" | "compact";

export const TOOL_SEARCH = "kernel_tool_search";
export const TOOL_DESCRIBE = "kernel_tool_describe";
export const TOOL_CALL = "kernel_tool_call";

/** `LIFEKERNL_MCP_TOOLS=compact` → compact; anything else keeps every tool listed. */
export function toolSurfaceFromEnv(env: NodeJS.ProcessEnv = process.env): ToolSurface {
  return brandEnv("MCP_TOOLS", env)?.trim().toLowerCase() === "compact" ? "compact" : "all";
}

export const ToolCallInput = z.object({
  name: z
    .string()
    .min(1)
    .describe(
      "Exact name of the tool to run, as returned by kernel_tool_search (for example `kernel_projects_create`). " +
        "Case-sensitive. kernel_tool_call cannot run itself.",
    ),
  arguments: z
    .record(z.string(), z.unknown())
    .optional()
    .describe(
      "Arguments for that tool, matching the inputSchema kernel_tool_describe returned for it. " +
        "Omit it, or pass {}, for a tool that takes no arguments.",
    ),
});

interface CompactOverride {
  title: string;
  description: string;
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean };
  /** Per-parameter JSON Schema replacing what the zod conversion gave (description included). */
  params?: Record<string, Record<string, unknown>>;
}

export const COMPACT_TOOLS: Record<string, CompactOverride> = {
  [TOOL_SEARCH]: {
    title: "Search LifeKernl tools",
    description:
      "Find the LifeKernl tool that does what you need, among over a hundred (agents and offices, projects, chat history, " +
      "the knowledge graph, settings, extensions, and tools added by installed extensions such as tasks or email). " +
      "Start here whenever a request needs data or an action; if you already know the exact tool name, skip it and use " +
      "kernel_tool_describe. Literal match, not semantic: each query word is matched on its own, case-insensitively, " +
      "against every tool's name, description and tags, so use words likely to appear in a tool name (`email`, " +
      "`project`, `agent`) rather than synonyms. Returns the matches ranked by score, each with its description and tags " +
      "but without its argument schema; `total` is how many were returned and `score` only ranks within one response. " +
      "An empty list means nothing matched: try fewer or other words. Next: kernel_tool_describe, then kernel_tool_call.",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    params: {
      query: {
        type: "string",
        description:
          "What you want to do, in a few English keywords (for example `list agents`, `create project`, `install extension`).",
      },
      limit: {
        type: "integer",
        minimum: 1,
        maximum: 50,
        default: 10,
        description: "Maximum number of matches to return. Values outside 1 to 50 are rejected with an error.",
      },
    },
  },
  [TOOL_DESCRIBE]: {
    title: "Describe a LifeKernl tool",
    description:
      "Get one LifeKernl tool's full definition (see the output schema): its description, the JSON Schema of its arguments, " +
      "its output schema when it has one, and its tags. Use it after kernel_tool_search and before kernel_tool_call, so " +
      "the arguments you send match, and read the description to learn whether the tool only reads or also changes data " +
      "or sends messages. It needs the exact name; to find tools use kernel_tool_search instead. A tool it describes can " +
      "still be refused by kernel_tool_call when your permissions or budget do not allow it. Returns an error naming " +
      "the tool when no tool has that name.",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    params: {
      name: {
        type: "string",
        description: "Exact tool name as kernel_tool_search returned it (for example `kernel_agents_list`). Case-sensitive.",
      },
    },
  },
  [TOOL_CALL]: {
    title: "Run a LifeKernl tool",
    description:
      "Run one LifeKernl tool by name and return the target's own text, structured output and errors, unmodified; its " +
      "structured output follows the output schema kernel_tool_describe showed for it. Use it for any tool found with " +
      "kernel_tool_search, after checking its arguments with kernel_tool_describe; to run several tools, call it once " +
      "per tool. What it does depends entirely on the target: many tools only read, others create, change or delete " +
      "records or send messages and emails, so check the target's description first, and confirm with the user before " +
      "running one that deletes data or sends something. The call passes the same permission checks, budget limits and " +
      "audit log as any other tool call. Returns an error, without running anything, when the name is unknown or the " +
      "arguments do not match the target's schema.",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    params: {
      name: {
        type: "string",
        minLength: 1,
        description:
          "Exact name of the tool to run, as kernel_tool_search returned it (for example `kernel_projects_create`). " +
          "Case-sensitive. kernel_tool_call cannot run itself.",
      },
      arguments: {
        type: "object",
        additionalProperties: true,
        description:
          "Arguments for that tool, matching the inputSchema kernel_tool_describe returned for it. Omit it, or pass {}, " +
          "for a tool that takes no arguments.",
      },
    },
  },
};

type Entry = { name: string; description: string; inputSchema: unknown; [k: string]: unknown };

/** Rewrite a listed entry for the compact surface: description, title, annotations and parameter schemas. */
export function compactEntry<T extends Entry>(entry: T): T {
  const o = COMPACT_TOOLS[entry.name];
  if (!o) return entry;
  const schema = JSON.parse(JSON.stringify(entry.inputSchema ?? {})) as { properties?: Record<string, unknown> };
  for (const [k, param] of Object.entries(o.params ?? {})) {
    if (schema.properties?.[k]) schema.properties[k] = param;
  }
  return { ...entry, title: o.title, description: o.description, inputSchema: schema, annotations: { title: o.title, ...o.annotations } };
}
