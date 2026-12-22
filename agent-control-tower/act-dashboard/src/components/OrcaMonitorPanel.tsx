import { useQuery } from '@tanstack/react-query';
import { Radar, RefreshCw } from 'lucide-react';
import { getOrcaMonitor, type OrcaMonitor } from '../api/orcaRuntime';
import { presentError } from '../api/errorPresentation';
import { formatTimestamp } from '../utils/formatTime';
import { ErrorNotice } from './ErrorNotice';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card, CardContent, CardHeader } from './ui/card';

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function sectionError(value: unknown): string | null {
  if (!isRecord(value)) return null;
  const error = value.error;
  return typeof error === 'string' && error.trim() !== '' ? error.trim() : null;
}

function extractList(value: unknown, keys: string[]): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (!isRecord(value)) return null;
  for (const key of keys) {
    const candidate = value[key];
    if (Array.isArray(candidate)) return candidate;
  }
  return null;
}

function itemPrimary(item: unknown): string {
  if (typeof item === 'string') return item;
  if (typeof item === 'number' || typeof item === 'boolean') return String(item);
  if (!isRecord(item)) return 'Item';
  for (const key of [
    'path', 'name', 'worktree', 'selector', 'command', 'title',
    'id', 'sessionId', 'agentId', 'workerId', 'pid',
  ]) {
    const value = item[key];
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
    if (typeof value === 'number') return String(value);
  }
  return 'Item';
}

function itemMeta(item: unknown): string | null {
  if (!isRecord(item)) return null;
  const primary = itemPrimary(item);
  const parts: string[] = [];
  for (const key of [
    'status', 'state', 'agentId', 'agent', 'kind', 'pid', 'port',
  ]) {
    const value = item[key];
    if (typeof value === 'string' && value.trim() !== '' && value.trim() !== primary) {
      parts.push(`${key}: ${value.trim()}`);
    } else if (typeof value === 'number' && String(value) !== primary) {
      parts.push(`${key}: ${value}`);
    }
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

function formatValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value)?.slice(0, 120) ?? '—';
  } catch {
    return '—';
  }
}

function nonNegativeNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function formatMegabytes(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  const rounded = mb >= 100 ? Math.round(mb) : Math.round(mb * 10) / 10;
  return `${rounded} MB`;
}

function formatPercent(value: number | null): string {
  if (value === null) return '—';
  return `${Math.round(value * 10) / 10}%`;
}

interface MemorySummary {
  totalBytes: number | null;
  cpu: number | null;
  mainBytes: number | null;
  rendererBytes: number | null;
  otherBytes: number | null;
}

function memorySummary(value: unknown): MemorySummary | null {
  if (!isRecord(value)) return null;
  const app = isRecord(value.app) ? value.app : null;
  const scope = app ?? value;
  const structured = Boolean(app)
    || isRecord(value.main)
    || isRecord(value.renderer)
    || isRecord(value.other)
    || 'cpu' in scope
    || 'memory' in scope;
  if (!structured) return null;
  const partMemory = (key: 'main' | 'renderer' | 'other'): number | null => {
    const nested = isRecord(scope[key]) ? scope[key] : (isRecord(value[key]) ? value[key] : null);
    return (nested ? nonNegativeNumber(nested.memory) : null)
      ?? nonNegativeNumber(value[`${key}Bytes`]);
  };
  const summary: MemorySummary = {
    totalBytes: nonNegativeNumber(scope.memory)
      ?? nonNegativeNumber(value.totalBytes)
      ?? nonNegativeNumber(value.usedBytes),
    cpu: nonNegativeNumber(scope.cpu) ?? nonNegativeNumber(value.cpu),
    mainBytes: partMemory('main'),
    rendererBytes: partMemory('renderer'),
    otherBytes: partMemory('other'),
  };
  if (
    summary.totalBytes === null
    && summary.cpu === null
    && summary.mainBytes === null
    && summary.rendererBytes === null
    && summary.otherBytes === null
  ) {
    return null;
  }
  return summary;
}

