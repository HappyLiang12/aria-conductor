import { useEffect, useRef, useState } from 'react';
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
import {
  DEFAULT_REPORT_SLUG,
  GATE_MODES,
  WORKFLOW_STARTER_TEMPLATES,
  compileWorkflowYaml,
  createTemplateSteps,
  extractYamlHeader,
  getSubmitDisabledReason,
  normalizeGateMode,
  parseLinearWorkflowToSteps,
  syncYamlHeader,
  type BuilderStepKind,
  type WorkflowBuilderStep,
  type WorkflowTemplateId,
} from '../../utils/workflowBuilder';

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
  agents?: Array<{ id: string; name: string }>;
  busy?: boolean;
  error?: string | null;
  validate: (yaml: string) => Promise<WorkflowValidationResult>;
  onSave: (draft: WorkflowDefinitionDraft) => void;
  onPublish: (draft: WorkflowDefinitionDraft) => void;
  onArchive: () => void;
}

const CATEGORIES: WorkflowCategory[] = ['PA', 'FACTORY', 'DEV', 'HOMELAB', 'CUSTOM'];
const GATE_MODE_OPTIONS = GATE_MODES;

function parseCommaList(text: string): string[] {
  return text.split(',').map((item) => item.trim()).filter(Boolean);
}

function CommaListInput({
  label,
  ariaLabel,
  value,
  readOnly,
  placeholder,
  onChange,
}: {
  label: string;
  ariaLabel: string;
  value: string[];
  readOnly: boolean;
  placeholder: string;
  onChange: (next: string[]) => void;
}) {
  const [text, setText] = useState(() => value.join(', '));
  const textRef = useRef(text);
  textRef.current = text;

  useEffect(() => {
    const parsed = parseCommaList(textRef.current);
    if (value.join('\u0000') !== parsed.join('\u0000')) {
      const joined = value.join(', ');
      textRef.current = joined;
      setText(joined);
    }
  }, [value]);

  return (
    <Field label={label}>
      {(control) => (
        <Input
          {...control}
          aria-label={ariaLabel}
          value={text}
          readOnly={readOnly}
          placeholder={placeholder}
          onChange={(event) => {
            const next = event.target.value;
            textRef.current = next;
            setText(next);
            onChange(parseCommaList(next));
          }}
        />
      )}
    </Field>
  );
}

/**
 * Authoring drawer for one YAML revision: validate the pasted document against
 * the engine parser, then save a draft, publish it, or archive the definition.
 * Slug is immutable once a revision exists (it is the natural key).
 */
