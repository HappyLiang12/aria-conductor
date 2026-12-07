import { useQuery } from '@tanstack/react-query';
import { getRunToolCalls } from '../api/runs';
import { Badge } from './ui/badge';

const STEPS: { key: string; label: string; tools: string[] }[] = [
  { key: 'discover', label: 'Discover', tools: ['web_fetch', 'http_request', 'query_knowledge', 'search_knowledge'] },
  { key: 'delegate', label: 'Delegate', tools: ['create_agent', 'run_agent'] },
  { key: 'clone', label: 'Clone', tools: ['git_clone'] },
  { key: 'edit', label: 'Edit', tools: ['write_file', 'read_file'] },
  { key: 'commit', label: 'Commit', tools: ['git_commit', 'git_add', 'git_checkout'] },
  { key: 'push', label: 'Push', tools: ['git_push'] },
  { key: 'pr', label: 'Open PR', tools: ['git_create_pr'] },
];

// C07: a completed step reads with the success status tone, a pending step with
// the neutral tone. These are workflow positions, not domain status enums, so
// they reuse the status palette rather than inventing a second colour map.
const STEP_TONE = {
  completed: 'border-success bg-success-surface text-success',
  pending: 'border-border bg-transparent text-muted-foreground',
} as const;

/**
 * Derives a governed dev-workflow progress bar (discover → delegate → clone → edit → commit →
 * push → PR) from a run's tool-call trajectory, giving operators an at-a-glance sense of where the
 * agent is in the flow.
 *
 * Task 16 (C20): each step is a `Badge` on the shared status tones; the
 * `.step-chip`/`.done` hooks, the `role="list"` contract, the numbering and the
 * done marker are unchanged. No percentage or activity runtime is invented —
 * the only state is the tool evidence the run actually reported.
 */
export default function WorkflowStepper({ runId }: { runId: string }) {
  const { data: toolCalls } = useQuery({
    queryKey: ['run-tool-calls', runId],
    queryFn: () => getRunToolCalls(runId),
    enabled: !!runId,
    refetchInterval: 5000,
  });
  const used = new Set((toolCalls ?? []).map((t) => t.toolName));
  return (
    <div
      className="workflow-stepper my-1.5 flex flex-wrap items-center gap-1.5"
      role="list"
      aria-label="Development workflow progress"
    >
      {STEPS.map((s, i) => {
        const done = s.tools.some((t) => used.has(t));
        const state = done ? 'completed' : 'pending';
        return (
          <Badge
            key={s.key}
            role="listitem"
            variant="outline"
            data-state={state}
            data-tone={done ? 'success' : 'neutral'}
            aria-label={`${s.label}: ${state}`}
            className={`step-chip rounded-sm px-2 py-0.5 text-xs leading-[18px] font-medium${done ? ' done' : ''} ${STEP_TONE[state]}`}
          >
            {done ? '✓ ' : `${i + 1}. `}
            {s.label}
          </Badge>
        );
      })}
    </div>
  );
}
