import { describe, expect, it } from 'vitest';
import type { AttentionRow } from '../../hooks/useAttentionQueue';
import {
  categorizeIssue,
  groupAttention,
  normalizeIssueSignature,
} from '../errorSignature';

const NOW = Date.parse('2026-11-25T12:00:00Z');

function row(over: Partial<AttentionRow> = {}): AttentionRow {
  return {
    id: 'run-1',
    kind: 'run',
    title: 'Ship the export',
    label: 'Ship the export',
    reason: 'OpenCode API unreachable: connect ECONNREFUSED',
    at: '2026-11-25T10:00:00Z',
    ...over,
  };
}

describe('categorizeIssue', () => {
  it.each([
    ['OpenCode API unreachable: connect ECONNREFUSED', 'provider_unreachable'],
    ['model gpt-9 not found', 'model_not_found'],
    ['unknown skill: deploy-now', 'skill_unknown'],
    ['run zombie: no heartbeat for 40m', 'zombie'],
    ['the parser threw a fit', 'other'],
  ])('classifies %s as %s', (text, category) => {
    expect(categorizeIssue(text).category).toBe(category);
  });
});

describe('normalizeIssueSignature', () => {
  it('removes technical ids and addresses so the same root cause groups', () => {
    const a = normalizeIssueSignature(
      'Run 3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607 failed at http://127.0.0.1:8080/v1',
    );
    const b = normalizeIssueSignature(
      'Run 99999999-aaaa-4bbb-8ccc-dddddddddddd failed at http://localhost:9090/v1',
    );
    expect(a).toBe(b);
    expect(a).not.toContain('3f2a1b4c');
    expect(a).not.toContain('8080');
  });
});

describe('groupAttention', () => {
  it('collapses 34 identical failures into one issue', () => {
    const rows = Array.from({ length: 34 }, (_, i) =>
      row({ id: `run-${i}`, at: `2026-11-25T${String(10 + (i % 2)).padStart(2, '0')}:00:00Z` }),
    );

    const groups = groupAttention(rows, NOW);

    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ category: 'provider_unreachable', count: 34, stale: false });
    expect(groups[0].rows).toHaveLength(34);
    expect(groups[0].samples.length).toBeLessThanOrEqual(3);
    expect(groups[0].firstSeen).toBe('2026-11-25T10:00:00Z');
    expect(groups[0].lastSeen).toBe('2026-11-25T11:00:00Z');
  });

  it('keeps two root causes as two groups and orders the newest first', () => {
    const groups = groupAttention([
      row({ id: 'run-a', reason: 'model gpt-9 not found', at: '2026-11-25T09:00:00Z' }),
      row({ id: 'run-b', reason: 'OpenCode API unreachable', at: '2026-11-25T11:00:00Z' }),
    ], NOW);

    expect(groups.map((g) => g.category)).toEqual(['provider_unreachable', 'model_not_found']);
  });

  it('labels a provider outage by the provider name', () => {
    const [group] = groupAttention([
      row({
        id: 'provider-p1',
        kind: 'provider',
        title: 'OpenCode',
        label: 'OpenCode',
        reason: 'Provider health check reported unhealthy',
        at: null,
      }),
    ], NOW);

    expect(group.category).toBe('provider_unreachable');
    expect(group.label).toBe('OpenCode API unreachable');
    expect(group.stale).toBe(false);
  });

  it('marks failures older than 24h as stale history', () => {
    const [group] = groupAttention([
      row({ id: 'run-old', at: '2026-11-20T10:00:00Z' }),
    ], NOW);

    expect(group.stale).toBe(true);
  });

  it('samples at most three distinct human labels and never an id', () => {
    const groups = groupAttention([
      row({ id: 'run-1', label: 'Ship the export' }),
      row({ id: 'run-2', label: 'Ship the export' }),
      row({ id: 'run-3', label: 'Fix the parser' }),
      row({ id: 'run-4', label: 'Tidy the docs' }),
    ], NOW);

    expect(groups[0].samples).toEqual(['Ship the export', 'Fix the parser', 'Tidy the docs']);
    expect(groups[0].samples.join(' ')).not.toMatch(/run-[0-9]/);
  });
});
