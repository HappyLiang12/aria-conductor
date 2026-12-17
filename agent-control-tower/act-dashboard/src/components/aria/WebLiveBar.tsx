import { useEffect, useRef, useState } from 'react';
import type { ApprovalMode } from '../../types';
import { useAriaLive, type AriaLiveStatus } from '../../hooks/useAriaLive';
import { openConfigure } from '../../api/errorPresentation';
import { getLiveCredentials } from '../../api/liveCredentials';
import { LiveVideoOverlay } from './LiveVideoOverlay';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';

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
  const [dismissedError, setDismissedError] = useState<string | null>(null);
  const [credentialsUnavailable, setCredentialsUnavailable] = useState(false);

  useEffect(() => {
    const video = videoRef.current;
    if (video) video.srcObject = live.stream;
  }, [live.stream]);

  useEffect(() => {
    let active = true;
    getLiveCredentials()
      .then((metadata) => { if (active) setCredentialsUnavailable(!metadata.configured); })
      .catch(() => { /* preflight is advisory; Go live still reports the real error */ });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!live.error) setDismissedError(null);
  }, [live.error]);

  const openLiveConfigure = () => {
    openConfigure('llm');
    window.setTimeout(() => {
      document.querySelector('[data-testid="live-credentials-card"]')?.scrollIntoView({ block: 'center' });
    }, 250);
  };

  const goLive = live.status === 'idle' || live.status === 'error';
  const connected = live.status === 'ready';
  const hasVideo = live.videoSource !== 'none';

  return (
    <div
      data-testid="web-live-bar"
      className="mc-live flex min-w-0 flex-wrap items-center gap-1.5 rounded-md border border-border bg-muted/30 px-2 py-1"
    >
      <Badge
        variant="outline"
        data-testid="web-live-status"
        aria-live="polite"
        title={credentialsUnavailable && live.status === 'idle'
          ? 'DashScope Live credentials are not configured'
          : undefined}
        className={`rounded-sm px-2 py-0.5 text-xs leading-[18px] font-medium tracking-normal normal-case ${STATUS_CLASSES[live.status]}`}
      >
        {credentialsUnavailable && live.status === 'idle'
          ? 'Live unavailable'
          : STATUS_LABELS[live.status]}
      </Badge>

      {goLive ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-7 px-2 text-xs"
          onClick={() => { setDismissedError(null); live.connect(); }}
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
        <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={live.disconnect}>
          Hang up
        </Button>
      )}

      {connected && (
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 px-2 text-xs"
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
            className="h-7 px-2 text-xs"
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
            className="h-7 px-2 text-xs"
            aria-pressed={live.videoSource === 'screen'}
            aria-label={live.videoSource === 'screen' ? 'Stop screen share' : 'Share screen'}
            onClick={() => {
              if (live.videoSource === 'screen') live.stopVideo();
              else void live.startScreenShare();
            }}
          >
            Screen
          </Button>
        </div>
      )}

      {hasVideo && connected && (
        <Button
          type="button"
          size="sm"
          className="h-7 px-2 text-xs"
          onClick={() => {
            if (videoRef.current) live.sendFrame(videoRef.current);
          }}
        >
          Send frame
        </Button>
      )}

      {live.status === 'ready' && (
        <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={live.interrupt}>
          Interrupt
        </Button>
      )}

      {hasVideo && connected && (
        <div className="relative w-32 overflow-hidden rounded-md border border-border bg-black">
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
        <div className="w-full text-xs leading-[18px] text-warning" role="status">
          Live needs HTTPS (or localhost) for microphone, camera and screen capture.
        </div>
      )}

      {live.error && dismissedError !== live.error && (
        <div
          role="alert"
          className="flex w-full min-w-0 items-center gap-1.5 rounded border border-destructive/40 bg-destructive/10 px-2 py-1 text-xs leading-[18px] text-destructive"
        >
          <span className="min-w-0 flex-1 truncate" title={live.error}>
            {credentialsUnavailable || /live bridge unavailable/i.test(live.error)
              ? 'Live unavailable — DashScope Live credentials are not configured.'
              : `Live unavailable — ${live.error}`}
          </span>
          {(credentialsUnavailable || /live bridge unavailable/i.test(live.error)) && (
            <Button type="button" size="xs" variant="outline" onClick={openLiveConfigure}>
              Open Configure
            </Button>
          )}
          <button
            type="button"
            aria-label="Dismiss live error"
            className="shrink-0 px-1 text-sm leading-none"
            onClick={() => setDismissedError(live.error)}
          >
            ×
          </button>
        </div>
      )}
    </div>
  );
}

export default WebLiveBar;
