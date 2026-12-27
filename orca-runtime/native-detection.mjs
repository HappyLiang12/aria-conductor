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
const QODER_TOOL_CALL_LINE_RE = /^\s*▪\s+(?:Bash|Read|Write|Edit|MultiEdit|Glob|Grep|LS|WebFetch|WebSearch|TodoRead|TodoWrite|NotebookRead|NotebookEdit|Task)\s*\(/;
const QODER_TOOL_OUTPUT_LINE_RE = /^\s*[└├│⎿]\s*/u;
const QODER_ACTIVE_RE = /[◐◓◑◒◔◕⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⋯]|\besc\s+to\s+interrupt\b|^\s*(?:thinking|working|generating|running)\b|\b(?:thinking|working|generating|running)\s*(?:…|\.\.\.)/i;

const ANSI_ESCAPE_RE = /(?:\u001b\][^\u0007]*(?:\u0007|\u001b\\))|(?:\u001b\[[0-?]*[ -/]*[@-~])/g;
const QODER_CHROME_RE = /[╭╮╰╯│─█▀▄]/u;
const QODER_LOGO_RE = /^(?:Qoder CLI\b|Tips for getting started\b)/i;
const QODER_SHORTCUT_RE = /\?\s*for shortcuts|\besc\s+to\s+interrupt\b|\bctrl\s*\+|[↑↓]\s*\/\s*[↑↓]/iu;
const QODER_STATUS_RE = /\bYOLO\b|Shift\+Tab to Auto Mode|\bModel\s*·|\bctx\b|Signed in Personal Access Token/iu;
const QODER_COMPOSER_RE = /^\s*>\s*\S|^\s*>\s*$|^\s*\*\s+Type your message\b|^\s*Type your message or @path\/to\/file\b/iu;
const QODER_THINKING_RE = /^Thinking$/i;

export function detectTerminalAuthFailure(text) {
  if (!hasTerminalAuthBanner(text)) return null;
  return 'Qoder CLI is not authenticated (Not Login Please Auth). Sign in to qodercli inside the Orca runtime before launching.';
}

const QODER_INFERENCE_ERROR_RE = /^\s*(?:[▪⏺•⚠!✕✖✗]\s*)?ModelInferenceError:\s*(.+)/u;
const QODER_INFERENCE_STREAM_ERROR_RE = /^\s*(?:[▪⏺•⚠!✕✖✗]\s*)?inference\.remoteChat\.stream\s+failed\b/iu;
const QODER_INFERENCE_QUOTA_RE = /\b403\b|qoder\.com\/pricing/i;
const QODER_INFERENCE_AUTH_RE = /\b401\b|unauthorized|invalid[_\s-]?api[_\s-]?key/i;

export function detectQoderInferenceFailure(text, agentId) {
  if (typeof text !== 'string' || !text) return null;
  const agent = String(agentId || '').trim().toLowerCase();
  if (agent && agent !== 'qoder') return null;
  const cleaned = text.replace(ANSI_ESCAPE_RE, '');
  let detail = '';
  let matched = false;
  for (const line of cleaned.split(/\r?\n/)) {
    const modelMatch = line.match(QODER_INFERENCE_ERROR_RE);
    if (modelMatch) {
      detail = modelMatch[1].trim();
      matched = true;
      break;
    }
    if (QODER_INFERENCE_STREAM_ERROR_RE.test(line)) {
      detail = line.trim();
      matched = true;
      break;
    }
  }
  if (!matched) return null;
  if (QODER_INFERENCE_QUOTA_RE.test(cleaned)) {
    return 'Qoder CLI model inference failed (403 quota or plan limit). Switch model or check your Qoder subscription.';
  }
  if (QODER_INFERENCE_AUTH_RE.test(cleaned)) {
    return 'Qoder CLI model inference failed (401 authentication rejected). Check your Qoder credential or custom model API key.';
  }
  return `Qoder CLI model inference failed: ${detail.slice(0, 240)}`;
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

export function detectQoderResponseStarted(text, agentId) {
  const value = typeof text === 'string' ? text : '';
  if (!value) return false;
  const agent = String(agentId || '').trim().toLowerCase();
  if (agent && agent !== 'qoder') return false;
  if (hasTerminalAuthBanner(value)) return false;
  if (detectQoderInferenceFailure(value, agentId)) return false;
  return value.split(/\r?\n/).some((line) => QODER_RESPONSE_LINE_RE.test(line));
}

export function detectQoderTurnComplete(text, agentId, options = {}) {
  const value = typeof text === 'string' ? text : '';
  if (!value) return false;
  const agent = String(agentId || '').trim().toLowerCase();
  if (agent && agent !== 'qoder') return false;
  if (hasTerminalAuthBanner(value)) return false;
  if (detectQoderInferenceFailure(value, agentId)) return false;
  const lines = value.split(/\r?\n/);
  let responseIndex = -1;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (QODER_RESPONSE_LINE_RE.test(lines[i])) {
      responseIndex = i;
      break;
    }
  }
  if (responseIndex < 0) {
    if (!(options && options.previouslySawResponse === true)) return false;
    if (lines.some((line) => QODER_ACTIVE_RE.test(line))) return false;
    return lines.some((line) => QODER_COMPOSER_RE.test(line) || QODER_STATUS_RE.test(line));
  }
  for (let i = responseIndex + 1; i < lines.length; i += 1) {
    if (QODER_ACTIVE_RE.test(lines[i])) return false;
  }
  return true;
}

function isQoderChromeLine(line) {
  const trimmed = line.trim();
  return QODER_CHROME_RE.test(line)
    || QODER_LOGO_RE.test(trimmed)
    || QODER_SHORTCUT_RE.test(trimmed)
    || QODER_STATUS_RE.test(trimmed)
    || QODER_COMPOSER_RE.test(line)
    || QODER_THINKING_RE.test(trimmed);
}

function stripQoderNoise(text) {
  const cleaned = text.replace(ANSI_ESCAPE_RE, '');
  const kept = [];
  let inToolBlock = false;
  for (const rawLine of cleaned.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+$/, '');
    if (QODER_TOOL_CALL_LINE_RE.test(line)) {
      inToolBlock = true;
      continue;
    }
    if (QODER_TOOL_OUTPUT_LINE_RE.test(line)) continue;
    if (inToolBlock) {
      if (!line.trim()) {
        inToolBlock = false;
        continue;
      }
      if (QODER_RESPONSE_LINE_RE.test(line)) {
        inToolBlock = false;
      } else {
        continue;
      }
    }
    if (isQoderChromeLine(line)) continue;
    kept.push(line);
  }
  return kept.join('\n').trim();
}

