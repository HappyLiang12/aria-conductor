import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { StrictMode } from 'react';
import { renderHook, act } from '@testing-library/react';
import { useWebSocket } from '../useWebSocket';

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  url: string;
  readyState = FakeWebSocket.CONNECTING;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.();
  }
}

function frame(command: string, headers: Record<string, string> = {}, body = ''): string {
  let f = command + '\n';
  for (const [k, v] of Object.entries(headers)) f += `${k}:${v}\n`;
  return f + '\n' + body + '\0';
}

function lastSocket(): FakeWebSocket {
  return FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
}

/** Open the socket and complete the STOMP handshake. */
function handshake(ws: FakeWebSocket) {
  act(() => {
    ws.readyState = FakeWebSocket.OPEN;
    ws.onopen?.();
    ws.onmessage?.({ data: frame('CONNECTED', { version: '1.2' }) });
  });
}

describe('useWebSocket', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    vi.stubGlobal('WebSocket', FakeWebSocket);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('opens a socket to the given URL and sends a STOMP CONNECT frame on open', () => {
    renderHook(() => useWebSocket('ws://test-host/ws/events'));
    expect(FakeWebSocket.instances).toHaveLength(1);
    const ws = lastSocket();
    expect(ws.url).toBe('ws://test-host/ws/events');

    act(() => {
      ws.readyState = FakeWebSocket.OPEN;
      ws.onopen?.();
    });
    expect(ws.sent).toHaveLength(1);
    expect(ws.sent[0]).toBe(`CONNECT\naccept-version:1.2\nhost:${window.location.host}\n\n\0`);
  });

  it('derives the default URL from window.location', () => {
    renderHook(() => useWebSocket());
    const { protocol, host } = window.location;
    const wsProto = protocol === 'https:' ? 'wss:' : 'ws:';
    expect(lastSocket().url).toBe(`${wsProto}//${host}/ws/events`);
  });

  it('marks connected and subscribes to /topic/events after CONNECTED frame', () => {
    const { result } = renderHook(() => useWebSocket('ws://t/ws'));
    const ws = lastSocket();
    expect(result.current.isConnected).toBe(false);

    handshake(ws);

    expect(result.current.isConnected).toBe(true);
    expect(ws.sent[1]).toBe('SUBSCRIBE\nid:sub-0\ndestination:/topic/events\n\n\0');
  });

  it('parses MESSAGE frames into lastMessage', () => {
    const { result } = renderHook(() => useWebSocket('ws://t/ws'));
    const ws = lastSocket();
    handshake(ws);

    const event = { type: 'run.started', payload: { runId: 'r-1' }, timestamp: '2026-01-01T00:00:00Z' };
    act(() => {
      ws.onmessage?.({
        data: frame('MESSAGE', { destination: '/topic/events' }, JSON.stringify(event)),
      });
    });
    expect(result.current.lastMessage).toEqual(event);
  });

  // Regression: the backend WsBroadcastEvent serializes its map as `data`,
  // while the frontend WsEvent contract reads `payload`. Without mapping,
  // payload-dependent UI (toast status labels, notification titles) silently
  // degraded.
  it('maps backend `data` field onto payload', () => {
    const { result } = renderHook(() => useWebSocket('ws://t/ws'));
    const ws = lastSocket();
    handshake(ws);

    act(() => {
      ws.onmessage?.({
        data: frame(
          'MESSAGE',
          { destination: '/topic/events' },
          JSON.stringify({ type: 'run.completed', data: { status: 'FAILED', runId: 'r-9' }, timestamp: 't' }),
        ),
      });
    });
    expect(result.current.lastMessage?.payload).toEqual({ status: 'FAILED', runId: 'r-9' });
  });

  it('ignores MESSAGE frames with malformed JSON bodies', () => {
    const { result } = renderHook(() => useWebSocket('ws://t/ws'));
    const ws = lastSocket();
    handshake(ws);

    act(() => {
      ws.onmessage?.({ data: frame('MESSAGE', {}, '{broken json') });
    });
    expect(result.current.lastMessage).toBeNull();
    expect(result.current.isConnected).toBe(true);
  });

  it('send() wraps payload in a STOMP SEND frame only when the socket is open', () => {
    const { result } = renderHook(() => useWebSocket('ws://t/ws'));
    const ws = lastSocket();

    // not open yet — nothing is sent
    act(() => {
      result.current.send('ignored');
    });
    expect(ws.sent).toHaveLength(0);

    handshake(ws);
    act(() => {
      result.current.send('hello');
    });
    expect(ws.sent[2]).toBe('SEND\ndestination:/app/events\n\nhello\0');
  });

  it('reconnects with exponential backoff after the socket closes', () => {
    const { result } = renderHook(() => useWebSocket('ws://t/ws'));
    const first = lastSocket();
    handshake(first);
    expect(result.current.isConnected).toBe(true);

    // server drops the connection → first delay is 1000ms
    act(() => {
      first.close();
    });
    expect(result.current.isConnected).toBe(false);
    expect(FakeWebSocket.instances).toHaveLength(1);

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(FakeWebSocket.instances).toHaveLength(2);

    // second drop → delay doubles to 2000ms
    act(() => {
      lastSocket().close();
    });
    act(() => {
      vi.advanceTimersByTime(1999);
    });
    expect(FakeWebSocket.instances).toHaveLength(2);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(FakeWebSocket.instances).toHaveLength(3);
  });

  it('a successful handshake resets the backoff counter', () => {
    renderHook(() => useWebSocket('ws://t/ws'));
    handshake(lastSocket());

    act(() => {
      lastSocket().close();
    });
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(FakeWebSocket.instances).toHaveLength(2);

    // reconnect succeeds → attempt counter resets to 0
    handshake(lastSocket());
    act(() => {
      lastSocket().close();
    });
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(FakeWebSocket.instances).toHaveLength(3);
  });

  // N1: calling close() on a CONNECTING socket is what makes the browser log
  // "WebSocket is closed before the connection is established". An unmount or
  // a connection error must let the socket finish opening (and then close) or
  // let the browser's own close event handle the failure.
  describe('initial-connection teardown (N1)', () => {
    it('does not close a still-connecting socket on unmount', () => {
      const { unmount } = renderHook(() => useWebSocket('ws://t/ws'));
      const ws = lastSocket();
      expect(ws.readyState).toBe(FakeWebSocket.CONNECTING);

      unmount();
      expect(ws.readyState).toBe(FakeWebSocket.CONNECTING);

      // The deferred close keeps the socket from being torn down mid-handshake.
      act(() => {
        ws.readyState = FakeWebSocket.OPEN;
        ws.onopen?.();
      });
      expect(ws.readyState).toBe(FakeWebSocket.CLOSED);

      act(() => {
        vi.advanceTimersByTime(60000);
      });
      expect(FakeWebSocket.instances).toHaveLength(1);
    });

    it('leaves a failed CONNECTING socket for the browser close, which still retries', () => {
      renderHook(() => useWebSocket('ws://t/ws'));
      const ws = lastSocket();

      act(() => {
        ws.onerror?.();
      });
      expect(ws.readyState).toBe(FakeWebSocket.CONNECTING);

      // The browser follows the error with its own close event.
      act(() => {
        ws.readyState = FakeWebSocket.CLOSED;
        ws.onclose?.();
      });
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(FakeWebSocket.instances).toHaveLength(2);
    });

    it('still closes an established socket on error so the retry can run', () => {
      renderHook(() => useWebSocket('ws://t/ws'));
      const ws = lastSocket();
      handshake(ws);

      act(() => {
        ws.onerror?.();
      });
      expect(ws.readyState).toBe(FakeWebSocket.CLOSED);

      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(FakeWebSocket.instances).toHaveLength(2);
    });
  });

  it('closes the socket without reconnecting on unmount', () => {
    const { unmount } = renderHook(() => useWebSocket('ws://t/ws'));
    const ws = lastSocket();
    handshake(ws);

    unmount();
    expect(ws.readyState).toBe(FakeWebSocket.CLOSED);

    act(() => {
      vi.advanceTimersByTime(60000);
    });
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  // Subscription model: burst-critical consumers subscribe per-frame instead of
  // reading `lastMessage`, whose overwrite drops frames between renders.
  describe('subscription model', () => {
    it('delivers every message to ALL handlers (no lastMessage overwrite drops)', () => {
      const seen: string[][] = [];
      const { result } = renderHook(() => useWebSocket('ws://t/ws'));
      const ws = lastSocket();
      handshake(ws);

      for (let i = 0; i < 3; i++) {
        const idx = i;
        result.current.subscribe((e) => seen[idx]?.push(e.type));
        seen.push([]);
      }

      act(() => {
        ws.onmessage?.({ data: frame('MESSAGE', {}, JSON.stringify({ type: 'run.progress', payload: { seq: 1 } })) });
        ws.onmessage?.({ data: frame('MESSAGE', {}, JSON.stringify({ type: 'run.progress', payload: { seq: 2 } })) });
      });
      expect(seen.map((s) => s.length)).toEqual([2, 2, 2]);
    });

    it('subscribe returns an unsubscribe function that stops delivery', () => {
      const events: string[] = [];
      const { result } = renderHook(() => useWebSocket('ws://t/ws'));
      const ws = lastSocket();
      handshake(ws);

      const sub = result.current.subscribe((e) => events.push(e.type));

      act(() => {
        ws.onmessage?.({ data: frame('MESSAGE', {}, JSON.stringify({ type: 'run.progress', payload: {} })) });
      });
      sub.unsubscribe();
      act(() => {
        ws.onmessage?.({ data: frame('MESSAGE', {}, JSON.stringify({ type: 'run.completed', payload: {} })) });
      });
      expect(events).toEqual(['run.progress']);
    });

    it('lastMessage still reflects the latest event (backward compat)', () => {
      const { result } = renderHook(() => useWebSocket('ws://t/ws'));
      const ws = lastSocket();
      handshake(ws);

      act(() => {
        ws.onmessage?.({ data: frame('MESSAGE', {}, JSON.stringify({ type: 'run.progress', payload: { seq: 1 } })) });
        ws.onmessage?.({ data: frame('MESSAGE', {}, JSON.stringify({ type: 'run.completed', payload: {} })) });
      });
      expect(result.current.lastMessage?.type).toBe('run.completed');
    });

    it('iterates a snapshot so a handler unsubscribing mid-dispatch cannot drop another', () => {
      const seen: string[] = [];
      const { result } = renderHook(() => useWebSocket('ws://t/ws'));
      const ws = lastSocket();
      handshake(ws);

      let subSecond: { unsubscribe: () => void } | undefined;
      result.current.subscribe((e) => {
        seen.push(`first:${e.type}`);
        subSecond?.unsubscribe();
      });
      subSecond = result.current.subscribe((e) => seen.push(`second:${e.type}`));

      act(() => {
        ws.onmessage?.({ data: frame('MESSAGE', {}, JSON.stringify({ type: 'run.progress', payload: {} })) });
      });
      expect(seen).toEqual(['first:run.progress', 'second:run.progress']);
    });
  });

  describe('shared single socket per URL', () => {
    it('re-adopts the connecting socket on a mount -> unmount -> mount remount', () => {
      const first = renderHook(() => useWebSocket('ws://t/ws'));
      const ws = lastSocket();
      expect(FakeWebSocket.instances).toHaveLength(1);

      first.unmount();
      expect(ws.readyState).toBe(FakeWebSocket.CONNECTING);
      expect(FakeWebSocket.instances).toHaveLength(1);

      const second = renderHook(() => useWebSocket('ws://t/ws'));
      expect(FakeWebSocket.instances).toHaveLength(1);
      expect(lastSocket()).toBe(ws);

      handshake(ws);
      expect(second.result.current.isConnected).toBe(true);

      second.unmount();
      expect(ws.readyState).toBe(FakeWebSocket.CLOSED);
      act(() => {
        vi.advanceTimersByTime(60000);
      });
      expect(FakeWebSocket.instances).toHaveLength(1);
    });

    it('opens only one socket under React StrictMode double-mount', () => {
      const { result, unmount } = renderHook(
        () => useWebSocket('ws://t/ws'),
        { wrapper: StrictMode },
      );
      expect(FakeWebSocket.instances).toHaveLength(1);
      const ws = lastSocket();

      handshake(ws);
      expect(result.current.isConnected).toBe(true);

      unmount();
      expect(ws.readyState).toBe(FakeWebSocket.CLOSED);
      act(() => {
        vi.advanceTimersByTime(60000);
      });
      expect(FakeWebSocket.instances).toHaveLength(1);
    });

    it('shares one socket across concurrent mounts of the same URL', () => {
      const first = renderHook(() => useWebSocket('ws://t/ws'));
      const second = renderHook(() => useWebSocket('ws://t/ws'));
      expect(FakeWebSocket.instances).toHaveLength(1);
      const ws = lastSocket();

      handshake(ws);
      expect(first.result.current.isConnected).toBe(true);
      expect(second.result.current.isConnected).toBe(true);

      act(() => {
        ws.onmessage?.({
          data: frame('MESSAGE', {}, JSON.stringify({ type: 'run.progress', payload: { seq: 1 } })),
        });
      });
      expect(first.result.current.lastMessage?.type).toBe('run.progress');
      expect(second.result.current.lastMessage?.type).toBe('run.progress');

      first.unmount();
      expect(ws.readyState).toBe(FakeWebSocket.OPEN);
      second.unmount();
      expect(ws.readyState).toBe(FakeWebSocket.CLOSED);
      expect(FakeWebSocket.instances).toHaveLength(1);
    });
  });
});
