-- V90: dynamic workflow engine storage.
--
-- Seven tables backing declarative workflow definitions, their run/step history,
-- the artifact bus, the decision-lesson feedback loop, and the remote MCP server
-- registry. Ids are application-assigned VARCHAR(36) UUID strings (the declarative
-- layer and the external MCP surface speak strings); timestamps are TIMESTAMPs
-- mapped to java.time.Instant, matching the rest of the schema.
--
-- The run definition reference is denormalized (definition_slug/definition_version)
-- so a run keeps its identity after a definition is archived, while definition_id
-- still carries the foreign key for join integrity.

CREATE TABLE workflow_definitions (
    id VARCHAR(36) NOT NULL,
    slug VARCHAR(120) NOT NULL,
    version INT NOT NULL,
    status VARCHAR(32) NOT NULL,
    name VARCHAR(255) NOT NULL,
    description TEXT,
    category VARCHAR(32) NOT NULL,
    inputs_schema_json TEXT,
    definition_yaml TEXT NOT NULL,
    created_by VARCHAR(32) NOT NULL,
    created_at TIMESTAMP NOT NULL,
    updated_at TIMESTAMP NOT NULL,
    CONSTRAINT pk_workflow_definitions PRIMARY KEY (id),
    CONSTRAINT uk_wf_def_slug_version UNIQUE (slug, version)
);
CREATE INDEX idx_wf_def_status ON workflow_definitions (status);
CREATE INDEX idx_wf_def_category ON workflow_definitions (category);

CREATE TABLE workflow_runs (
    id VARCHAR(36) NOT NULL,
    definition_id VARCHAR(36) NOT NULL,
    definition_slug VARCHAR(120) NOT NULL,
    definition_version INT NOT NULL,
    title VARCHAR(255) NOT NULL,
    status VARCHAR(32) NOT NULL,
    inputs_json TEXT,
    context_json TEXT,
    active_node_ids_json TEXT,
    parent_run_id VARCHAR(36),
    resumed_from_node_id VARCHAR(120),
    failure_brief_json TEXT,
    triggered_by VARCHAR(32) NOT NULL,
    parent_node_run_id VARCHAR(36),
    created_at TIMESTAMP NOT NULL,
    updated_at TIMESTAMP NOT NULL,
    completed_at TIMESTAMP,
    CONSTRAINT pk_workflow_runs PRIMARY KEY (id),
    CONSTRAINT fk_wf_runs_def FOREIGN KEY (definition_id) REFERENCES workflow_definitions (id)
);
CREATE INDEX idx_wf_runs_def ON workflow_runs (definition_id);
CREATE INDEX idx_wf_runs_status ON workflow_runs (status);
CREATE INDEX idx_wf_runs_parent ON workflow_runs (parent_run_id);

CREATE TABLE workflow_node_runs (
    id VARCHAR(36) NOT NULL,
    workflow_run_id VARCHAR(36) NOT NULL,
    node_id VARCHAR(120) NOT NULL,
    kind VARCHAR(32) NOT NULL,
    attempt INT NOT NULL DEFAULT 1,
    status VARCHAR(32) NOT NULL,
    agent_run_id VARCHAR(36),
    approval_id VARCHAR(36),
    inputs_snapshot_json TEXT,
    output_json TEXT,
    checkpoint_state_json TEXT,
    duration_ms BIGINT,
    token_usage_json TEXT,
    error_code VARCHAR(100),
    error_summary TEXT,
    started_at TIMESTAMP,
    completed_at TIMESTAMP,
    created_at TIMESTAMP NOT NULL,
    CONSTRAINT pk_workflow_node_runs PRIMARY KEY (id),
    CONSTRAINT fk_wf_node_runs_run FOREIGN KEY (workflow_run_id) REFERENCES workflow_runs (id)
);
CREATE INDEX idx_wf_node_runs_run ON workflow_node_runs (workflow_run_id);
CREATE INDEX idx_wf_node_runs_status ON workflow_node_runs (status);
CREATE INDEX idx_wf_node_runs_agent_run ON workflow_node_runs (agent_run_id);

