import { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { listRuns, getRunTrajectory, injectRunMessage } from '../api/runs';
import { listAgents } from '../api/agents';
import DelegationTree from '../components/DelegationTree';
import ReviewQueue from '../components/ReviewQueue';
import { useWebSocketContext } from '../components/Layout';
import { PageHeader } from '../components/layout/PageHeader';
import { StateNotice } from '../components/StateNotice';
import { StatusBadge } from '../components/StatusBadge';
import { Alert, AlertAction, AlertTitle } from '../components/ui/alert';
import { Badge } from '../components/ui/badge';
import { Button, buttonVariants } from '../components/ui/button';
import { Card, CardHeader } from '../components/ui/card';
import { Field } from '../components/ui/field';
import { Input } from '../components/ui/input';
import { Textarea } from '../components/ui/textarea';
import { apiErrorMessage } from '../api/operatorSession';
import { formatTimestamp } from '../utils/formatTime';
import { sortByRecentActivity } from '../utils/conversationOrder';
import { isRunLifecycleEvent } from '../utils/wsEvents';
import type { Run, Agent, SessionTrajectory } from '../types';

// ---------- Types ----------
interface ChatThread {
  id: string;
  title: string;
  participants: string[];
  participantRoles: string[];
  lastMessage: string;
  lastTimestamp: string;
  unreadCount: number;
  status: string;
}

interface ChatMessage {
  id: string;
  threadId: string;
  sender: string;
  senderRole: string; // visual class hint: dev | qa | ba | ver | sm | infra | rel | night | human
  content: string;
  timestamp: string;
  isHandoff?: boolean;
  isSystem?: boolean;
  isHuman?: boolean;
  isFresh?: boolean;
}

// ---------- Helpers ----------
/** The built-in Aria assistant id (AriaConstants.ARIA_AGENT_ID on the backend). */
const ARIA_AGENT_ID = '00000000-0000-0000-0000-000000000001';

/**
 * ARIA-F8: an Aria-assistant run with no conversationId is a deleted-conversation
 * ghost, not a live thread. Active Aria conversation runs carry the id and every
 * non-Aria run stays visible regardless.
 */
function isDetachedAriaRun(run: Run): boolean {
  return run.agentId === ARIA_AGENT_ID && !run.conversationId;
}

const ROLE_AVATAR_MAP: Record<string, string> = {
  coder: 'dev',
  developer: 'dev',
  dev: 'dev',
  qa: 'qa',
  tester: 'qa',
  ba: 'ba',
  analyst: 'ba',
  reviewer: 'ver',
  verifier: 'ver',
  orchestrator: 'sm',
  sm: 'sm',
  scrum: 'sm',
  infra: 'infra',
  devops: 'infra',
  release: 'rel',
  rel: 'rel',
  night: 'night',
  watcher: 'night',
};

function avatarClass(role: string | undefined | null): string {
  if (!role) return 'dev';
  const k = role.toLowerCase();
  return ROLE_AVATAR_MAP[k] ?? 'dev';
}

function avatarInitials(name: string): string {
  if (!name) return '?';
  const cleaned = name.replace(/Agent|Runtime|Shift/gi, '').trim();
  const parts = cleaned.split(/\s+|[-_·]/).filter(Boolean);
  const letters = parts.map((p) => p[0]).join('').slice(0, 2);
  return (letters || name.slice(0, 2)).toUpperCase();
}

function formatTime(iso: string): string {
  return formatTimestamp(iso);
}

function nowIso(): string {
  return new Date().toISOString();
}

function buildThreadTitle(run: Run, agent: Agent | undefined): string {
  const name = agent?.name ?? 'Agent unavailable';
  const seed = (run.promptSeed || '').replace(/\s+/g, ' ').trim();
  const seedSnippet = seed.length > 64 ? `${seed.slice(0, 64)}…` : seed;
  return seedSnippet ? `${name} · ${seedSnippet}` : `${name} · Untitled run`;
}

function deriveMessages(
  threadId: string,
  trajectory: SessionTrajectory[] | undefined,
  agentName: string,
  agentRole: string,
): ChatMessage[] {
  if (!trajectory || trajectory.length === 0) return [];
  return trajectory.map((t, idx): ChatMessage => {
    const role = (t.role || '').toLowerCase();
    const isUser = role === 'user' || role === 'human';
    const isSystem = role === 'system';
    const isTool = role === 'tool';
    const isAssistant = role === 'assistant';

    let sender: string;
    let senderRole: string;
    if (isUser) {
      sender = 'Operator';
      senderRole = 'human';
    } else if (isSystem) {
      sender = 'System';
      senderRole = 'sm';
    } else if (isTool) {
      sender = 'Tool Bridge';
      senderRole = 'infra';
    } else if (isAssistant) {
      sender = agentName;
      senderRole = avatarClass(agentRole);
    } else {
      sender = t.role || 'Unknown';
      senderRole = avatarClass(t.role);
    }

    const prev = trajectory[idx - 1];
    const isHandoff = !!prev && prev.role !== t.role && (isAssistant || isTool);

    return {
      id: t.id,
      threadId,
      sender,
      senderRole,
      content: t.content || '',
      timestamp: t.createdAt,
      isHandoff: isHandoff && !isUser,
      isSystem,
      isHuman: isUser,
    };
  });
}

// ---------- Component ----------
export default function ChatPage() {
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const linkedRunId = searchParams.get('runId');
  const [activeThreadId, setActiveThreadId] = useState<string | null>(linkedRunId);
  // Task 9: one pane at a time on narrow screens; desktop shows both.
  const [mobilePane, setMobilePane] = useState<'list' | 'thread'>(linkedRunId ? 'thread' : 'list');
  const [search, setSearch] = useState('');
  const [draft, setDraft] = useState('');
  const [injectedByThread, setInjectedByThread] = useState<Record<string, ChatMessage[]>>({});
  const [injectError, setInjectError] = useState<string | null>(null);
  const [readThreads, setReadThreads] = useState<Record<string, boolean>>({});
  const stackRef = useRef<HTMLDivElement | null>(null);
  // Submit lock: Ctrl+Enter spam must not fire duplicate inject POSTs.
  const injectingRef = useRef(false);

  const { data: runs, isLoading: runsLoading, error: runsError } = useQuery({
    queryKey: ['runs'],
    queryFn: listRuns,
  });

  const { data: agents } = useQuery({
    queryKey: ['agents'],
    queryFn: listAgents,
  });

  const agentMap = useMemo(() => {
    const m = new Map<string, Agent>();
    agents?.forEach((a) => m.set(a.id, a));
    return m;
  }, [agents]);

  // Build threads from runs
  const threads: ChatThread[] = useMemo(() => {
    if (!runs) return [];
    return runs.filter((run) => !isDetachedAriaRun(run)).map((run): ChatThread => {
      const agent = agentMap.get(run.agentId);
      const operatorName = 'Operator';
      const agentName = agent?.name ?? 'Agent unavailable';
      const agentRole = agent?.role ?? 'agent';
      return {
        id: run.id,
        title: buildThreadTitle(run, agent),
        participants: [operatorName, agentName],
        participantRoles: ['human', avatarClass(agentRole)],
        lastMessage: (run.promptSeed || '').slice(0, 120) || 'No transcript yet.',
        lastTimestamp: run.completedAt ?? run.createdAt,
        unreadCount: run.status === 'RUNNING' && !readThreads[run.id] ? 1 : 0,
        status: run.status,
      };
    });
  }, [runs, agentMap, readThreads]);

  const filteredThreads = useMemo(() => {
    const q = search.trim().toLowerCase();
    const matched = !q
      ? threads
      : threads.filter(
          (t) =>
            t.title.toLowerCase().includes(q) ||
            t.participants.join(' ').toLowerCase().includes(q) ||
            t.lastMessage.toLowerCase().includes(q),
        );
    return sortByRecentActivity(matched);
  }, [threads, search]);

  // Auto-select first thread once data arrives
  useEffect(() => {
    if (!activeThreadId && filteredThreads.length > 0) {
      setActiveThreadId(filteredThreads[0].id);
    }
  }, [filteredThreads, activeThreadId]);

  // A run detail's "View transcript" link names the run in `?runId=`; adopting
  // it when the URL changes keeps the page deep-linkable while mounted.
  useEffect(() => {
    if (!linkedRunId) return;
    setActiveThreadId(linkedRunId);
    setMobilePane('thread');
  }, [linkedRunId]);

  const activeThread = useMemo(
    () => threads.find((t) => t.id === activeThreadId) ?? null,
    [threads, activeThreadId],
  );

  const activeRun: Run | undefined = useMemo(
    () => runs?.find((r) => r.id === activeThreadId),
    [runs, activeThreadId],
  );
  const activeAgent: Agent | undefined = activeRun ? agentMap.get(activeRun.agentId) : undefined;

  // S4: live thread updates — lifecycle events refresh the thread list; events
  // for the active thread precisely invalidate its trajectory. run.progress is
  // excluded from list invalidation (S1 whitelist).
  const { lastMessage } = useWebSocketContext();
  useEffect(() => {
    if (!lastMessage) return;
    const t = lastMessage.type;
    if (isRunLifecycleEvent(t)) {
      queryClient.invalidateQueries({ queryKey: ['runs'] });
    }
    const runId = (lastMessage.payload?.runId as string | undefined) ?? '';
    if (runId && runId === activeThreadId
        && (t === 'run.iteration' || t === 'run.progress' || t === 'run.completed')) {
      queryClient.invalidateQueries({ queryKey: ['run-trajectory', runId] });
    }
  }, [lastMessage, activeThreadId, queryClient]);

  const {
    data: trajectory,
    isLoading: trajLoading,
    isError: trajError,
    refetch: refetchTrajectory,
  } = useQuery({
    queryKey: ['run-trajectory', activeThreadId],
    queryFn: () => getRunTrajectory(activeThreadId as string),
    enabled: !!activeThreadId,
    refetchInterval: activeRun?.status === 'RUNNING' ? 5000 : false,
  });

  const baseMessages: ChatMessage[] = useMemo(() => {
    if (!activeThread) return [];
    const agentName = activeAgent?.name ?? 'Assistant';
    const agentRole = activeAgent?.role ?? 'agent';
    return deriveMessages(activeThread.id, trajectory, agentName, agentRole);
  }, [activeThread, trajectory, activeAgent]);

  const messages: ChatMessage[] = useMemo(() => {
    if (!activeThread) return [];
    const injected = injectedByThread[activeThread.id] ?? [];
    return [...baseMessages, ...injected];
  }, [activeThread, baseMessages, injectedByThread]);

  // Auto-scroll on new messages or thread switch
  useEffect(() => {
    const node = stackRef.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
  }, [messages.length, activeThreadId]);

  const handleSelectThread = useCallback((id: string) => {
    setActiveThreadId(id);
    setMobilePane('thread');
    setReadThreads((prev) => ({ ...prev, [id]: true }));
  }, []);

  const handleSend = useCallback(() => {
    const text = draft.trim();
    if (!text || !activeThread) return;
    if (injectingRef.current) return; // one POST per message
    injectingRef.current = true;
    const msg: ChatMessage = {
      id: `inject-${Date.now()}`,
      threadId: activeThread.id,
      sender: 'You · Human Operator',
      senderRole: 'human',
      content: text,
      timestamp: nowIso(),
      isHuman: true,
      isFresh: true,
    };
    setInjectedByThread((prev) => ({
      ...prev,
      [activeThread.id]: [...(prev[activeThread.id] ?? []), msg],
    }));
    setDraft('');

    // POST to inject endpoint using typed API call; invalidate trajectory on success.
    void (async () => {
      try {
        await injectRunMessage(activeThread.id, text);
        setInjectError(null);
        // Clear the optimistic message before refetching to avoid duplication
        setInjectedByThread((prev) => ({
          ...prev,
          [activeThread.id]: [],
        }));
        queryClient.invalidateQueries({ queryKey: ['run-trajectory', activeThread.id] });
      } catch (err) {
        // The optimistic bubble stays local; say plainly that it never reached the run.
        setInjectError(apiErrorMessage(err, 'The message was not delivered to the run.'));
      } finally {
        injectingRef.current = false;
      }
    })();
  }, [draft, activeThread, queryClient]);

  const onComposeKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      handleSend();
    }
  };

  return (
    <div className="view-zone" data-view="chat">
      <div className="chat-page p-4 max-[900px]:flex max-[900px]:h-[calc(100dvh-var(--top-stack-h,67px))] max-[900px]:flex-col max-[900px]:p-0">
        <div className="max-[900px]:px-4 max-[900px]:pt-3">
          <PageHeader
            title="Run transcripts"
            description="Operator and agent transcript for each run"
          />
          <div
            data-testid="chat-aria-guidance"
            className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs leading-[18px] text-muted-foreground"
          >
            <span>Run transcripts are audited run records. To chat with Aria directly, open the Aria Assistant.</span>
            <Link
              to="/aria"
              className={buttonVariants({ variant: 'default', size: 'sm' })}
            >
              Open Aria Assistant
            </Link>
          </div>
        </div>

        {/* Wave 2 D2: the pane switch is driven by token breakpoint utilities.
            `group-data-[mobile-pane=…]` mirrors the data attribute the mobile
            E2E asserts; `.chat-shell` itself now owns geometry only. The mobile
            overrides stay `!` because `.chat-shell` is unlayered CSS and would
            otherwise outrank the layered utilities at ≤900px. */}
        <div
          className="chat-shell group/chat grid min-h-0 flex-1 gap-3.5 max-[900px]:h-auto! max-[900px]:min-h-0! max-[900px]:grid-cols-1! max-[900px]:gap-0!"
          data-testid="chat-shell"
          data-mobile-pane={mobilePane}
        >
          {/* ---------- Thread list ---------- */}
          <Card className="chat-list-panel min-h-0 min-w-0 gap-0 rounded-lg bg-card max-[900px]:h-full! max-[900px]:group-data-[mobile-pane=thread]/chat:hidden">
            <CardHeader className="flex-row items-center justify-between gap-2 border-b border-border px-4 py-3">
              <h2 className="text-sm leading-[22px] font-semibold text-card-foreground">Threads</h2>
            </CardHeader>
            <div className="border-b border-border px-3 py-2">
              <Field id="chat-thread-search" label="Search threads">
                {(props) => (
                  <Input
                    {...props}
                    className="ch-search"
                    placeholder="Filter by title, participant or message…"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                )}
              </Field>
            </div>
            <div className="chat-list-scroll min-h-0 flex-1 overflow-y-auto px-2 pb-2">
              {runsLoading && (
                <div className="px-1 py-2">
                  <StateNotice kind="loading" title="Loading conversations…" />
                </div>
              )}
              {runsError && (
                <div className="px-1 py-2">
                  <StateNotice kind="error" title="Failed to load threads." />
                </div>
              )}
              {!runsLoading && !runsError && filteredThreads.length === 0 && (
                <div className="space-y-2 px-1 py-2">
                  <StateNotice
                    kind="empty"
                    title={
                      threads.length === 0 ? 'No conversations yet' : 'No threads match your search'
                    }
                    message={
                      threads.length === 0
                        ? 'Start a run to begin a thread, or open the Aria assistant to chat.'
                        : 'Clear the search to see every conversation.'
                    }
                  />
                </div>
              )}
              {filteredThreads.map((t) => (
                <ThreadRow
                  key={t.id}
                  thread={t}
                  active={t.id === activeThreadId}
                  onClick={() => handleSelectThread(t.id)}
                />
              ))}
            </div>
          </Card>

          {/* ---------- Transcript ---------- */}
          <Card className="chat-thread-panel min-h-0 min-w-0 gap-0 rounded-lg bg-card max-[900px]:h-full! max-[900px]:group-data-[mobile-pane=list]/chat:hidden">
            <header className="flex flex-wrap items-center gap-2.5 border-b border-border px-3 py-2 tracking-normal normal-case max-[900px]:row-gap-1.5">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="chat-back hidden text-foreground max-[900px]:inline-flex"
                aria-label="Back to conversations"
                onClick={() => setMobilePane('list')}
              >
                <span aria-hidden>←</span> Back to conversations
              </Button>
              <div className="min-w-0 flex-1">
                <div
                  className="h-ttl line-clamp-2 break-words text-sm leading-[22px] font-semibold text-foreground"
                  title={activeThread?.title}
                >
                  {activeThread ? activeThread.title : 'Select a thread'}
                </div>
                <div className="h-parts mt-0.5 break-words text-xs leading-[18px] text-muted-foreground">
                  {activeThread ? activeThread.participants.join(' · ') : '—'}
                </div>
              </div>
              <Badge
                variant="outline"
                className="ml-auto shrink-0 border-success/40 bg-success-surface text-success"
              >
                <span className="size-1.5 rounded-full bg-current" aria-hidden /> Audited
              </Badge>
            </header>

            {activeRun && (
              <div className="chat-run-context min-w-0 border-b border-border px-3 py-2">
                <DelegationTree runId={activeRun.id} agentName={activeAgent?.name} />
                <div className="chat-inline-approvals mt-1.5">
                  <ReviewQueue runId={activeRun.id} />
                </div>
              </div>
            )}

            <div className="chat-stack min-w-0 flex-1 overflow-y-auto px-4 py-3.5" ref={stackRef}>
              {!activeThread && (
                <StateNotice
                  kind="empty"
                  title="No conversation selected"
                  message="Pick a thread on the left to read the audited transcript."
                />
              )}
              {activeThread && trajLoading && messages.length === 0 && (
                <StateNotice kind="loading" title="Loading transcript…" />
              )}
              {activeThread && trajError && (
                <Alert variant="destructive" className="error-state mb-2">
                  <AlertTitle className="text-sm leading-[22px] font-medium">
                    Failed to load this transcript.
                  </AlertTitle>
                  <AlertAction>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        void refetchTrajectory();
                      }}
                    >
                      Retry
                    </Button>
                  </AlertAction>
                </Alert>
              )}
              {activeThread && !trajLoading && !trajError && messages.length === 0 && (
                <StateNotice
                  kind="empty"
                  title="No messages recorded yet"
                  message="No transcript is recorded for this run. Inject a message below to start one."
                />
              )}
              {messages.map((m, idx) => {
                const prev = idx > 0 ? messages[idx - 1] : undefined;
                const showHandoffMarker =
                  !!prev && prev.sender !== m.sender && !m.isHuman && !m.isSystem;
                return (
                  <div key={m.id}>
                    {showHandoffMarker && (
                      <HandoffMarker from={prev!.sender} to={m.sender} />
                    )}
                    <MessageBubble msg={m} />
                  </div>
                );
              })}
            </div>

            {injectError && (
              <Alert variant="destructive" className="error-state mx-3 mb-2">
                <AlertTitle className="text-sm leading-[22px] font-medium">
                  {injectError}
                </AlertTitle>
              </Alert>
            )}
            <div className="chat-compose min-w-0 border-t border-border bg-muted/20 p-3 pr-24">
              <div className="mb-1.5 text-xs leading-[18px] text-muted-foreground">
                Inject message as Human Operator
              </div>
              <div className="row flex items-end gap-2 rounded-lg border border-input bg-background p-2">
                <Textarea
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={onComposeKey}
                  placeholder={
                    activeThread
                      ? 'Inject a message into this thread (recorded as Human → all participants, ⌘/Ctrl + Enter to send)'
                      : 'Select a thread to inject a message…'
                  }
                  aria-label="Inject message"
                  disabled={!activeThread}
                  className="min-h-10 max-h-[100px] flex-1 resize-none border-0 bg-transparent px-1 py-1.5 text-sm focus-visible:ring-0 focus-visible:ring-offset-0"
                />
                <Button
                  className="h-9 shrink-0"
                  onClick={handleSend}
                  disabled={!activeThread || !draft.trim()}
                  type="button"
                >
                  Send ▶
                </Button>
              </div>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}

