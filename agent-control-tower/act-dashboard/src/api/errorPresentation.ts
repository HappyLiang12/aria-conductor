import { apiErrorMessage } from './operatorSession';
import { sanitizeTechnicalText } from '../utils/reference';

export type ConfigureTab = 'llm' | 'runtime' | 'config';

/**
 * The repair surfaces the backend error contract can serve. This tuple mirrors
 * io.aria.conductor.common.exception.ErrorSurface; errorSurfaceContract.test.ts
 * reads the Java enum and fails when the two drift.
 */
export const ERROR_SURFACES = ['LLM_PROVIDERS', 'RUNTIME', 'SYSTEM_CONFIG', 'CREW'] as const;

/** Stable repair surfaces served by the backend error contract. */
export type ErrorSurface = (typeof ERROR_SURFACES)[number];

/** The operator's next step shown beside an error. */
export type ErrorAction =
  | { tab: ConfigureTab; label: string }
  | { path: string; label: string };

export interface PresentedError {
  text: string;
  /**
   * The unredacted server text when `text` stripped a technical id. Surfaces
   * may copy it for debugging; it is never rendered.
   */
  rawText?: string;
  action?: ErrorAction;
  /**
   * The plain-language cause and the fix, when the failure is one the server
   * text cannot name (T54 F3). Today only a credential the core rejected: the
   * platform reports it as a control-secret transport error, and the actionable
   * cause lives in a run-owned log. Render it beside `text`, never instead of
   * it — the operator may need to quote the original.
   */
  remedy?: string;
  /** The backend's stable failure identity, when it served one. */
  code?: string;
}

/**
 * CREW-F17: the backend's catch-all 500 body is developer-facing ("An unexpected
 * error occurred. Check the backend log for the stack trace."). Operators get
 * user copy instead; the server text stays one click away as Copy error details.
 */
const GENERIC_SERVER_FAULT_PATTERN =
  /check the backend log for the stack trace|an unexpected error occurred/i;
const SERVER_FAULT_TEXT =
  'The server could not complete this request. Retry in a moment; if it keeps failing, copy the error details and check the server log.';

const LLM_ACTION: ErrorAction = { tab: 'llm', label: 'Open Configure → LLM Providers' };
const RUNTIME_ACTION: ErrorAction = { tab: 'runtime', label: 'Open Configure → Runtime' };
const CONFIG_ACTION: ErrorAction = { tab: 'config', label: 'Open Configure → System Config' };
const CREW_ACTION: ErrorAction = { path: '/crew', label: 'Open Crew' };

/** Opens the Configure modal on a tab; ConfigureModal listens for this event. */
export function openConfigure(tab: ConfigureTab): void {
  window.dispatchEvent(new CustomEvent('act:open-configure', { detail: { tab } }));
}

/**
 * The classification the backend puts at the FRONT of a failed run's message
 * when the core rejected the saved credential (T53 F3, `CoreCredentialService.
 * CREDENTIAL_REJECTED_MARKER`): `E_CREDENTIAL_REJECTED`. It is first on purpose,
 * because the Aria failed-turn reason is clipped to its first 300 characters
 * (`RunFailureReason.MAX_CHARS`).
 *
 * The same message keeps the phrase "Qoder runtime credential", so the shipped
 * `errorActionFor` already routes it to LLM_PROVIDERS — there is NO second
 * router here. This predicate only decides whether the failure also earns the
 * plain-language remedy below.
 *
 * Matched case-insensitively and anywhere in the text, not at index 0: the
 * panel prefixes its own label to the reason live ("⚠ 上一回合失敗：…") and the
 * timeline prefixes the stored entry ("回合執行失敗：…"), so the marker is at the
 * front of the REASON, not of the rendered string.
 */
const CREDENTIAL_REJECTED_MARKER = 'e_credential_rejected';

/**
 * True when the backend classified this failure as a rejected credential.
 * A transport failure recorded before that classification carries no marker, so
 * it is NOT diagnosed as a credential problem — a claim needs evidence.
 */
export function isCredentialRejection(text: string | null | undefined): boolean {
  if (!text) return false;
  return text.toLowerCase().includes(CREDENTIAL_REJECTED_MARKER);
}

/**
 * What a credential rejection means and what fixes it, or null for any other
 * failure. Names the place (Configure → LLM Providers → Qoder runtime
 * credential) and the action (save a token the core accepts, re-dispatch the
 * run) because the platform's transport wording names neither.
 */
