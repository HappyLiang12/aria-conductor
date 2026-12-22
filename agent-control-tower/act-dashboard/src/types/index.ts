// === Enums ===
export type AgentType = 'ADK';
export type AgentHealthStatus = 'HEALTHY' | 'DEGRADED' | 'UNHEALTHY' | 'RETIRED';
export type RunStatus = 'PENDING' | 'INITIALIZING' | 'RUNNING' | 'PAUSED' | 'WAITING_INPUT' | 'COMPLETED' | 'FAILED' | 'CANCELLED' | 'ABORTED';
export type ApprovalStatus = 'PENDING' | 'APPROVED' | 'DENIED' | 'EXPIRED';
export type ApprovalType = 'TOOL_CALL' | 'SPEC_REVIEW';
export type ContentKind = 'MARKDOWN' | 'HTML';
export type KnowledgeType = 'SKILL' | 'SCRIPT' | 'PROMPT' | 'TOOL' | 'TEMPLATE' | 'GUIDELINE' | 'WORKFLOW' | 'SPEC';
export type KnowledgeStatus = 'DRAFT' | 'PENDING' | 'APPROVED' | 'REJECTED' | 'RETIRED';
export type ToolCallStatus = 'PENDING' | 'EXECUTING' | 'COMPLETED' | 'FAILED' | 'DENIED';

// === Execution core / mode (agent-core agent execution, Tasks 3 + 15) ===
/**
 * The single governed agent core (Aria 3.0 Orca). `adkProvider` keeps its
 * field name and becomes the core identifier; legacy stored values are
 * normalized to `orca` by the backend and by the read-side helpers.
 */
export type AgentCore = 'orca';

/** Where a run executes: `HOST`, a run-owned `SANDBOX`, or the Orca `REMOTE` runtime. */
export type ExecutionMode = 'HOST' | 'SANDBOX' | 'REMOTE';

/** How a Host run obtains its working directory (worktree default, Direct explicit). */
export type WorkspaceMode = 'WORKTREE' | 'DIRECT';

/** Orca-native reasoning effort forwarded to the runtime. */
export type OrcaEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** Orca worktree reuse policy. */
export type WorktreeMode = 'EPHEMERAL' | 'PERSISTENT' | 'EXISTING';

// === Approval mode (dashboard approval modes) ===
/**
 * How much approval authority a dashboard run or kanban card grants.
 *
 * The REST enum is uppercase-only (`ASK` | `AUTO` | `FULL`); the live glasses
 * socket speaks its own lowercase names on a separate protocol and is never
 * represented by this type. A stored `NULL` run/card mode means `ASK`, so read
 * sites treat an absent value as ask.
 */
export type ApprovalMode = 'ASK' | 'AUTO' | 'FULL';

// === Entities ===
export interface Agent {
  id: string;
  name: string;
  description: string;
  agentType: AgentType;
  role: string;
  model: string;
  provider: string;
  /**
   * Stored core id (field name kept from the ADK era). Typed for the governed
   * cores while still accepting a stored removed value (e.g. `langchain`) so
   * the UI can render it as an explicit unsupported state.
   */
  adkProvider?: AgentCore | (string & {});
  /** Stored execution placement; absent on records predating the mode field. */
  executionMode?: ExecutionMode;
  /** Host workspace selection; absent on records predating the field. */
  workspaceMode?: WorkspaceMode;
  workspacePath?: string;
  workspaceBaseRef?: string;
  /** Orca-native routing: selected Orca agent id (null keeps the default). */
  orcaAgentId?: string | null;
  /** Orca-native routing: model id forwarded to the Orca runtime. */
  orcaModelId?: string | null;
  /** Orca-native routing: reasoning effort (low/medium/high/xhigh/max). */
  orcaEffort?: OrcaEffort | string | null;
  /** Worktree reuse policy: EPHEMERAL (default), PERSISTENT or EXISTING. */
  worktreeMode?: WorktreeMode | string | null;
  /** Optional worktree selector forwarded to the Orca runtime. */
  worktreeSelector?: string | null;
  config?: Record<string, unknown>;
  healthStatus: AgentHealthStatus;
  createdAt: string;
  skills?: string[];
  /** Optional: absent on responses from an older backend. */
  pickupEligible?: boolean;
  pickupIneligibleReasons?: string[];
  /** Null until the health reconciler has probed the runtime; absent on an older backend. */
  lastProbedAt?: string | null;
  /**
   * Who created the agent (e.g. `E2E` for test fixtures). Optional: absent on
   * an older backend, in which case the name prefix is the fallback signal.
   */
  origin?: string;
}

