import { describe, it, expect, afterAll, beforeAll } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { KernelHttpServer } from "../src/core/http-server.js";
import type { KernelConfig } from "../src/core/config.js";
import { runMigrations } from "../src/core/db/migrations.js";
import { agentsMigrations } from "../src/modules/agents/migrations.js";
import { projectsMigrations } from "../src/modules/projects/migrations.js";
import { ProjectsService } from "../src/modules/projects/projects-service.js";
import { OutboxService } from "../src/modules/projects/outbox-service.js";
import { ConnectorService } from "../src/modules/projects/connector-service.js";
import { ProjectAccountsService } from "../src/modules/projects/accounts.js";
import { registerProjectsRoutes } from "../src/modules/projects/api-routes.js";
import { briefFromSite, extraPages, readSitePage } from "../src/modules/projects/site-brief.js";
import { generateKey } from "../src/sdk/crypto.js";
import { EventBus } from "../src/core/event-bus.js";

const HOME = `<!doctype html><html lang="es-AR"><head><title>Acme | Facturas al d&iacute;a</title>
<meta property="og:site_name" content="Acme"><meta name="description" content="Factur&#225; sin planillas, it's easy">
<script>var secret = "not text";</script></head>
<body><nav><a href="/precios/">Precios</a><a href="/nosotros">Nosotros</a><a href="https://other.example/pricing">X</a><a href="mailto:a@example.com">m</a></nav>
<h1>Factur&aacute; en un minuto</h1><p>Para estudios contables de hasta diez personas que pierden horas cargando comprobantes.</p></body></html>`;
const PRICES = `<html><body><h1>Precios</h1><p>US$ 20 por mes por usuario</p></body></html>`;
const site = async (url: string) => {
  if (url === "https://acme.example") return { html: HOME, url: "https://acme.example/" };
  if (url === "https://acme.example/precios") return { html: PRICES, url };
  throw new Error("HTTP 404");
};
const ANSWER = {
  name: "Acme", value_prop: "Facturá en un minuto, sin planillas.", audience: "Estudios contables chicos.",
  markets: ["Argentina", "Argentina", 7], languages: ["Español"], voice: "Cercano", pricing: "US$ 20 por mes", competitors: null,
};

describe("reading a website into a brief", () => {
  it("reads what the page says, without its scripts", () => {
    const p = readSitePage(HOME, "https://acme.example/");
    expect(p).toMatchObject({ lang: "es-ar", siteName: "Acme", description: "Facturá sin planillas, it's easy" });
    expect(p.text).toContain("estudios contables");
    expect(p.text).not.toContain("not text");
  });

  it("follows only the site's own telling pages", () => {
    expect(extraPages(readSitePage(HOME, "https://acme.example/"))).toEqual(["https://acme.example/precios", "https://acme.example/nosotros"]);
  });

  it("drafts the brief from the pages it could open and cleans the model's answer", async () => {
    let asked = { system: "", user: "" };
    const r = await briefFromSite("acme.example", "es", {
      fetchPage: site,
      complete: async (system, user) => { asked = { system, user }; return "```json\n" + JSON.stringify(ANSWER) + "\n```"; },
    });
    expect(asked.system).toContain("Spanish");
    expect(asked.user).toContain("US$ 20 por mes");
    expect(r.url).toBe("https://acme.example");
    expect(r.name).toBe("Acme");
    expect(r.pages).toEqual(["https://acme.example/", "https://acme.example/precios"]);
    expect(r.brief).toEqual({
      value_prop: ANSWER.value_prop, audience: ANSWER.audience, markets: ["Argentina"], languages: ["Español"],
      voice: "Cercano", pricing: "US$ 20 por mes", competitors: [],
    });
  });

  it("says what went wrong: address, site, empty page, model", async () => {
    const complete = async () => JSON.stringify(ANSWER);
    const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status?: number }) => e.status);
    expect(await status(briefFromSite("nope", "es", { complete }))).toBe(400);
    expect(await status(briefFromSite("http://127.0.0.1:3087", "es", { complete }))).toBe(502);
    expect(await status(briefFromSite("missing.example", "es", { complete, fetchPage: site }))).toBe(502);
    expect(await status(briefFromSite("acme.example", "es", { complete, fetchPage: async (url) => ({ html: "<div id=app></div>", url }) }))).toBe(422);
    expect(await status(briefFromSite("acme.example", "es", { fetchPage: site, complete: async () => "{}" }))).toBe(422);
    expect(await status(briefFromSite("acme.example", "es", { fetchPage: site, complete: async () => { throw new Error("no provider"); } }))).toBe(503);
  });
});

describe("the routes", () => {
  const db = new Database(":memory:");
  runMigrations(db, "agents", agentsMigrations);
  runMigrations(db, "projects", projectsMigrations);
  const root = mkdtempSync(join(tmpdir(), "site-brief-"));
  const events = new EventBus();
  const projects = new ProjectsService(db, events, { encryptionKey: "a".repeat(64), projectsRoot: root });
  const server = new KernelHttpServer({
    config: { dashboard: { port: 0, bind: "127.0.0.1" }, auth: { token: "t" }, cors: { allowedOrigins: [] } } as unknown as KernelConfig,
  });
  registerProjectsRoutes(server, {
    projects, outbox: new OutboxService(db, events, projects, () => {}), connector: new ConnectorService(db, events, projects),
    accounts: new ProjectAccountsService(db, generateKey()), flowName: (id) => id, listFlows: () => [],
    siteBrief: { fetchPage: site, complete: async () => JSON.stringify(ANSWER) },
  });
  let base = "";
  const post = (path: string, body: unknown) =>
    fetch(`${base}${path}`, { method: "POST", headers: { Authorization: "Bearer t", "Content-Type": "application/json" }, body: JSON.stringify(body) });
  beforeAll(async () => {
    await server.start();
    base = `http://127.0.0.1:${(server.nodeServer!.address() as { port: number }).port}`;
  });
  afterAll(async () => { await server.stop(); db.close(); rmSync(root, { recursive: true, force: true }); });

  it("answers the draft and stores nothing", async () => {
    const r = await post("/api/projects/read-site", { url: "acme.example", lang: "es" });
    expect(r.status).toBe(200);
    expect(((await r.json()) as { name: string }).name).toBe("Acme");
    expect(projects.list()).toEqual([]);
  });

  it("creates the project with its website linked; a bad address creates nothing", async () => {
    const body = { slug: "acme", name: "Acme", brief: { value_prop: "v", audience: "a" } };
    expect((await post("/api/projects", { ...body, website: "nope" })).status).toBe(400);
    expect(projects.list()).toEqual([]);
    expect((await post("/api/projects", { ...body, website: "Acme.example/" })).status).toBe(200);
    expect(projects.links(projects.get("acme")!.id, "website").map((l) => l.ref_id)).toEqual(["https://acme.example"]);
  });
});
