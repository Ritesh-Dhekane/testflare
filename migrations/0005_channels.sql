-- Channels are now a fixed set; fold old free-text values into qa (nothing is deployed yet).
UPDATE builds SET channel = 'qa' WHERE channel NOT IN ('dev', 'qa', 'release');
