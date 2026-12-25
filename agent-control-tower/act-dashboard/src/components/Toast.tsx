import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { FocusEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useWebSocketContext } from './Layout';
import { eventLabel } from '../utils/eventLabels';
import { routeForNotificationType } from '../utils/notificationRoutes';
import { Button } from './ui/button';
import { Card } from './ui/card';

/** One bounded notification summary: a semantic kind + destination, never a log. */
interface ToastGroup {
  /** Semantic kind plus resolved destination; unrouted kinds keep their own bucket. */
  key: string;
  /** Operator-facing primary line: the latest safe message for this kind. */
  title: string;
  /** Latest safe secondary line (an aria.notification title). */
  detail?: string;
  /** Deliveries folded into this summary; duplicates and noise are not counted. */
  count: number;
  /** Known destination opened by the View action, when one exists. */
  route: string | null;
  /** Informational summaries expire; failure summaries stay until dismissed. */
  autoDismiss: boolean;
  /** Latest text that arrived while the group held focus; applied on blur. */
  pending?: { title?: string; detail?: string };
}

interface GroupMeta {
  key: string;
  title: string;
  route: string | null;
}

interface GroupTimer {
  timeout: ReturnType<typeof setTimeout> | null;
  startedAt: number;
  remaining: number;
}

/** Visible summary groups; the rest stay behind an explicit disclosure. */
const MAX_VISIBLE_GROUPS = 3;
const AUTO_DISMISS_MS = 6000;
/** Unknown fine-grained notification kinds share one finite summary. */
const OTHER_NOTIFICATIONS_KEY = 'other::';
const OTHER_NOTIFICATIONS_TITLE = 'Other notifications';

// Only user-relevant events surface as summaries; internal lifecycle noise
// (run.started, kanban.*, run.iteration, ...) updates data silently.
// Mirrors the event types actually broadcast by EventBroadcastListener.
const TOAST_WORTHY = new Set([
  'run.completed',
  'run.failed',
  'approval.requested',
  'approval.decided',
  'approval.expired',
  'knowledge.submitted',
  'knowledge.approved',
  'knowledge.retired',
  'report.generated',
  'report.amended',
  'aria.notification',
  'audit.HOUSEKEEPING_EXECUTED',
]);

/** Window in which an identical Run Failed toast is treated as a duplicate frame. */
const FAILURE_DEDUP_WINDOW_MS = 5000;
const RUN_FAILED_TITLE = 'Run Failed';

function isFailureTitle(title: string): boolean {
  return title.trim().toLowerCase() === RUN_FAILED_TITLE.toLowerCase();
}

/**
 * A failed run reaches the dashboard twice (the `run.completed` FAILED frame
 * and the persisted `aria.notification` for the same run). Both render as
 * "Run Failed", so identity is the run id when present, else the rendered
 * message; the caller deduplicates across the two channels.
 */
function failureSignature(
  type: string,
  payload: Record<string, unknown> | undefined,
  meta: GroupMeta,
): string | null {
  const isFailure = type === 'run.failed'
    || (type === 'run.completed' && payload?.status === 'FAILED')
    || (type === 'aria.notification' && payload?.type === 'run.failed')
    || isFailureTitle(meta.title);
  if (!isFailure) return null;
  const runId = typeof payload?.runId === 'string' && payload.runId
    ? payload.runId
    : typeof payload?.resourceId === 'string' && payload.resourceId
      ? payload.resourceId
      : '';
  return runId ? `run-failed:${runId}` : `run-failed:${meta.title.trim().toLowerCase()}`;
}

// Failures arrive as run.completed with payload.status — derive a truthful label.
function toastMessage(type: string, payload: Record<string, unknown> | undefined): string {
  const status = typeof payload?.status === 'string' ? payload.status : undefined;
  if (type === 'run.completed' && status && status !== 'COMPLETED') {
    return `Run ${status.charAt(0)}${status.slice(1).toLowerCase()}`;
  }
  return eventLabel(type);
}

/**
 * A fine-grained notification kind is known only when it has an operator-facing
 * label (or a route). Everything else folds into one "Other notifications"
 * summary instead of minting an unlimited group key from producer data.
 */
function isKnownNotificationKind(kind: string): boolean {
  return eventLabel(kind) !== kind || routeForNotificationType(kind) !== null;
}

/**
 * UX-01 grouping: ordinary events group by `event.type`; `aria.notification`
 * groups by its fine-grained `payload.type` — never the coarse `resourceType`
 * (RUN/APPROVAL/... has no route and would merge unrelated kinds). The group
 * key is the semantic kind plus the resolved destination, so it stays finite.
 */
