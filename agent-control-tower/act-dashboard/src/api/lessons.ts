import client from './client';

/**
 * Decision lessons (`DecisionLessonController`, `/api/v1/lessons`).
 *
 * A decided workflow gate becomes a CANDIDATE lesson; verifying it promotes the
 * rule into governed memory and marks it VERIFIED. The engine has no separate
 * PROMOTED status — a promoted lesson is the VERIFIED lesson whose
 * `memoryFactId` links it into memory. Fields mirror `DecisionLesson` exactly.
 */
export type DecisionLessonStatus = 'CANDIDATE' | 'VERIFIED' | 'DISMISSED';

/** `io.aria.conductor.common.model.DecisionLesson`. */
export interface DecisionLesson {
  id: string;
  decisionId: string | null;
  workflowRunId: string | null;
  domain: string;
  userDecision: string;
  userComment: string | null;
  ruleSummary: string;
  evidenceJson: string | null;
  status: string;
  hitCount: number;
  memoryFactId: string | null;
  knowledgeItemId: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

/** `GET /api/v1/lessons?domain=&status=` — absent filters send no param. */
export async function listLessons(
  domain?: string,
  status?: string,
): Promise<DecisionLesson[]> {
  const params: Record<string, string> = {};
  if (domain && domain.trim()) params.domain = domain.trim();
  if (status && status.trim()) params.status = status.trim();
  const { data } = await client.get<DecisionLesson[]>('/api/v1/lessons', { params });
  return data;
}

/** `POST /api/v1/lessons/{id}/verify` — verifies and promotes into memory. */
export async function verifyLesson(id: string): Promise<DecisionLesson> {
  const { data } = await client.post<DecisionLesson>(`/api/v1/lessons/${id}/verify`);
  return data;
}

/** `POST /api/v1/lessons/{id}/dismiss`. */
export async function dismissLesson(id: string): Promise<DecisionLesson> {
  const { data } = await client.post<DecisionLesson>(`/api/v1/lessons/${id}/dismiss`);
  return data;
}
