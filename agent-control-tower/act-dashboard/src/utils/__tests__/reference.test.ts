import { describe, expect, it } from 'vitest';
import {
  containsTechnicalId,
  decisionRef,
  agentRef,
  referencePayload,
  runRef,
  sanitizeTechnicalText,
  taskRef,
  UUID_PATTERN,
} from '../reference';

const UUID = '3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607';
const SHORT_SLICE = 'a1b2c3d4';

describe('technical reference formatters', () => {
  it('builds a kind + id payload while the label stays human', () => {
    expect(runRef(UUID, 'Run finished')).toEqual({ kind: 'run', id: UUID, label: 'Run finished' });
    expect(taskRef('k-1').kind).toBe('task');
    expect(agentRef('a-1', 'Aria').label).toBe('Aria');
    expect(decisionRef('apr-1').kind).toBe('decision');
  });

  it('copies the technical id in the payload', () => {
    const payload = referencePayload(runRef(UUID));
    expect(payload).toContain(UUID);
    expect(payload).toContain('run');
  });
});

describe('sanitizeTechnicalText', () => {
  it('strips a bare UUID', () => {
    const out = sanitizeTechnicalText(`Run failed for ${UUID}`);
    expect(out).not.toMatch(UUID_PATTERN);
    expect(out).toContain('Run failed for');
  });

  it('keeps the noun but drops a "Run <uuid>" correlation', () => {
    const out = sanitizeTechnicalText(`Run ${UUID} was cancelled`);
    expect(out).not.toMatch(UUID_PATTERN);
    expect(out).toContain('Run was cancelled');
  });

  it('strips an 8-character id slice that carries both letters and digits', () => {
    const out = sanitizeTechnicalText(`TASK ${SHORT_SLICE.toUpperCase()} failed`);
    expect(out).not.toContain(SHORT_SLICE);
    expect(out).toBe('TASK failed');
  });

  it('strips ANSI SGR escape codes from tool output (SHELL-F6)', () => {
    const raw = 'run failed: \u001b[93m\u001b[1m! \u001b[0mpermission requested: external_directory (/tmp/*); auto-rejecting';
    expect(sanitizeTechnicalText(raw)).toBe(
      'run failed: ! permission requested: external_directory (/tmp/*); auto-rejecting',
    );
    // ESC-less SGR fragments (as some logs persist them) are stripped too.
    expect(sanitizeTechnicalText('[31mred[0m')).toBe('red');
  });

  it('leaves ordinary prose untouched', () => {
    expect(sanitizeTechnicalText('Provider health check reported unhealthy'))
      .toBe('Provider health check reported unhealthy');
  });
});

describe('containsTechnicalId', () => {
  it('recognises UUIDs and id-like 8-character slices', () => {
    expect(containsTechnicalId(UUID)).toBe(true);
    expect(containsTechnicalId(`card ${SHORT_SLICE}`)).toBe(true);
    expect(containsTechnicalId('OpenCode API unreachable')).toBe(false);
  });
});