// ---------- Sub-components ----------
function ThreadRow({
  thread,
  active,
  onClick,
}: {
  thread: ChatThread;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      data-thread-id={thread.id}
      data-testid={`thread-${thread.id}`}
      className={`chat-ch group/thread flex w-full min-w-0 cursor-pointer flex-col gap-1.5 rounded-md border-b border-border border-x-0 border-t-0 px-3 py-2 text-left transition-colors duration-[180ms] ease-out hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background motion-reduce:transition-none${active ? ' active bg-muted/60' : ''}`}
      onClick={onClick}
      aria-current={active ? 'true' : undefined}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        {thread.participantRoles.slice(0, 3).map((r, i) => (
          <span
            key={i}
            className={`inline-block size-4 shrink-0 rounded-full border border-border ${r === 'human' ? 'bg-primary/70' : 'bg-muted-foreground/50'} ${i === 0 ? '' : '-ml-1.5'}`}
            aria-hidden
          />
        ))}
        <div
          className="ttl ml-1 line-clamp-2 min-w-0 break-words text-[13px] leading-5 font-semibold text-foreground"
          title={thread.title}
        >
          {thread.title}
        </div>
      </div>
      <div className="preview line-clamp-2 min-w-0 break-words whitespace-normal text-xs leading-[18px] text-muted-foreground">
        {thread.lastMessage}
      </div>
      <div className="meta mt-0 flex flex-wrap items-center gap-1.5 text-xs leading-[18px] text-muted-foreground">
        <span>
          {thread.participants.length}{' '}
          {thread.participants.length === 1 ? 'participant' : 'participants'}
        </span>
        <span aria-hidden>·</span>
        <span>{formatTime(thread.lastTimestamp)}</span>
        <StatusBadge status={thread.status} size="sm" />
        {thread.unreadCount > 0 && (
          <Badge variant="default" className="un ml-auto tabular-nums">
            {thread.unreadCount}
          </Badge>
        )}
      </div>
    </button>
  );
}

