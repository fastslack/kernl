# Getting Started with LifeKernl

A personal life management server that works as an MCP tool provider for Claude, with a web dashboard for visualization.

## Prerequisites

- **Bun >= 1.2** (recommended) or Node.js >= 20
- **Docker** (optional — the graph is built in; Docker is for the container stack or an optional Neo4j)

## Installation

```bash
git clone <repo-url>
cd lifekernl
cp .env.example .env
bun install
```

## Minimal Setup

LifeKernl works with **zero external services**. The minimum `.env` needs nothing -- all defaults work:

```bash
# .env (minimal -- everything else is optional)
SQLITE_PATH=./data/kernel.db
```

Neo4j, Telegram, Google Sync, voice, and all other integrations are optional and degrade gracefully.

## Running

```bash
# Development (MCP stdio mode)
bun run dev

# With dashboard (HTTP mode)
DASHBOARD_ENABLED=true bun run dev

# Docker (recommended for production)
docker compose up -d
```

Dashboard: **http://localhost:3086**

## Connect Claude

With LifeKernl running, its MCP endpoint is `http://localhost:3086/mcp`. It needs
your token. `bun run dev` keeps it in
`services/kernel/data/.kernel-auth-token`. For other installs, see
[how to print it](./API_DOCS.md#authentication).

In Claude Code, from the root of the checkout:

```bash
claude mcp add --transport http --scope user lifekernl http://localhost:3086/mcp \
  --header "Authorization: Bearer $(cat services/kernel/data/.kernel-auth-token)"
```

`claude mcp list` should then show `lifekernl` as connected.

Then ask Claude: "Create a task called 'Read GETTING_STARTED.md'" -- it will use the `kernel_tasks_create` tool.

For other clients, follow the guide:
[Claude Desktop](https://lifekernl.com/docs/claude-desktop),
[Claude on the web](https://lifekernl.com/docs/claude-web),
[Cursor](https://lifekernl.com/docs/cursor) or
[any other](https://lifekernl.com/docs/other-clients).

Do not configure a client to run `bin/mcp-server.ts`. That starts a second
kernel instead of connecting to the one you are running.

## First Actions

Once running, try these via Claude or the dashboard:

1. **Create a task**: "Add a task: Set up LifeKernl"
2. **Add a contact**: "Add contact John Doe, email john@example.com"
3. **Set a reminder**: "Remind me to check the dashboard in 2 hours"
4. **Log water**: "Log 1 glass of water"
5. **Check status**: "Give me a morning briefing"

## Module Overview

| Module | What it does |
|--------|-------------|
| **tasks** | GTD task management with priorities, contexts, dependencies |
| **crm** | Personal CRM (contacts, interactions, relationship tracking) |
| **reminders** | Time-based reminders with multi-channel notifications |
| **shopping** | Product inventory, shopping lists, purchase tracking |
| **home** | Home management (maintenance, appliances, projects, incidents) |
| **events** | Group event management with RSVP, waitlists, recurrence |
| **finance** | Accounts, transactions, budgets |
| **health** | Health metrics, medications, appointments |
| **training** | Workout tracking, cardio, personal records, programs |
| **nutrition** | Meal logging, macros, water, fasting |
| **notes** | Markdown notes with full-text search |
| **documents** | Document metadata and expiry tracking |
| **vehicles** | Vehicle maintenance, fuel logs, incidents |
| **goals** | OKR-style goals with key results |
| **comms** | Multi-channel communications (Gmail, drafts, templates) |
| **chat** | Cognitive chat with memory and context retrieval |
| **agents** | AI agents with scheduling, triggers, and learning |
| **dashboard** | Web UI + life intelligence (weather, AQI, moon, clocks) |

Additional Pro extensions (web-intel, DevOps, Cloudflare and the offices)
are distributed separately with a [LifeKernl Pro license](https://lifekernl.com/pricing).

## Optional Features

### Graph
The graph is built in: the kernel runs Relate, an embedded Cypher engine, on
`data/graph`. Memory, semantic recall and the agents' shared experience work
with no setup.

### Neo4j (optional, Graph Data Science)
```bash
docker compose -f docker-compose.yml -f docker-compose.neo4j.yml up -d
# Then activate "Neo4j" in /extensions. Enables GDS analytics:
# contact network analysis, community detection, PageRank
```

### Telegram Bot
```bash
# In .env:
TELEGRAM_ENABLED=true
TELEGRAM_BOT_TOKEN=your-bot-token
TELEGRAM_ALLOWED_USERS=your-user-id
```

### Media tools (Cinema, TV, Torrents)

The media extensions shell out to three programs, and **you should not have to
install any of them**:

| Binary | Needed for | Where it comes from |
|---|---|---|
| `ffmpeg` | transcoding playback, extracting audio for subtitles | bundled (macOS, Windows) · `apt`/`dnf` on Linux · in the Docker image |
| `ffprobe` | reading the real duration of a remote file | ships with ffmpeg, same as above |
| `whisper-cli` | generating subtitles offline (whisper.cpp) | bundled on every platform |

`ffmpeg` is not optional for subtitles, whichever engine you pick. All three —
`whispercpp`, the in-process `transformers` one, and Groq Cloud — start by
extracting the audio with it, so a missing ffmpeg fails the run before the
engine is even reached. That is why the macOS and Windows packages carry their
own: neither platform has a package manager to lean on.

Linux is the exception, deliberately — every distro packages ffmpeg, and the
`.deb`/`.rpm` recommend it, so bundling would add ~160 MB to duplicate one
command:

```bash
sudo apt install ffmpeg      # Debian / Ubuntu
```

If you would rather use your own build of any of the three — a whisper.cpp with
CUDA, say, which we deliberately do not ship — point LifeKernl at it with
`FFMPEG_BIN`, `FFPROBE_BIN` or `WHISPERCPP_BIN`. Those win over the bundled
copies.

`bun run doctor` reports which of the three are present, which path each
resolved to, and prints the install command for your platform when one is
missing. Nothing here is required to run LifeKernl — the media extensions simply
degrade to what they can do without them.

### Security (recommended for network exposure)
```bash
# Generate tokens:
openssl rand -hex 32  # for each value below

# In .env:
KERNEL_AUTH_TOKEN=<generated-token>
KERNEL_ENCRYPTION_KEY=<generated-key>
CORS_ALLOWED_ORIGINS=http://localhost:3086
```

## More Documentation

- [ARCHITECTURE.md](ARCHITECTURE.md) -- System design and module development guide
- [CONTRIBUTING.md](CONTRIBUTING.md) -- How to contribute
- [SECURITY.md](SECURITY.md) -- Security measures and vulnerability reporting
- [PRIVACY.md](PRIVACY.md) -- Data handling and privacy policy

## Connect your AI

LifeKernl needs one LLM for chat and agents. The first-run wizard asks for it; later it lives in **Settings → AI**.

1. Pick a provider. **NVIDIA** is free and recommended: create an account at build.nvidia.com, click "Get API Key", paste it.
2. LifeKernl tests the key with a real tool call before saving anything. If it fails, the message says why and what to do.
3. Every provider you connect becomes a backup for the previous one. Reorder them from Settings → AI.

Local models: start Ollama or LM Studio on this machine and click **Detect**. In Docker, LifeKernl reaches them through `host.docker.internal`.

Claude Code (Claude Pro/Max): sign in with the official `claude` CLI using the command Settings → AI shows, then click **Detect**. LifeKernl never asks for or stores your Claude token.
