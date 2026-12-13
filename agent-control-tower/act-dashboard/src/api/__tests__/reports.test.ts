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
import { listReports, regenerateReport, archiveReport } from '../reports';

const get = client.get as Mock;
const post = client.post as Mock;
const del = client.delete as Mock;

describe('reports api', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('regenerateReport POSTs the regenerate route', async () => {
    post.mockResolvedValue({ data: { id: 'r-1' } });

    await regenerateReport('r-1');

    expect(post).toHaveBeenCalledWith('/api/v1/reports/r-1/regenerate', {});
  });

  it('archiveReport DELETEs the report', async () => {
    del.mockResolvedValue({ data: undefined });

    await archiveReport('r-1');

    expect(del).toHaveBeenCalledWith('/api/v1/reports/r-1');
  });

  it('the report inventory read GETs the list', async () => {
    get.mockResolvedValue({ data: [] });

    await listReports();

    expect(get).toHaveBeenCalledWith('/api/v1/reports');
  });
});