export function WorkflowDefinitionEditor({
  open,
  onOpenChange,
  definition,
  agents = [],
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
  const [yaml, setYaml] = useState('');
  const [steps, setSteps] = useState<WorkflowBuilderStep[]>([]);
  const [tab, setTab] = useState<'guided' | 'yaml'>('guided');
  const [yamlNotice, setYamlNotice] = useState<string | null>(null);
  const [validating, setValidating] = useState(false);
  const [validation, setValidation] = useState<WorkflowValidationResult | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [yamlScrollTop, setYamlScrollTop] = useState(0);
  const touchedRef = useRef(false);
  const templateRef = useRef<WorkflowTemplateId>('dev-review');
  const lastDefaultAgentRef = useRef<string | null>(null);

  const firstAgent = agents[0];
  const defaultAgent = firstAgent?.id?.trim()
    || firstAgent?.name?.trim()
    || 'default-agent';

  useEffect(() => {
    if (!open) return;
    const nextSlug = definition?.slug ?? '';
    const nextName = definition?.name ?? '';
    const nextCategory = definition?.category ?? 'CUSTOM';
    setSlug(nextSlug);
    setName(nextName);
    setDescription(definition?.description ?? '');
    setCategory(nextCategory);
    setValidation(null);
    setValidationError(null);
    setConfirmArchive(false);
    setYamlScrollTop(0);
    setYamlNotice(null);
    touchedRef.current = false;
    lastDefaultAgentRef.current = defaultAgent;
    if (definition) {
      templateRef.current = 'dev-review';
      setTab('yaml');
      setYaml(definition.definitionYaml);
      setSteps(parseLinearWorkflowToSteps(definition.definitionYaml) ?? []);
    } else {
      templateRef.current = 'dev-review';
      setTab('guided');
      const nextSteps = createTemplateSteps('dev-review', defaultAgent);
      setSteps(nextSteps);
      setYaml(compileWorkflowYaml(
        { slug: nextSlug, name: nextName, category: nextCategory },
        nextSteps,
        defaultAgent,
      ));
    }
  }, [open, definition]);

  useEffect(() => {
    if (!open || definition !== null || touchedRef.current) return;
    if (lastDefaultAgentRef.current === defaultAgent) return;
    lastDefaultAgentRef.current = defaultAgent;
    const nextSteps = createTemplateSteps(templateRef.current, defaultAgent);
    setSteps(nextSteps);
    setYaml(compileWorkflowYaml({ slug, name, category }, nextSteps, defaultAgent));
  }, [open, definition, defaultAgent]);

  const draft: WorkflowDefinitionDraft = {
    slug: slug.trim(),
    name: name.trim(),
    description,
    category,
    yaml,
  };
  const readOnly = definition !== null && definition.status !== 'DRAFT';
  const submitDisabledReason = getSubmitDisabledReason({
    readOnly,
    busy,
    slug,
    name,
    yaml,
    validation,
  });
  const canSubmit = !readOnly
    && !busy
    && draft.slug.length > 0
    && draft.name.length > 0
    && yaml.trim().length > 0
    && (validation === null || validation.valid);
  const lineNumbers = yaml.split('\n').map((_, index) => index + 1).join('\n');

  const clearValidation = () => {
    setValidation(null);
    setValidationError(null);
  };

  const handleSlugChange = (value: string) => {
    setSlug(value);
    setYaml((previous) => syncYamlHeader(previous, { slug: value }));
    clearValidation();
  };

  const handleNameChange = (value: string) => {
    setName(value);
    setYaml((previous) => syncYamlHeader(previous, { name: value }));
    clearValidation();
  };

  const handleCategoryChange = (value: WorkflowCategory) => {
    setCategory(value);
    setYaml((previous) => syncYamlHeader(previous, { category: value }));
    clearValidation();
  };

  const handleYamlChange = (nextYaml: string) => {
    touchedRef.current = true;
    setYaml(nextYaml);
    clearValidation();
    setYamlNotice(null);
    const extracted = extractYamlHeader(nextYaml);
    if (!readOnly) {
      if (extracted.name !== undefined) setName(extracted.name);
      if (extracted.category !== undefined) setCategory(extracted.category);
    }
    if (definition === null && extracted.slug !== undefined) setSlug(extracted.slug);
  };

  const commitSteps = (nextSteps: WorkflowBuilderStep[]) => {
    touchedRef.current = true;
    setSteps(nextSteps);
    setYaml(compileWorkflowYaml({ slug, name, category }, nextSteps, defaultAgent));
    clearValidation();
    setYamlNotice(null);
  };

  const applyTemplate = (templateId: WorkflowTemplateId) => {
    templateRef.current = templateId;
    commitSteps(createTemplateSteps(templateId, defaultAgent));
  };

  const updateStep = (index: number, patch: Partial<WorkflowBuilderStep>) => {
    commitSteps(steps.map((step, stepIndex) => (
      stepIndex === index ? { ...step, ...patch } : step
    )));
  };

  const changeStepKind = (index: number, kind: BuilderStepKind) => {
    const current = steps[index];
    if (!current || current.kind === kind) return;
    let next: WorkflowBuilderStep;
    if (kind === 'AGENT') {
      next = {
        id: current.id,
        kind: 'AGENT',
        agent: current.agent ?? defaultAgent,
        prompt: current.prompt ?? current.question ?? '',
      };
    } else if (kind === 'GATE') {
      next = {
        id: current.id,
        kind: 'GATE',
        question: current.question ?? current.prompt ?? 'Approve this step?',
        mode: normalizeGateMode(current.mode),
      };
    } else {
      next = {
        id: current.id,
        kind: 'REPORT',
        title: current.title ?? 'Report',
        report: current.report ?? DEFAULT_REPORT_SLUG,
      };
    }
    commitSteps(steps.map((step, stepIndex) => (stepIndex === index ? next : step)));
  };

  const addStep = () => {
    let number = steps.length + 1;
    while (steps.some((step) => step.id === `step-${number}`)) number += 1;
    commitSteps([
      ...steps,
      { id: `step-${number}`, kind: 'AGENT', agent: defaultAgent, prompt: '' },
    ]);
  };

  const removeStep = (index: number) => {
    if (steps.length <= 1) return;
    commitSteps(steps.filter((_, stepIndex) => stepIndex !== index));
  };

  const moveStep = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= steps.length) return;
    const next = [...steps];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    commitSteps(next);
  };

  const selectTab = (nextTab: 'guided' | 'yaml') => {
    if (nextTab === 'yaml') {
      setTab('yaml');
      setYamlNotice(null);
      return;
    }
    if (tab === 'guided') return;
    const parsed = parseLinearWorkflowToSteps(yaml);
    if (parsed) {
      setSteps(parsed);
      setTab('guided');
      setYamlNotice(null);
    } else {
      setYamlNotice(
        'This YAML uses advanced features and stays in YAML mode. '
        + 'Simplify it to a linear AGENT/GATE/REPORT chain to use Guided Steps.',
      );
    }
  };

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

  const renderYamlEditor = () => (
    <div role="tabpanel" id="workflow-tabpanel-yaml" aria-labelledby="workflow-tab-yaml">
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
              onChange={(event) => handleYamlChange(event.target.value)}
            />
          </div>
        )}
      </Field>
    </div>
  );

  const renderGuidedSteps = () => (
    <div
      role="tabpanel"
      id="workflow-tabpanel-guided"
      aria-labelledby="workflow-tab-guided"
      className="flex flex-col gap-3"
      data-testid="workflow-guided-builder"
    >
      <div className="flex flex-col gap-1.5">
        <span className="text-[13px] leading-5 font-medium text-foreground">Starter templates</span>
        <div className="flex flex-wrap gap-2">
          {WORKFLOW_STARTER_TEMPLATES.map((template) => (
            <Button
              key={template.id}
              type="button"
              variant="outline"
              size="sm"
              disabled={readOnly}
              title={template.description}
              data-testid={`workflow-template-${template.id}`}
              onClick={() => applyTemplate(template.id)}
            >
              {template.label}
            </Button>
          ))}
        </div>
      </div>

      <ol className="m-0 flex list-none flex-col gap-2 p-0" data-testid="workflow-builder-steps">
        {steps.map((step, index) => {
          const agentValue = step.agent?.trim() || defaultAgent;
          const agentKnown = agents.some((agent) => agent.id === agentValue);
          const modeValue = normalizeGateMode(step.mode);
          const modeKnown = GATE_MODE_OPTIONS.includes(modeValue);
          return (
            <li
              key={step.id}
              data-testid={`workflow-step-${index}`}
              className="flex flex-col gap-3 rounded-md border border-border bg-muted/20 p-3"
            >
              <header className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold text-foreground">Step {index + 1}</span>
                <Badge variant="outline">{step.kind}</Badge>
                <div className="ml-auto flex flex-wrap gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={readOnly || index === 0}
                    onClick={() => moveStep(index, -1)}
                  >
                    Move up
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={readOnly || index === steps.length - 1}
                    onClick={() => moveStep(index, 1)}
                  >
                    Move down
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={readOnly || steps.length <= 1}
                    onClick={() => removeStep(index)}
                  >
                    Remove
                  </Button>
                </div>
              </header>

              <div className="grid gap-2 sm:grid-cols-2">
                <Field label={`Step ${index + 1} kind`}>
                  {(control) => (
                    <Select
                      {...control}
                      value={step.kind}
                      disabled={readOnly}
                      onChange={(event) => changeStepKind(index, event.target.value as BuilderStepKind)}
                    >
                      <option value="AGENT">AGENT</option>
                      <option value="GATE">GATE</option>
                      <option value="REPORT">REPORT</option>
                    </Select>
                  )}
                </Field>

                {step.kind === 'AGENT' && (
                  <>
                    <Field label={`Step ${index + 1} agent`}>
                      {(control) => (
                        <Select
                          {...control}
                          value={agentValue}
                          disabled={readOnly}
                          onChange={(event) => updateStep(index, { agent: event.target.value })}
                        >
                          {agents.map((agent) => (
                            <option key={agent.id} value={agent.id}>
                              {agent.name || agent.id}
                            </option>
                          ))}
                          {!agentKnown && (
                            <option value={agentValue}>{agentValue}</option>
                          )}
                        </Select>
                      )}
                    </Field>
                    <Field label={`Step ${index + 1} prompt`}>
                      {(control) => (
                        <Textarea
                          {...control}
                          rows={2}
                          value={step.prompt ?? ''}
                          readOnly={readOnly}
                          placeholder="What should this agent do?"
                          onChange={(event) => updateStep(index, { prompt: event.target.value })}
                        />
                      )}
                    </Field>
                  </>
                )}

                {step.kind === 'GATE' && (
                  <>
                    <Field label={`Step ${index + 1} question`}>
                      {(control) => (
                        <Input
                          {...control}
                          value={step.question ?? ''}
                          readOnly={readOnly}
                          placeholder="What should the operator decide?"
                          onChange={(event) => updateStep(index, { question: event.target.value })}
                        />
                      )}
                    </Field>
                    <Field label={`Step ${index + 1} mode`}>
                      {(control) => (
                        <Select
                          {...control}
                          value={modeValue}
                          disabled={readOnly}
                          onChange={(event) => updateStep(index, { mode: event.target.value })}
                        >
                          {GATE_MODE_OPTIONS.map((mode) => (
                            <option key={mode} value={mode}>{mode}</option>
                          ))}
                          {!modeKnown && <option value={modeValue}>{modeValue}</option>}
                        </Select>
                      )}
                    </Field>
                    {modeValue === 'SELECT_OPTION' && (
                      <div className="sm:col-span-2">
                        <CommaListInput
                          label="Options"
                          ariaLabel={`Step ${index + 1} options`}
                          value={step.options ?? []}
                          readOnly={readOnly}
                          placeholder="Approve, Request changes"
                          onChange={(nextOptions) => updateStep(index, { options: nextOptions })}
                        />
                      </div>
                    )}
                    {modeValue === 'INPUT_FORM' && (
                      <div className="sm:col-span-2">
                        <CommaListInput
                          label="Form fields"
                          ariaLabel={`Step ${index + 1} form fields`}
                          value={step.fields ?? []}
                          readOnly={readOnly}
                          placeholder="notes"
                          onChange={(nextFields) => updateStep(index, { fields: nextFields })}
                        />
                      </div>
                    )}
                  </>
                )}

                {step.kind === 'REPORT' && (
                  <>
                    <Field label={`Step ${index + 1} title`}>
                      {(control) => (
                        <Input
                          {...control}
                          value={step.title ?? ''}
                          readOnly={readOnly}
                          placeholder="Report title"
                          onChange={(event) => updateStep(index, { title: event.target.value })}
                        />
                      )}
                    </Field>
                    <Field label={`Step ${index + 1} report`}>
                      {(control) => (
                        <Input
                          {...control}
                          value={step.report ?? ''}
                          readOnly={readOnly}
                          placeholder={DEFAULT_REPORT_SLUG}
                          onChange={(event) => updateStep(index, { report: event.target.value })}
                        />
                      )}
                    </Field>
                    <div className="sm:col-span-2">
                      <Field label={`Step ${index + 1} report prompt`}>
                        {(control) => (
                          <Textarea
                            {...control}
                            rows={2}
                            value={step.prompt ?? ''}
                            readOnly={readOnly}
                            placeholder="Optional HTML template, e.g. <h1>Report</h1>{{nodes.research.output.text}}"
                            onChange={(event) => updateStep(index, { prompt: event.target.value })}
                          />
                        )}
                      </Field>
                    </div>
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ol>

      <div>
        <Button type="button" variant="outline" size="sm" disabled={readOnly} onClick={addStep}>
          Add step
        </Button>
      </div>
    </div>
  );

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
                onChange={(event) => handleSlugChange(event.target.value)}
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
                onChange={(event) => handleNameChange(event.target.value)}
              />
            )}
          </Field>
          <Field label="Category">
            {(control) => (
              <Select
                {...control}
                value={category}
                disabled={readOnly}
                onChange={(event) => handleCategoryChange(event.target.value as WorkflowCategory)}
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

        <div role="tablist" aria-label="Workflow authoring mode" className="inline-flex w-fit gap-1 rounded-sm border border-border p-0.5">
          <button
            type="button"
            role="tab"
            id="workflow-tab-guided"
            aria-selected={tab === 'guided'}
            aria-controls="workflow-tabpanel-guided"
            data-testid="workflow-editor-tab-guided"
            className={`rounded-sm px-2.5 py-1 text-xs font-medium transition-colors ${
              tab === 'guided'
                ? 'bg-secondary text-secondary-foreground'
                : 'text-muted-foreground hover:text-foreground'
            }`}
            onClick={() => selectTab('guided')}
          >
            Guided Steps
          </button>
          <button
            type="button"
            role="tab"
            id="workflow-tab-yaml"
            aria-selected={tab === 'yaml'}
            aria-controls="workflow-tabpanel-yaml"
            data-testid="workflow-editor-tab-yaml"
            className={`rounded-sm px-2.5 py-1 text-xs font-medium transition-colors ${
              tab === 'yaml'
                ? 'bg-secondary text-secondary-foreground'
                : 'text-muted-foreground hover:text-foreground'
            }`}
            onClick={() => selectTab('yaml')}
          >
            YAML (Advanced)
          </button>
        </div>

        {yamlNotice && (
          <p
            role="status"
            data-testid="workflow-guided-notice"
            className="m-0 rounded-md border border-border bg-muted/30 p-2 text-xs leading-[18px] text-muted-foreground"
          >
            {yamlNotice}
          </p>
        )}

        {tab === 'guided' ? renderGuidedSteps() : renderYamlEditor()}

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
          {submitDisabledReason && (
            <span
              data-testid="workflow-submit-disabled-reason"
              className="self-center text-xs text-muted-foreground sm:mr-auto"
            >
              {submitDisabledReason}
            </span>
          )}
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
