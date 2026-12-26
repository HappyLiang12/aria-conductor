import { useEffect, useRef, useState, useCallback } from 'react';
import type { WsEvent } from '../types';

export interface WsSubscription {
  unsubscribe: () => void;
}

interface UseWebSocketReturn {
  lastMessage: WsEvent | null;
  isConnected: boolean;
  send: (data: string) => void;
  subscribe: (handler: (e: WsEvent) => void) => WsSubscription;
}

// Minimal STOMP frame helpers
function stompFrame(command: string, headers: Record<string, string> = {}, body = ''): string {
  let frame = command + '\n';
  for (const [k, v] of Object.entries(headers)) {
    frame += `${k}:${v}\n`;
  }
  frame += '\n' + body + '\0';
  return frame;
}

function parseStompFrame(raw: string): { command: string; headers: Record<string, string>; body: string } | null {
  const nullIdx = raw.indexOf('\0');
  const data = nullIdx >= 0 ? raw.substring(0, nullIdx) : raw;
  const lines = data.split('\n');
  if (lines.length < 1) return null;
  const command = lines[0];
  const headers: Record<string, string> = {};
  let i = 1;
  for (; i < lines.length; i++) {
    if (lines[i] === '') break;
    const colon = lines[i].indexOf(':');
    if (colon > 0) {
      headers[lines[i].substring(0, colon)] = lines[i].substring(colon + 1);
    }
  }
  const body = lines.slice(i + 1).join('\n');
  return { command, headers, body };
}