function groupForEvent(
  type: string,
  payload: Record<string, unknown> | undefined,
): { meta: GroupMeta; detail?: string } {
  if (type === 'aria.notification') {
    const fineType = typeof payload?.type === 'string' ? payload.type : '';
    const title = typeof payload?.title === 'string' && payload.title ? payload.title : 'Notification';
    if (fineType && isKnownNotificationKind(fineType)) {
      const route = routeForNotificationType(fineType);
      return {
        meta: { key: `${fineType}::${route ?? ''}`, title: eventLabel(fineType), route },
        detail: title,
      };
    }
    return {
      meta: { key: OTHER_NOTIFICATIONS_KEY, title: OTHER_NOTIFICATIONS_TITLE, route: null },
      detail: title,
    };
  }
  const route = routeForNotificationType(type);
  return { meta: { key: `${type}::${route ?? ''}`, title: toastMessage(type, payload), route } };
}

/** The summary key owning a focused/blurred descendant, or null. */
function groupKeyFromTarget(target: EventTarget | null): string | null {
  const el = target instanceof Element ? target.closest('[data-toast-group]') : null;
  return el?.getAttribute('data-toast-group') ?? null;
}

/**
 * Notification summaries (UX-01).
 *
 * Lifecycle contract:
 * - informational summaries auto-dismiss after 6s (paused while hovered or
 *   focused); failure summaries stay until dismissed or cleared;
 * - the operator can also dismiss a summary explicitly, and dismissing clears
 *   the local summary only — persisted notifications stay read/unread in the
 *   notification centre;
 * - one bounded summary per semantic kind + known destination: ordinary events
 *   key on `event.type`, `aria.notification` keys on the fine-grained
 *   `payload.type` (never `resourceType`), unknown fine-grained kinds share one
 *   "Other notifications" summary, and non-allowlisted outer events stay out;
 * - each summary keeps the latest safe text and a delivery count only;
 * - at most five groups are visible; "More notifications" discloses the rest;
 * - a burst never reorders groups, and the focused group keeps its controls and
 *   text until focus leaves; count updates may aggregate while focused and the
 *   latest text is applied on blur;
 * - `role="status" aria-live="polite"`: announcements are polite and focus is
 *   never moved by the component;
 * - `aria.notification` summaries only offer View when the fine-grained type
 *   resolves to a route — never an action whose click can be a no-op.
 */
