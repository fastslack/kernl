# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **Extensions can draw their own section in Settings** (`frontend.settingsPanel`),
  for what plain fields cannot do, such as connecting an account that is checked
  before it is stored.
- **FreeAI as a free AI provider.** Some of the models behind it may train on
  what they receive, so its card says so and LifeKernl never falls back to it on
  its own: it answers only where you or an agent names it, or when it is the
  only AI you have connected.

### Fixed

- **The inbox moves on as soon as you approve or reject.** It used to wait for
  the send to finish, and then could jump away from the item you were reading.
  The row now shows the decision in progress, and a failed one tells you which
  item it was and lets you open it again.
- **A publish is asked once, and clearly.** An agent that passed its work on no
  longer files a second question for a release its office already asked for in
  Approvals. The request names the site, its buttons say "Publish now" or "Send
  back, do not publish", and a question of several lines reads as written.
- **When your AI cannot answer, the chat says why and what to do**, in place of
  the provider's raw error. An outage no longer keeps the chat off until the
  next restart, and an empty answer is reported instead of saved blank.
- **The 3D channel opens on an AI you have connected.** It always asked for
  Claude Code, signed in or not, and left it as the model of your next chat.

## [0.7.0] - 2026-12-28

Kernl is now LifeKernl: same project, same data, new name. This release also
closes several security holes, keeps your changes to agents when an extension
updates, and rebuilds the offices, the Today page and the 3D world.

### Upgrading from 0.6.1

- **The rename asks nothing of you.** Update the way you always have. Your
  folders, database, extensions, licenses and API token stay where they are.
- **With Docker, keep your own `.env`.** The new `.env.example` sets
  `LIFEKERNL_PROJECT=lifekernl` for new installs. Copied over an existing one,
  the stack would start on new, empty volumes; removing the line brings your
  data back.
- **The database updates itself on the first start.** Tasks that a mail created
  by itself, and that nobody started, move out of the list: they now wait as
  suggestions on the Tasks page for you to accept or dismiss. 0.6.1 can still
  open the updated data, and shows them as ordinary tasks again. Take a backup
  before you update, as always.

### Renamed

- **Kernl is now LifeKernl.** LifeKernl, formerly known as Kernl, is the same
  open-source project with a new identity. Existing installations,
  configurations, and data remain supported. `MIGRATION.md` has the details.
  - The command is `lifekernl`. `kernl` still works and says so when you type
    it in a terminal. Both take `--version` now, without starting a kernel.
  - Settings are `LIFEKERNL_*`. The `KERNL_*` names keep working; when both are
    set, the new one wins.
  - An existing install keeps its folders, database, Docker volumes and service.
    Only a new one uses `lifekernl` folders and the `lifekernl` Compose project.
  - The macOS app is `LifeKernl.app`, with the same bundle id and the same data
    folder as `Kernl.app`. `install.sh` replaces the old one.
  - Release files, the deb and rpm package and the MSI keep the name `kernl`,
    because that is how 0.6.1 and earlier find an update.
  - Prometheus metrics are `lifekernl_*`; the `kernl_*` ones are still
    published next to them and will go in a later release.
  - Extensions import `@lifekernl/extension-sdk`; `@kernl/extension-sdk` still
    resolves, and installed extensions need no change.

### Security

- `.env.example` no longer carries a placeholder API token and encryption key.
  Copied as it was, a kernel run from source or with `docker-compose.full.yml`
  took both for real ones, and anyone can read them. The default Docker stack
  and the packages were never affected. If your `.env` says
  `KERNEL_AUTH_TOKEN=REPLACE_WITH_openssl_rand_-hex_32`, delete that line and
  restart: the kernel makes its own. Leave `KERNEL_ENCRYPTION_KEY` as it is,
  even with the placeholder: your stored secrets are encrypted with it, and
  without it they have to be entered again.
- **Dependencies with known holes are updated**, in the kernel, the dashboard
  and the extensions that install their own: the MCP SDK, hono, axios, undici,
  ws, nodemailer (8 to 10), sharp and DOMPurify among them. `link-preview-js`,
  which nothing used, is gone. An MCP request over HTTP can now be 4 MB at
  most. The dashboard is built with Vite 6.
- **The kernel is on zod 4**, which fixes a hole that let a huge collection in
  a tool's arguments exhaust its memory (CVE-2023-54404). Extensions built with
  zod 3 keep working: their tools publish the same arguments and still accept
  numbers, lists and objects sent as text. Two things changed for whoever
  writes one: an object must carry a bare `z.unknown()` or `z.any()` key unless
  it is `.optional()`, and `.default(v)` returns `v` as is, without filling in
  the inner schema's own defaults.
- **Searching chats and foods takes words, not search operators.** A quote or
  a dash no longer makes the search fail, and typed text never reaches
  SQLite's full-text engine as a query of its own.
- **LifeKernl no longer announces itself until you trust a friend.** Up to 0.6.1
  every install published a card on public Nostr relays at each start, with the
  machine's name and local network addresses readable by anyone. Now nothing is
  published without a trusted friend, and the name and local addresses are
  encrypted for the friends you trust. After upgrading, a LifeKernl without friends
  asks the relays to delete its old card; relays belong to others, so that
  cannot be guaranteed. `docs/PRIVACY.md` said there were no such connections:
  it now lists every one.
- `/.well-known/kernl`, open to anyone who can reach your LifeKernl, no longer
  shows the machine's name or local addresses.
- **An exported office or agent no longer carries your private data.** The
  file held the value of every variable, tokens included, and prompts as
  written. Now variables go by name only, and emails, phones, keys, home
  folders and private network addresses are blanked. The dashboard shows every
  text before the download, so you can change what no rule can spot.
- **Offices from extensions that LifeKernl did not sign install switched off**, so
  their schedules wait until you turn the office on; their agents outside an
  office of their own start inactive. An update keeps your choice. Such an
  extension can no longer replace an office or agent it did not install, nor
  chain itself to your agents.
- **Cinema's video proxy checks every redirect.** It checked the first address
  and then followed redirects freely, so a public site could point it at a
  machine on your own network.

### Added

- **Today replaces Home**: one page with what waits for you, your tasks,
  reminders and events, and your team's latest results. Old links to Home still
  work.
- **Offices open in tabs**: Today, with everything that waits for you; Reports,
  with the closing report of each run; the office's own work; Team and
  Settings. An extension can add its own. A button in the header opens the
  office's work as the 3D track.
- **The header shows which agents are at work.** Click one and a small 3D window
  follows it around its office. Extensions can put a live box of their own there.
- **Office work becomes tasks.** An answer that leaves something for you to do
  creates a task linked to its question, and finishing either one finishes the
  other. The Planner shows when each task was started and finished.
- **Offices can draft posts for X**, which wait for your approval like any other
  message.
- **Subtitles are translated with the model you choose.** Cinema suggests up to
  five from your connected providers, with the estimated cost and time.
- **The 3D world has an operations view**, with each office's numbers above it
  and its board on a table.
- **Settings > AI has a tab for models**, and a model its provider retired is
  marked, with a notice and the way to replace it.
- **A project's brief can be filled from its website**, for you to review
  before you save it.
- **Tasks say where they came from**, and a suggestion opens in a drawer where
  you accept it or send it to an office.
- An action can be kept for the owner: called from the dashboard, never by an
  agent.
- **Import an office from a file**, from the new office dialog. It shows what
  each agent is told to do and which tools it asks for. The office is created
  switched off and without schedules; tools that run commands, change the
  system, use your other agents or reach your data stay out unless you tick
  them. What its agents want to send or publish waits as a draft for you to
  approve. This replaces two marketplace installers that nothing called and
  that granted whatever the file asked for.
- **The 3D world moves with one hand on a trackpad.** Two fingers slide the
  building, a pinch zooms at the cursor, Shift with two fingers turns the view
  (so does twisting them, in Safari and the desktop app), and a double tap
  flies to an office. A mouse wheel still zooms; if LifeKernl mistakes one for the
  other, choose it in View → Scrolling.
- **An agent can leave the office.** An extension may say that an agent is
  somewhere else: in the 3D world they walk out, their chair stays empty and
  their nameplate says where they are, until they return or work comes in.
- **Daylight in the 3D world.** Sun, plaster walls, stone floors, cobbled
  streets and grass on the free lots replace the blue office. Every office has a
  woven rug of its own that wears where agents walk, windows with flower boxes
  and wooden furniture, and the building stands in a small town: trees, lamps,
  houses and woods, with hills and clouds on the horizon when you tilt the
  camera down. It is also lighter to draw: one sun replaces 17 lamps. View →
  Look has the same town by night, with lit windows and street lamps, where an
  office you switch off goes dark.

### Changed

- **Nine more pages have the look of the offices**: Memory, Friends, House,
  System, Local Files, RSS Feeds, API Registry, Graph and the old catalog.
- **One «Send to» form everywhere.** Approving a request for a change, handing a
  draft to another project and passing on a task used three different pickers.
  They are now the same form: project, its offices, a repository or by hand, and
  a note. It starts on the chosen project's own office: the development one for a
  change, its main office for anything else. Without a project, you pick.
  Extension pages use the same form (`$shared/send-to`).
- **The Inbox says what each item is for.** Every row, its detail and the
  requests you follow name the project, the repository and the office it goes
  to, or say there is no project. Passing on a task starts on its own project.
- **The Inbox sorts newest first**, by day, or by oldest or most urgent, and
  remembers your choice. Overdue tasks rank with overdue reminders instead of
  under everything else.
- **The Planner's day sheet explains each item**: what it is, its state and
  what its priority and dates mean, with its actions by name.
- **Notifications fit one screen**, with filters, groups and actions on each row.
- **The dashboard loads less up front.** Languages and the 3D world are fetched
  when you use them.
- **New people in the 3D world.** Every agent, the receptionist, the courier
  and the building crew now have sculpted bodies with real joints: they type
  with their forearms on the desk, sit with their feet on the floor, walk,
  talk in meetings and swing a hammer. Each agent keeps the look you chose,
  redrawn, and there are six new ones (Sailor, Traveller, Inspector, Mechanic,
  Postman, Painter). Agents you never dressed now show what they are: the
  white robot runs fixed code, and the one with the face of LifeKernl's logo thinks
  with a model. The chief is that same robot in a captain's coat and cap
  nobody else can wear. Desks got a proper chair, lamp and mug, with the
  screen in front of whoever works there. Keyboards have real keys as you get
  close, on a wooden desk with drawers, a pad, a mouse and papers, and no longer
  flicker when you zoom. Mixing looks no longer costs more: a look is one draw
  call however many agents wear it.
- **Meetings between agents.** Each agent brings the result of its last run
  and reads the caller's context, and leaves remembering what was decided and
  what it owes. Whoever calls the meeting chairs it unless someone outranks
  them. The same agents do not meet twice on a topic within six hours, and an
  agent barred from writing to colleagues can only meet with its own office.

### Fixed

- **The event broker holds up under load** (mtwRequest 0.7.0, bundled). AI calls
  that go through it run side by side instead of one at a time. One client that
  asks for too much no longer freezes the rest, and clients that died or
  stopped reading are dropped. Its link to the kernel comes back by itself:
  when the broker started first, as it did in the desktop app, the link stayed
  down until a restart. A message over 10 MB now closes its connection.
- **A question you took on keeps all its options.** Choosing one that leaves the
  work to you hid the others of that kind, so the list started at 3 and there
  was no way to change your mind. Every option now stays, with yours marked, and
  picking another changes the choice, in the dashboard and in Telegram.
- **Updating an extension no longer undoes your changes to its agents.** Up to
  0.6.1, updating one, or switching it off and on, reset the instructions,
  tools, model, limits, rank, office and schedules of the agents it brought,
  and turned back on the chains you had switched off. Now LifeKernl remembers what
  the extension shipped: values you never touched move to the new version,
  yours stay, and a notice lists where the update had something new for them.
  Tools and variables are merged, so an agent you customised still gets the
  ones a new version needs. Chains and schedules you deleted stay deleted.
- **Mail attachments stay on disk.** The chat's cleanup shared a folder with
  the mail and deleted its attachments after a day, so a PDF did nothing when
  clicked. Mail now has its own folder. A received IMAP mail whose files are
  gone downloads them again when you open it, if it is still on the mail
  server, and the page says so when a file cannot be opened.
- **Tools that answer in plain text work with strict MCP clients.** Some
  extensions declared an output format that says nothing, LifeKernl announced it,
  and clients that check it refused every answer from those tools. LifeKernl now
  announces only real output formats.
- A Nostr relay that could not be reached was counted as having accepted a post.
- A draft you reject in Approvals goes back to the agent that proposed it:
  it gets a letter with the draft and your note, and starts on it right away.
  Before, your note was only kept as a lesson, and nothing happened until
  something else ran the agent.
- A meeting no longer hangs or takes its caller's answer with it: a silent
  turn is skipped after 90 seconds, a long meeting closes with what was said,
  and MCP clients hear progress while they wait. One attendee without a
  working model no longer ends the meeting for everyone.
- An agent that runs low on its token budget gets the same room for its final
  answer as for any other turn, so a model that reasons first no longer ends
  with nothing. When that last call fails, the run says why.
- **Subtitle translations finish, show and stay.** A correct translation of a
  film with little dialogue was refused, models that reason first left most lines
  empty, and the player went back to the original track.
- **A chat whose Claude Code session is gone starts a new one** and keeps its
  messages, instead of failing on every later turn.
- A letter handed to an office is delivered once, even when the request is
  retried.
- A due date without a time is that day where you live. West of Greenwich the
  Inbox showed the day before, and tasks turned overdue on the day itself.
- Extensions start in the language you chose, instead of in English.
- A question from a run without a project names its office's project when it has
  only one.
- **Making subtitles no longer waits forever on a source that goes quiet.**
  After 90 seconds without progress, Cinema stops and says how much audio
  arrived.

