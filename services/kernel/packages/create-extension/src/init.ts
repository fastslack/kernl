/**
 * `lifekernl-ext init <name> --publisher <handle>`: a working extension, named by
 * the store's rules, with one table and two tools to start from.
 */

import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { handleProblem, SDK_MAJOR } from "./manifest.js";

const NAME_RE = /^[a-z0-9][a-z0-9-]*[a-z0-9]$/;

export interface InitOptions {
  name: string;
  publisher: string;
  /** Parent directory. The project goes in `<parent>/<slug>`. */
  parent?: string;
  displayName?: string;
  description?: string;
  author?: string;
}

export function initProblem(opts: Pick<InitOptions, "name" | "publisher">): string | null {
  const hp = handleProblem(opts.publisher);
  if (hp) return `publisher ${hp}`;
  if (!NAME_RE.test(opts.name)) return `name "${opts.name}" must be lowercase letters, digits and dashes`;
  const slug = `${opts.publisher}-${opts.name}`;
  if (slug.length > 64) return `"${slug}" is longer than 64 characters`;
  return null;
}

const title = (name: string) => name.split("-").map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ");

export function scaffoldFiles(opts: InitOptions): Record<string, string> {
  const slug = `${opts.publisher}-${opts.name}`;
  const table = slug.replace(/-/g, "_");
  const displayName = opts.displayName ?? title(opts.name);

  const manifest = {
    $schema: "kernl://extension/v1",
    id: `community.${opts.publisher}.${opts.name}`,
    slug,
    name: displayName,
    version: "0.1.0",
    type: "module",
    description: opts.description ?? `${displayName}: notes your agents can add and read.`,
    author: opts.author ?? opts.publisher,
    publisher: opts.publisher,
    license: "Apache-2.0",
    category: "productivity",
    icon: "🧩",
    sdk: SDK_MAJOR,
    permissions: [],
    backend: { entry: "backend/entry.js" },
  };

  const moduleSource = `import { z } from "zod";
import { defineModule, defineTool, json, log } from "@lifekernl/sdk";

/**
 * The kernel calls this factory when the extension is enabled. Everything the
 * module needs at runtime comes from \`init\`; the tools close over it.
 */
export default function createModule() {
  return defineModule({
    name: "${slug}",

    // Tables live in the kernel's SQLite database: prefix them with your slug.
    migrations: [
      {
        version: 1,
        sql: \`CREATE TABLE IF NOT EXISTS ${table}_notes (
          id         INTEGER PRIMARY KEY AUTOINCREMENT,
          text       TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )\`,
      },
    ],

    init: (ctx) => {
      log.info("${slug} started");
      return { db: ctx.sqlite };
    },

    tools: ({ db }) => [
      defineTool({
        name: "${table}_add",
        description: "Save a short note.",
        permission: "${slug}:write",
        sideEffects: ["note.created:1"],
        input: z.object({ text: z.string().min(1).max(2000) }),
        run: ({ text }) => {
          db.prepare("INSERT INTO ${table}_notes (text) VALUES (?)").run(text);
          return "Saved.";
        },
      }),
      defineTool({
        name: "${table}_list",
        description: "List the most recent notes, newest first.",
        permission: "${slug}:read",
        input: z.object({ limit: z.number().int().min(1).max(100).default(20) }),
        run: ({ limit }) =>
          json(db.prepare("SELECT id, text, created_at FROM ${table}_notes ORDER BY id DESC LIMIT ?").all(limit)),
      }),
    ],
  });
}
`;

  const packageJson = {
    name: slug,
    version: "0.1.0",
    private: true,
    type: "module",
    scripts: {
      pack: "lifekernl-ext pack",
      dev: "lifekernl-ext dev",
      release: "lifekernl-ext publish",
      typecheck: "tsc --noEmit",
    },
    devDependencies: {
      "@lifekernl/create-extension": "^1.0.0",
      "@lifekernl/sdk": "^1.0.0",
      "@types/bun": "^1.2.0",
      typescript: "^5.6.0",
      zod: "^4.6.7",
    },
  };

  const tsconfig = {
    compilerOptions: {
      target: "ES2022",
      module: "ESNext",
      moduleResolution: "Bundler",
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      types: ["bun"],
    },
    include: ["_module/**/*"],
  };

  const readme = `# ${displayName}

${manifest.description}

## Develop

\`\`\`bash
bun install
bun run dev        # pack and install into the LifeKernl running on this machine
\`\`\`

\`lifekernl-ext dev\` installs the extension as **unverified**. Set \`LIFEKERNL_URL\` and
\`LIFEKERNL_TOKEN\` if your kernel is not on http://localhost:3086 or needs a token.

## Publish

\`\`\`bash
lifekernl-ext keygen ${opts.publisher}   # once: then paste the public key in the developer portal
bun run pack                 # dist/${slug}-0.1.0.kernl, signed
bun run release              # upload and send to review (needs LIFEKERNL_PUBLISHER_TOKEN)
\`\`\`

Every permission you declare in \`extension.json\` is shown to the user before
install. Declare only what the code uses.
`;

  return {
    "extension.json": JSON.stringify(manifest, null, 2) + "\n",
    "_module/index.ts": moduleSource,
    "package.json": JSON.stringify(packageJson, null, 2) + "\n",
    "tsconfig.json": JSON.stringify(tsconfig, null, 2) + "\n",
    "README.md": readme,
    ".gitignore": "node_modules/\ndist/\nbackend/\n",
  };
}

export async function init(opts: InitOptions): Promise<string> {
  const problem = initProblem(opts);
  if (problem) throw new Error(problem);
  const dir = resolve(opts.parent ?? ".", `${opts.publisher}-${opts.name}`);
  if (existsSync(dir)) throw new Error(`${dir} already exists`);
  for (const [rel, content] of Object.entries(scaffoldFiles(opts))) {
    const path = join(dir, rel);
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, content);
  }
  return dir;
}
