-- V84: agent test-data provenance and expiry.
--
-- The E2E suites seed real agents through the public API. Without provenance those
-- rows are indistinguishable from operator data, so they pile up in the Crew list and
-- no safe automatic cleanup can exist. `origin` records who owns the row (USER is the
-- default, so every pre-V84 row is stamped USER and stays untouched), and `expires_at`
-- carries the ephemeral lifetime an E2E agent was created with. Housekeeping archives
-- (retires) expired E2E agents; it never deletes and never touches USER data.

ALTER TABLE agents ADD COLUMN origin VARCHAR(16) NOT NULL DEFAULT 'USER';
ALTER TABLE agents ADD COLUMN expires_at TIMESTAMP NULL;

CREATE INDEX idx_agents_origin_expires ON agents(origin, expires_at);