CREATE TABLE workflow_artifacts (
    id VARCHAR(36) NOT NULL,
    workflow_run_id VARCHAR(36),
    node_run_id VARCHAR(36),
    name VARCHAR(255) NOT NULL,
    kind VARCHAR(32) NOT NULL,
    mime_type VARCHAR(120),
    storage_uri TEXT NOT NULL,
    inline_content TEXT,
    size_bytes BIGINT,
    metadata_json TEXT,
    created_at TIMESTAMP NOT NULL,
    CONSTRAINT pk_workflow_artifacts PRIMARY KEY (id)
);
CREATE INDEX idx_wf_artifacts_run ON workflow_artifacts (workflow_run_id);
CREATE INDEX idx_wf_artifacts_node_run ON workflow_artifacts (node_run_id);

CREATE TABLE workflow_events (
    id VARCHAR(36) NOT NULL,
    workflow_run_id VARCHAR(36) NOT NULL,
    node_run_id VARCHAR(36),
    event_type VARCHAR(64) NOT NULL,
    actor VARCHAR(64) NOT NULL,
    payload_json TEXT,
    created_at TIMESTAMP NOT NULL,
    CONSTRAINT pk_workflow_events PRIMARY KEY (id),
    CONSTRAINT fk_wf_events_run FOREIGN KEY (workflow_run_id) REFERENCES workflow_runs (id)
);
CREATE INDEX idx_wf_events_run ON workflow_events (workflow_run_id, created_at);

CREATE TABLE decision_lessons (
    id VARCHAR(36) NOT NULL,
    decision_id VARCHAR(36),
    workflow_run_id VARCHAR(36),
    domain VARCHAR(120) NOT NULL,
    user_decision VARCHAR(64) NOT NULL,
    user_comment TEXT,
    rule_summary TEXT NOT NULL,
    evidence_json TEXT,
    status VARCHAR(32) NOT NULL,
    hit_count INT NOT NULL DEFAULT 1,
    memory_fact_id VARCHAR(36),
    knowledge_item_id VARCHAR(36),
    created_at TIMESTAMP NOT NULL,
    updated_at TIMESTAMP NOT NULL,
    CONSTRAINT pk_decision_lessons PRIMARY KEY (id)
);
CREATE INDEX idx_decision_lessons_domain ON decision_lessons (domain, status);
CREATE INDEX idx_decision_lessons_run ON decision_lessons (workflow_run_id);

CREATE TABLE remote_mcp_servers (
    id VARCHAR(36) NOT NULL,
    name VARCHAR(120) NOT NULL,
    endpoint_url VARCHAR(512) NOT NULL,
    transport VARCHAR(32) NOT NULL,
    auth_header_name VARCHAR(120),
    auth_secret_encrypted TEXT,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    health_status VARCHAR(32) NOT NULL DEFAULT 'UNKNOWN',
    discovered_tools_json TEXT,
    last_checked_at TIMESTAMP,
    created_at TIMESTAMP NOT NULL,
    updated_at TIMESTAMP NOT NULL,
    CONSTRAINT pk_remote_mcp_servers PRIMARY KEY (id),
    CONSTRAINT uk_remote_mcp_servers_name UNIQUE (name)
);

-- Decision-gate payload: artifact references (the artifact bus ids) and the rendered
-- markdown context an operator sees on the approval card. Nullable: every row that
-- predates this migration has neither.
ALTER TABLE approvals ADD COLUMN artifact_ids_json TEXT;
ALTER TABLE approvals ADD COLUMN context_markdown TEXT;

-- A workflow GATE reuses the approvals table, but its decision is scoped to a
-- workflow_runs row, not an agent runs row. The legacy foreign key cannot apply to
-- those rows; the workflow_node_runs.approval_id link carries that relationship
-- instead. Existing agent-run approvals keep their values untouched.
ALTER TABLE approvals DROP FOREIGN KEY fk_approvals_run;
