-- How many builds an app keeps (older ones are removed when a new build is uploaded).
ALTER TABLE apps ADD COLUMN keep_builds INTEGER NOT NULL DEFAULT 20;
