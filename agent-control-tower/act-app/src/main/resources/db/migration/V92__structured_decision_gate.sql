-- V92: structured workflow decision-gate context.
--
-- A workflow GATE may declare optional decision-card fields (title, risk tier,
-- summary markdown, links, metrics, action labels and effects). openGate renders
-- them into one JSON object stored here, nullable for every legacy ask and every
-- gate that declares no structured fields. MEDIUMTEXT matches V91: MariaDB stores
-- up to 16 MB and H2 MODE=MySQL maps both TEXT and MEDIUMTEXT to a large
-- CHARACTER VARYING column.
ALTER TABLE approvals ADD COLUMN gate_context_json MEDIUMTEXT;
