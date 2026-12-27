# Writing LifeKernl extensions

Anyone can write an extension for LifeKernl and publish it in the community
store. Published extensions are reviewed by a person before users see them,
and users are shown every permission an extension asks for before it installs.

| Guide | What it covers |
|---|---|
| [Getting started](getting-started.md) | From `lifekernl-ext init` to a running extension and a published version |
| [Manifest reference](manifest.md) | Every field of `extension.json` a community extension uses |
| [Permissions](permissions.md) | What each permission means and how users see it |
| [Content policy](content-policy.md) | What the store accepts and what it removes |
| [Review process](review.md) | What happens after `lifekernl-ext publish`, and how long it takes |

Two packages do the work:

- [`@lifekernl/sdk`](../../services/kernel/packages/sdk/README.md): the stable API
  your backend imports (`defineModule`, `defineTool`, results, `log`,
  migrations).
- [`@lifekernl/create-extension`](../../services/kernel/packages/create-extension/README.md):
  the `lifekernl-ext` command line (`init`, `keygen`, `pack`, `dev`, `publish`).

## What you can publish today

- Extensions of type `module` with a backend, plus `skill` and `agent-bundle`
  extensions.
- Free extensions only. Paid community extensions come later.
- No frontend pages yet. A page runs in the dashboard's own origin, next to the
  user's session, and the store will not accept third-party pages until they
  run isolated. Your extension reaches the user through its tools, which
  agents and MCP clients call.
