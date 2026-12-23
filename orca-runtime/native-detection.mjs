const TERMINAL_AUTH_BANNER_RE = /not\s+login\s+please\s+auth/i;

const OPENCODE_TURN_SUMMARY_RE = /^\s*▣\s+.*·.*·\s*(?:\d+(?:\.\d+)?\s*(?:ms|s)|\d+m\s*\d+s)\s*$/;
const OPENCODE_ACTIVE_RE = /[◐◓◑◒◔◕⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⋯]|esc to interrupt|\b(?:thinking|working|generating)\b/i;

export function detectTerminalAuthFailure(text) {
  const value = typeof text === 'string' ? text : '';
  if (!value || !TERMINAL_AUTH_BANNER_RE.test(value)) return null;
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
