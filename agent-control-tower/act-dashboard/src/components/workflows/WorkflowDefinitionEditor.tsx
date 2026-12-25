import { useEffect, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Field } from '../ui/field';
import { Input } from '../ui/input';
import { Select } from '../ui/select';
import { Textarea } from '../ui/textarea';
import type {
  WorkflowCategory,
  WorkflowDefinition,
  WorkflowValidationResult,
} from '../../api/dynamicWorkflows';

export interface WorkflowDefinitionDraft {
  slug: string;
  name: string;
  description: string;
  category: WorkflowCategory;
  yaml: string;
}

export interface WorkflowDefinitionEditorProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Null creates a new revision; a DRAFT row edits in place. */
  definition: WorkflowDefinition | null;
  busy?: boolean;
  error?: string | null;
  validate: (yaml: string) => Promise<WorkflowValidationResult>;
  onSave: (draft: WorkflowDefinitionDraft) => void;
  onPublish: (draft: WorkflowDefinitionDraft) => void;
  onArchive: () => void;
}

const CATEGORIES: WorkflowCategory[] = ['PA', 'FACTORY', 'DEV', 'HOMELAB', 'CUSTOM'];

const STARTER_YAML = `slug: my-workflow
name: My Workflow
category: CUSTOM
entry: start
inputs:
  - name: request
    type: STRING
    required: true
    description: What the workflow should do
nodes:
  - id: start
    kind: AGENT
    agent: pa-specialist
    prompt: "Handle {{inputs.request}}"
    next: END
`;

/**
 * Authoring drawer for one YAML revision: validate the pasted document against
 * the engine parser, then save a draft, publish it, or archive the definition.
 * Slug is immutable once a revision exists (it is the natural key).
 */
