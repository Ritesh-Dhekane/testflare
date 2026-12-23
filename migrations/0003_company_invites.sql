-- Teammate invites: same idea as testers (an email address is invited, access is granted once that verified email signs in).
CREATE TABLE company_invites (
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
  invited_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  invited_at INTEGER NOT NULL,
  PRIMARY KEY (company_id, email)
);
CREATE INDEX company_invites_email ON company_invites(email);
