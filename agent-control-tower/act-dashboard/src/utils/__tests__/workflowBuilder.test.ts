import { describe, expect, it } from 'vitest';
import {
  WORKFLOW_STARTER_TEMPLATES,
  compileWorkflowYaml,
  createTemplateSteps,
  extractYamlHeader,
  getSubmitDisabledReason,
  parseLinearWorkflowToSteps,
  syncYamlHeader,
  type WorkflowBuilderHeader,
  type WorkflowBuilderStep,
} from '../workflowBuilder';

const HEADER: WorkflowBuilderHeader = {
  slug: 'my-flow',
  name: 'My Flow',
  category: 'CUSTOM',
};

describe('workflow starter templates', () => {
  it('exposes the three starter templates with stable ids and labels', () => {
    expect(WORKFLOW_STARTER_TEMPLATES.map((template) => template.id)).toEqual([
      'dev-review',
      'research-report',
      'blank',
    ]);
    expect(WORKFLOW_STARTER_TEMPLATES.map((template) => template.label)).toEqual([
      'Dev Review Pipeline',
      'Research & Report',
      'Blank Step',
    ]);
    for (const template of WORKFLOW_STARTER_TEMPLATES) {
      expect(template.description.trim().length).toBeGreaterThan(0);
    }
  });

  it('builds the dev-review pipeline as AGENT -> GATE -> AGENT with the live agent', () => {
    const steps = createTemplateSteps('dev-review', 'agent-live');
    expect(steps.map((step) => step.kind)).toEqual(['AGENT', 'GATE', 'AGENT']);
    expect(steps[0].agent).toBe('agent-live');
    expect(steps[2].agent).toBe('agent-live');
    expect(steps[2].prompt).toBe(
      'Finalize {{inputs.request}} based on the draft:\n\n{{nodes.implement.output.text}}\n\nReviewer feedback: {{nodes.review.output.comment}}',
    );
    expect(JSON.stringify(steps)).not.toContain('pa-specialist');
  });

  it('builds research-report as AGENT -> REPORT and blank as a single AGENT', () => {
    const research = createTemplateSteps('research-report', 'agent-live');
    expect(research.map((step) => step.kind)).toEqual(['AGENT', 'REPORT']);
    expect(research[0].agent).toBe('agent-live');
    expect(research[1].title).toBeTruthy();
    expect(research[1].report).toBe('research-report');
    expect(research[1].prompt).toContain('{{nodes.research.output.text}}');

    const blank = createTemplateSteps('blank', 'agent-live');
    expect(blank).toHaveLength(1);
    expect(blank[0]).toMatchObject({ kind: 'AGENT', agent: 'agent-live' });
  });

  it('falls back to default-agent when no live agent is supplied', () => {
    for (const template of WORKFLOW_STARTER_TEMPLATES) {
      const steps = createTemplateSteps(template.id, '   ');
      const agentStep = steps.find((step) => step.kind === 'AGENT');
      expect(agentStep?.agent).toBe('default-agent');
    }
  });
});