export interface Run {
  id: string;
  agentId: string;
  /**
   * The Aria chat conversation this run belongs to. Absent/null on older
   * backends and on detached runs (deleted-conversation ghosts or dispatched
   * children); ChatPage hides detached Aria runs from its thread list.
   */
  conversationId?: string | null;
  status: RunStatus;
  promptSeed: string;
  maxIterations: number;
  /**
   * Provider-reported token total. Null when the core does not report usage
   * (F9): the UI renders an explicit "not reported" state instead of a zero.
   */
  totalTokensUsed: number | null;
  /**
   * Whether the core reported a usable measurement: REPORTED, NOT_REPORTED or
   * NEVER_OBSERVED. The total alone cannot tell a measured zero from a silence.
   */
  usageState?: string;
  iterationCount: number;
  errorMessage: string | null;
  /** Stable failure identity and repair surface served by the backend. */
  errorCode?: string | null;
  errorSurface?: string | null;
  finalOutput: string | null;
  createdAt: string;
  completedAt: string | null;
  /** The frozen core the run was dispatched on (absent on an older backend or a run without a binding). */
  coreId?: string | null;
  /** The frozen execution mode alongside the frozen core; nullability matches coreId. */
  executionMode?: string | null;
  /** The Orca runtime session backing this run, when the runtime reported one. */
  orcaSessionId?: string | null;
  /**
   * The approval authority the run was dispatched with. Absent/null on older
   * backends and legacy rows, which the backend reads as `ASK`.
   */
  approvalMode?: ApprovalMode | null;
}

export interface GateLink {
  label: string;
  url: string;
}

export interface GateMetric {
  label: string;
  value: string;
}

/**
 * V92 structured decision-gate card payload. The backend returns camelCase keys;
 * snake_case aliases are tolerated by the queue normalizer for older payloads.
 */
export interface GateContext {
  title?: string | null;
  riskTier?: string | null;
  risk_tier?: string | null;
  summaryMarkdown?: string | null;
  summary_markdown?: string | null;
  links?: GateLink[] | null;
  metrics?: GateMetric[] | null;
  approveLabel?: string | null;
  approve_label?: string | null;
  rejectLabel?: string | null;
  reject_label?: string | null;
  approveEffect?: string | null;
  approve_effect?: string | null;
  rejectEffect?: string | null;
  reject_effect?: string | null;
}

