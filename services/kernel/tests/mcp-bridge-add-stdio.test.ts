import { describe, it, expect } from "bun:test";
import { Database } from "bun:sqlite";
import { runMigrations } from "../src/core/db/migrations.js";
import { mcpMigrations } from "../assets/extensions/ai/mcp-bridge/_module/migrations/001_mcp.js";
import { McpStore } from "../assets/extensions/ai/mcp-bridge/_module/store.js";
import { view } from "../assets/extensions/ai/mcp-bridge/_module/rpc-actions.js";
import {
  parseStdioInput,
  parseEnvLines,
  splitCommandLine,
  suggestStdioName,
} from "../assets/extensions/ai/mcp-bridge/frontend/src/command.js";

function spec(text: string) {
  const r = parseStdioInput(text);
  if (!r.ok) throw new Error(r.error);
  return r.spec;
}

describe("parseStdioInput — command lines", () => {
  it("splits a plain npx line and names it after the package", () => {
    expect(spec("npx -y @upstash/context7-mcp")).toEqual({
      name: "context7",
      command: "npx",
      args: ["-y", "@upstash/context7-mcp"],
      env: {},
    });
  });

  it("keeps a quoted argument whole", () => {
    expect(spec(`npx -y @modelcontextprotocol/server-filesystem "/Users/me/My Files"`).args).toEqual([
      "-y",
      "@modelcontextprotocol/server-filesystem",
      "/Users/me/My Files",
    ]);
  });

  it("reads leading KEY=value pairs as the environment, with or without env", () => {
    const a = spec("API_KEY=abc REGION=eu npx -y some-mcp");
    expect(a.env).toEqual({ API_KEY: "abc", REGION: "eu" });
    expect(a.command).toBe("npx");
    const b = spec("env API_KEY=abc uvx some-mcp");
    expect(b.env).toEqual({ API_KEY: "abc" });
    expect(b.command).toBe("uvx");
  });

  it("joins a line continued with a backslash", () => {
    expect(spec("npx -y \\\n  some-mcp --flag").args).toEqual(["-y", "some-mcp", "--flag"]);
  });

  it("sends a URL to the other tab instead of running it", () => {
    const r = parseStdioInput("https://mcp.example.com/mcp");
    expect(r.ok).toBe(false);
  });

  it("rejects an empty box", () => {
    expect(parseStdioInput("   ").ok).toBe(false);
  });
});

describe("parseStdioInput — README JSON blocks", () => {
  it("reads a full mcpServers block and takes its name", () => {
    const s = spec(
      JSON.stringify({
        mcpServers: {
          "brave-search": { command: "npx", args: ["-y", "brave-mcp"], env: { BRAVE_API_KEY: "k" } },
        },
      }),
    );
    expect(s).toEqual({ name: "brave-search", command: "npx", args: ["-y", "brave-mcp"], env: { BRAVE_API_KEY: "k" } });
  });

  it("reads a VS Code style servers block", () => {
    expect(spec(`{"servers":{"pw":{"command":"npx","args":["@playwright/mcp@latest"]}}}`).name).toBe("pw");
  });

  it("reads the bare entry a README shows without its braces", () => {
    const s = spec(`"context7": { "command": "npx", "args": ["-y", "@upstash/context7-mcp"] },`);
    expect(s.name).toBe("context7");
    expect(s.command).toBe("npx");
  });

  it("reads a lone server object and derives the name", () => {
    expect(spec(`{"command":"uvx","args":["mcp-server-git"]}`).name).toBe("git");
  });

  it("says so when the block is a remote server", () => {
    const r = parseStdioInput(`{"mcpServers":{"x":{"url":"https://mcp.example.com/mcp"}}}`);
    expect(r.ok).toBe(false);
  });

  it("says so when the JSON is broken", () => {
    expect(parseStdioInput(`{"mcpServers": {`).ok).toBe(false);
  });
});

