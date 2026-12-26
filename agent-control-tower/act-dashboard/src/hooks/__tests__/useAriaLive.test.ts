import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useAriaLive, LIVE_PROTOCOL } from '../useAriaLive';
import type { ApprovalMode } from '../../types';

/**
 * A minimal in-memory WebSocket: the hook drives the handshake and the
 * mid-session frames through this, and the test plays the server by emitting
 * messages. No network, no timers beyond the hook's own.
 */
class MockWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: MockWebSocket[] = [];

  url: string;
  protocols: string | string[] | undefined;
  readyState = MockWebSocket.CONNECTING;
  binaryType = 'blob';
  sent: Array<string | ArrayBuffer> = [];

  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;

  constructor(url: string, protocols?: string | string[]) {
    this.url = url;
    this.protocols = protocols;
    MockWebSocket.instances.push(this);
  }

  send(data: string | ArrayBuffer): void {
    this.sent.push(data);
  }

  close(code = 1000, reason = ''): void {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.({ code, reason });
  }

  open(): void {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.({});
  }

  emit(message: Record<string, unknown>): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }

  frames(): Array<Record<string, unknown>> {
    return this.sent
      .filter((entry): entry is string => typeof entry === 'string')
      .map((entry) => JSON.parse(entry) as Record<string, unknown>);
  }
}

function setup(initialMode: ApprovalMode = 'AUTO') {
  const view = renderHook(
    ({ mode }: { mode: ApprovalMode }) =>
      useAriaLive({ conversationId: 'conv-live-1', approvalMode: mode }),
    { initialProps: { mode: initialMode } },
  );
  act(() => view.result.current.connect());
  const socket = MockWebSocket.instances[MockWebSocket.instances.length - 1];
  act(() => socket.open());
  return { ...view, socket };
}

beforeEach(() => {
  MockWebSocket.instances = [];
  vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useAriaLive', () => {
  it('opens the live socket with the aria-live.v1 subprotocol', () => {
    const { socket } = setup();
    expect(socket.url).toMatch(/\/api\/v1\/aria\/live$/);
    expect(socket.protocols).toEqual([LIVE_PROTOCOL]);
  });

  it('sends the web hello the server contracts for', () => {
    const { socket } = setup('AUTO');
    const [hello] = socket.frames();
    expect(hello).toMatchObject({
      type: 'hello',
      v: 1,
      client: 'web',
      conversationId: 'conv-live-1',
      approvalMode: 'AUTO',
      ar: false,
      arCommit: true,
      audio: { inRate: 16000, outRate: 24000, format: 'pcm16le', channels: 1 },
    });
  });

  it('enters ready on the server ready frame', () => {
    const { result, socket } = setup();
    expect(result.current.status).toBe('connecting');
    act(() => socket.emit({ type: 'ready', v: 1, sessionId: 's1' }));
    expect(result.current.status).toBe('ready');
  });

  it('syncs a mid-session approval mode change', () => {
    const { rerender, socket } = setup('AUTO');
    act(() => socket.emit({ type: 'ready', v: 1 }));

    act(() => rerender({ mode: 'ASK' }));

    const frames = socket.frames();
    expect(frames[frames.length - 1]).toEqual({ type: 'approvalMode', mode: 'ASK' });
  });

  it('syncs a vision toggle as a versioned ar frame', async () => {
    const track = { stop: vi.fn() };
    const stream = { getTracks: () => [track] } as unknown as MediaStream;
    vi.stubGlobal('navigator', {
      ...globalThis.navigator,
      mediaDevices: { getUserMedia: vi.fn().mockResolvedValue(stream) },
    });

    const { result, socket } = setup();
    act(() => socket.emit({ type: 'ready', v: 1 }));

    await act(async () => {
      await result.current.startCamera();
    });
    expect(result.current.videoSource).toBe('camera');
    let frames = socket.frames();
    expect(frames[frames.length - 1]).toEqual({ type: 'ar', v: 1, on: true });

    act(() => result.current.stopVideo());
    expect(result.current.videoSource).toBe('none');
    frames = socket.frames();
    expect(frames[frames.length - 1]).toEqual({ type: 'ar', v: 1, on: false });
  });

  it('applies an ar_render and empties the overlay on clear', () => {
    const { result, socket } = setup();
    act(() =>
      socket.emit({
        type: 'ar_render',
        v: 1,
        renderId: 'render-1',
        render: {
          primitive: 'highlight',
          target: { label: '5mm hex key', bbox: [0.4, 0.2, 0.2, 0.15] },
          text: '5mm hex key',
          ttlMs: 8000,
          coord: 'normalized',
        },
      }),
    );
    expect(result.current.arPrimitives).toHaveLength(1);
    expect(result.current.arPrimitives[0]).toMatchObject({
      renderId: 'render-1',
      primitive: 'highlight',
    });

    act(() => socket.emit({ type: 'ar_render', v: 1, renderId: 'render-2', render: { primitive: 'clear' } }));
    expect(result.current.arPrimitives).toEqual([]);
  });

  it('records final transcripts only', () => {
    const { result, socket } = setup();
    act(() => socket.emit({ type: 'input_transcript', text: 'where is it', final: false }));
    act(() => socket.emit({ type: 'input_transcript', text: 'where is it', final: true }));
    act(() => socket.emit({ type: 'output_transcript', text: 'on the desk', final: true }));
    expect(result.current.transcript).toEqual([
      { role: 'user', text: 'where is it' },
      { role: 'assistant', text: 'on the desk' },
    ]);
  });

  it('closes the socket cleanly on unmount', () => {
    const { socket, unmount } = setup();
    const close = vi.spyOn(socket, 'close');
    unmount();
    expect(close).toHaveBeenCalledWith(1000, 'client hangup');
  });

  it('stops a video stream that resolves after unmount instead of leaking tracks', async () => {
    const track = { stop: vi.fn() };
    let resolveStream!: (stream: MediaStream) => void;
    vi.stubGlobal('navigator', {
      ...globalThis.navigator,
      mediaDevices: {
        getUserMedia: vi.fn(() => new Promise<MediaStream>((resolve) => { resolveStream = resolve; })),
      },
    });
    const view = renderHook(() => useAriaLive({ conversationId: 'conv-live-1', approvalMode: 'AUTO' }));
    let pending!: Promise<void>;
    act(() => {
      pending = view.result.current.startCamera();
    });
    view.unmount();

    resolveStream({ getTracks: () => [track] } as unknown as MediaStream);
    await act(async () => { await pending; });

    expect(track.stop).toHaveBeenCalledTimes(1);
  });
});
