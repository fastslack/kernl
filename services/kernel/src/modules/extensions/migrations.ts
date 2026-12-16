import type { Migration } from "../../core/db/migrations.js";

/**
 * Unified registry for everything installable.
 *
 * Replaces the three parallel systems:
 *   - marketplace_items  (catalog + state)
 *   - installed_plugins  (git-cloned backend plugins)
 *   - skills-config.json (filesystem-managed skills)
 *
 * On upgrade, Step 5's data migration copies rows from those sources into
 * this table. The legacy tables stay read-only for history.
 */
export const extensionsMigrations: Migration[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE IF NOT EXISTS installed_extensions (
        id                        TEXT PRIMARY KEY,
        slug                      TEXT NOT NULL,
        name                      TEXT NOT NULL,
        version                   TEXT NOT NULL,
        type                      TEXT NOT NULL
                                  CHECK(type IN (
                                    'module','skill','agent-bundle',
                                    'flow','theme','template','channel'
                                  )),
        status                    TEXT NOT NULL DEFAULT 'installed'
                                  CHECK(status IN ('installed','active','disabled','error')),
        manifest_json             TEXT NOT NULL,
        source_json               TEXT NOT NULL DEFAULT '{"type":"local","path":""}',
        install_path              TEXT NOT NULL DEFAULT '',
        granted_permissions_json  TEXT NOT NULL DEFAULT '[]',
        settings_json             TEXT NOT NULL DEFAULT '{}',
        error                     TEXT NOT NULL DEFAULT '',
        installed_at              TEXT NOT NULL,
        updated_at                TEXT NOT NULL,
        last_loaded_at            TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS ix_ext_slug   ON installed_extensions(slug);
      CREATE INDEX IF NOT EXISTS ix_ext_status ON installed_extensions(status);
      CREATE INDEX IF NOT EXISTS ix_ext_type   ON installed_extensions(type);
    `,
  },
  {
    // v2 — relaxes the `type` CHECK to admit the new extension points
    // (sandbox-driver, llm-provider, email-provider, exchange-adapter, …).
    // The TS ExtensionType already includes them; the CHECK was duplicating
    // validation and blocked the built-in driver seeds with
    // "CHECK constraint failed: type IN (...)".
    // SQLite can't ALTER a CHECK — we recreate the table without the constraint
    // of type (validation stays in TS, where it belongs).
    version: 2,
    sql: `
      CREATE TABLE installed_extensions_new (
        id                        TEXT PRIMARY KEY,
        slug                      TEXT NOT NULL,
        name                      TEXT NOT NULL,
        version                   TEXT NOT NULL,
        type                      TEXT NOT NULL,
        status                    TEXT NOT NULL DEFAULT 'installed'
                                  CHECK(status IN ('installed','active','disabled','error')),
        manifest_json             TEXT NOT NULL,
        source_json               TEXT NOT NULL DEFAULT '{"type":"local","path":""}',
        install_path              TEXT NOT NULL DEFAULT '',
        granted_permissions_json  TEXT NOT NULL DEFAULT '[]',
        settings_json             TEXT NOT NULL DEFAULT '{}',
        error                     TEXT NOT NULL DEFAULT '',
        installed_at              TEXT NOT NULL,
        updated_at                TEXT NOT NULL,
        last_loaded_at            TEXT
      );
      INSERT INTO installed_extensions_new
        SELECT id, slug, name, version, type, status, manifest_json, source_json,
               install_path, granted_permissions_json, settings_json, error,
               installed_at, updated_at, last_loaded_at
        FROM installed_extensions;
      DROP TABLE installed_extensions;
      ALTER TABLE installed_extensions_new RENAME TO installed_extensions;
      CREATE UNIQUE INDEX IF NOT EXISTS ix_ext_slug   ON installed_extensions(slug);
      CREATE INDEX IF NOT EXISTS ix_ext_status ON installed_extensions(status);
      CREATE INDEX IF NOT EXISTS ix_ext_type   ON installed_extensions(type);
    `,
  },
  {
    // v3 — install receipts. Every install (bundled, local, file, url, git,
    // marketplace) gets a per-install receipt with:
    //   - install_id (uuid v4) — globally unique per install event
    //   - bundle_sha256        — content hash of the install_path tree
    //   - install_sha256       — sha256(install_id || bundle_sha256 || installed_at || identity_fp)
    //   - kernel_identity_fp   — Ed25519 attestation pubkey fingerprint
    //   - signature            — Ed25519 over install_sha256
    //   - source               — same shape as source_json
    //   - remote_watermark     — null OR { download_id, downloader_fp,
    //                                       source_fp, ts, signature }
    //
    // Stored as JSON blob; the column stays empty ('{}') for legacy rows that
    // pre-date the receipt feature.
    version: 3,
    sql: `
      ALTER TABLE installed_extensions
        ADD COLUMN install_receipt_json TEXT NOT NULL DEFAULT '{}';
    `,
  },
  {
    // Edition (personal / business) state. A key/value table of its own, not
    // app_settings: ConfigService mirrors those into .env.
    //
    // `legacy` marks a kernel that already had extensions when this ran — an
    // install from before editions existed. Picking an edition there must only
    // ever add, never turn off what is in use. On a fresh database this runs
    // before the built-in seeder, the table is empty, and no marker is written.
    version: 4,
    sql: `
      CREATE TABLE IF NOT EXISTS edition_state (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL DEFAULT ''
      );
      INSERT OR IGNORE INTO edition_state (key, value)
        SELECT 'legacy', '1' WHERE EXISTS (SELECT 1 FROM installed_extensions);
    `,
  },
  {
    // v5 — trust level (official | reviewed | unverified). Rows that exist
    // already predate the marketplace, so none is "reviewed". Official: what
    // shipped with the kernel, and bundles that came in over a bundle path
    // (file, url, marketplace) carrying a vendor signature — those were
    // verified at install, since a bad signature was refused. A "local" source
    // can be a bare folder that never went through that check, so it stays
    // unverified even when its manifest carries a signature.
    version: 5,
    sql: `
      ALTER TABLE installed_extensions
        ADD COLUMN trust TEXT NOT NULL DEFAULT 'unverified';
      UPDATE installed_extensions SET trust = 'official'
        WHERE json_extract(source_json, '$.type') = 'bundled'
           OR (json_extract(source_json, '$.type') IN ('file', 'url', 'marketplace')
               AND json_extract(manifest_json, '$.integrity.signature') IS NOT NULL
               AND json_extract(manifest_json, '$.integrity.signature') <> '');
    `,
  },
  {
    // v6 — revocation of community versions. `disabled_reason` says the
    // kernel disabled the row because Kernl revoked its version ('revoked'),
    // as opposed to the user turning it off (''); `disabled_detail` carries
    // the reason Kernl gave. `community_revocations` keeps the last list the
    // store sent, so a kernel that starts without network still applies it.
    version: 6,
    sql: `
      ALTER TABLE installed_extensions
        ADD COLUMN disabled_reason TEXT NOT NULL DEFAULT '';
      ALTER TABLE installed_extensions
        ADD COLUMN disabled_detail TEXT NOT NULL DEFAULT '';
      CREATE TABLE IF NOT EXISTS community_revocations (
        id          INTEGER PRIMARY KEY CHECK (id = 1),
        items_json  TEXT NOT NULL DEFAULT '[]',
        fetched_at  TEXT NOT NULL DEFAULT ''
      );
    `,
  },
];
