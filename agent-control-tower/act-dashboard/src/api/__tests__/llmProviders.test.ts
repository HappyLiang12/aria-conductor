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
  listProviders,
  createProvider,
  updateProvider,
  deleteProvider,
  testProvider,
  activateProvider,
} from '../llmProviders';
import type { CreateLlmProviderRequest } from '../../types';

const get = client.get as Mock;
const post = client.post as Mock;
const put = client.put as Mock;
const del = client.delete as Mock;

const REQUEST: CreateLlmProviderRequest = {
  name: 'prod',
  type: 'OPENAI',
  baseUrl: 'https://api.openai.com/v1',
  apiKey: 'sk-secret1234',
  defaultModel: 'gpt-4o',
  maxTokens: 4096,
};

describe('llmProviders api', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('createProvider POSTs the provider', async () => {
    post.mockResolvedValue({ data: {} });

    await createProvider(REQUEST);

    expect(post).toHaveBeenCalledWith('/api/v1/llm-providers', REQUEST);
  });

  it('updateProvider PUTs the change', async () => {
    put.mockResolvedValue({ data: {} });

    await updateProvider('p-1', { name: 'renamed' });

    expect(put).toHaveBeenCalledWith('/api/v1/llm-providers/p-1', { name: 'renamed' });
  });

  it('deleteProvider DELETEs the provider', async () => {
    del.mockResolvedValue({ data: undefined });

    await deleteProvider('p-1');

    expect(del).toHaveBeenCalledWith('/api/v1/llm-providers/p-1');
  });

  it('testProvider POSTs the test route', async () => {
    post.mockResolvedValue({ data: { success: true, message: 'ok' } });

    await testProvider('p-1');

    expect(post).toHaveBeenCalledWith('/api/v1/llm-providers/p-1/test');
  });

  it('activateProvider POSTs the activate route', async () => {
    post.mockResolvedValue({ data: {} });

    await activateProvider('p-1');

    expect(post).toHaveBeenCalledWith('/api/v1/llm-providers/p-1/activate');
  });

  it('the provider inventory read GETs the list', async () => {
    get.mockResolvedValue({ data: [] });

    await listProviders();

    expect(get).toHaveBeenCalledWith('/api/v1/llm-providers');
  });
});
