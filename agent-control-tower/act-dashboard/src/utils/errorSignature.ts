import type { AttentionKind, AttentionRow } from '../hooks/useAttentionQueue';
import { UUID_PATTERN } from './reference';

/**
 * One root cause, many rows. "Needs attention" used to print one card per
 * failed run, so a provider outage buried the operator in 34 identical lines.
 * The queue now groups by a normalized signature and shows the issue.
 */

export type IssueCategory =
  | 'provider_unreachable'
  | 'model_not_found'
  | 'skill_unknown'
  | 'zombie'
  | 'other';

export interface IssueSignature {
  category: IssueCategory;
  /** Normalized text: ids and addresses removed, whitespace collapsed. */
  signature: string;
}

const CATEGORY_PATTERNS: Array<{ category: IssueCategory; pattern: RegExp }> = [
  {
    category: 'provider_unreachable',
    pattern: /unreachable|econnrefused|connection refused|fetch failed|timed?\s?out|network error|api (?:is )?(?:down|unavailable)|connection reset/i,
  },
  { category: 'model_not_found', pattern: /\bmodel\b[^\n]*\b(?:not found|unknown|does not exist|unsupported)\b|\bunknown model\b/i },
  { category: 'skill_unknown', pattern: /\bskill\b[^\n]*\b(?:not found|unknown)\b|\bunknown skill\b/i },
  { category: 'zombie', pattern: /\bzombie\b|\bno heartbeat\b|\bstuck\b|\borphan(?:ed)?\b/i },
];

const ADDRESS_PATTERN = /\b(?:https?|wss?):\/\/\S+|\b(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?::\d+)?\b|\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/gi;

/** Normalize an error into a stable grouping signature. */
export function normalizeIssueSignature(text: string | null | undefined): string {
  return (text ?? '')
    .replace(new RegExp(UUID_PATTERN.source, 'gi'), '<id>')
    .replace(ADDRESS_PATTERN, '<address>')
    .replace(/\b[0-9a-f]{8}\b/gi, '<id>')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** Classify one error message into the operator-facing category. */
export function categorizeIssue(text: string | null | undefined): IssueSignature {
  const signature = normalizeIssueSignature(text);
  const category = CATEGORY_PATTERNS.find(({ pattern }) => pattern.test(signature))?.category
    ?? 'other';
  return { category, signature };
}

const CATEGORY_LABEL: Record<Exclude<IssueCategory, 'other'>, string> = {
  provider_unreachable: 'Provider API unreachable',
  model_not_found: 'Model not found',
  skill_unknown: 'Unknown skill',
  zombie: 'Run appears stuck',
};

/** The provider a signature names, for "OpenCode API unreachable". */
function providerOf(signature: string): string | null {
  if (signature.includes('opencode') || signature.includes('qoder') || signature.includes('orca')) return 'Orca';
  return null;
}

function labelFor(signature: IssueSignature): string {
  if (signature.category === 'other') {
    const text = signature.signature;
    return text.length > 72 ? `${text.slice(0, 72)}…` : text || 'Run failure';
  }
  if (signature.category === 'provider_unreachable') {
    const provider = providerOf(signature.signature);
    return provider ? `${provider} API unreachable` : CATEGORY_LABEL.provider_unreachable;
  }
  return CATEGORY_LABEL[signature.category];
}

export interface AttentionIssue {
  key: string;
  kind: AttentionKind;
  category: IssueCategory;
  signature: string;
  label: string;
  count: number;
  firstSeen: string | null;
  lastSeen: string | null;
  samples: string[];
  rows: AttentionRow[];
  /** Older than 24h: collapsed under History, never counted as active. */
  stale: boolean;
}

const STALE_MS = 24 * 60 * 60 * 1000;

function timestamp(value: string | null): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

/** Group rows by kind + root-cause category + normalized signature. */
export function groupAttention(rows: AttentionRow[], now = Date.now()): AttentionIssue[] {
  const groups = new Map<string, AttentionIssue>();
  for (const row of rows) {
    const signature = categorizeIssue(row.reason);
    const isProvider = row.kind === 'provider';
    const category = isProvider ? 'provider_unreachable' : signature.category;
    const label = isProvider ? `${row.title} API unreachable` : labelFor(signature);
    const key = `${row.kind}:${category}:${signature.signature}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        kind: row.kind,
        category,
        signature: signature.signature,
        label,
        count: 0,
        firstSeen: null,
        lastSeen: null,
        samples: [],
        rows: [],
        stale: false,
      };
      groups.set(key, group);
    }
    group.count += 1;
    group.rows.push(row);
    if (row.label && !group.samples.includes(row.label) && group.samples.length < 3) {
      group.samples.push(row.label);
    }
    const at = timestamp(row.at);
    if (at !== null) {
      const first = timestamp(group.firstSeen);
      const last = timestamp(group.lastSeen);
      if (first === null || at < first) group.firstSeen = row.at;
      if (last === null || at > last) group.lastSeen = row.at;
    }
  }

  for (const group of groups.values()) {
    const last = timestamp(group.lastSeen);
    group.stale = last !== null && now - last > STALE_MS;
  }

  return [...groups.values()].sort((a, b) => {
    if (a.stale !== b.stale) return a.stale ? 1 : -1;
    const left = timestamp(b.lastSeen) ?? 0;
    const right = timestamp(a.lastSeen) ?? 0;
    return left - right;
  });
}

/** The noun a group's count reads with. */
export function issueCountLabel(kind: AttentionKind, count: number): string {
  if (kind === 'pickup') return `${count} task${count === 1 ? '' : 's'}`;
  if (kind === 'provider') return `${count} provider${count === 1 ? '' : 's'}`;
  return `${count} run${count === 1 ? '' : 's'}`;
}