describe('compileWorkflowYaml', () => {
  it('compiles a linear workflow with header, request input, nodes and next chain', () => {
    const steps: WorkflowBuilderStep[] = [
      { id: 'research', kind: 'AGENT', agent: 'agent-a', prompt: 'Research {{inputs.request}}' },
      { id: 'review', kind: 'GATE', question: 'Approve?', mode: 'APPROVAL' },
      { id: 'report', kind: 'REPORT', title: 'Summary', report: 'my-summary' },
    ];
    const yaml = compileWorkflowYaml(HEADER, steps, 'fallback-agent');

    expect(yaml).toContain('slug: "my-flow"');
    expect(yaml).toContain('name: "My Flow"');
    expect(yaml).toContain('category: CUSTOM');
    expect(yaml).toContain('entry: research');
    expect(yaml).toContain('inputs:');
    expect(yaml).toContain('- name: request');
    expect(yaml).toContain('type: STRING');
    expect(yaml).toContain('required: true');

    expect(yaml).toContain('- id: research');
    expect(yaml).toContain('kind: AGENT');
    expect(yaml).toContain('agent: "agent-a"');
    expect(yaml).toContain('prompt: "Research {{inputs.request}}"');
    expect(yaml).toContain('next: review');

    expect(yaml).toContain('- id: review');
    expect(yaml).toContain('kind: GATE');
    expect(yaml).toContain('prompt: "Approve?"');
    expect(yaml).toContain('    gate:\n      mode: APPROVE_REJECT');
    expect(yaml).toContain("      - when: decision == 'APPROVED'\n        goto: report");
    expect(yaml).not.toContain("REJECTED");
    expect(yaml).toContain('next: report');
    expect(yaml).not.toContain('question:');
    expect(yaml).not.toMatch(/^\s{4}mode:/m);
    expect(yaml).not.toContain('mode: APPROVAL');

    expect(yaml).toContain('- id: report');
    expect(yaml).toContain('kind: REPORT');
    expect(yaml).toContain('title: "Summary"');
    expect(yaml).toContain('report: "my-summary"');
    expect(yaml).not.toContain('template:');
    expect(yaml).toContain('next: END');
  });

  it('supports every backend gate mode and defaults a report slug', () => {
    for (const [input, expected] of [
      ['APPROVE_REJECT', 'APPROVE_REJECT'],
      ['SELECT_OPTION', 'SELECT_OPTION'],
      ['INPUT_FORM', 'INPUT_FORM'],
      ['APPROVAL', 'APPROVE_REJECT'],
    ] as const) {
      const yaml = compileWorkflowYaml(HEADER, [
        { id: 'gate', kind: 'GATE', question: 'Choose', mode: input },
      ], 'agent-a');
      expect(yaml).toContain(`      mode: ${expected}`);
      expect(yaml).not.toContain('question:');
      expect(yaml).not.toMatch(/^\s{4}mode:/m);
    }

    const reportYaml = compileWorkflowYaml(HEADER, [
      { id: 'report', kind: 'REPORT', title: 'Report' },
    ], 'agent-a');
    expect(reportYaml).toContain('report: "research-report"');
    expect(reportYaml).not.toContain('template:');
  });

  it('compiles and parses SELECT_OPTION options and INPUT_FORM fields', () => {
    const optionSteps: WorkflowBuilderStep[] = [
      {
        id: 'pick',
        kind: 'GATE',
        question: 'Which route?',
        mode: 'SELECT_OPTION',
        options: ['Approve', 'Request changes'],
      },
    ];
    const optionYaml = compileWorkflowYaml(HEADER, optionSteps, 'agent-a');
    expect(optionYaml).toContain('      mode: SELECT_OPTION');
    expect(optionYaml).toContain('      options: [Approve, "Request changes"]');
    expect(parseLinearWorkflowToSteps(optionYaml)).toEqual([
      {
        id: 'pick',
        kind: 'GATE',
        question: 'Which route?',
        prompt: 'Which route?',
        mode: 'SELECT_OPTION',
        options: ['Approve', 'Request changes'],
      },
    ]);

    const formSteps: WorkflowBuilderStep[] = [
      {
        id: 'intake',
        kind: 'GATE',
        question: 'Capture notes',
        mode: 'INPUT_FORM',
        fields: ['notes', 'owner'],
      },
    ];
    const formYaml = compileWorkflowYaml(HEADER, formSteps, 'agent-a');
    expect(formYaml).toContain('      mode: INPUT_FORM');
    expect(formYaml).toContain('      fields:\n        - name: notes\n          type: STRING');
    const parsedForm = parseLinearWorkflowToSteps(formYaml);
    expect(parsedForm).toEqual([
      {
        id: 'intake',
        kind: 'GATE',
        question: 'Capture notes',
        prompt: 'Capture notes',
        mode: 'INPUT_FORM',
        fields: ['notes', 'owner'],
      },
    ]);
    expect(compileWorkflowYaml(HEADER, parsedForm ?? [], 'agent-a')).toBe(formYaml);
  });

  it('escapes backslashes and double quotes in compiled YAML strings', () => {
    const steps: WorkflowBuilderStep[] = [
      { id: 'step-1', kind: 'AGENT', prompt: 'Use "quotes" and C:\\temp' },
    ];
    const yaml = compileWorkflowYaml({ ...HEADER, name: 'Flow "A"' }, steps, 'agent-a');

    expect(yaml).toContain('name: "Flow \\"A\\""');
    expect(yaml).toContain('prompt: "Use \\"quotes\\" and C:\\\\temp"');
  });

  it('uses the default agent only when an AGENT step has none', () => {
    const steps: WorkflowBuilderStep[] = [
      { id: 'step-1', kind: 'AGENT', prompt: 'Handle it' },
    ];
    const yaml = compileWorkflowYaml(HEADER, steps, 'agent-live');
    expect(yaml).toContain('agent: "agent-live"');
    expect(yaml).not.toContain('pa-specialist');
  });
});

