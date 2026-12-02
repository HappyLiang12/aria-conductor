import { describe, it, expect, vi } from 'vitest';
import {
  E2E_AGENT_TTL_MS,
  ephemeralTestData,
  seedAdkAgent,
  seedAgent,
} from '../../../e2e/fixtures';

/**
 * Test-data lifecycle (V84): every agent an E2E seeds must be recognisable as
 * ephemeral test data, otherwise housekeeping can never archive it safely.
 * These pin the create bodies the shared fixture helpers send.
 */
function stubRequest() {
  const fetch = vi.fn().mockResolvedValue({
    status: () => 201,
    json: async () => ({ id: 'agent-1', name: 'e2e-agent-1' }),
  });
  return { fetch } as unknown as { fetch: typeof fetch };
}

function postedBody(fetch: ReturnType<typeof stubRequest>['fetch']): Record<string, unknown> {
  const [, init] = (fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls[0];
  return JSON.parse((init as { data: string }).data);
}

describe('e2e fixtures declare ephemeral test data (V84)', () => {
  it('ephemeralTestData carries the E2E origin and a future expiry within the TTL', () => {
    const before = Date.now();
    const marker = ephemeralTestData();

    expect(marker.origin).toBe('E2E');
    const expiresAt = new Date(marker.expiresAt).getTime();
    expect(expiresAt).toBeGreaterThanOrEqual(before + E2E_AGENT_TTL_MS);
    expect(expiresAt).toBeLessThanOrEqual(Date.now() + E2E_AGENT_TTL_MS);
  });

  it('seedAgent sends the E2E origin and an expiry with its create body', async () => {
    const request = stubRequest();

    await seedAgent(request as never, 'e2e-agent-1');

    const body = postedBody(request.fetch);
    expect(body.name).toBe('e2e-agent-1');
    expect(body.origin).toBe('E2E');
    expect(typeof body.expiresAt).toBe('string');
    expect(new Date(body.expiresAt as string).getTime()).toBeGreaterThan(Date.now());
  });

  it('seedAdkAgent sends the E2E origin and an expiry with its create body', async () => {
    const request = stubRequest();

    await seedAdkAgent(request as never, { name: 'e2e-adk-1' });

    const body = postedBody(request.fetch);
    expect(body.origin).toBe('E2E');
    expect(new Date(body.expiresAt as string).getTime()).toBeGreaterThan(Date.now());
  });
});
