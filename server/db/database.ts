import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/**
 * Все серверные timestamp — ISO 8601 UTC (`YYYY-MM-DDTHH:mm:ss.sssZ`).
 * Новые таблицы добавляются здесь же: отдельной БД и ORM нет.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  used_at TEXT
);

CREATE TABLE IF NOT EXISTS user_categories (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  icon TEXT NOT NULL,
  color TEXT NOT NULL,
  description TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  sort_order INTEGER NOT NULL,
  favorite INTEGER NOT NULL,
  system INTEGER NOT NULL,
  PRIMARY KEY (user_id, id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS user_collection_tracks (
  user_id TEXT NOT NULL,
  track_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  external_id TEXT NOT NULL,
  title TEXT NOT NULL,
  artist TEXT NOT NULL,
  album TEXT,
  genre TEXT,
  year INTEGER,
  duration_ms INTEGER,
  cover_url TEXT,
  cover_color TEXT,
  preview_url TEXT,
  tags_json TEXT NOT NULL,
  added_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_played TEXT,
  play_count INTEGER NOT NULL,
  liked INTEGER NOT NULL,
  liked_at TEXT,
  disliked INTEGER NOT NULL,
  skipped INTEGER NOT NULL,
  notes TEXT NOT NULL,
  favorite INTEGER NOT NULL,
  hidden INTEGER NOT NULL,
  custom_metadata_json TEXT NOT NULL,
  PRIMARY KEY (user_id, track_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS user_category_tracks (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  track_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, id),
  UNIQUE (user_id, category_id, track_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id, category_id) REFERENCES user_categories (user_id, id) ON DELETE CASCADE,
  FOREIGN KEY (user_id, track_id) REFERENCES user_collection_tracks (user_id, track_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS user_history (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  track_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  action TEXT NOT NULL,
  category_id TEXT,
  category_json TEXT,
  track_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS user_settings (
  user_id TEXT PRIMARY KEY,
  gesture_config_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_user_categories_sort
  ON user_categories (user_id, sort_order, created_at);
CREATE INDEX IF NOT EXISTS idx_user_history_created
  ON user_history (user_id, created_at, id);
CREATE INDEX IF NOT EXISTS idx_user_assignments_track
  ON user_category_tracks (user_id, track_id);

CREATE TABLE IF NOT EXISTS user_canonical_tracks (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  title TEXT NOT NULL,
  artist TEXT NOT NULL,
  album TEXT,
  duration_ms INTEGER,
  artwork_url TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS user_track_source_copies (
  user_id TEXT NOT NULL,
  source_track_key TEXT NOT NULL,
  canonical_track_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  external_id TEXT NOT NULL,
  title TEXT NOT NULL,
  artist TEXT NOT NULL,
  album TEXT,
  duration_ms INTEGER,
  artwork_url TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, source_track_key),
  UNIQUE (user_id, source_id, external_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id, canonical_track_id) REFERENCES user_canonical_tracks (user_id, id)
);
CREATE INDEX IF NOT EXISTS idx_user_source_copies_canonical
  ON user_track_source_copies (user_id, canonical_track_id);

CREATE TABLE IF NOT EXISTS user_canonical_library_tracks (
  user_id TEXT NOT NULL,
  canonical_track_id TEXT NOT NULL,
  added_at TEXT NOT NULL,
  last_played TEXT,
  play_count INTEGER NOT NULL,
  liked INTEGER NOT NULL,
  liked_at TEXT,
  disliked INTEGER NOT NULL,
  skipped INTEGER NOT NULL,
  notes TEXT NOT NULL,
  favorite INTEGER NOT NULL,
  hidden INTEGER NOT NULL,
  custom_metadata_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, canonical_track_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id, canonical_track_id) REFERENCES user_canonical_tracks (user_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS user_catalog_canonical_tracks (
  user_id TEXT NOT NULL,
  catalog_id TEXT NOT NULL,
  canonical_track_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, catalog_id, canonical_track_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id, catalog_id) REFERENCES user_categories (user_id, id) ON DELETE CASCADE,
  FOREIGN KEY (user_id, canonical_track_id) REFERENCES user_canonical_tracks (user_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_user_catalog_canonical_track
  ON user_catalog_canonical_tracks (user_id, canonical_track_id);

-- FAV-01: зеркало внешнего избранного источника (не state.liked Swipe Music).
CREATE TABLE IF NOT EXISTS user_source_favorites (
  user_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  external_id TEXT NOT NULL,
  source_track_key TEXT NOT NULL,
  canonical_track_id TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  sync_id TEXT,
  PRIMARY KEY (user_id, source_id, external_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id, source_track_key) REFERENCES user_track_source_copies (user_id, source_track_key),
  FOREIGN KEY (user_id, canonical_track_id) REFERENCES user_canonical_tracks (user_id, id)
);
CREATE INDEX IF NOT EXISTS idx_user_source_favorites_canonical
  ON user_source_favorites (user_id, canonical_track_id);
CREATE INDEX IF NOT EXISTS idx_user_source_favorites_seen
  ON user_source_favorites (user_id, source_id, last_seen_at);
CREATE INDEX IF NOT EXISTS idx_user_source_favorites_sync
  ON user_source_favorites (user_id, source_id, sync_id);

-- FAV-01F: серверно контролируемый прогон синхронизации (prune только для активного syncId).
CREATE TABLE IF NOT EXISTS user_source_favorite_syncs (
  user_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  sync_id TEXT NOT NULL,
  started_at TEXT NOT NULL,
  status TEXT NOT NULL,
  PRIMARY KEY (user_id, source_id, sync_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_user_source_favorite_syncs_open
  ON user_source_favorite_syncs (user_id, source_id, status);

CREATE TABLE IF NOT EXISTS user_data_migrations (
  user_id TEXT NOT NULL,
  migration_key TEXT NOT NULL,
  applied_at TEXT NOT NULL,
  PRIMARY KEY (user_id, migration_key),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS user_collection_canonical_applied (
  user_id TEXT NOT NULL,
  track_id TEXT NOT NULL,
  applied_at TEXT NOT NULL,
  PRIMARY KEY (user_id, track_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS user_provider_connections (
  user_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  encrypted_session TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, provider_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS user_provider_oauth_apps (
  user_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  encrypted_credentials TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, provider_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- YA-OAUTH-SHARED-01: один OAuth-клиент на backend (не привязан к users).
CREATE TABLE IF NOT EXISTS shared_provider_oauth_apps (
  provider_id TEXT NOT NULL PRIMARY KEY,
  encrypted_credentials TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_playback_events (
  user_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  external_id TEXT NOT NULL,
  canonical_track_id TEXT,
  position_ms INTEGER NOT NULL,
  listened_ms INTEGER NOT NULL,
  duration_ms INTEGER,
  reason TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, event_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_user_playback_events_session
  ON user_playback_events (user_id, session_id, created_at);
CREATE INDEX IF NOT EXISTS idx_user_playback_events_track
  ON user_playback_events (user_id, source_id, external_id);

CREATE TABLE IF NOT EXISTS user_playback_stats (
  user_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  external_id TEXT NOT NULL,
  canonical_track_id TEXT,
  play_count INTEGER NOT NULL,
  completed_count INTEGER NOT NULL,
  skipped_count INTEGER NOT NULL,
  listened_ms INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, source_id, external_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
`

function ensureColumn(db: DatabaseSync, table: string, column: string, ddl: string): void {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
  if (rows.some((row) => row.name === column)) {
    return
  }
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`)
}

export function openDatabase(databasePath: string): DatabaseSync {
  if (databasePath !== ':memory:') {
    mkdirSync(dirname(databasePath), { recursive: true })
  }

  const db = new DatabaseSync(databasePath)
  db.exec('PRAGMA foreign_keys = ON')
  db.exec(SCHEMA)
  // FAV-01 → FAV-01F: sync_id на уже созданной таблице favorites.
  ensureColumn(db, 'user_source_favorites', 'sync_id', 'sync_id TEXT')
  return db
}
