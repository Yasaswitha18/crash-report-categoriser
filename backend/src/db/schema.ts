import { DatabaseSync } from 'node:sqlite';

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS imported_files (
  id TEXT PRIMARY KEY,
  filename TEXT NOT NULL,
  import_order INTEGER NOT NULL UNIQUE,
  imported_at TEXT NOT NULL,
  added_count INTEGER NOT NULL DEFAULT 0,
  duplicate_count INTEGER NOT NULL DEFAULT 0,
  invalid_count INTEGER NOT NULL DEFAULT 0,
  issues_created INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  min_report_time TEXT,
  max_report_time TEXT,
  new_issues_count INTEGER NOT NULL DEFAULT 0,
  ongoing_issues_count INTEGER NOT NULL DEFAULT 0,
  back_issues_count INTEGER NOT NULL DEFAULT 0,
  quiet_issues_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS issues (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  title_quality INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('new', 'ongoing', 'back', 'quiet')),
  priority_score REAL NOT NULL DEFAULT 0,
  current_reports INTEGER NOT NULL DEFAULT 0,
  current_unique_users INTEGER NOT NULL DEFAULT 0,
  current_crashes INTEGER NOT NULL DEFAULT 0,
  report_count INTEGER NOT NULL DEFAULT 0,
  crash_count INTEGER NOT NULL DEFAULT 0,
  unique_user_count INTEGER NOT NULL DEFAULT 0,
  primary_exception TEXT NOT NULL,
  root_exception TEXT NOT NULL,
  example_stack_trace TEXT NOT NULL,
  example_report_id TEXT NOT NULL,
  canonical_signature_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS issue_releases (
  issue_id TEXT NOT NULL,
  release TEXT NOT NULL,
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  report_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (issue_id, release),
  FOREIGN KEY (issue_id) REFERENCES issues(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS issue_users (
  issue_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  PRIMARY KEY (issue_id, user_id),
  FOREIGN KEY (issue_id) REFERENCES issues(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS issue_file_presence (
  issue_id TEXT NOT NULL,
  file_id TEXT NOT NULL,
  report_count INTEGER NOT NULL DEFAULT 0,
  unique_user_count INTEGER NOT NULL DEFAULT 0,
  crash_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (issue_id, file_id),
  FOREIGN KEY (issue_id) REFERENCES issues(id) ON DELETE CASCADE,
  FOREIGN KEY (file_id) REFERENCES imported_files(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS issue_file_users (
  file_id TEXT NOT NULL,
  issue_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  PRIMARY KEY (file_id, issue_id, user_id),
  FOREIGN KEY (file_id) REFERENCES imported_files(id) ON DELETE CASCADE,
  FOREIGN KEY (issue_id) REFERENCES issues(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS issue_fingerprints (
  fingerprint TEXT NOT NULL,
  fp_type TEXT NOT NULL,
  issue_id TEXT NOT NULL,
  evidence TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (fp_type, fingerprint, issue_id),
  FOREIGN KEY (issue_id) REFERENCES issues(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS processed_report_ids (
  report_id TEXT PRIMARY KEY,
  first_processed_at TEXT NOT NULL,
  file_id TEXT NOT NULL,
  FOREIGN KEY (file_id) REFERENCES imported_files(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS reports (
  report_id TEXT PRIMARY KEY,
  issue_id TEXT NOT NULL,
  file_id TEXT NOT NULL,
  reported_at TEXT NOT NULL,
  release TEXT NOT NULL,
  user_id TEXT,
  device TEXT NOT NULL,
  crashed INTEGER NOT NULL CHECK (crashed IN (0, 1)),
  exception_type TEXT NOT NULL,
  root_exception_type TEXT NOT NULL,
  error_message TEXT NOT NULL,
  stack_trace TEXT NOT NULL,
  match_method TEXT NOT NULL,
  match_confidence REAL NOT NULL DEFAULT 1.0,
  FOREIGN KEY (issue_id) REFERENCES issues(id) ON DELETE CASCADE,
  FOREIGN KEY (file_id) REFERENCES imported_files(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_reports_issue_time ON reports(issue_id, reported_at DESC);
CREATE INDEX IF NOT EXISTS idx_reports_file ON reports(file_id);
CREATE INDEX IF NOT EXISTS idx_reports_time ON reports(reported_at);
CREATE INDEX IF NOT EXISTS idx_reports_release ON reports(issue_id, release);
CREATE INDEX IF NOT EXISTS idx_fp_lookup ON issue_fingerprints(fp_type, fingerprint);
CREATE INDEX IF NOT EXISTS idx_issues_priority ON issues(priority_score DESC, last_seen DESC, id ASC);
CREATE INDEX IF NOT EXISTS idx_issues_status ON issues(status);
CREATE INDEX IF NOT EXISTS idx_ifp_file ON issue_file_presence(file_id);
CREATE INDEX IF NOT EXISTS idx_issue_users_uid ON issue_users(user_id);
`;

export function initializeSchema(db: DatabaseSync): void {
  db.exec(SCHEMA_SQL);
  db.prepare(`INSERT OR IGNORE INTO app_meta (key, value) VALUES ('next_issue_seq', '1')`).run();
  db.prepare(`INSERT OR IGNORE INTO app_meta (key, value) VALUES ('last_import_order', '0')`).run();
}
