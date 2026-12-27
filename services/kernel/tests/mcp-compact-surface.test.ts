import { afterEach, describe, expect, it } from "bun:test";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { ModuleRegistry } from "../src/core/module-registry.js";
import type { ToolDefinition } from "../src/core/types.js";
import { buildToolDescribe, buildToolSearch } from "../src/modules/meta/index.js";
import { createMcpServer, type CreateMcpServerOptions } from "../src/server.js";

/**
 * The compact MCP surface (LIFEKERNL_MCP_TOOLS=compact): a client sees only the
 * discovery trio and reaches every other tool through kernel_tool_call, which
 * runs the same dispatch a direct call does.
 */

const echo: ToolDefinition = {
  name: "kernel_demo_echo",
  description: "Echo the given text back.",
  inputSchema: z.object({ text: z.string() }),
  tags: ["demo"],
  async handler(input) {
    const { text } = input as { text: string };
    return { content: [{ type: "text" as const, text }], structuredContent: { echoed: text } };
  },
};

const tasks: ToolDefinition = {
  name: "kernel_tasks_list",
  description: "List open tasks.",
  inputSchema: z.object({}),
  tags: ["tasks"],
  async handler() {
    return { content: [{ type: "text" as const, text: "no tasks" }] };
  },
};

function registryWith(): ModuleRegistry {
  const tools: ToolDefinition[] = [echo, tasks];
  const catalog = () => tools;
  tools.push(buildToolSearch(catalog), buildToolDescribe(catalog));
  return { getAllTools: () => tools, getAllResourceProviders: () => [] } as unknown as ModuleRegistry;
}

async function connect(opts: CreateMcpServerOptions = {}): Promise<Client> {
  const server = createMcpServer(registryWith(), undefined, { enableTasks: false, ...opts });
  const client = new Client({ name: "compact-test", version: "1.0.0" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return client;
}

const text = (r: unknown) =>
  (((r as { content?: unknown }).content ?? []) as Array<{ type: string; text?: string }>).map((c) => c.text ?? "").join("");

afterEach(() => {
  delete process.env.LIFEKERNL_MCP_TOOLS;
});

describe("compact MCP tool surface", () => {
  it("lists only search, describe and call", async () => {
    const client = await connect({ toolSurface: "compact" });
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["kernel_tool_call", "kernel_tool_describe", "kernel_tool_search"]);
    await client.close();
  });

  it("marks search and describe read-only and documents every parameter", async () => {
    const client = await connect({ toolSurface: "compact" });
    const { tools } = await client.listTools();
    for (const t of tools) {
      const props = (t.inputSchema.properties ?? {}) as Record<string, { description?: string }>;
      for (const [k, p] of Object.entries(props)) expect(`${t.name}.${k}: ${p.description ?? ""}`).not.toEndWith(": ");
    }
    const byName = new Map(tools.map((t) => [t.name, t]));
    expect(byName.get("kernel_tool_search")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("kernel_tool_describe")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("kernel_tool_call")?.annotations?.readOnlyHint).toBe(false);
    await client.close();
  });

  it("lets kernel_tool_call arguments hold any JSON value and bounds the search limit", async () => {
    const client = await connect({ toolSurface: "compact" });
    const { tools } = await client.listTools();
    const byName = new Map(tools.map((t) => [t.name, t]));
    const callArgs = (byName.get("kernel_tool_call")?.inputSchema.properties as Record<string, Record<string, unknown>>).arguments;
    expect(callArgs.type).toBe("object");
    expect(callArgs.additionalProperties).toBe(true);
    const limit = (byName.get("kernel_tool_search")?.inputSchema.properties as Record<string, Record<string, unknown>>).limit;
    expect(limit).toMatchObject({ type: "integer", minimum: 1, maximum: 50, default: 10 });

    const r = await client.callTool({ name: "kernel_tool_call", arguments: { name: "kernel_tool_search", arguments: { query: "echo", limit: 1 } } });
    expect(r.isError).toBeFalsy();
    await client.close();
  });

  it("is enabled by LIFEKERNL_MCP_TOOLS=compact", async () => {
    process.env.LIFEKERNL_MCP_TOOLS = "compact";
    const client = await connect();
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(3);
    await client.close();
  });

  it("keeps the full surface by default, without kernel_tool_call", async () => {
    const client = await connect();
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toContain("kernel_demo_echo");
    expect(names).not.toContain("kernel_tool_call");
    await client.close();
  });

  it("runs a hidden tool through kernel_tool_call with its own result", async () => {
    const client = await connect({ toolSurface: "compact" });
    const r = await client.callTool({ name: "kernel_tool_call", arguments: { name: "kernel_demo_echo", arguments: { text: "hola" } } });
    expect(r.isError).toBeFalsy();
    expect(text(r)).toBe("hola");
    expect(r.structuredContent).toEqual({ echoed: "hola" });
    await client.close();
  });

  it("accepts a call without arguments for a tool that takes none", async () => {
    const client = await connect({ toolSurface: "compact" });
    const r = await client.callTool({ name: "kernel_tool_call", arguments: { name: "kernel_tasks_list" } });
    expect(r.isError).toBeFalsy();
    expect(text(r)).toBe("no tasks");
    await client.close();
  });

  it("reports unknown tools, bad arguments and self-calls as errors", async () => {
    const client = await connect({ toolSurface: "compact" });
    const unknown = await client.callTool({ name: "kernel_tool_call", arguments: { name: "kernel_nope" } });
    expect(unknown.isError).toBe(true);
    expect(text(unknown)).toContain("Unknown tool: kernel_nope");

    const bad = await client.callTool({ name: "kernel_tool_call", arguments: { name: "kernel_demo_echo", arguments: { text: 5 } } });
    expect(bad.isError).toBe(true);

    const self = await client.callTool({ name: "kernel_tool_call", arguments: { name: "kernel_tool_call", arguments: {} } });
    expect(self.isError).toBe(true);
    expect(text(self)).toContain("kernel_tool_call");
    await client.close();
  });

  it("still answers a direct call to a tool it does not list", async () => {
    const client = await connect({ toolSurface: "compact" });
    const r = await client.callTool({ name: "kernel_demo_echo", arguments: { text: "directo" } });
    expect(text(r)).toBe("directo");
    await client.close();
  });
});
