import { useState, useCallback } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { listConfig, updateConfig, resetConfig, type SystemConfig } from '../api/systemConfig';
import { apiErrorMessage } from '../api/operatorSession';
import { RUN_DEADLINE } from '../utils/runDeadline';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { StateNotice } from './StateNotice';

/* ── category metadata ── */

interface ConfigMeta {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  unit?: string;
}

interface CategoryDef {
  title: string;
  keys: ConfigMeta[];
}

const CATEGORIES: CategoryDef[] = [
  {
    title: 'LLM Settings',
    keys: [
      { key: 'llm.request.timeout.seconds', label: 'LLM Request Timeout', min: 30, max: 3600, step: 1, unit: 's' },
      { key: 'aria.sse.timeout.ms', label: 'Aria SSE Timeout', min: 30000, max: 3600000, step: 1000, unit: 'ms' },
    ],
  },
  {
    title: 'Execution',
    keys: [
      {
        key: RUN_DEADLINE.key,
        label: 'Run Deadline',
        min: RUN_DEADLINE.minMinutes,
        max: RUN_DEADLINE.maxMinutes,
        step: 1,
        unit: 'min',
      },
    ],
  },
  {
    title: 'Report Generation',
    keys: [
      { key: 'report.generate.max.tokens', label: 'Generate Max Tokens', min: 4096, max: 131072, step: 1024 },
      { key: 'report.amend.max.tokens', label: 'Amend Max Tokens', min: 4096, max: 131072, step: 1024 },
    ],
  },
];

/* ── local toast ── */

interface LocalToast {
  id: number;
  message: string;
  kind: 'success' | 'error';
}

let toastSeq = 0;

/* ── component ── */

