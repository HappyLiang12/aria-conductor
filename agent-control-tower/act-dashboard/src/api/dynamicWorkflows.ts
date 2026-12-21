import client from './client';

export type WorkflowCategory = 'PA' | 'FACTORY' | 'DEV' | 'HOMELAB' | 'CUSTOM';
export type WorkflowDefinitionStatus = 'DRAFT' | 'ACTIVE' | 'ARCHIVED';
export type WorkflowCreatedBy = 'USER' | 'ARIA';

/** One immutable YAML revision, as `GET /api/v1/workflows/definitions` returns it. */
export interface WorkflowDefinition {
  id: string;
  slug: string;
  version: number;
  status: WorkflowDefinitionStatus;
  name: string;
  description: string | null;
  category: WorkflowCategory;
  inputsSchemaJson: string | null;
  definitionYaml: string;
  createdBy: WorkflowCreatedBy;
  createdAt: string;
  updatedAt: string;
}

/** One declared input parameter, serialized into `inputsSchemaJson` by the engine. */
export interface WorkflowInputParam {
  name: string;
  type: string | null;
  required: boolean | null;
  default: string | null;
  description: string | null;
  options: string[] | null;
}

export interface CreateWorkflowDefinitionRequest {
  slug: string;
  name: string;
  description?: string;
  category: WorkflowCategory;
  yaml: string;
  createdBy?: WorkflowCreatedBy;
}

export interface UpdateWorkflowDefinitionRequest {
  name?: string;
  description?: string;
  category?: WorkflowCategory;
  yaml?: string;
}

export interface WorkflowValidationResult {
  valid: boolean;
  errors: string[];
}

/** Execution status strings the engine stores; the API filters case-insensitively. */
export type WorkflowRunStatus =
  | 'RUNNING'
  | 'WAITING_DECISION'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED';

export type WorkflowNodeStatus =
  | 'PENDING'
  | 'RUNNING'
  | 'WAITING_DECISION'
  | 'COMPLETED'
  | 'FAILED'
  | 'SKIPPED'
  | 'CANCELLED';

