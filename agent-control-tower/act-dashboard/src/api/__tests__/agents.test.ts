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
import { listAgents, getAgent, retireAgent, applyFleetRuntime } from '../agents';

const get = client.get as Mock;
const post = client.post as Mock;
const put = client.put as Mock;

describe('agents api', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('retireAgent POSTs the retire endpoint', async () => {
    post.mockResolvedValue({ data: undefined });

    await retireAgent('a-1');

    expect(post).toHaveBeenCalledWith('/api/v1/agents/a-1/retire');
  });

  it('applyFleetRuntime PUTs the fleet runtime', async () => {
    put.mockResolvedValue({
      data: { runtime: { adkProvider: 'opencode', executionMode: 'HOST' }, updated: 0 },
    });

    await applyFleetRuntime('opencode', 'HOST');

    expect(put).toHaveBeenCalledWith('/api/v1/agents/runtime', {
      adkProvider: 'opencode',
      executionMode: 'HOST',
    });
  });

  it('inventory reads GET the agent endpoints', async () => {
    get.mockResolvedValue({ data: [] });

    await listAgents();
    await getAgent('a-1');

    expect(get).toHaveBeenCalledWith('/api/v1/agents');
    expect(get).toHaveBeenCalledWith('/api/v1/agents/a-1');
  });
});