export function WorkflowDefinitionEditor({
  open,
  onOpenChange,
  definition,
  busy = false,
  error = null,
  validate,
  onSave,
  onPublish,
  onArchive,
}: WorkflowDefinitionEditorProps) {
  const [slug, setSlug] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState<WorkflowCategory>('CUSTOM');
  const [yaml, setYaml] = useState(STARTER_YAML);
  const [validating, setValidating] = useState(false);
  const [validation, setValidation] = useState<WorkflowValidationResult | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [yamlScrollTop, setYamlScrollTop] = useState(0);

  useEffect(() => {
    if (!open) return;
    setSlug(definition?.slug ?? '');
    setName(definition?.name ?? '');
    setDescription(definition?.description ?? '');
    setCategory(definition?.category ?? 'CUSTOM');
    setYaml(definition?.definitionYaml ?? STARTER_YAML);
    setValidation(null);
    setValidationError(null);
    setConfirmArchive(false);
    setYamlScrollTop(0);
  }, [open, definition]);

  const draft: WorkflowDefinitionDraft = {
    slug: slug.trim(),
    name: name.trim(),
    description,
    category,
    yaml,
  };
  const readOnly = definition !== null && definition.status !== 'DRAFT';
  const canSubmit = !readOnly && draft.slug.length > 0 && draft.name.length > 0
    && yaml.trim().length > 0 && !busy && (validation === null || validation.valid);
  const lineNumbers = yaml.split('\n').map((_, index) => index + 1).join('\n');

  const handleValidate = async () => {
    setValidating(true);
    setValidationError(null);
    setValidation(null);
    try {
      setValidation(await validate(yaml));
    } catch {
      setValidationError('The validation request failed. Check the backend and try again.');
    } finally {
      setValidating(false);
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] w-[min(92vw,64rem)] max-w-[calc(100vw-2rem)] overflow-x-hidden overflow-y-auto bg-card sm:max-w-3xl" data-testid="workflow-editor">
        <DialogHeader>
          <DialogTitle>
            {definition
              ? definition.status === 'DRAFT'
                ? `Edit ${definition.slug}`
                : `Inspect ${definition.slug}`
              : 'New workflow'}
          </DialogTitle>
          <DialogDescription>
            {definition
              ? `Revision ${definition.slug}@${definition.version} — ${definition.status.toLowerCase()}.`
              : 'A new draft revision. Publishing archives the previous active revision of the same slug.'}
          </DialogDescription>
        </DialogHeader>

        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          <Field label="Slug">
            {(control) => (
              <Input
                {...control}
                value={slug}
                disabled={definition !== null}
                placeholder="quote-to-order"
                onChange={(event) => setSlug(event.target.value)}
              />
            )}
          </Field>
          <Field label="Name">
            {(control) => (
              <Input
                {...control}
                value={name}
                disabled={readOnly}
                placeholder="Quote to Order"
                onChange={(event) => setName(event.target.value)}
              />
            )}
          </Field>
          <Field label="Category">
            {(control) => (
              <Select
                {...control}
                value={category}
                disabled={readOnly}
                onChange={(event) => setCategory(event.target.value as WorkflowCategory)}
              >
                {CATEGORIES.map((value) => (
                  <option key={value} value={value}>{value}</option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Description">
            {(control) => (
              <Input
                {...control}
                value={description}
                disabled={readOnly}
                placeholder="What this workflow handles"
                onChange={(event) => setDescription(event.target.value)}
              />
            )}
          </Field>
        </div>

        <Field label="Definition YAML" description="Validated by the engine's workflow parser before it can be published.">
          {(control) => (
            <div className="flex min-w-0 max-w-full gap-2 overflow-hidden rounded-md border border-input bg-background">
              <div className="h-64 max-h-80 shrink-0 overflow-hidden border-r border-border" aria-hidden="true">
                <pre
                  className="m-0 px-2 py-2 text-right font-mono text-xs leading-[18px] text-muted-foreground select-none"
                  style={{ transform: `translateY(-${yamlScrollTop}px)` }}
                >
                  {lineNumbers}
                </pre>
              </div>
              <Textarea
                {...control}
                value={yaml}
                rows={16}
                wrap="off"
                spellCheck={false}
                readOnly={readOnly}
                className="workflow-editor-textarea h-64 max-h-80 min-w-0 flex-1 overflow-auto rounded-none border-0 bg-transparent px-2.5 py-2 font-mono text-xs leading-[18px] whitespace-pre focus-visible:ring-0"
                onScroll={(event) => setYamlScrollTop(event.currentTarget.scrollTop)}
                onChange={(event) => {
                  setYaml(event.target.value);
                  setValidation(null);
                  setValidationError(null);
                }}
              />
            </div>
          )}
        </Field>

        <div className="flex min-h-6 flex-wrap items-center gap-2" aria-live="polite">
          <Button
            type="button"
            variant="outline"
            size="sm"
            busy={validating}
            disabled={busy || yaml.trim().length === 0}
            onClick={handleValidate}
          >
            Validate YAML
          </Button>
          {validation?.valid && (
            <Badge variant="outline" data-tone="success" data-testid="yaml-validation-valid">
              Valid workflow document
            </Badge>
          )}
          {validation && !validation.valid && (
            <span className="text-xs font-medium text-destructive" data-testid="yaml-validation-errors">
              {validation.errors.length} validation error{validation.errors.length === 1 ? '' : 's'}
            </span>
          )}
          {validationError && (
            <span className="text-xs font-medium text-destructive">{validationError}</span>
          )}
        </div>

        {validation && !validation.valid && validation.errors.length > 0 && (
          <ul className="m-0 flex list-disc flex-col gap-1 rounded-md border border-destructive/40 bg-destructive/5 p-3 pl-7 text-xs leading-[18px] text-destructive">
            {validation.errors.map((message, index) => (
              <li key={`${index}-${message}`}>{message}</li>
            ))}
          </ul>
        )}

        {error && (
          <p role="alert" className="m-0 rounded-md border border-destructive/40 bg-destructive/5 p-2 text-xs text-destructive">
            {error}
          </p>
        )}

        <DialogFooter className="flex-wrap">
          {definition && definition.status === 'DRAFT' && (
            <Button type="button" variant="destructive" size="sm" disabled={busy} onClick={() => setConfirmArchive(true)}>
              Archive
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            disabled={!canSubmit}
            busy={busy}
            onClick={() => onSave(draft)}
          >
            {definition ? 'Save draft' : 'Create draft'}
          </Button>
          <Button type="button" disabled={!canSubmit} busy={busy} onClick={() => onPublish(draft)}>
            Publish
          </Button>
        </DialogFooter>
      </DialogContent>
      </Dialog>
      {/* WF-F4: nested Base UI dialog, not the shared inline ConfirmDialog,
          because the outer editor's modal marks DOM outside its portal inert
          (aria-hidden + data-base-ui-inert), which would strand a sibling
          overlay and make Confirm unreachable. Nested Base UI dialogs share
          the stack and keep the topmost popup interactive. */}
      <Dialog
        open={confirmArchive}
        onOpenChange={(next) => {
          if (!next) setConfirmArchive(false);
        }}
      >
        <DialogContent
          showCloseButton={false}
          className="max-h-[85vh] w-[min(92vw,28rem)] max-w-[calc(100vw-2rem)] overflow-y-auto bg-card"
          data-testid="workflow-archive-confirm"
        >
          <DialogHeader>
            <DialogTitle>Archive this workflow?</DialogTitle>
            <DialogDescription>
              Archiving removes this revision from the active catalog. Publish a new revision to restore the workflow.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setConfirmArchive(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => {
                setConfirmArchive(false);
                onArchive();
              }}
            >
              Confirm
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export default WorkflowDefinitionEditor;
