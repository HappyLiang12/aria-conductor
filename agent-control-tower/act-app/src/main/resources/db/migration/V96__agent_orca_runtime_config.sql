-- V96: per-agent Orca routing configuration (Aria 3.2).
--
-- Every column is nullable so legacy rows keep unknown routing metadata; only
-- worktree_mode carries a default because the runtime contract treats a missing
-- mode as EPHEMERAL. The Orca-native fields are optional: when orca_agent_id is
-- unset the runtime keeps using the managed Aria LLM provider path.
ALTER TABLE agents ADD COLUMN orca_agent_id VARCHAR(64);
ALTER TABLE agents ADD COLUMN orca_model_id VARCHAR(255);
ALTER TABLE agents ADD COLUMN orca_effort VARCHAR(32);
ALTER TABLE agents ADD COLUMN worktree_mode VARCHAR(32) DEFAULT 'EPHEMERAL';
ALTER TABLE agents ADD COLUMN worktree_selector VARCHAR(512);

-- Per-run routing overrides supplied by a workflow AGENT node. NULL means the
-- run falls back to the agent's own routing configuration at launch.
ALTER TABLE runs ADD COLUMN orca_agent_id VARCHAR(64);
ALTER TABLE runs ADD COLUMN orca_model_id VARCHAR(255);
ALTER TABLE runs ADD COLUMN orca_effort VARCHAR(32);
ALTER TABLE runs ADD COLUMN worktree_selector VARCHAR(512);
