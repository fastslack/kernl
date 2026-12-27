import type { IncomingMessage } from "node:http";
import { z } from "zod";
import type { KernelHttpServer } from "../../core/http-server.js";
import { HttpError } from "../../sdk/http-error.js";
import type { ProjectsService } from "./projects-service.js";
import type { OutboxService } from "./outbox-service.js";
import type { ConnectorService } from "./connector-service.js";
import { ACCOUNT_PROVIDERS, type AccountProvider, type ProjectAccountsService } from "./accounts.js";
import { log } from "../../core/logger.js";
import type { OfficeBoardRegistry } from "./office-board.js";
import { officeReports, officeSummary, officesOverview } from "./office-summary.js";
import { googleConsentUrl, googleOptions } from "./google-link.js";
import { ProjectBriefSchema, SLUG_RE } from "./brief.js";
import { briefFromSite, type SiteBriefDeps } from "./site-brief.js";
import { normalizeWebsite } from "./projects-service.js";
import { PROJECT_LINK_KINDS, type OutboxStatus, type ProjectLinkKind, type ProjectStatus } from "./types.js";

export interface ProjectsRouteDeps {
  projects: ProjectsService;
  outbox: OutboxService;
  /** With `db`, serves each office's control-panel summary; absent = those routes are not registered. */
  boards?: OfficeBoardRegistry;
  db?: import("bun:sqlite").Database;
  language?: () => string;
  connector: ConnectorService;
  accounts: ProjectAccountsService;
  flowName: (flowId: string) => string;
  listFlows: () => Array<{ id: string; name: string; active?: number }>;
  /** A letter to an office's lead (AgentService.postToOffice); absent = hand-offs are refused. */
  postToOffice?: (flowId: string, letter: { agent_id: string; subject: string; body: string; project_id: string | null }) => { ok: boolean; error?: string };
  /** The deploy environment of the project that owns a repo (deployEnvForRepo): throws when it can't be given. */
  deployEnv?: (repo: string, origin: string | undefined) => { project: string; env: Record<string, string> };
  /** Reads a website into a brief; absent = the form's «fill in from the website» is refused. */
  siteBrief?: SiteBriefDeps;
}

const WEBHOOK_MAX_BYTES = 1024 * 1024;

const CreateBody = z.object({
  slug: z.string().regex(SLUG_RE, "slug: lowercase letters, digits and dashes"),
  name: z.string().min(1),
  brief: ProjectBriefSchema,
  /** The product's address, linked to the project as its website. */
  website: z.string().trim().max(2000).optional(),
});
const ReadSiteBody = z.object({ url: z.string().trim().min(1).max(2000), lang: z.string().max(10).optional() });
const UpdateBody = z.object({
  name: z.string().min(1).optional(),
  status: z.enum(["active", "paused", "archived"]).optional(),
  brief: ProjectBriefSchema.optional(),
  home_flow_id: z.string().optional(),
});
const ConnectorBody = z.object({ url: z.string(), token: z.string().optional() });
const LinkBody = z.object({
  kind: z.enum(PROJECT_LINK_KINDS),
  ref_id: z.string().min(1),
});
const ScopeBody = z.object({ serves_any: z.boolean() });
const OfficeBody = z.object({ active: z.boolean().optional(), settings: z.record(z.string(), z.unknown()).optional() });
const EditBody = z.object({ payload: z.record(z.string(), z.unknown()) });
const ApproveBody = z.object({ scheduled_for: z.string().nullable().optional() });
const RejectBody = z.object({ note: z.string().trim().min(1, "a reason is required to reject a draft"), notify_agent: z.boolean().optional() });
const HandoffBody = z.object({ flow_id: z.string().min(1), note: z.string().max(2000).optional(), project_id: z.string().min(1).optional() });

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw new HttpError(400, r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
  return r.data;
}

/** Service errors → HTTP: missing → 404, wrong state → 409, anything else → 400. */
function asHttp(err: unknown): never {
  const msg = err instanceof Error ? err.message : String(err);
  if (/not found/i.test(msg)) throw new HttpError(404, msg);
  if (/^Only a /.test(msg)) throw new HttpError(409, msg);
  throw new HttpError(400, msg);
}

function readRaw(req: IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > maxBytes) { req.destroy(); reject(new Error("body too large")); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf-8")));
    req.on("error", reject);
  });
}

