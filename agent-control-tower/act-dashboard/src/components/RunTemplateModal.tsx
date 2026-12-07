import { useState, useEffect, useMemo } from 'react';
import { getKnowledgeYaml, instantiateWorkflowTemplate } from '../api/knowledge';
import { apiErrorMessage } from '../api/operatorSession';
import { extractTemplateParams } from '../utils/workflowTemplateParams';
import { Alert, AlertDescription } from './ui/alert';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/dialog';
import { Field } from './ui/field';
import { Input } from './ui/input';
import type { KnowledgeItem } from '../types';

interface Props {
  item: KnowledgeItem;
  onClose: () => void;
  onSuccess: () => void;
}

// repoUrl has a server-side system default (backend substitutes it when absent),
// so it is the only parameter the operator may leave empty.
const OPTIONAL_PARAMS = new Set(['repoUrl']);

const PARAM_PLACEHOLDERS: Record<string, string> = {
  issueRef: '#42',
  issueRepo: 'owner/repo',
};

export default function RunTemplateModal({ item, onClose, onSuccess }: Props) {
  const [yaml, setYaml] = useState('');
  const [loading, setLoading] = useState(true);
  const [params, setParams] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    getKnowledgeYaml(item.id)
      .then((y) => {
        setYaml(y || '');
        const extracted = extractTemplateParams(y || '');
        const initial: Record<string, string> = {};
        extracted.forEach((p) => { initial[p] = ''; });
        setParams(initial);
      })
      .catch(() => setYaml(''))
      .finally(() => setLoading(false));
  }, [item.id]);

  const paramNames = useMemo(() => Object.keys(params).sort(), [params]);

  // Parameters detected in the template are required — the backend substitutes
  // only the provided keys, so submitting empties would leave literal
  // {placeholder} tokens in the prompt.
  const missingRequired = useMemo(
    () => paramNames.filter((n) => !OPTIONAL_PARAMS.has(n) && !(params[n] ?? '').trim()),
    [paramNames, params],
  );

  const handleSubmit = async () => {
    if (missingRequired.length > 0) {
      setError(`Required parameters missing: ${missingRequired.join(', ')}`);
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      // Filter out empty optional params (like repoUrl which has a system fallback)
      const filtered: Record<string, string> = {};
      for (const [k, v] of Object.entries(params)) {
        if (v.trim()) filtered[k] = v.trim();
      }
      await instantiateWorkflowTemplate(item.id, filtered);
      onSuccess();
    } catch (e: unknown) {
      setError(apiErrorMessage(e, (e as Error)?.message ?? 'Failed to instantiate'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent
        className="z-50! gap-4 rounded-[10px]! border-border! bg-card! p-4 shadow-lg!"
        aria-modal="true"
        aria-labelledby="run-tpl-title"
        style={{ width: 'min(480px, 94vw)', height: 'auto', maxWidth: 'calc(100vw - 2rem)' }}
      >
        <DialogTitle id="run-tpl-title" className="pr-10">
          Run {item.name}
        </DialogTitle>
        <DialogDescription>
          Required parameters are substituted into the template prompts before the
          chain starts.
        </DialogDescription>

        {loading ? (
          <p role="status" className="text-sm leading-[22px] text-muted-foreground">
            Loading parameters...
          </p>
        ) : paramNames.length === 0 ? (
          <p className="text-sm leading-[22px] text-muted-foreground">
            This template has no parameters. Click Run to start it immediately.
          </p>
        ) : (
          <div className="flex flex-col gap-3">
            {paramNames.map((name) => (
              <Field
                key={name}
                id={`run-param-${name}`}
                label={name}
                description={name === 'repoUrl' ? 'Leave empty to use the system default.' : undefined}
              >
                {(control) => (
                  <Input
                    {...control}
                    value={params[name] ?? ''}
                    onChange={(e) => setParams((prev) => ({ ...prev, [name]: e.target.value }))}
                    placeholder={PARAM_PLACEHOLDERS[name] ?? ''}
                    aria-invalid={missingRequired.includes(name) || undefined}
                  />
                )}
              </Field>
            ))}
          </div>
        )}

        {missingRequired.length > 0 && (
          <Alert variant="destructive">
            <AlertDescription>
              Required parameters missing: {missingRequired.join(', ')}
            </AlertDescription>
          </Alert>
        )}
        {error && (
          <Alert variant="destructive">
            <AlertDescription className="whitespace-pre-wrap">{error}</AlertDescription>
          </Alert>
        )}

        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            onClick={handleSubmit}
            disabled={loading || missingRequired.length > 0}
            busy={submitting}
            busyLabel="Starting..."
          >
            Run
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
