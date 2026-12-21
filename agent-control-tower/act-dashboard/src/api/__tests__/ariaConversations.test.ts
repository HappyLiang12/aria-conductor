import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { AxiosResponse, InternalAxiosRequestConfig } from 'axios';
import client from '../client';
import {
  CLEAR_CONVERSATION_TIMEOUT_MS,
  composeSynthesis,
  deleteConversation,
  getConversationActiveRun,
  getLatestConversation,
  renameConversation,
} from '../ariaConversations';

/**
 * The conversation mutations go through the shared axios `client`, so they carry
 * the `X-Correlation-ID` the client adds and the bounded DELETE timeout. The
 * adapter below is the real axios merge (`client.defaults.adapter`), so a header
 * asserted here is the header that would leave the browser.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function installAdapter(status = 200, data: unknown = null) {
  const seen: InternalAxiosRequestConfig[] = [];
  client.defaults.adapter = async (config: InternalAxiosRequestConfig): Promise<AxiosResponse> => {
    seen.push(config);
    if (status >= 400) {
      const response = { data, status, statusText: `HTTP ${status}`, headers: {}, config };
      throw Object.assign(new Error(`Request failed with status code ${status}`), {
        config,
        response,
        request: {},
        isAxiosError: true,
      });
    }
    return { data, status, statusText: 'OK', headers: {}, config };
  };
  return seen;
}

describe('ariaConversations mutations use the shared client', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('PATCHes a conversation title through the shared client', async () => {
    const seen = installAdapter(200, {
      conversationId: 'conv 1',
      title: 'Renamed',
      lastMessageAt: null,
      runCount: 0,
    });

    await expect(renameConversation('conv 1', 'Renamed')).resolves.toEqual(
      expect.objectContaining({ title: 'Renamed' }),
    );

    expect(seen).toHaveLength(1);
    expect(String(seen[0].method).toLowerCase()).toBe('patch');
    expect(seen[0].url).toBe('/api/v1/aria/conversations/conv%201');
    expect(JSON.parse(String(seen[0].data))).toEqual({ title: 'Renamed' });
    expect(String(seen[0].headers['X-Correlation-ID'])).toMatch(UUID_RE);
  });

  it('DELETEs the conversation through the shared client', async () => {
    const seen = installAdapter(204);

    await deleteConversation('conv 1');

    expect(seen).toHaveLength(1);
    expect(String(seen[0].method).toLowerCase()).toBe('delete');
    expect(seen[0].url).toBe('/api/v1/aria/conversations/conv%201');
    expect(String(seen[0].headers['X-Correlation-ID'])).toMatch(UUID_RE);
  });

  it('POSTs the synthesize route through the shared client', async () => {
    const seen = installAdapter(200, { prompt: 'composed' });

    await expect(composeSynthesis('conv-9')).resolves.toEqual({ prompt: 'composed' });

    expect(seen).toHaveLength(1);
    expect(String(seen[0].method).toLowerCase()).toBe('post');
    expect(seen[0].url).toBe('/api/v1/aria/conversations/conv-9/synthesize');
    expect(String(seen[0].headers['X-Correlation-ID'])).toMatch(UUID_RE);
  });

  // T49 (N-T48-4). The DELETE synchronously drives RunService.cancelRun, whose
  // verified stop waits on the core, so on a slow or wedged backend it can hang.
  // The panel reports a timeout as its own outcome, so the call must actually be
  // bounded — an unbounded await would make that branch unreachable and the
  // destructive control look dead.
  it('bounds the DELETE so a hung Clear can answer, not hang the control', async () => {
    const seen = installAdapter(204);

    await deleteConversation('conv-1');

    expect(seen).toHaveLength(1);
    expect(seen[0].timeout).toBe(CLEAR_CONVERSATION_TIMEOUT_MS);
    // A bound, not zero/undefined: 0 means "no timeout" in axios.
    expect(CLEAR_CONVERSATION_TIMEOUT_MS).toBeGreaterThan(0);
    expect(CLEAR_CONVERSATION_TIMEOUT_MS).toBeLessThanOrEqual(30_000);
  });

  it('keeps treating a 404 as a successful delete (the conversation is already gone)', async () => {
    installAdapter(404, {});

    await expect(deleteConversation('conv-gone')).resolves.toBeUndefined();
  });

  it('propagates a failure so the caller can surface it, carrying the server text', async () => {
    installAdapter(500, { error: 'store unavailable' });

    const error = await deleteConversation('conv-1').catch((err: unknown) => err);

    expect(error).toMatchObject({ response: { status: 500 } });
    // The shape `apiErrorMessage` reads: the panel reports the server's wording.
    expect(
      (error as { response: { data: { error: string } } }).response.data.error,
    ).toBe('store unavailable');
  });
});

/**
 * T60 (F-O5). On the first load against a fresh database the console logged
 * `GET /api/v1/aria/conversations/latest → 404` plus `net::ERR_ABORTED` although
 * nothing was wrong: a 404 is the server's correct REST answer for "no
 * conversation exists yet", the same answer as the 204 the route sends once one
 * exists. This file already reads 404 as success for the DELETE, so the read gets
 * the same reading. Each non-throw is asserted by its resolved value; a throw's
 * absence alone is not enough.
 */