export function Toast() {
  const [groups, setGroups] = useState<ToastGroup[]>([]);
  const [expanded, setExpanded] = useState(false);
  // Synchronous mirror: bursts deliver several frames in one tick before React
  // renders, so grouping must read the current summaries without waiting.
  const groupsRef = useRef<ToastGroup[]>([]);
  const focusedKeyRef = useRef<string | null>(null);
  const hoveredRef = useRef(false);
  const timersRef = useRef(new Map<string, GroupTimer>());
  const { subscribe } = useWebSocketContext();
  const shownIds = useRef(new Set<string>());
  const recentFailuresRef = useRef(new Map<string, number>());
  const moreId = useId();
  const navigate = useNavigate();

  const dismissGroup = useCallback((key: string) => {
    const timer = timersRef.current.get(key);
    if (timer?.timeout !== null && timer?.timeout !== undefined) clearTimeout(timer.timeout);
    timersRef.current.delete(key);
    if (focusedKeyRef.current === key) focusedKeyRef.current = null;
    const next = groupsRef.current.filter((g) => g.key !== key);
    if (next.length === 0) hoveredRef.current = false;
    groupsRef.current = next;
    setGroups(next);
  }, []);

  const armGroupTimer = useCallback((key: string, delay: number) => {
    const existing = timersRef.current.get(key);
    if (existing?.timeout !== null && existing?.timeout !== undefined) clearTimeout(existing.timeout);
    if (delay <= 0) {
      timersRef.current.delete(key);
      dismissGroup(key);
      return;
    }
    const startedAt = Date.now();
    const timeout = setTimeout(() => {
      const current = timersRef.current.get(key);
      if (!current) return;
      if (hoveredRef.current || focusedKeyRef.current === key) {
        current.timeout = null;
        current.remaining = 0;
        return;
      }
      timersRef.current.delete(key);
      dismissGroup(key);
    }, delay);
    timersRef.current.set(key, { timeout, startedAt, remaining: delay });
  }, [dismissGroup]);

  const pauseGroupTimer = useCallback((key: string) => {
    const entry = timersRef.current.get(key);
    if (!entry || entry.timeout === null) return;
    clearTimeout(entry.timeout);
    const elapsed = Date.now() - entry.startedAt;
    entry.remaining = Math.max(0, entry.remaining - elapsed);
    entry.timeout = null;
  }, []);

  const resumeGroupTimer = useCallback((key: string) => {
    const entry = timersRef.current.get(key);
    if (!entry || entry.timeout !== null) return;
    if (hoveredRef.current || focusedKeyRef.current === key) return;
    const group = groupsRef.current.find((g) => g.key === key);
    if (!group || !group.autoDismiss) {
      timersRef.current.delete(key);
      return;
    }
    armGroupTimer(key, entry.remaining);
  }, [armGroupTimer]);

  const pauseAllTimers = useCallback(() => {
    for (const key of Array.from(timersRef.current.keys())) pauseGroupTimer(key);
  }, [pauseGroupTimer]);

  const resumeAllTimers = useCallback(() => {
    for (const key of Array.from(timersRef.current.keys())) resumeGroupTimer(key);
  }, [resumeGroupTimer]);

  const mergeGroup = useCallback((meta: GroupMeta, detail: string | undefined, autoDismiss: boolean) => {
    const current = groupsRef.current;
    const idx = current.findIndex((g) => g.key === meta.key);
    let next: ToastGroup[];
    let effectiveAutoDismiss = autoDismiss;

    if (idx === -1) {
      next = [...current, { ...meta, detail, count: 1, autoDismiss }];
    } else {
      const existing = current[idx];
      const focused = focusedKeyRef.current === existing.key;
      effectiveAutoDismiss = existing.autoDismiss && autoDismiss;
      next = current.slice();
      if (focused) {
        // Keep the focused group's text and controls stable; aggregate the
        // count now and hold the latest text until focus leaves this group.
        next[idx] = {
          ...existing,
          autoDismiss: effectiveAutoDismiss,
          count: existing.count + 1,
          pending:
            detail !== undefined
              ? { ...existing.pending, detail }
              : { ...existing.pending, title: meta.title },
        };
      } else if (detail !== undefined) {
        // aria.notification updates the latest safe secondary line only; an
        // ordinary event of the same kind owns the primary event message.
        next[idx] = {
          ...existing,
          autoDismiss: effectiveAutoDismiss,
          count: existing.count + 1,
          detail,
        };
      } else {
        next[idx] = {
          ...existing,
          autoDismiss: effectiveAutoDismiss,
          count: existing.count + 1,
          title: meta.title,
        };
      }
    }

    groupsRef.current = next;
    setGroups(next);

    const previous = timersRef.current.get(meta.key);
    if (previous?.timeout !== null && previous?.timeout !== undefined) clearTimeout(previous.timeout);
    timersRef.current.delete(meta.key);
    if (effectiveAutoDismiss) {
      if (hoveredRef.current || focusedKeyRef.current === meta.key) {
        timersRef.current.set(meta.key, {
          timeout: null,
          startedAt: Date.now(),
          remaining: AUTO_DISMISS_MS,
        });
      } else {
        armGroupTimer(meta.key, AUTO_DISMISS_MS);
      }
    }
  }, [armGroupTimer]);

  const clearAll = useCallback(() => {
    for (const timer of timersRef.current.values()) {
      if (timer.timeout !== null) clearTimeout(timer.timeout);
    }
    timersRef.current.clear();
    focusedKeyRef.current = null;
    hoveredRef.current = false;
    groupsRef.current = [];
    setGroups([]);
    setExpanded(false);
  }, []);

  /** Apply the latest text that arrived while a group held focus. */
  const applyPending = useCallback((key: string) => {
    const current = groupsRef.current;
    const idx = current.findIndex((g) => g.key === key);
    if (idx === -1) return;
    const existing = current[idx];
    if (!existing.pending) return;
    const next = current.slice();
    next[idx] = {
      ...existing,
      title: existing.pending.title ?? existing.title,
      detail: existing.pending.detail ?? existing.detail,
      pending: undefined,
    };
    groupsRef.current = next;
    setGroups(next);
  }, []);

  const onFocusCapture = (e: FocusEvent<HTMLDivElement>) => {
    const key = groupKeyFromTarget(e.target);
    if (key !== null) {
      focusedKeyRef.current = key;
      pauseGroupTimer(key);
    }
  };

  const onBlurCapture = (e: FocusEvent<HTMLDivElement>) => {
    const key = groupKeyFromTarget(e.target);
    if (key === null || focusedKeyRef.current !== key) return;
    // Moving focus to another control inside the same summary keeps it focused.
    const groupEl = e.target instanceof Element ? e.target.closest('[data-toast-group]') : null;
    const nextTarget = e.relatedTarget;
    if (nextTarget instanceof Node && groupEl?.contains(nextTarget)) return;
    focusedKeyRef.current = null;
    applyPending(key);
    resumeGroupTimer(key);
  };

  useEffect(() => () => {
    for (const timer of timersRef.current.values()) {
      if (timer.timeout !== null) clearTimeout(timer.timeout);
    }
    timersRef.current.clear();
  }, []);

  // Consume every frame via subscribe: run lifecycle frames arrive in bursts
  // (run.started / kanban.* / run.completed within milliseconds) and reading
  // only `lastMessage` loses the toast-worthy frame whenever React coalesces
  // the burst into one render (regression test: "run lifecycle arrives as one
  // burst"). Grouping never drops an accepted delivery: it folds into counts.
  useEffect(() => {
    const sub = subscribe((event) => {
      if (!TOAST_WORTHY.has(event.type)) return;
      try {
        if (event.type === 'aria.notification') {
          const notifId = typeof event.payload?.id === 'string' ? event.payload.id : '';
          if (notifId) {
            if (shownIds.current.has(notifId)) return;
            shownIds.current.add(notifId);
          }
        }
        const { meta, detail } = groupForEvent(event.type, event.payload);
        const failure = failureSignature(event.type, event.payload, meta);
        if (failure !== null) {
          const now = Date.now();
          const recent = recentFailuresRef.current;
          for (const [signature, at] of recent) {
            if (now - at > FAILURE_DEDUP_WINDOW_MS) recent.delete(signature);
          }
          // A Run Failed summary already on screen (or its held pending text)
          // owns the failure surface: a second copy from the other channel or
          // a duplicate frame must not stack another error card.
          const activeFailure = groupsRef.current.some((group) =>
            isFailureTitle(group.title)
            || (group.pending?.title !== undefined && isFailureTitle(group.pending.title)),
          );
          if (activeFailure || recent.has(failure)) return;
          recent.set(failure, now);
        }
        mergeGroup(meta, detail, failure === null);
      } catch {
        // Silently ignore malformed events.
      }
    });
    return () => sub.unsubscribe();
  }, [subscribe, mergeGroup]);

  if (groups.length === 0) return null;

  const visibleGroups = groups.slice(0, MAX_VISIBLE_GROUPS);
  const hiddenGroups = groups.slice(MAX_VISIBLE_GROUPS);

  const renderGroup = (group: ToastGroup) => (
    <Card
      key={group.key}
      size="sm"
      className="toast-item pointer-events-auto min-w-[300px] max-w-[calc(100vw-2rem)] shadow-lg ring-foreground/15 focus-within:ring-2 focus-within:ring-ring"
      data-toast-id={group.key}
      data-toast-group={group.key}
      data-toast-count={group.count}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="toast-message text-sm text-card-foreground">{group.title}</span>
            {group.count > 1 && (
              <span
                className="toast-count shrink-0 rounded-sm bg-muted px-1 text-xs leading-5 text-muted-foreground"
                aria-label={`${group.count} notifications`}
              >
                {group.count}
              </span>
            )}
          </div>
          {group.detail !== undefined && group.detail !== group.title && (
            <div className="toast-detail mt-0.5 truncate text-xs text-muted-foreground">
              {group.detail}
            </div>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {group.route && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => navigate(group.route as string)}
            >
              View
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="toast-dismiss"
            aria-label={`Dismiss ${group.title}`}
            onClick={() => dismissGroup(group.key)}
          >
            <span aria-hidden="true">×</span>
          </Button>
        </div>
      </div>
    </Card>
  );

  return (
    <div
      className="toast-container pointer-events-none fixed bottom-4 left-4 z-[9999] flex max-w-[calc(100vw-2rem)] flex-col items-start gap-2 sm:bottom-6 sm:left-6"
      role="status"
      aria-live="polite"
      onMouseEnter={() => {
        hoveredRef.current = true;
        pauseAllTimers();
      }}
      onMouseLeave={() => {
        hoveredRef.current = false;
        resumeAllTimers();
      }}
      onFocusCapture={onFocusCapture}
      onBlurCapture={onBlurCapture}
    >
      {visibleGroups.map(renderGroup)}
      {hiddenGroups.length > 0 && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          // The stack is click-through (pointer-events-none); the disclosure is
          // a top-level control like the cards and Clear all, so it must opt
          // back in or it can never be clicked.
          className="toast-more pointer-events-auto"
          aria-expanded={expanded}
          aria-controls={expanded ? moreId : undefined}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? 'Fewer notifications' : 'More notifications'}
        </Button>
      )}
      {expanded && hiddenGroups.length > 0 && (
        <div id={moreId} className="flex flex-col gap-2">
          {hiddenGroups.map(renderGroup)}
        </div>
      )}
      {groups.length > 0 && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="toast-clear-all pointer-events-auto"
          onClick={clearAll}
        >
          Clear all
        </Button>
      )}
    </div>
  );
}