export function SystemConfigPanel() {
  const queryClient = useQueryClient();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [toasts, setToasts] = useState<LocalToast[]>([]);

  const pushToast = useCallback((message: string, kind: 'success' | 'error') => {
    const id = ++toastSeq;
    setToasts((prev) => [...prev.slice(-3), { id, message, kind }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 3500);
  }, []);

  /* queries */
  const { data: configs, isLoading, error } = useQuery<SystemConfig[]>({
    queryKey: ['system-config'],
    queryFn: listConfig,
    refetchOnWindowFocus: false,
  });

  const configMap: Record<string, SystemConfig> = {};
  (configs ?? []).forEach((c) => {
    configMap[c.configKey] = c;
  });

  /* mutations */
  const saveMutation = useMutation({
    mutationFn: ({ key, value }: { key: string; value: string }) => updateConfig(key, value),
    onSuccess: (updated) => {
      queryClient.setQueryData<SystemConfig[]>(['system-config'], (old) =>
        old?.map((c) => (c.configKey === updated.configKey ? updated : c)) ?? []
      );
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[updated.configKey];
        return next;
      });
      pushToast(`Saved ${updated.configKey}`, 'success');
    },
    onError: (err: unknown) => pushToast(apiErrorMessage(err, 'Failed to save value'), 'error'),
  });

  const resetMutation = useMutation({
    mutationFn: (key: string) => resetConfig(key),
    onSuccess: (updated) => {
      queryClient.setQueryData<SystemConfig[]>(['system-config'], (old) =>
        old?.map((c) => (c.configKey === updated.configKey ? updated : c)) ?? []
      );
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[updated.configKey];
        return next;
      });
      pushToast(`Reset ${updated.configKey}`, 'success');
    },
    onError: (err: unknown) => pushToast(apiErrorMessage(err, 'Failed to reset value'), 'error'),
  });

  const currentVal = (key: string): string =>
    drafts[key] ?? configMap[key]?.configValue ?? '';

  const isDirty = (key: string): boolean =>
    key in drafts && drafts[key] !== configMap[key]?.configValue;

  const handleChange = (key: string, raw: string) => {
    setDrafts((prev) => ({ ...prev, [key]: raw }));
  };

  const handleSave = (key: string) => {
    const val = currentVal(key);
    if (val !== '') saveMutation.mutate({ key, value: val });
  };

  const handleReset = (key: string) => {
    resetMutation.mutate(key);
  };

  if (isLoading) {
    return <StateNotice kind="loading" title="Loading configuration…" />;
  }

  if (error) {
    return (
      <StateNotice
        kind="error"
        title="Configuration unavailable"
        message="Failed to load configuration. Is the backend running?"
      />
    );
  }

  return (
    <div className="relative space-y-5">
      <header className="space-y-1">
        <h2 className="text-[18px] leading-[26px] font-semibold text-foreground">System Config</h2>
        <p className="text-sm leading-[22px] text-muted-foreground">
          Runtime-configurable settings stored in the database. Changes take effect on the next
          request — no restart or rebuild required.
        </p>
      </header>

      {CATEGORIES.map((cat) => (
        <section key={cat.title} aria-labelledby={`config-category-${cat.title}`}>
          <h3
            id={`config-category-${cat.title}`}
            className="mb-2 text-sm leading-[22px] font-semibold text-foreground"
          >
            {cat.title}
          </h3>

          <div className="flex flex-col gap-2">
            {cat.keys.map((meta) => {
              const val = currentVal(meta.key);
              const dirty = isDirty(meta.key);
              // Backend descriptions may already carry a "(range: a-b)" hint;
              // the dedicated range line below renders the authoritative bounds.
              const desc = (configMap[meta.key]?.description ?? '')
                .replace(/\s*\(range:\s*[^)]*\)/gi, '')
                .trim();
              const numVal = Number(val);
              // An out-of-range or fractional value is silently clamped/rejected
              // by the runtime, so it must never look saved. Every key on this
              // panel is an integer.
              const invalidValue =
                val !== '' &&
                (!Number.isFinite(numVal) || !Number.isInteger(numVal)
                  || numVal < meta.min || numVal > meta.max);
              const controlId = `config-${meta.key}`;
              const range = `Range: ${meta.min}–${meta.max}${meta.unit ? ` ${meta.unit}` : ''}`;

              return (
                <div
                  key={meta.key}
                  className={`grid gap-3 rounded-md border px-3 py-2.5 sm:grid-cols-[minmax(0,1fr)_150px_auto] sm:items-center ${
                    invalidValue
                      ? 'border-destructive/50 bg-muted/30'
                      : dirty
                        ? 'border-primary/35 bg-primary/5'
                        : 'border-border bg-muted/30'
                  }`}
                >
                  {/* label + description */}
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <label
                        htmlFor={controlId}
                        className="text-[13px] leading-5 font-semibold text-foreground"
                      >
                        {meta.label}
                      </label>
                      {dirty && (
                        <Badge
                          variant="outline"
                          className="rounded-sm! border-primary/35! bg-primary/10! px-1.5! py-0! text-[11px]! leading-[18px]! font-medium! tracking-normal! text-primary!"
                        >
                          Modified
                        </Badge>
                      )}
                    </div>
                    <p className="mt-0.5 text-xs leading-[18px] text-muted-foreground">
                      {desc ? `${desc} ` : ''}
                      {range}
                    </p>
                  </div>

                  {/* input */}
                  <div className="flex items-center gap-1.5">
                    <Input
                      id={controlId}
                      type="number"
                      min={meta.min}
                      max={meta.max}
                      step={meta.step}
                      aria-invalid={invalidValue || undefined}
                      title={invalidValue ? `Value must be a whole number between ${meta.min} and ${meta.max}` : undefined}
                      value={val}
                      onChange={(e) => handleChange(meta.key, e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !invalidValue) handleSave(meta.key);
                      }}
                    />
                    {meta.unit && (
                      <span className="text-xs whitespace-nowrap text-muted-foreground">
                        {meta.unit}
                      </span>
                    )}
                  </div>

                  {/* actions */}
                  <div className="flex justify-end gap-1.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      title={`Save ${meta.label}`}
                      disabled={!dirty || invalidValue || saveMutation.isPending}
                      onClick={() => handleSave(meta.key)}
                    >
                      Save
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      title="Reset to default"
                      disabled={resetMutation.isPending}
                      onClick={() => handleReset(meta.key)}
                    >
                      Reset
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ))}

      {/* local toast stack */}
      {toasts.length > 0 && (
        <div
          className="absolute bottom-2 left-1/2 z-10 flex -translate-x-1/2 flex-col gap-1.5"
          aria-live="polite"
        >
          {toasts.map((t) => (
            <div
              key={t.id}
              role="status"
              className={`rounded-md border px-3.5 py-2 text-xs leading-[18px] whitespace-nowrap text-foreground ${
                t.kind === 'success'
                  ? 'border-success/45 bg-success-surface'
                  : 'border-destructive/45 bg-destructive-surface'
              }`}
            >
              {t.message}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default SystemConfigPanel;
