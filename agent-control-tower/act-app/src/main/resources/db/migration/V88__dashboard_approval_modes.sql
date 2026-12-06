-- V88: per-run and per-card approval modes (dashboard approval modes).
--
-- A dashboard start surface records how much approval authority the operator grants
-- for that run: ASK (surface every tool ask), AUTO (summon the operator only for
-- destructive/unknown risk) or FULL (settle every tool permission ask). The mode is
-- fixed when the run is created; changing a selector affects only the next run.
--
-- Nullable, deliberately: every row written before this migration, and every
-- API/MCP/live-created run or card that declares no mode, reads back NULL, which the
-- application treats as ASK. Nothing is rewritten and no database default is added.
ALTER TABLE runs ADD COLUMN approval_mode VARCHAR(16) NULL;
ALTER TABLE kanban_items ADD COLUMN approval_mode VARCHAR(16) NULL;