export function extractQoderAssistantOutput(text) {
  if (typeof text !== 'string' || text.length === 0) return '';
  const cleaned = text.replace(ANSI_ESCAPE_RE, '');
  const replies = [];
  let current = null;
  let inToolBlock = false;
  const flush = () => {
    if (current) {
      replies.push(current.join('\n'));
      current = null;
    }
  };
  for (const rawLine of cleaned.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+$/, '');
    if (QODER_TOOL_CALL_LINE_RE.test(line)) {
      flush();
      inToolBlock = true;
      continue;
    }
    if (QODER_TOOL_OUTPUT_LINE_RE.test(line)) continue;
    if (inToolBlock) {
      if (!line.trim()) {
        inToolBlock = false;
        continue;
      }
      if (QODER_RESPONSE_LINE_RE.test(line)) {
        inToolBlock = false;
      } else {
        continue;
      }
    }
    if (current) {
      if (!line.trim()) {
        flush();
        continue;
      }
      if (QODER_RESPONSE_LINE_RE.test(line)) {
        flush();
        current = [line.replace(/^\s*▪\s+/u, '').trim()];
        continue;
      }
      if (isQoderChromeLine(line)) {
        flush();
        continue;
      }
      current.push(line.trim());
      continue;
    }
    if (QODER_RESPONSE_LINE_RE.test(line)) {
      current = [line.replace(/^\s*▪\s+/u, '').trim()];
    }
  }
  flush();
  if (replies.length === 0) return stripQoderNoise(cleaned);
  return replies.join('\n\n');
}

export function sanitizeQoderAssistantMessage(text) {
  if (typeof text !== 'string' || text.length === 0) return '';
  const cleaned = text.replace(ANSI_ESCAPE_RE, '');
  const lines = cleaned.split(/\r?\n/);
  if (!lines.some((line) => QODER_RESPONSE_LINE_RE.test(line))) return cleaned;
  const output = [];
  let inToolBlock = false;
  for (const rawLine of lines) {
    const line = rawLine.replace(/\s+$/, '');
    if (QODER_TOOL_CALL_LINE_RE.test(line)) {
      inToolBlock = true;
      continue;
    }
    if (QODER_TOOL_OUTPUT_LINE_RE.test(line)) continue;
    if (inToolBlock) {
      if (!line.trim()) {
        inToolBlock = false;
        continue;
      }
      if (QODER_RESPONSE_LINE_RE.test(line)) {
        inToolBlock = false;
      } else {
        continue;
      }
    }
    if (QODER_RESPONSE_LINE_RE.test(line)) {
      output.push(line.replace(/^\s*▪\s+/u, '').trim());
      continue;
    }
    output.push(line);
  }
  return output.join('\n').trim();
}
