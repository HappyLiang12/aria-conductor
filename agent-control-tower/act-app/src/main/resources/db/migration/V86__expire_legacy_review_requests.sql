-- V86: expire the legacy post-run REVIEW_REQUEST asks (single human decision model, PR2).
--
-- A card reaching REVIEW is a result state, not a human decision: the app stopped
-- creating these asks in the previous commit. The rows written before that change
-- are still PENDING, so the REVIEW lane would keep offering a sign-off that no
-- longer blocks anything.
--
-- They are expired, never approved, with an auditable reason so the history says
-- what happened, and only REVIEW_REQUEST rows change: a pending APPROVAL or
-- QUESTION is still a real operator decision, and ACP permission asks keep their
-- own lifecycle (PermissionCoordinator.EXPIRY_REASON). A decided REVIEW_REQUEST
-- row (APPROVED/DENIED) is history and is left exactly as the operator left it.
UPDATE approvals
SET status = 'EXPIRED',
    reason = 'Legacy post-run review request expired: a card in REVIEW is a result state, not a decision',
    decided_at = CURRENT_TIMESTAMP
WHERE status = 'PENDING'
  AND ask_type = 'REVIEW_REQUEST';
