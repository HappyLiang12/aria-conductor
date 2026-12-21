-- V95: a workflow definition can be safely deleted while its historical runs survive.
-- Runs already keep their own definition_slug/definition_version snapshot; dropping the
-- foreign key lets DELETE /definitions/{id} succeed after the revision is archived and
-- has no active runs, without destroying run history.
ALTER TABLE workflow_runs DROP FOREIGN KEY fk_wf_runs_def;
