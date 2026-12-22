-- Persist the Orca runtime session/terminal handle (outcome.handle) for a run
-- so GET /api/v1/runs can expose it and the dashboard can correlate a run with
-- its Orca terminal. Nullable: non-Orca runs and legacy rows have no handle.
ALTER TABLE runs ADD COLUMN orca_session_id VARCHAR(128);
