-- V98: Retire the three synthetic SDD role agents seeded by V42.
--
-- V42 seeded fixed ba/dev/qa placeholder agents (with a retired 'langchain'
-- provider, repaired to 'opencode' by V64) that no longer represent real
-- configured agents. They must not appear as active/pickup-eligible on a fresh
-- install, yet an existing database may still reference them from runs,
-- sessions, kanban cards or other agent-keyed tables.
--
-- Strategy: first retire every target row in place so foreign keys and history
-- never break, then delete the rows that nothing references (fresh installs).
-- The SQL stays portable across H2 (MODE=MySQL) and MariaDB.

UPDATE agents
SET health_status = 'RETIRED',
    retired_at = CURRENT_TIMESTAMP
WHERE id IN ('ba000000-0000-0000-0000-000000000001',
             'de000000-0000-0000-0000-000000000002',
             'aa000000-0000-0000-0000-000000000003');

DELETE FROM agents
WHERE id IN ('ba000000-0000-0000-0000-000000000001',
             'de000000-0000-0000-0000-000000000002',
             'aa000000-0000-0000-0000-000000000003')
  AND NOT EXISTS (SELECT 1 FROM runs r WHERE r.agent_id = agents.id)
  AND NOT EXISTS (SELECT 1 FROM agent_sessions s WHERE s.agent_id = agents.id)
  AND NOT EXISTS (SELECT 1 FROM agent_skills s WHERE s.agent_id = agents.id)
  AND NOT EXISTS (SELECT 1 FROM prompt_calls p WHERE p.agent_id = agents.id)
  AND NOT EXISTS (SELECT 1 FROM run_execution_bindings b WHERE b.agent_id = agents.id)
  AND NOT EXISTS (SELECT 1 FROM run_progress_events e WHERE e.agent_id = agents.id)
  AND NOT EXISTS (SELECT 1 FROM context_manifests c WHERE c.agent_id = agents.id)
  AND NOT EXISTS (SELECT 1 FROM pack_credentials pc
                  WHERE pc.agent_id IN ('ba000000-0000-0000-0000-000000000001',
                                        'de000000-0000-0000-0000-000000000002',
                                        'aa000000-0000-0000-0000-000000000003'))
  AND NOT EXISTS (SELECT 1 FROM kanban_items k
                  WHERE k.linked_agent_id IN ('ba000000-0000-0000-0000-000000000001',
                                              'de000000-0000-0000-0000-000000000002',
                                              'aa000000-0000-0000-0000-000000000003'));
