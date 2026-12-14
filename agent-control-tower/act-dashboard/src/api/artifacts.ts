import client from './client';
import type { WorkflowArtifact } from './dynamicWorkflows';

const BASE = '/api/v1/artifacts';

export async function getArtifact(id: string): Promise<WorkflowArtifact> {
  const { data } = await client.get<WorkflowArtifact>(`${BASE}/${id}`);
  return data;
}

/**
 * The streaming endpoint for an artifact's bytes. `GET /{id}/content` supports a
 * single HTTP Range request, which is what lets `<video>` seek and `<img>` load
 * file-backed bytes without buffering the whole artifact first.
 */
export function artifactContentUrl(id: string): string {
  return `${BASE}/${id}/content`;
}
