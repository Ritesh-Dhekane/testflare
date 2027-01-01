-- Space held for uploads that were started and not finalized yet, so parallel uploads can't pass the limit.
CREATE TABLE upload_reservations (
  id TEXT PRIMARY KEY,               -- upload id
  company_id TEXT NOT NULL,
  size INTEGER NOT NULL,
  r2_key TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX upload_reservations_company ON upload_reservations(company_id);
