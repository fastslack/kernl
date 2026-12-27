# Kernl is now LifeKernl

LifeKernl, formerly known as Kernl, is the same open-source project with a new
identity. Existing installations, configurations, and data remain supported.

**If you already run Kernl, you do not have to do anything.** Update the way you
always have. Your folders, database, extensions, licenses, API token and
integrations stay where they are and keep working.

## What changes when you update

| | Before | Now | The old one |
|---|---|---|---|
| Command | `kernl` | `lifekernl` | works; says it was renamed, in a terminal only |
| Settings | `KERNL_*` | `LIFEKERNL_*` | read when the new one is not set |
| macOS app | `Kernl.app` | `LifeKernl.app` | see [macOS](#macos) |
| systemd service | `kernl` | `lifekernl` | alias of the same unit |
| Script (from source) | `scripts/kernl.sh` | `scripts/lifekernl.sh` | calls the new one |
| Extension SDK | `@kernl/extension-sdk` | `@lifekernl/extension-sdk` | resolves to the same module |
| Prometheus metrics | `kernl_*` | `lifekernl_*` | both are published |
| MCP server name | `kernl` | `lifekernl` | see [MCP clients](#mcp-clients) |

What does **not** change: `KERNEL_*` settings (they are named after the kernel
process), the `kernel_*` tools, API routes, webhooks, OAuth callbacks, ports,
`.kernl` extension files and their signatures, licenses and extension ids.

## Where the data lives

| Platform | New install | Install from before the rename |
|---|---|---|
| Linux data | `~/.local/share/lifekernl` | `~/.local/share/kernl` |
| Linux config | `~/.config/lifekernl` | `~/.config/kernl` |
| macOS | `~/Library/Application Support/LifeKernl` | `~/Library/Application Support/Kernl` |
| Windows data | `%LOCALAPPDATA%\LifeKernl` | `%LOCALAPPDATA%\Kernl` |
| Windows config | `%APPDATA%\LifeKernl` | `%APPDATA%\Kernl` |
| Docker volumes | `lifekernl_*` | `kernl-public_*` |

LifeKernl looks for the old folder and uses it. Nothing is moved or copied, and
no configuration file is overwritten. A new folder without a database never
hides an old one that has it. On a new install the old name is left as a link to
the new folder, for tools that still look there.

## Settings

For every setting, the first of these that has a value wins:

1. what you pass explicitly (a flag, or a variable set for that command)
2. `LIFEKERNL_<NAME>`
3. `KERNL_<NAME>`
4. the default

An empty value counts as not set. To move a `.env` to the new names, rename the
prefix line by line. There is no hurry, and mixing both is fine.

## Installing for the first time

Follow the [README](./README.md) or run:

```bash
curl -fsSL https://lifekernl.com/install.sh | bash
```

With Docker, choose the project name **before** the first start:

```bash
git clone https://github.com/fastslack/lifekernl.git
cd lifekernl
echo LIFEKERNL_PROJECT=lifekernl >> .env
docker compose up -d
```

## Back up first

Any update deserves one. With LifeKernl stopped, copy the data folder from the
table above, whole: the database, the generated token and the encryption key are
all in it. A backup without `.kernel-encryption-key` cannot read stored secrets.

With Docker, for each volume of the project:

```bash
docker run --rm -v kernl-public_kernel-data:/v:ro -v "$PWD":/out alpine tar czf /out/kernel-data.tgz -C /v .
```

## macOS

Installing `LifeKernl.app` by hand leaves `Kernl.app` in Applications. They are
the same app with the same bundle id and the same data: quit the old one, open
the new one, check it, then move `Kernl.app` to the Trash. Do not run both at
once. `install.sh` replaces the old one for you. The in-app updater updates the
app in place, so its file stays `Kernl.app` until you rename it or reinstall.

## Linux packages

The package is still called `kernl`, so `apt` and `dnf` upgrade it in place; it
also declares that it provides `lifekernl`. A unit you enabled as `kernl` stays
enabled, with your drop-ins. `systemctl is-enabled lifekernl` can then answer
"disabled" although the service starts at boot, because it was enabled under the
other name. To tidy that up:

```bash
systemctl --user enable lifekernl
```

## Docker

An existing stack keeps the project name `kernl-public`, and with it its
containers and volumes, as long as `LIFEKERNL_PROJECT` is not set. **Do not add
`LIFEKERNL_PROJECT=lifekernl` to an existing install without copying the volumes
first**: it would start on new, empty ones. Your data would still be in the old
volumes; removing the line brings it back.

Moving is optional. If you want the new name:

1. `docker compose down` (never with `-v`)
2. `scripts/migrate-docker-project.sh` shows what would be copied
3. `scripts/migrate-docker-project.sh --apply` copies it
4. `echo LIFEKERNL_PROJECT=lifekernl >> .env`
5. `docker compose up -d`, and check that your data is there

The script copies and never deletes. It can be run again safely, refuses to run
while the stack is up, and refuses a target that holds other data. The old
volumes stay until you remove them yourself.

## MCP clients

The name in your client's configuration (`"kernl": { … }`) is yours. Leave it:
tool permissions you granted are stored under it. New examples say `lifekernl`.

## Extensions

Installed extensions keep working, including those built against
`@kernl/extension-sdk`. If you write one, change the import when it suits you.
`npx kernl-ext` is still there next to `lifekernl-ext`.

## Going back

The rename changes no database schema, so the previous version opens the same
data.

- **Packages:** install the previous version over this one.
- **macOS:** open `Kernl.app` 0.6.1 again.
- **Docker, source:** check out the previous tag and start it. If you moved the
  volumes, remove `LIFEKERNL_PROJECT` from `.env`; anything written since the
  move is only in the new volumes.
- **Settings:** 0.6.1 reads only `KERNL_*`. Put back any you renamed.

A later release may bring other changes that cannot be undone this way. Its
notes will say so, and the backup covers you.

## How long the old names last

- `KERNL_*`, the `kernl` command, the `kernl` unit, `@kernl/extension-sdk`: at
  least until 1.0. Removal will be announced in the changelog one minor release
  ahead.
- The `kernl_*` metrics: at least one more minor release.
- Reading the old data folders and the `kernl-public` project: no end date.
- Download names, the `kernl` package, `/opt/kernl` and `/etc/kernl`: they stay
  until installs from 0.6.1 and earlier no longer need them to update.
