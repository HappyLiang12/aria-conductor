import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApprovalMode } from '../types';

/**
 * The browser's `aria-live.v1` client (Phase 3.2).
 *
 * <p>One socket per conversation, opened explicitly by {@link connect}. The
 * opening act is the `hello` the server contracts for — `client:"web"`, the
 * conversation, the live approval posture, the AR state and the required
 * `audio` block (16 kHz in / 24 kHz out, mono `pcm16le`). Mid-session changes
 * travel the way the server routes them: an `approvalMode` frame for a mode
 * change and `ar` (with `v:1`) for a vision toggle.
 *
 * <p>Audio is best-effort and fully guarded: capture uses an `AudioWorklet`
 * with a `ScriptProcessorNode` fallback, both resampling to 16 kHz `pcm16le`;
 * outbound 24 kHz `pcm16le` binary frames are scheduled through an
 * `AudioContext` and dropped instantly on `cancel` / a user interrupt. In jsdom
 * or a browser without these APIs the hook stays usable and the failures are
 * reported on `error`, never thrown.
 *
 * <p>Teardown stops every media track, closes both audio contexts and closes
 * the socket; unmounting does the same without touching React state.
 */

export type AriaLiveStatus = 'idle' | 'connecting' | 'ready' | 'error';
export type LiveVideoSource = 'none' | 'camera' | 'screen';
export type ArPrimitiveKind =
  | 'highlight'
  | 'arrow_to'
  | 'label'
  | 'step'
  | 'timer'
  | 'clear'
  | string;

export interface LiveTranscriptLine {
  role: 'user' | 'assistant';
  text: string;
}

export interface ArRenderTarget {
  trackId?: number;
  objectId?: string;
  label?: string;
  bbox?: number[];
}

/** One active `ar_render`, flattened from the wire's `render` object. */
export interface ArPrimitive {
  renderId: string;
  primitive: ArPrimitiveKind;
  target?: ArRenderTarget;
  bbox?: number[];
  text?: string;
  ttlMs?: number;
  durationS?: number;
  directionDeg?: number;
}

export interface UseAriaLiveResult {
  status: AriaLiveStatus;
  error: string | null;
  micOn: boolean;
  videoSource: LiveVideoSource;
  stream: MediaStream | null;
  transcript: LiveTranscriptLine[];
  arPrimitives: ArPrimitive[];
  secureContextSupported: boolean;
  connect: () => void;
  disconnect: () => void;
  toggleMic: () => Promise<void>;
  startCamera: () => Promise<void>;
  startScreenShare: () => Promise<void>;
  stopVideo: () => void;
  /** Capture the current video frame as JPEG and commit it as the turn's image. */
  sendFrame: (video: HTMLVideoElement) => boolean;
  /** Cancel the assistant's speaking audio now (user barge-in). */
  interrupt: () => void;
}

export interface UseAriaLiveOptions {
  conversationId: string;
  approvalMode: ApprovalMode;
}

export const LIVE_PROTOCOL = 'aria-live.v1';
export const LIVE_IN_RATE = 16_000;
export const LIVE_OUT_RATE = 24_000;
/** One binary capture chunk (~200 ms of 16 kHz mono PCM). */
const MIC_CHUNK_BYTES = 6_400;
/** The live channel's image ceiling: 256 KiB of base64. */
const MAX_FRAME_BASE64 = 256 * 1024;
const MAX_TRANSCRIPT_LINES = 50;

const WORKLET_SOURCE = `
class AriaPcmCapture extends AudioWorkletProcessor {
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (channel && channel.length) {
      this.port.postMessage(channel.slice(0));
    }
    return true;
  }
}
registerProcessor('aria-pcm-capture', AriaPcmCapture);
`;