export interface WorkflowRun {
  id: string;
  definitionId: string;
  definitionSlug: string;
  definitionVersion: number;
  title: string;
  status: string;
  inputsJson: string | null;
  contextJson: string | null;
  activeNodeIdsJson: string | null;
  parentRunId: string | null;
  resumedFromNodeId: string | null;
  failureBriefJson: string | null;
  triggeredBy: string;
  parentNodeRunId: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface WorkflowNodeRun {
  id: string;
  workflowRunId: string;
  nodeId: string;
  kind: string;
  attempt: number;
  status: string;
  agentRunId: string | null;
  approvalId: string | null;
  inputsSnapshotJson: string | null;
  outputJson: string | null;
  checkpointStateJson: string | null;
  durationMs: number | null;
  tokenUsageJson: string | null;
  errorCode: string | null;
  errorSummary: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

export type ArtifactKind =
  | 'HTML'
  | 'REPORT'
  | 'JSON'
  | 'TEXT'
  | 'LINK'
  | 'IMAGE'
  | 'VIDEO'
  | 'FILE';

export interface WorkflowArtifact {
  id: string;
  workflowRunId: string | null;
  nodeRunId: string | null;
  name: string;
  kind: string;
  mimeType: string | null;
  storageUri: string;
  inlineContent: string | null;
  sizeBytes: number | null;
  metadataJson: string | null;
  createdAt: string;
}

export interface WorkflowEvent {
  id: string;
  workflowRunId: string;
  nodeRunId: string | null;
  eventType: string;
  actor: string;
  payloadJson: string | null;
  createdAt: string;
}

/** High-signal failure card the engine serializes into `failure_brief_json`. */
export interface WorkflowFailureBrief {
  failedNodeId?: string;
  errorCode?: string;
  errorSummary?: string;
  lastArtifactIds?: string[];
  suggestedActions?: string[];
}

/** `GET /api/v1/workflows/runs/{id}` — run plus its nodes, artifacts, audit log and brief. */
export interface WorkflowRunDetail {
  run: WorkflowRun;
  nodeRuns: WorkflowNodeRun[];
  artifacts: WorkflowArtifact[];
  events: WorkflowEvent[];
  /** The engine returns `{}` (never null) when a run has no failure brief. */
  failureBrief: WorkflowFailureBrief;
}

export interface StartWorkflowRunRequest {
  definitionId?: string;
  slug?: string;
  inputs?: Record<string, unknown>;
  triggeredBy?: string;
  title?: string;
}

const DEFINITIONS = '/api/v1/workflows/definitions';
const RUNS = '/api/v1/workflows/runs';

export async function listDefinitions(
  category?: WorkflowCategory | 'ALL',
  status?: WorkflowDefinitionStatus | 'ALL',
): Promise<WorkflowDefinition[]> {
  const { data } = await client.get<WorkflowDefinition[]>(DEFINITIONS, {
    params: {
      category: category && category !== 'ALL' ? category : undefined,
      status: status && status !== 'ALL' ? status : undefined,
    },
  });
  return data;
}

export async function getDefinition(id: string): Promise<WorkflowDefinition> {
  const { data } = await client.get<WorkflowDefinition>(`${DEFINITIONS}/${id}`);
  return data;
}

export async function createDefinition(
  payload: CreateWorkflowDefinitionRequest,
): Promise<WorkflowDefinition> {
  const { data } = await client.post<WorkflowDefinition>(DEFINITIONS, payload);
  return data;
}

export async function updateDefinition(
  id: string,
  payload: UpdateWorkflowDefinitionRequest,
): Promise<WorkflowDefinition> {
  const { data } = await client.put<WorkflowDefinition>(`${DEFINITIONS}/${id}`, payload);
  return data;
}

export async function deleteDefinition(id: string, force = false): Promise<void> {
  await client.delete(`${DEFINITIONS}/${id}`, force ? { params: { force: true } } : undefined);
}

export async function validateYaml(yaml: string): Promise<WorkflowValidationResult> {
  const { data } = await client.post<WorkflowValidationResult>(`${DEFINITIONS}/validate-yaml`, {
    yaml,
  });
  return data;
}

export async function validateDefinition(id: string): Promise<WorkflowValidationResult> {
  const { data } = await client.post<WorkflowValidationResult>(`${DEFINITIONS}/${id}/validate`);
  return data;
}

export async function publishDefinition(id: string): Promise<WorkflowDefinition> {
  const { data } = await client.post<WorkflowDefinition>(`${DEFINITIONS}/${id}/publish`);
  return data;
}

export async function archiveDefinition(id: string): Promise<WorkflowDefinition> {
  const { data } = await client.post<WorkflowDefinition>(`${DEFINITIONS}/${id}/archive`);
  return data;
}

export async function listRuns(
  status?: WorkflowRunStatus | 'ALL',
  definitionId?: string,
): Promise<WorkflowRun[]> {
  const { data } = await client.get<WorkflowRun[]>(RUNS, {
    params: {
      status: status && status !== 'ALL' ? status : undefined,
      definitionId: definitionId || undefined,
    },
  });
  return data;
}

export async function startRun(payload: StartWorkflowRunRequest): Promise<WorkflowRun> {
  const { data } = await client.post<WorkflowRun>(RUNS, payload);
  return data;
}

export async function getRunDetail(id: string): Promise<WorkflowRunDetail> {
  const { data } = await client.get<WorkflowRunDetail>(`${RUNS}/${id}`);
  return data;
}

export async function resumeNode(runId: string, nodeId: string): Promise<WorkflowRun> {
  const { data } = await client.post<WorkflowRun>(`${RUNS}/${runId}/resume`, { nodeId });
  return data;
}

export async function replayFromStage(
  runId: string,
  fromNodeId: string,
  inputOverrides?: Record<string, unknown>,
): Promise<WorkflowRun> {
  const { data } = await client.post<WorkflowRun>(`${RUNS}/${runId}/replay`, {
    fromNodeId,
    inputs: inputOverrides,
  });
  return data;
}

export async function cancelRun(runId: string): Promise<WorkflowRun> {
  const { data } = await client.post<WorkflowRun>(`${RUNS}/${runId}/cancel`);
  return data;
}

/** Parses `inputsSchemaJson` defensively: a malformed column renders as no inputs. */
export function parseInputParams(inputsSchemaJson: string | null): WorkflowInputParam[] {
  if (!inputsSchemaJson || !inputsSchemaJson.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(inputsSchemaJson);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((entry): WorkflowInputParam[] => {
      if (!entry || typeof entry !== 'object') return [];
      const param = entry as Record<string, unknown>;
      if (typeof param.name !== 'string' || !param.name.trim()) return [];
      return [{
        name: param.name,
        type: typeof param.type === 'string' ? param.type : null,
        required: typeof param.required === 'boolean' ? param.required : null,
        default: param.default == null ? null : String(param.default),
        description: typeof param.description === 'string' ? param.description : null,
        options: Array.isArray(param.options)
          ? param.options.map((option) => String(option))
          : null,
      }];
    });
  } catch {
    return [];
  }
}

/** Latest attempt per node; the append-only ledger keeps every attempt. */
export function latestNodeRuns(nodeRuns: WorkflowNodeRun[]): Map<string, WorkflowNodeRun> {
  const latest = new Map<string, WorkflowNodeRun>();
  for (const nodeRun of nodeRuns) {
    const current = latest.get(nodeRun.nodeId);
    if (!current || nodeRun.attempt >= current.attempt) {
      latest.set(nodeRun.nodeId, nodeRun);
    }
  }
  return latest;
}

/** `activeNodeIdsJson` rides on the run row as a JSON array string. */
export function parseActiveNodeIds(activeNodeIdsJson: string | null): string[] {
  if (!activeNodeIdsJson || !activeNodeIdsJson.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(activeNodeIdsJson);
    return Array.isArray(parsed) ? parsed.map((id) => String(id)) : [];
  } catch {
    return [];
  }
}