describe("suggestStdioName", () => {
  it("falls back to the scope when the package is only called mcp", () => {
    expect(suggestStdioName("npx", ["@playwright/mcp@latest"])).toBe("playwright");
  });
  it("drops the server- prefix and a pinned version", () => {
    expect(suggestStdioName("npx", ["-y", "@modelcontextprotocol/server-filesystem@1.2.0", "/tmp"])).toBe("filesystem");
  });
  it("uses the image name for docker run", () => {
    expect(suggestStdioName("docker", ["run", "-i", "--rm", "ghcr.io/github/github-mcp-server:latest"])).toBe("github");
  });
  it("uses the binary when it is not a runner", () => {
    expect(suggestStdioName("/usr/local/bin/terraform-mcp-server", ["stdio"])).toBe("terraform");
  });
  it("always yields something mcp.add accepts, or nothing", () => {
    for (const [c, a] of [["npx", ["---"]], ["./@@", []], ["node", ["server.js"]]] as const) {
      const n = suggestStdioName(c, [...a]);
      expect(n === "" || /^[a-z0-9][a-z0-9_-]*$/.test(n)).toBe(true);
    }
  });
});

describe("splitCommandLine / parseEnvLines", () => {
  it("keeps an empty quoted argument", () => {
    expect(splitCommandLine(`run "" x`)).toEqual(["run", "", "x"]);
  });
  it("reads KEY=value lines, skipping comments, blanks and junk", () => {
    expect(parseEnvLines(`# keys\nA=1\n\nexport B="two words"\nnot a pair\n9X=no\nC=a=b`)).toEqual({
      A: "1",
      B: "two words",
      C: "a=b",
    });
  });
});

describe("mcp RPC view", () => {
  it("returns which env and header keys are set, never their values", () => {
    const db = new Database(":memory:");
    runMigrations(db as never, "mcp-bridge", mcpMigrations);
    const store = new McpStore(db as never);
    const row = store.create({
      name: "search",
      transport: "stdio",
      command: "npx",
      args: ["-y", "some-mcp"],
      env: { API_KEY: "sk-very-secret" },
      headers: { Authorization: "Bearer also-secret" },
    });
    const out = view(store, store.get(row.id)!);
    expect(out.env).toEqual({ API_KEY: "" });
    expect(out.headers).toEqual({ Authorization: "" });
    expect(JSON.stringify(out)).not.toContain("secret");
    expect(out.command).toBe("npx");
    expect(out.tool_count).toBe(0);
    // The stored row still carries the real value for the connect path.
    expect(store.get(row.id)!.env).toEqual({ API_KEY: "sk-very-secret" });
  });

  it("leaves a server without env or headers as null", () => {
    const db = new Database(":memory:");
    runMigrations(db as never, "mcp-bridge", mcpMigrations);
    const store = new McpStore(db as never);
    const row = store.create({ name: "remote", transport: "http", url: "https://a.test/mcp" });
    const out = view(store, store.get(row.id)!);
    expect(out.env).toBeNull();
    expect(out.headers).toBeNull();
  });
});

describe("catalog", () => {
  it("gives every entry a unique name mcp.add accepts, and exactly one way to connect", async () => {
    const { CATALOG, CATEGORIES } = await import("../assets/extensions/ai/mcp-bridge/frontend/src/catalog.js");
    const categories = new Set(CATEGORIES.map((c) => c.id));
    const ids = new Set<string>();
    for (const e of CATALOG) {
      expect(/^[a-z0-9][a-z0-9_-]*$/.test(e.id)).toBe(true);
      expect(ids.has(e.id)).toBe(false);
      ids.add(e.id);
      expect(categories.has(e.category)).toBe(true);
      expect(Boolean(e.url) !== Boolean(e.command)).toBe(true);
      expect(e.repo.startsWith("https://github.com/")).toBe(true);
      if (e.url) {
        expect(new URL(e.url).protocol).toBe("https:");
        expect(e.env).toBeUndefined();
      }
    }
  });

  it("holds only commands the add form can read", async () => {
    const { CATALOG, runnerOf } = await import("../assets/extensions/ai/mcp-bridge/frontend/src/catalog.js");
    for (const e of CATALOG.filter((x) => x.command)) {
      const s = spec(e.command!);
      expect(s.command).toBe(runnerOf(e));
      expect(s.args.length).toBeGreaterThan(0);
      // Keys go in `env`, never inline where they would be shown and stored as arguments.
      expect(s.env).toEqual({});
    }
  });

  it("searches by every word, within a category", async () => {
    const { searchCatalog } = await import("../assets/extensions/ai/mcp-bridge/frontend/src/catalog.js");
    expect(searchCatalog("postgres", "all").map((e) => e.id)).toEqual(["neon"]);
    expect(searchCatalog("", "browser").map((e) => e.id)).toEqual(["playwright", "chrome-devtools"]);
    expect(searchCatalog("navegador", "data")).toEqual([]);
  });
});
