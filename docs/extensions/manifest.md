# Manifest reference

`extension.json` sits at the root of your project and of the `.kernl` bundle.
This page covers the fields a community extension uses. The kernel validates
the whole manifest at install; `lifekernl-ext pack` checks the fields below first,
so most mistakes show up on your machine.

```json
{
  "$schema": "kernl://extension/v1",
  "id": "community.acme.notes",
  "slug": "acme-notes",
  "publisher": "acme",
  "name": "Notes",
  "version": "0.1.0",
  "type": "module",
  "description": "Notes your agents can add and read.",
  "author": "Acme",
  "license": "Apache-2.0",
  "category": "productivity",
  "icon": "🧩",
  "sdk": 1,
  "permissions": ["network"],
  "backend": { "entry": "backend/entry.js" }
}
```

## Identity

| Field | Rule |
|---|---|
| `$schema` | Always `"kernl://extension/v1"`. |
| `publisher` | Your handle. Required for the store. |
| `slug` | `<handle>-<name>`, lowercase letters, digits and dashes, 3–64 characters. Unique on every LifeKernl install. |
| `id` | `community.<handle>.<name>`, where `<name>` is the slug without `<handle>-`. |
| `version` | Semver: `1.2.3`, optionally `-beta.1`. Each published version must be higher than the last approved one. |

The kernel checks the slug and id against the publisher again when it installs
a reviewed bundle, so a bundle cannot be renamed after review.

## Description

| Field | Rule |
|---|---|
| `name` | What users see on the card, up to 128 characters. |
| `description` | One or two sentences, up to 500 characters. Say what it does and, if it talks to a service, which one. |
| `long_description` | Optional, up to 10,000 characters. |
| `author` | Your name or your organisation's. |
| `author_url`, `homepage` | Optional URLs. |
| `license` | The license you distribute it under, e.g. `MIT` or `Apache-2.0`. Your choice. |
| `category` | One word: `productivity`, `finance`, `health`, `communication`… |
| `icon` | An emoji. |
| `logo` | Optional image file in the bundle, e.g. `logo.svg`. `pack` includes it. |
| `tags` | Optional, up to 32 words. |

## Type and code

| Field | Rule |
|---|---|
| `type` | `module` for an extension with a backend. `skill` and `agent-bundle` are also accepted. |
| `sdk` | `1`. Required with a backend; `pack` sets it. A kernel refuses a backend built for another major. |
| `backend.entry` | `backend/entry.js`. `pack` builds it from `_module/index.ts` and sets this field. |
| `kernel_min` | Optional: the oldest LifeKernl version your extension works with. |

`frontend` pages are not accepted from community extensions yet.

## Permissions and price

| Field | Rule |
|---|---|
| `permissions` | Every capability the code uses. See [Permissions](permissions.md). |
| `pricing` | Leave it out, or `{"model": "free"}`. Paid community extensions are not accepted yet. |

## Integrity

`pack` writes this block; do not edit it.

| Field | Meaning |
|---|---|
| `integrity.sha256` | Digest of every file in the bundle plus the manifest without this block. The kernel recomputes it at install. |
| `integrity.publisher_signature` | Your Ed25519 signature over the publisher, slug, version and digest. The store checks it at upload against the keys you registered. |

`integrity.signature` is reserved for extensions LifeKernl itself publishes; the
store refuses a community bundle that sets it.