function ListSection({
  title,
  testId,
  value,
  listKeys,
  emptyLabel,
}: {
  title: string;
  testId: string;
  value: unknown;
  listKeys: string[];
  emptyLabel: string;
}) {
  const error = sectionError(value);
  const list = error ? null : extractList(value, listKeys);
  return (
    <div data-testid={testId} className="min-w-0 rounded-md border border-border bg-muted/20 p-2.5">
      <div className="flex items-center gap-2">
        <h3 className="m-0 text-[12px] leading-[18px] font-semibold tracking-wide text-muted-foreground uppercase">
          {title}
        </h3>
        {!error && (
          <Badge variant="outline" className="ml-auto tabular-nums">
            {list ? list.length : 0}
          </Badge>
        )}
      </div>
      {error ? (
        <p className="mt-1 text-xs leading-[18px] text-warning">Unavailable — {error}</p>
      ) : list === null ? (
        <p className="mt-1 text-xs leading-[18px] text-muted-foreground">
          {value == null ? 'Unavailable' : 'No data reported.'}
        </p>
      ) : list.length === 0 ? (
        <p className="mt-1 text-xs leading-[18px] text-muted-foreground">{emptyLabel}</p>
      ) : (
        <ul className="m-0 mt-1.5 flex list-none flex-col gap-1 p-0">
          {list.slice(0, 8).map((item, index) => {
            const primary = itemPrimary(item);
            const meta = itemMeta(item);
            return (
              <li
                key={`${primary}-${index}`}
                className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-xs leading-[18px]"
              >
                <span className="min-w-0 truncate font-mono text-foreground" title={primary}>
                  {primary}
                </span>
                {meta && <span className="min-w-0 break-words text-muted-foreground">{meta}</span>}
              </li>
            );
          })}
          {list.length > 8 && (
            <li className="text-xs leading-[18px] text-muted-foreground">
              +{list.length - 8} more
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

function MemorySection({ value }: { value: unknown }) {
  const error = sectionError(value);
  const list = error ? null : extractList(value, ['items', 'entries']);
  const summary = !error && !list ? memorySummary(value) : null;
  const entries = !error && !list && !summary && isRecord(value)
    ? Object.entries(value).filter(([key]) => key !== 'error')
    : [];
  const memoryRows: Array<[string, number]> = summary
    ? ([
        ['Total', summary.totalBytes],
        ['Main', summary.mainBytes],
        ['Renderer', summary.rendererBytes],
        ['Other', summary.otherBytes],
      ] as Array<[string, number | null]>).filter((row): row is [string, number] => row[1] !== null)
    : [];

  return (
    <div data-testid="orca-monitor-memory" className="min-w-0 rounded-md border border-border bg-muted/20 p-2.5">
      <div className="flex items-center gap-2">
        <h3 className="m-0 text-[12px] leading-[18px] font-semibold tracking-wide text-muted-foreground uppercase">
          Memory
        </h3>
        {!error && list && (
          <Badge variant="outline" className="ml-auto tabular-nums">{list.length}</Badge>
        )}
        {!error && summary && (
          <Badge variant="outline" className="ml-auto tabular-nums">
            CPU {formatPercent(summary.cpu)}
          </Badge>
        )}
      </div>
      {error ? (
        <p className="mt-1 text-xs leading-[18px] text-warning">Unavailable — {error}</p>
      ) : list ? (
        list.length === 0 ? (
          <p className="mt-1 text-xs leading-[18px] text-muted-foreground">No diagnostics reported.</p>
        ) : (
          <ul className="m-0 mt-1.5 flex list-none flex-col gap-1 p-0">
            {list.slice(0, 8).map((item, index) => (
              <li key={`${itemPrimary(item)}-${index}`} className="min-w-0 truncate font-mono text-xs leading-[18px] text-foreground">
                {itemPrimary(item)}
              </li>
            ))}
          </ul>
        )
      ) : summary ? (
        memoryRows.length > 0 ? (
          <dl data-testid="orca-monitor-memory-summary" className="m-0 mt-1.5 grid gap-1">
            {memoryRows.map(([label, bytes]) => (
              <div key={label} className="flex min-w-0 items-baseline justify-between gap-2 text-xs leading-[18px]">
                <dt className="min-w-0 truncate text-muted-foreground">{label}</dt>
                <dd className="m-0 font-mono tabular-nums text-foreground">{formatMegabytes(bytes)}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="mt-1 text-xs leading-[18px] text-muted-foreground">No memory diagnostics reported.</p>
        )
      ) : entries.length > 0 ? (
        <dl className="m-0 mt-1.5 grid gap-1">
          {entries.slice(0, 8).map(([key, entry]) => (
            <div key={key} className="flex min-w-0 items-baseline gap-2 text-xs leading-[18px]">
              <dt className="min-w-0 truncate font-mono text-muted-foreground">{key}</dt>
              <dd className="m-0 min-w-0 break-words font-mono text-foreground">{formatValue(entry)}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="mt-1 text-xs leading-[18px] text-muted-foreground">
          {value == null ? 'Unavailable' : 'No diagnostics reported.'}
        </p>
      )}
    </div>
  );
}

/**
 * Compact live view over the Orca runtime's diagnostic subcommands:
 * `worktree ps`, `agent list`, `worker-list`, and `diagnostics memory`.
 */
export default function OrcaMonitorPanel() {
  const { data, isLoading, isError, error, refetch, isFetching } = useQuery<OrcaMonitor>({
    queryKey: ['orca-monitor'],
    queryFn: getOrcaMonitor,
    retry: false,
    refetchInterval: 15_000,
  });

  return (
    <section className="panel mb-4" aria-labelledby="ops-orca-h" data-testid="orca-monitor-panel">
      <Card className="gap-0">
        <CardHeader className="flex flex-row items-center justify-between gap-2 border-b border-border">
          <h2
            id="ops-orca-h"
            className="m-0 flex flex-wrap items-center gap-2 border-0 bg-transparent p-0 text-[14px] leading-[22px] tracking-normal normal-case text-card-foreground"
          >
            <Radar className="size-4 text-primary" aria-hidden />
            Orca Live Monitor
            {data?.checkedAt && (
              <span className="text-[12px] leading-[18px] font-normal text-muted-foreground">
                checked {formatTimestamp(data.checkedAt)}
              </span>
            )}
          </h2>
          <Button
            type="button"
            variant="outline"
            size="sm"
            busy={isFetching}
            aria-label="Reload Orca monitor"
            onClick={() => { void refetch(); }}
          >
            <RefreshCw aria-hidden="true" />
            Reload
          </Button>
        </CardHeader>
        <CardContent className="p-3">
          {isLoading && (
            <div className="text-sm leading-[22px] text-muted-foreground">
              Loading Orca monitor…
            </div>
          )}
          {isError && (
            <ErrorNotice
              presented={presentError(error, 'The Orca runtime monitor is unavailable.')}
              onRetry={() => { void refetch(); }}
            />
          )}
          {!isLoading && !isError && data && (
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
              <ListSection
                title="Worktrees"
                testId="orca-monitor-worktrees"
                value={data.worktrees}
                listKeys={['processes', 'worktrees', 'items', 'list']}
                emptyLabel="No worktree processes."
              />
              <ListSection
                title="Active agents & terminals"
                testId="orca-monitor-agents"
                value={data.agents}
                listKeys={['agents', 'sessions', 'terminals', 'items', 'list']}
                emptyLabel="No active agents or terminals."
              />
              <ListSection
                title="Workers"
                testId="orca-monitor-workers"
                value={data.workers}
                listKeys={['workers', 'items', 'list']}
                emptyLabel="No workers reported."
              />
              <MemorySection value={data.memory} />
            </div>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
