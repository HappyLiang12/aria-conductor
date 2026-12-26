import type { WorkflowCategory, WorkflowValidationResult } from '../api/dynamicWorkflows';

export type BuilderStepKind = 'AGENT' | 'GATE' | 'REPORT';
export type WorkflowTemplateId = 'dev-review' | 'research-report' | 'blank';
export type GateMode = 'APPROVE_REJECT' | 'SELECT_OPTION' | 'INPUT_FORM';

export const GATE_MODES: readonly GateMode[] = [
  'APPROVE_REJECT',
  'SELECT_OPTION',
  'INPUT_FORM',
];

export interface WorkflowBuilderHeader {
  slug: string;
  name: string;
  category: WorkflowCategory;
}

export interface WorkflowBuilderStep {
  id: string;
  kind: BuilderStepKind;
  agent?: string;
  prompt?: string;
  question?: string;
  mode?: string;
  /** SELECT_OPTION gate choices. */
  options?: string[];
  /** INPUT_FORM gate field names. */
  fields?: string[];
  title?: string;
  report?: string;
  /** Legacy field kept for reading older drafts; never serialized. */
  template?: string;
}

export interface WorkflowStarterTemplate {
  id: WorkflowTemplateId;
  label: string;
  description: string;
}

export const WORKFLOW_STARTER_TEMPLATES: WorkflowStarterTemplate[] = [
  {
    id: 'dev-review',
    label: 'Dev Review Pipeline',
    description: 'An agent drafts the work, a gate asks for approval, and an agent finalizes it.',
  },
  {
    id: 'research-report',
    label: 'Research & Report',
    description: 'An agent researches the request and hands off to a rendered report.',
  },
  {
    id: 'blank',
    label: 'Blank Step',
    description: 'Start with a single agent step and build from there.',
  },
];

const WORKFLOW_CATEGORIES: WorkflowCategory[] = ['PA', 'FACTORY', 'DEV', 'HOMELAB', 'CUSTOM'];
const FALLBACK_AGENT = 'default-agent';
export const DEFAULT_REPORT_SLUG = 'research-report';

export function normalizeGateMode(value: string | undefined): GateMode {
  const raw = (value ?? '').trim().toUpperCase();
  if (raw === 'SELECT_OPTION' || raw === 'DECISION') return 'SELECT_OPTION';
  if (raw === 'INPUT_FORM') return 'INPUT_FORM';
  return 'APPROVE_REJECT';
}

function resolvedAgent(value: string | undefined, defaultAgent?: string): string {
  return value?.trim() || defaultAgent?.trim() || FALLBACK_AGENT;
}

function cleanList(values: string[] | undefined): string[] {
  return (values ?? []).map((value) => value.trim()).filter(Boolean);
}

function templateSteps(templateId: WorkflowTemplateId, agent: string): WorkflowBuilderStep[] {
  switch (templateId) {
    case 'dev-review':
      return [
        {
          id: 'implement',
          kind: 'AGENT',
          agent,
          prompt: 'Implement {{inputs.request}} and summarize the changes.',
        },
        {
          id: 'review',
          kind: 'GATE',
          question: 'Approve the implementation?',
          mode: 'APPROVE_REJECT',
        },
        {
          id: 'finalize',
          kind: 'AGENT',
          agent,
          prompt: 'Finalize {{inputs.request}} based on the draft:\n\n{{nodes.implement.output.text}}\n\nReviewer feedback: {{nodes.review.output.comment}}',
        },
      ];
    case 'research-report':
      return [
        {
          id: 'research',
          kind: 'AGENT',
          agent,
          prompt: 'Research {{inputs.request}} and gather the key findings.',
        },
        {
          id: 'report',
          kind: 'REPORT',
          title: 'Research Report',
          report: 'research-report',
          prompt: '<h1>Research Report</h1><p>Report: research-report</p><div>{{nodes.research.output.text}}</div>',
        },
      ];
    case 'blank':
    default:
      return [
        {
          id: 'step-1',
          kind: 'AGENT',
          agent,
          prompt: 'Handle {{inputs.request}}',
        },
      ];
  }
}