describe('extractYamlHeader / syncYamlHeader', () => {
  it('extracts top-level header fields and ignores invalid categories', () => {
    const yaml = `slug: "quoted-slug"
name: 'Single Quoted'
category: NOT_A_CATEGORY
entry: start
nodes:
  - id: start
    kind: AGENT
    slug: child-slug
`;
    expect(extractYamlHeader(yaml)).toEqual({
      slug: 'quoted-slug',
      name: 'Single Quoted',
    });
  });

  it('updates existing header lines in place without disturbing the YAML body', () => {
    const yaml = `slug: old-slug
name: Old Name
category: CUSTOM
entry: step-1
nodes:
  - id: step-1
    kind: AGENT
    prompt: "Keep me"
    next: END
`;
    const next = syncYamlHeader(yaml, { slug: 'new-slug', name: 'New Name', category: 'DEV' });

    expect(next).toContain('slug: new-slug');
    expect(next).toContain('name: New Name');
    expect(next).toContain('category: DEV');
    expect(next).toContain('prompt: "Keep me"');
    expect(next.indexOf('slug: new-slug')).toBeLessThan(next.indexOf('nodes:'));
  });

  it('prepends missing header fields in header order', () => {
    const yaml = `entry: step-1
nodes:
  - id: step-1
    kind: AGENT
    next: END
`;
    const next = syncYamlHeader(yaml, { slug: 's', name: 'N', category: 'PA' });
    const lines = next.split('\n');
    expect(lines.slice(0, 3)).toEqual(['slug: s', 'name: N', 'category: PA']);
    expect(lines[3]).toBe('entry: step-1');
  });
});

