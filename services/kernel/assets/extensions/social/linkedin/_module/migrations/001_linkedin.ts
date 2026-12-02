import type { Migration } from "@kernl/extension-sdk";

export const linkedinMigrations: Migration[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE IF NOT EXISTS linkedin_accounts (
        id              TEXT PRIMARY KEY,
        urn             TEXT NOT NULL UNIQUE,
        display_name    TEXT NOT NULL DEFAULT '',
        account_type    TEXT NOT NULL DEFAULT 'person'
                        CHECK(account_type IN ('person','organization')),
        client_id       TEXT NOT NULL DEFAULT '',
        client_secret   TEXT NOT NULL DEFAULT '',
        access_token    TEXT NOT NULL DEFAULT '',
        refresh_token   TEXT NOT NULL DEFAULT '',
        token_expires_at TEXT,
        role            TEXT NOT NULL DEFAULT 'founder'
                        CHECK(role IN ('brand','founder','community','other')),
        status          TEXT NOT NULL DEFAULT 'active'
                        CHECK(status IN ('active','disabled','suspended')),
        created_at      TEXT NOT NULL,
        updated_at      TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS linkedin_posts (
        id              TEXT PRIMARY KEY,
        account_id      TEXT NOT NULL REFERENCES linkedin_accounts(id) ON DELETE CASCADE,
        text            TEXT NOT NULL DEFAULT '',
        kind            TEXT NOT NULL DEFAULT 'text'
                        CHECK(kind IN ('text','article','image')),
        article_url     TEXT NOT NULL DEFAULT '',
        article_title   TEXT NOT NULL DEFAULT '',
        article_desc    TEXT NOT NULL DEFAULT '',
        image_path      TEXT NOT NULL DEFAULT '',
        visibility      TEXT NOT NULL DEFAULT 'PUBLIC'
                        CHECK(visibility IN ('PUBLIC','CONNECTIONS','LOGGED_IN')),
        status          TEXT NOT NULL DEFAULT 'draft'
                        CHECK(status IN ('draft','scheduled','published','failed')),
        scheduled_for   TEXT,
        published_at    TEXT,
        post_urn        TEXT NOT NULL DEFAULT '',
        impressions     INTEGER NOT NULL DEFAULT 0,
        likes           INTEGER NOT NULL DEFAULT 0,
        comments_count  INTEGER NOT NULL DEFAULT 0,
        shares          INTEGER NOT NULL DEFAULT 0,
        error           TEXT NOT NULL DEFAULT '',
        created_at      TEXT NOT NULL,
        updated_at      TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_linkedin_posts_account ON linkedin_posts(account_id);
      CREATE INDEX IF NOT EXISTS idx_linkedin_posts_status ON linkedin_posts(status);
      CREATE INDEX IF NOT EXISTS idx_linkedin_posts_scheduled ON linkedin_posts(scheduled_for);
    `,
  },
  {
    // Video posts (kind 'video', video_path) and the cross-extension request a
    // post answers (source_request, e.g. Promo Studio's social.publish.request).
    // SQLite cannot widen a CHECK in place, so the table is rebuilt.
    version: 2,
    sql: `
      CREATE TABLE linkedin_posts_v2 (
        id              TEXT PRIMARY KEY,
        account_id      TEXT NOT NULL REFERENCES linkedin_accounts(id) ON DELETE CASCADE,
        text            TEXT NOT NULL DEFAULT '',
        kind            TEXT NOT NULL DEFAULT 'text'
                        CHECK(kind IN ('text','article','image','video')),
        article_url     TEXT NOT NULL DEFAULT '',
        article_title   TEXT NOT NULL DEFAULT '',
        article_desc    TEXT NOT NULL DEFAULT '',
        image_path      TEXT NOT NULL DEFAULT '',
        video_path      TEXT NOT NULL DEFAULT '',
        source_request  TEXT NOT NULL DEFAULT '',
        visibility      TEXT NOT NULL DEFAULT 'PUBLIC'
                        CHECK(visibility IN ('PUBLIC','CONNECTIONS','LOGGED_IN')),
        status          TEXT NOT NULL DEFAULT 'draft'
                        CHECK(status IN ('draft','scheduled','published','failed')),
        scheduled_for   TEXT,
        published_at    TEXT,
        post_urn        TEXT NOT NULL DEFAULT '',
        impressions     INTEGER NOT NULL DEFAULT 0,
        likes           INTEGER NOT NULL DEFAULT 0,
        comments_count  INTEGER NOT NULL DEFAULT 0,
        shares          INTEGER NOT NULL DEFAULT 0,
        error           TEXT NOT NULL DEFAULT '',
        created_at      TEXT NOT NULL,
        updated_at      TEXT NOT NULL
      );
      INSERT INTO linkedin_posts_v2 (id, account_id, text, kind, article_url, article_title, article_desc, image_path, visibility, status, scheduled_for, published_at, post_urn, impressions, likes, comments_count, shares, error, created_at, updated_at)
        SELECT id, account_id, text, kind, article_url, article_title, article_desc, image_path, visibility, status, scheduled_for, published_at, post_urn, impressions, likes, comments_count, shares, error, created_at, updated_at FROM linkedin_posts;
      DROP TABLE linkedin_posts;
      ALTER TABLE linkedin_posts_v2 RENAME TO linkedin_posts;
      CREATE INDEX IF NOT EXISTS idx_linkedin_posts_account ON linkedin_posts(account_id);
      CREATE INDEX IF NOT EXISTS idx_linkedin_posts_status ON linkedin_posts(status);
      CREATE INDEX IF NOT EXISTS idx_linkedin_posts_scheduled ON linkedin_posts(scheduled_for);
      CREATE INDEX IF NOT EXISTS idx_linkedin_posts_source ON linkedin_posts(source_request);
    `,
  },
  {
    // Connecting through LinkedIn's consent page instead of pasting a token:
    // the app's credentials (one LinkedIn app per Kernl), the pending `state`
    // values (single use, 30 minutes like LinkedIn's codes), when a refresh
    // token dies, and which expiry the operator was already warned about.
    version: 3,
    sql: `
      CREATE TABLE IF NOT EXISTS linkedin_app (
        id              INTEGER PRIMARY KEY CHECK (id = 1),
        client_id       TEXT NOT NULL DEFAULT '',
        client_secret   TEXT NOT NULL DEFAULT '',
        redirect_uri    TEXT NOT NULL DEFAULT '',
        updated_at      TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS linkedin_oauth_states (
        state           TEXT PRIMARY KEY,
        redirect_uri    TEXT NOT NULL,
        created_at      TEXT NOT NULL
      );
      ALTER TABLE linkedin_accounts ADD COLUMN refresh_expires_at TEXT;
      ALTER TABLE linkedin_accounts ADD COLUMN warned_expiry TEXT NOT NULL DEFAULT '';
    `,
  },
];