export function createTemplateSteps(
  templateId: WorkflowTemplateId,
  defaultAgent: string,
): WorkflowBuilderStep[] {
  return templateSteps(templateId, resolvedAgent(undefined, defaultAgent));
}

function quoteYamlString(value: string): string {
  const escaped = value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t');
  return `"${escaped}"`;
}

function yamlToken(value: string): string {
  const trimmed = value.trim();
  if (trimmed && /^[A-Za-z0-9_.-]+$/.test(trimmed)) return trimmed;
  return quoteYamlString(value);
}

function headerScalar(value: string): string {
  if (value === '') return '""';
  if (value !== value.trim()) return quoteYamlString(value);
  if (/[:#[\]{},&*!|>'"%@`]/.test(value)) return quoteYamlString(value);
  return value;
}

export function compileWorkflowYaml(
  header: WorkflowBuilderHeader,
  steps: WorkflowBuilderStep[],
  defaultAgent?: string,
): string {
  const agentFallback = resolvedAgent(undefined, defaultAgent);
  const effectiveSteps: WorkflowBuilderStep[] = steps.length > 0
    ? steps
    : templateSteps('blank', agentFallback);
  const entry = effectiveSteps[0].id;
  const lines: string[] = [
    `slug: ${quoteYamlString(header.slug)}`,
    `name: ${quoteYamlString(header.name)}`,
    `category: ${header.category}`,
    `entry: ${yamlToken(entry)}`,
    'inputs:',
    '  - name: request',
    '    type: STRING',
    '    required: true',
    '    description: "What the workflow should do"',
    'nodes:',
  ];

  effectiveSteps.forEach((step, index) => {
    const next = index < effectiveSteps.length - 1 ? effectiveSteps[index + 1].id : 'END';
    lines.push(`  - id: ${yamlToken(step.id)}`);
    lines.push(`    kind: ${step.kind}`);
    if (step.kind === 'AGENT') {
      lines.push(`    agent: ${quoteYamlString(resolvedAgent(step.agent, agentFallback))}`);
      lines.push(`    prompt: ${quoteYamlString(step.prompt ?? '')}`);
    } else if (step.kind === 'GATE') {
      const question = step.question ?? step.prompt ?? 'Approve this step?';
      const mode = normalizeGateMode(step.mode);
      const options = cleanList(step.options);
      const fields = cleanList(step.fields);
      lines.push(`    prompt: ${quoteYamlString(question)}`);
      lines.push('    gate:');
      lines.push(`      mode: ${mode}`);
      if (mode === 'SELECT_OPTION' && options.length > 0) {
        lines.push(`      options: [${options.map(yamlToken).join(', ')}]`);
      }
      if (mode === 'INPUT_FORM' && fields.length > 0) {
        lines.push('      fields:');
        for (const field of fields) {
          lines.push(`        - name: ${yamlToken(field)}`);
          lines.push('          type: STRING');
        }
      }
      lines.push('    routes:');
      lines.push("      - when: decision == 'APPROVED'");
      lines.push(`        goto: ${yamlToken(next)}`);
    } else if (step.kind === 'REPORT') {
      const report = step.report?.trim() || DEFAULT_REPORT_SLUG;
      lines.push(`    title: ${quoteYamlString(step.title ?? 'Report')}`);
      lines.push(`    report: ${quoteYamlString(report)}`);
      if (step.prompt !== undefined && step.prompt.trim() !== '') {
        lines.push(`    prompt: ${quoteYamlString(step.prompt)}`);
      }
    }
    lines.push(`    next: ${yamlToken(next)}`);
  });

  return `${lines.join('\n')}\n`;
}

function parseYamlScalar(raw: string): string | null {
  const text = raw.trim();
  if (!text) return '';
  if (text.startsWith('"') && text.endsWith('"') && text.length >= 2) {
    return text
      .slice(1, -1)
      .replace(/\\(["\\/bfnrt])/g, (_, char: string) => {
        switch (char) {
          case 'b': return '\b';
          case 'f': return '\f';
          case 'n': return '\n';
          case 'r': return '\r';
          case 't': return '\t';
          default: return char;
        }
      });
  }
  if (text.startsWith("'") && text.endsWith("'") && text.length >= 2) {
    return text.slice(1, -1).replace(/''/g, "'");
  }
  return text;
}

export function extractYamlHeader(yaml: string): Partial<WorkflowBuilderHeader> {
  const result: Partial<WorkflowBuilderHeader> = {};
  for (const raw of yaml.split(/\r?\n/)) {
    if (!raw || raw.startsWith(' ') || raw.startsWith('\t') || raw.trimStart().startsWith('#')) continue;
    const match = /^(slug|name|category):(?:\s+(.*))?$/.exec(raw.trimEnd());
    if (!match) continue;
    const key = match[1];
    const value = parseYamlScalar(match[2] ?? '') ?? '';
    if (key === 'slug' && result.slug === undefined) result.slug = value;
    if (key === 'name' && result.name === undefined) result.name = value;
    if (key === 'category' && result.category === undefined) {
      const upper = value.trim().toUpperCase() as WorkflowCategory;
      if (WORKFLOW_CATEGORIES.includes(upper)) result.category = upper;
    }
  }
  return result;
}

export function syncYamlHeader(
  yaml: string,
  header: Partial<WorkflowBuilderHeader>,
): string {
  const order: Array<keyof WorkflowBuilderHeader> = ['slug', 'name', 'category'];
  const lines = yaml.split('\n');
  const present = new Set<string>();
  const updated = lines.map((line) => {
    const match = /^(slug|name|category):/.exec(line);
    if (!match) return line;
    const key = match[1] as keyof WorkflowBuilderHeader;
    const value = header[key];
    if (value === undefined) return line;
    present.add(key);
    return `${key}: ${headerScalar(String(value))}`;
  });
  const missing = order
    .filter((key) => header[key] !== undefined && !present.has(key))
    .map((key) => `${key}: ${headerScalar(String(header[key]))}`);
  return [...missing, ...updated].join('\n');
}

interface YamlLine {
  indent: number;
  text: string;
}

function toLines(yaml: string): YamlLine[] | null {
  const lines: YamlLine[] = [];
  for (const raw of yaml.split(/\r?\n/)) {
    if (!raw.trim() || raw.trimStart().startsWith('#')) continue;
    if (raw.includes('\t')) return null;
    const indent = raw.length - raw.trimStart().length;
    lines.push({ indent, text: raw.slice(indent).trimEnd() });
  }
  return lines;
}

function splitKey(text: string): { key: string; value: string } | null {
  let quote: string | null = null;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quote) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === ':' && (index === text.length - 1 || text[index + 1] === ' ')) {
      return { key: text.slice(0, index).trim(), value: text.slice(index + 1).trim() };
    }
  }
  return null;
}

