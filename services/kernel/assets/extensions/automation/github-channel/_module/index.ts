import { defineModule } from "@lifekernl/extension-sdk";
import { githubChannelMigrations } from "./migrations.js";
import { GitHubConnectionsService } from "./connections-service.js";
import { GitHubRepoProvider } from "./provider.js";
import { githubChannelTools } from "./tools.js";
import { forgeConnectionRpc } from "../../_lib/forge/index.js";

const TRIAGE_REGISTER_PROVIDER_EVENT = "triage:register-provider";

export function createGitHubChannelModule() {
  return defineModule({
    name: "github-channel",
    migrations: githubChannelMigrations,
    migrationsKey: "ext:github-channel",
    async init(ctx) {
      const connections = new GitHubConnectionsService(ctx.sqlite, ctx.config.encryption?.key ?? "");
      const provider = new GitHubRepoProvider(connections);

      // Topo sort guarantees triage's listener is in place because we
      // declared dependencies=[triage].
      await ctx.events.emit(TRIAGE_REGISTER_PROVIDER_EVENT, { provider });
      return { connections, provider, db: ctx.sqlite };
    },
    tools: ({ connections, provider, db }) => githubChannelTools(connections, provider, db),
    rpc: ({ connections, provider, db }) => forgeConnectionRpc({
      prefix: "github",
      label: "GitHub",
      connections,
      provider,
      db,
      hostOf: () => "github.com",
      // A token is scoped on its own settings page; an App reaches the repos its installation was given.
      fixHint: (c, missing) => {
        const them = missing.length > 1 ? "esos repos" : "ese repo";
        return c.app_id
          ? `sumá ${them} a la instalación de la app ("Repository access") y probá de nuevo: https://github.com/settings/installations/${encodeURIComponent(c.installation_id)}`
          : `en el token fino, "Repository access", elegí ${them} y probá de nuevo: https://github.com/settings/personal-access-tokens`;
      },
      addInput: (a) => ({
        name: String(a.name ?? ""),
        token: typeof a.token === "string" ? a.token : undefined,
        app_id: typeof a.app_id === "string" ? a.app_id : undefined,
        installation_id: typeof a.installation_id === "string" ? a.installation_id : undefined,
        private_key_pem: typeof a.private_key_pem === "string" ? a.private_key_pem : undefined,
      }),
      rotateInput: (c, token, name) => {
        if (c.app_id) throw new Error("Esta cuenta de GitHub es una App, no tiene token para cambiar: conectá otra cuenta con «Otra cuenta».");
        return { name, token };
      },
    }),
  });
}

export default createGitHubChannelModule;
