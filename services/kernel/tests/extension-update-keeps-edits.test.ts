/**
 * Updating an extension keeps what the user changed on the agents, office,
 * schedules and chains it brought, and moves on what nobody touched.
 */
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { runMigrations } from "../src/core/db/migrations.js";
import { agentsMigrations } from "../src/modules/agents/migrations.js";
import { extensionsMigrations } from "../src/modules/extensions/migrations.js";
import { AgentsFacade } from "../src/modules/agents/extension-facade.js";
import { mergeShipped } from "../src/modules/agents/shipped-defaults.js";
import { ExtensionService } from "../src/modules/extensions/service.js";
import { packBundle, makeTempDir } from "../src/modules/extensions/bundle.js";

type Row = Record<string, any>;
const EXT = "com.kernl.test.office";

const lead = {
  slug: "t-lead", name: "Lead", flow_slug: "t-office", role: "manager",
  system_prompt: "v1 prompt", model: "m1", max_tokens: 1000,
  allowed_tools: ["read", "write"], variables: { a: "1" },
  schedules: [{ cron_expression: "0 7 * * *", goal_override: "morning" }],
};
const coder = { slug: "t-coder", name: "Coder", flow_slug: "t-office", system_prompt: "code v1" };
const chain = { source_slug: "t-lead", target_slug: "t-coder", label: "go", delay_ms: 0 };
const office = { slug: "t-office", name: "Test Office", color: "#111111" };

let root: string;
let db: Database;
let service: ExtensionService;
let notices: Array<{ title: string; body: string }>;

async function bundle(version: string, o: { lead?: Row; coder?: Row; chain?: Row; office?: Row } = {}): Promise<string> {
  const src = join(root, `src-${version}`);
  await mkdir(join(src, "backend"), { recursive: true });
  await mkdir(join(src, "seed"), { recursive: true });
  const write = (f: string, v: unknown) => writeFile(join(src, f), typeof v === "string" ? v : JSON.stringify(v));
  await write("extension.json", {
    $schema: "kernl://extension/v1", id: EXT, slug: "t-ext", name: "Test Ext", version, type: "module",
    description: "An extension that brings an office.", author: "Test Suite", license: "MIT", category: "utility", sdk: 1,
    backend: { entry: "backend/index.js" },
    office: "seed/office.json", agents: ["seed/lead.json", "seed/coder.json"], chains: ["seed/chain.json"],
  });
  await write("backend/index.js", "export function createModule() { return { name: 't' }; }\n");
  await write("seed/office.json", { ...office, ...o.office });
  await write("seed/lead.json", { ...lead, ...o.lead });
  await write("seed/coder.json", { ...coder, ...o.coder });
  await write("seed/chain.json", { ...chain, ...o.chain });
  const out = join(root, `${version}.kernl`);
  await packBundle(src, out);
  return out;
}
const file = (f: string) => ({ type: "file" as const, filename: f });
const install = async (b: string) => { await service.installFromBundle(b, file(b)); await service.enable(EXT); };
const update = (b: string) => service.update(b, file(b));

const agent = (slug: string) => db.prepare("SELECT * FROM agents WHERE slug = ?").get(slug) as Row;
const schedules = () => db.prepare("SELECT * FROM agent_schedules WHERE agent_id = ? ORDER BY cron_expression").all(agent("t-lead").id) as Row[];
const chains = () => db.prepare("SELECT * FROM agent_chains").all() as Row[];
const set = (slug: string, col: string, v: string | number) => db.prepare(`UPDATE agents SET ${col} = ? WHERE slug = ?`).run(v, slug);

beforeEach(async () => {
  root = await makeTempDir("ext-keep-edits");
  db = new Database(":memory:");
  db.run("PRAGMA foreign_keys = ON");
  runMigrations(db, "agents", agentsMigrations);
  runMigrations(db, "extensions", extensionsMigrations);
  notices = [];
  service = new ExtensionService(db, {
    extensionsDir: join(root, "data", "extensions"),
    installerDeps: {
      db, skillRegistry: null, agentsFacade: new AgentsFacade(db), notificationRegistry: null, themeSubsystem: null,
      sandboxDriverRegistry: null, llmProviderRegistry: null, notify: (n) => notices.push(n), language: "es",
    },
  });
  await install(await bundle("1.0.0"));
});
afterEach(async () => {
  db.close();
  await rm(root, { recursive: true, force: true });
});