export function credentialRejectionRemedy(text: string | null | undefined): string | null {
  if (!isCredentialRejection(text)) return null;
  return 'The saved Qoder credential was rejected: the Qoder core refused it at session/new, so '
    + 'the platform could not open the run\'s control connection. This is a credential problem, '
    + 'not a network fault. Fix it in Configure → LLM Providers → Qoder runtime credential: save '
    + 'a Qoder personal access token the qoder CLI accepts, then dispatch the run again. Saving '
    + 'cannot validate the token in this build, so a rejected token is only caught when a run '
    + 'starts.';
}

/**
 * The action for a backend-served surface. This is the primary mapping: it does
 * not depend on the wording of the message.
 */
export function errorActionForSurface(surface: string | null | undefined): ErrorAction | undefined {
  switch (surface) {
    case 'LLM_PROVIDERS':
      return LLM_ACTION;
    case 'RUNTIME':
      return RUNTIME_ACTION;
    case 'SYSTEM_CONFIG':
      return CONFIG_ACTION;
    case 'CREW':
      return CREW_ACTION;
    default:
      return undefined;
  }
}

/**
 * Legacy text matching for failures that predate the surface contract (stored
 * runs, third-party responses). New failures carry `surface`; this only keeps
 * old records actionable and must never override a served surface.
 */
export function errorActionFor(text: string): ErrorAction | undefined {
  const normalized = text.toLowerCase();
  // A rejected credential lands on the surface that stores it, through the
  // phrase the classification keeps ("Qoder runtime credential", T53 F3). This
  // is the ONE router: `credentialRejectionRemedy` only renders copy.
  if (normalized.includes('qoder runtime credential')
      || normalized.includes('credential is not configured')
      || normalized.includes('configure → llm providers')
      || normalized.includes('configure -> llm providers')) {
    return LLM_ACTION;
  }
  if (normalized.includes('fleet runtime is mixed')
      || normalized.includes('runtime mixing is not allowed')
      || normalized.includes('unsupported agent core')
      || normalized.includes('unsupported execution mode')) {
    return RUNTIME_ACTION;
  }
  if (normalized.includes('run deadline')) {
    return CONFIG_ACTION;
  }
  if (normalized.includes('workspace settings in crew')
      || normalized.includes('retired agent')
      || normalized.includes('unhealthy agent')) {
    return CREW_ACTION;
  }
  return undefined;
}

interface ApiErrorPayload {
  apiError: boolean;
  message?: string;
  statusCode?: number;
}

