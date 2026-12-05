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

export function useWebSocket(url = defaultWsUrl()): UseWebSocketReturn {
  const [lastMessage, setLastMessage] = useState<WsEvent | null>(null);
  const [isConnected, setIsConnected] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectAttempt = useRef(0);
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handlersRef = useRef(new Set<(e: WsEvent) => void>());
  const disposedRef = useRef(false);

  const subscribe = useCallback((handler: (e: WsEvent) => void): WsSubscription => {
    handlersRef.current.add(handler);
    return { unsubscribe: () => handlersRef.current.delete(handler) };
  }, []);

  const connect = useCallback(() => {
    try {
      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        // Send STOMP CONNECT frame
        ws.send(stompFrame('CONNECT', { 'accept-version': '1.2', host: 'localhost' }));
      };

      ws.onmessage = (event) => {
        try {
          const frame = parseStompFrame(event.data as string);
          if (!frame) return;

          if (frame.command === 'CONNECTED') {
            setIsConnected(true);
            reconnectAttempt.current = 0;
            // Subscribe to events topic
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
            setLastMessage(parsed);
            handlersRef.current.forEach((h) => {
              try { h(parsed); } catch { console.warn('[WS] handler failed'); }
            });
          }
        } catch {
          console.warn('[WS] Failed to parse STOMP frame');
        }
      };

      ws.onclose = () => {
        setIsConnected(false);
        wsRef.current = null;
        if (disposedRef.current) return;
        scheduleReconnect();
      };

      ws.onerror = () => {
        // Closing a socket that is still CONNECTING is what browsers report as
        // "WebSocket is closed before the connection is established". A
        // connection error is followed by the browser's own close event (which
        // schedules the retry), so only an established socket is closed here.
        if (ws.readyState === WebSocket.OPEN) ws.close();
      };
    } catch {
      scheduleReconnect();
    }
  }, [url]);

  const scheduleReconnect = useCallback(() => {
    const delay = Math.min(1000 * Math.pow(2, reconnectAttempt.current), 30000);
    reconnectAttempt.current += 1;
    reconnectTimer.current = setTimeout(() => {
      connect();
    }, delay);
  }, [connect]);

  const send = useCallback((data: string) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(stompFrame('SEND', { destination: '/app/events' }, data));
    }
  }, []);

  useEffect(() => {
    disposedRef.current = false;
    connect();
    return () => {
      disposedRef.current = true;
      if (reconnectTimer.current) clearTimeout(reconnectTimer.current);
      const ws = wsRef.current;
      wsRef.current = null;
      if (!ws) return;
      ws.onclose = null;
      ws.onerror = null;
      if (ws.readyState === WebSocket.CONNECTING) {
        // Closing now would be the aborted-handshake warning: let the socket
        // finish opening, then close it without treating that as a failure.
        ws.onopen = () => ws.close();
      } else if (ws.readyState === WebSocket.OPEN) {
        ws.close();
      }
    };
  }, [connect]);

  return { lastMessage, isConnected, send, subscribe };
}