describe("updating an extension that brings agents", () => {
  it("moves everything nobody touched to the new version", async () => {
    const r = await update(await bundle("1.1.0", {
      lead: { system_prompt: "v2 prompt", model: "m2", schedules: [{ cron_expression: "0 8 * * *", goal_override: "morning" }] },
      office: { color: "#222222" }, chain: { delay_ms: 500 },
    }));
    expect(agent("t-lead")).toMatchObject({ system_prompt: "v2 prompt", model: "m2" });
    expect(schedules().map((s) => s.cron_expression)).toEqual(["0 8 * * *"]);
    expect(chains()[0].delay_ms).toBe(500);
    expect((db.prepare("SELECT color FROM agent_flows WHERE id = 't-office'").get() as Row).color).toBe("#222222");
    expect(r.kept).toEqual([]);
    expect(notices).toEqual([]);
  });

  it("keeps the user's prompt and rank, updates the rest, and says so", async () => {
    set("t-lead", "system_prompt", "v1 prompt\n\nmy rules");
    set("t-lead", "rank_id", "rank-x");
    const r = await update(await bundle("1.1.0", { lead: { system_prompt: "v2 prompt", max_tokens: 2000 } }));
    expect(agent("t-lead")).toMatchObject({ system_prompt: "v1 prompt\n\nmy rules", rank_id: "rank-x", max_tokens: 2000 });
    expect(r.kept).toEqual([{ extension_id: EXT, kind: "agent", name: "Lead", fields: ["system_prompt"] }]);
    expect(notices).toHaveLength(1);
    expect(notices[0]!.body).toContain("• Lead: instrucciones");
  });

  it("keeps an edit through several updates, and when switched off and on", async () => {
    set("t-lead", "system_prompt", "mine");
    await update(await bundle("1.1.0", { lead: { system_prompt: "v2" } }));
    await service.disable(EXT);
    await service.enable(EXT);
    await update(await bundle("1.2.0", { lead: { system_prompt: "v3" }, coder: { system_prompt: "code v3" } }));
    expect(agent("t-lead").system_prompt).toBe("mine");
    expect(agent("t-coder").system_prompt).toBe("code v3");
  });

  it("works for installs that predate the record, reading the old version's files", async () => {
    db.run("DELETE FROM extension_shipped_defaults");
    set("t-lead", "system_prompt", "mine");
    db.run("UPDATE agent_chains SET active = 0");
    await update(await bundle("1.1.0", { lead: { system_prompt: "v2", model: "m2" }, coder: { system_prompt: "code v2" } }));
    expect(agent("t-lead")).toMatchObject({ system_prompt: "mine", model: "m2" });
    expect(agent("t-coder").system_prompt).toBe("code v2");
    expect(chains()[0].active).toBe(0);
  });

  it("switching off and on with no record at all changes nothing", async () => {
    db.run("DELETE FROM extension_shipped_defaults");
    set("t-lead", "system_prompt", "mine");
    const before = schedules();
    await service.disable(EXT);
    await service.enable(EXT);
    expect(agent("t-lead").system_prompt).toBe("mine");
    expect(schedules()).toEqual(before);
  });

  it("gives a customised agent the tools and variables a new version needs", async () => {
    set("t-lead", "allowed_tools", JSON.stringify(["read", "mine"])); // dropped "write", added "mine"
    set("t-lead", "variables", JSON.stringify({ a: "9", z: "1" }));
    const r = await update(await bundle("1.1.0", { lead: { allowed_tools: ["read", "write", "new"], variables: { a: "1", b: "2" } } }));
    expect(JSON.parse(agent("t-lead").allowed_tools)).toEqual(["read", "mine", "new"]);
    expect(JSON.parse(agent("t-lead").variables)).toEqual({ a: "9", z: "1", b: "2" });
    expect(r.kept).toEqual([]);
  });

  it("keeps the engine whole when only the model was changed", async () => {
    set("t-lead", "model", "my-model");
    await update(await bundle("1.1.0", { lead: { model: "m2", provider: "other" } }));
    expect(agent("t-lead")).toMatchObject({ model: "my-model", provider: "" });
  });
});

