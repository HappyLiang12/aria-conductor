import client from './client';

export type RemoteMcpTransport = 'STREAMABLE_HTTP' | 'SSE';
export type RemoteMcpHealth = 'UNKNOWN' | 'UP' | 'DOWN';

/** Registry row of a remote MCP server reachable over Streamable HTTP/SSE. */
export interface RemoteMcpServer {
  id: string;
  name: string;
  endpointUrl: string;
  transport: RemoteMcpTransport;
  authHeaderName: string | null;
  authSecretEncrypted: string | null;
  enabled: boolean;
  healthStatus: RemoteMcpHealth;
  discoveredToolsJson: string | null;
  lastCheckedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Create/update payload; on update a blank/null field leaves the stored value. */
export interface RemoteMcpServerCommand {
  name?: string;
  endpointUrl?: string;
  transport?: RemoteMcpTransport;
  authHeaderName?: string;
  authSecret?: string;
  enabled?: boolean;
}

/** One tool advertised by a remote server's `tools/list`. */
export interface RemoteMcpTool {
  name: string;
  description: string | null;
  inputSchema: unknown;
}

export interface RemoteMcpHealthCheckResult {
  healthy: boolean;
  error: string | null;
  tools: RemoteMcpTool[];
}

const BASE = '/api/v1/mcp-servers';

export async function listMcpServers(): Promise<RemoteMcpServer[]> {
  const { data } = await client.get<RemoteMcpServer[]>(BASE);
  return data;
}

export async function createMcpServer(
  payload: RemoteMcpServerCommand,
): Promise<RemoteMcpServer> {
  const { data } = await client.post<RemoteMcpServer>(BASE, payload);
  return data;
}

export async function updateMcpServer(
  id: string,
  payload: RemoteMcpServerCommand,
): Promise<RemoteMcpServer> {
  const { data } = await client.put<RemoteMcpServer>(`${BASE}/${id}`, payload);
  return data;
}

export async function deleteMcpServer(id: string): Promise<void> {
  await client.delete(`${BASE}/${id}`);
}

export async function healthCheckMcpServer(id: string): Promise<RemoteMcpHealthCheckResult> {
  const { data } = await client.post<RemoteMcpHealthCheckResult>(`${BASE}/${id}/health-check`);
  return data;
}

export async function listMcpServerTools(id: string): Promise<RemoteMcpTool[]> {
  const { data } = await client.get<RemoteMcpTool[]>(`${BASE}/${id}/tools`);
  return data;
}
