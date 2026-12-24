import { describe, expect, it } from "bun:test";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { ModuleRegistry } from "../src/core/module-registry.js";
import type { ToolDefinition } from "../src/core/types.js";
import { createMcpServer } from "../src/server.js";

/**
 * A client that has listed the tools refuses a result without structuredContent
 * from any tool that advertised an output schema. `outputSchema: z.unknown()`
 * promises nothing, so it must not be advertised.
 */

const tool = (name: string, outputSchema: z.ZodType<unknown>, structuredContent?: unknown): ToolDefinition => ({
  name,
  description: name,
  inputSchema: z.object({}),
  outputSchema,
  async handler() {
    return { content: [{ type: "text" as const, text: "done" }], ...(structuredContent !== undefined ? { structuredContent } : {}) };
  },
});

async function connect(tools: ToolDefinition[]): Promise<Client> {
  const registry = { getAllTools: () => tools, getAllResourceProviders: () => [] } as unknown as ModuleRegistry;
  const server = createMcpServer(registry, undefined, { enableTasks: false });
  const client = new Client({ name: "output-schema-test", version: "1.0.0" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return client;
}

describe("advertised output schemas", () => {
  it("a tool that declares z.unknown() or z.any() can answer in plain text", async () => {
    const client = await connect([tool("kernel_demo_unknown", z.unknown()), tool("kernel_demo_any", z.any())]);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.outputSchema)).toEqual([undefined, undefined]);
    for (const { name } of tools) {
      const r = await client.callTool({ name, arguments: {} });
      expect(r.content).toEqual([{ type: "text", text: "done" }]);
    }
  });

  it("a real output schema is still advertised and its data delivered", async () => {
    const client = await connect([tool("kernel_demo_typed", z.object({ deleted: z.number() }), { deleted: 3 })]);
    const { tools } = await client.listTools();
    expect(tools[0].outputSchema).toMatchObject({ type: "object", required: ["deleted"] });
    expect((await client.callTool({ name: "kernel_demo_typed", arguments: {} })).structuredContent).toEqual({ deleted: 3 });
  });
});