## [0.6.1] - 2026-12-16

### Upgrading from 0.6.0

- **Your graph is copied before it is converted.** The built-in graph moves
  to Relate 1.7.0, which converts it the first time it opens it, and Kernl
  0.6.0 cannot open a converted graph. So the first start copies
  `data/graph` to `data/graph.before-relate-1.7.0`: to go back to 0.6.0, put
  that copy in its place. The copy needs as much free disk as the graph
  takes, and the next Relate upgrade replaces it with a new one.
- **The database updates itself on first start**: a trust level per
  installed extension, why an extension was turned off, and a cache of
  revoked community extensions. Back up before upgrading, as always.

### Added

- **Community extensions.** The marketplace lists third-party extensions
  that Kernl reviewed, with their publisher and the permissions they ask
  for. Installing one asks you to accept each permission, and an update
  asks again only for new ones. Every download carries a review signature
  for exactly that version and those permissions, or it is refused. Kernl
  checks for revoked versions at start and on each update pass: a revoked
  one is turned off and you are told why, and nothing is deleted.
- **Dutch**, as a third language next to English and Spanish, across the
  dashboard, the bundled extensions, agent prompts and notifications. Pages
  that only spoke one language (inbox, mail, projects, home, notifications,
  architecture, commander and twenty extensions) now follow the language
  you pick.
- **MCP Connections, rebuilt.** Add a server by URL or by pasting the
  command or JSON block its README gives, and Kernl runs it locally. A
  catalog of 22 maintained servers fills the form for you to check. The
  page no longer shows the values of a server's keys, only which are set,
  and it has a menu entry under AI.
- **Panels draw graphs, timelines as cards, and boards as a pipeline.** A
  board can also be seen as a 3D track that shows where work waits, the
  path each card took, and every move as it happens. It stays still while
  nobody works.
- **The Bandeja sends a draft to any office or project**, with where it goes
  shown as cards and keys to pick them. You can open the agent, office or
  project behind any name, follow a request you sent live, and filter by
  project, requester or repository.
- **Refresh model lists on demand** from Settings → AI and the live popover.
  Claude Code on macOS now reads the models its CLI knows instead of a
  built-in list.
- **X reads post metrics and mentions on its own** every 6 hours, for posts
  up to 30 days old (`TWITTER_SWEEP_HOURS`, 0 turns it off).
- **A forge token is renewed in place** from the project screen: the new
  token is tested first, and the connection keeps its name.

### Changed

- **The built-in graph runs on Relate 1.7.0.** Full-text search is faster,
  graphs with embeddings take less space on disk and in memory, and its
  errors name what went wrong instead of "internal error".
- **Offices load faster** and up to four independent extensions work at
  once, while work for one extension or agent stays in order.
- **The question investigator runs on Claude Code** when your model chain
  starts there, and hands the run to the next model on a usage limit.

### Fixed

- **Voice on Apple Silicon Macs uses a native Piper.** The upstream build
  was for Intel, so without Rosetta every voice-over fell through to a paid
  engine. A Piper built for another CPU is now refused with a message that
  says so.
- **A Claude Code run whose account is signed out mid-run continues on
  another account** instead of failing and losing its work.
- **`kernel_repos_search`** honours globs with directories, skips
  `node_modules` and other vendored folders, and caps the total number of
  results.
- **CRM duplicates**: two profiles on the same shared site (a directory, a
  link-in-bio page) are no longer taken for the same person.
- **A project's forge connection** is found when its URL has no scheme, and
  one whose token has expired is not picked while another works.
- **Office questions that need you** link to the exact page where you act,
  and ask for a GitLab token with the `api` scope the office needs.
- **The X manager list** shows whole posts instead of the first 140
  characters.
- **Dependency builds (Piper, Whisper, FFmpeg) no longer become the
  repository's latest release**, and `install.sh` picks the newest Kernl
  release itself. Between 29 November and 0.6.0, the site and the update
  check found no Kernl build because of it.

## [0.6.0] - 2026-12-01

### Upgrading from 0.5.2

- **On Windows, install 0.6.0 by hand this once.** The update button in
  0.5.2 closes Kernl and then fails to install the new version, leaving it
  closed. So 0.6.0 publishes its Windows files under new names
  (`kernl-0.6.0-windows-x64-setup.msi`, `kernl-0.6.0-windows-x64-portable.zip`),
  and 0.5.2 says the update is not available instead of trying. Download the
  installer from lifekernl.com or the release page and run it over your
  install; your data stays where it is.
- **mtwRequest is on by default.** `BRIDGE_ENABLED` and `RUST_BRIDGE_ENABLED`
  now default to on unless set to `false`. The Docker stack and the desktop
  app already ship the broker, so there is nothing to do. The exception is a
  stdio-only kernel (one per Claude session), which stays off: several such
  kernels on one broker would each answer every RPC.
- **Your token stays the super admin.** Users and roles are new and change
  nothing until you create the first user in Settings → Users.
- **The database updates itself on first start**: tables for users and
  roles, indexes on agent runs, saved scripts, a project's Meta account, and
  video posts for X and LinkedIn. Back up before upgrading, as always.
- **Agents with more than 128 tools start from a small set and load the rest
  on demand**, whatever their progressive-discovery setting. Sending the first
  128 schemas every turn cost tokens and dropped the rest of the catalog at
  random.
- **Personal-data markers and context handoff are off until you turn them
  on**: `PII_MARKERS` in Settings → Security, and `handoff_at_tokens` per
  agent.
- **The Social menu is reorganised** into Mail, Overview, Contacts, Share, IRC
  and Forum. The IRC tab only shows while the IRC extension is on.

### Added

- **Users, roles and scopes.** The owner can create users with their own
  tokens and give them roles that grant permissions module by module, deny by
  default. A user can be held to some offices and agents: everything outside
  their reach is refused or left out of the answer. Agents run with their own
  permissions, never the caller's.
- **Users held to projects.** A user's reach can also be a set of projects:
  they work in the offices those projects use and see only what belongs to
  them (tasks, contacts, agents, growth, sales, the outbox). Anything without a
  project, and the modules that hold no project data (mail, notes,
  finances…), stay closed whatever their roles grant. The Users panel shows
  roles as cards, the reach as Everything / By project / By office, tokens
  with their last use, and a permission editor for your own roles.
- **Users get the live socket too, held to their permissions.** With
  mtwRequest 0.6.0 or later, a signed-in user's dashboard connects to the
  broker: RPC runs over it as that user, with their roles and offices, and the
  reply goes to them alone. On an older broker users work over HTTP, as
  before.
- **LLM calls go through mtwRequest.** The HTTP leg of every call to an
  OpenAI-compatible or Anthropic provider runs on mtw-ai (mtwRequest 0.6.1 or
  later). The chain, fallback, health, the 429 limiter, retries, the call log
  and usage accounting stay in the kernel; keys travel with each call and the
  broker keeps none. With the bridge down or `LLM_GATEWAY=off`, the kernel
  calls the provider itself. Claude Code links are unchanged.
- **One Bandeja for questions, approvals, tasks and reminders.** Each
  approval says who asks, what, and what saying yes does, with counters by
  kind and by project, the full draft one click away, and batch selection
  with Ctrl-click, Shift-click or X.
- **One screen for everything the agents learned.** Lessons, where they came
  from, which agents use them, how confidence moved and whether runs that used
  a lesson scored better than runs that did not, in charts instead of lists.
  It loads in under a second.
- **The LIVE tab shows the whole current run**, drawn like HISTORY, and
  follows it as it goes.
- **A run reads at a glance.** Its goal shows as a title with tags, JSON as
  coloured chips, its input as headline, short links, tables and a coloured
  diff, and lessons borrowed from other agents as a card with who learned
  them and why they were picked.
- **A time machine you can navigate with thousands of moments.** A real time
  axis with a density strip of the whole story, lanes by kind, zoom and pan,
  important moments flagged with jumps between them, filters by kind, agent
  and text, and an "At this moment" panel that lists every fact and what
  changed since the moment before.
- **Personal-data markers.** With `PII_MARKERS` on, emails, phones, cards,
  IBANs, SSNs and IPs reach the model as markers (`[EMAIL_1]`) and are put
  back in tool arguments and in the final answer.
- **A done check an agent cannot argue with.** An agent can name a saved
  script that decides whether its answer is really finished; a failed check
  sends the reason back and the run goes on, up to a limit.
- **Long runs compact into a handoff.** Past an agent's `handoff_at_tokens`,
  the model writes what it established, changed and still has to do, and the
  run restarts from that instead of resending a growing history.
- **Saved scripts for `kernel_code_run`, and a context report** that shows
  per day and agent how many tool definitions were sent and how much stayed
  inside the sandbox.
- **Tools hand pictures to the model and to MCP clients**, instead of a line
  of base64 the model never saw.
- **A compact tool list for MCP clients with small context windows.** With
  `KERNL_MCP_TOOLS=compact` a client loads three tools (search, describe,
  call) and still reaches every tool, through the same permissions and audit.
- **A spam filter per mail account.** Each IMAP account chooses to do
  nothing, list what it would move, or move spam to the server's spam folder.
  Spam gets no draft, agenda entry or office letter, and "Not spam" undoes it.
- **Video posts on X and LinkedIn**, and both answer publish requests from
  other extensions. LinkedIn accounts connect through LinkedIn's own sign-in
  and warn before their token expires.
- **A project's own Meta account** (ad accounts, Pixel, Instagram), tested
  before it is saved and kept read-only.
- **Project connectors can report the signup role, a referral code and
  qualified referrals.**
- **Meetings show how they advance and what they decided.**
- **Claude accounts reorder by drag and drop** in the live popover.
- **The working list says which issue each agent is on.**

### Changed

- **One look for every dropdown**, and a View menu grouped in sections with
  submenus.
- **The office look across the dashboard**: Projects, Agenda, Approvals and
  Social (Mail, Overview, Contacts, Share, IRC). Contacts are a list instead
  of tiles.
- **Office panels open on the work queue**, with views as a tab bar, quick
  filters beside the search, and a record detail that keeps what you act on
  in one pinned block.
- **The 3D world draws in a fifth of the calls**, so it runs smoother on
  modest GPUs and laptops. The glass around the floor no longer makes the
  scene render twice, static pieces that share a material are merged once
  the world is built, each figure is a handful of meshes instead of one per
  body part, and shadows are only recomputed while someone is walking. Walls,
  meeting rooms and corridors gained detail on top of that. The agent, chief
  and office panels also open without the 3D, and the AI group opens on its
  Overview.
- **The Agenda is redesigned**, with month labels that no longer overlap.
- **A run near the end of its token budget writes an answer** from what it
  gathered instead of aborting on one more tool call.
- **The built-in graph runs on Relate 1.4.0.** It is faster (a whole-memory
  audit takes about 20% less) and it now supports vector properties, APOC
  write procedures and a time limit per query. Graphs saved by earlier
  versions open as they are.
- **The RSS reader shows just the article** when a post comes without its
  text: the lists, author rows and sharing prompts around it are left out. When
  that reading does not match the page's own text, the reader keeps the
  previous one.
- **Checking mail while its office is switched off offers to switch it on**
  and check in one click.

### Fixed

- **The kernel boots when the broker is down** and connects once it comes up.
  Before, it exited with `Bootstrap failed: Client is not connected`.
- **RPC over the broker keeps working after a reconnect.**
- **A kernel no longer takes over another kernel's bridge socket.** Desktop
  installs get a socket of their own (`<data>/run/kernl.sock`, or a named pipe
  on Windows), and the public Docker stack shares the kernel's socket with
  mtw-request so the broker can call into it.
- **A Claude Code run no longer hangs for hours** after its CLI has finished.
- **Claude sign-in shows the link on a Linux server with no desktop**, as it
  does in a container.
- **Sandboxed agent runs work on deb, rpm and desktop installs.** They failed
  at once looking for `/app`.
- **Claude account rotation keeps going** when a resumed run finds the next
  account signed out.
- **The working list is right**: a finished run's agent no longer shows as
  working, and an agent busy on other work does.
- **Claude Code runs record the lessons their prompt carried.**
- **The experience graph keeps vectors of the active model's size.**
- **Sending the AI's opinion on an owed question no longer fails silently**,
  and an option named like the take button takes the question on.
- **GPT-6 and gpt-5.6 models take tools.**
- **Tools called from `kernel_code_run` keep the caller's context.**
- **Google sign-in returns to the dashboard's public address.**
- **The first-run wizard runs once per install**, not once per browser, and
  leaves out the steps the user may not configure.
- **The live socket opens on native installs**, and LIVE reads the run over
  HTTP when the socket is down.
- **A refused repository access ends at the page that grants it.**
- **X: the account fields match the developer console**, GET requests are
  signed correctly, and a stale error clears when a post goes out.
- **A fact that a change had ended no longer shows as current again.** When
  two updates to the same fact overlapped, the older one could write its
  values back over the newer one. Memory and the time machine now show what
  the database holds.
- **On Windows, the update and restart buttons no longer leave Kernl
  closed.** The step that waits for Kernl to exit before installing or
  restarting never finished, so nothing came back up. It now waits through
  PowerShell, and if that check cannot run it gives up without touching the
  install.
- **Mail shows one search box**, not two.

### Security

- **The dashboard's nginx is pinned to 1.31.9**, which fixes the five CVEs
  disclosed on 2026-11-18. The dashboard used none of the affected paths, but
  a floating tag could keep a cached vulnerable base.

## [0.5.2] - 2026-11-18

### Upgrading from 0.5.1

