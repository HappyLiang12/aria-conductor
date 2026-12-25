import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAui, useAuiState, type AssistantClient, type MessageState, type ThreadMessageLike } from '@assistant-ui/react';
import { streamMessage, type StreamError, type StreamErrorDetail } from '../api/aria';
import {
  deleteConversation,
  getConversationActiveRun,
  getConversationTimeline,
  getLatestConversation,
  listConversations,
  renameConversation,
  type ConversationActiveRun,
  type ConversationListItem,
  type TimelineEntry,
} from '../api/ariaConversations';
import { cancelRun } from '../api/runs';
import { listMemoryProposals, type MemoryProposalView } from '../api/memory';
import { useSlashCommands } from '../hooks/useSlashCommands';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { sortByRecentActivity } from '../utils/conversationOrder';
import SlashCommandMenu from '../components/SlashCommandMenu';
import { ApprovalModeControl } from '../components/approval/ApprovalModeControl';
import { WebLiveBar } from '../components/aria/WebLiveBar';
import { AriaProposalCard } from '../components/AriaProposalCard';
import type { PanelItem } from '../components/ariaPanelState';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { StateNotice } from '../components/StateNotice';
import { Button } from '../components/ui/button';
import type { ApprovalMode } from '../types';
import { useWebSocketContext } from '../components/Layout';
import { ConversationSidebar } from '../components/main-chat/ConversationSidebar';
import { ProgressTimeline } from '../components/main-chat/ProgressTimeline';
import { useLiveProgress } from '../components/main-chat/useLiveProgress';
import { createAriaAdapter, type AriaAdapter } from '../chat/ariaAdapter';
import { AriaRuntimeProvider } from '../chat/AriaRuntimeProvider';
import { AriaThread, activeApprovalSeeds } from '../chat/AriaThread';
import { PendingApprovalWatcher } from '../components/chat/PendingApprovalWatcher';
import { StagedProgress } from '../components/aria/StagedProgress';
import { DEFAULT_APPROVAL_MODE } from '../utils/approvalMode';
import { sanitizeTechnicalText } from '../utils/reference';

const CLIENT_TIMEOUT_MS = 600_000; // Matches the backend SSE timeout (aria.sse.timeout.ms).

/**
 * The approval authority of a chat is stored per conversation, so reopening a
 * conversation keeps the choice that was made for it. A new chat starts at the
 * safe ASK confirmation default; the uppercase REST enum is what travels on the
 * stream, and the selector offers a one-click switch to AUTO.
 */
const APPROVAL_MODE_STORAGE_PREFIX = 'aria:approval-mode:';
const APPROVAL_MODES: readonly string[] = ['ASK', 'AUTO', 'FULL'];
/** The chip/segment wording, shared by the control and the active-run hint. */
const APPROVAL_MODE_LABELS: Record<ApprovalMode, string> = {
  ASK: 'Ask',
  AUTO: 'Auto',
  FULL: 'Full',
};

function approvalModeKey(conversationId: string): string {
  return `${APPROVAL_MODE_STORAGE_PREFIX}${conversationId}`;
}

/** The conversation's stored mode; absent, unreadable or unknown means AUTO. */
function readApprovalMode(conversationId: string): ApprovalMode {
  try {
    const raw = window.localStorage.getItem(approvalModeKey(conversationId));
    return raw !== null && APPROVAL_MODES.includes(raw) ? (raw as ApprovalMode) : DEFAULT_APPROVAL_MODE;
  } catch {
    // Private mode / disabled storage: the in-memory choice still works.
    return DEFAULT_APPROVAL_MODE;
  }
}

function writeApprovalMode(conversationId: string | null, mode: ApprovalMode): void {
  if (!conversationId) return;
  try {
    window.localStorage.setItem(approvalModeKey(conversationId), mode);
  } catch {
    // Storage is an enhancement; the current selection lives in React state.
  }
}

/**
 * The empty chat's starting points. They fill the composer instead of sending:
 * the operator reviews (and can edit) the prompt before any run exists.
 */
const STARTER_PROMPTS = [
  'Summarize overnight runs',
  'What needs my decision?',
  'Draft a release note',
] as const;

interface ChatHistoryRow {
  role: string;
  content: string;
}

interface Notice {
  title: string;
  message: string;
}