/** Everything the dashboard needs for /projects, /outbox and the office panel. */
export function registerProjectsRoutes(server: KernelHttpServer, deps: ProjectsRouteDeps): void {
  const { projects, outbox, connector, accounts } = deps;

  const mustProject = (idOrSlug: string) => {
    const p = projects.get(idOrSlug);
    if (!p) throw new HttpError(404, `Project not found: ${idOrSlug}`);
    return p;
  };
  const officesOf = (projectId: string) =>
    deps.listFlows().flatMap((f) => {
      const op = projects.officeProjects(f.id).find((o) => o.project_id === projectId);
      return op ? [{ flow_id: f.id, name: deps.flowName(f.id), active: op.active, settings: op.settings }] : [];
    });

  // ── Projects ───────────────────────────────────────────
  server.route("GET", "/api/projects", () => ({
    projects: projects.list().map((p) => ({
      ...p,
      pending_drafts: outbox.pendingCount(p.id),
      leads: projects.leadCount(p.id),
      offices: officesOf(p.id).map(({ flow_id, name, active }) => ({ flow_id, name, active })),
    })),
  }));

  server.route("POST", "/api/projects", ({ body }) => {
    const { website, ...b } = parse(CreateBody, body);
    try {
      // Checked before creating, so a bad address does not leave a project behind.
      const site = website ? normalizeWebsite(website) : "";
      const project = projects.create(b);
      if (site) projects.link(project.id, "website", site);
      return { project };
    } catch (err) { return asHttp(err); }
  });

  // A brief drafted from the product's own website, for the user to review in the form. Stores nothing.
  server.route("POST", "/api/projects/read-site", async ({ body }) => {
    const b = parse(ReadSiteBody, body);
    if (!deps.siteBrief) throw new HttpError(503, "No AI connected");
    return await briefFromSite(b.url, b.lang ?? deps.language?.() ?? "en", deps.siteBrief);
  });

  server.route("GET", "/api/projects/:id", ({ params }) => {
    const p = mustProject(params.id);
    return { project: p, links: projects.links(p.id), offices: officesOf(p.id) };
  });

  server.route("PUT", "/api/projects/:id", ({ params, body }) => {
    const p = mustProject(params.id);
    const b = parse(UpdateBody, body);
    try {
      return { project: projects.update(p.id, b as { name?: string; status?: ProjectStatus; brief?: typeof b.brief; home_flow_id?: string }) };
    } catch (err) { return asHttp(err); }
  });

  server.route("PUT", "/api/projects/:id/connector", ({ params, body }) => {
    const p = mustProject(params.id);
    return { project: projects.setConnector(p.id, parse(ConnectorBody, body)) };
  }, { permission: "secrets:write" });

  server.route("GET", "/api/projects/:id/webhook-secret", ({ params }) => {
    const p = mustProject(params.id);
    const path = `/api/projects/webhook/${p.slug}`;
    const publicUrl = (process.env.KERNEL_PUBLIC_URL ?? "").replace(/\/$/, "");
    return { secret: projects.connectorSecrets(p.id).webhookSecret, path, url: publicUrl ? `${publicUrl}${path}` : "" };
  }, { permission: "secrets:read" });

  server.route("POST", "/api/projects/:id/pull", async ({ params }) => {
    const p = mustProject(params.id);
    try {
      return await connector.pull(p.id);
    } catch (err) {
      throw new HttpError(502, err instanceof Error ? err.message : String(err));
    }
  });

  server.route("POST", "/api/projects/:id/links", ({ params, body }) => {
    const p = mustProject(params.id);
    const b = parse(LinkBody, body);
    try { projects.link(p.id, b.kind as ProjectLinkKind, b.ref_id); } catch (err) { asHttp(err); }
    return { links: projects.links(p.id) };
  });

  // ── The project's own accounts (Cloudflare, Datadog, AWS, git identity) ──
  // Routes that hand out or replace a credential ask a user for `secrets`
  // on top of `projects`: reading a project is not reading its AWS keys.
  const mustProvider = (p: string): AccountProvider => {
    if (!(ACCOUNT_PROVIDERS as readonly string[]).includes(p)) throw new HttpError(404, `Unknown account type: ${p}`);
    return p as AccountProvider;
  };

  // For an office's own deploy service on the host (not the dashboard: a request with an Origin is refused), so its
  // deploys run as the project that owns the repo — the project's Cloudflare, AWS, git — and not as whatever the
  // machine is logged in as. Body: { repo: <registered path or remote> }.
  server.route<{ repo?: unknown }>("POST", "/api/projects/deploy-env", ({ req, body }) => {
    if (!deps.deployEnv) throw new HttpError(404, "Not available");
    const repo = typeof body?.repo === "string" ? body.repo : "";
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
    try {
      const r = deps.deployEnv(repo, origin);
      log.info(`projects: deploy environment of ${r.project} handed out for ${repo} (${Object.keys(r.env).sort().join(", ") || "no accounts"})`);
      return r;
    } catch (err) {
      throw new HttpError(origin ? 403 : 404, err instanceof Error ? err.message : String(err));
    }
  }, { permission: "secrets:read" });

  server.route("GET", "/api/projects/:id/accounts", ({ params }) => {
    const p = mustProject(params.id);
    return { accounts: accounts.list(p.id) };
  });

  // Tested against the service before it is saved; a refusal leaves the stored account as it was.
  server.route("PUT", "/api/projects/:id/accounts/:provider", async ({ params, body }) => {
    const p = mustProject(params.id);
    const provider = mustProvider(params.provider);
    try {
      return { account: await accounts.set(p.id, provider, (body ?? {}) as Record<string, unknown>) };
    } catch (err) { return asHttp(err); }
  }, { permission: "secrets:write" });

  server.route("POST", "/api/projects/:id/accounts/:provider/test", async ({ params }) => {
    const p = mustProject(params.id);
    return await accounts.test(p.id, mustProvider(params.provider));
  }, { permission: "secrets:write" });

  // Google: linked on Google's consent screen, then the user picks what to read from what it can see.
  server.route("POST", "/api/projects/:id/accounts/google/connect", ({ params, body }) => {
    const p = mustProject(params.id);
    const returnTo = typeof (body as { return_to?: unknown } | undefined)?.return_to === "string" ? (body as { return_to: string }).return_to : "";
    try { return { authUrl: googleConsentUrl(p.id, returnTo) }; } catch (err) { throw new HttpError(400, err instanceof Error ? err.message : String(err)); }
  }, { permission: "secrets:write" });

  server.route("GET", "/api/projects/:id/accounts/google/options", async ({ params }) => {
    const p = mustProject(params.id);
    const a = accounts.get(p.id, "google");
    if (!a?.secrets.refresh_token) throw new HttpError(404, "El proyecto no tiene una cuenta de Google conectada");
    try { return await googleOptions(a.secrets.refresh_token, a.config.email ?? "", fetch); }
    catch (err) { throw new HttpError(502, err instanceof Error ? err.message : String(err)); }
  }, { permission: "secrets:read" });

  server.route("DELETE", "/api/projects/:id/accounts/:provider", ({ params }) => {
    const p = mustProject(params.id);
    accounts.remove(p.id, mustProvider(params.provider));
    return { accounts: accounts.list(p.id) };
  });

  server.route("DELETE", "/api/projects/:id/links", ({ params, query }) => {
    const p = mustProject(params.id);
    const b = parse(LinkBody, { kind: query.get("kind"), ref_id: query.get("ref_id") });
    projects.unlink(p.id, b.kind as ProjectLinkKind, b.ref_id);
    return { links: projects.links(p.id) };
  });

  server.route("PUT", "/api/projects/:id/offices/:flowId", ({ params, body }) => {
    const p = mustProject(params.id);
    return { office: projects.assignOffice(params.flowId, p.id, parse(OfficeBody, body)) };
  });

  server.route("DELETE", "/api/projects/:id/offices/:flowId", ({ params }) => {
    const p = mustProject(params.id);
    projects.unassignOffice(params.flowId, p.id);
    return { ok: true };
  });

  server.route("GET", "/api/offices/:flowId/projects", ({ params }) => ({
    projects: projects.officeProjects(params.flowId),
    settings_schema: projects.getOfficeSettingsSchema(params.flowId),
    serves_any: projects.officeServesAny(params.flowId),
  }));

  // ── Office control panel ───────────────────────────────
  if (deps.boards && deps.db) {
    const { boards, db } = deps;
    const summaryDeps = { boards, previewTitle: (id: string) => outbox.preview(id).title };
    const langOf = (q: URLSearchParams) => q.get("lang") ?? deps.language?.() ?? "en";

    server.route("GET", "/api/offices/summary", ({ query }) => ({
      offices: officesOverview(db, summaryDeps, { language: langOf(query) }),
    }));

    server.route("GET", "/api/offices/:flowId/summary", ({ params, query }) => {
      const ref = query.get("project_id");
      const project = ref ? mustProject(ref) : undefined;
      const summary = officeSummary(db, params.flowId, summaryDeps, { projectId: project?.id, language: langOf(query) });
      if (!summary) throw new HttpError(404, `Office not found: ${params.flowId}`);
      return { summary, projects: projects.officeProjects(params.flowId) };
    });

    server.route("GET", "/api/offices/:flowId/reports", ({ params, query }) => {
      const ref = query.get("project_id");
      const reports = officeReports(db, params.flowId, {
        projectId: ref ? mustProject(ref).id : undefined,
        agentId: query.get("agent_id") ?? undefined,
        before: query.get("before") ?? undefined,
        limit: Number(query.get("limit")) || undefined,
      });
      if (!reports) throw new HttpError(404, `Office not found: ${params.flowId}`);
      return reports;
    });
  }

  // Shared office: works for whichever project the caller brings.
  server.route("PUT", "/api/offices/:flowId/scope", ({ params, body }) => {
    projects.setOfficeServesAny(params.flowId, parse(ScopeBody, body).serves_any);
    return { serves_any: projects.officeServesAny(params.flowId) };
  });

  // ── Outbox ─────────────────────────────────────────────
  server.route("GET", "/api/outbox", ({ query }) => {
    const items = outbox.list({
      project_id: query.get("project_id") ?? undefined,
      flow_id: query.get("flow_id") ?? undefined,
      channel: query.get("channel") ?? undefined,
      status: (query.get("status") as OutboxStatus | null) ?? undefined,
      limit: Number(query.get("limit") ?? 200) || 200,
    });
    return {
      items: items.map((it) => {
        let preview: { title: string; body: string; meta?: Record<string, string> };
        try { preview = outbox.preview(it.id); } catch {
          // Channel not registered (extension off): show the draft's own text, not raw JSON.
          const p = (it.payload ?? {}) as Record<string, unknown>;
          const text = typeof p.text === "string" ? p.text : typeof p.body === "string" ? p.body : JSON.stringify(p);
          preview = { title: typeof p.subject === "string" ? p.subject : "", body: text };
        }
        return { ...it, preview };
      }),
      channels: outbox.listChannels(),
    };
  });

  server.route("GET", "/api/outbox/count", ({ query }) => ({
    pending: outbox.pendingCount(query.get("project_id") ?? undefined, query.get("flow_id") ?? undefined),
  }));

  server.route("PUT", "/api/outbox/:id", ({ params, body }) => {
    try { return { item: outbox.edit(params.id, parse(EditBody, body).payload) }; } catch (err) {
      if (err instanceof HttpError) throw err;
      return asHttp(err);
    }
  });

  server.route("POST", "/api/outbox/:id/approve", async ({ params, body }) => {
    try { return { item: await outbox.approve(params.id, parse(ApproveBody, body)) }; } catch (err) {
      if (err instanceof HttpError) throw err;
      return asHttp(err);
    }
  });

  server.route("POST", "/api/outbox/:id/withdraw", ({ params }) => {
    try { return { item: outbox.withdraw(params.id) }; } catch (err) { return asHttp(err); }
  });

  server.route("POST", "/api/outbox/:id/reject", ({ params, body }) => {
    const b = parse(RejectBody, body);
    try { return { item: outbox.reject(params.id, b.note, { notify: b.notify_agent }) }; } catch (err) { return asHttp(err); }
  });

  // Pass a draft or a failed send to an office: its lead gets a letter with the item, the error and the note.
  // `project_id` names the project the office works it for (any project, not only the draft's own).
  server.route("POST", "/api/outbox/:id/handoff", ({ params, body }) => {
    const b = parse(HandoffBody, body);
    const flow = deps.listFlows().find((f) => f.id === b.flow_id);
    if (!flow) throw new HttpError(404, `Office not found: ${b.flow_id}`);
    const project = b.project_id ? mustProject(b.project_id) : undefined;
    const post = deps.postToOffice;
    if (!post) throw new HttpError(503, "Offices are not available");
    try {
      return { item: outbox.handoff(params.id, { flow_id: flow.id, name: deps.flowName(flow.id) }, b.note ?? "", (l) => post(l.flow_id, l),
        project ? { id: project.id, name: project.name } : undefined) };
    } catch (err) { return asHttp(err); }
  });

  server.route("POST", "/api/outbox/:id/retry", async ({ params }) => {
    try { return { item: await outbox.retry(params.id) }; } catch (err) { return asHttp(err); }
  });

  server.route<{ to?: unknown }>("POST", "/api/outbox/:id/test-send", async ({ params, body }) => {
    const to = typeof body?.to === "string" ? body.to : "";
    try { return { ok: true, ...(await outbox.testSend(params.id, to)) }; } catch (err) { return asHttp(err); }
  });

  // ── Webhook (token-exempt, HMAC-authenticated; src/core/auth.ts) ──
  server.post("/api/projects/webhook/:slug", async (req, res) => {
    const slug = (req as unknown as { params?: Record<string, string> }).params?.slug ?? "";
    let raw: string;
    try {
      raw = await readRaw(req, WEBHOOK_MAX_BYTES);
    } catch {
      server.json(res, 413, { error: "body too large" }, req);
      return;
    }
    const header = req.headers["x-kernl-signature"];
    const out = connector.handleWebhook(slug, raw, Array.isArray(header) ? header[0] ?? "" : header ?? "");
    server.json(res, out.status, out.status === 200 ? { ok: true, result: out.body } : { error: out.body }, req);
  });
}
