# @lifekernl/create-extension

`lifekernl-ext`: create, pack, sign, try and publish [LifeKernl](https://lifekernl.com)
extensions. Needs [bun](https://bun.sh) 1.2 or newer.

```bash
bunx @lifekernl/create-extension init notes --publisher acme
```

| Command | What it does |
|---|---|
| `init <name> --publisher <handle>` | A working extension in `./<handle>-<name>`, named by the store's rules. |
| `keygen <handle> [--force]` | An Ed25519 key pair in `~/.config/lifekernl/publisher/`. Paste the `.pub` in the developer portal. |
| `pack [dir] [--out <dir>] [--key <path>]` | Builds `_module/index.ts` into `backend/entry.js`, stamps the digest, signs it, and writes `dist/<slug>-<version>.kernl`. |
| `dev [dir] [--kernel <url>] [--token <t>]` | Packs unsigned and installs into the local LifeKernl, or updates it in place. |
| `publish [dir] [--no-submit]` | Packs, uploads to the store, and sends the version to review. |

| Variable | Used by | Meaning |
|---|---|---|
| `LIFEKERNL_PUBLISHER` | `init` | Default handle |
| `LIFEKERNL_PUBLISHER_TOKEN` | `publish` | Personal token from the developer portal |
| `LIFEKERNL_STORE_URL` | `publish` | Store, default `https://issuer.lifekernl.com` |
| `LIFEKERNL_URL` | `dev` | Local kernel, default `http://localhost:3086` |
| `LIFEKERNL_TOKEN` | `dev` | That kernel's `KERNEL_AUTH_TOKEN`, if it has one |
| `LIFEKERNL_CONFIG_DIR` | `keygen`, `pack` | Where `publisher/` keys live, default `~/.config/lifekernl` |

`pack` only ships what an install needs: the manifest, the built backend,
`assets/`, the logo, and README / LICENSE / CHANGELOG / NOTICE.

The guides are in [docs/extensions](../../../../docs/extensions/README.md).
