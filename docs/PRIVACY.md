# Privacy Policy

LifeKernl is a **local-first, self-hosted** personal life management server. Your data stays on your machine.

## What Data Is Stored

| Category | Data | Storage |
|----------|------|---------|
| Tasks | Title, description, status, priority, due dates | SQLite |
| Contacts | Name, email, phone, company, relationship, interaction history | SQLite + local graph |
| Communications | Email drafts, sent messages, threads, attachments | SQLite + filesystem |
| Reminders | Title, trigger time, recurrence, snooze state | SQLite |
| Shopping | Products, lists, purchases, prices | SQLite |
| Home | Appliances, maintenance, projects, incidents, vendors | SQLite |
| Events | Group events, attendees, RSVPs, waitlists | SQLite |
| Health | Metrics (weight, blood pressure, etc.), medications, appointments | SQLite |
| Finance | Accounts, transactions, budgets | SQLite |
| Training | Workouts, sets, cardio, personal records, programs | SQLite |
| Nutrition | Meals, macros, water intake, fasting, body stats | SQLite |
| Documents | Metadata (title, category, expiry) -- no file content | SQLite |
| Notes | Title, body (markdown), tags | SQLite + FTS5 |
| Chat | Conversation episodes, messages, extracted entities | SQLite + local graph |
| Life Log | Habits, mood, water intake, exercise, notes | SQLite |

## Where Data Is Stored

- **SQLite database**: `./data/kernel.db` (configurable via `SQLITE_PATH`)
- **Graph**: a local file (`data/graph`, Relate) inside the kernel — or, if you add it, a local Neo4j container. Never cloud
- **Attachments**: `./data/attachments/` directory
- **Embeddings**: Computed locally by default with the `Xenova/paraphrase-multilingual-MiniLM-L12-v2` ONNX model (no cloud inference). Only if you set `EMBEDDINGS_PROVIDER=auto` and connect a cloud provider that offers embeddings (OpenAI, NVIDIA) is text sent to it for embedding

All data resides on your machine. There is no cloud storage, no remote database, no data replication to external services.

## External API Calls

### Always local (no external calls)
- Task management, contacts, reminders, shopping, home, events, finance, training, nutrition
- Text embeddings (local ONNX model)
- Moon phase, golden hour, holidays (computed locally)

### Public APIs (no authentication, no user data sent)

| API | Data Sent | Data Received | When Called |
|-----|-----------|---------------|-------------|
| Open-Meteo | Latitude, longitude | Weather, AQI, pollen, UV | Dashboard life panel (cached 15-30 min) |
| sunrise-sunset.org | Latitude, longitude | Sunrise/sunset times | Dashboard life panel (cached 1 hour) |
| frankfurter.dev | Currency pairs | Exchange rates | Dashboard life panel (cached 1 hour) |
| USGS Earthquakes | None | Recent earthquake data | Dashboard life panel (cached 30 min) |

**No user data, personal information, or identifiers are sent to these APIs.**

### Friends (off until you trust someone)

Two LifeKernls can become friends and share directly. To find each other after a
network change they use public Nostr relays (six by default).

- **With no trusted friend, nothing is published** and no relay is contacted
  for it.
- **Once you trust a friend**, your LifeKernl publishes a small signed card every
  few hours: its public key, the LifeKernl version, and the public URL or Tor
  address if you set one up. Your machine's name and local addresses travel
  encrypted, readable only by the friends you trust. Anyone can see that the
  card exists and how many friends it was encrypted for.
- **When your last friend goes**, LifeKernl replaces the card with an empty one and
  asks the relays to delete it. They are run by other people, so that is a
  request, not a guarantee.
- `KERNEL_PEERING_ANNOUNCE=0` keeps Friends off the relays altogether.

**Versions up to 0.6.1 published the card on every start, friends or not, with
the machine's name and local network addresses in the clear.** This page did
not say so. After upgrading, a LifeKernl without friends withdraws its old card by
itself on the first start.

### On by default

A new install also makes these requests. None carries your data, but each
server sees your IP address, as with any download:

| Request | Why |
|---------|-----|
| huggingface.co | Downloads the local embedding model, once |
| raw.githubusercontent.com | Public list of model prices |
| The feeds in the RSS reader's starter list | Fetches their articles; remove the ones you do not want |
| archive.org | Fills the public-domain media catalogs |

### Optional Services (user-configured, opt-in only)

| Service | When Used | What Is Sent |
|---------|-----------|--------------|
| Google OAuth | Contacts/Gmail sync | OAuth tokens (to Google only) |
| Anthropic/OpenAI | Chat, web intelligence, email analysis | Prompts (PII-filtered by default) |
| Telegram/Slack/Discord | Messaging channels | Messages to configured bot |
| Mattermost | Notifications | Notification text to configured webhook |
| Resend | Email sending | Email content to Resend API |
| CoinGecko | Sector discovery (trading) | None (public API, no auth) |
| Bitvavo | Crypto trading | Trading orders (configured exchange) |

**These services are NEVER called unless you explicitly configure API keys and enable the feature.**

## PII Protection

When enabled (default: on), the PII filter automatically redacts sensitive data before sending to external LLM APIs:
- Email addresses
- Phone numbers
- Credit card numbers
- IBANs
- Social security numbers
- IP addresses
- Passport numbers

Configure via `PII_FILTER_ENABLED` (default: `true`).

## Telemetry

**LifeKernl collects zero telemetry.** There are no analytics, no usage tracking, no crash reporting, no phone-home calls. The requests LifeKernl does make are listed under [External API Calls](#external-api-calls).

## Data Export

Export all your data using the backup script:
```bash
bash services/kernel/scripts/backup.sh ~/my-backup.zip
```
This creates a portable zip containing your SQLite database, the generated
secrets and your configuration. It finds the database the kernel is actually
using — inside the Docker volume when the stack is running, otherwise the local
data dir — and verifies the copy before reporting success.

## Data Deletion

- **Delete everything**: remove the data directory. Under Docker that is the
  volume, not `./data`: `docker compose down -v` (this also drops the graph).
- **Delete specific records**: Use MCP tools (e.g., `kernel_crm_delete_contact`, `kernel_tasks_delete`)
- **Soft deletes**: Home appliances, projects, incidents, vehicles, and documents use soft deletes (recoverable)
- **Hard deletes**: Tasks, contacts, reminders, and most other records are permanently deleted

## Data Retention

Data is retained indefinitely until you delete it. There is no automatic data expiration except:
- Notification history (can be purged via dashboard)
- Market snapshots (trading module, 48-hour TTL)
- WebSocket connection state (ephemeral, in-memory only)