- **Search by meaning runs inside Kernl by default; LM Studio is no longer
  needed for it.** The default embeddings provider is now the in-process
  model `Xenova/paraphrase-multilingual-MiniLM-L12-v2` (384 dimensions, the
  same weights LM Studio serves as
  `text-embedding-paraphrase-multilingual-minilm-l12-v2.gguf`). On first start
  it downloads once (464 MB, into `<data>/data/transformers-cache`), then
  re-embeds stored learnings, run goals and memory in the background; until a
  row is done it is still found by its words. To keep the previous behaviour,
  set `EMBEDDINGS_PROVIDER=auto` (the /models chain) or `lmstudio`.

### Added

- **How each agent's instructions evolved, in the graph.** Every version of an
  agent's instructions and every improvement cycle are projected into the
  graph: which version revises which, the cycle that proposed a version, the
  one it started from, its score before and after, and the failed runs that
  started it, joined to the runs and lessons already there. The graph explorer
  shows it; the full text stays in the database.
- **The in-process embeddings are a first-class provider, chosen in Settings →
  AI.** A note under the connections names the model, the device it runs on
  and why, and how many rows are still being re-embedded; its picker switches
  between "On this computer", "Model chain" and "LM Studio only"
  (`EMBEDDINGS_PROVIDER` = `local`, `auto`, `lmstudio`). The model is
  multilingual (most stored memory is Spanish; the old fallback,
  all-MiniLM-L6-v2, was English-only). `EMBEDDINGS_LOCAL_MODEL` picks
  `Xenova/multilingual-e5-small` or another ONNX repo, `EMBEDDINGS_LOCAL_DTYPE=q8`
  a 113 MB model that is faster and slightly less precise.
- **The device is chosen on its own: GPU when it is faster, CPU otherwise.**
  Candidates come from the platform and from what the shipped onnxruntime-node
  carries: CoreML on macOS, DirectML on Windows, CUDA on Linux x64 when its
  provider library is present. Each is timed once against the CPU and kept
  only if it wins; the verdict is cached per model and onnxruntime version, a
  provider that fails to load or to run falls back to the CPU, and the log
  says which device was picked and why (`embeddings/local: … on CPU — …`).
  On Apple Silicon the CPU wins: CoreML splits this model into 97 partitions
  and runs 2.5–5× slower. `EMBEDDINGS_DEVICE` pins one.
- **Rows embedded by another model are re-embedded in the background.**
  Searches only compare vectors of the same model, so rows written while
  another provider served (the fallback during an LM Studio outage, a
  previous default) were invisible to search by meaning. When the active model
  changes — a setting, a provider that comes back, a new default — learnings,
  run goals, agent memory, the brain index and chat memory carrying another
  model's vectors are embedded again, newest first, and the experience graph
  picks the new vectors up.
- **Chat memory and the brain index follow the active model.** Chat memory
  always embedded with all-MiniLM-L6-v2 whatever /models said, and neither it
  nor the brain index recorded which model made a vector. Both now record it
  (`embedding_model` on chat `Memory` nodes, a column on `brain_items`), search
  only within the active model, and are converted by the re-embed — chat
  memories written before this release included. A primary whose vectors do
  not fit chat memory's 384-dimension index (OpenAI's 1536) leaves chat memory
  on the in-process model.
- **A work item can be held or snoozed.** Held until lifted or snoozed until
  a time, with its reason and owner, through the API or three agent tools;
  lifting it tells the agent named for it (`HOLD-LIFTED`).
- **Questions remember the state of their work item.** An office orchestrator
  reports each item's state (`PUT /api/agents/subjects/state`); when the item
  moves on, open questions asked in another state are dismissed with the
  reason, and a late answer is refused (409 superseded) instead of acting on
  an item that is no longer where the question saw it. Offices that report no
  states behave as before.
- **Offices declare the letter types they read.** A letter missing a required
  field is refused to its sender with an example, and asking an open question
  again returns the existing one instead of filing it twice.
- **Agents see what was already tried on their issue.** The system prompt
  lists the latest finished runs on the same issue or its parts, by any
  agent, with their outcome (`agents.earlierAttempts = false` turns it off),
  and each run is linked to its work item in the experience graph.
- **Questions name the project they are about**, beside the agent, in the
  card and in the inbox.
- **Extensions can draw their own tools in the agent run views**
  (`frontend.toolRenderers`); a renderer that fails leaves the plain text.
- **The sidebar menus can be ordered and hidden** in Settings → General →
  Menu. Chat and System stay at the bottom, and choosing Personal or Business
  only hides menus instead of turning extensions off.