export interface Approval {
  id: string;
  runId: string;
  toolCallId: string | null;
  status: ApprovalStatus;
  /**
   * Human-readable detail. A normalized native permission ask is carried here
   * by the backend (`Native permission request <req> from session <sid> for
   * tool <tool> (<NATIVE_TOOL|PLATFORM_MCP>)`), which is how the Review
   * surface renders the permission kind of such an ask.
   */
  reason: string;
  requestedAt: string;
  decidedAt: string | null;
  expiresAt: string | null;
  approvalType?: ApprovalType;
  content?: string;
  contentKind?: ContentKind;
  knowledgeItemId?: string;
  toolName?: string;
  arguments?: string;
  riskTier?: string;
  /**
   * The reviewed tool policy resolved from the one tool catalog at read time
   * (WORKER_READ / WORKER_WRITE / OPERATOR_ONLY / GATED). Authority is a second
   * axis beside `riskTier`, so the approval card can label an operator-only
   * action as such. Absent when the catalog does not classify the tool, and
   * absent on responses from an older backend.
   */
  toolPolicy?: string;
  // HITL ask fields (Kanban redesign): an Approval can be attached to a kanban
  // card as APPROVAL / QUESTION / REVIEW_REQUEST with rich context + answer.
  kanbanItemId?: string | null;
  askType?: 'APPROVAL' | 'QUESTION' | 'REVIEW_REQUEST';
  /**
   * Ask provenance (2026-10-05): a CLARIFICATION ask holds a run in
   * WAITING_INPUT and is answered (Answer & continue + Finalize), never
   * approved/denied. Optional: absent on responses from an older backend.
   */
  source?: 'LEGACY_GATE' | 'ACP_PERMISSION' | 'CLARIFICATION';
  contextMd?: string | null;
  optionsJson?: string | null;
  answer?: string | null;
  /**
   * V90 workflow decision-gate payload: a JSON array of workflow artifact ids
   * the gate surfaced, plus the rendered markdown context for the card.
   * Absent on every non-workflow ask and on responses from an older backend.
   */
  artifactIdsJson?: string | null;
  contextMarkdown?: string | null;
  /**
   * V92 structured decision-gate card payload (title, risk tier, summary, links,
   * metrics, action labels and effects), absent on legacy gates and non-gate asks.
   */
  gateContext?: GateContext | string | null;
}

export interface WorkspaceDiff {
  runId: string;
  hasWorkspace: boolean;
  summary: string;
  diff: string;
  truncated: boolean;
}

export interface KnowledgeItem {
  id: string;
  name: string;
  type: KnowledgeType;
  description: string;
  currentVersion: string | number | null;
  status: KnowledgeStatus;
  sensitivity: string;
  createdAt: string;
  latestVersion?: {
    id?: string;
    version?: string;
    status?: string;
    content: string | null;
    yamlContent?: string | null;
    createdAt?: string;
    approvedAt?: string | null;
  } | null;
}

export interface ToolCall {
  id: string;
  runId: string;
  toolName: string;
  arguments: string;
  result: string | null;
  status: ToolCallStatus;
  latencyMs: number;
  createdAt: string;
}

export interface SessionTrajectory {
  id: string;
  runId: string;
  turnNumber: number;
  role: string;
  content: string;
  toolCalls: string | null;
  toolCallId?: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  createdAt: string;
}

export interface KnowledgeVersion {
  id: string;
  knowledgeItemId: string;
  version: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  content: string | null;
  yamlContent?: string | null;
  createdAt: string;
  approvedAt: string | null;
}

export interface AriaMessage {
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
}

// === API DTOs ===
export interface CreateAgentRequest {
  name: string;
  description?: string;
  agentType: AgentType;
  role?: string;
  model?: string;
  provider?: string;
  /** Governed core id; omitted values are resolved by the backend admission policy. */
  adkProvider?: AgentCore;
  /** Explicit placement; omitted values are resolved to the documented default. */
  executionMode?: ExecutionMode;
  /** Host workspace selection; only meaningful with `executionMode: 'HOST'`. */
  workspaceMode?: WorkspaceMode;
  /** Admitted repository (worktree) or explicitly selected directory (direct). */
  workspacePath?: string;
  /** Optional base ref; only meaningful for a worktree. */
  workspaceBaseRef?: string;
  /** Orca-native routing selection. */
  orcaAgentId?: string;
  orcaModelId?: string;
  orcaEffort?: OrcaEffort | '';
  worktreeMode?: WorktreeMode;
  worktreeSelector?: string;
  config?: Record<string, unknown>;
}

export interface CreateRunRequest {
  agentId: string;
  promptSeed: string;
  maxIterations?: number;
  /** Omitted asks the backend for its default (`ASK` for legacy callers). */
  approvalMode?: ApprovalMode;
}

export interface DashboardSummary {
  activeAgents: number;
  healthyAgents: number;
  degradedAgents: number;
  runningRuns: number;
  /** Open human decisions: the one authoritative count, computed by the backend. */
  pendingDecisions: number;
  /** Legacy post-run REVIEW_REQUEST rows; a board review count, not a decision. */
  pendingReviews: number;
  totalTokensBurned: number;
  /**
   * How many runs reported no usable measurement. A zero token total beside a
   * non-zero count is a silence, not a measured zero.
   */
  runsWithoutUsage: number;
  /** The same silence count scoped to the current UTC day ("today" tiles). */
  runsWithoutUsageToday: number;
}

