-- V85: opt-in chain-level final review (single human decision model, PR2).
--
-- A workflow chain created with `final_review` true emits exactly one
-- FINAL_REVIEW decision when it reaches COMPLETED. The default is FALSE: every
-- chain that already exists, and every chain created without opting in, has no
-- post-run human gate at all (the old post-run REVIEW_REQUEST sign-off is gone).
ALTER TABLE workflow_chains ADD COLUMN final_review BOOLEAN NOT NULL DEFAULT FALSE;