function scanApiErrorPayload(value: unknown, out: ApiErrorPayload, depth = 0): void {
  if (depth > 5 || value === null || value === undefined) return;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^[{[]/.test(trimmed)) {
      try {
        scanApiErrorPayload(JSON.parse(trimmed), out, depth + 1);
      } catch {
        // Not JSON: ignore nested text.
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) scanApiErrorPayload(item, out, depth + 1);
    return;
  }
  if (typeof value !== 'object') return;
  const record = value as Record<string, unknown>;
  if (typeof record.name === 'string' && /api.?error/i.test(record.name)) {
    out.apiError = true;
  }
  const status = typeof record.statusCode === 'number'
    ? record.statusCode
    : typeof record.status === 'number'
      ? record.status
      : undefined;
  if (status !== undefined && out.statusCode === undefined) out.statusCode = status;
  for (const key of ['message', 'errorMessage', 'reason', 'detail', 'description', 'title']) {
    const candidate = record[key];
    if (typeof candidate === 'string') {
      const trimmed = candidate.trim();
      if (!trimmed || /^[{[]/.test(trimmed)) {
        scanApiErrorPayload(trimmed, out, depth + 1);
      } else if (out.message === undefined) {
        out.message = trimmed;
      }
    } else if (candidate && typeof candidate === 'object') {
      scanApiErrorPayload(candidate, out, depth + 1);
    }
  }
  for (const key of ['data', 'error', 'cause', 'response', 'body', 'details']) {
    if (key in record) scanApiErrorPayload(record[key], out, depth + 1);
  }
}

function decodeJsonStringFragment(raw: string): string {
  try {
    return JSON.parse(`"${raw}"`) as string;
  } catch {
    return raw.replace(/\\"/g, '"').replace(/\\n/g, ' ').trim();
  }
}

/**
 * Turn a raw failure blob (complete or clipped APIError JSON, HTTP status text,
 * timeout or 5xx wording) into one plain-language sentence. Plain unknown text
 * passes through unchanged so callers keep their own copy.
 */
export function humanizeErrorText(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return raw;
  const looksJson = /^[{[]/.test(trimmed)
    || /"name"\s*:\s*"/.test(trimmed)
    || /"(?:message|error|data|statusCode)"\s*:/.test(trimmed);

  const payload: ApiErrorPayload = { apiError: false };
  if (looksJson) {
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    const jsonSlice = firstBrace >= 0
      ? (lastBrace > firstBrace ? trimmed.slice(firstBrace, lastBrace + 1) : trimmed.slice(firstBrace))
      : trimmed;
    try {
      scanApiErrorPayload(JSON.parse(jsonSlice), payload);
    } catch {
      const messageMatch = /"(?:message|errorMessage|reason|detail|description|title)"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(trimmed);
      if (messageMatch) payload.message = decodeJsonStringFragment(messageMatch[1]);
      const statusMatch = /"(?:statusCode|status)"\s*:\s*(\d{3})/.exec(trimmed);
      if (statusMatch) payload.statusCode = Number(statusMatch[1]);
      if (/api.?error/i.test(trimmed)) payload.apiError = true;
    }
  }

  const message = payload.message;
  const status = payload.statusCode;
  const haystack = `${message ?? ''} ${status ?? ''} ${trimmed}`.toLowerCase();

  if (/modelinferenceerror|inference\.remotechat\.stream|qoder\.com\/pricing|quota\s*(?:or|\/)\s*plan\s*limit/i.test(haystack)) {
    return 'Qoder CLI model inference failed (403 quota or plan limit). Switch model or check your Qoder subscription.';
  }

  if (status === 401 || status === 403
    || /\b401\b|\b403\b|unauthorized|forbidden|invalid api key|invalid_api_key|incorrect api key|authentication failed/.test(haystack)) {
    const detectedStatus = status
      ?? (/\b403\b|forbidden/.test(haystack) ? 403 : /\b401\b|unauthorized/.test(haystack) ? 401 : undefined);
    const code = detectedStatus === 403 ? 403 : 401;
    return `The AI service rejected the API key (${code}). Check Configure → LLM Providers.`;
  }
  if (status === 408 || status === 504
    || /\btimed?\s?out\b|\btimeout\b|\bdeadline exceeded\b|\betimedout\b|\beconnaborted\b/.test(haystack)) {
    return 'The run timed out before it could finish.';
  }
  if ((status !== undefined && status >= 500 && status <= 599)
    || /\bhttp\s*5\d{2}\b|\b5\d{2}\s+(?:bad gateway|service unavailable|gateway timeout|internal server error)\b|\bbad gateway\b|\bservice unavailable\b|\bgateway time-?out\b|\bupstream\b|\binternal server error\b|\btemporarily unavailable\b/.test(haystack)) {
    return 'The AI service is temporarily unavailable. Try again shortly.';
  }
  if (message) {
    if (/^the ai service /i.test(message)) return message;
    return `The AI service returned an error: ${message}`;
  }
  if (payload.apiError || status !== undefined) {
    return 'The AI service returned an error. Check Configure → LLM Providers.';
  }
  return raw;
}

/** A run's persisted failure (message + served surface) plus its next step, or null. */
export function presentRunError(
  errorMessage: string | null | undefined,
  surface?: string | null,
  code?: string | null,
): PresentedError | null {
  if (!errorMessage || !errorMessage.trim()) {
    return null;
  }
  const text = errorMessage.trim();
  const remedy = credentialRejectionRemedy(text);
  const safe = sanitizeTechnicalText(text);
  const humanized = humanizeErrorText(safe);
  return {
    text: humanized,
    ...(humanized !== text ? { rawText: text } : {}),
    action: errorActionForSurface(surface) ?? errorActionFor(text) ?? errorActionFor(humanized),
    code: code ?? undefined,
    ...(remedy !== null ? { remedy } : {}),
  };
}

/** An API error (axios shape) mapped to its backend text, surface and next step. */
export function presentError(error: unknown, fallback: string): PresentedError {
  const rawText = apiErrorMessage(error, fallback);
  const text = GENERIC_SERVER_FAULT_PATTERN.test(rawText) ? SERVER_FAULT_TEXT : rawText;
  const data = (error as { response?: { data?: { surface?: unknown; code?: unknown } } } | undefined)
    ?.response?.data;
  const surface = typeof data?.surface === 'string' ? data.surface : undefined;
  const code = typeof data?.code === 'string' ? data.code : undefined;
  const remedy = credentialRejectionRemedy(text);
  const safe = sanitizeTechnicalText(text);
  return {
    text: safe,
    ...(safe !== rawText ? { rawText } : {}),
    action: errorActionForSurface(surface) ?? errorActionFor(text),
    code,
    ...(remedy !== null ? { remedy } : {}),
  };
}
