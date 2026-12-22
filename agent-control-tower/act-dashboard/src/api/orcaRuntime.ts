import client from './client';

export interface OrcaCapabilityAgent {
  id: string;
  name?: string;
  [key: string]: unknown;
}

export interface OrcaModelOption {
  id: string;
  label: string;
}

export interface OrcaCapabilities {
  ok: boolean;
  orcaVersion?: string | null;
  runtimeState?: string | null;
  agents?: OrcaCapabilityAgent[];
  modelsByAgent?: Record<string, unknown>;
  worktrees?: unknown[];
  pairedDeviceCount?: number;
  cachedAt?: string;
  [key: string]: unknown;
}

export interface OrcaPairingRequest {
  address?: string;
  mobile?: boolean;
}

export interface OrcaPairingResponse {
  ok: boolean;
  endpoint?: string;
  scope?: string;
  url?: string | null;
  qr?: unknown;
  [key: string]: unknown;
}

export interface OrcaMonitor {
  ok: boolean;
  worktrees?: unknown;
  agents?: unknown;
  workers?: unknown;
  memory?: unknown;
  checkedAt?: string | null;
  [key: string]: unknown;
}

export interface OrcaWorktreeOption {
  value: string;
  label: string;
}

export async function getOrcaCapabilities(refresh = false): Promise<OrcaCapabilities> {
  const url = refresh
    ? '/api/v1/runtime/orca/capabilities?refresh=true'
    : '/api/v1/runtime/orca/capabilities';
  const { data } = await client.get<OrcaCapabilities>(url);
  return data;
}

export async function createOrcaPairing(
  req: OrcaPairingRequest = {},
): Promise<OrcaPairingResponse> {
  const { data } = await client.post<OrcaPairingResponse>('/api/v1/runtime/orca/pair', req);
  return data;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function unwrapResultEnvelope(value: unknown): unknown {
  let current = value;
  for (let depth = 0; depth < 3; depth += 1) {
    if (!isRecord(current)) break;
    const inner = current.result;
    if (!isRecord(inner)) break;
    current = inner;
  }
  return current;
}

function normalizeMonitorSection(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (!isRecord(value)) return value;
  if (typeof value.error === 'string' && value.error.trim() !== '') return value;
  return unwrapResultEnvelope(value);
}

export function normalizeOrcaMonitor(raw: unknown): OrcaMonitor {
  const obj: Record<string, unknown> = isRecord(raw) ? raw : {};
  const normalized: Record<string, unknown> = { ...obj, ok: obj.ok !== false };
  for (const key of ['worktrees', 'agents', 'workers', 'memory']) {
    if (key in obj) normalized[key] = normalizeMonitorSection(obj[key]);
  }
  return normalized as OrcaMonitor;
}

export async function getOrcaMonitor(): Promise<OrcaMonitor> {
  const { data } = await client.get<OrcaMonitor>('/api/v1/runtime/orca/monitor');
  return normalizeOrcaMonitor(data);
}

function firstNonEmptyString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === 'string' && value.trim() !== '') {
      return value.trim();
    }
  }
  return null;
}

/** The id of one discovered Orca agent entry. */
export function orcaAgentIdOf(entry: unknown): string | null {
  if (typeof entry === 'string') return entry.trim() || null;
  if (!entry || typeof entry !== 'object') return null;
  const obj = entry as Record<string, unknown>;
  return firstNonEmptyString(obj.id, obj.agentId, obj.name, obj.kind, obj.slug);
}

/** Human label for one discovered Orca agent entry. */
export function orcaAgentLabelOf(entry: unknown): string {
  const id = orcaAgentIdOf(entry) ?? 'Agent';
  if (entry && typeof entry === 'object') {
    const obj = entry as Record<string, unknown>;
    const name = firstNonEmptyString(obj.name, obj.displayName, obj.label);
    if (name && name !== id) {
      return `${name} (${id})`;
    }
  }
  return id;
}

function modelOptionFrom(item: unknown): OrcaModelOption | null {
  if (typeof item === 'string') {
    const id = item.trim();
    return id ? { id, label: id } : null;
  }
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const obj = item as Record<string, unknown>;
  const id = firstNonEmptyString(obj.id, obj.model, obj.modelId, obj.name, obj.slug, obj.value);
  if (!id) return null;
  const label = firstNonEmptyString(obj.label, obj.displayName, obj.name, obj.title) ?? id;
  return { id, label };
}

function collectModelOptions(raw: unknown): OrcaModelOption[] {
  const options: OrcaModelOption[] = [];
  const push = (item: unknown) => {
    const option = modelOptionFrom(item);
    if (option && !options.some((existing) => existing.id === option.id)) {
      options.push(option);
    }
  };
  if (Array.isArray(raw)) {
    raw.forEach(push);
    return options;
  }
  if (!raw || typeof raw !== 'object') return options;
  const obj = raw as Record<string, unknown>;
  const nested = obj.models ?? obj.available ?? obj.items ?? obj.data;
  if (Array.isArray(nested)) {
    nested.forEach(push);
    return options;
  }
  for (const [key, value] of Object.entries(obj)) {
    const option = modelOptionFrom(value && typeof value === 'object'
      ? { id: key, ...(value as Record<string, unknown>) }
      : key);
    if (option && !options.some((existing) => existing.id === option.id)) {
      options.push(option);
    }
  }
  return options;
}

/** Native Orca models discovered for one Orca CLI agent id. */
export function orcaModelsFor(
  capabilities: OrcaCapabilities | undefined | null,
  agentId: string,
): OrcaModelOption[] {
  const map = capabilities?.modelsByAgent;
  if (!map || typeof map !== 'object' || !agentId) return [];
  return collectModelOptions((map as Record<string, unknown>)[agentId]);
}

/** Worktree selectors discovered by the Orca CLI, as select options. */
export function orcaWorktreeOptions(
  capabilities: OrcaCapabilities | undefined | null,
): OrcaWorktreeOption[] {
  const raw = capabilities?.worktrees;
  if (!Array.isArray(raw)) return [];
  const options: OrcaWorktreeOption[] = [];
  for (const item of raw) {
    let value: string | null = null;
    let label: string | null = null;
    if (typeof item === 'string') {
      value = item.trim() || null;
      label = value;
    } else if (item && typeof item === 'object') {
      const obj = item as Record<string, unknown>;
      const id = firstNonEmptyString(obj.id, obj.name, obj.selector);
      const path = firstNonEmptyString(obj.path, obj.directory);
      value = id ?? path;
      label = path && id ? `${path} (${id})` : (path ?? id);
    }
    if (value && label && !options.some((existing) => existing.value === value)) {
      options.push({ value, label });
    }
  }
  return options;
}