function splitInline(text: string): string[] {
  const parts: string[] = [];
  let quote: string | null = null;
  let current = '';
  for (const char of text) {
    if (quote) {
      if (char === quote) quote = null;
      current += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
      continue;
    }
    if (char === ',') {
      parts.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function parseScalar(raw: string): unknown {
  const text = raw.trim();
  if (!text) return null;
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) {
    return parseYamlScalar(text);
  }
  if (text.startsWith('[') && text.endsWith(']')) {
    const inner = text.slice(1, -1).trim();
    return inner ? splitInline(inner).map(parseScalar) : [];
  }
  if (text === 'null' || text === '~') return null;
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text);
  return text;
}

function isMapping(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseMapping(
  lines: YamlLine[],
  index: number,
  indent: number,
): { value: Record<string, unknown>; next: number } {
  const value: Record<string, unknown> = {};
  let cursor = index;
  while (
    cursor < lines.length
    && lines[cursor].indent === indent
    && !lines[cursor].text.startsWith('- ')
  ) {
    const entry = splitKey(lines[cursor].text);
    cursor += 1;
    if (!entry) continue;
    if (entry.value === '') {
      if (cursor < lines.length && lines[cursor].indent > indent) {
        const child = parseBlock(lines, cursor, lines[cursor].indent);
        value[entry.key] = child.value;
        cursor = child.next;
      } else {
        value[entry.key] = null;
      }
    } else {
      value[entry.key] = parseScalar(entry.value);
    }
  }
  return { value, next: cursor };
}

function parseSequence(
  lines: YamlLine[],
  index: number,
  indent: number,
): { value: unknown[]; next: number } {
  const items: unknown[] = [];
  let cursor = index;
  while (cursor < lines.length && lines[cursor].indent === indent && lines[cursor].text.startsWith('- ')) {
    const rest = lines[cursor].text.slice(2).trim();
    cursor += 1;
    const entry = splitKey(rest);
    if (entry && /^[A-Za-z_][\w-]*$/.test(entry.key)) {
      const item: Record<string, unknown> = {};
      if (entry.value === '') {
        if (cursor < lines.length && lines[cursor].indent > indent) {
          const child = parseBlock(lines, cursor, lines[cursor].indent);
          item[entry.key] = child.value;
          cursor = child.next;
        } else {
          item[entry.key] = null;
        }
      } else {
        item[entry.key] = parseScalar(entry.value);
      }
      while (cursor < lines.length && lines[cursor].indent > indent) {
        const child = parseBlock(lines, cursor, lines[cursor].indent);
        cursor = child.next;
        if (isMapping(child.value)) {
          Object.assign(item, child.value);
        } else {
          break;
        }
      }
      items.push(item);
    } else {
      items.push(parseScalar(rest));
    }
  }
  return { value: items, next: cursor };
}

function parseBlock(
  lines: YamlLine[],
  index: number,
  indent: number,
): { value: unknown; next: number } {
  return lines[index].text.startsWith('- ')
    ? parseSequence(lines, index, indent)
    : parseMapping(lines, index, indent);
}

function stringField(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function canonicalGateRouteDecision(when: unknown): 'APPROVED' | 'REJECTED' | null {
  if (typeof when !== 'string') return null;
  const match = /^decision\s*==\s*(?:"([^"]*)"|'([^']*)'|([A-Za-z]+))$/.exec(when.trim());
  if (!match) return null;
  const value = (match[1] ?? match[2] ?? match[3] ?? '').trim().toUpperCase();
  return value === 'APPROVED' || value === 'REJECTED' ? value : null;
}

export function parseLinearWorkflowToSteps(yaml: string): WorkflowBuilderStep[] | null {
  try {
    const lines = toLines(yaml);
    if (!lines || lines.length === 0 || lines[0].indent !== 0) return null;
    const root = parseBlock(lines, 0, 0).value;
    if (!isMapping(root)) return null;
    const rawNodes = root.nodes;
    if (!Array.isArray(rawNodes) || rawNodes.length === 0) return null;

    const steps: WorkflowBuilderStep[] = [];
    for (let rawIndex = 0; rawIndex < rawNodes.length; rawIndex += 1) {
      const raw = rawNodes[rawIndex];
      if (!isMapping(raw)) return null;
      if (Object.prototype.hasOwnProperty.call(raw, 'parallel')) return null;
      const id = stringField(raw.id)?.trim();
      if (!id) return null;
      const kind = stringField(raw.kind)?.trim().toUpperCase();
      if (Object.prototype.hasOwnProperty.call(raw, 'routes') && kind !== 'GATE') return null;
      if (kind === 'AGENT') {
        steps.push({
          id,
          kind: 'AGENT',
          agent: stringField(raw.agent) ?? '',
          prompt: stringField(raw.prompt) ?? '',
        });
      } else if (kind === 'GATE') {
        const gate = isMapping(raw.gate) ? raw.gate : {};
        const prompt = stringField(raw.prompt)
          ?? stringField(raw.question)
          ?? stringField(gate.prompt)
          ?? stringField(gate.question)
          ?? '';
        const mode = normalizeGateMode(
          stringField(gate.mode) ?? stringField(raw.mode),
        );
        const options = Array.isArray(gate.options)
          ? cleanList(gate.options.map((option) => (typeof option === 'string' ? option : String(option))))
          : [];
        const fields = Array.isArray(gate.fields)
          ? gate.fields
            .map((field) => {
              if (typeof field === 'string') return field.trim();
              if (isMapping(field) && typeof field.name === 'string') return field.name.trim();
              return '';
            })
            .filter(Boolean)
          : [];
        if (Object.prototype.hasOwnProperty.call(raw, 'routes')) {
          const routes = raw.routes;
          if (!Array.isArray(routes)) return null;
          if (routes.length > 0) {
            const targets: Partial<Record<'APPROVED' | 'REJECTED', string>> = {};
            for (const route of routes) {
              if (!isMapping(route)) return null;
              const decision = canonicalGateRouteDecision(route.when);
              const target = (stringField(route.goto) ?? stringField(route.next) ?? '').trim();
              if (!decision || !target || targets[decision] !== undefined) return null;
              targets[decision] = target;
            }
            const expectedNext = rawIndex < rawNodes.length - 1
              ? (isMapping(rawNodes[rawIndex + 1])
                ? (stringField((rawNodes[rawIndex + 1] as Record<string, unknown>).id) ?? '').trim()
                : '')
              : 'END';
            if (!targets.APPROVED) return null;
            if (targets.REJECTED !== undefined && targets.REJECTED.toUpperCase() !== 'END') return null;
            if (targets.APPROVED !== expectedNext) return null;
            const nodeNext = (stringField(raw.next) ?? '').trim();
            if (nodeNext !== expectedNext) return null;
          }
        }
        steps.push({
          id,
          kind: 'GATE',
          question: prompt,
          prompt,
          mode,
          ...(options.length > 0 ? { options } : {}),
          ...(fields.length > 0 ? { fields } : {}),
        });
      } else if (kind === 'REPORT') {
        const report = stringField(raw.report)
          ?? stringField(raw.template)
          ?? DEFAULT_REPORT_SLUG;
        const step: WorkflowBuilderStep = {
          id,
          kind: 'REPORT',
          title: stringField(raw.title) ?? '',
          report,
        };
        const reportPrompt = stringField(raw.prompt);
        if (reportPrompt !== undefined) step.prompt = reportPrompt;
        steps.push(step);
      } else {
        return null;
      }
      const next = stringField(raw.next)?.trim() ?? '';
      const index = steps.length - 1;
      const isLast = index === rawNodes.length - 1;
      if (isLast) {
        if (next && next.toUpperCase() !== 'END') return null;
      } else {
        if (!next) return null;
      }
    }

    const ids = new Set<string>();
    for (const step of steps) {
      if (ids.has(step.id)) return null;
      ids.add(step.id);
    }
    const entry = stringField(root.entry)?.trim();
    if (entry && entry !== steps[0].id) return null;
    for (let index = 0; index < rawNodes.length; index += 1) {
      const raw = rawNodes[index] as Record<string, unknown>;
      const next = stringField(raw.next)?.trim() ?? '';
      if (index < rawNodes.length - 1 && next !== steps[index + 1].id) return null;
    }
    return steps;
  } catch {
    return null;
  }
}

export interface SubmitDisabledReasonInput {
  readOnly: boolean;
  busy: boolean;
  slug: string;
  name: string;
  yaml: string;
  validation?: WorkflowValidationResult | null;
}

export function getSubmitDisabledReason({
  readOnly,
  busy,
  slug,
  name,
  yaml,
  validation,
}: SubmitDisabledReasonInput): string | null {
  if (readOnly || busy) return null;
  const missingSlug = slug.trim().length === 0;
  const missingName = name.trim().length === 0;
  if (missingSlug && missingName) return 'Enter a slug and name to continue';
  if (missingSlug) return 'Enter a slug to continue';
  if (missingName) return 'Enter a name to continue';
  if (yaml.trim().length === 0) return 'Add workflow steps or YAML content';
  if (validation && !validation.valid) return 'Fix YAML validation errors first';
  return null;
}
