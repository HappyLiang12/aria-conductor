import { useEffect, useRef } from 'react';
import type { ApprovalMode } from '../../types';
import { useAriaLive, type AriaLiveStatus } from '../../hooks/useAriaLive';
import { openConfigure } from '../../api/errorPresentation';
import { LiveVideoOverlay } from './LiveVideoOverlay';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { StateNotice } from '../StateNotice';

/**
 * The web live control bar (Phase 3.2): connect/hang up, microphone, camera,
 * screen share and a one-shot frame snapshot, with the live transcript's status
 * as a badge and a compact video preview drawer that carries the AR overlay.
 *
 * The bar owns its `useAriaLive` instance; nothing connects until Go live is
 * pressed, so mounting it (e.g. on `/aria`) has no network or device side
 * effect. On a non-secure remote origin the controls explain why the devices
 * are unavailable instead of failing silently.
 */

const STATUS_LABELS: Readonly<Record<AriaLiveStatus, string>> = {
  idle: 'Live off',
  connecting: 'Connecting…',
  ready: 'Live',
  error: 'Live error',
};

const STATUS_CLASSES: Readonly<Record<AriaLiveStatus, string>> = {
  idle: 'border-border bg-muted text-muted-foreground',
  connecting: 'border-warning/40 bg-warning/10 text-warning',
  ready: 'border-success/40 bg-success/10 text-success',
  error: 'border-destructive/40 bg-destructive/10 text-destructive',
};

export interface WebLiveBarProps {
  conversationId: string;
  approvalMode: ApprovalMode;
  /**
   * A text turn is running. Starting Live mid-turn would interleave two
   * operators' audio with one assistant thread, so the control is disabled
   * until the reply settles or is stopped.
   */
  chatBusy?: boolean;
}

export function WebLiveBar({ conversationId, approvalMode, chatBusy = false }: WebLiveBarProps) {
  const live = useAriaLive({ conversationId, approvalMode });
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (video) video.srcObject = live.stream;
  }, [live.stream]);

  const goLive = live.status === 'idle' || live.status === 'error';
  const connected = live.status === 'ready';
  const hasVideo = live.videoSource !== 'none';

  return (
    <div
      data-testid="web-live-bar"
      className="mc-live flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted/30 px-2 py-1.5"
    >
      <Badge
        variant="outline"
        data-testid="web-live-status"
        aria-live="polite"
        className={`rounded-sm px-2 py-0.5 text-xs leading-[18px] font-medium tracking-normal normal-case ${STATUS_CLASSES[live.status]}`}
      >
        {STATUS_LABELS[live.status]}
      </Badge>

      {goLive ? (
        <Button
          type="button"
          size="sm"
          onClick={live.connect}
          disabled={chatBusy}
          title={
            chatBusy
              ? 'Finish or stop the current reply before starting Live'
              : undefined
          }
        >
          Go live
        </Button>
      ) : (
        <Button type="button" size="sm" variant="outline" onClick={live.disconnect}>
          Hang up
        </Button>
      )}

      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={!connected}
        aria-pressed={live.micOn}
        aria-label={live.micOn ? 'Mute microphone' : 'Unmute microphone'}
        onClick={() => { void live.toggleMic(); }}
      >
        {live.micOn ? 'Mic on' : 'Mic off'}
      </Button>

      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={!connected}
        aria-pressed={live.videoSource === 'camera'}
        aria-label={live.videoSource === 'camera' ? 'Stop camera' : 'Start camera'}
        onClick={() => {
          if (live.videoSource === 'camera') live.stopVideo();
          else void live.startCamera();
        }}
      >
        Camera
      </Button>

      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={!connected}
        aria-pressed={live.videoSource === 'screen'}
        aria-label={live.videoSource === 'screen' ? 'Stop screen share' : 'Share screen'}
        onClick={() => {
          if (live.videoSource === 'screen') live.stopVideo();
          else void live.startScreenShare();
        }}
      >
        Screen
      </Button>

      {hasVideo && connected && (
        <Button
          type="button"
          size="sm"
          onClick={() => {
            if (videoRef.current) live.sendFrame(videoRef.current);
          }}
        >
          Send frame
        </Button>
      )}

      {live.status === 'ready' && (
        <Button type="button" size="sm" variant="ghost" onClick={live.interrupt}>
          Interrupt
        </Button>
      )}

      {hasVideo && (
        <div className="relative w-44 overflow-hidden rounded-md border border-border bg-black">
          <video
            ref={videoRef}
            data-testid="web-live-preview"
            className="block aspect-video w-full object-cover"
            autoPlay
            muted
            playsInline
          />
          <LiveVideoOverlay primitives={live.arPrimitives} />
        </div>
      )}

      {!live.secureContextSupported && (
        <div className="w-full">
          <StateNotice
            kind="error"
            title="Live needs a secure origin"
            message="Microphone, camera and screen capture require HTTPS (or localhost). Open the dashboard over HTTPS to use live voice and vision."
          />
        </div>
      )}

      {live.error && (
        <div className="w-full space-y-2">
          <StateNotice kind="error" title="Live session" message={live.error} />
          {/* The backend keeps the terse "live bridge unavailable" wire message
              (contract tests pin it); the fix an operator needs is credentials,
              so it is stated here beside a direct route to the provider config. */}
          {/live bridge unavailable/i.test(live.error) && (
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted/30 px-2.5 py-2 text-xs leading-[18px] text-muted-foreground">
              <span>
                DashScope Live credentials are not configured. Add them in Configure → LLM Providers.
              </span>
              <Button type="button" size="sm" variant="outline" onClick={() => openConfigure('llm')}>
                Open Configure
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default WebLiveBar;
