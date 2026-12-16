/**
 * Reads what an operator pastes to add a local (stdio) MCP server.
 *
 * Every MCP server's README offers the same two things: a command line
 * (`npx -y @upstash/context7-mcp`) or a JSON block for a client's config
 * (`{"mcpServers": {"context7": {"command": "npx", "args": [...]}}}`). The add
 * form takes either in one box, so nobody has to split a command into fields
 * by hand.
 */

export interface StdioSpec {
  /** Suggested tool prefix; empty when nothing sensible can be derived. */
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
}

export type StdioParse = { ok: true; spec: StdioSpec } | { ok: false; error: string; /** Names the message in the page dictionary: `err.cmd.<code>`. */ code: string };

/** Splits a command line on spaces, keeping quoted stretches whole. */
export function splitCommandLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  let open = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === "\\" && quote === '"' && i + 1 < line.length) cur += line[++i];
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      open = true;
    } else if (ch === "\\" && i + 1 < line.length) {
      cur += line[++i];
      open = true;
    } else if (/\s/.test(ch)) {
      if (open || cur) out.push(cur);
      cur = "";
      open = false;
    } else {
      cur += ch;
    }
  }
  if (open || cur) out.push(cur);
  return out;
}

const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** `KEY=value` per line; blank lines and `#` comments are skipped. */
export function parseEnvLines(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/^export\s+/, "");
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!ENV_KEY.test(key)) continue;
    let value = line.slice(eq + 1).trim();
    if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.at(-1) === value[0]) {
      value = value.slice(1, -1);
    }
    env[key] = value;
  }
  return env;
}

/** A tool prefix from the package or binary a command runs: `@upstash/context7-mcp` → context7. */
export function suggestStdioName(command: string, args: string[]): string {
  const runners = new Set(["npx", "bunx", "uvx", "pnpm", "yarn", "uv", "docker", "node", "bun", "python", "python3", "deno"]);
  const skip = new Set(["run", "dlx", "exec", "tool", "x"]);
  const parts = (s: string) => s.replace(/\\/g, "/").split("/").filter(Boolean);
  const clean = (s: string) =>
    s
      .replace(/^@/, "")
      .replace(/@[^/]*$/, "")           // a pinned version: pkg@1.2.3
      .replace(/:[^/]*$/, "")           // a docker tag: image:latest
      .replace(/\.(js|mjs|cjs|ts|py)$/i, "")
      .replace(/(^|[-_])(mcp|server)(?=$|[-_])/gi, "")
      .replace(/[^A-Za-z0-9_-]+/g, "-")
      .replace(/^[-_]+|[-_]+$/g, "")
      .toLowerCase();

  let segments = parts(command);
  if (runners.has(segments.at(-1) ?? "")) {
    const target = args.find((a) => !a.startsWith("-") && !skip.has(a));
    if (target) segments = parts(target);
  }
  // The last segment names the server; when it is only "mcp" or "server"
  // (@playwright/mcp), the scope or folder before it does.
  for (let i = segments.length - 1; i >= 0; i--) {
    const name = clean(segments[i]);
    if (/^[a-z0-9]/.test(name)) return name;
  }
  return "";
}

function fromObject(obj: unknown, name: string): StdioParse {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return { ok: false, error: "El JSON no describe un servidor.", code: "no_server" };
  }
  const o = obj as Record<string, unknown>;
  if (typeof o.url === "string" && typeof o.command !== "string") {
    return { ok: false, error: "Ese bloque es de un servidor por URL: usá la pestaña «Por URL».", code: "is_url_block" };
  }
  if (typeof o.command !== "string" || !o.command.trim()) {
    return { ok: false, error: "Al JSON le falta el campo \"command\".", code: "no_command_field" };
  }
  const args = Array.isArray(o.args) ? o.args.map(String) : [];
  const env: Record<string, string> = {};
  if (o.env && typeof o.env === "object" && !Array.isArray(o.env)) {
    for (const [k, v] of Object.entries(o.env as Record<string, unknown>)) env[k] = String(v ?? "");
  }
  const command = o.command.trim();
  return { ok: true, spec: { name: name || suggestStdioName(command, args), command, args, env } };
}

/** A command line or a client-config JSON block, as pasted from a README. */
export function parseStdioInput(text: string): StdioParse {
  const src = text.trim();
  if (!src) return { ok: false, error: "Pegá el comando o el bloque JSON del README.", code: "empty" };

  if (src.startsWith("{") || src.startsWith('"')) {
    let parsed: unknown;
    try {
      // READMEs often show only the inner entry: "name": { "command": … }
      parsed = JSON.parse(src.startsWith("{") ? src : `{${src.replace(/,\s*$/, "")}}`);
    } catch {
      return { ok: false, error: "El JSON no se pudo leer: revisá comas y llaves.", code: "bad_json" };
    }
    const root = parsed as Record<string, unknown>;
    if (typeof root?.command === "string") return fromObject(root, "");
    const table = (root?.mcpServers ?? root?.servers ?? root) as Record<string, unknown>;
    const entries = table && typeof table === "object" ? Object.entries(table) : [];
    const hit = entries.find(([, v]) => v && typeof v === "object" && !Array.isArray(v));
    if (!hit) return { ok: false, error: "El JSON no describe un servidor.", code: "no_server" };
    const clean = hit[0].replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^[-_]+|[-_]+$/g, "");
    return fromObject(hit[1], clean);
  }

  const tokens = splitCommandLine(src.replace(/\\\r?\n/g, " "));
  const env: Record<string, string> = {};
  if (tokens[0] === "env" && tokens.length > 1) tokens.shift();
  // Leading KEY=value pairs, the way a shell reads them.
  while (tokens.length > 1) {
    const eq = tokens[0].indexOf("=");
    if (eq <= 0 || !ENV_KEY.test(tokens[0].slice(0, eq))) break;
    env[tokens[0].slice(0, eq)] = tokens[0].slice(eq + 1);
    tokens.shift();
  }
  const [command, ...args] = tokens;
  if (!command) return { ok: false, error: "Falta el comando.", code: "missing" };
  if (/^https?:\/\//i.test(command)) {
    return { ok: false, error: "Eso es una URL: usá la pestaña «Por URL».", code: "is_url" };
  }
  return { ok: true, spec: { name: suggestStdioName(command, args), command, args, env } };
}
