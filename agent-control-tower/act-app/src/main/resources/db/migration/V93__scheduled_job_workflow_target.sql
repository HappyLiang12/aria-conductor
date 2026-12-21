-- V93: scheduled jobs can trigger a workflow instead of only delivering a notification.
--
-- target_type defaults every legacy row to NOTIFICATION so existing jobs keep their
-- exact behavior; WORKFLOW rows carry the target workflow slug and an optional JSON
-- object of run inputs. MEDIUMTEXT matches V91/V92: MariaDB stores up to 16 MB and
-- H2 MODE=MySQL maps TEXT and MEDIUMTEXT alike to a large CHARACTER VARYING column.
ALTER TABLE aria_scheduled_jobs ADD COLUMN IF NOT EXISTS target_type VARCHAR(32) NOT NULL DEFAULT 'NOTIFICATION';
ALTER TABLE aria_scheduled_jobs ADD COLUMN IF NOT EXISTS workflow_slug VARCHAR(128);
ALTER TABLE aria_scheduled_jobs ADD COLUMN IF NOT EXISTS workflow_inputs_json MEDIUMTEXT;