function MessageBubble({ msg }: { msg: ChatMessage }) {
  const kind = msg.isHuman ? 'human' : msg.isSystem ? 'system' : 'agent';
  const cls = [
    'msg flex gap-2.5 rounded-lg border border-border bg-muted/20 px-3 py-2',
    msg.isHandoff ? 'handoff' : '',
    msg.isSystem ? 'system bg-muted/40' : '',
    msg.isHuman ? 'human border-primary/30 bg-primary/10' : '',
    msg.isFresh ? 'fresh ring-1 ring-primary/20' : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <div className={cls} data-msg-kind={kind}>
      <div
        className="flex size-7 shrink-0 items-center justify-center rounded-full border border-border bg-muted text-[11px] font-semibold text-foreground"
        data-sender-role={msg.senderRole}
        aria-hidden
      >
        {avatarInitials(msg.sender)}
      </div>
      <div className="min-w-0 flex-1">
        <div className="head mb-1 flex flex-wrap items-baseline gap-2">
          <span className="who text-[13px] leading-5 font-semibold text-foreground">
            {msg.sender}
          </span>
          <span className="when text-xs leading-[18px] text-muted-foreground">
            {formatTime(msg.timestamp)}
          </span>
        </div>
        <div className="msg-body min-w-0 break-words whitespace-pre-wrap text-sm leading-[22px] text-foreground">
          {msg.content || <em>(empty)</em>}
        </div>
      </div>
    </div>
  );
}

function HandoffMarker({ from, to }: { from: string; to: string }) {
  return (
    <div
      className="my-2.5 flex items-center gap-2 text-xs leading-[18px] text-muted-foreground"
      aria-label={`Handoff from ${from} to ${to}`}
    >
      <span className="h-px flex-1 bg-border" aria-hidden />
      <span>
        Handoff · <span className="font-medium text-foreground">{from}</span>
        {' → '}
        <span className="font-medium text-foreground">{to}</span>
      </span>
      <span className="h-px flex-1 bg-border" aria-hidden />
    </div>
  );
}
