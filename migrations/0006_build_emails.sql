-- Emails to testers about new builds. Per-app switch, per-tester opt-out, and a count of what was sent.
ALTER TABLE apps ADD COLUMN email_builds INTEGER NOT NULL DEFAULT 1;
ALTER TABLE testers ADD COLUMN unsubscribed_at INTEGER;
ALTER TABLE testers ADD COLUMN unsub_token TEXT;   -- random, made on the first email; only stops these emails
CREATE UNIQUE INDEX testers_unsub_token ON testers(unsub_token);
-- One row per build (so it is mailed at most once). No foreign key: deleting a build must not give quota back.
CREATE TABLE build_emails (
  build_id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  day TEXT NOT NULL,                 -- UTC, YYYY-MM-DD
  wanted INTEGER NOT NULL,
  reserved INTEGER NOT NULL          -- how many the daily and per-build caps allowed
);
CREATE INDEX build_emails_day ON build_emails(day, company_id);