function liveUrl(): string {
  if (typeof window === 'undefined' || !window.location) {
    return 'ws://127.0.0.1:8080/api/v1/aria/live';
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/api/v1/aria/live`;
}

/**
 * A secure context is required for getUserMedia/getDisplayMedia/AudioWorklet.
 * `isSecureContext` is authoritative when present; otherwise loopback hosts are
 * the one http origin browsers still treat as secure.
 */
function computeSecureContext(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.isSecureContext === true) return true;
  const host = window.location?.hostname ?? '';
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

type AudioContextCtor = typeof AudioContext;

function audioContextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const candidate = window.AudioContext
    ?? (window as unknown as { webkitAudioContext?: AudioContextCtor }).webkitAudioContext;
  return candidate ?? null;
}

/** Linear resample from any rate to 16 kHz; identity when already 16 kHz. */
export function resampleTo16k(input: Float32Array, inputRate: number): Float32Array {
  if (inputRate === LIVE_IN_RATE || inputRate <= 0) return input;
  const ratio = inputRate / LIVE_IN_RATE;
  const length = Math.floor(input.length / ratio);
  const out = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    const position = i * ratio;
    const lower = Math.floor(position);
    const upper = Math.min(lower + 1, input.length - 1);
    const fraction = position - lower;
    out[i] = input[lower] * (1 - fraction) + input[upper] * fraction;
  }
  return out;
}

function floatToPcm16Bytes(samples: Float32Array): Uint8Array {
  const bytes = new Uint8Array(samples.length * 2);
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    const value = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    bytes[i * 2] = value & 0xff;
    bytes[i * 2 + 1] = (value >> 8) & 0xff;
  }
  return bytes;
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length === 0) return b;
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

export function useAriaLive({ conversationId, approvalMode }: UseAriaLiveOptions): UseAriaLiveResult {
  const [status, setStatus] = useState<AriaLiveStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const [micOn, setMicOn] = useState(false);
  const [videoSource, setVideoSource] = useState<LiveVideoSource>('none');
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [transcript, setTranscript] = useState<LiveTranscriptLine[]>([]);
  const [arPrimitives, setArPrimitives] = useState<ArPrimitive[]>([]);
  const [secureContextSupported] = useState(computeSecureContext);

  const wsRef = useRef<WebSocket | null>(null);
  const aliveRef = useRef(true);
  const statusRef = useRef<AriaLiveStatus>('idle');
  const approvalModeRef = useRef(approvalMode);
  const conversationIdRef = useRef(conversationId);
  const micOnRef = useRef(false);
  const videoSourceRef = useRef<LiveVideoSource>('none');
  const streamRef = useRef<MediaStream | null>(null);

  const micStreamRef = useRef<MediaStream | null>(null);
  const micContextRef = useRef<AudioContext | null>(null);
  const micNodeRef = useRef<AudioWorkletNode | ScriptProcessorNode | null>(null);
  const micSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const pendingMicRef = useRef<Uint8Array>(new Uint8Array(0));

  const playbackContextRef = useRef<AudioContext | null>(null);
  const playbackSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const playbackNextTimeRef = useRef(0);

  const renderTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  // Latest-value refs: the socket handlers are created once and read these.
  approvalModeRef.current = approvalMode;
  conversationIdRef.current = conversationId;

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  useEffect(() => {
    micOnRef.current = micOn;
  }, [micOn]);

  useEffect(() => {
    videoSourceRef.current = videoSource;
  }, [videoSource]);

  const sendJson = useCallback((payload: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // A send on a socket that just closed is best-effort; the next frame retries.
    }
  }, []);

  const sendBinary = useCallback((buffer: ArrayBuffer) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(buffer);
    } catch {
      // Same best-effort contract as text frames.
    }
  }, []);

  const clearPlayback = useCallback(() => {
    for (const source of playbackSourcesRef.current) {
      try {
        source.stop();
      } catch {
        // Already ended.
      }
    }
    playbackSourcesRef.current.clear();
    playbackNextTimeRef.current = 0;
  }, []);

  const enqueueAudio = useCallback((buffer: ArrayBuffer) => {
    const Ctor = audioContextCtor();
    if (!Ctor) return;
    let ctx = playbackContextRef.current;
    if (!ctx || ctx.state === 'closed') {
      ctx = new Ctor();
      playbackContextRef.current = ctx;
    }
    const pcm = new Int16Array(buffer.byteLength % 2 === 0 ? buffer : buffer.slice(0, buffer.byteLength - 1));
    if (pcm.length === 0) return;
    const float = new Float32Array(pcm.length);
    for (let i = 0; i < pcm.length; i += 1) float[i] = pcm[i] / 0x8000;
    const audioBuffer = ctx.createBuffer(1, float.length, LIVE_OUT_RATE);
    audioBuffer.getChannelData(0).set(float);
    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(ctx.destination);
    const startAt = Math.max(ctx.currentTime, playbackNextTimeRef.current);
    try {
      source.start(startAt);
    } catch {
      return;
    }
    playbackNextTimeRef.current = startAt + audioBuffer.duration;
    playbackSourcesRef.current.add(source);
    source.onended = () => playbackSourcesRef.current.delete(source);
  }, []);

  const appendTranscript = useCallback((line: LiveTranscriptLine) => {
    if (!line.text.trim()) return;
    setTranscript((prev) => [...prev, line].slice(-MAX_TRANSCRIPT_LINES));
  }, []);

  const removeRender = useCallback((renderId: string) => {
    setArPrimitives((prev) => prev.filter((item) => item.renderId !== renderId));
    const timer = renderTimersRef.current.get(renderId);
    if (timer) {
      clearTimeout(timer);
      renderTimersRef.current.delete(renderId);
    }
  }, []);

  const applyArRender = useCallback(
    (renderId: string, render: Record<string, unknown> | undefined) => {
      const primitive = typeof render?.primitive === 'string' ? render.primitive : '';
      if (!primitive) return;
      if (primitive === 'clear') {
        for (const timer of renderTimersRef.current.values()) clearTimeout(timer);
        renderTimersRef.current.clear();
        setArPrimitives([]);
        return;
      }
      const item: ArPrimitive = {
        renderId,
        primitive,
        target: (render?.target as ArRenderTarget | undefined) ?? undefined,
        bbox: Array.isArray(render?.bbox) ? (render.bbox as number[]) : undefined,
        text: typeof render?.text === 'string' ? render.text : undefined,
        ttlMs: typeof render?.ttlMs === 'number' ? render.ttlMs : undefined,
        durationS: typeof render?.durationS === 'number' ? render.durationS : undefined,
        directionDeg: typeof render?.directionDeg === 'number' ? render.directionDeg : undefined,
      };
      setArPrimitives((prev) => [...prev.filter((existing) => existing.renderId !== renderId), item]);
      const previousTimer = renderTimersRef.current.get(renderId);
      if (previousTimer) clearTimeout(previousTimer);
      if (item.ttlMs && item.ttlMs > 0) {
        const timer = setTimeout(() => removeRender(renderId), item.ttlMs);
        renderTimersRef.current.set(renderId, timer);
      }
    },
    [removeRender],
  );

  const handleMessage = useCallback(
    (data: unknown) => {
      if (typeof data !== 'string') {
        if (data instanceof ArrayBuffer) enqueueAudio(data);
        return;
      }
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(data) as Record<string, unknown>;
      } catch {
        return;
      }
      const type = typeof message.type === 'string' ? message.type : '';
      switch (type) {
        case 'ready':
          setStatus('ready');
          setError(null);
          break;
        case 'error': {
          const text = typeof message.message === 'string' && message.message
            ? message.message
            : `Live session error (${typeof message.code === 'string' ? message.code : 'unknown'}).`;
          setError(text);
          break;
        }
        case 'input_transcript':
        case 'transcript': {
          if (message.final === false) break;
          const role = message.role === 'assistant' ? 'assistant' : 'user';
          appendTranscript({ role, text: typeof message.text === 'string' ? message.text : '' });
          break;
        }
        case 'output_transcript':
        case 'response_text': {
          if (message.final === false) break;
          appendTranscript({
            role: 'assistant',
            text: typeof message.text === 'string' ? message.text : '',
          });
          break;
        }
        case 'ar_render': {
          const renderId = typeof message.renderId === 'string' ? message.renderId : '';
          applyArRender(renderId, message.render as Record<string, unknown> | undefined);
          break;
        }
        case 'cancel':
          clearPlayback();
          break;
        default:
          break;
      }
    },
    [appendTranscript, applyArRender, clearPlayback, enqueueAudio],
  );

  const buildHello = useCallback((): Record<string, unknown> => ({
    type: 'hello',
    v: 1,
    client: 'web',
    conversationId: conversationIdRef.current.trim(),
    approvalMode: approvalModeRef.current,
    ar: videoSourceRef.current !== 'none',
    arCommit: true,
    mic: micOnRef.current,
    audio: {
      inRate: LIVE_IN_RATE,
      outRate: LIVE_OUT_RATE,
      format: 'pcm16le',
      channels: 1,
    },
  }), []);

  const connect = useCallback(() => {
    const existing = wsRef.current;
    if (existing && existing.readyState !== WebSocket.CLOSED) return;
    const id = conversationIdRef.current?.trim();
    if (!id) {
      setError('Start a conversation before going live.');
      return;
    }
    if (typeof WebSocket === 'undefined') {
      setStatus('error');
      setError('Live is unavailable in this browser.');
      return;
    }
    setError(null);
    setStatus('connecting');
    let ws: WebSocket;
    try {
      ws = new WebSocket(liveUrl(), [LIVE_PROTOCOL]);
    } catch (err) {
      setStatus('error');
      setError(errorMessage(err, 'The live connection could not be opened.'));
      return;
    }
    ws.binaryType = 'arraybuffer';
    wsRef.current = ws;
    ws.onopen = () => {
      if (!aliveRef.current || wsRef.current !== ws) return;
      try {
        ws.send(JSON.stringify(buildHello()));
      } catch {
        setStatus('error');
        setError('The live handshake could not be sent.');
      }
    };
    ws.onmessage = (event) => {
      if (!aliveRef.current || wsRef.current !== ws) return;
      handleMessage(event.data);
    };
    ws.onerror = () => {
      if (!aliveRef.current || wsRef.current !== ws) return;
      setStatus('error');
      setError((prev) => prev ?? 'The live connection failed.');
    };
    ws.onclose = (event) => {
      if (wsRef.current !== ws) return;
      wsRef.current = null;
      if (!aliveRef.current) return;
      // A missing code (1005) is not a failure worth an error banner.
      if (event.code !== 1000 && event.code !== 1005) {
        setStatus('error');
        setError((prev) => prev ?? `The live connection closed (${event.code}).`);
      } else {
        setStatus('idle');
      }
    };
  }, [buildHello, handleMessage]);

  // --- mic capture -----------------------------------------------------------------------

  const handleSamples = useCallback(
    (samples: Float32Array, inputRate: number) => {
      const resampled = resampleTo16k(samples, inputRate);
      const bytes = floatToPcm16Bytes(resampled);
      const combined = concatBytes(pendingMicRef.current, bytes);
      let offset = 0;
      while (combined.length - offset >= MIC_CHUNK_BYTES) {
        const chunk = combined.slice(offset, offset + MIC_CHUNK_BYTES);
        sendBinary(chunk.buffer);
        offset += MIC_CHUNK_BYTES;
      }
      pendingMicRef.current = combined.slice(offset);
    },
    [sendBinary],
  );

  const beginMic = useCallback(async () => {
    const media = navigator.mediaDevices;
    if (!media?.getUserMedia) {
      throw new Error('Microphone capture is unavailable in this browser.');
    }
    const Ctor = audioContextCtor();
    if (!Ctor) {
      throw new Error('Audio capture is unavailable in this browser.');
    }
    const capture = await media.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    });
    if (!aliveRef.current) {
      capture.getTracks().forEach((track) => track.stop());
      return;
    }
    micStreamRef.current = capture;
    const ctx = new Ctor();
    micContextRef.current = ctx;
    try {
      await ctx.resume();
    } catch {
      // Autoplay policies may keep it suspended; capture still starts.
    }
    if (!aliveRef.current) {
      if (micStreamRef.current === capture) {
        capture.getTracks().forEach((track) => track.stop());
        micStreamRef.current = null;
      }
      if (micContextRef.current === ctx) {
        micContextRef.current = null;
        if (ctx.state !== 'closed') void ctx.close().catch(() => {});
      }
      return;
    }
    const source = ctx.createMediaStreamSource(capture);
    micSourceRef.current = source;
    let usingWorklet = false;
    if (ctx.audioWorklet && typeof AudioWorkletNode !== 'undefined' && typeof URL?.createObjectURL === 'function') {
      try {
        const blob = new Blob([WORKLET_SOURCE], { type: 'application/javascript' });
        const url = URL.createObjectURL(blob);
        try {
          await ctx.audioWorklet.addModule(url);
        } finally {
          URL.revokeObjectURL(url);
        }
        if (!aliveRef.current) {
          if (micSourceRef.current === source) {
            try {
              source.disconnect();
            } catch {
              // Already disconnected.
            }
            micSourceRef.current = null;
          }
          if (micStreamRef.current === capture) {
            capture.getTracks().forEach((track) => track.stop());
            micStreamRef.current = null;
          }
          if (micContextRef.current === ctx) {
            micContextRef.current = null;
            if (ctx.state !== 'closed') void ctx.close().catch(() => {});
          }
          return;
        }
        const worklet = new AudioWorkletNode(ctx, 'aria-pcm-capture');
        worklet.port.onmessage = (event) => handleSamples(event.data as Float32Array, ctx.sampleRate);
        const sink = ctx.createGain();
        sink.gain.value = 0;
        source.connect(worklet).connect(sink).connect(ctx.destination);
        micNodeRef.current = worklet;
        usingWorklet = true;
      } catch {
        usingWorklet = false;
      }
    }
    if (!aliveRef.current) {
      if (micSourceRef.current === source) {
        try {
          source.disconnect();
        } catch {
          // Already disconnected.
        }
        micSourceRef.current = null;
      }
      if (micStreamRef.current === capture) {
        capture.getTracks().forEach((track) => track.stop());
        micStreamRef.current = null;
      }
      if (micContextRef.current === ctx) {
        micContextRef.current = null;
        if (ctx.state !== 'closed') void ctx.close().catch(() => {});
      }
      return;
    }
    if (!usingWorklet) {
      const processor = ctx.createScriptProcessor(4096, 1, 1);
      processor.onaudioprocess = (event) => {
        handleSamples(event.inputBuffer.getChannelData(0).slice(0), ctx.sampleRate);
      };
      source.connect(processor);
      processor.connect(ctx.destination);
      micNodeRef.current = processor;
    }
    // Starting to speak is a barge-in: the assistant's queued audio stops now.
    clearPlayback();
  }, [clearPlayback, handleSamples]);

  const releaseMic = useCallback(() => {
    const stream = micStreamRef.current;
    micStreamRef.current = null;
    stream?.getTracks().forEach((track) => track.stop());
    const node = micNodeRef.current;
    micNodeRef.current = null;
    if (node) {
      try {
        node.disconnect();
      } catch {
        // Already disconnected.
      }
    }
    const source = micSourceRef.current;
    micSourceRef.current = null;
    try {
      source?.disconnect();
    } catch {
      // Already disconnected.
    }
    const ctx = micContextRef.current;
    micContextRef.current = null;
    if (ctx && ctx.state !== 'closed') void ctx.close().catch(() => {});
    pendingMicRef.current = new Uint8Array(0);
  }, []);

  const toggleMic = useCallback(async () => {
    if (micOnRef.current) {
      releaseMic();
      micOnRef.current = false;
      setMicOn(false);
      sendJson({ type: 'mic', on: false });
      return;
    }
    try {
      await beginMic();
      if (!aliveRef.current) return;
      micOnRef.current = true;
      setMicOn(true);
      setError(null);
      sendJson({ type: 'mic', on: true });
    } catch (err) {
      // A capture that started but failed to wire must not leave a live track.
      releaseMic();
      if (!aliveRef.current) return;
      micOnRef.current = false;
      setMicOn(false);
      setError(errorMessage(err, 'The microphone could not be started.'));
    }
  }, [beginMic, releaseMic, sendJson]);

  // --- vision ----------------------------------------------------------------------------

  const stopVideoTracks = (media: MediaStream | null) => {
    media?.getTracks().forEach((track) => track.stop());
  };

  const startVideo = useCallback(async (kind: Exclude<LiveVideoSource, 'none'>) => {
    const media = navigator.mediaDevices;
    if (!media) {
      setError('Camera and screen capture are unavailable on this origin.');
      return;
    }
    try {
      const captured = kind === 'camera'
        ? await media.getUserMedia({ video: true })
        : await media.getDisplayMedia?.({ video: true });
      if (!captured) {
        setError('Screen capture is unavailable in this browser.');
        return;
      }
      if (!aliveRef.current) {
        stopVideoTracks(captured);
        return;
      }
      stopVideoTracks(streamRef.current);
      streamRef.current = captured;
      setStream(captured);
      setVideoSource(kind);
      setError(null);
    } catch (err) {
      setError(errorMessage(err, 'The video source could not be started.'));
    }
  }, []);

  const startCamera = useCallback(() => startVideo('camera'), [startVideo]);
  const startScreenShare = useCallback(() => startVideo('screen'), [startVideo]);

  const stopVideo = useCallback(() => {
    stopVideoTracks(streamRef.current);
    streamRef.current = null;
    setStream(null);
    setVideoSource('none');
  }, []);

  const sendFrame = useCallback((video: HTMLVideoElement): boolean => {
    if (typeof document === 'undefined' || videoSourceRef.current === 'none') return false;
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    const sourceWidth = video.videoWidth;
    const sourceHeight = video.videoHeight;
    if (!sourceWidth || !sourceHeight) return false;
    const canvas = document.createElement('canvas');
    let scale = Math.min(1, 1024 / Math.max(sourceWidth, sourceHeight));
    let quality = 0.82;
    let base64 = '';
    for (let attempt = 0; attempt < 6; attempt += 1) {
      canvas.width = Math.max(1, Math.round(sourceWidth * scale));
      canvas.height = Math.max(1, Math.round(sourceHeight * scale));
      const context = canvas.getContext('2d');
      if (!context) return false;
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      base64 = dataUrl.includes(',') ? dataUrl.slice(dataUrl.indexOf(',') + 1) : '';
      if (base64.length > 0 && base64.length <= MAX_FRAME_BASE64) break;
      if (base64.length === 0) return false;
      // Shrink first, then lower the quality, until it fits the channel.
      if (scale > 0.35) {
        scale *= 0.75;
      } else {
        quality = Math.max(0.4, quality - 0.12);
      }
    }
    if (!base64 || base64.length > MAX_FRAME_BASE64) {
      setError('The captured frame exceeds the 256 KiB live limit.');
      return false;
    }
    sendJson({ type: 'frame', mime: 'image/jpeg', dataBase64: base64 });
    sendJson({ type: 'commit', image: true });
    return true;
  }, [sendJson]);

  const interrupt = useCallback(() => {
    clearPlayback();
    sendJson({ type: 'cancel', v: 1 });
  }, [clearPlayback, sendJson]);

  // --- lifecycle -------------------------------------------------------------------------

  const teardown = useCallback(
    (resetState: boolean) => {
      releaseMic();
      stopVideoTracks(streamRef.current);
      streamRef.current = null;
      clearPlayback();
      const playCtx = playbackContextRef.current;
      playbackContextRef.current = null;
      if (playCtx && playCtx.state !== 'closed') void playCtx.close().catch(() => {});
      for (const timer of renderTimersRef.current.values()) clearTimeout(timer);
      renderTimersRef.current.clear();
      pendingMicRef.current = new Uint8Array(0);
      const ws = wsRef.current;
      wsRef.current = null;
      if (ws) {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        try {
          ws.close(1000, 'client hangup');
        } catch {
          // Already closing.
        }
      }
      if (resetState) {
        setStatus('idle');
        setError(null);
        setMicOn(false);
        setVideoSource('none');
        setStream(null);
        setTranscript([]);
        setArPrimitives([]);
      }
    },
    [clearPlayback, releaseMic],
  );

  const disconnect = useCallback(() => teardown(true), [teardown]);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      teardown(false);
    };
  }, [teardown]);

  // Mid-session approval change: the server routes `approvalMode` and echoes
  // the effective mode. Sent only when the socket is open (hello carried it).
  const previousApprovalModeRef = useRef(approvalMode);
  useEffect(() => {
    if (approvalMode === previousApprovalModeRef.current) return;
    previousApprovalModeRef.current = approvalMode;
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      sendJson({ type: 'approvalMode', mode: approvalMode });
    }
  }, [approvalMode, sendJson]);

  // Vision toggle: `ar` is a versioned frame (v:1) or the server ignores it.
  const previousVideoSourceRef = useRef(videoSource);
  useEffect(() => {
    if (videoSource === previousVideoSourceRef.current) return;
    previousVideoSourceRef.current = videoSource;
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      sendJson({ type: 'ar', v: 1, on: videoSource !== 'none' });
    }
  }, [videoSource, sendJson]);

  return {
    status,
    error,
    micOn,
    videoSource,
    stream,
    transcript,
    arPrimitives,
    secureContextSupported,
    connect,
    disconnect,
    toggleMic,
    startCamera,
    startScreenShare,
    stopVideo,
    sendFrame,
    interrupt,
  };
}
