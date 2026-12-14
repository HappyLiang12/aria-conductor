-- V89: drop the legacy SDD workflow chain engine and the Definition-of-Done storage.
--
-- The run-owned core runtime and standalone kanban are the only orchestration paths:
-- WorkflowChain/WorkflowStep, WorkflowAutoChainer, SpecReviewCoordinator, the DoD
-- stage gate and the workflow-template tools no longer exist in code, so their
-- storage is dropped rather than carried forward.
--
-- evidence_items is the V8 DoD evidence table and has no reader outside V8; it must
-- go first because it carries a foreign key to dod_records. dod_stage_reviews carries
-- the same foreign key.
--
-- kanban_items never had a foreign key to workflow_chains (V7 plus the later
-- kanban alterations), so it is untouched and keeps working standalone.

DROP TABLE IF EXISTS evidence_items;
DROP TABLE IF EXISTS dod_stage_reviews;
DROP TABLE IF EXISTS dod_records;
DROP TABLE IF EXISTS workflow_chains;

-- The V40 seed inserted the spec-driven 'development-workflow' template as a WORKFLOW
-- knowledge item. Its versions go first (fk_kv_item), then the item itself. Other
-- knowledge items and every knowledge_versions row of another item are untouched.
DELETE FROM knowledge_versions
WHERE knowledge_item_id = CAST('d0000001-0000-0000-0000-000000000001' AS UUID);

DELETE FROM knowledge_items
WHERE id = CAST('d0000001-0000-0000-0000-000000000001' AS UUID);
