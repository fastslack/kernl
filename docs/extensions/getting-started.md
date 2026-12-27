# Getting started

This guide takes you from nothing to an extension running in your own LifeKernl,
and then to a version in the review queue.

You need [bun](https://bun.sh) 1.2 or newer and a LifeKernl install on the same
machine.

## 1. Pick your publisher handle

Your handle names everything you publish. It is 4 to 32 characters of
lowercase letters, digits and dashes, and it cannot contain `kernl` or be one
of the reserved names (`official`, `store`, `admin`, `community`, `matware`).
It cannot change once you publish your first version.

You claim it in the developer portal. The examples here use `acme`.

## 2. Create the project

```bash
bunx @lifekernl/create-extension init notes --publisher acme
cd acme-notes
bun install
```

`init` writes a working extension that stores notes in a table and offers two
tools, `acme_notes_add` and `acme_notes_list`:

```
acme-notes/
  extension.json      the manifest: identity, permissions, backend
  _module/index.ts    the backend: a module and its tools
  package.json        scripts: dev, pack, release
  tsconfig.json
  README.md
```

The names follow the store's rules, which `pack` checks for you:

- the slug starts with your handle: `acme-notes`;
- the id is `community.<handle>.<name>`: `community.acme.notes`;
- `publisher` is your handle.

## 3. Write the backend

The backend exports a factory that returns a module:

```ts
import { z } from "zod";
import { defineModule, defineTool, json } from "@lifekernl/sdk";

export default function createModule() {
  return defineModule({
    name: "acme-notes",
    migrations: [{ version: 1, sql: "CREATE TABLE IF NOT EXISTS acme_notes_notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL)" }],
    init: (ctx) => ({ db: ctx.sqlite }),
    tools: ({ db }) => [
      defineTool({
        name: "acme_notes_add",
        description: "Save a short note.",
        permission: "acme-notes:write",
        input: z.object({ text: z.string().min(1) }),
        run: ({ text }) => {
          db.prepare("INSERT INTO acme_notes_notes (text) VALUES (?)").run(text);
          return "Saved.";
        },
      }),
    ],
  });
}
```

- **Tables** live in the kernel's SQLite database. Prefix them with your slug
  (dashes become underscores) so they never collide with another extension.
  Migrations run once each, in version order.
- **Tool names** start with your slug, dashes as underscores. The model picks
  tools by name and description, so make the description say what the tool
  does and when to use it.
- **`permission`** is what a user's role must grant to call the tool, as
  `<your-slug>:read` or `<your-slug>:write`. Set it on every tool.
- **Arguments** are validated with your zod schema before `run` sees them.
  Bad arguments and thrown errors come back to the model as an error result it
  can read, not as a crash.
- **`zod`** is provided by the kernel (zod 4). Everything else you import is bundled
  into your backend by `pack`.

See the [`@lifekernl/sdk` README](../../services/kernel/packages/sdk/README.md) for
the full API.

## 4. Run it in your LifeKernl

```bash
bun run dev
```

`lifekernl-ext dev` packs the extension without signing it and installs it into
the kernel at `http://localhost:3086`. The first time, it installs; after
that, it updates in place, and you restart LifeKernl to load the new code. If your
kernel listens elsewhere or has an auth token, set `LIFEKERNL_URL` and
`LIFEKERNL_TOKEN`.

A local install shows as **unverified** in Extensions: nobody reviewed it.
That is expected for your own work.

## 5. Declare permissions

List in `extension.json` every capability your code uses: `network` if it calls
the internet, `filesystem` if it reads or writes files, `read:tasks` if it
reads the user's tasks, and so on. Users see the list before they install, and
the reviewer checks it against your code. See [Permissions](permissions.md).

## 6. Create your signing key

```bash
lifekernl-ext keygen acme
```

This writes a key pair to `~/.config/lifekernl/publisher/`: `acme.key` (private,
readable only by you) and `acme.pub`. Paste the public key in the developer
portal, under Keys. Keep the private key safe; anyone who has it can sign
versions as you. If it leaks, revoke the key in the portal and make a new one.

## 7. Publish

Create a personal token in the developer portal, then:

```bash
export LIFEKERNL_PUBLISHER_TOKEN=kpt_...
bun run release
```

`lifekernl-ext publish`:

1. packs and signs `dist/acme-notes-<version>.kernl`;
2. uploads it to the store, which runs its automatic checks;
3. sends the version to the review queue.

If a check fails, the command lists what failed and the version stays out of
the queue. Fix it and publish again with the same version number. Once a
version is in review, the next upload needs a higher number.

What happens next is described in [Review process](review.md).