// Derive the WebSocket URL from the current page origin so it works behind the
// nginx /ws/ proxy in any deployment (Docker, remote host, HTTPS) instead of a
// hardcoded localhost:8080. Falls back to that literal only if window is absent.
function defaultWsUrl(): string {
  if (typeof window === 'undefined' || !window.location) {
    return 'ws://127.0.0.1:8080/ws/events';
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws/events`;
}

function stompHost(): string {
  if (typeof window === 'undefined' || !window.location?.host) return 'localhost';
  return window.location.host;
}

interface HookListener {
  onMessage: (event: WsEvent) => void;
  onConnected: (connected: boolean) => void;
}

interface SharedConnection {
  url: string;
  ctor: typeof WebSocket;
  ws: WebSocket | null;
  refCount: number;
  pendingClose: boolean;
  connected: boolean;
  lastMessage: WsEvent | null;
  handlers: Set<(e: WsEvent) => void>;
  listeners: Set<HookListener>;
  reconnectAttempt: number;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
}

const connections = new Map<string, SharedConnection>();

function clearReconnect(entry: SharedConnection): void {
  if (entry.reconnectTimer !== null) {
    clearTimeout(entry.reconnectTimer);
    entry.reconnectTimer = null;
  }
}

function setConnected(entry: SharedConnection, connected: boolean): void {
  entry.connected = connected;
  [...entry.listeners].forEach((listener) => listener.onConnected(connected));
}

function publishMessage(entry: SharedConnection, event: WsEvent): void {
  entry.lastMessage = event;
  [...entry.listeners].forEach((listener) => listener.onMessage(event));
  [...entry.handlers].forEach((handler) => {
    try {
      handler(event);
    } catch {
      console.warn('[WS] handler failed');
    }
  });
}

function wireSocket(entry: SharedConnection, ws: WebSocket): void {
  ws.onopen = () => {
    if (entry.ws !== ws || entry.pendingClose) return;
    ws.send(stompFrame('CONNECT', { 'accept-version': '1.2', host: stompHost() }));
  };

  ws.onmessage = (event) => {
    if (entry.ws !== ws || entry.pendingClose) return;
    try {
      const frame = parseStompFrame(event.data as string);
      if (!frame) return;

      if (frame.command === 'CONNECTED') {
        setConnected(entry, true);
        entry.reconnectAttempt = 0;
        ws.send(stompFrame('SUBSCRIBE', { id: 'sub-0', destination: '/topic/events' }));
      } else if (frame.command === 'MESSAGE') {
        const raw = JSON.parse(frame.body) as {
          type?: string;
          payload?: Record<string, unknown>;
          data?: Record<string, unknown>;
          timestamp?: string;
        };
        // Backend broadcasts serialize the event map as `data`; normalize
        // onto the frontend `payload` contract so payload-dependent UI
        // (toast labels, notification titles) receives it.
        const parsed: WsEvent = {
          type: raw.type ?? 'event',
          payload: raw.payload ?? raw.data ?? {},
          timestamp: raw.timestamp ?? '',
        };
        publishMessage(entry, parsed);
      }
    } catch {
      console.warn('[WS] Failed to parse STOMP frame');
    }
  };

  ws.onclose = () => {
    if (entry.ws === ws) entry.ws = null;
    setConnected(entry, false);
    if (entry.pendingClose || entry.refCount <= 0) {
      if (connections.get(entry.url) === entry) connections.delete(entry.url);
      return;
    }
    scheduleReconnect(entry);
  };

  ws.onerror = () => {
    // Closing a socket that is still CONNECTING is what browsers report as
    // "WebSocket is closed before the connection is established". A
    // connection error is followed by the browser's own close event (which
    // schedules the retry), so only an established socket is closed here.
    if (ws.readyState === WebSocket.OPEN) ws.close();
  };
}

function scheduleReconnect(entry: SharedConnection): void {
  if (entry.reconnectTimer !== null) return;
  const delay = Math.min(1000 * Math.pow(2, entry.reconnectAttempt), 30000);
  entry.reconnectAttempt += 1;
  entry.reconnectTimer = setTimeout(() => {
    entry.reconnectTimer = null;
    if (entry.refCount <= 0 || entry.pendingClose) return;
    connectEntry(entry);
  }, delay);
}

function connectEntry(entry: SharedConnection): void {
  if (entry.ws) return;
  try {
    const ws = new WebSocket(entry.url);
    entry.ws = ws;
    wireSocket(entry, ws);
  } catch {
    scheduleReconnect(entry);
  }
}

function createEntry(url: string): SharedConnection {
  return {
    url,
    ctor: WebSocket,
    ws: null,
    refCount: 0,
    pendingClose: false,
    connected: false,
    lastMessage: null,
    handlers: new Set(),
    listeners: new Set(),
    reconnectAttempt: 0,
    reconnectTimer: null,
  };
}

export function useWebSocket(url = defaultWsUrl()): UseWebSocketReturn {
  const [lastMessage, setLastMessage] = useState<WsEvent | null>(null);
  const [isConnected, setIsConnected] = useState(false);
  const entryRef = useRef<SharedConnection | null>(null);
  const handlersRef = useRef(new Set<(e: WsEvent) => void>());

  const subscribe = useCallback((handler: (e: WsEvent) => void): WsSubscription => {
    handlersRef.current.add(handler);
    const entry = entryRef.current;
    if (entry) entry.handlers.add(handler);
    return {
      unsubscribe: () => {
        handlersRef.current.delete(handler);
        entryRef.current?.handlers.delete(handler);
        entry?.handlers.delete(handler);
      },
    };
  }, []);

  const send = useCallback((data: string) => {
    const ws = entryRef.current?.ws;
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(stompFrame('SEND', { destination: '/app/events' }, data));
    }
  }, []);

  useEffect(() => {
    const listener: HookListener = {
      onMessage: (event) => setLastMessage(event),
      onConnected: (connected) => setIsConnected(connected),
    };
    let entry = connections.get(url);
    if (entry && entry.ctor !== WebSocket) {
      clearReconnect(entry);
      connections.delete(url);
      entry = undefined;
    }

    if (entry?.pendingClose) {
      if (entry.ws && entry.ws.readyState === WebSocket.CONNECTING) {
        entry.pendingClose = false;
        entry.refCount += 1;
        wireSocket(entry, entry.ws);
      } else {
        clearReconnect(entry);
        connections.delete(url);
        entry = undefined;
      }
    } else if (entry) {
      entry.refCount += 1;
    }

    if (!entry) {
      entry = createEntry(url);
      connections.set(url, entry);
      connectEntry(entry);
      entry.refCount = 1;
    } else if (!entry.ws && entry.reconnectTimer === null) {
      connectEntry(entry);
    }

    entry.listeners.add(listener);
    entryRef.current = entry;
    handlersRef.current.forEach((handler) => entry!.handlers.add(handler));
    setIsConnected(entry.connected);
    setLastMessage(entry.lastMessage);

    return () => {
      const current = entry;
      if (!current) return;
      current.listeners.delete(listener);
      handlersRef.current.forEach((handler) => current.handlers.delete(handler));
      if (entryRef.current === current) entryRef.current = null;
      current.refCount = Math.max(0, current.refCount - 1);
      if (current.refCount > 0) return;

      clearReconnect(current);
      const ws = current.ws;
      if (!ws) {
        if (connections.get(url) === current) connections.delete(url);
        return;
      }

      if (ws.readyState === WebSocket.OPEN) {
        if (connections.get(url) === current) connections.delete(url);
        current.ws = null;
        current.pendingClose = true;
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        ws.close();
        return;
      }

      if (ws.readyState === WebSocket.CONNECTING) {
        current.pendingClose = true;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        ws.onopen = () => {
          ws.close();
          if (connections.get(url) === current) connections.delete(url);
        };
        // Keep the entry only for a synchronous StrictMode remount; once the
        // current task yields, a lingering pending socket is no longer reusable.
        queueMicrotask(() => {
          if (current.pendingClose && connections.get(url) === current) {
            connections.delete(url);
          }
        });
        return;
      }

      current.ws = null;
      if (connections.get(url) === current) connections.delete(url);
    };
  }, [url]);

  return { lastMessage, isConnected, send, subscribe };
}
