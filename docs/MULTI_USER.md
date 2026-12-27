# Users and permissions

Since 0.6.0, several people can use one LifeKernl, each with their own token and
limited to what you allow. Nothing changes until you create the first user.

## Who can sign in

- **The super admin** is whoever holds the kernel token (`KERNEL_AUTH_TOKEN`, or
  the one generated on first boot). It can do everything, it cannot be deleted
  or locked out, and only it can manage users.
- **Users** sign in with personal tokens, which start with `kul_`. A user can
  hold several. Each is shown once, when it is created, and only its SHA-256
  hash is stored. It stops working when it is revoked or expires, or when the
  user is disabled or deleted.

There are no passwords.

## Add someone

1. In **Settings → Users**, create the user.
2. Give them one or more roles. Without a role they reach nothing.
3. Set their reach: everything, by project, or by office.
4. Create a token and hand it to them privately. They use it to sign in to the
   dashboard, and as the `Authorization: Bearer` header for the API and MCP.

## Roles: what they can do

A role is a list of permissions such as `tasks:read` or `agents:*`. A user with
several roles gets all of their permissions combined. Three roles are built in,
and you can create your own:

| Role | Grants |
|---|---|
| Admin | Every feature and the system settings. Cannot manage users. |
| Viewer | Reads every feature, changes nothing. No system settings. |
| Office operator | Sees, edits and runs offices and agents, and reads projects. |

- `*` covers every feature, but not the system modules (files, AI providers and
  keys, extensions, settings…). Those are granted by name or with `system:`.
- Managing users and running arbitrary code (the `code` module) can never be
  granted. Only the super admin has them.

## Reach: where they can do it

| Reach | What the user gets |
|---|---|
| Everything | Whatever their roles grant, with no further limit. The default. |
| By project | The offices those projects use, and only the items that belong to them. Modules with no project data, such as mail, notes and finances, stay closed whatever the role says. |
| By office | The offices and single agents you pick. This limits agents, offices and runs; other modules still follow the role alone. |

For someone outside your household or team, **By project** is the narrowest
choice.

MCP needs a reach of **Everything**. A user limited by project or by office gets
`403 Forbidden` on `/mcp` and works from the dashboard instead. To limit an MCP
client, limit its role: it only sees the tools that role allows.

## Before you share

- **Data is shared, not separated per person.** Two users with `notes:read` and
  no project limit read the same notes. For private, separate data, run one
  instance per person.
- **Agents run with their own permissions**, never those of the person who
  started them. Someone who can run an agent can have it do things they could
  not do themselves, so be careful with write access to `agents`.
- **Never share the kernel token.** Create a user instead.

## For contributors

- Users, tokens and roles: `services/kernel/src/modules/access/`
- Identity and permissions: `services/kernel/src/core/principal.ts`, `permissions.ts`
- Reach: `services/kernel/src/core/scope.ts`
- In an extension: `can()`, `requirePermission()` and `inScope()`, from
  `services/kernel/src/sdk/access.ts`