describe("schedules and chains across an update", () => {
  const eight = { lead: { schedules: [{ cron_expression: "0 8 * * *", goal_override: "morning" }] } };
  const addMine = () => db.prepare(
    `INSERT INTO agent_schedules (id, agent_id, interval_ms, cron_expression, goal_override, next_run_at, active, created_at)
     VALUES ('mine', ?, 0, '0 22 * * *', 'night', '2030-01-01', 1, '2026-01-01')`).run(agent("t-lead").id);

  it("never deletes a schedule the user added, and leaves unchanged ones in place", async () => {
    addMine();
    const before = schedules();
    await update(await bundle("1.1.0"));
    expect(schedules()).toEqual(before);
    await update(await bundle("1.2.0", eight));
    expect(schedules().map((s) => s.cron_expression)).toEqual(["0 22 * * *", "0 8 * * *"]);
  });

  it("does not add the new time next to one the user moved", async () => {
    db.run("UPDATE agent_schedules SET cron_expression = '0 9 * * *'");
    const r = await update(await bundle("1.1.0", eight));
    expect(schedules().map((s) => s.cron_expression)).toEqual(["0 9 * * *"]);
    expect(r.kept[0]!.fields).toEqual(["schedules"]);
  });

  it("a paused or deleted schedule does not come back", async () => {
    db.run("UPDATE agent_schedules SET active = 0");
    await update(await bundle("1.1.0", eight));
    expect(schedules()).toMatchObject([{ cron_expression: "0 7 * * *", active: 0 }]);
    db.run("DELETE FROM agent_schedules");
    await update(await bundle("1.2.0", { lead: { schedules: [{ cron_expression: "0 6 * * *" }] } }));
    expect(schedules()).toEqual([]);
  });

  it("a chain switched off stays off, and a deleted one stays deleted", async () => {
    db.run("UPDATE agent_chains SET active = 0");
    await update(await bundle("1.1.0", { chain: { delay_ms: 9 } }));
    expect(chains()).toMatchObject([{ active: 0, delay_ms: 9 }]);
    db.run("DELETE FROM agent_chains");
    await update(await bundle("1.2.0"));
    expect(chains()).toEqual([]);
  });

  it("removing the extension's agents forgets what it shipped", async () => {
    await new AgentsFacade(db).uninstallBySource(EXT);
    expect(db.prepare("SELECT COUNT(*) AS n FROM extension_shipped_defaults").get()).toEqual({ n: 0 });
  });
});

describe("mergeShipped", () => {
  it("does not take formatting for an edit", () => {
    const m = mergeShipped({ v: '{"b":1, "a":2}', c: "[]" }, { v: '{"a":2,"b":1}', c: "" }, { v: '{"a":3}', c: "x" });
    expect(m).toEqual({ values: { v: '{"a":3}', c: "x" }, kept: [] });
  });

  it("never turns a whitelist into the empty list, which means every tool", () => {
    const m = mergeShipped({ t: '["a"]' }, { t: '["a","b"]' }, { t: '["c"]' }, { whitelists: ["t"] });
    expect(m.values.t).toBe('["c"]');
    const all = mergeShipped({ t: "[]" }, { t: '["a"]' }, { t: '["a","c"]' }, { whitelists: ["t"] });
    expect(all.values.t).toBe("[]");
    const gone = mergeShipped({ t: '["a"]' }, { t: '["a","b"]' }, { t: '["b"]' }, { whitelists: ["t"] });
    expect(gone).toEqual({ values: { t: '["a"]' }, kept: ["t"] });
  });
});
