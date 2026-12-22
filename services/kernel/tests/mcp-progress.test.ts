import { expect, it } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import type { ModuleRegistry } from "../src/core/module-registry.js";
import { createMcpServer } from "../src/server.js";
import { getRequestContext } from "../src/core/request-context.js";
import { textResult } from "../src/core/helpers.js";
import { defineTool } from "../src/core/tool-builder.js";

// A client that hears nothing drops a long call; a meeting is minutes of silence without this.
it("a long tool reports progress to a client that asked for it", async () => {
  const slow = defineTool({
    name: "kernel_test_slow", description: "slow", schema: z.object({}),
    handler: async () => {
      const { reportProgress } = getRequestContext();
      reportProgress?.("round 1 of 2: Writer");
      return textResult(reportProgress ? "reported" : "nobody listening");
    },
  });
  const server = createMcpServer({ getAllTools: () => [slow], getAllResourceProviders: () => [] } as unknown as ModuleRegistry, undefined, { enableTasks: false });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t", version: "1" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const heard: string[] = [];
  const text = (r: unknown) => (r as { content: Array<{ text: string }> }).content[0]!.text;
  expect(text(await client.callTool({ name: slow.name, arguments: {} }, undefined, { onprogress: (p) => heard.push(p.message ?? "") }))).toContain("reported");
  expect(heard).toEqual(["round 1 of 2: Writer"]);
  expect(text(await client.callTool({ name: slow.name, arguments: {} }))).toContain("nobody listening");
  await client.close();
});