export interface AgentTelemetry {
  agentId: string;
  totalTokensToday: number;
  runCountToday: number;
}

export interface ActivityEvent {
  eventType: string;
  resourceType: string;
  resourceId: string;
  action: string;
  timestamp: string;
  conversationId?: string;
  details?: string;
}

export interface ApprovalDecision {
  approved: boolean;
  reason?: string;
}

/**
 * Response body of `POST /api/v1/approvals/{id}/decide`. The endpoint returns a
 * decision receipt rather than the updated {@link Approval}:
 * `{ approvalId, approved, status: "processed" }`. Read the Approval back from
 * `GET /api/v1/approvals/{id}` for its resulting status.
 */
export interface ApprovalDecisionReceipt {
  approvalId: string;
  approved: boolean;
  status: string;
}

export interface CreateKnowledgeRequest {
  name: string;
  type: KnowledgeType;
  description: string;
  content?: string;
  yamlContent?: string;
  sensitivity?: string;
}

export interface KnowledgeReviewRequest {
  decision: 'APPROVED' | 'REJECTED';
  reason?: string;
}

// === Kanban ===
// BLOCKED is retired in the backend enum but kept in the union until Task 14
// removes the last TaskDrawer references (removing it now breaks the build).
export type KanbanStatus =
  | 'BACKLOG' | 'TODO' | 'IN_PROGRESS' | 'DONE' | 'CANCELLED' | 'REVIEW' | 'BLOCKED';
