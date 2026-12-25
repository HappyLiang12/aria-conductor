const TERMINAL_AUTH_BANNER_RE = /^(?:[^\p{L}\p{N}"'`>]|qodercli:\s*)*?not\s+login\s+please\s+auth\b/iu;

function hasTerminalAuthBanner(text) {
  if (typeof text !== 'string' || !text) return false;
  return text.split(/\r?\n/).some((line) => TERMINAL_AUTH_BANNER_RE.test(line));
}

const OPENCODE_TURN_SUMMARY_RE = /^\s*▣\s+.*·.*·\s*(?:\d+(?:\.\d+)?\s*(?:ms|s)|\d+m\s*\d+s)\s*$/;
const OPENCODE_ACTIVE_RE = /[◐◓◑◒◔◕⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⋯]|\besc\s+to\s+interrupt\b|^\s*(?:thinking|working|generating)\b|\b(?:thinking|working|generating)\s*(?:…|\.\.\.)/i;

const QODER_TRUST_PROMPT_QUESTION_RE = /^\s*do you trust the files in this folder\?/i;
const QODER_TRUST_FOLDER_RE = /^(?:[^\p{L}\p{N}"'`>]*\s*)?(?:\d+\.\s*)?trust folder\b/iu;
const QODER_RESPONSE_LINE_RE = /^\s*▪\s+\S/;
const QODER_ACTIVE_RE = /[◐◓◑◒◔◕⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⋯]|\besc\s+to\s+interrupt\b|^\s*(?:thinking|working|generating|running)\b|\b(?:thinking|working|generating|running)\s*(?:…|\.\.\.)/i;

export function detectTerminalAuthFailure(text) {
  if (!hasTerminalAuthBanner(text)) return null;
  return 'Qoder CLI is not authenticated (Not Login Please Auth). Sign in to qodercli inside the Orca runtime before launching.';
}

export function detectOpenCodeTurnComplete(text, agentId) {
  const value = typeof text === 'string' ? text : '';
  if (!value) return false;
  const agent = String(agentId || '').trim().toLowerCase();
  if (agent && agent !== 'opencode') return false;
  const lines = value.split(/\r?\n/);
  let summaryIndex = -1;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (OPENCODE_TURN_SUMMARY_RE.test(lines[i])) {
      summaryIndex = i;
      break;
    }
  }
  if (summaryIndex < 0) return false;
  for (let i = summaryIndex + 1; i < lines.length; i += 1) {
    if (OPENCODE_ACTIVE_RE.test(lines[i])) return false;
  }
  return true;
}

export function detectQoderTrustPrompt(text, agentId) {
  const value = typeof text === 'string' ? text : '';
  if (!value) return false;
  const agent = String(agentId || '').trim().toLowerCase();
  if (agent && agent !== 'qoder') return false;
  return value.split(/\r?\n/).some(
    (line) => QODER_TRUST_PROMPT_QUESTION_RE.test(line) || QODER_TRUST_FOLDER_RE.test(line),
  );
}

export function detectQoderTurnComplete(text, agentId) {
  const value = typeof text === 'string' ? text : '';
  if (!value) return false;
  const agent = String(agentId || '').trim().toLowerCase();
  if (agent && agent !== 'qoder') return false;
  if (hasTerminalAuthBanner(value)) return false;
  const lines = value.split(/\r?\n/);
  let responseIndex = -1;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (QODER_RESPONSE_LINE_RE.test(lines[i])) {
      responseIndex = i;
      break;
    }
  }
  if (responseIndex < 0) return false;
  for (let i = responseIndex + 1; i < lines.length; i += 1) {
    if (QODER_ACTIVE_RE.test(lines[i])) return false;
  }
  return true;
}
