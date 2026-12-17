/**
 * Technical references: the one place a surface may hold a run/task/agent/
 * approval id. The id travels in a Copy-reference payload (for debugging) and
 * never in visible copy — operators read names, titles, outcomes and times.
 */

export type ReferenceKind = 'run' | 'task' | 'agent' | 'decision';

export interface TechnicalReference {
  /** What the id points at; drives the copy payload and the accessible name. */
  kind: ReferenceKind;
  /** The technical id. Copied, never rendered. */
  id: string;
  /** Human label used in the Copy action's accessible name. */
  label: string;
}

/** A canonical UUID. Full ids are the thing visible copy must never carry. */
export const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/**
 * An 8-character id slice as the old surfaces printed it: exactly eight hex
 * characters that mix letters and digits (so ordinary words such as "deadbeef"
 * or "feedback" are not mistaken for one).
 */
const SHORT_ID_SLICE_PATTERN =
  /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{8}\b/gi;

const CORRELATION_PREFIX_PATTERN =
  /\b(run|task|agent|approval)\s+#?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

/** After a suffix is redacted, "Run [id] completed" reads "Run completed". */
const REDACTED_CORRELATION_PATTERN = /\b(run|task|agent|approval)\s+\[id\]/gi;

/**
 * ANSI SGR ("select graphic rendition") escapes printed by tool output, with or
 * without the ESC byte: `\u001b[93m`, `[1m`, `[0m`. Real samples reach the
 * "Needs attention" history verbatim (SHELL-F6), where control codes render as
 * literal `[93m` text.
 */
const ANSI_SGR_PATTERN = /\u001b?\[[0-9;]*m/g;

function normalized(label: string | undefined, fallback: string): string {
  const trimmed = (label ?? '').trim();
  return trimmed === '' ? fallback : trimmed;
}

export function runRef(id: string, label?: string): TechnicalReference {
  return { kind: 'run', id, label: normalized(label, 'run') };
}

export function taskRef(id: string, label?: string): TechnicalReference {
  return { kind: 'task', id, label: normalized(label, 'task') };
}

export function agentRef(id: string, label?: string): TechnicalReference {
  return { kind: 'agent', id, label: normalized(label, 'agent') };
}

export function decisionRef(id: string, label?: string): TechnicalReference {
  return { kind: 'decision', id, label: normalized(label, 'decision') };
}

/** The clipboard payload of a reference: kind + id, never rendered. */
export function referencePayload(reference: TechnicalReference): string {
  return JSON.stringify({ kind: reference.kind, id: reference.id });
}

/**
 * Server text can echo a technical id ("Run 3f2a…-… failed"). Strip the id and
 * keep the sentence; the raw text stays behind the Copy-reference action.
 */
export function sanitizeTechnicalText(text: string): string {
  return text
    .replace(ANSI_SGR_PATTERN, '')
    .replace(CORRELATION_PREFIX_PATTERN, '$1')
    .replace(new RegExp(UUID_PATTERN.source, 'gi'), '[id]')
    .replace(SHORT_ID_SLICE_PATTERN, '[id]')
    .replace(REDACTED_CORRELATION_PATTERN, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** True when text still carries a UUID or an id-like 8-character slice. */
export function containsTechnicalId(text: string): boolean {
  return UUID_PATTERN.test(text)
    || new RegExp(SHORT_ID_SLICE_PATTERN.source, 'i').test(text);
}
