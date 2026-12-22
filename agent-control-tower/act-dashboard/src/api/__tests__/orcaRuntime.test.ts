import { describe, it, expect, beforeEach, vi, type Mock } from 'vitest';

vi.mock('../client', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));

import client from '../client';
import {
  createOrcaPairing,
  getOrcaCapabilities,
  getOrcaMonitor,
  orcaAgentIdOf,
  orcaAgentLabelOf,
  orcaModelsFor,
  orcaWorktreeOptions,
} from '../orcaRuntime';

const get = client.get as Mock;
const post = client.post as Mock;

describe('orcaRuntime api', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('getOrcaCapabilities GETs the capabilities endpoint and optional refresh flag', async () => {
    const payload = { ok: true, orcaVersion: '1.4.318', agents: [] };
    get.mockResolvedValue({ data: payload });

    await expect(getOrcaCapabilities()).resolves.toEqual(payload);
    expect(get).toHaveBeenCalledWith('/api/v1/runtime/orca/capabilities');

    await getOrcaCapabilities(true);
    expect(get).toHaveBeenCalledWith('/api/v1/runtime/orca/capabilities?refresh=true');
  });

  it('createOrcaPairing POSTs the pairing request body', async () => {
    const payload = { ok: true, endpoint: 'h:19478', scope: 'mobile', url: 'orca://pair/x' };
    post.mockResolvedValue({ data: payload });

    await expect(createOrcaPairing({ address: '100.122.154.65', mobile: true })).resolves.toEqual(payload);
    expect(post).toHaveBeenCalledWith('/api/v1/runtime/orca/pair', {
      address: '100.122.154.65',
      mobile: true,
    });

    await createOrcaPairing();
    expect(post).toHaveBeenLastCalledWith('/api/v1/runtime/orca/pair', {});
  });

  it('getOrcaMonitor GETs the monitor endpoint', async () => {
    const payload = { ok: true, worktrees: null, agents: null, workers: null, memory: null };
    get.mockResolvedValue({ data: payload });

    await expect(getOrcaMonitor()).resolves.toEqual(payload);
    expect(get).toHaveBeenCalledWith('/api/v1/runtime/orca/monitor');
  });

  it('getOrcaMonitor unwraps result envelopes from monitor subcommands', async () => {
    const memory = {
      app: {
        main: { cpu: 0, memory: 0 },
        renderer: { cpu: 0, memory: 0 },
        other: { cpu: 0, memory: 83206144 },
        cpu: 0,
        memory: 83206144,
        history: [],
      },
    };
    get.mockResolvedValue({
      data: {
        ok: true,
        worktrees: { ok: true, result: { worktrees: [{ id: 'wt-1' }] } },
        agents: { ok: true, result: { agents: [] } },
        workers: { ok: true, result: { workers: [{ id: 'w-1' }] } },
        memory: { ok: true, result: memory },
        checkedAt: '2026-12-22T10:00:00Z',
      },
    });

    await expect(getOrcaMonitor()).resolves.toMatchObject({
      ok: true,
      worktrees: { worktrees: [{ id: 'wt-1' }] },
      agents: { agents: [] },
      workers: { workers: [{ id: 'w-1' }] },
      memory,
    });
  });
});

describe('orcaRuntime payload helpers', () => {
  it('normalizes discovered agent entries', () => {
    expect(orcaAgentIdOf({ id: 'opencode', name: 'OpenCode' })).toBe('opencode');
    expect(orcaAgentIdOf('qoder')).toBe('qoder');
    expect(orcaAgentLabelOf({ id: 'opencode', name: 'OpenCode' })).toBe('OpenCode (opencode)');
    expect(orcaAgentLabelOf({ id: 'opencode' })).toBe('opencode');
  });

  it('collects native models from arrays, nested lists and maps', () => {
    const capabilities = {
      ok: true,
      modelsByAgent: {
        opencode: [{ id: 'oc-model-1', label: 'OpenCode Model' }],
        qoder: { models: [{ id: 'qoder-efficient' }] },
        mapped: { 'custom-model': { label: 'Custom' } },
      },
    };

    expect(orcaModelsFor(capabilities, 'opencode')).toEqual([
      { id: 'oc-model-1', label: 'OpenCode Model' },
    ]);
    expect(orcaModelsFor(capabilities, 'qoder')).toEqual([
      { id: 'qoder-efficient', label: 'qoder-efficient' },
    ]);
    expect(orcaModelsFor(capabilities, 'mapped')).toEqual([
      { id: 'custom-model', label: 'Custom' },
    ]);
    expect(orcaModelsFor(capabilities, 'missing')).toEqual([]);
    expect(orcaModelsFor(undefined, 'opencode')).toEqual([]);
  });

  it('maps discovered worktrees to select options', () => {
    expect(orcaWorktreeOptions({
      ok: true,
      worktrees: [{ id: 'wt-1', path: '/orca-workspaces/aria-main' }, { path: '/only/path' }],
    })).toEqual([
      { value: 'wt-1', label: '/orca-workspaces/aria-main (wt-1)' },
      { value: '/only/path', label: '/only/path' },
    ]);
    expect(orcaWorktreeOptions(undefined)).toEqual([]);
  });
});