- **Backup models within one provider.** In Settings → AI, "+ Model" on a
  provider adds another of its models as a fallback ("backup 1", "backup
  2"), with Remove and Reorder like any other link. Until now only Claude
  Code took more than one, so a setup with only NVIDIA had no backup at all.

### Changed

- **The auto chain notices when a provider comes back.** When every /models
  embeddings link was down and the in-process model took over, the kernel
  re-probes every five minutes and switches back (re-embedding what the
  fallback wrote) instead of staying on the fallback until a restart.
- **A changed embeddings setting applies without a restart.** Every consumer
  (agents, tool memory, cinema, RSS ranking, brain) follows the new client.
- **Every office's Questions tab groups questions by how long they have
  waited**, like the chief's, which now lists the newest first.
- **Installs download through lifekernl.com**, which counts them and
  redirects to the same file on GitHub; `install.sh` falls back to GitHub
  when the site cannot be reached.

### Fixed

- **"Update to vX" in Extensions updates the extension.** It only re-enabled
  the installed version, hung on "Installing…" and offered the same update
  again.
- **Bundles packed on a Mac install on Linux.** macOS's tar added `._` files
  that failed the integrity check there.
- **The dashboard's live socket comes back on its own** after an outage,
  instead of leaving the tab on polling until it was reloaded.
- **`backup.sh` backs up a packaged install** (desktop app, deb, rpm), not
  only a source checkout.
- **The embeddings provider picked in Settings survives a restart.**
- **`kernel_agents_inbox_ack` takes one id or a list written as text**,
  instead of failing and leaving the letter unacked.
- **Connecting a provider reaches agent-advanced without a restart.**
  Auto-evaluation, meetings and reflection kept the providers they found at
  boot, so on an install with only NVIDIA every evaluation still went to a
  signed-out Claude Code and failed until the next restart.
- **The chat uses every backup model of a provider.** It kept only the first
  model of each provider in the chain and skipped the rest.

### Security

- **Three kernel dependencies move past their open CVEs:** protobufjs 7.6.6
  (CVE-2026-41242 and five more), tar 7.5.23 (CVE-2026-59873 and four more)
  and proxy-addr 2.0.8 (CVE-2026-90711). The kernel never sets `trust proxy`,
  so the proxy-addr one had nothing to exploit here.

## [0.5.1] - 2026-11-13

### Upgrading from 0.5.0

- **An install whose move to the built-in graph failed tries again on its
  own.** On a busy install the 0.5.0 copy from Neo4j failed and stayed on
  Neo4j (`Neo4j import incomplete` in the log): nothing was lost, and the
  first start of 0.5.1 copies it again. Nothing to do by hand.
- **A deb or rpm install still needs the command once, for this update.** The
  updater arrives with this package, so the install that is upgraded to it
  runs the old way; every update after it goes through the button.

### Added

- **A deb or rpm install updates from the button without a password,
  servers included.** The kernel runs as an ordinary account, and the only way
  it had to ask for root was the desktop's password prompt (pkexec), so on a
  machine without a desktop the button downloaded the package and handed back
  a `sudo apt-get install …` to run by hand. The packages now ship
  `/opt/kernl/bin/kernl-system-update` and one sudoers line that lets any
  account run that script, and only it, as root. It copies the file somewhere
  root owns, checks it against the release's `SHA256SUMS` fetched by root from
  the official repository, refuses anything that is not the kernl package or
  not newer than the one installed, and installs it with the distribution's
  own tool. To turn it off, create `/etc/kernl/system-update.disabled`; the
  button then falls back to pkexec and the printed command, as before.

### Fixed

- **The copy from Neo4j works while the kernel writes to it.** It checked the
  built-in graph against the counts taken when it began, but the kernel keeps
  writing to Neo4j during the copy (the agents' experience graph alone syncs
  tens of thousands of runs on the first start), so every copy on a busy
  install failed and was retried, and failed, on every start. It now checks
  the graph against what it wrote, skips a relationship to a node created
  during the copy, and catches up after the switch. On a copy of a real
  install: 62k nodes and 136k relationships in 34 seconds while the graph
  grew, every label matching Neo4j five minutes after the switch.
- **Everything is projected again after the live switch.** Passes still
  running on Neo4j when the switch closed it never finished and held up every
  later sync and backfill (about 38k agent runs never reached the new graph).
  After the switch the backfills run again and the experience and decision
  graphs re-project from SQLite.
- **A failed copy says why.** The reason recorded in `kernl_upgrades` was
  three lines of stack; it is now the error itself.
- **The Docker image builds on ARM.** `bun install` hung in node-gyp on
  arm64; the Node headers are now fetched once during the build.
- **`AGENTS_SCHEDULER=off` also stops relaunching agents with answers
  waiting** on start, like the scheduler and the inbox sweep.
- **Backups now include the built-in graph.** Since 0.5.0 the Relate store
  (`data/graph`) is the only copy of chat long-term memory, the links between
  contacts and the news archive, and `backup.sh` left it out. It now copies the
  store while the kernel keeps running (a read-only snapshot written out as a
  fresh store), reopens the copy and checks its node and relationship counts,
  and fails if they differ. `restore.sh` puts it back for `--docker` and
  `--native`, keeping the store it replaces as `graph.before-restore-<time>`.
  A Docker restore also hands the restored files to the kernel's user:
  `docker compose cp` wrote them as root. On Docker the snapshot is verified
  inside the kernel container, so a host without bun (most servers) can run
  `backup.sh`: it stopped at "bun not found" before.

## [0.5.0] - 2026-11-13

### Upgrading from 0.4.6

- **The graph is built in now, and your install moves to it on its own.** On
  the first start of this version Kernl switches to Relate, the embedded graph,
  once. Nothing to do by hand:
  - **No graph before** (the desktop app): Relate is switched on and filled from
    your SQLite data in the first minute. If a Neo4j with data in it answers
    (older stacks wrote chat memory there even with the graph switched off),
    it is copied instead.
  - **Neo4j before** (every Docker install): Kernl starts on Neo4j as before
    and copies the graph into Relate in the background (chat memory, contact
    links, news, the agents' lessons and decisions), all of it but the cinema
    catalogue, which no longer lives in the graph (see below). When
    the copy is done and the counts check out it switches to Relate without a
    restart, then brings over what reached Neo4j during the copy. Neo4j is left
    exactly as it was; activating it again in /extensions is the way back. The
    copy takes about 1 ms per node or relationship on an M-series Mac, and
    Kernl keeps working all along. On a real install the cinema catalogue was
    0.93M of 0.95M nodes; without it the rest (13k nodes, 7.5k relationships)
    copied in 7 seconds. A restart during the copy starts it over.
  - **Neo4j not running at that moment**: Kernl starts on Relate anyway, filled
    from SQLite, and brings over what lives only in Neo4j (chat memory, contact
    links, news) as soon as Neo4j answers. It checks on every start and every
    30 minutes.
  - **If the copy fails**, Kernl stays on Neo4j with all its data and tries
    again on the next start.
  - **Large graphs**: Relate keeps the graph in memory, with no cap unless one
    is chosen. Before copying, Kernl estimates how much your graph will take and
    copies it under 1.5× that, up to what the machine can hold (the container's
    memory limit, or 80% of RAM), then keeps that cap as Relate's memory limit.
    A graph larger than the machine can hold stays on Neo4j, and the copy is
    only tried again once there is more memory (or a larger
    `RELATE_LOGICAL_GRAPH_SIZE_LIMIT`), not on every start.
  - **Memory and start time**: Relate holds the whole graph in RAM. The
    install above, without the catalogue, takes 2.7 MB on disk, peaked at
    230 MB while copying and opens in a fraction of a second; with the
    catalogue it was 3.3 GB, 12.2 GB and two minutes. A large graph of your
    own still needs that kind of headroom.
  - What happened is recorded in the `kernl_upgrades` table and the log
    (`Graph upgrade: …`).
  - To stay on Neo4j (you use Graph Data Science, say), set
    `KERNL_KEEP_NEO4J=1`. `KERNL_GRAPH_UPGRADE=off` skips the step entirely.
- **Docker:** update with `scripts/kernl.sh update` — it pulls, builds while
  the old kernel keeps serving, and recreates the kernel and the dashboard with
  the offices drained first, as `restart` does. While the `neo4j-data`
  volume exists it keeps the Neo4j service up, so the copy can read it. Once
  the log says the upgrade is done you can stop it with
  `scripts/kernl.sh stop neo4j`; your data stays in the volume.
- **The graph's schema upgrades on start**: fact times become native
  datetimes, embeddings become `VECTOR<FLOAT32>`, lessons get the time they
  were learned, and the provenance links are rebuilt from the audit table.
  Nothing to do by hand.
- **Migration agents 64 runs on start**: questions remember what they are
  about and who answered them, through which channel.
- **Bundled extensions that changed carry a new version** (Cinema 1.38.0, and
  Agent Advanced, CRM, Google Sync, Goals, Notes, Reminders, Repos, Shopping
  and Tasks one patch up), so an install whose copy lives in the extensions
  folder takes the new code instead of keeping 0.4.6's.
- **The cinema catalogue leaves the graph.** It was a projection of SQLite
  (works, Wikidata identities, directors, genres, subjects, collections) that
  nothing read any more once its vectors moved to SQLite, and on a real
  install it was ~90% of the graph. The copy from Neo4j leaves it behind, and
  a built-in graph that already holds it gives it back once on start (the
  CRM's people stay: only directors without a CRM id go). Browsing, search,
  similar titles and "for you" work as before. Recovering yearless uploads by
  their aliases now runs on a SQLite full-text index (migration cinema 22
  builds it from the aliases already pulled), and its proposals still go to
  review. The cinema share of the graph is gone from System › Storage; titles
  a limit there left out stay out of semantic search.

### Added

- **Agents learn from each other.** Runs, the tools they used and the
  lessons drawn from them are projected into a shared experience graph, and
  an agent's prompt carries other agents' lessons that fit its goal, ranked by
  relevance, confidence, shared tools and shared office, and marked as
  untrusted data. Every change in what an agent knows is recorded and
  announced.
- **Office packs.** An office's lessons export as a JSON or Markdown file with
  emails, phones, tokens and home paths blanked; importing one stages its
  lessons for review (`kernel_office_pack_review`), with confidence capped at
  0.6.
- **Facts with two timelines.** `kernel_facts_assert`, `_retract` and `_query`
  keep when each fact was true and when Kernl believed it; a new value ends or
  corrects the old one and nothing is deleted. `kernel_facts_explain` answers
  why Kernl acted and what it knew then.
- **`kernel_brain_ask`:** one question over brain items, chat, memories, the
  agents' lessons and the graph's people, tasks, notes, mail and events, by
  meaning and by words, fused into one ranked list.
- **One person across every source.** Contacts keep every email, phone and
  handle they are known by; `kernel_crm_duplicates`, `kernel_crm_merge` (with a
  snapshot) and `kernel_crm_not_duplicate`, and `kernel_crm_person_360`.
- **Provenance.** Every write through a tool records who made it, whether it
  worked and the ids it touched (kept 180 days); `kernel_audit_who_changed`
  and `kernel_audit_changes`.
- **Agents read the graph.** `kernel_graph_schema`, `kernel_graph_query`
  (one read-only statement, checked three ways) and `kernel_graph_ask` (a
  question in plain words); `kernel_graph_scratch` and `kernel_graph_slice`
  give a run a private graph to write in. Outside MCP clients never see
  `GRAPH_PRIVATE_LABELS` (mail, chat memory and facts by default).
- **Graph analytics on any engine.** `kernel_graph_analyze`: PageRank,
  communities, components and betweenness, with GDS when the graph has it, a
  remote GDS when `GDS_REMOTE_URI` is set, and plain TypeScript otherwise.
- **A graph explorer** at /graph: the graph in 3D, by label or search, with
  neighbours pulled in one or two hops out.
- **Code graph for repos.** `kernel_repos_code_hotspots`,
  `kernel_repos_code_owners` and `kernel_repos_change_impact`, from git
  history.
- **Places.** Where events, trips and hotels are, and what is near
  (`kernel_places_near`); geocoding only with `PLACES_GEOCODER=nominatim`.
- **A time machine over what Kernl knew.** Pick a person, company or agent and
  a moment: Kernl rebuilds what it knew then, who wrote each fact, which ones
  were replaced later, and the agent runs that acted on a fact while it was
  already stale. In the 3D office the graph rises as a hologram over its office.
- **The engine room.** The graph at work: the latest statements with the
  engine's own timing, the schema as a blueprint, index use, and the path
  between two names. A room of its own in the 3D office.
- **What the offices learned.** Each lesson's impact (the runs that recalled
  it, what changed, how its confidence moved), a library of every lesson by
  week with its lineage across agents, and a constellation that places lessons
  by meaning; a recalled lesson flares and sends a beam to the desk that got it.
- **Agents' decisions are remembered and measured.** Every answer to an
  agent's question records who gave it and through which channel (dashboard,
  WhatsApp, Telegram, API, the Chief). When the same kind of question keeps
  getting the same answer, the next one shows it as a suggestion, and how
  often that suggestion was right is measured. An office can let a category be
  answered on its own once it has been right at least 97% of 30 times, and
  only where an extension says the case is safe; one question in ten still
  goes to a person, to keep measuring.
- **Environment facts.** When agents are blocked by the same outside cause
  (a server down, a missing credential), it is recorded once; they wait on it
  instead of asking again, and closing it wakes them all.
- **Decisions in the graph.** Questions, the work they are about, who decided
  and what was going on at the time become nodes, so an agent can ask what was
  decided last time about the same pull request and what changed since.

### Fixed

- **The Docker image builds on ARM.** whisper.cpp's CPU variants include one
  bookworm's compiler does not know on arm64, so the kernel image failed to
  build on Graviton, a Raspberry Pi or Docker on an Apple Silicon Mac.
- **`LIMIT $n` on Neo4j.** The JavaScript driver sends every number as a
  float, which Neo4j refuses after `LIMIT` and `SKIP` ("'5000.0' is not a valid
  value"): the cinema graph's orphan cleanup, the graph explorer, chat memory
  and the lesson constellation failed on Neo4j. The parameters a statement
  pages with are now sent as integers.
- **`AGENTS_SCHEDULER=off` left the inbox sweep running**, which woke agents
  for letters already waiting. It is off with the scheduler now.
- **Chat with Claude Code moves to the next connected account** when one hits
  its usage limit, and to the rest of the model chain when every account is
  out, instead of ending the turn on a 429.
- **Relate's memory limit is applied.** Under Bun the cap never reached the
  engine; a limit chosen in /extensions (or the one the upgrade sizes) is now
  enforced, and no limit is applied unless one is chosen.

## [0.4.6] - 2026-11-08

### Upgrading from 0.4.5

- **Migrations run on start**: agents 58–59, projects 9–13, storage 3 and
  tool-memory 2, plus new versions in the comms, Google sync, Cinema and GitHub
  extensions. Nothing to do by hand.
- **The Work menu is now one inbox.** Bandeja replaces Overview, Tasks,
  Reminders and Approvals in the menu. Those pages still open from a link:
  Approvals stays as the full editor and `/work` goes to the Bandeja.
- **New offices default to claude-sonnet-5-5.** claude-sonnet-4-5 is no longer
  served, so offices and chains that named it were falling through to their
  fallback.
- **Restart the Docker stack with `scripts/kernl.sh`.** It pauses the offices,
  lets running agents finish, restarts and resumes them.

### Added

- **Bandeja.** Everything that waits on you in one list, most urgent first:
  drafts to approve, agents' questions, tasks and due reminders, with each
  item's actions beside it.
- **A project's own accounts.** Cloudflare, Datadog, AWS, a git identity, a
  Google account linked by consent and any custom deploy variables, each tested
  before it is saved and handed only to that project's deploys.
- **Approvals that branch.** A draft can offer a choice before you approve it,
  a failed send can be discarded, and any draft or failed item can be handed to
  an office to sort out.
- **Several Claude Code subscriptions.** Kernl rotates to the next account when
  one hits its usage limit, and the Live models pill shows each account's
  5-hour, weekly and per-model usage.
- **The agenda reads your mail better.** Dates inside attached tickets and
  bookings reach the calendar, the same thing mentioned in several mails stays
  one item, and titles come in your language.
- **Storage ceilings for the graph.** A size limit for the graph database and
  per-module budgets (Cinema first), plus retention for tool memory and old
  agent runs.
- **Agents pick skills by meaning** and can run on their own model chain only,
  learning a cheaper model per kind of letter from their own runs.
- **Spam auto-label** for IMAP and Gmail, conservative and review-only.

### Changed

- **Screens that fit one screen.** AI Overview, Agents, Evolutions, Ranks and
  Offices, Projects and the Agenda show their content without scrolling.
- **Offices spend fewer tokens.** A dossier per ticket, letters that wait for
  news, long lessons focused on the task, and one nudge to continue when a model
  returns an empty reply.
- **A retired model leaves the chain.** After three failures a model its
  provider stopped serving moves to the end of the chain and shows in the
  discarded list under its own name.
- **Friends shows what Tor is doing**: the circuit building and the path a
  friend's request travels.
- **Header icons in one family**, and the mail button opens what needs an
  answer across every account.

### Fixed

- **Claude usage limits no longer end runs as completed.** A run cut by the
  limit keeps its letter, and a scheduled run goes again when the limit lifts.
- **Reasoning models no longer answer with nothing** after a long tool result:
  an agent's turn now gets up to 16k output tokens instead of the adapter's 4k.
- **Email HTML sanitizer** updated to sanitize-html 2.18.1, closing six
  published bypasses.
- **Extension pages update in place**: a new bundle reaches the browser without
  a hard reload.
- **An office serving several projects** files each draft under the project it
  is about, and answers resume in the asking run's project.
- **Rebuilds keep the stack's compose overlays**, so host mounts are no longer
  dropped.

## [0.4.5] - 2026-10-16

### Upgrading from 0.4.4

- **Switching an office off is now graceful.** Nothing new starts and the runs
  under way finish, including what they delegate. "Cortar ya" on the office
  switch (or `cut_now: true`) cancels them on the spot, as off used to.
- **Migration 57** adds the owed question status; it runs on start.

### Added

- **Operator comms.** One driver picks the operator's channel for questions,
  reminders and resolutions: Telegram with inline buttons and Q-codes, a
  notification elsewhere. The answer comes back the same way.
- **"Te toca", "Lo veo yo" and "Listo".** A question can leave a task with the
  operator; it is reminded on a timer, counted in the dashboard, and closing it
  retires the asker's "keep waiting" letter.
- **Office panel tabs**: Panels, Questions, General, Team, Repo, Projects and
  Environment. An office's own panels open first, and its board shows each
  column's real total.
- **Outbox.** Designed email keeps its layout and carries List-Unsubscribe.
  Aprobaciones filters, previews and test-sends drafts, opens one straight from
  a link (`?item=`), and a scheduled approval can be withdrawn back to draft.
- **Growth Engine core**: funnel and referral events in the project connector,
  outbox auto-approval policies, a KPIs panel view and read-only Google
  Analytics and Search Console scopes.
- **Google account card** in Settings → Integrations, with its status, a
  Connect button and the redirect URI to register. Sign-in returns to the
  screen that started it.
- **New 3D characters**: retro, adventure, expressive 2D, life-sim and arcade
  skins, each with its own animation timing.
- **Code shows as code** in agent output: files a tool printed, fenced blocks,
  Bash commands and terminal output in coloured, unwrapped JetBrains Mono.

### Changed

- **Less LLM spent on self-improvement.** Reflection runs only when a failure
  is newer than the last cycle. Auto-eval grades every failure, but a completed
  run at most once an hour per agent (`__eval_every_min__`, 0 for every run).
- **Per-agent opt-outs** for offices that drive their agents by protocol:
  `__unattended_ask__: false` stops reading each unattended report for operator
  asks, and `__answer_resume__: false` stops relaunching the asker on an answer.
- **Questions that take one answer are settled together**, and
  ask_supervisor takes 2 to 4 options, the preferred one first.
- **The top agent's office** is rebuilt around a dais with a row of visitor
  armchairs, and reception gets a dressed counter.
- **3D nameplates sit on top of the head** instead of over the face, and
  clicking an agent up close keeps the camera where it is.
- **The LIVE tab shows the whole goal** an agent was given (up to 8000
  characters, not the first 300).
- **SDK**: `structuredResult` wraps lists as `{ items }`, and outbox channels
  can declare `needsAccount: false`.

### Fixed

- An agent whose run a kernel restart cut short no longer shows as running.
- Sandboxes mount a per-run copy of `.claude.json`, so the CLI's rewrite of the
  original cannot pull it out from under the bind mid-start.
- Answers come back when the run that carried them dies.
- Operator reminders never repeat a question when two sweeps overlap.
- The browser's context menu stays shut over the 3D page's panels and modals;
  text fields keep it for paste.
- An internal draft from a run outside any project goes to the office's only
  project.

## [0.4.4] - 2026-10-14

### Upgrading from 0.4.3

- **The onion address no longer reaches the kernel.** It used to forward to
  the kernel's own port, which put the dashboard, `/mcp`, `/api/health` and
  `/api/metrics` on a public address behind only the owner token. It now
  reaches a separate gateway that serves the presence card and nothing else,
  until you publish a service from the Friends page. Over Tor, friends reach
  only what you publish there.
- **Tor is started by the kernel, not by the container entrypoint.** The
  switch on the Friends page turns it on and off without editing `.env` or
  restarting; `KERNEL_TOR=1` only sets the default until the switch is used.
  The onion key in `/app/data/tor/kernl` is kept, so the address does not
  change.
- **Choose an edition.** Setup gains a personal/business step. On an install
  from before editions (migration 4 marks it), choosing one only ever turns
  extensions on, never off.

### Added

- **Personal or business edition.** It decides which free extensions start
  active, which starter team setup offers, and the context every agent gets.
  Change it from Settings → General; the extension store filters by it and
  marks extensions made for only one.
- **Model Bench** (`/bench`) scores every connected model on Kernl's own
  kinds of work: tool calls, agent tasks, JSON, numbers, language, long
  context and prompt injection, with deterministic checks, cost and history.
  The LIVE pill shows one dot per model of the chain and each one's score.
- **System overview** (`/control`): how this Kernl is doing at a glance, with
  a way into every part of it.
- **"What would the AI answer?"** on an office question is now answered by a
  read-only investigator that reads the issue, its merge request, the code
  and the git history before giving an opinion, and shows its progress.
- **Office panels.** An office can declare panels (sources, views and actions,
  `panels.v1`) in the Office Kit manifest or an extension's office seed. They
  show as tabs in the office's 3D panel and open from the whiteboard in its
  room. Every read and action is validated, rate-limited and audited.
- **More AI providers**: Cerebras, Mistral, Together, Fireworks, Kimi, Qwen,
  Z.ai, Xiaomi MiMo, and any OpenAI-compatible server. They come with brand
  icons and a two-column picker.
- **Tor in the native packages.** Linux, macOS and Windows builds ship Tor,
  so a native install can be reachable from anywhere too.
- **Answer a report's choices from My Office**; the pick goes to the agent's
  chat.
- **An agent can opt out of self-grading** after each run, and extension
  seeds can opt one out.
- **`scripts/kernl.sh`** starts, stops, tails and checks the local stack.
- **A compact JSON viewer** for tool calls, results and agent messages.

### Changed

- **Scheduled agents run in parallel**, so one long run no longer holds back
  every other schedule.
- **A connected provider's model is chosen with the model picker**, Claude
  Code included; the model is tested before it is saved.
- **The message stream shows each post's time and tokens** in their own
  columns on the left: the clock, how long the post took, the tokens it
  consumed and the run total so far. `claude_code` agents now report their
  tokens per model turn instead of only at the end of the run.
- **The office panel is wider**, its board is coloured by state, and Destroy
  office moved out of the footer into a danger zone.
- **3D walkers take the shortest corridor path** around desks, meeting rooms
  and the reception, and carry their message inside their nameplate.
- **The Claude sign-in redirect is caught on the host**, so a Docker stack on
  Linux needs no paste.
- The chief's unresolved questions reach the operator as soon as its triage
  run ends, and unattended runs reach the operator through the chief.

### Fixed

- OpenAI's reasoning models (GPT-5, o-series) refused every request:
  `max_tokens` is now sent as `max_completion_tokens`, unsupported sampling is
  dropped, and their token cap leaves room for the reasoning.
- The model picker in the provider dialog opened underneath it.
- `claude_code` agents' long replies were cut in the chat thread.
- The camera missed the office it was focusing at some frame rates.
- A redrawn provider logo stayed hidden behind the browser cache.
- A sandboxed `claude_code` run could rotate Kernl's Claude session away,
  leaving every later run with "OAuth expired". Sandboxes now get the access
  token without the refresh token, the kernel refreshes it first when it
  would expire mid-run, and a dead session counts as an auth failure.

## [0.4.3] - 2026-10-08

### Upgrading from 0.4.2

- **Agents no longer publish to the social network or call other Kernl
  instances on their own.** A post or reply from an agent run becomes a
  `social_post` draft in Approvals, which you approve before it goes out;
  follows, reactions, profile changes, mesh and federation calls are refused
  with a message telling the agent to ask you. `AGENT_EGRESS_STRICT=1` goes
  further and makes every tool that publishes or sends draft-only for agents,
  project or not.
- **Approvals accepts drafts without a project.** The outbox table is rebuilt
  on first boot (migration 8) so `project_id` can be empty; existing drafts
  are copied as they are. Account refs are stored in each channel's canonical
  form, so `comms:<id>`, the bare id and the address all name the same mail
  account.
- **Claude Code agents run only on Kernl's own session.** In Docker they used
  to borrow the host's `~/.claude` login and sandboxes mounted the host's
  credentials, so agents kept running while AI connections said Claude Code
  was not connected. Sign in from the dashboard once; until then the agent
  panel says so and offers the sign-in.
- **The Kernl fixer needs the repo mounted to work.** "Que lo arregle Claude
  Code" in the Kernl bugs tab needs `KERNL_REPO_PATH`, `KERNL_REPO_GIT` and
  `KERNL_FIX_ROOT` in `.env` (see `docker-compose.host.yml`). Unset, the
  button explains what is missing and nothing else changes.

### Added

- **Third-party text is fenced off for agents.** Mail, Nostr posts, RSS items
  and peer tool results reach a model inside one `<external>` element that
  the text cannot close or fake; invisible and bidi characters are dropped,
  and known injection patterns are flagged, never removed.
- **Signed share cards.** A shared movie, show, record, book, link or note
  travels as a strictly validated card signed with the sender's Nostr key.
  Friends can learn which Social persona runs on which Kernl through a sealed
  proof both keys sign; nobody else can tell.
- **Fix a Kernl bug from its report.** The Kernl bugs tab shows each report
  inline with filters and status, and can hand one to a coding agent that
  works in its own git worktree and sandbox, on its own `fix/` branch. The
  kernel commits there and never pushes or merges.
- **Check for new mail from the mail page**, which runs the IMAP fetch now and
  says how many messages came in. IMAP mail keeps its attachments, and the
  mail view lists and opens them.
- **Kernl's own toasts, confirms and loading states** replace every browser
  alert, confirm and prompt. Irreversible actions say what is lost, and
  uninstalling or deleting an agent, account or remote asks you to type its
  name; archive, trash and block in Mail act at once with Undo. Daily screens
  show a skeleton while loading and say what failed, with Retry.
- **Sign in to Claude Code from the agent that lost its session**, from its
  banner or under the failed reply in its chat; it resumes once the session is
  back.
- **Skills written as `<name>-SKILL.md`** are imported, with the files they
  name; an agent opens those files with `kernel_skill_load(slug, file)`.
- **A schedule can work for a project.** `kernel_agents_add_trigger` takes a
  `project`; without one, the runs inherit the project of an office that
  serves exactly one.

### Changed

- **Model pickers are ordered by use.** The providers and models you run most
  come first, with a call count next to each used model, and the menu shows a
  loader while the model list arrives instead of "nothing matches".
- **Model pickers offer only models that can call tools** where the run needs
  them, and mark the ones not yet verified. Claude Code lists its real models
  after a browser sign-in, Opus 5.5 included.
- **Approvals gives the draft the whole screen**, lists mail by subject, and
  uses its own colours.
- **The office chip in the agent panel opens a styled menu** instead of the
  browser's plain list.
- **The agent panel no longer links to the DevOps panel**; the office panel
  still does.
- **The Docker update hint keeps your overrides**: it builds the command from
  the compose files the stack was started with.

### Fixed

- Answering several questions in a row left all but the first undelivered;
  the agent is now relaunched with every waiting answer when its run ends.
- The AI opinion on an escalated question showed a reasoning model's
  half-finished thinking as an error. It now gets room to answer, one retry,
  and a clear message when there is no answer.
- `/mail` failed with a 500 when the dev server rendered it.

## [0.4.2] - 2026-10-07

### Upgrading from 0.4.1

- **The instance key no longer changes when Social is installed.** The
  instance seed now always wins over the Social persona's; a seed that exists
  but cannot be decrypted turns peering off instead of minting a new
  identity. Installs whose friendships were made under the persona key keep
  it.
- **The Chief and the core system agents are always on.** Deactivating or
  deleting the Chief, Agent Offline Monitor, Agent Factory or Data Retention
  is refused with a 409, and the failure breaker never pauses them.

### Added

- **Send text and files to Kernl friends**, over the LAN, a public URL or Tor:
  signed offers, 8 MiB resumable parts with hashes, 24 h expiry. Social →
  Share has the composer and the activity; Commander gains "Send to a friend"
  and browses received files. Peering advertises real LAN addresses
  (`KERNEL_LAN_URL` in Docker), a port 3088 that passes only signed routes,
  and a manual address per friend.
- **Ask the AI for its opinion on an escalated question.** When it agrees
  with an option, that option is marked recommended; otherwise it proposes
  its own answer.
- **The Workspace tab separates the agent's own files from the repo** it
  works on.
- **Copy a Kernl bug's issue preview** exactly as it would be published.

### Changed

- `/projects` has its own warm palette, per-project colours and initials.
- The Tools menu is hidden unless Settings → General → "Show the Tools menu"
  is on.
- Bundled themes meet WCAG AA contrast.
- The terminal sign-in to Claude Code is explained step by step, and names
  Command Prompt on Windows.

### Fixed

- Agents could not run on a Claude-Code-only install, as on a fresh Windows
  box: the executor looked for the session in `~/.claude`.
- Extension tools were published with an empty input schema, so agents
  guessed parameter names.
- An agent run crossed its token budget by a whole turn, and resuming a run
  the budget had stopped failed on its first turn.
- A woken agent could not find or acknowledge the letters it was woken for.

## [0.4.1] - 2026-10-06

### Upgrading from 0.4.0

- **Old data is now deleted every night, by retention policies that are on
  by default.** They replace the old `script:cleanup` agent, which is retired
  on the first boot. Out of the box: completed runs of agents without a model
  (polls, scheduled checks) after 14 days, failed or cancelled runs of any
  agent after 60, the agent event log, old prompt versions and rejected
  evolution proposals after 30, read notifications after 7, and daily model
  usage after 365. Completed runs of agents that use a model feed their memory
  and are kept: that policy ships off. Review or change any of them in
  System → Storage before the first night if you want to keep more.
- **An office or agent folder the kernel cannot see is refused.** Setting an
  office repo or an agent's `__cwd_path__` to a host folder outside every
  mount of a Dockerized kernel now answers 400 (an office repo must also be
  writable), instead of saving it and letting the agent quietly work
  somewhere else. The Office Kit still records such a repo on its agents, with
  a warning, so the office starts working once it is mounted. Folders already
  stored that way are reported once on boot. To give offices their repos, set
  `KERNL_PROJECTS_ROOT` in `.env` (mounted read-write by
  `docker-compose.host.yml`); unset, nothing changes.
- **The primary model picks the engine of a Claude Code agent in both
  directions.** 0.4.0 moved an agent to the kernel's executor when its model
  was not Claude; picking a Claude Code (SDK) model now moves it to the
  `claude_code` executor too, and any other model, a Claude model through the
  API included, to the kernel's. Agents keep their engine until their primary
  model is changed.
- **`GET /api/agents/:id/cwd-files` lists one level.** It returns the root,
  or the folder named by `?dir=`, with each subfolder's entry count; folders
  of more than 500 entries are cut, with `truncated` and `total` saying so.
  It used to return the whole tree in one answer.

### Added

- **Connect Claude Code with one button.** "Connect with my subscription"
  opens Claude's approval page in your browser; approve it and Kernl picks up
  the session on its own — no terminal, no command to paste. It runs the
  official CLI's own sign-in, so Kernl still never sees the token. In Docker,
  where the approval cannot find its way back to the container on its own,
  Kernl opens the page and you paste back the address your browser is left on
  — still no terminal.
- **Claude Opus 5.5 on Claude Code agents.** The Claude agent SDK moves to
  0.3.290, which bundles Claude Code 2.1.290; the 2.1.114 it replaces was
  refused by the API for Opus 5.5 ("version 2.1.280 or newer is required").
- **Documents, photos and short videos in chats.** Attach up to ten files to
  a message, in the chat, the 3D office chat and the office creator. Images
  are scaled down, PDF and Word documents are read as text, and videos up to
  three minutes are sampled into frames, and transcribed when a whisper model
  is already on disk, so the model sees what was sent.
- **System → Storage.** Shows what takes room in the database, table by
  table, what each retention policy would free, and lets you turn policies on
  or off, change their days and run them now, with progress. Extensions bring
  their own policies; Cinema and Music add a cap on their catalog size.
- **Switch an office off.** A switched-off office keeps its agents, schedules
  and lot, but nothing in it runs: schedules and event triggers skip it and
  its running runs are cancelled. The top agent is never stopped. A power
  button sits on the office cards and the office panel, and switched-off
  offices are dimmed in 3D.
- **Agents founded without a prompt get a full mandate**, written by the
  model from their title, role, office and team.
- **A shared office can work for any project.** The project of the caller
  decides whose work a run is, so memory, inbox and files stay apart per
  project; a run without one is told to establish it first. The agent chat
  carries a project, picked in the tab when the office serves several, with
  its own thread each. Extensions read the run's project with
  `projects.current()`.
- **Chats are grouped by where they started** (3D office, dashboard, MCP,
  messaging, setup) and titled by subject after the first exchange
  (`CHAT_TITLE_MODEL` picks the model). Reopening an agent's 3D chat resumes
  its last conversation.

### Changed

- **The model menu lists only what works**: providers that are not
  configured, or that found no models, are left out, and Claude Code (SDK)
  comes first. Claude Code models can be picked as the primary model of any
  agent, since picking one moves the agent onto the engine that runs it. The
  agent's Model section is just the model list now; the engine switch and its
  notes are gone.
- **The Workspace tab opens folders on demand.** It loads the agent's folder
  one level at a time instead of the whole tree: a real repo mounted from the
  host answered with 224,741 entries and 35 MB, and the tab hung on it. The
  root now arrives in a few kilobytes.
- **The Workspace tab shows where an agent really works** when its
  `__cwd_path__` is not mounted in the container, instead of an empty folder.
- **LIVE reads better.** Each step is one line with its result and timing as
  tags; tool names are readable, with the MCP server in its own tag; a step
  you opened stays open while new events arrive; and the whole run is shown,
  not its first 60 steps.
- **Deleting an office is "Destroy office"**, with a clearer confirmation and
  a demolition in the 3D world.
- **The chief's desk sits further from the back wall.**
- **Chatting with an agent no longer passes its reply down its chains**, and
  chain traffic stays out of the chat. Replies saved to memory are no longer
  cut at 2,000 characters, and the suggestion chips under the chat are gone.

### Fixed

- Pasting the redirect of a Claude Code sign-in in Docker was always refused:
  the CLI listened on `::1` while the kernel called `127.0.0.1`. Both are
  tried now.
- `services/kernel/package-lock.json` had fallen behind `package.json` (it
  missed `mammoth`), which would have broken the `npm ci` of the release
  build.

## [0.4.0] - 2026-10-04

### Upgrading from 0.3.2

- **Without `TIMEZONE`, the kernel now uses this machine's timezone**, not
  UTC. On a Mac that is your own zone; in a container it is still UTC. It
  moves more than "today": **scheduled agents run at that local time** (an
  agent set for `0 8 * * *` ran at 08:00 UTC and now runs at 08:00 yours).
  Set `TIMEZONE=UTC` to keep the old behaviour.
- **Reminder and event times given without a zone are local time.**
  `2026-03-01T09:00` meant nothing definite before (reminders compared it as
  if it were UTC); it is now 09:00 in `TIMEZONE`. Existing reminders and
  events stored that way are rewritten as UTC instants on the first boot,
  read the same way. Times with `Z` or an offset are unchanged.
- **Set `KERNEL_ENCRYPTION_KEY` before upgrading if you use GitHub, GitLab or
  Gitea connections, and keep it.** Their tokens and GitHub App private keys
  were stored in plaintext; with a key configured they are encrypted on the
  first boot. Changing or losing the key afterwards makes them unreadable:
  re-add the connection. Without a key they stay as they were.
- **Creating a contact with a phone or email that already exists merges into
  that contact** instead of adding a duplicate, on every road (tool, RPC,
  HTTP) — it now goes through the same service as the MCP tool.
- **Deleting a task over HTTP is a soft delete** now, like everywhere else;
  a deleted task no longer appears in the dashboard list.
- **Inbound email (`POST /api/comms/inbound`) needs `COMMS_INBOUND_TOKEN`**,
  sent in the `X-Inbound-Token` header. A relay that sent `?token=` or relied
  on the token being unset stops delivering until it is updated.
- **An empty or malformed request body is a 400** (413 when over 10 MB) on
  the HTTP API, where most routes used to answer 500. Some 500 messages now
  read `Error: …`.
- **Issues is gone.** The Issues page, its Work menu tab, its extension and
  the `kernel_issues_*` tools are removed from the core. Agents or scripts
  that called those tools stop finding them. Synced issues stay in the
  database, untouched, but nothing reads them any more.
- **The Docker stack now starts the realtime engine (`mtw-request`) and the
  WhatsApp bridge by default.** They no longer need `--profile torrents`, and
  `BRIDGE_ENABLED` and `RUST_BRIDGE_ENABLED` default to `true`. A plain
  `docker compose up` pulls two more images and creates the volumes
  `mtw-torrents`, `mtw-whatsapp-sock` and `mtw-whatsapp-data`. Torrent
  downloads now live in a volume, so recreating the container keeps them.
  Set both variables to `false` to keep the old, kernel-only stack.
- **Host folders moved to an opt-in overlay, `docker-compose.host.yml`.**
  The default `docker-compose.yml` no longer mounts host folders into the
  kernel (it used to mount one fixed path). If you browse a host folder with the Filesystem
  Commander, or run `claude_code` agents on your Claude Code login (now
  mounted read-write so the CLI can refresh its session), set
  `KERNL_FS_ROOT` in `.env` and add `-f docker-compose.host.yml` to every
  `docker compose` command for the stack. `HOST_HOME` now defaults to your
  `$HOME`.
- **Voice is on unless `VOICE_ENABLED=false`.** The default engines are local
  and free (whisper.cpp to listen, Piper to speak). The old variables still
  work: `VOICE_STT_PROVIDER=local-whisper` means whisper.cpp, and
  `VOICE_TTS_PROVIDER=system` becomes `auto`. The Spanish Piper voice
  (about 110 MB) downloads into the data volume the first time it is used.
- **A model picked for a Claude Code agent that is not a Claude model moves
  the agent to the kernel's own executor.** Before, the choice was saved but
  never used, and every run failed on its first turn.

### Added

- **ECC as a default skill source.** The marketplace catalog now subscribes to
  [affaan-m/ECC](https://github.com/affaan-m/ECC) (MIT, ~290 skills), pinned to
  `v2.2.1`. Only the subscription is added — no skill is installed. It lands
  once per database, so unsubscribing sticks. The catalog fills on the next
  repo sync (every 6 hours, or "Sync" in the marketplace).
- **The top agent's channel runs on any connected model**, with a model
  picker in its header; providers that are logged out stay in the menu,
  dimmed, with the reason.
- **Update progress shows in the banner**, not only in Settings → About.
- **Job hunting is an extension** (`automation/job-hunter`), installed and
  active by default; its handlers keep their names, so existing agents keep
  working.
- **The dashboard opens on the 3D world**, which is listed before Offices.
  A new Offices tab beside it lists every office with its status. Switching
  between the two does not reload the world.
- **Extensions can add their own buildings to the 3D world.** An extension
  that declares a world plugin (paid extensions included) gets a lot on the
  floor and draws its building there.
- **New offices are built on fixed lots.** Creating, growing or deleting an
  office never moves another one. Free lots show a "Lot available" sign, and
  clicking one opens the new-office wizard. An office created while the
  world is open is built on screen: a crew raises the walls, then the agents
  arrive at their desks. You can skip the animation.
- **Projects.** An office can serve several products or businesses. Runs,
  memory, learnings, letters and schedules belong to a project. In a project
  run, tools that publish or send something write a draft to an outbox
  instead, and nothing goes out until you approve it. Approved drafts go out
  by email, newsletter, WhatsApp or LinkedIn. Do-not-contact flags and
  unsubscribe links are respected. A project can connect its own data
  through a snapshot pull and signed webhooks (`docs/project-connector-v1.md`).
  Pending approvals show on the Work overview.
- **Agents can search businesses on Google Maps** once a Google Places API
  key is saved under Settings → Integrations.
- **Talk to the Chief.** A microphone button in the chat and the Chief's
  channel, with spoken replies you can switch on, plus voice notes on
  Telegram. Speech recognition and voice are set up under Settings → AI →
  Voice, with a microphone check. Speech recognition can use whisper.cpp,
  Groq or OpenAI; the voice can be Piper, OpenAI or ElevenLabs.
- **Connect a mailbox from Settings or the setup wizard.** The provider is
  detected from the address, IMAP and SMTP are tested before saving, and the
  card walks you through app passwords where the provider needs one.
  Connected accounts are listed with sync health and unread counts, and
  each one links to its mailbox.
- **IMAP mail in the mail view.** Messages are decoded, HTML bodies are
  shown with remote images blocked, and each account shows its sync status.
  Gmail accounts are split into Primary, Updates, Promotions, Social and
  Forums tabs.
- **Mail triage and analysis can run on a chosen provider**
  (`comms.llm.provider`, optional `comms.llm.model`). If that provider fails
  or is disconnected, the default chain takes over.
- **Link WhatsApp from Settings or the setup wizard** with a QR code or a
  phone code. The session survives updates, so you won't be asked to scan
  the QR again.
- **The native packages bundle the realtime engine and the WhatsApp bridge.**
  Linux, macOS and Windows installs (MSI and zip) supervise them as sidecars;
  on Windows they talk over named pipes.
- **Token usage per model, caller and day** under Settings → AI → Token
  usage. Every model call is counted, including Claude Code subscription
  calls and agent runs, which were not counted before. Models whose provider
  reports no cost are priced from the LiteLLM price table.
- **Interrupted agent runs resume.** A run that was cut off by a restart
  picks up where it stopped. Tool calls whose result was lost are never
  repeated; the agent is told their outcome is unknown. Older runs can be
  resumed by hand (`kernel_agents_resume`). Automatic resumes are capped
  (`KERNEL_AGENT_RESUME_WINDOW_MS`, `KERNEL_AGENT_MAX_AUTO_RESUMES`), so a
  run that crashes the kernel cannot crash it on every boot. Runs also
  record conditions (model ready, interrupted, resumed, aborted) with a
  reason.
- **Declarative office workspaces.** An office can declare what its home
  folder must hold: git repos to clone, files to seed, and the MCP servers
  and skills its Claude Code agents share (`kernel_agents_workspace_apply`).
  The folder is brought up to that spec before each run. Existing checkouts
  are never reset, and a run whose folder can't be prepared fails with the
  reason.
- **Office agents can ask the Chief.** The Chief answers what it can and
  passes the rest to you in My Office. Agents that are not answered when a
  colleague writes to them are woken again until they acknowledge the
  letter.
- **The Chief's office shows what needs you.** Failures are grouped and
  explained, and solved ones are marked. Each one can be fixed in one click
  or handed to the Chief. Dismissals are remembered.
- **The Chief can file Kernl's own bugs.** Bugs show in a tab of My Office
  with the run's context redacted. A bug becomes a GitHub issue only after
  you approve it.
- **Tool-permission requests show inline** in the Chief's channel and in
  chat, with "Allow all" for the rest of the session.
- **A reworked agent drawer.** Overview and Settings tabs sit under a
  one-line header. The model can be switched from a chip in the header.
  Run and stop use the same button, and the schedule is an on/off switch.
  The mandate opens by default, rendered as markdown. Hovering a skill
  explains it, translated by the cheapest external model.
- **Readable LIVE and HISTORY tabs.** Each step shows the call next to its
  result, and every row opens to its full detail. Repeated identical calls
  fold into one "×N" entry, and failed calls are marked. When an agent acts
  on another agent, the step shows as a card naming the recipient and the
  outcome.
- **The 3D world comes alive.** Letters between colleagues fly from desk to
  desk. The Chief's commands name the agent they target. Clicking a meeting
  table shows what the two agents there are working on.
- **Visual changes to the 3D world.** There is an optional photographic
  realism layer. The reception, the headquarters and the DevOps office were
  redesigned, the lobby has matte carpet, and agents walk in through the
  door. DevOps rack nameplates open the repo.
- **The Social overview shows what needs attention** across mail, contacts
  and IRC. Its menu keeps only Overview, Mail, Contacts and IRC.
- **Extension settings can offer Kernl's mail accounts** as choices.
- **A pending store purchase can be resumed or cancelled.** Before, closing
  the Stripe tab left the card on "Waiting for payment" for up to 24 hours.
- **License comes first in Settings.** A pasted license is saved in one
  step, and a license copied from an email whose line breaks became spaces
  is accepted.
- **New chats start on the model you last picked in a chat.**

### Fixed

- **A provider out of quota could stop the fallback to the next one.** When
  the table that remembers exhausted providers could not be written, the
  error escaped and the run failed instead of moving on; the write is now
  best effort and the fallback continues.
- **Claude Code could not be connected from the macOS app.** The .dmg did not
  ship the `claude` CLI, so the sign-in step printed a bare `claude` that
  answered "command not found", and a Pro or Max subscription could not be
  used at all. The CLI now ships inside the app, as it already did on Windows,
  and the sign-in command, the chat provider and the agents all run the same
  binary.
- **Long replies on Discord and Telegram were lost.** The platforms reject a
  message over 2000 / 4096 characters and nothing split it; replies are now
  split at paragraph, line or word boundaries, keeping code blocks intact.
- **Extension pages dropped the text of sanitised content** (RSS items, news,
  email bodies and threads): the shared sanitiser stripped text nodes.
- **A slow dashboard write could run twice.** When the WebSocket was slow the
  dashboard also sent the request over HTTP, so a slow "Run", "Create" or
  "Publish" could execute twice. Writes now go by one road only, and an error
  the kernel answered is not retried.
- **The dashboard's two roads answered differently.** Every action reachable
  by WebSocket RPC and HTTP now runs one function. Among what that fixed:
  "Run now" over WebSocket left `{{event.*}}` in the goal and skipped the
  circuit breaker; agent updates over WebSocket dropped fields such as
  wake-on-inbox; chat over WebSocket lost attachments; news column feeds and
  the architecture map never worked over WebSocket; failures were shown as
  success.
- **Food search always failed** (nutrition, including the MCP tool).
- **Other fixes found while unifying:** an RSS feed could not be disabled
  over WebSocket; the training page's actions never reached the kernel over
  WebSocket; removing a shopping item over HTTP answered 404; deleting a
  contact with interactions failed; creating a learning resource without every
  field failed; a `#tag` in notes search was a syntax error; a finance
  transaction stored a signed amount but moved the balance by its absolute
  value; `GET /api/agents/:id/memory` ignored `?limit=`; revoking an MCP
  server's sign-in never did anything; the Google status fallback asked the
  wrong endpoint.
- **An office draft that fails validation gets one repair attempt**, and the
  error names the model that failed.
- **"Today" was the UTC day.** In UTC-3 it became tomorrow at 21:00: the
  morning briefing, due-today and overdue tasks, the calendar, the agenda,
  "completed today" counts and the date agents are told all switched early,
  and an evening event or reminder showed up under the next day. Every day
  boundary now follows `TIMEZONE`, and times in briefings and notifications
  are shown in it.
- **A daily or weekly reminder drifted an hour at each DST change**; it keeps
  its local time now. `/remind … at 9am` meant 09:00 in the server's zone
  (UTC in a container); it means yours.
- **A reminder due earlier today did not count as overdue** in `/status` and
  the briefings until the next day (its time was compared as text against a
  differently formatted "now").
- **Listing events up to a date left out that day's events.**
- **A migration that failed halfway stayed half-applied**, unrecorded, and ran
  again on the next boot over the partial schema. Each migration now applies
  whole or not at all.
- **Tools took any `limit`.** 37 tools passed an unbounded `limit` straight
  to SQL; it is now capped per tool (a larger value is clamped, not refused).
  Tool arguments with a default are no longer listed as required, and
  `.optional().default()` arguments are published with their real type.
- **System → Processes always said "System registry not available".** The
  page never subscribed to the channel it reads, and the channel left out
  the `available` flag the page waits for.
- **A campaign's page showed no recipients**; it now lists each one with its
  status and error, and counts sent, failed and pending.
- **Channel settings opened empty.** The WhatsApp and generic channel forms
  read a field nothing sent; they now show the saved configuration, with
  password fields masked.
- **Creating, pausing or cancelling a subscription could silently do nothing**
  when the live connection was down; it now falls back to HTTP.
- **A run that failed before starting stayed "active" forever** (no tools, no
  usable provider): it is now always removed from the active runs.
- **A provider's rate-limit reset of `750ms` was read as 750 minutes**, and
  so waited the 15-second cap. Milliseconds and hours are now understood.
- **Google credentials saved from the dashboard were never read**, so
  linking Gmail always said "credentials not configured". Saved settings
  now apply at boot, before any module starts, and saving takes effect
  without a restart. Real environment variables still win.
- **Email triage failed on every batch with reasoning models.** They ran out
  of tokens mid-thought, or a bracket in their reasoning broke parsing.
- **The mail inbox stuck on "Loading"** after you picked an account. An
  action the live connection doesn't know now falls back to HTTP.
- **A rejected license replaced the one that worked.** The current license
  now stays active when a pasted one is refused.
- **A tool result could be labelled with the wrong tool** when one turn made
  two calls (for example, an agent update shown as ToolSearch output).
- **The portable Linux launcher failed when started through a symlink on
  `PATH`.**
- **An agent opened on the History tab from a link showed no runs.**
- **The Chief reported to itself**, walking into My Office to deliver its
  own report.
- **Live agent events were shown twice**, and two parcels could be set down
  in the same spot in the 3D world.

### Security

- **A workspace tool no longer takes the caller's office from an argument.**
  An explicit `flow_id` used to override the caller's identity, so any agent
  could reach another office's private workspaces. CLI agents, whose identity
  arrives with the request, also get their own office now.
- **Attachments and chat streams answered `Access-Control-Allow-Origin: *`.**
  They follow the server's opt-in CORS allow-list now. HTML and SVG
  attachments download instead of rendering inline from the kernel's origin.
- **Forge credentials are encrypted at rest** (see Upgrading). A connection
  whose credentials the current key can't open is flagged as unreadable, says
  so in its test and list, and is never sent to the forge.
- **`POST /api/comms/inbound` failed open.** Without `COMMS_INBOUND_TOKEN` it
  accepted any email; it now answers 503 until the token is set, accepts it
  only in the `X-Inbound-Token` header (no longer `?token=`), and compares it
  in constant time.
- **Twitter/X API keys, tokens and cookies were sent to the dashboard** in
  every account listing. They are masked now; leaving a credential blank when
  editing keeps the stored one. Channel settings mask their secrets the same
  way.
- **comms updates wrote any column a caller named.** The service now enforces
  its own column allow-list.
- **The Docker sandbox fails closed.** An egress allowlist or an invalid
  network name is refused; before, it silently left the network open.
  Sandboxed agent processes no longer inherit the kernel's environment and
  secrets.
- **Workspace specs reject unsafe input.** Paths outside the workspace, and
  repo URLs or branches that git could read as options, are refused.
- **`/api/comms/unsubscribe/` is reachable without the API token**, because
  the people clicking unsubscribe links don't have it.

### Changed

- Large internal restructuring with no intended change in behaviour beyond
  the above: one HTTP route helper, one operation per dashboard action, typed
  tools and module factories in the extension SDK, shared channel and forge
  plumbing, the agent executor split into phases, one retry and fallback loop
  in the LLM layer, one frontend library shared by the dashboard and extension
  pages, calendar sources contributed by the modules that own them, and
  generated extension entry points.

### Removed

- **Issues** (page, extension, tools) and the unused contacts analytics page.
  See Upgrading.

## [0.3.2] - 2026-09-18

### Added

- **Connect any LLM provider from one screen.**
- **Extensions import the kernel from a versioned SDK**, and read credentials
  through it.

### Fixed

- A bad model name no longer takes a whole provider down.
- The provider catalog's assets ship with the install.
- The setup wizard's footer no longer stacks under the sidebar's styles.
- An update is handed off only to a helper that actually started.
- Orphaned processes in the kernel container are reaped.
- Old agent runs are pruned again (the Data Cleanup agent is seeded), and the
  agents dashboard stops scanning `agent_runs`.
- archive.org: ingest runs close when their cursor stops advancing, the
  scrape API is asked for at least 100 rows, and catalog indexes rebuild only
  when new titles arrive, at most hourly during a backfill.
- The sent-email viewer closes with Escape.
- Errors are logged with their message and stack instead of `{}`.

## [0.3.1] - 2026-09-13

### Upgrading from 0.3.0 or earlier

- **Install this release by hand once.** The fixes below are in the updater,
  and an installed copy updates itself with the updater it already has — the
  one that cannot. On Windows run the new MSI (or unzip over the portable
  copy), on macOS open the new dmg, on Linux re-run `install.sh`. Every update
  after that happens from the "Update now" button.

### Added

- **Restart Kernl from the dashboard** (Settings → About). It relaunches the
  way the install was started — start.bat, the .app, the systemd unit, the
  container's restart policy — so an updated extension takes effect without
  closing a console window or hunting for a shortcut. `POST
  /api/update/restart` does the same.

### Fixed

- **Every extension page was blank on Windows.** `/ext-assets` checked
  containment with `startsWith(dir + "/")`, which never matches a backslash
  path, so Cinema and every other extension page answered 404. Every path jail
  in the kernel, the extensions and the dashboard now compares through
  `relative()`, case-insensitively on Windows, and the Windows release smoke
  test requests an extension page.
- **Offline subtitles failed on a PC without the Visual C++ runtime.**
  whisper-cli and onnxruntime import MSVCP140, VCRUNTIME140 and VCOMP140; the
  Windows packages carry them beside the binaries, and the release fails when
  they are missing.
- **Cinema on Windows:** converted videos played black
  (`/api/cinema/media/convert/file` answered 401), whisper aborted under a
  profile name with accents, an interrupted model download left a truncated
  model that was trusted forever, and a failed extraction left its WAV in the
  temp folder.
- **Extension packages did not resolve for ordinary Windows users.** The
  payload link was a directory symlink, which needs administrator rights; it is
  a junction now.
- **Claude Code on Windows.** The CLI is found without `which`; kernel tools
  reach chat and agents over HTTP with the API token instead of a Unix socket
  under `/tmp`; agent permission rules use the absolute `//path` form — a single
  leading slash anchors at the settings source and never matched on any
  platform — and Docker agents use the stdio bridge that actually ships.
- **POSIX-only tools and paths on Windows:** repos exec and search, plugin zip
  installs, the workspace evolver, filesystem-commander remote copies and its
  refuse-to-delete-a-root guard, security scans outside the data folder, the
  IRC certificate message, `kernel_code_read`'s `data/` block, `HOME`, CRLF
  frontmatter, `tar` taken from PATH, and a closed console window skipping the
  clean shutdown.
- **The dashboard rejected Windows paths** in Filesystem, Workspace, repo
  registration, Files and the licence page, and showed ⌘K on keyboards without
  a ⌘ key.
- **Extension updates** take a per-extension lock, update built-in extensions
  into the data folder instead of the install folder, survive a folder Windows
  keeps locked, and no longer delete the shipped copy on uninstall.
- **Sandboxed agents on a named-volume stack wrote into an empty `/workspace`**
  and lost their files with the container. The workspace is mounted from the
  data volume, and the agent drawer shows the office home an agent actually
  runs in.
- **macOS could never update from inside the app.** The bundle was located two
  folders above `Contents/Resources` and then required to end in
  `.app/Contents`, which it never does, so every attempt was refused with
  "could not work out which directory to replace". The check that followed
  verified the signature of the app already installed rather than the one
  downloaded, and refused because releases are not signed yet. The downloaded
  bundle is verified now: a broken signature is refused, an unsigned build is
  installed with its quarantine attribute removed. An app running translocated
  from Downloads, from the disk image, or from a folder the account cannot
  write says so before anything is downloaded.
- **Package installs update from the app.** The .deb or .rpm is downloaded,
  verified and installed through the desktop's administrator prompt (pkexec),
  then Kernl restarts through systemd, or relaunches when it was started by
  hand. Without pkexec the message is the exact install command for the file
  already downloaded. It used to suggest `apt upgrade kernl`, which does
  nothing: no repository publishes Kernl.
- **A failed update left no Kernl running.** The kernel exits before the helper
  swaps anything, and every failure in the helper — a folder it could not move,
  msiexec failing, a declined UAC prompt — just exited. Every way out now
  starts Kernl again, and records what happened for the next boot.
- **An update that installed a version that does not start was final.** The
  helper keeps the previous copy until the new version answers on
  `/api/health`, and puts it back if it does not within five minutes.
- **The dashboard never said whether an update worked.** It showed "restarting,
  this page will reconnect" and stopped listening; losing contact mid-download
  also read as success. It now waits for Kernl to come back, then says "now on
  vX", or what went wrong.
- **Other Windows accounts could not update an MSI install.** The MSI's marker
  lived under the installing user's HKCU, so any other account saw an unzipped
  copy and tried to move Program Files. The installer writes an HKLM marker
  with the install folder, and a copy under Program Files is never swapped.
- **msiexec's "success, reboot required" (3010) counted as a failure.**
- **Installing an rc and then its final build gave two Add/Remove Programs
  entries**, because both carry the same MSI version.
- **The Windows helper trusted whatever `find` and `tar` came first on PATH.**
  Git for Windows' GNU find ended the wait loop at once, so the swap ran with
  the kernel still alive. System tools are called from System32 by full path,
  and moves are retried while Windows keeps a just-closed file locked.
- **Exiting for an update skipped the kernel's own shutdown** and left whisper,
  ffmpeg and other child processes holding files in the install folder. They
  are stopped first, and the kernel closes through its normal shutdown.
- **A portable Linux copy could delete its own database on update.** Started
  from inside the extracted folder, Kernl kept `data/` there, and the update
  replaces that folder. The tarball ships a `kernl` launcher that keeps data in
  `~/.local/share/kernl`, and the updater refuses while data is inside the
  install.
- **Every successful update left its download behind**, beside the install or
  in the temp folder. The next boot removes it.
- **Docker offered an "Update now" button that could only refuse.** It shows
  the rebuild command instead.
- **A portable copy could report the version of an unrelated package.json.**
  The lookup started three folders up, which for a tarball under `~/apps` is
  the home folder.
- **install.sh on macOS installed a second, versioned copy on every re-run.**
  It installs `Kernl.app`, like the dmg.

- **In-app update could not work on Windows, and said so only after refusing.**
  An install was recognised by the running code sitting in a `bin/` directory —
  the shape `stage-payload.sh` produces and the macOS bundle and Linux tarball
  ship. But `build-zip.sh` and `build-msi.sh` both copy the bundled kernel to
  the package ROOT, so a Windows install runs from `C:\Program Files\Kernl` and
  was classified "not an installed copy". The one platform with no package
  manager behind it was the one that could never update.
- **An MSI install is upgraded by Windows' installer now, not by moving its
  directory.** A swap under Program Files needs permission this process does
  not have, and even where it works it leaves Add/Remove Programs advertising a
  version that is no longer on disk. The app downloads the new MSI, verifies it,
  and hands it to `msiexec /i /qb` — one UAC prompt, the installer's own
  progress, registry and uninstaller kept in step. A portable copy is still
  swapped, which is right for a directory nobody else owns.
- **The updater asked for asset names the release does not publish.** It built
  them by hand — `Kernl-…-windows-x64.zip` against a published
  `kernl-…-windows-x64.zip`. GitHub resolves asset names case-insensitively so
  the download survived; the checksum lookup, an exact string comparison
  against SHA256SUMS, did not, and the update failed after transferring 311 MB.
  The name now comes from the release API, so what gets verified and what gets
  fetched are the same string by construction.
- **The Windows helper could not sleep, so it never swapped anything.** It used
  `timeout`, which exits immediately with "Input redirection is not supported"
  when stdin is redirected — and the helper is spawned with its stdio ignored.
  The wait loop burned its sixty tries in milliseconds and gave up, by which
  point the kernel had already exited: a closed app, no update, no relaunch.
- **A failed first move could nest the new install inside the old one.** The
  move that parks the previous copy was unchecked, and `move` into an existing
  directory moves *into* it — so a denied move dropped the new tree inside the
  live install, reported success, and deleted a backup that was never made.
- **The relaunch pointed at a directory.** Correct for `open` on a macOS
  bundle; on Windows it ran `start "" "C:\Program Files\Kernl"`, which opens
  Explorer, and on Linux it tried to execute a folder. Windows relaunches
  `start.bat`, the documented entry point the Start Menu shortcut already uses,
  and the Linux portable copy runs its bundled runtime against its bundled
  kernel.
- **In-app update on Linux returned 404.** The portable tarball was built and
  uploaded as a CI artifact, but the release only attached `Kernl-*-macos.tar.gz`,
  so the file the updater downloads was never published.

- **Two clicks started two updates.** Nothing guarded the apply path, so a
  second click — or a second tab, or a retry after a timeout — began another
  download, wrote another helper and armed another exit timer, with both
  helpers racing to move the same directory. The second would find the install
  already gone.
- **A portable copy on another drive could never be updated.** The download
  was staged in the system temp directory, and `move` on Windows cannot move a
  *directory* across volumes: with the app on D: and TEMP on C:, the helper
  waited for the kernel to exit and then failed at the one step that matters.
  Staging now happens beside the install, which on Linux and macOS also turns a
  cross-device copy of several hundred megabytes into a rename.
- **An MSI installed outside Program Files was swapped instead of upgraded.**
  `INSTALLDIR` is user-overridable, so "is this an installer's install?" cannot
  be answered by the path. It now reads the registry value `product.wxs`
  already writes, and only falls back to the path when that cannot be read at
  all.
- **Every failed attempt left the download behind.** Up to three hundred
  megabytes per click, in the temp directory, with nothing that would ever
  clean it up.
- **Verifying the checksum held the whole archive in memory.** The file was
  read in one piece to be hashed — a 311 MB spike on top of the copy already on
  disk. It is hashed in chunks now.
- **Nothing had a timeout.** A connection that opened and then went quiet left
  the progress bar on "downloading" forever, with no cancel button anywhere. A
  download that receives nothing for sixty seconds is now abandoned and says
  so, and the calls to the release host give up after fifteen.
- **A moment offline hid a release for six hours.** The check cached failures
  with the same six-hour lifetime as answers, so one flaky fetch left the UI
  quiet for the rest of the day — and a quiet UI is exactly when nobody thinks
  to press "Check for updates". A failure is kept for a minute now, and a
  GitHub rate limit for five and reported as itself rather than as "offline".
- The update check identifies itself to GitHub, which asks callers to and
  allows sixty anonymous requests an hour per IP.

### Added

- A test that checks the asset names the updater asks for against the names a
  real release published. The previous test asserted the hand-built name
  against itself, which passes however wrong that name is — and is why all of
  the above shipped.
- Tests for the update check itself, which had none despite taking an
  injectable fetch for exactly that purpose: version ordering including the
  prerelease rule, and what a failure is allowed to do to the cache.

### Changed

- **`docs/ARCHITECTURE-MAP.md` is gone.** Its contents now open
  `docs/ARCHITECTURE.md`, which is where they were always headed: the two files
  described the same system at two depths and each began by pointing at the
  other. A link to the old path will no longer resolve.
- The dashboard and desktop manifests carry the kernel's version instead of
  sitting at 0.1.0 while the kernel reached 0.3.0, and `scripts/release.sh`
  bumps them with it, so a checkout no longer reads as three projects at three
  different ages.

## [0.3.0] - 2026-09-08

Everything an agent is — its prompt, its runtime, its tools, its skills, what
wakes it up — used to be spread across a panel welded into the 3D world and a
second, half-duplicated panel on the agents page. This release pulls it into one
drawer that both pages mount, and then spends most of its commits filling that
drawer in.

### Added

- **The agent drawer.** A single panel, extracted out of the 3D world into its
  own shell with its own store, mounted on the agents page as well. Its tree
  carries the mandate, the default goal, allowed tools, variables, appearance
  and the runtime — the runtime being editable from the panel itself rather than
  from a settings page three clicks away.
- **A skills tab per agent** that recommends, installs and attaches in one
  place. Suggestions are served over HTTP from a scoring core lifted out of the
  suggester cron, and catalogue skills are scored alongside the ones already
  installed, so the ranking answers "what should this agent learn next" instead
  of "what does it already have".
- **Skills from a repo URL**, added without leaving the tab.
- **MCP Connections from the dashboard**: add a server, sign in, and have it
  stay working, instead of editing a config file and restarting.
- **In-app update on Linux and Windows**, with progress. macOS already had it.
- **A verdict on failed agent runs**, leading the panel, with each failure
  mapped to the control that actually fixes it.
- **Model chains** convert between the panel's list and the agent's columns.
- **Tool-loop capability** is reported in the LLM provider status, so a provider
  that cannot drive a tool loop says so before an agent is pointed at it.
- **Watch the creative office draw**, from the agent drawer.
- **macOS builds are signed and notarized, in the right order.** Every nested
  Mach-O is signed before the bundle that seals it, the `.app` is notarized and
  stapled *before* it enters the disk image — so it opens with no network — and
  the portable tarball is repacked from the signed bundle instead of the
  unsigned one written minutes earlier. The job now fails when the six Apple
  secrets are only partly set, rather than shipping a signed-but-un-notarized
  app that Gatekeeper rejects exactly like an unsigned one. A release built
  without the secrets is unsigned as before, and says so.
- **Host support for headless rendering**, for the Blender bridge that ships as
  an extension. The kernel image carries the libraries a render needs with no
  display — libEGL above all, whose absence killed a job *after* it was queued
  and the scene was built — and a rendered frame can be shown with `<img src>`
  through `?auth=`, which cannot set a header. The allowlist stays one route
  wide: the job listing beside it still refuses a token in the URL.

### Changed

- **The dashboard opens signed in on every platform.** The token handoff worked
  on one and left the others at a login screen for an instance the user had just
  installed themselves.
- **Connections, schedule and event triggers are one "triggering" section.**
  They were three places to answer one question: what starts this agent.
- The Windows installer bundles the agent and MCP SDKs, so a fresh Windows
  install can run an agent without a separate toolchain.
- The skills tab is hidden for script agents, which cannot use skills, and the
  drawer is translated.
- The README leads with the agent office and a live instance count.
- The duplicated agent skills panel is gone.
- **The "thinking" indicator lives in the agent's own tag.** It was a ⚙️ glyph
  spinning over the agent's head — at office camera distance a rotating glyph
  reads as a vibrating speck. It is now three dots breathing in sequence inside
  the nameplate, in the agent's flow colour.

### Fixed

- **The store's update button did not update.** It reported success.
- **Every `mcp__kernel__*` tool was missing from a `claude_code` run.** The
  kernel's HTTP API is fail-closed and the MCP server reached it with no
  Authorization header, so `/mcp` answered 401 and the server never finished
  initializing — silently. The agent started regardless, found only its
  built-ins and improvised. It now presents the token the process already
  holds.
- **A failed run left the chat thread silent.** The panel fell back to the run
  row only when the thread held no agent message at all, so from the second
  failure onward the failure vanished entirely: the operator saw their own
  message, no reply, and no error. The reason is now persisted the way the
  native executor does it, and rendered as a line that names the control which
  actually fixes it — a step budget that ran out says which setting moves it,
  rather than "Reached maximum number of turns (15)".
- **Every animated event tag was dead.** The icon never carried the class its
  keyframes hang off, and the keyframes themselves were referenced by a name
  Svelte had already rewritten — so pulse, spin, shake, wobble, bounce, sparkle
  and pop had never once played.
- Array and object arguments an executor had serialised into strings are
  recovered instead of reaching the tool as `"[object Object]"`.
- The Google re-auth detection matched Claude Code SDK errors and demanded a
  re-login that fixed nothing; it now matches the kernel's own error signatures.
- Model-chain coercion turned non-string values into `undefined` rather than
  strings, and now uses an explicit empty-string sentinel.
- The drawer store: stale `seed()`, per-field patch rollback, in-flight fields
  overwritten when the drawer was re-seeded, writes not reconciled against the
  saved row, and a leaked menu listener per open.
- Skill status classification, the unknown-cost display, and tokenization of
  accented text.
- Chain controls stay disabled while the chain is being written.

## [0.2.6] - 2026-08-23

### Added

- Repos are scoped to agents and surfaced in the UI; office environments moved
  to DevOps.
- Agent sandbox mounts, extension bundling, and markdown lists.

### Fixed

- The OpenAI provider, the model picker, and a readiness gate that was too wide.
- Cinema subtitle translation reuses cached transcripts and reaches our own port.

### Changed

- Stopped publishing container images nobody pulled.

## [0.2.5] - 2026-08-22

### Added

- LM Studio is found on its own, along with the model it has loaded and that
  model's real context window.
- Discover has a shelf for extensions and one for skills.
- An About section in settings, with an update check.

### Changed

- Agents walk through doorways, and each one carries a single label in the
  office.
- Community `SKILL.md` files are read the way their authors wrote them.
- Archive.org originals are preferred over the Theora derivative.

### Fixed

- A provider's design was reported as a fault.
- The music player is called by the product's name.

## [0.2.4] - 2026-08-17

### Fixed

- The ffmpeg build linked the runner's Homebrew libraries, could not link
  iconv, and took TLS from Homebrew's openssl instead of SecureTransport —
  producing binaries that did not run on a clean machine.
- Subtitle generation works in the native packages.
- A module can retire an agent driver whose upstream is gone.

### Changed

- A rebuilt whisper bundle for macOS 13 and 14.
- The standalone Models and AI Providers pages are gone.

## [0.2.3] - 2026-08-15

### Added

- `scripts/release.sh` — the release sequence, which until now lived in shell
  history.
- A `reload:local` script for the docker-compose.yml stack.

### Fixed

- Archive.org originals play, and subtitles are no longer invented for silent
  films.
- The Apple Health push route is exempt from the master token gate.
- The PTY is borrowed the way BSD `script` wants it on macOS.

### Changed

- The more-like-this strip in the cinema player, redesigned.
- The update notice is out of the sidebar column.

## [0.2.2] - 2026-08-14

### Fixed

- `ConfigService` was constructed with arguments it does not take.
- sharp's binaries are locked for every platform we build on.

### Added

- The CUDA whisper is built when the GPU overlay is applied.
- The updater verifies what it downloads, and offers brew as the other route.

## [0.2.1] - 2026-08-14

### Added

- The navigation is translated instead of rendering the manifest's English, and
  settings and nav labels carry a language.
- The kernel says when it paused an agent, and when one is waiting on an answer.
- E2E coverage for the Torrents group and the TV Spanish copy.

### Fixed

- An update macOS would refuse is refused here first, and said so before the
  first launch.
- Every agent run outcome is reported to the circuit breaker; some were not,
  so the breaker never opened.
- The download resolves from the release rather than from a template.
- sharp's platform binary ships in the payload, and the payload's packages stay
  resolvable from a materialized extension.
- Cinema's subtitle pipeline points at cinema's own routes.
- The dev server stays on loopback, like the dashboard it stands in for.

### Changed

- The reasoning scratchpad is folded instead of printed.
- "Configure a provider" is a button, not prose.
- A tool call in chat is readable and its result reachable.

## [0.2.0] - 2026-08-14

### Security

- **The default Docker stack no longer runs unauthenticated.** `docker-compose.yml`
  set `KERNEL_ALLOW_UNAUTH=1`, justified by publishing the dashboard on
  127.0.0.1. Loopback is not a trust boundary against a browser: combined with a
  wildcard `Access-Control-Allow-Origin` on every response, any page a user had
  open could read — and write — the entire kernel cross-origin, including the
  MCP tool surface. The quick start now runs with the token the kernel
  generates on first boot.
- **CORS is deny-by-default.** `Access-Control-Allow-Origin` is sent only for an
  origin explicitly listed in `CORS_ALLOWED_ORIGINS`; an empty list means
  same-origin only, which is what the bundled dashboard needs. Previously an
  empty list meant `*`, and a non-matching origin was answered with the first
  configured origin instead of a refusal.
- **License recovery no longer hands out license keys.** `GET /api/license/lookup`
  returned the full license JWT — the download credential for every extension a
  customer owns — to anyone who knew their email address, and its 404 confirmed
  which addresses were customers. It now mails the license to the address on
  file and answers 202 identically either way.
- **Torrents is gated at runtime.** The paid extension shipped with no license
  check on either its MCP tools or its `/api/torrents/*` routes; only the bundle
  download was protected.
- The auth token generated on first boot is handed to the browser through the
  URL fragment, which is never sent to the server, instead of a query string.

### Fixed

- **Backups captured the wrong database, and said so cheerfully.** `backup.sh`
  copied the repo's `./data/kernel.db` — usually a stale leftover — rather than
  the database inside the Docker volume, used `cp` on a WAL-mode database open
  by the kernel, and exited 0 when it found nothing. It now snapshots through
  SQLite (`VACUUM INTO`), verifies the result before calling it a backup, and
  fails loudly. It also captures `.kernel-encryption-key`, without which
  encrypted secrets in a restored database are unrecoverable.
- **Restores wrote where nothing reads.** `restore.sh` copied the database into
  the repo's `./data` even on Docker deployments, skipped the encryption key,
  and reported "starting fresh" when the archive had no database. It now
  requires an explicit `--docker` / `--native` target and refuses an empty
  archive.
- **Paid licenses were rejected on every non-Docker install.** The kernel
  expected an issuer of `issuer.mtwkernel.com` while licenses are minted by
  `issuer.lifekernl.com`, and only `docker-compose.yml` set the override — so
  rpm, deb, dmg and msi installs failed to activate a valid key.
- **Code signing never ran, with or without certificates.** The release
  workflow's signing steps were gated on `if: env.X != ''` with `X` defined in
  the same step's `env:` block, which is not in scope for that step's own
  condition. Every release published unsigned artifacts and reported success.
- The kernel bound to loopback even with authentication enabled: `loadConfig()`
  resolved the bind before bootstrap generated the auth token, permanently
  rewriting an explicit `0.0.0.0`. The decision now happens where the final
  token is known.
- First run on a native install dead-ended at a login screen asking for a token
  the user had never been shown. The macOS and Windows launchers now hand it
  over; the Linux launcher prints where to find it.
- `docs/DEPLOYMENT.md` documented the Neo4j backup against a volume name that
  does not exist, which makes `docker run -v` create an empty one and archive
  nothing, successfully.

## [0.1.1] - 2026-08-03

### Fixed

- Native packages serve the dashboard again: the staged SPA lives at
  `dashboard/`, which none of the static-directory candidates matched, so every
  .deb, .rpm, .dmg and .msi returned 500 at `/` while the API answered normally.
- RPM no longer generates dependencies against the vendored tree, and drops the
  sqlite dependency that blocked RHEL rebuilds.
- Release publication: artifact casing, license metadata, tag guard, macOS
  runner pinning, and a CI check that keeps the npm lockfiles in sync with
  `package.json` — drift there is what made a tagged release ship with no
  assets at all.

## [0.1.0] - 2026-07-29

Initial public release.

### Added

- ~290 MCP tools across 60+ self-contained modules (tasks, CRM, reminders,
  shopping, home, events, finance, health, training, nutrition, agents, chat,
  and more)
- Web dashboard (SvelteKit SPA) with 20+ views
- Multi-channel notifications (Telegram, Slack, Discord, WhatsApp, Mattermost,
  WebChat)
- Neo4j graph analytics (optional) with GDS algorithms
- Life Intelligence panel (weather, AQI, moon, currencies, earthquakes)
- AI agents with scheduling, triggers and feedback loops
- Cognitive chat with episodic memory and context retrieval
- Google Contacts/Gmail sync
- Encrypted secrets (AES-256-GCM), auto-generated and persisted on first boot
- PII filter for LLM calls
- Docker Compose deployment (separate frontend/backend containers)
- Cross-platform packaging: rpm, deb, dmg, msi and portable zip
- GitHub Actions CI pipeline

### Security

- API authentication via `KERNEL_AUTH_TOKEN`, generated and persisted when unset
- Configurable CORS via `CORS_ALLOWED_ORIGINS`
- Security headers (X-Content-Type-Options, X-Frame-Options, Referrer-Policy)
- HTTP rate limiting for non-local callers
- SSRF protection on user-controlled outbound fetches
- Signature verification (RS256) on paid extension bundles before install