function entryId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `entry-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/**
 * The prior-turn context of one request. The runtime appends the operator's
 * message before the adapter opens the stream and the turn travels as
 * `message`, so the trailing user row is never part of `history`.
 *
 * A failed turn's error text is an artefact of the error surface, not something
 * Aria said: replaying it as assistant context would make the next turn answer
 * its own failure. The pre-rebuild page dropped every errored timeline row; the
 * runtime marks both those seeds and a live adapter failure `incomplete/error`,
 * so that status is the same filter here.
 */
function historyRows(messages: readonly MessageState[]): ChatHistoryRow[] {
  const rows = messages.filter((message) => {
    if (message.role !== 'assistant' || message.status?.type !== 'incomplete') return true;
    return message.status.reason !== 'error';
  }).map((message) => ({
    role: message.role,
    content: message.content
      .filter((part) => part.type === 'text')
      .map((part) => (part.type === 'text' ? part.text : ''))
      .join('\n'),
  }));
  const last = rows[rows.length - 1];
  return last && last.role === 'user' ? rows.slice(0, -1) : rows;
}

/** The persisted row's tool-call marker; the sidebar parser reads the same prefix. */
const TOOL_CALL_PREFIX = 'tool_call:';
const FAILED_RUN_FALLBACK = 'Run failed — check Operations or provider settings.';
const FAILED_TURN_PREFIX = '回合執行失敗：';

function failureCause(source: unknown): string {
  if (typeof source === 'string') return source.trim();
  if (!source || typeof source !== 'object') return '';
  const record = source as Record<string, unknown>;
  for (const key of ['reason', 'message', 'error']) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

/**
 * A failed run with no output must still say something inside the assistant
 * reply bubble instead of rendering empty: prefer the run's own error message,
 * then the shared plain-language fallback.
 */
const GENERIC_FAILURE_CAUSES = new Set([
  'unknown error',
  'unknown',
  'error',
  '原因不明',
  'n/a',
  'null',
  'undefined',
]);
const FAILED_TURN_EN_PREFIX = 'This turn failed:';

interface ApiErrorPayload {
  apiError: boolean;
  message?: string;
  statusCode?: number;
}

function scanApiErrorPayload(value: unknown, out: ApiErrorPayload, depth = 0): void {
  if (depth > 5 || value === null || value === undefined) return;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^[{[]/.test(trimmed)) {
      try {
        scanApiErrorPayload(JSON.parse(trimmed), out, depth + 1);
      } catch {
        // Not JSON: ignore nested text.
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) scanApiErrorPayload(item, out, depth + 1);
    return;
  }
  if (typeof value !== 'object') return;
  const record = value as Record<string, unknown>;
  if (typeof record.name === 'string' && /api.?error/i.test(record.name)) {
    out.apiError = true;
  }
  const status = typeof record.statusCode === 'number'
    ? record.statusCode
    : typeof record.status === 'number'
      ? record.status
      : undefined;
  if (status !== undefined && out.statusCode === undefined) out.statusCode = status;
  for (const key of ['message', 'errorMessage', 'reason', 'detail', 'description', 'title']) {
    const candidate = record[key];
    if (typeof candidate === 'string') {
      const trimmed = candidate.trim();
      if (!trimmed || /^[{[]/.test(trimmed)) {
        scanApiErrorPayload(trimmed, out, depth + 1);
      } else if (out.message === undefined) {
        out.message = trimmed;
      }
    } else if (candidate && typeof candidate === 'object') {
      scanApiErrorPayload(candidate, out, depth + 1);
    }
  }
  for (const key of ['data', 'error', 'cause', 'response', 'body', 'details']) {
    if (key in record) scanApiErrorPayload(record[key], out, depth + 1);
  }
}

function decodeJsonStringFragment(raw: string): string {
  try {
    return JSON.parse(`"${raw}"`) as string;
  } catch {
    return raw.replace(/\\"/g, '"').replace(/\\n/g, ' ').trim();
  }
}

/**
 * A provider failure can arrive as the raw APIError JSON blob (complete or
 * clipped mid-document). Paint plain-language copy instead of JSON syntax:
 * extract the human message and status, name the API-key fix for auth failures,
 * and keep any unknown plain text untouched.
 */
export function humanizeErrorText(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return raw;
  const looksJson = /^[{[]/.test(trimmed)
    || /"name"\s*:\s*"/.test(trimmed)
    || /"(?:message|error|data|statusCode)"\s*:/.test(trimmed);
  if (!looksJson) return raw;

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  const jsonSlice = firstBrace >= 0
    ? (lastBrace > firstBrace ? trimmed.slice(firstBrace, lastBrace + 1) : trimmed.slice(firstBrace))
    : trimmed;
  const payload: ApiErrorPayload = { apiError: false };
  let parsed = false;
  try {
    scanApiErrorPayload(JSON.parse(jsonSlice), payload);
    parsed = true;
  } catch {
    const messageMatch = /"(?:message|errorMessage|reason|detail|description|title)"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(trimmed);
    if (messageMatch) payload.message = decodeJsonStringFragment(messageMatch[1]);
    const statusMatch = /"(?:statusCode|status)"\s*:\s*(\d{3})/.exec(trimmed);
    if (statusMatch) payload.statusCode = Number(statusMatch[1]);
    if (/api.?error/i.test(trimmed)) payload.apiError = true;
  }
  if (!parsed && !payload.apiError && payload.message === undefined && payload.statusCode === undefined) {
    return raw;
  }

  const message = payload.message;
  const status = payload.statusCode;
  const lower = (message ?? '').toLowerCase();
  const authFailure = status === 401 || status === 403
    || /invalid api key|invalid_api_key|incorrect api key|unauthorized|authentication failed/.test(lower);
  if (authFailure) {
    return `The AI service rejected the API key (${status ?? 401}). Check Configure → LLM Providers.`;
  }
  if (message) {
    if (/^the ai service /i.test(message)) return message;
    return `The AI service returned an error: ${message}`;
  }
  if (payload.apiError || status !== undefined) {
    return 'The AI service returned an error. Check Configure → LLM Providers.';
  }
  return raw;
}

function humanizeStreamError(errorDetail: unknown): StreamError {
  if (typeof errorDetail === 'string') return humanizeErrorText(errorDetail);
  if (errorDetail && typeof errorDetail === 'object') {
    const detail = errorDetail as StreamErrorDetail;
    const next: StreamErrorDetail = { ...detail };
    if (typeof detail.message === 'string') next.message = humanizeErrorText(detail.message);
    if (typeof detail.reason === 'string') next.reason = humanizeErrorText(detail.reason);
    return next;
  }
  return errorDetail as StreamError;
}

export function failedRunReplyText(source?: unknown): string {
  let cause = failureCause(source);
  if (cause.startsWith(FAILED_TURN_PREFIX)) {
    cause = cause.slice(FAILED_TURN_PREFIX.length).trim();
  }
  if (cause.toLowerCase().startsWith(FAILED_TURN_EN_PREFIX)) {
    cause = cause.slice(FAILED_TURN_EN_PREFIX.length).trim();
  }
  const humanized = humanizeErrorText(cause);
  const structured = humanized !== cause;
  cause = sanitizeTechnicalText(humanized);
  if (!cause || GENERIC_FAILURE_CAUSES.has(cause.toLowerCase())) {
    return FAILED_RUN_FALLBACK;
  }
  if (structured) return cause;
  return cause.startsWith('Run failed —') ? cause : `Run failed — ${cause}`;
}
const FAILED_TOOL_STATUS = new Set(['FAILED', 'DENIED']);
const RUNNING_TOOL_STATUS = new Set(['PENDING', 'EXECUTING']);

/** One tool card in a seeded transcript: the same part shape the live adapter emits. */
interface SeedToolPart {
  type: 'tool-call';
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
  argsText: string;
  result?: unknown;
  isError?: boolean;
}

type SeedPart = { type: 'text'; text: string } | SeedToolPart;

interface SeedDraft {
  id: string;
  role: 'user' | 'assistant';
  createdAt: Date;
  isError: boolean;
  runId: string;
  parts: SeedPart[];
}

interface SeededCall {
  runId: string;
  part: SeedToolPart;
  resolved: boolean;
}

/**
 * `tool_call: <name> <rawArgs>` as the timeline writes it. The sidebar's
 * `parseToolCall` (ariaPanelState.ts) reads the same text; a row that does not
 * carry the prefix is a tool result.
 */
function parsePersistedToolCall(content: string): { name: string; argsText: string } | null {
  const text = (content ?? '').trim();
  if (!text.startsWith(TOOL_CALL_PREFIX)) return null;
  const rest = text.slice(TOOL_CALL_PREFIX.length).trim();
  if (!rest) return null;
  const separator = rest.search(/\s/);
  if (separator < 0) return { name: rest, argsText: '' };
  return { name: rest.slice(0, separator), argsText: rest.slice(separator + 1).trim() };
}

/** The args object the card carries; unparseable text still shows through `argsText`. */
function parseToolArgs(argsText: string): Record<string, unknown> {
  if (!argsText) return {};
  try {
    const parsed: unknown = JSON.parse(argsText);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Not JSON: the raw args stay on `argsText`, which is what the card shows.
  }
  return {};
}

/** A tool message is still running until every part has a caller or an error. */
function toolMessageStatus(parts: SeedPart[]): ThreadMessageLike['status'] {
  const open = parts.some(
    (part) => part.type === 'tool-call' && part.result === undefined && !part.isError,
  );
  return open ? { type: 'running' } : { type: 'complete', reason: 'stop' };
}

/**
 * The persisted conversation as assistant-ui seed messages. A recorded error
 * stays an errored message, so the thread renders it through its own error
 * surface instead of pretending the turn succeeded.
 *
 * Tool rows restore as `tool-call` parts rather than stringified text, so a
 * reloaded conversation shows the same ToolFallback cards (and raw details) the
 * live turn showed. A call row opens a part; a result row attaches its output
 * to that part by `toolCallId`, falling back to the last still-unresolved tool
 * of the same run for rows written before the id was exposed. A row this parser
 * cannot place keeps the previous text rendering instead of being dropped.
 */
export function toSeedMessages(entries: TimelineEntry[]): ThreadMessageLike[] {
  const drafts: SeedDraft[] = [];
  const calls: SeededCall[] = [];
  // Consecutive tool rows of one run share a message, so their parts group into
  // one strip the way a live turn's cumulative snapshot does.
  let openTool: SeedDraft | null = null;

  const textDraft = (entry: TimelineEntry, index: number): SeedDraft => ({
    id: `${entry.runId || 'timeline'}-${index}`,
    role: entry.role === 'user' ? 'user' : 'assistant',
    createdAt: new Date(entry.timestamp),
    isError: entry.error === true,
    runId: entry.runId,
    parts: [{
      type: 'text',
      text: entry.error
        ? failedRunReplyText(
            entry.content?.trim()
            || (entry as TimelineEntry & { errorMessage?: unknown }).errorMessage,
          )
        : (entry.content ?? ''),
    }],
  });

  entries.forEach((entry, index) => {
    if (entry.role === 'user' || entry.role === 'assistant' || entry.error) {
      drafts.push(textDraft(entry, index));
      openTool = null;
      return;
    }

    const call = parsePersistedToolCall(entry.content);
    if (call) {
      const failed = entry.toolStatus ? FAILED_TOOL_STATUS.has(entry.toolStatus) : false;
      const part: SeedToolPart = {
        type: 'tool-call',
        toolCallId: entry.toolCallId?.trim() ? entry.toolCallId : `${entry.runId || 'timeline'}-call-${index}`,
        toolName: call.name,
        argsText: call.argsText,
        args: parseToolArgs(call.argsText),
        // No result row resolved it and the timeline says it failed: report the
        // failure rather than leaving a running spinner.
        ...(failed ? { isError: true } : {}),
      };
      if (!openTool || openTool.runId !== entry.runId) {
        openTool = {
          id: `${entry.runId || 'timeline'}-${index}`,
          role: 'assistant',
          createdAt: new Date(entry.timestamp),
          isError: false,
          runId: entry.runId,
          parts: [],
        };
        drafts.push(openTool);
      }
      openTool.parts.push(part);
      calls.push({ runId: entry.runId, part, resolved: failed });
      return;
    }

    // Any other tool row is the output of a tool of this run.
    const identity = entry.toolCallId?.trim() ? entry.toolCallId : null;
    let target = identity !== null
      ? calls.find((row) => row.part.toolCallId === identity)
      : undefined;
    if (!target) {
      for (let i = calls.length - 1; i >= 0; i -= 1) {
        if (calls[i].runId === entry.runId && !calls[i].resolved) {
          target = calls[i];
          break;
        }
      }
    }
    // A row the timeline still calls PENDING/EXECUTING is not evidence the tool
    // finished, and a part cannot carry a result without claiming completion.
    // Such a row (and one whose call never landed) keeps the text rendering.
    const stillRunning = entry.toolStatus ? RUNNING_TOOL_STATUS.has(entry.toolStatus) : false;
    if (!target || stillRunning) {
      drafts.push(textDraft(entry, index));
      openTool = null;
      return;
    }
    target.part.result = entry.content;
    if (entry.toolStatus ? FAILED_TOOL_STATUS.has(entry.toolStatus) : false) {
      target.part.isError = true;
    }
    target.resolved = true;
  });

  return drafts.map((draft): ThreadMessageLike => {
    const onlyText = draft.parts.every((part) => part.type === 'text');
    if (draft.role === 'user' || onlyText) {
      return {
        id: draft.id,
        role: draft.role,
        content: draft.parts.map((part) => (part.type === 'text' ? part.text : '')).join(''),
        createdAt: draft.createdAt,
        // assistant-ui only carries a status on the assistant side.
        ...(draft.role === 'user'
          ? {}
          : {
            status: draft.isError
              ? { type: 'incomplete', reason: 'error' } as const
              : { type: 'complete', reason: 'stop' } as const,
          }),
      };
    }
    return {
      id: draft.id,
      role: 'assistant',
      // The part shape mirrors the adapter's snapshot; the library declares its
      // content union over literal discriminants, so the projection is asserted once.
      content: draft.parts as unknown as ThreadMessageLike['content'],
      createdAt: draft.createdAt,
      status: toolMessageStatus(draft.parts),
    };
  });
}

/** The approval/question asks the thread already paints as decision cards. */
function approvalIdsInThread(messages: readonly MessageState[]): string[] {
  const ids = new Set<string>();
  for (const message of messages) {
    for (const part of message.content) {
      if (part.type !== 'tool-call') continue;
      const { toolName, args } = part as { toolName?: unknown; args?: { approvalId?: unknown } };
      if (toolName !== '__approval' && toolName !== '__question') continue;
      const id = args?.approvalId;
      if (typeof id === 'string' && id) ids.add(id);
    }
  }
  return [...ids];
}

/**
 * Bridges the runtime the provider owns to the page: the page's composer sends
 * through `auiRef`, and the thread's run state / history flow back out. It has
 * to live inside the provider, so it is rendered as a child, not a prop.
 */
function RuntimeBridge({ auiRef, onThread, onHistory, onApprovalIds }: {
  auiRef: { current: AssistantClient | null };
  onThread: (running: boolean, messageCount: number) => void;
  onHistory: (rows: ChatHistoryRow[]) => void;
  onApprovalIds: (ids: string[]) => void;
}) {
  const aui = useAui();
  const running = useAuiState((state) => state.thread.isRunning);
  const messages = useAuiState((state) => state.thread.messages);

  useEffect(() => {
    auiRef.current = aui;
    return () => { auiRef.current = null; };
  }, [aui, auiRef]);

  useEffect(() => {
    onThread(running, messages.length);
  }, [messages.length, onThread, running]);

  useEffect(() => {
    onHistory(historyRows(messages));
  }, [messages, onHistory]);

  useEffect(() => {
    onApprovalIds(approvalIdsInThread(messages));
  }, [messages, onApprovalIds]);

  return null;
}

/**
 * The composer's scope note. It states the posture of the mode that will
 * govern the next run, so AUTO/FULL never read as "destructive actions ask"
 * when their tool operations actually settle automatically.
 */
function ScopeNote({ mode }: { mode: ApprovalMode }) {
  return (
    <p id="mc-scope-note" className="mc-scope-note w-full px-1 text-sm leading-5 text-muted-foreground">
      Aria can act on the live system.{' '}
      {mode === 'ASK' && (
        <>
          <strong className="font-semibold text-foreground">Approvals are required</strong>{' '}
          before destructive actions.
        </>
      )}
      {mode === 'AUTO' && (
        <>
          <strong className="font-semibold text-foreground">Writes run automatically</strong>
          {'; '}destructive actions still ask.
        </>
      )}
      {mode === 'FULL' && (
        <>
          <strong className="font-semibold text-foreground">All tool operations run automatically</strong>
          {'; '}only questions and reviews ask.
        </>
      )}
    </p>
  );
}

/**
 * One PENDING proposal row as the in-chat card's item shape. The card owns the
 * decision and its onSettled; the mapping only carries display fields.
 */
function proposalItem(row: MemoryProposalView): Extract<PanelItem, { kind: 'proposal' }> {
  const subjectType =
    row.subjectType === 'ENTITY' || row.subjectType === 'RELATION' ? row.subjectType : 'FACT';
  return {
    kind: 'proposal',
    id: `proposal:${row.id}`,
    proposalId: row.id,
    subjectType,
    ...(row.entityId ? { entityId: row.entityId } : {}),
    ...(row.factKey ? { factKey: row.factKey } : {}),
    ...(row.valueText ? { valueText: row.valueText } : {}),
    ...(row.sensitivity ? { sensitivity: row.sensitivity } : {}),
    state: 'pending',
  };
}

/**
 * Extracted preferences Aria proposed during the conversation, decided in
 * place. It stays out of the chat entirely until there is something to decide:
 * no rows (or an unread inbox) render nothing, so the composer keeps its space.
 */
function PendingMemoryStrip() {
  const queryClient = useQueryClient();
  const [expanded, setExpanded] = useState(false);
  const proposalsQuery = useQuery({
    queryKey: ['memory-proposals', 'PENDING'],
    queryFn: () => listMemoryProposals('PENDING'),
  });

  const proposals = proposalsQuery.data ?? [];
  if (proposalsQuery.isPending || proposalsQuery.isError || proposals.length === 0) {
    return null;
  }

  const count = proposals.length;
  return (
    <div className="mc-memory-proposals mb-2 w-full" data-testid="pending-memory-strip">
      <button
        type="button"
        className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted/40 px-3 py-1 text-xs leading-5 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
      >
        <span>
          {count} pending memory proposal{count === 1 ? '' : 's'}
        </span>
        <span aria-hidden="true">{expanded ? '▾' : '▸'}</span>
      </button>
      {expanded && (
        <div className="mt-2 grid gap-2">
          {proposals.map((row) => (
            <AriaProposalCard
              key={row.id}
              item={proposalItem(row)}
              onSettled={() => {
                void queryClient.invalidateQueries({ queryKey: ['memory-proposals'] });
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export default function MainChatPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [conversations, setConversations] = useState<ConversationListItem[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [conversationId, setConversationId] = useState<string | null>(null);
  // The draft id the first turn was sent under, until the backend list includes
  // it. Only this newly-adopted id gets an optimistic sidebar row; an id opened
  // from the server (latest, deep link) already belongs to that list.
  const [optimisticConversationId, setOptimisticConversationId] = useState<string | null>(null);
  // A new chat needs a conversation id before the adapter opens its request; the
  // backend takes the id it is given, so this draft id becomes the real one.
  const [draftId, setDraftId] = useState(entryId);
  const [entries, setEntries] = useState<TimelineEntry[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  // Bumped whenever persisted history changes, so the provider remounts and the
  // runtime re-seeds from it (initialMessages is a mount-time value).
  const [historyEpoch, setHistoryEpoch] = useState(0);
  const [input, setInput] = useState('');
  // A local turn is "running" while the assistant-ui thread says so. A run the
  // page re-adopted after a reload has no local stream of its own, so it is a
  // second source of the same working state (H1).
  const [threadRunning, setThreadRunning] = useState(false);
  const [activeRun, setActiveRun] = useState<ConversationActiveRun | null>(null);
  const [messageCount, setMessageCount] = useState(0);
  // Asks the thread paints itself; the watcher must not paint them a second time.
  const [threadApprovalIds, setThreadApprovalIds] = useState<string[]>([]);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [finalReceived, setFinalReceived] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => typeof window !== 'undefined' && window.innerWidth <= 900,
  );
  const narrowChat = useMediaQuery('(max-width: 900px)');
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [pendingFullMode, setPendingFullMode] = useState(false);
  // ARIA-F7: the mobile conversations overlay closes on Escape as well as the
  // scrim tap, so it can never trap the operator on a phone.
  // A ConfirmDialog (delete conversation / Full approval mode) owns Escape
  // while it is open: the press dismisses the dialog and the overlay underneath
  // must stay open instead of collapsing with it.
  useEffect(() => {
    if (!narrowChat || sidebarCollapsed) return;
    if (pendingDelete !== null || pendingFullMode) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSidebarCollapsed(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [narrowChat, sidebarCollapsed, pendingDelete, pendingFullMode]);
  // The mode shown in the composer and sent with each turn; the ref is what the
  // long-lived `trackedStream` reads, so a change applies to the next turn
  // without rebuilding the adapter (the runtime captures it at mount).
  const [approvalMode, setApprovalMode] = useState<ApprovalMode>(DEFAULT_APPROVAL_MODE);
  // The mode the in-flight run was dispatched with. The selector stays live
  // while a run is busy (a change governs the next run), so this pins what the
  // active run keeps until it settles; null means no run or a re-adopted run
  // whose recorded mode the active-run read does not expose.
  const [activeRunMode, setActiveRunMode] = useState<ApprovalMode | null>(null);

  const { progress, replay } = useLiveProgress(activeRunId);
  const { subscribe } = useWebSocketContext();
  const queryClient = useQueryClient();

  /**
   * Working state for both an open turn and a re-adopted run. Keeping it derived
   * (rather than set from each source) means the thread's mount-time
   * `isRunning=false` can never clobber the rehydrated state.
   */
  const busy = threadRunning || activeRun !== null;

  const auiRef = useRef<AssistantClient | null>(null);
  const adapterRef = useRef<AriaAdapter | null>(null);
  // Set by Stop, cleared when the next turn opens. `streamMessage` reads it on
  // the close tail so a Stop racing the server's own close is not reported as
  // "Connection closed unexpectedly".
  const cancelledRef = useRef(false);
  const historyRef = useRef<ChatHistoryRow[]>([]);
  const conversationIdRef = useRef<string | null>(null);
  const activeRunIdRef = useRef<string | null>(null);
  const pendingSkillIdRef = useRef<string | null>(null);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadTokenRef = useRef(0);
  const lastSearchRef = useRef<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const approvalModeRef = useRef<ApprovalMode>(DEFAULT_APPROVAL_MODE);
  const approvalControlRef = useRef<HTMLDivElement>(null);
  const adoptRef = useRef<(id: string) => void>(() => {});
  const wasRunningRef = useRef(false);

  const slash = useSlashCommands(true);
  const pendingSkillId = slash.pendingSkill?.id ?? null;

  const refreshConversations = useCallback(async () => {
    try {
      const rows = await listConversations();
      setConversations(sortByRecentActivity(rows));
      setOptimisticConversationId((current) =>
        current && rows.some((row) => row.conversationId === current) ? null : current,
      );
      setListError(null);
    } catch (err) {
      setListError(err instanceof Error ? err.message : String(err));
    } finally {
      setListLoading(false);
    }
  }, []);

  /**
   * Update the composer's mode immediately and store it for the conversation
   * that owns the next turn (the open one, or the draft a new chat is using).
   */
  const applyApprovalMode = useCallback((mode: ApprovalMode) => {
    approvalModeRef.current = mode;
    setApprovalMode(mode);
    writeApprovalMode(conversationIdRef.current ?? draftId, mode);
  }, [draftId]);

  /** Adopt the id the first turn was sent under, once, without reloading history. */
  const adoptConversation = useCallback((id: string) => {
    if (conversationIdRef.current) return;
    conversationIdRef.current = id;
    setConversationId(id);
    setOptimisticConversationId(id);
    // The draft's choice belongs to the conversation the turn just created.
    writeApprovalMode(id, approvalModeRef.current);
    lastSearchRef.current = new URLSearchParams({ conversationId: id }).toString();
    setSearchParams({ conversationId: id }, { replace: true });
  }, [setSearchParams]);

  useEffect(() => {
    adoptRef.current = adoptConversation;
  }, [adoptConversation]);

  /**
   * Re-read the open conversation's settled transcript. A re-adopted run has no
   * client stream of its own, so completion (or Stop) is what makes its answer
   * land: the server wrote the rows, this is the read that shows them.
   */
  const reloadConversation = useCallback(async () => {
    const id = conversationIdRef.current;
    if (!id) return;
    try {
      const timeline = await getConversationTimeline(id);
      setEntries(timeline);
      setHistoryError(null);
    } catch (err) {
      setHistoryError(err instanceof Error ? err.message : String(err));
    } finally {
      setHistoryEpoch((value) => value + 1);
    }
  }, []);

  /** The re-adopted run ended (completed/failed/stopped): hand the transcript back. */
  const finishActiveRun = useCallback(() => {
    activeRunIdRef.current = null;
    setActiveRunId(null);
    setActiveRun(null);
    setActiveRunMode(null);
    // The turn may have proposed memories; refresh the strip so they appear
    // without a page reload.
    void queryClient.invalidateQueries({ queryKey: ['memory-proposals'] });
    void refreshConversations();
    void reloadConversation();
  }, [queryClient, refreshConversations, reloadConversation]);

  const openConversation = useCallback(async (id: string) => {
    const token = ++loadTokenRef.current;
    conversationIdRef.current = id;
    setConversationId(id);
    setOptimisticConversationId(null);
    // The choice belongs to the conversation, not the page: restore its own.
    const storedMode = readApprovalMode(id);
    approvalModeRef.current = storedMode;
    setApprovalMode(storedMode);
    lastSearchRef.current = new URLSearchParams({ conversationId: id }).toString();
    setSearchParams({ conversationId: id }, { replace: true });
    setHistoryLoading(true);
    setHistoryError(null);
    setNotice(null);
    setEntries([]);
    // Adopting a conversation replaces whatever run the previous one rehydrated.
    activeRunIdRef.current = null;
    setActiveRunId(null);
    setActiveRun(null);
    setActiveRunMode(null);
    try {
      // The timeline holds settled turns only; the in-flight run and its
      // decisions come from their own read, so a reload mid-run restores the
      // working state, Stop and the pending cards instead of an idle chat (H1).
      const [timeline, run] = await Promise.all([
        getConversationTimeline(id),
        getConversationActiveRun(id).catch(() => null),
      ]);
      if (token !== loadTokenRef.current) return;
      setEntries(timeline);
      if (run) {
        activeRunIdRef.current = run.runId;
        setActiveRunId(run.runId);
        setActiveRun(run);
        // Backfill the steps the run already produced before this page opened.
        void replay(run.runId);
      }
      setHistoryEpoch((value) => value + 1);
    } catch (err) {
      if (token !== loadTokenRef.current) return;
      setHistoryError(err instanceof Error ? err.message : String(err));
      setEntries([]);
      setHistoryEpoch((value) => value + 1);
    } finally {
      if (token === loadTokenRef.current) setHistoryLoading(false);
    }
  }, [replay, setSearchParams]);

  const startNewChat = useCallback(() => {
    if (busy) return;
    conversationIdRef.current = null;
    activeRunIdRef.current = null;
    setConversationId(null);
    setOptimisticConversationId(null);
    const nextDraftId = entryId();
    setDraftId(nextDraftId);
    // A new chat is a fresh scope: the previous conversation's mode stays with
    // that conversation; the draft starts at the default.
    approvalModeRef.current = DEFAULT_APPROVAL_MODE;
    setApprovalMode(DEFAULT_APPROVAL_MODE);
    writeApprovalMode(nextDraftId, DEFAULT_APPROVAL_MODE);
    lastSearchRef.current = '';
    setSearchParams({}, { replace: true });
    setEntries([]);
    setHistoryEpoch((value) => value + 1);
    setHistoryError(null);
    setNotice(null);
    setInput('');
    setActiveRunId(null);
    setActiveRun(null);
    setActiveRunMode(null);
    setMessageCount(0);
    setFinalReceived(false);
    historyRef.current = [];
  }, [busy, setSearchParams]);

  useEffect(() => {
    let cancelled = false;
    const requested = searchParams.get('conversationId');
    lastSearchRef.current = searchParams.toString();
    (async () => {
      await refreshConversations();
      if (cancelled) return;
      if (requested) {
        await openConversation(requested);
        return;
      }
      try {
        const latest = await getLatestConversation();
        if (!cancelled && latest) {
          await openConversation(latest.conversationId);
        }
      } catch (err) {
        if (!cancelled) setHistoryError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The floating panel's expand control navigates to /aria?conversationId=...
  // while this page may already be mounted. Only a real URL change is adopted:
  // this effect also runs when conversationId changes, and acting on the old
  // params there would reopen the previous conversation.
  useEffect(() => {
    const current = searchParams.toString();
    if (current === lastSearchRef.current) return;
    lastSearchRef.current = current;
    const requested = searchParams.get('conversationId');
    if (!requested || requested === conversationIdRef.current || busy) return;
    void openConversation(requested);
  }, [busy, openConversation, searchParams]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [input]);

  useEffect(() => () => {
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
  }, []);

  /**
   * One turn's SSE request, wrapped so the page keeps what the adapter does not
   * expose: the run id (server cancel + live progress) and the skill the
   * operator chose from the slash menu.
   */
  const trackedStream = useCallback<typeof streamMessage>(
    (targetId, text, history, callbacks, signal, options) => {
      // A new turn is not a stopped one: the close-tail check must start clear.
      cancelledRef.current = false;
      // Whether this turn produced any assistant reply yet. A failed run with
      // empty output must still render its error inside the reply bubble.
      let sawReply = false;
      let sawError = false;
      let pendingDone: { runId: string; conversationId: string; intent: string } | null = null;
      let doneTimer: ReturnType<typeof setTimeout> | null = null;
      const skillId = options?.skillId ?? pendingSkillIdRef.current ?? undefined;
      // Consumed by this turn only; a refused send must not leak the skill on.
      pendingSkillIdRef.current = null;

      const clearDoneTimer = () => {
        if (doneTimer !== null) {
          clearTimeout(doneTimer);
          doneTimer = null;
        }
      };

      const flushDone = () => {
        clearDoneTimer();
        if (!pendingDone || sawError || cancelledRef.current || signal?.aborted) return;
        const data = pendingDone;
        pendingDone = null;
        if (data.conversationId) adoptRef.current(data.conversationId);
        callbacks.onDone?.(data);
      };

      const reportFailure = (errorDetail: unknown) => {
        if (cancelledRef.current || signal?.aborted) return;
        clearDoneTimer();
        pendingDone = null;
        if (sawError) return;
        sawError = true;
        const displayError = humanizeStreamError(errorDetail);
        if (!sawReply) {
          sawReply = true;
          callbacks.onMessage?.(failedRunReplyText(displayError));
        }
        callbacks.onError?.(displayError);
      };

      const stream = streamMessage(
        targetId,
        text,
        history,
        {
          ...callbacks,
          onThinking: (runId) => {
            if (runId) {
              activeRunIdRef.current = runId;
              setActiveRunId(runId);
            }
            callbacks.onThinking?.(runId);
          },
          onMessage: (content) => {
            if (content.trim()) sawReply = true;
            setFinalReceived(true);
            callbacks.onMessage?.(content);
          },
          onDone: (data) => {
            const done = data as (typeof data & { error?: unknown }) | undefined;
            if (!sawReply && typeof done?.error === 'string' && done.error.trim()) {
              sawReply = true;
              callbacks.onMessage?.(failedRunReplyText(done.error));
            }
            // The backend emits `done` before its terminal `error` frame when a
            // turn fails. Letting the adapter finish on `done` would close the
            // assistant message before the error arrives, leaving a blank
            // bubble until reload. Defer completion to the stream tail (or a
            // short settle window for streams that stay open) so a trailing
            // error is painted into the same bubble immediately.
            pendingDone = data;
            if (doneTimer === null) {
              doneTimer = setTimeout(flushDone, 400);
            }
          },
          onError: (errorDetail) => {
            reportFailure(errorDetail);
          },
        },
        signal,
        {
          ...options,
          skillId,
          isCancelled: () => cancelledRef.current,
          // Read at send time: the choice made for the next turn travels with it.
          approvalMode: approvalModeRef.current,
        },
      );
      return stream.then(
        () => { flushDone(); },
        (error: unknown) => { reportFailure(error); },
      );
    },
    [],
  );

  const adapterId = conversationId ?? draftId;
  const adapter = useMemo(
    () => createAriaAdapter({
      conversationId: adapterId,
      getHistory: () => historyRef.current,
      stream: trackedStream,
    }),
    [adapterId, trackedStream],
  );

  useEffect(() => {
    adapterRef.current = adapter;
  }, [adapter]);

  const handleHistory = useCallback((rows: ChatHistoryRow[]) => {
    historyRef.current = rows;
  }, []);

  const handleThread = useCallback((running: boolean, count: number) => {
    setThreadRunning(running);
    setMessageCount(count);
    if (running) {
      // Every message change re-reports the same run; the client timeout is one
      // budget for the whole turn, not one per frame.
      if (wasRunningRef.current) return;
      wasRunningRef.current = true;
      setFinalReceived(false);
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
      const turn = adapterRef.current;
      timeoutRef.current = setTimeout(() => {
        turn?.cancel();
        setNotice({
          title: 'No reply from Aria',
          message: "No reply after 10 minutes. The run may still be alive in the background — check the Runs page.",
        });
      }, CLIENT_TIMEOUT_MS);
      return;
    }
    // A thread that reports "not running" while it never ran is the provider's
    // mount report, not a settlement: clearing here would drop a run the page
    // re-adopted after a reload (H1).
    if (!wasRunningRef.current) return;
    wasRunningRef.current = false;
    setActiveRunMode(null);
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
    const runId = activeRunIdRef.current;
    activeRunIdRef.current = null;
    setActiveRunId(null);
    if (runId) void replay(runId);
    // The turn may have proposed memories; refresh the strip so they appear
    // without a page reload.
    void queryClient.invalidateQueries({ queryKey: ['memory-proposals'] });
    void refreshConversations();
  }, [queryClient, refreshConversations, replay]);

  /**
   * The re-adopted run's own end signal. Its SSE stream belonged to the page
   * that opened it, so this socket frame (and the Stop control) are what settle
   * the page's working state; the transcript is then re-read from the server.
   */
  useEffect(() => {
    if (!activeRun) return;
    const subscription = subscribe((event) => {
      if (event.type !== 'run.completed') return;
      const runId = (event.payload as { runId?: string } | undefined)?.runId;
      if (runId !== activeRun.runId) return;
      finishActiveRun();
    });
    return () => subscription.unsubscribe();
  }, [activeRun, finishActiveRun, subscribe]);

  const send = useCallback((rawText: string, skillIdOverride?: string) => {
    const text = rawText.trim();
    if (!text || busy) return;
    const composer = auiRef.current?.thread.composer();
    if (!composer) return;

    pendingSkillIdRef.current = skillIdOverride ?? pendingSkillId;
    // Pin the authority this turn runs under before the stream opens: the
    // selector stays live during the run, so a later change must not be read
    // as having governed the run already in flight.
    setActiveRunMode(approvalModeRef.current);
    composer.setText(text);
    composer.send();

    setInput('');
    setNotice(null);
    setFinalReceived(false);
    slash.clearSkill();
    if (!conversationIdRef.current) adoptRef.current(draftId);
  }, [busy, draftId, pendingSkillId, slash]);

  const stop = useCallback(() => {
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
    // Read by the stream's close tail: a Stop must not surface as a dropped
    // connection even when the server has already closed the response.
    cancelledRef.current = true;
    setActiveRunMode(null);
    // The adapter owns the one SSE request this turn opened.
    adapterRef.current?.cancel();
    // A run the page re-adopted has no local stream to settle it: Stop is its
    // settle, and the transcript is re-read once the server confirms the cancel.
    const rehydrated = activeRun !== null;
    const runId = activeRunIdRef.current ?? activeRun?.runId;
    if (rehydrated) {
      activeRunIdRef.current = null;
      setActiveRunId(null);
      setActiveRun(null);
    }
    if (runId) {
      void cancelRun(runId)
        .catch((err) => {
          setNotice({
            title: 'Stop not confirmed',
            message: `The server-side cancel could not be confirmed: ${err instanceof Error ? err.message : String(err)}`,
          });
        })
        .finally(() => {
          // The stopped turn already has a server-side conversation; refresh the
          // switcher instead of waiting for a page reload.
          void refreshConversations();
          if (rehydrated) void reloadConversation();
        });
    } else {
      void refreshConversations();
    }
  }, [activeRun, refreshConversations, reloadConversation]);

  const handleDelete = useCallback((id: string) => {
    if (busy) return;
    setPendingDelete(id);
  }, [busy]);

  const handleRename = useCallback(async (id: string, title: string) => {
    const trimmed = title.trim();
    if (!trimmed) return;
    try {
      const updated = await renameConversation(id, trimmed);
      setConversations((rows) =>
        sortByRecentActivity(rows.map((row) =>
          row.conversationId === id ? { ...row, title: updated?.title ?? trimmed } : row,
        )),
      );
      setListError(null);
    } catch (err) {
      setListError(err instanceof Error ? err.message : String(err));
      throw err;
    }
  }, []);

  const confirmDelete = useCallback(async () => {
    const id = pendingDelete;
    setPendingDelete(null);
    if (!id) return;
    try {
      await deleteConversation(id);
      if (id === conversationIdRef.current) startNewChat();
      await refreshConversations();
    } catch (err) {
      setListError(err instanceof Error ? err.message : String(err));
    }
  }, [pendingDelete, refreshConversations, startNewChat]);

  const confirmFullMode = useCallback(() => {
    setPendingFullMode(false);
    applyApprovalMode('FULL');
    // The dialog restores focus to its opener — the radio that was checked
    // before the confirmation (AUTO/ASK). After confirming, FULL is the checked
    // segment, so focus belongs there; the next frame runs after that restore.
    requestAnimationFrame(() => {
      approvalControlRef.current
        ?.querySelector<HTMLButtonElement>('[data-approval-mode="FULL"]')
        ?.focus();
    });
  }, [applyApprovalMode]);

  const cancelFullMode = useCallback(() => setPendingFullMode(false), []);

  const handleKeyDown = useCallback((event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (slash.open) {
      if (event.key === 'ArrowDown') { event.preventDefault(); slash.move(1); return; }
      if (event.key === 'ArrowUp') { event.preventDefault(); slash.move(-1); return; }
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        slash.selectCurrent();
        return;
      }
      if (event.key === 'Escape') { event.preventDefault(); slash.dismiss(); return; }
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      send(input);
    }
  }, [input, send, slash]);

  /** A starter prompt is a draft, not a turn: it only fills the composer. */
  const fillComposer = useCallback((text: string) => {
    setInput(text);
    textareaRef.current?.focus();
  }, []);

  const orderedConversations = useMemo(
    () => sortByRecentActivity(conversations),
    [conversations],
  );

  const activeTitle = useMemo(() => {
    const active = conversations.find((row) => row.conversationId === conversationId);
    return active?.title ?? (conversationId ? 'Conversation' : 'New conversation');
  }, [conversationId, conversations]);

  // A conversation adopted by the first turn exists before the backend list
  // refresh lands; merge it optimistically so the active thread is visible at
  // once, and deduplicate by id once the server list catches up.
  const sidebarConversations = useMemo(() => {
    if (!conversationId || conversationId !== optimisticConversationId) return orderedConversations;
    if (orderedConversations.some((row) => row.conversationId === conversationId)) {
      return orderedConversations;
    }
    const optimistic: ConversationListItem = {
      conversationId,
      title: activeTitle,
      lastMessageAt: new Date().toISOString(),
      runCount: 0,
    };
    return sortByRecentActivity([optimistic, ...orderedConversations]);
  }, [activeTitle, conversationId, optimisticConversationId, orderedConversations]);

  const initialMessages = useMemo(
    () => [...toSeedMessages(entries), ...activeApprovalSeeds(activeRun)],
    [activeRun, entries],
  );
  const threadKey = `${adapterId}#${historyEpoch}`;

  const isLive = Boolean(busy && activeRunId && progress && progress.runId === activeRunId);
  const liveItems = isLive
    ? progress!.items.filter((item) => !(finalReceived && item.kind === 'answer'))
    : [];
  const indicator = isLive && liveItems.length > 0
    ? <ProgressTimeline items={liveItems} />
    : busy
      ? <StagedProgress active={busy} />
      : undefined;

  const showEmpty = !historyLoading && entries.length === 0 && messageCount === 0;

  return (
    <div
      className={`mc-shell grid h-[calc(100vh-var(--top-stack-h,67px))] min-h-0 max-[900px]:grid-cols-1 ${sidebarCollapsed ? 'sidebar-collapsed grid-cols-1' : 'grid-cols-1 min-[901px]:grid-cols-[260px_minmax(0,1fr)]'}`}
    >
      {!sidebarCollapsed && (
        <button
          type="button"
          aria-label="Close conversations overlay"
          className="fixed inset-0 z-[55] bg-black/30 min-[901px]:hidden"
          onClick={() => setSidebarCollapsed(true)}
        />
      )}
      {!sidebarCollapsed && (
        <ConversationSidebar
          items={sidebarConversations}
          activeId={conversationId}
          loading={listLoading}
          error={listError}
          disabled={busy}
          onNew={startNewChat}
          onSelect={openConversation}
          onDelete={handleDelete}
          onRename={handleRename}
        />
      )}

      {/* pb-24 keeps the composer clear of the shell's floating Aria button
          (56px + 24px gutter, fixed bottom-right), which otherwise covers the
          send control on narrow viewports. */}
      <section
        className="mc-main flex min-h-0 min-w-0 flex-col overflow-hidden pb-32 max-[900px]:pb-1 [&_.mc-stack]:flex [&_.mc-stack]:min-h-0 [&_.mc-stack]:flex-1 [&_.mc-stack]:flex-col [&_.mc-stack]:gap-3.5 [&_.mc-stack]:overflow-y-auto [&_.mc-stack]:px-4 [&_.mc-stack]:pt-4 [&_.mc-stack]:pb-2 [&_.mc-stack_.ai-msg]:mx-auto [&_.mc-stack_.ai-msg]:w-full [&_.mc-stack_.ai-msg]:max-w-[860px]"
        aria-label="Aria chat"
      >
        <header className="mc-header flex items-center gap-3 border-b border-border px-4 py-1.5">
          <button
            type="button"
            className="mc-sidebar-toggle flex size-7 shrink-0 items-center justify-center rounded-lg border border-border bg-transparent text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => setSidebarCollapsed((value) => !value)}
            aria-label={sidebarCollapsed ? 'Show conversations' : 'Hide conversations'}
            aria-expanded={!sidebarCollapsed}
            title={sidebarCollapsed ? 'Show conversations' : 'Hide conversations'}
          >
            <span aria-hidden="true">☰</span>
          </button>
          <div className="mc-header-text flex min-w-0 flex-1 flex-col">
            {/* The route's one level-one heading (C09). The active conversation
                stays readable context beneath it, never the page name. */}
            <h1 className="mc-header-heading text-[26px] leading-8 font-semibold tracking-tight text-foreground">
              Aria Assistant
            </h1>
            <div className="mc-header-sub mt-0.5 flex min-w-0 items-center gap-2 text-xs leading-[18px] text-muted-foreground">
              <span className="mc-header-title truncate">{activeTitle}</span>
              {busy && (
                <span className="flex shrink-0 items-center gap-1.5">
                  <span className="ai-pulse-dot inline-block size-1.5 rounded-full bg-primary" aria-hidden="true" />
                  working
                </span>
              )}
            </div>
          </div>
        </header>

        <AriaRuntimeProvider
          key={threadKey}
          adapter={adapter}
          initialMessages={initialMessages}
        >
          <RuntimeBridge
            auiRef={auiRef}
            onThread={handleThread}
            onHistory={handleHistory}
            onApprovalIds={setThreadApprovalIds}
          />

          {(historyError || notice) && (
            <div className="mc-notices flex flex-col gap-2 px-4 pt-2">
              {historyError && (
                <StateNotice kind="error" title="Could not load this conversation" message={historyError} />
              )}
              {notice && <StateNotice kind="error" title={notice.title} message={notice.message} />}
            </div>
          )}

          {historyLoading ? (
            <div className="mc-stack" aria-live="polite" aria-relevant="additions">
              <div className="mc-sidebar-empty px-1 py-1.5 text-xs text-muted-foreground">Loading conversation…</div>
            </div>
          ) : showEmpty ? (
            /* The hero shares the composer's 860px content width so both sit on
               one axis, and it fills the transcript height instead of leaving
               the top half dead. */
            <div className="mc-stack" aria-live="polite" aria-relevant="additions">
              <div className="mc-empty mx-auto flex w-full max-w-[760px] flex-1 flex-col py-6 max-[900px]:py-1">
                <div className="my-auto w-full self-center rounded-2xl border border-border bg-card p-6 max-[900px]:p-4 sm:p-8">
                  <div className="ai-empty-eyebrow font-mono text-xs leading-4 tracking-[0.28em] text-primary uppercase">— operator copilot</div>
                  <h2 className="ai-empty-title mt-2 font-sans text-lg leading-7 font-semibold text-foreground">Ask Aria anything.</h2>
                  <p className="ai-empty-sub mt-1 max-w-[620px] text-sm leading-[22px] text-muted-foreground">
                    I can brief you on agents, runs, approvals and the knowledge base — and I can act on what you ask.
                  </p>
                  <div className="mt-5 flex flex-wrap gap-2" role="group" aria-label="Starter prompts">
                    {STARTER_PROMPTS.map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        className="mc-starter inline-flex items-center rounded-full border border-border bg-background px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:border-primary/40 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        onClick={() => fillComposer(prompt)}
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <AriaThread indicator={indicator} />
          )}
        </AriaRuntimeProvider>

        <PendingApprovalWatcher
          conversationId={conversationId ?? draftId}
          excludeApprovalIds={threadApprovalIds}
        />

        {/* Outside the keyed provider on purpose: the provider remounts when the
            latest conversation opens and again when its timeline lands, and a
            textarea that remounts under the operator's first keystrokes drops
            them, leaving Send disabled over an empty box. The page owns the
            draft and sends through `auiRef`, so it needs no provider scope. */}
        <div className="mc-compose-wrap relative z-10 mx-auto w-full max-w-[860px] shrink-0">
          <PendingMemoryStrip />
          {/* The `.ai-compose*` hooks are kept for the chat E2E and the panel
              parity; the token utilities are the only paint. */}
          <div className="ai-compose mc-compose relative z-auto flex flex-col flex-nowrap items-stretch gap-2 rounded-t-xl border border-border bg-card p-3 max-[900px]:gap-1.5 max-[900px]:p-2.5">
            {slash.open && (
              <SlashCommandMenu
                items={slash.items}
                activeIndex={slash.activeIndex}
                onHover={(index) => slash.move(index - slash.activeIndex)}
                onSelect={(item) => {
                  slash.choose(item);
                  pendingSkillIdRef.current = item.id;
                  setInput('');
                }}
              />
            )}
            {slash.pendingSkill && !slash.open && (
              <div className="mc-skill-chip inline-flex w-fit items-center gap-1.5 rounded-full border border-border bg-muted px-2 py-1 text-xs leading-5 text-muted-foreground">
                <span>/{slash.pendingSkill.name}</span>
                <button
                  type="button"
                  className="text-xs leading-none text-muted-foreground transition-colors hover:text-foreground"
                  onClick={slash.clearSkill}
                  aria-label="Remove skill"
                >
                  ✕
                </button>
              </div>
            )}
            {/* The scope is stated where it is read — before the operator types
                — in normal body copy instead of the old all-caps fine print.
                The wording follows the selected mode, so AUTO/FULL never claim
                that destructive actions still ask when they settle. */}
            <ScopeNote mode={approvalMode} />
            <textarea
              ref={textareaRef}
              className="ai-compose-input w-full min-h-10 max-h-[200px] flex-none resize-none rounded-lg border border-input bg-background px-3 py-2 text-sm leading-[22px] text-foreground placeholder:text-muted-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
              value={input}
              onChange={(event) => {
                setInput(event.target.value);
                slash.onInputChange(event.target.value, event.target.selectionStart ?? event.target.value.length);
              }}
              onKeyDown={handleKeyDown}
              placeholder="Message Aria…"
              title="Type / for skills"
              rows={2}
              disabled={busy}
              aria-controls={slash.open ? 'slash-command-listbox' : undefined}
              aria-describedby="mc-scope-note"
            />
            <div className="mc-compose-actions flex w-full flex-wrap items-center gap-2 max-[900px]:pr-20">
              {/* The approval authority sits with the turn it governs. The
                  selector stays enabled during a run: a change applies to the
                  next run, and the hint states the mode the active run keeps. */}
              <div
                ref={approvalControlRef}
                className="mc-approval-mode flex min-w-0 flex-wrap items-center gap-2"
              >
                <span className="text-xs text-muted-foreground">Approval</span>
                <ApprovalModeControl
                  value={approvalMode}
                  onChange={applyApprovalMode}
                  onFullRequest={() => setPendingFullMode(true)}
                />
                {busy && (
                  <span
                    data-testid="approval-run-hint"
                    className="mc-approval-run-hint text-xs text-muted-foreground"
                    aria-live="polite"
                  >
                    {activeRunMode ? (
                      <>
                        This run keeps{' '}
                        <strong className="font-semibold text-foreground">
                          {APPROVAL_MODE_LABELS[activeRunMode]}
                        </strong>
                        ; changes apply to the next run.
                      </>
                    ) : (
                      'This run keeps the mode it started with; changes apply to the next run.'
                    )}
                  </span>
                )}
              </div>
              {/* Phase 3.2: web live voice & vision sits with the turn's
                  approval authority, which the socket mirrors per turn. */}
              <WebLiveBar
                conversationId={conversationId ?? draftId}
                approvalMode={approvalMode}
                chatBusy={busy}
              />
              <div className="ml-auto flex items-center gap-2">
                {busy ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    className="ai-cancel-btn"
                    onClick={stop}
                    aria-label="Stop the turn"
                  >
                    <span aria-hidden="true">■</span>
                    <span>Stop</span>
                  </Button>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    className="ai-action-btn"
                    onClick={() => send(input)}
                    disabled={!input.trim()}
                    aria-label="Send message"
                    title={input.trim() ? 'Send message (Enter)' : 'Type a message to send'}
                  >
                    <span className="ai-action-glyph" aria-hidden="true">↗</span>
                    <span className="ai-action-label">Send</span>
                  </Button>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>

      <ConfirmDialog
        open={pendingFullMode}
        danger
        title="Use Full approval mode?"
        message="Every tool action this run takes will run without asking — including destructive tools, OPERATOR_ONLY/identity tools, and host-file operations that would otherwise be auto-denied. Only clarification, question, and review checkpoints will still stop for you. This applies to this conversation from the next turn."
        onConfirm={confirmFullMode}
        onCancel={cancelFullMode}
      />

      <ConfirmDialog
        open={pendingDelete !== null}
        danger
        title="Delete conversation"
        message="This cancels any live runs and destroys this conversation's history. Runs already recorded stay on the Runs page, and their threads stay listed on Run transcripts without a transcript."
        onConfirm={confirmDelete}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}
