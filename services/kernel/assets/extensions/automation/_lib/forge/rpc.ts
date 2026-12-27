/**
 * The dashboard's way to the forge connections: list them (no secrets), add
 * one and check one against a project. A connection is tested as it is added
 * and dropped if the forge refuses it, so a mistyped token never sits in the
 * list looking usable. Added from a project, it must also reach that project's
 * repos on its forge: a valid token scoped to other repos (03/11: a GitHub
 * token that only saw public repos) is refused the same way.
 */

import type { RpcAction, SqliteDb } from "@lifekernl/extension-sdk";
import type { ForgeConnectionRow, ForgeConnectionStore } from "./connections.js";
import type { ForgeRepoProvider } from "./provider.js";
import { parseForgeProject } from "./read.js";

/** The project's linked repos that live on this forge (host as in a git remote: "github.com"). */
export function projectForgeRepos(db: SqliteDb, projectId: string, host: string): string[] {
  let rows: Array<{ remote_url: string }>;
  try {
    rows = db.prepare(`SELECT r.remote_url FROM project_links l JOIN repos r ON r.id = l.ref_id
      WHERE l.project_id = ? AND l.kind = 'repo' AND r.deleted_at IS NULL AND r.remote_url <> ''`).all(projectId) as typeof rows;
  } catch {
    return [];
  }
  const paths = rows.flatMap((r) => {
    const p = parseForgeProject(r.remote_url);
    return p && p.host === host ? [p.path] : [];
  });
  return [...new Set(paths)];
}

export function forgeConnectionRpc<C extends ForgeConnectionRow, I>(spec: {
  /** Action prefix: "github" → github.connections.list / .add / .check. */
  prefix: string;
  label: string;
  connections: ForgeConnectionStore<C> & { add(input: I): C };
  provider: ForgeRepoProvider<C>;
  /** The add input out of the dashboard's form fields. */
  addInput: (args: Record<string, unknown>) => I;
  /**
   * The add input for a stand-in that carries a new token for `target` (same host…), named `name`. Throw when
   * the connection has no token to renew (a GitHub App). Without it there is no `.connections.rotate`.
   */
  rotateInput?: (target: C, token: string, name: string) => I;
  /** Kernel db, to find a project's repos; without it nothing is checked. */
  db?: SqliteDb;
  /** The connection's host as a git remote names it ("github.com", "gitlab.com"). */
  hostOf: (c: C) => string;
  /**
   * How to give this connection access to the repos it misses, ending in the
   * forge's page where that is done (a bare URL, which the dashboard turns
   * into a link). Without it the refusal says only to grant access.
   */
  fixHint?: (c: C, missing: string[]) => string;
}): RpcAction[] {
  const { prefix, label, connections, provider } = spec;
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

  /** The project's repos on this forge that the connection can't see, with why. */
  const unreachable = async (c: C, projectId: string): Promise<string[]> => {
    if (!spec.db || !projectId) return [];
    const missing: string[] = [];
    for (const repo of projectForgeRepos(spec.db, projectId, spec.hostOf(c))) {
      const r = await provider.checkRepo(repo, c.id);
      if (!r.ok) missing.push(repo);
    }
    return missing;
  };
  const refusal = (c: C, missing: string[]) =>
    `El token de ${label} es válido pero no llega a ${missing.join(", ")}: ` +
    (spec.fixHint?.(c, missing) ?? `dale acceso a ${missing.length > 1 ? "esos repos" : "ese repo"} y probá de nuevo.`);

  /** The names are unique for good (a removed connection keeps its row): say so instead of the SQL error. */
  const addNamed = (input: I, name: string): C => {
    try {
      return connections.add(input);
    } catch (err) {
      if (/UNIQUE/i.test(String(err))) {
        throw new Error(`Ya hay una conexión de ${label} llamada «${name}»: poné otro nombre, o usá «Cambiar token» en la cuenta vinculada para renovar el suyo.`);
      }
      throw err;
    }
  };

  const actions: RpcAction[] = [
    {
      name: `${prefix}.connections.list`,
      handler: async () => ({ connections: provider.listConnections() }),
    },
    {
      name: `${prefix}.connections.add`,
      handler: async (args) => {
        const c = addNamed(spec.addInput(args), str(args.name));
        const test = await provider.testConnection(c.id);
        if (!test.ok) {
          connections.discard(c.id);
          throw new Error(test.detail);
        }
        const missing = await unreachable(c, str(args.project_id));
        if (missing.length) {
          connections.discard(c.id);
          throw new Error(refusal(c, missing));
        }
        return { id: c.id, name: c.name, detail: test.detail };
      },
    },
    {
      // Before linking an existing connection to a project.
      name: `${prefix}.connections.check`,
      handler: async (args) => {
        const c = connections.get(str(args.id));
        if (!c) throw new Error(`No existe esa conexión de ${label}`);
        const missing = await unreachable(c, str(args.project_id));
        if (missing.length) throw new Error(refusal(c, missing));
        return { ok: true };
      },
    },
  ];

  const rotateInput = spec.rotateInput;
  if (rotateInput) {
    actions.push({
      // A new token for the same connection: id and name stay, so whatever points at it keeps working. The token
      // is tried on a stand-in first; the connection takes it only once it answers and reaches the project's repos.
      name: `${prefix}.connections.rotate`,
      handler: async (args) => {
        const target = connections.get(str(args.id));
        if (!target) throw new Error(`No existe esa conexión de ${label}`);
        const token = str(args.token);
        if (!token) throw new Error("Falta el token nuevo");
        const standIn = connections.add(rotateInput(target, token, `${target.name}~renovando-${Date.now()}`));
        try {
          const test = await provider.testConnection(standIn.id);
          if (!test.ok) throw new Error(test.detail);
          const missing = await unreachable(standIn, str(args.project_id));
          if (missing.length) throw new Error(refusal(standIn, missing));
          connections.adoptCredentials(target.id, standIn.id);
          connections.recordTest(target.id, true, "");
          return { id: target.id, name: target.name, detail: test.detail };
        } finally {
          connections.discard(standIn.id);
        }
      },
    });
  }
  return actions;
}