describe('getLatestConversation reads "no conversation yet" as null', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** The fields `getLatestConversation` reads off the response. */
  function response(status: number, body?: unknown) {
    return {
      status,
      ok: status >= 200 && status < 300,
      statusText: `HTTP ${status}`,
      json: async () => body,
    };
  }

  it('resolves to null on a 404, which is the fresh-database first load', async () => {
    fetchMock.mockResolvedValue(response(404, { error: 'Not Found' }));

    await expect(getLatestConversation()).resolves.toBeNull();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/aria/conversations/latest');
  });

  // Positive control for the null above: the 204 path already produced null
  // before this change, so "null" is the empty answer and not a swallowed body.
  it('still resolves to null on a 204', async () => {
    fetchMock.mockResolvedValue(response(204));

    await expect(getLatestConversation()).resolves.toBeNull();
  });

  // Positive control: a conversation that does exist still yields the summary,
  // so a blanket "always null" would fail here.
  it('resolves to the summary on a 200 with a body', async () => {
    const summary = {
      conversationId: 'conv-1',
      lastMessageAt: '2026-11-11T00:00:00Z',
      runCount: 3,
    };
    fetchMock.mockResolvedValue(response(200, summary));

    await expect(getLatestConversation()).resolves.toEqual(summary);
  });

  // Positive control: only 404 (and 204) mean "none"; a real server fault must
  // still reach the caller, which the panel turns into its history-unavailable note.
  it('still rejects on a 500', async () => {
    fetchMock.mockResolvedValue(response(500));

    await expect(getLatestConversation()).rejects.toThrow(
      'Failed to fetch latest conversation: HTTP 500',
    );
  });
});

/**
 * H1: the in-flight run and the decisions parked on it are their own read. The
 * timeline holds settled turns only, so this is what a reload uses to restore
 * the chat's working state, Stop and the pending card.
 */
describe('getConversationActiveRun reads the conversation\'s in-flight run', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function response(status: number, body?: unknown) {
    return {
      status,
      ok: status >= 200 && status < 300,
      statusText: `HTTP ${status}`,
      json: async () => body,
    };
  }

  it('resolves to null on a 204, the idle conversation', async () => {
    fetchMock.mockResolvedValue(response(204));

    await expect(getConversationActiveRun('conv 1')).resolves.toBeNull();

    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/aria/conversations/conv%201/active-run');
  });

  it('resolves to the run and its pending approvals on a 200', async () => {
    const activeRun = {
      runId: 'run-1',
      status: 'RUNNING',
      approvals: [{
        approvalId: 'ap-1',
        toolName: 'mcp__aria-conductor__recall_memory',
        riskTier: 'READ',
        expiresAt: '2026-11-11T01:00:00Z',
        optionsJson: '[]',
        source: 'ACP_PERMISSION',
        askType: 'APPROVAL',
        content: null,
        contextMd: null,
      }],
    };
    fetchMock.mockResolvedValue(response(200, activeRun));

    await expect(getConversationActiveRun('conv-1')).resolves.toEqual(activeRun);
  });

  // Only an empty answer is null; a real server fault must reach the caller so
  // the page can report it instead of silently drawing an idle chat.
  it('rejects on a 500', async () => {
    fetchMock.mockResolvedValue(response(500));

    await expect(getConversationActiveRun('conv-1')).rejects.toThrow(
      'Failed to fetch the active run: HTTP 500',
    );
  });
});