export type KanbanPriority = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export interface KanbanItem {
  id: string;
  title: string;
  description: string | null;
  status: KanbanStatus;
  priority: KanbanPriority;
  assignee: string | null;
  labels: string | null;
  linkedRunId: string | null;
  linkedAgentId: string | null;
  /**
   * The linked run's outcome class. Enriched on the listing endpoint only
   * (COMPLETED | FAILED | ACTIVE | CANCELLED; UNKNOWN when no run is
   * resolvable); null/absent on payloads that predate the enrichment.
   */
  runOutcome?: 'COMPLETED' | 'FAILED' | 'ACTIVE' | 'CANCELLED' | 'UNKNOWN' | null;
  // HITL fields: assigned template, last pickup error, pending ask count
  // (null/absent from the API when 0).
  agentTemplateId?: string | null;
  lastError?: string | null;
  pendingAskCount?: number | null;
  /**
   * Card-level approval mode a dispatch inherits. Absent/null on older
   * backends and legacy cards, which the backend reads as `ASK`.
   */
  approvalMode?: ApprovalMode | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateKanbanItemRequest {
  title: string;
  description?: string;
  priority?: KanbanPriority;
  assignee?: string;
  labels?: string;
  linkedRunId?: string;
  linkedAgentId?: string;
  // New Task modal target column; backend defaults to TODO.
  status?: 'TODO' | 'BACKLOG';
  agentTemplateId?: string;
  /** Card-level mode a dispatch from this card inherits; omitted means `ASK`. */
  approvalMode?: ApprovalMode;
}

export interface UpdateKanbanItemRequest {
  title?: string;
  description?: string;
  priority?: KanbanPriority;
  assignee?: string;
  labels?: string;
  approvalMode?: ApprovalMode;
}

export interface TransitionKanbanRequest {
  status: KanbanStatus;
  comment?: string;
  // Request-changes payload: feedback lands in the re-run prompt.
  feedback?: string;
  // Optional template hint applied when the transition triggers a dispatch.
  agentTemplateId?: string;
}

// === Report Artifacts (Generative UI) ===
export type ReportStatus = 'GENERATED' | 'AMENDED' | 'ARCHIVED' | 'INCOMPLETE' | 'MISSING';

export interface ReportArtifact {
  id: string;
  title: string;
  sourceRunId: string | null;
  owner: string | null;
  sensitivity: string | null;
  dataScope: string | null;
  htmlPath: string | null;
  htmlUrl: string;
  version: number;
  status: ReportStatus;
  createdAt: string;
  amendedAt: string | null;
  amendmentHistory: string | null;
}

export interface AmendmentEvent {
  version: number;
  instruction: string;
  at: string;
}

export interface GenerateReportRequest {
  title: string;
  description: string;
  dataScope?: string;
  owner?: string;
  sourceRunId?: string;
  sensitivity?: string;
}

export interface AmendReportRequest {
  instruction: string;
}

// === WebSocket Events ===
export interface WsEvent {
  type: string;
  payload: Record<string, unknown>;
  timestamp: string;
}

// === Aria Notifications (Issue #58) ===
export type NotificationType =
  | 'run.completed'
  | 'run.failed'
  | 'approval.requested'
  | 'approval.expired'
  | 'knowledge.submitted'
  | 'report.generated'
  | 'reminder'
  | 'monitor'
  | 'brief'
  | 'run.batch.completed';

export interface Notification {
  id: string;
  type: NotificationType;
  title: string;
  body: string | null;
  resourceType: string | null;
  resourceId: string | null;
  jobId: string | null;
  isRead: boolean;
  createdAt: string;
}

export interface NotificationCount {
  unreadCount: number;
}

export type ScheduleType = 'ONE_SHOT' | 'RECURRING';

export type JobCategory = 'REMINDER' | 'MONITOR' | 'BRIEF';

export type JobStatus = 'ACTIVE' | 'PAUSED' | 'COMPLETED';

export type JobTargetType = 'NOTIFICATION' | 'WORKFLOW';

export interface ScheduledJob {
  id: string;
  scheduleType: ScheduleType;
  category: JobCategory;
  title: string;
  scheduleExpression: string;
  notificationTitle: string;
  notificationBody: string | null;
  targetType?: JobTargetType;
  workflowSlug?: string | null;
  workflowInputsJson?: string | null;
  nextFireAt: string | null;
  lastFiredAt: string | null;
  status: JobStatus;
  createdAt: string;
  updatedAt: string;
}

export interface CreateScheduledJobRequest {
  scheduleType: ScheduleType;
  category: JobCategory;
  title: string;
  scheduleExpression: string;
  notificationTitle: string;
  notificationBody?: string;
  targetType?: JobTargetType;
  workflowSlug?: string | null;
  workflowInputsJson?: string | null;
}

// === LLM Provider ===
export type LlmProviderType = 'OPENAI' | 'AZURE' | 'ANTHROPIC' | 'LOCAL';

export interface LlmProvider {
  id: string;
  name: string;
  type: LlmProviderType;
  baseUrl: string;
  apiKeyMasked: string;
  defaultModel: string;
  defaultMaxTokens: number;
  active: boolean;
  createdAt: string;
  updatedAt: string | null;
}

export interface CreateLlmProviderRequest {
  name: string;
  type: LlmProviderType;
  baseUrl: string;
  apiKey: string;
  defaultModel: string;
  maxTokens: number;
}

export interface LlmProviderTestResult {
  success: boolean;
  message: string;
}

// === Agent Template Presets ===
export interface AgentTemplate {
  id: string;
  label: string;
  agentType: AgentType;
  role: string;
  model: string;
  provider: string;
  /** Template core; a template from an older backend may still name a removed core. */
  adkProvider?: AgentCore | (string & {});
  description: string;
}

// === Adk Provider (Exchangeable Agent Provider) ===
export interface AdkProviderInfo {
  id: string;
  displayName: string;
  supportsTaskExecution: boolean;
  isDefault: boolean;
  /**
   * Execution modes the backend catalog declares for this core (the same
   * source of truth the admission policy validates against). Absent on a
   * backend that does not declare per-core modes yet — absent is "not
   * declared", never an invented capability.
   */
  executionModes?: ExecutionMode[];
}

export interface AdkProviderHealth {
  providerId: string;
  healthy: boolean;
}