describe('parseLinearWorkflowToSteps', () => {
  it('round-trips a compiled linear workflow', () => {
    const steps: WorkflowBuilderStep[] = [
      { id: 'research', kind: 'AGENT', agent: 'agent-a', prompt: 'Say "hi"' },
      { id: 'review', kind: 'GATE', question: 'Approve?', mode: 'SELECT_OPTION' },
      { id: 'report', kind: 'REPORT', title: 'Summary', report: 'summary' },
    ];
    const yaml = compileWorkflowYaml(HEADER, steps, 'agent-a');
    const parsed = parseLinearWorkflowToSteps(yaml);
    expect(parsed).toEqual([
      { id: 'research', kind: 'AGENT', agent: 'agent-a', prompt: 'Say "hi"' },
      {
        id: 'review',
        kind: 'GATE',
        question: 'Approve?',
        prompt: 'Approve?',
        mode: 'SELECT_OPTION',
      },
      { id: 'report', kind: 'REPORT', title: 'Summary', report: 'summary' },
    ]);
    expect(compileWorkflowYaml(HEADER, parsed ?? [], 'agent-a')).toBe(yaml);
  });

  it('round-trips a report node prompt into the compiled YAML', () => {
    const steps: WorkflowBuilderStep[] = [
      { id: 'research', kind: 'AGENT', agent: 'agent-a', prompt: 'Research {{inputs.request}}' },
      {
        id: 'report',
        kind: 'REPORT',
        title: 'Research Report',
        report: 'research-report',
        prompt: '<h1>Research Report</h1><div>{{nodes.research.output.text}}</div>',
      },
    ];
    const yaml = compileWorkflowYaml(HEADER, steps, 'agent-a');
    expect(yaml).toContain('report: "research-report"');
    expect(yaml).toContain('prompt: "<h1>Research Report</h1><div>{{nodes.research.output.text}}</div>"');
    expect(parseLinearWorkflowToSteps(yaml)).toEqual(steps);
  });

  it('compiles only an APPROVED route so an unrouted rejection fails the run', () => {
    const yaml = compileWorkflowYaml(HEADER, [
      { id: 'review', kind: 'GATE', question: 'Ship it?', mode: 'APPROVE_REJECT' },
    ], 'agent-a');
    expect(yaml).toContain("    routes:\n      - when: decision == 'APPROVED'\n        goto: END");
    expect(yaml).not.toContain('REJECTED');
  });

  it('accepts a legacy GATE route pair when rejection still stops at END', () => {
    const yaml = `slug: legacy
name: Legacy
category: CUSTOM
entry: review
nodes:
  - id: review
    kind: GATE
    prompt: "Ship it?"
    gate:
      mode: APPROVE_REJECT
    routes:
      - when: decision == 'APPROVED'
        goto: END
      - when: decision == 'REJECTED'
        goto: END
    next: END
`;
    expect(parseLinearWorkflowToSteps(yaml)).toEqual([
      {
        id: 'review',
        kind: 'GATE',
        question: 'Ship it?',
        prompt: 'Ship it?',
        mode: 'APPROVE_REJECT',
      },
    ]);
  });

  it('rejects GATE routes that do not stop on rejection or branch away from the next step', () => {
    const yaml = `slug: bad
name: Bad
category: CUSTOM
entry: review
nodes:
  - id: review
    kind: GATE
    prompt: "Ship it?"
    gate:
      mode: APPROVE_REJECT
    routes:
      - when: decision == 'APPROVED'
        goto: END
      - when: decision == 'REJECTED'
        goto: review
    next: END
`;
    expect(parseLinearWorkflowToSteps(yaml)).toBeNull();
  });

  it('parses nested gate mode, node prompt and report fields from YAML', () => {
    const yaml = `slug: direct
name: Direct
category: CUSTOM
entry: review
nodes:
  - id: review
    kind: GATE
    prompt: "Ship it?"
    gate:
      mode: APPROVE_REJECT
    next: report
  - id: report
    kind: REPORT
    title: "Ship report"
    report: "ship-report"
    next: END
`;
    expect(parseLinearWorkflowToSteps(yaml)).toEqual([
      {
        id: 'review',
        kind: 'GATE',
        question: 'Ship it?',
        prompt: 'Ship it?',
        mode: 'APPROVE_REJECT',
      },
      { id: 'report', kind: 'REPORT', title: 'Ship report', report: 'ship-report' },
    ]);
  });

  it('returns null for branching YAML with routes', () => {
    const yaml = `slug: quote-to-order
name: Quote
category: PA
entry: intake
nodes:
  - id: intake
    kind: AGENT
    agent: agent-a
    next: review
  - id: review
    kind: GATE
    gate:
      mode: APPROVE_REJECT
    routes:
      - when: decision == "approve"
        goto: END
`;
    expect(parseLinearWorkflowToSteps(yaml)).toBeNull();
  });

  it('returns null for parallel, unsupported kinds, broken chains and invalid YAML', () => {
    const parallel = `slug: p
name: P
category: CUSTOM
entry: a
nodes:
  - id: a
    kind: AGENT
    agent: agent-a
    parallel:
      branches: []
    next: END
`;
    expect(parseLinearWorkflowToSteps(parallel)).toBeNull();

    const unsupported = `slug: u
name: U
category: CUSTOM
entry: a
nodes:
  - id: a
    kind: TOOL
    tool: quote.create
    next: END
`;
    expect(parseLinearWorkflowToSteps(unsupported)).toBeNull();

    const broken = `slug: b
name: B
category: CUSTOM
entry: a
nodes:
  - id: a
    kind: AGENT
    agent: agent-a
    next: missing
`;
    expect(parseLinearWorkflowToSteps(broken)).toBeNull();

    expect(parseLinearWorkflowToSteps('not: [valid')).toBeNull();
    expect(parseLinearWorkflowToSteps('')).toBeNull();
  });
});

describe('getSubmitDisabledReason', () => {
  const base = { readOnly: false, busy: false, slug: 's', name: 'N', yaml: 'nodes: []', validation: null };

  it('returns null when read-only, busy or valid', () => {
    expect(getSubmitDisabledReason({ ...base, readOnly: true, slug: '' })).toBeNull();
    expect(getSubmitDisabledReason({ ...base, busy: true, slug: '' })).toBeNull();
    expect(getSubmitDisabledReason(base)).toBeNull();
  });

  it('reports missing slug and name, then yaml, then validation errors', () => {
    expect(getSubmitDisabledReason({ ...base, slug: '', name: '' })).toBe('Enter a slug and name to continue');
    expect(getSubmitDisabledReason({ ...base, slug: '', name: 'N' })).toBe('Enter a slug to continue');
    expect(getSubmitDisabledReason({ ...base, slug: 's', name: '' })).toBe('Enter a name to continue');
    expect(getSubmitDisabledReason({ ...base, yaml: '   ' })).toBe('Add workflow steps or YAML content');
    expect(getSubmitDisabledReason({
      ...base,
      validation: { valid: false, errors: ['bad'] },
    })).toBe('Fix YAML validation errors first');
  });
});
