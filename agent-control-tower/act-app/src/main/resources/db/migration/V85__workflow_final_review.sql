-- V85: opt-in chain-level final review (single human decision model, PR2).
--
-- A workflow chain created with `final_review` true emits exactly one
-- FINAL_REVIEW decision when it reaches COMPLETED. The default is FALSE: every
-- chain that already exists, and every chain created without opting in, has no
-- post-run human gate at all (the old post-run REVIEW_REQUEST sign-off is gone).
ALTER TABLE workflow_chains ADD COLUMN final_review BOOLEAN NOT NULL DEFAULT FALSE;

-- Chain scope of a chain-level decision. Every run-scoped ask leaves it NULL.
ALTER TABLE approvals ADD COLUMN workflow_chain_id UUID;
CREATE INDEX idx_approvals_workflow_chain ON approvals(workflow_chain_id);

-- Partial unique index, emulated: neither MariaDB nor H2 has filtered indexes.
-- The generated key is non-NULL only for a row that is currently an open
-- FINAL_REVIEW, and both engines allow many NULLs in a unique index, so this
-- admits at most one open FINAL_REVIEW per chain while a decided one (status
-- moved off PENDING) leaves the slot free. The application also inserts with
-- `where not exists` (ApprovalRepository.insertFinalReviewIfAbsent); this index
-- is the database-level backstop for a concurrent publisher.
ALTER TABLE approvals ADD COLUMN final_review_chain_key UUID
    AS (CASE WHEN status = 'PENDING' AND ask_type = 'FINAL_REVIEW' THEN workflow_chain_id ELSE NULL END);
CREATE UNIQUE INDEX uk_approvals_open_final_review ON approvals(final_review_chain_key);
