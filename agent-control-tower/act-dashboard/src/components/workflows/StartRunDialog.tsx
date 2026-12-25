import { useEffect, useMemo, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog';
import { Button } from '../ui/button';
import { Field } from '../ui/field';
import { Input } from '../ui/input';
import { Select } from '../ui/select';
import { parseInputParams } from '../../api/dynamicWorkflows';
import type {
  WorkflowDefinition,
  WorkflowInputParam,
} from '../../api/dynamicWorkflows';

export interface StartRunDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  definition: WorkflowDefinition | null;
  busy?: boolean;
  error?: string | null;
  onStart: (inputs: Record<string, unknown>, title: string) => void;
}

type Values = Record<string, string>;

function initialValues(params: WorkflowInputParam[]): Values {
  const values: Values = {};
  for (const param of params) {
    if (param.default !== null) {
      values[param.name] = param.default;
    } else if ((param.type ?? '').toUpperCase() === 'BOOLEAN') {
      values[param.name] = 'false';
    } else {
      values[param.name] = '';
    }
  }
  return values;
}

function collectInputs(params: WorkflowInputParam[], values: Values): Record<string, unknown> {
  const inputs: Record<string, unknown> = {};
  for (const param of params) {
    const raw = values[param.name] ?? '';
    const type = (param.type ?? 'STRING').toUpperCase();
    if (raw === '' && !param.required) continue;
    if (type === 'NUMBER' && raw !== '') {
      inputs[param.name] = Number(raw);
    } else if (type === 'BOOLEAN') {
      inputs[param.name] = raw === 'true';
    } else {
      inputs[param.name] = raw;
    }
  }
  return inputs;
}

function ParamControl({ param, value, onChange }: {
  param: WorkflowInputParam;
  value: string;
  onChange: (value: string) => void;
}) {
  const type = (param.type ?? 'STRING').toUpperCase();
  const label = `${param.name}${param.required ? ' *' : ''}`;

  if (type === 'BOOLEAN') {
    return (
      <label className="flex items-center gap-2 text-[13px] leading-5 font-medium text-foreground">
        <input
          type="checkbox"
          className="size-4"
          checked={value === 'true'}
          onChange={(event) => onChange(event.target.checked ? 'true' : 'false')}
        />
        {label}
      </label>
    );
  }

  return (
    <Field label={label} description={param.description ?? undefined}>
      {(control) => (
        param.options && param.options.length > 0 ? (
          <Select {...control} value={value} onChange={(event) => onChange(event.target.value)}>
            {!param.required && <option value="">—</option>}
            {param.options.map((option) => (
              <option key={option} value={option}>{option}</option>
            ))}
          </Select>
        ) : (
          <Input
            {...control}
            type={type === 'NUMBER' ? 'number' : 'text'}
            value={value}
            placeholder={param.default ?? undefined}
            onChange={(event) => onChange(event.target.value)}
          />
        )
      )}
    </Field>
  );
}

/**
 * Run launcher: the form is generated from the definition's `inputsSchemaJson`
 * (type, required, default, ENUM options), so a new template needs no page change.
 */
export function StartRunDialog({
  open,
  onOpenChange,
  definition,
  busy = false,
  error = null,
  onStart,
}: StartRunDialogProps) {
  const params = useMemo(
    () => parseInputParams(definition?.inputsSchemaJson ?? null),
    [definition?.inputsSchemaJson],
  );
  const [values, setValues] = useState<Values>({});
  const [title, setTitle] = useState('');

  useEffect(() => {
    if (!open) return;
    setValues(initialValues(params));
    setTitle('');
  }, [open, definition?.id, params]);

  const missing = params.filter((param) => param.required && !(values[param.name] ?? '').trim());

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="bg-card sm:max-w-xl" data-testid="start-run-dialog">
        <DialogHeader>
          <DialogTitle>Run {definition?.name ?? 'workflow'}</DialogTitle>
          <DialogDescription>
            {definition ? `${definition.slug}@${definition.version}` : ''}
            {params.length === 0 ? ' — this workflow takes no inputs.' : ''}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          {params.map((param) => (
            <ParamControl
              key={param.name}
              param={param}
              value={values[param.name] ?? ''}
              onChange={(value) => setValues((current) => ({ ...current, [param.name]: value }))}
            />
          ))}
          <Field label="Run title" description="Optional; defaults to the workflow name.">
            {(control) => (
              <Input
                {...control}
                value={title}
                placeholder={definition?.name ?? ''}
                onChange={(event) => setTitle(event.target.value)}
              />
            )}
          </Field>
        </div>

        {missing.length > 0 && (
          <p className="m-0 text-xs text-muted-foreground">
            Required: {missing.map((param) => param.name).join(', ')}
          </p>
        )}
        {error && (
          <p role="alert" className="m-0 rounded-md border border-destructive/40 bg-destructive/5 p-2 text-xs text-destructive">
            {error}
          </p>
        )}

        <DialogFooter>
          <Button
            type="button"
            disabled={missing.length > 0 || busy}
            busy={busy}
            onClick={() => onStart(collectInputs(params, values), title.trim())}
          >
            Start run
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default StartRunDialog;
