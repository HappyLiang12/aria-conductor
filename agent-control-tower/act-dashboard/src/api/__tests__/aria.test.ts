import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { streamMessage } from '../aria';
import producerSource from '../../../../act-execution/src/main/java/io/aria/conductor/execution/engine/RunSignalSseListener.java?raw';

/** Minimal SSE response double: a body whose reader yields the given chunks. */
function sseResponse(chunks: string[], onRelease?: () => void) {
  let i = 0;
  return {
    ok: true,
    body: {
      getReader: () => ({
        read: async () =>
          i < chunks.length
            ? { value: new TextEncoder().encode(chunks[i++]), done: false }
            : { value: undefined, done: true },
        releaseLock: () => onRelease?.(),
      }),
    },
  };
}

describe('aria streamMessage terminal error detail', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('a failed turn error event reaches onError as the enriched payload', async () => {
    fetchMock.mockResolvedValue(
      sseResponse([
        'event: error\ndata: {"message":"Aria streaming failed: relay dead","turnFailed":true,"runId":"r1","reason":"relay dead"}\n\n',
      ]),
    );
    const onError = vi.fn();

    await streamMessage('conv-1', 'hi', [], { onError });

    expect(onError).toHaveBeenCalledWith({
      message: 'Aria streaming failed: relay dead',
      turnFailed: true,
      runId: 'r1',
      reason: 'relay dead',
    });
  });

  it('a legacy transport error event still reaches onError as a plain message', async () => {
    fetchMock.mockResolvedValue(
      sseResponse(['event: error\ndata: {"message":"stream timed out"}\n\n']),
    );
    const onError = vi.fn();

    await streamMessage('conv-1', 'hi', [], { onError });

    expect(onError).toHaveBeenCalledWith('stream timed out');
  });

  it('a fetch rejection reaches onError instead of escaping as an unhandled rejection', async () => {
    fetchMock.mockRejectedValue(new Error('Failed to fetch'));
    const onError = vi.fn();

    await expect(streamMessage('conv-1', 'hi', [], { onError })).resolves.toBeUndefined();

    expect(onError).toHaveBeenCalledWith('Failed to fetch');
  });

  it('releases the SSE reader lock when the stream finishes', async () => {
    const releaseLock = vi.fn();
    fetchMock.mockResolvedValue(sseResponse([
      'event: done\ndata: {"runId":"r1","conversationId":"conv-1","intent":""}\n\n',
    ], releaseLock));
    const onDone = vi.fn();

    await streamMessage('conv-1', 'hi', [], { onDone });

    expect(onDone).toHaveBeenCalledTimes(1);
    expect(releaseLock).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Ordered decision signals (spec A2, Task 5's SSE contract): a parked turn
// announces its ask on the same ordered stream as the turn, so the panel can
// render a card in the conversation instead of waiting for the 600 s timeout.
// ---------------------------------------------------------------------------

describe('aria streamMessage decision signals', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('dispatches approval_required and waiting_input', async () => {
    fetchMock.mockResolvedValue(
      sseResponse([
        'event: approval_required\ndata: {"runId":"r1","approvalId":"a1","toolName":"mcp__aria-conductor__remember_fact","riskTier":"WRITE_LOCAL","toolPolicy":"WORKER_WRITE","optionsJson":"allow_once,deny","expiresAt":"2026-11-11T00:10:00Z"}\n\n',
        'event: waiting_input\ndata: {"runId":"r1","approvalId":"a2","question":"Which PR?"}\n\n',
        'event: done\ndata: {"runId":"r1","conversationId":"c1","intent":""}\n\n',
      ]),
    );
    const onApprovalRequired = vi.fn();
    const onWaitingInput = vi.fn();
    const onDone = vi.fn();

    await streamMessage('c1', 'hi', [], { onApprovalRequired, onWaitingInput, onDone });

    expect(onApprovalRequired).toHaveBeenCalledWith({
      runId: 'r1',
      approvalId: 'a1',
      toolName: 'mcp__aria-conductor__remember_fact',
      riskTier: 'WRITE_LOCAL',
      toolPolicy: 'WORKER_WRITE',
      optionsJson: 'allow_once,deny',
      expiresAt: '2026-11-11T00:10:00Z',
    });
    expect(onWaitingInput).toHaveBeenCalledWith({
      runId: 'r1',
      approvalId: 'a2',
      question: 'Which PR?',
    });
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  // The producer is `RunSignalSseListener.java:149-157`: it keys the decidable
  // id `proposalId` and also carries `runId`. These fixtures are that payload
  // verbatim, so a rename on either side fails a test instead of silently
  // emptying the id the card's decide call is addressed to.
  it('dispatches memory_proposal with the producer keys the panel merges by id', async () => {
    fetchMock.mockResolvedValue(
      sseResponse([
        'event: memory_proposal\ndata: {"runId":"r1","proposalId":"p1","subjectType":"FACT","entityId":"e1","factKey":"preferred_channel","valueText":"email","sensitivity":"INTERNAL"}\n\n',
      ]),
    );
    const onMemoryProposal = vi.fn();

    await streamMessage('c1', 'hi', [], { onMemoryProposal });

    expect(onMemoryProposal).toHaveBeenCalledWith({
      runId: 'r1',
      id: 'p1',
      subjectType: 'FACT',
      entityId: 'e1',
      factKey: 'preferred_channel',
      valueText: 'email',
      sensitivity: 'INTERNAL',
    });
  });

  it('pins the memory_proposal payload keys against the producer source', () => {
    // The fixture above is only as good as its key names: read the producer's
    // own payload block so a rename on the Java side fails here too, not just a
    // rename on this side of the wire.
    const start = producerSource.indexOf('onMemoryProposalCreated');
    expect(start).toBeGreaterThan(-1);
    const emit = producerSource.indexOf('registry.emit(runId, "memory_proposal"', start);
    expect(emit).toBeGreaterThan(start);
    const keys = [...producerSource.slice(start, emit).matchAll(/payload\.put\("([^"]+)"/g)]
      .map((match) => match[1]);
    expect(keys.sort()).toEqual([
      'entityId', 'factKey', 'proposalId', 'runId', 'sensitivity', 'subjectType', 'valueText',
    ]);
  });

  it('does not dispatch a proposal frame with no decidable id', async () => {
    // Every key except the id: a card that reached the panel with an empty id
    // could only POST its decide call to nothing, so the frame is dropped.
    fetchMock.mockResolvedValue(
      sseResponse([
        'event: memory_proposal\ndata: {"runId":"r1","subjectType":"FACT","entityId":"e1","factKey":"preferred_channel","valueText":"email","sensitivity":"INTERNAL"}\n\n',
      ]),
    );
    const onMemoryProposal = vi.fn();

    await streamMessage('c1', 'hi', [], { onMemoryProposal });

    expect(onMemoryProposal).not.toHaveBeenCalled();
  });

  it('leaves an unknown signal alone and still dispatches the known ones around it', async () => {
    fetchMock.mockResolvedValue(
      sseResponse([
        'event: run.queued\ndata: {"runId":"r1"}\n\n',
        'event: message\ndata: {"content":"still here"}\n\n',
        'event: done\ndata: {"runId":"r1","conversationId":"c1","intent":""}\n\n',
      ]),
    );
    const onMessage = vi.fn();
    const onError = vi.fn();

    await streamMessage('c1', 'hi', [], { onMessage, onError });

    // The unknown frame changes nothing and is not an error…
    expect(onError).not.toHaveBeenCalled();
    // …while the known frame on the same stream is delivered (positive control).
    expect(onMessage).toHaveBeenCalledWith('still here');
  });
});

describe('aria streamMessage tool call arguments', () => {
  // The frame contract's authority is the producer, `CoreEventTelemetry#streamSignal`
  // (act-execution/telemetry): a `tool.call` frame carries `runId`, `name`, `toolCallId`
  // and `args` — the redacted text the audit row stores. The dispatcher used to drop
  // `args`, so the activity strip could never show what a tool was called with.
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('forwards the redacted args of a tool_call frame verbatim', async () => {
    const args = '{"path":"notes.md","content":"[REDACTED]"}';
    fetchMock.mockResolvedValue(
      sseResponse([
        `event: tool_call\ndata: ${JSON.stringify({ runId: 'r1', name: 'write_file', toolCallId: 'tc-1', args })}\n\n`,
      ]),
    );
    const onToolCall = vi.fn();

    await streamMessage('c1', 'hi', [], { onToolCall });

    // Verbatim: the server redacted the values (T44); the client renders what it
    // receives and adds no redaction of its own.
    expect(onToolCall).toHaveBeenCalledWith('write_file', args, 'tc-1');
  });

  it('still delivers a frame with no args, offering no argument to render', async () => {
    // `args: null` is what the producer sends for a call with no input; a frame that
    // omits the key entirely is an older backend. Neither is an error.
    fetchMock.mockResolvedValue(
      sseResponse([
        'event: tool_call\ndata: {"runId":"r1","name":"read_file","toolCallId":null,"args":null}\n\n',
        'event: tool_call\ndata: {"runId":"r1","name":"list_runs","toolCallId":"tc-2"}\n\n',
      ]),
    );
    const onToolCall = vi.fn();

    await streamMessage('c1', 'hi', [], { onToolCall });

    expect(onToolCall).toHaveBeenCalledTimes(2);
    expect(onToolCall.mock.calls[0][0]).toBe('read_file');
    expect(onToolCall.mock.calls[0][1]).toBeUndefined();
    expect(onToolCall.mock.calls[1][0]).toBe('list_runs');
    expect(onToolCall.mock.calls[1][1]).toBeUndefined();
  });
});

describe('aria streamMessage tool call ids', () => {
  // A turn can call the same tool more than once, so the call id — not the name
  // — is what pairs a result with its call. The dispatcher used to drop
  // `toolCallId`, leaving a consumer (assistant-ui's tool-call parts) unable to
  // key the two frames together.
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('passes the toolCallId through to callers', async () => {
    const onToolCall = vi.fn();
    const onToolResult = vi.fn();
    fetchMock.mockResolvedValue(sseResponse([
      'event: tool_call\ndata: {"runId":"r1","name":"bash","toolCallId":"tc1","args":"{}"}\n\n',
      'event: tool_result\ndata: {"runId":"r1","name":"bash","toolCallId":"tc1","result":"ok","ok":true}\n\n',
      'event: done\ndata: {"runId":"r1","conversationId":"c1","intent":""}\n\n',
    ]));

    await streamMessage('c1', 'hi', [], { onToolCall, onToolResult });

    expect(onToolCall).toHaveBeenCalledWith('bash', '{}', 'tc1');
    expect(onToolResult).toHaveBeenCalledWith('bash', 'ok', true, 'tc1');
  });
});

describe('aria streamMessage tool result success flag', () => {
  // The frame contract's authority is the producer/consumer pair, not a document:
  // `CoreEventTelemetry.streamSignal` emits `tool_result` with `ok` (= !isError), and the
  // dispatcher reads it as `p.ok !== false`, so an explicit false is an error
  // while an absent field (an older backend) still renders as success.
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('passes ok through and treats an absent flag as success', async () => {
    fetchMock.mockResolvedValue(
      sseResponse([
        'event: tool_call\ndata: {"runId":"r1","name":"write_file","args":"{}","toolCallId":null}\n\n',
        'event: tool_result\ndata: {"runId":"r1","name":"write_file","result":"denied by policy","ok":false,"toolCallId":null}\n\n',
        'event: tool_result\ndata: {"runId":"r1","name":"read_file","result":"{}","toolCallId":null}\n\n',
        'event: tool_result\ndata: {"runId":"r1","name":"list_runs","result":"[]","ok":true,"toolCallId":null}\n\n',
      ]),
    );
    const onToolResult = vi.fn();

    await streamMessage('c1', 'hi', [], { onToolResult });

    expect(onToolResult).toHaveBeenNthCalledWith(1, 'write_file', 'denied by policy', false, undefined);
    // Absent `ok`: an older backend, rendered as success rather than as an error
    // the frame never claimed.
    expect(onToolResult).toHaveBeenNthCalledWith(2, 'read_file', '{}', true, undefined);
    expect(onToolResult).toHaveBeenNthCalledWith(3, 'list_runs', '[]', true, undefined);
  });
});

describe('aria streamMessage approval mode', () => {
  // Safe default: every dashboard caller declares the mode, and an absent
  // option now defaults to the server-aligned ASK (confirmation required)
  // rather than AUTO, so a caller that forgets cannot silently grant more
  // authority than the operator expects.
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('defaults an absent mode to ASK and forwards an explicit one unchanged', async () => {
    const done = 'event: done\ndata: {"runId":"r1","conversationId":"c1","intent":""}\n\n';
    fetchMock.mockResolvedValue(sseResponse([done]));

    await streamMessage('c1', 'hi', [], {});
    await streamMessage('c1', 'hi', [], {}, undefined, { approvalMode: 'FULL' });

    const bodyOf = (index: number): Record<string, unknown> =>
      JSON.parse(String((fetchMock.mock.calls[index][1] as RequestInit).body));
    expect(bodyOf(0).approvalMode).toBe('ASK');
    expect(bodyOf(1).approvalMode).toBe('FULL');
  });
});

describe('aria streamMessage attachments and pre-stream refusals', () => {
  // Attachments travel in the same JSON body as the turn; a refusal arrives
  // before the stream opens, as JSON with the reason the operator must see.
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends attachments in the request body', async () => {
    fetchMock.mockResolvedValue(sseResponse([
      'event: done\ndata: {"runId":"r1","conversationId":"c1","intent":"chat"}\n\n',
    ]));

    await streamMessage('c1', 'hi', [], {}, undefined, {
      attachments: [{ mimeType: 'image/jpeg', filename: 'p.jpg', dataBase64: 'AAEC' }],
    });

    const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body));
    expect(body.attachments).toEqual([
      { mimeType: 'image/jpeg', filename: 'p.jpg', dataBase64: 'AAEC' },
    ]);
  });

  it('reports a pre-stream rejection as status plus the JSON error', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 415,
      statusText: 'Unsupported Media Type',
      text: async () => '{"error":"Attachments must be image/jpeg, image/png or image/webp"}',
    });
    const onRejected = vi.fn();
    const onError = vi.fn();

    await streamMessage('c1', 'hi', [], { onRejected, onError });

    expect(onRejected).toHaveBeenCalledWith(415, 'Attachments must be image/jpeg, image/png or image/webp');
    expect(onError).not.toHaveBeenCalled();
  });

  it('falls back to the legacy onError string when no onRejected is supplied', async () => {
    // Callers written before `onRejected` existed must still learn the refusal:
    // without the callback the old `Stream request failed: <reason>` string is
    // the only channel left, and it must carry the server's own reason.
    fetchMock.mockResolvedValue({
      ok: false,
      status: 415,
      statusText: 'Unsupported Media Type',
      text: async () => '{"error":"Attachments must be image/jpeg, image/png or image/webp"}',
    });
    const onError = vi.fn();

    await streamMessage('c1', 'hi', [], { onError });

    expect(onError).toHaveBeenCalledTimes(1);
    const surfaced = onError.mock.calls[0][0];
    expect(typeof surfaced).toBe('string');
    expect(surfaced).toMatch(/^Stream request failed: /);
    expect(surfaced).toContain('Attachments must be image/jpeg, image/png or image/webp');
  });
});
