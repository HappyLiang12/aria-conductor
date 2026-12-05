import { describe, expect, it } from 'vitest';
import { argumentView, formatApprovalArguments, redactApprovalValue } from '../approvalArguments';

/**
 * F7 (SDD hardening): ACP permission approvals arrive argument-blind today and
 * the bridge/api lanes add a nullable `arguments` string. The UI renders it as
 * pretty JSON — but the arguments of a shell/MCP tool routinely carry
 * credentials (a `git push` URL, a provider key), so nothing that looks like a
 * secret may reach the DOM.
 */
describe('approval arguments formatting', () => {
  it('pretty-prints a JSON object', () => {
    const formatted = formatApprovalArguments('{"command":"git status","cwd":"/repo"}');

    expect(formatted).not.toBeNull();
    expect(formatted).toContain('{\n  "command": "git status",');
    expect(formatted).toContain('"cwd": "/repo"');
  });

  it('redacts secret-looking keys at every nesting level', () => {
    const formatted = formatApprovalArguments(
      JSON.stringify({
        command: 'git push https://x-access-token:ghp_live_secret@github.com/o/r',
        token: 'ghp_live_secret',
        env: { GITHUB_TOKEN: 'ghp_live_secret', PATH: '/usr/bin' },
        headers: [{ Authorization: 'Bearer abc123', accept: 'application/json' }],
        apiKey: 'sk-live-1',
        password: 'hunter2',
      }),
    );

    expect(formatted).not.toBeNull();
    expect(formatted).not.toContain('ghp_live_secret');
    expect(formatted).not.toContain('Bearer abc123');
    expect(formatted).not.toContain('sk-live-1');
    expect(formatted).not.toContain('hunter2');
    // Non-sensitive siblings survive untouched.
    expect(formatted).toContain('"PATH": "/usr/bin"');
    expect(formatted).toContain('"accept": "application/json"');
    expect(formatted).toContain('"token": "***"');
  });

  it('keeps a numeric or boolean argument value intact', () => {
    const formatted = formatApprovalArguments('{"maxIterations":5,"dryRun":true}');

    expect(formatted).toContain('"maxIterations": 5');
    expect(formatted).toContain('"dryRun": true');
  });

  // F-B1 (T54), the Review surface's half: an ACP ask stores the whole
  // `permission.request` envelope as `arguments` (live evidence
  // B-approvals-T1.json), so this formatter was pretty-printing the protocol
  // envelope — seq/sessionId/digest/options — into the Review panel too. Only
  // the envelope's `input` is the tool's own arguments. The test above is the
  // positive control: a plain argument object still pretty-prints.
  it('reduces an ACP permission envelope to the tool input it carries', () => {
    const formatted = formatApprovalArguments(JSON.stringify({
      seq: 248,
      at: '2026-11-11T23:26:57.051Z',
      type: 'permission.request',
      requestId: 7,
      sessionId: '5708a4ad-6ef0-4605-861d-0fc7c05cc799',
      toolCallId: 'call_76afe3236bab41868add80af',
      toolName: 'mcp__aria-conductor__remember_fact',
      input: { canonicalKey: 'person:operator', factKey: 'morning_briefing_content' },
      inputBytes: 295,
      argumentsDigest: 'a790e991',
      options: [{ optionId: 'proceed_once', kind: 'allow_once', name: 'Allow' }],
    }));

    expect(formatted).not.toBeNull();
    expect(formatted).toContain('"canonicalKey": "person:operator"');
    expect(formatted).toContain('"factKey": "morning_briefing_content"');
    for (const leaked of [
      'permission.request', 'sessionId', 'requestId', 'toolCallId',
      'inputBytes', 'argumentsDigest', 'proceed_once', '"seq"',
    ]) {
      expect(formatted).not.toContain(leaked);
    }
  });

  it('still redacts a secret inside an envelope input', () => {
    const formatted = formatApprovalArguments(JSON.stringify({
      type: 'permission.request',
      seq: 1,
      input: { token: 'ghp_live_secret', command: 'git status' },
    }));

    expect(formatted).not.toBeNull();
    expect(formatted).not.toContain('ghp_live_secret');
    expect(formatted).toContain('"token": "***"');
    expect(formatted).toContain('"command": "git status"');
  });

  it('returns null for absent, blank or non-string input', () => {
    expect(formatApprovalArguments(null)).toBeNull();
    expect(formatApprovalArguments(undefined)).toBeNull();
    expect(formatApprovalArguments('')).toBeNull();
    expect(formatApprovalArguments('   ')).toBeNull();
  });

  it('falls back to the raw text for arguments that are not strict JSON, still masking secrets', () => {
    const formatted = formatApprovalArguments('--token=ghp_raw_secret --mode fast');

    expect(formatted).toBe('--token=*** --mode fast');
  });

  it('bounds a very large argument blob instead of flooding the approval row', () => {
    const huge = JSON.stringify({ command: 'x'.repeat(9000) });
    const formatted = formatApprovalArguments(huge);

    expect(formatted).not.toBeNull();
    expect(formatted!.length).toBeLessThanOrEqual(4001);
    expect(formatted!.endsWith('…')).toBe(true);
  });

  it('leaves non-sensitive primitive values alone', () => {
    expect(redactApprovalValue('plain')).toBe('plain');
    expect(redactApprovalValue(42)).toBe(42);
    expect(redactApprovalValue(null)).toBeNull();
  });

  it('reduces a native ask envelope to its deciding scope, without the request id or options', () => {
    // Live QA: a native ask's stored arguments were painted as
    // `requestId: per_… / options: [...] / patterns: [...]`. The card header
    // already names the governed tool; the operator decides on the scope, and
    // the request id belongs behind Copy reference, not in visible copy.
    const summary = argumentView(JSON.stringify({
      requestId: 'per_244a66b0e001uikP3ZCaHRA0vv',
      toolName: 'external_directory',
      options: [{ optionId: 'once', kind: 'allow_once' }],
      patterns: ['/tmp/*'],
    })).summary;

    expect(summary).toBe('patterns: /tmp/*');
    expect(summary).not.toContain('per_244a66b0e001uikP3ZCaHRA0vv');
    expect(summary).not.toContain('requestId');
    expect(summary).not.toContain('options');
  });

  it('applies the same native-ask reduction on the Review surfaces', () => {
    // ReviewQueue / ReviewPanels use formatApprovalArguments, not the Aria
    // card's argumentView. The same flattened ask must not leak there either.
    const formatted = formatApprovalArguments(JSON.stringify({
      requestId: 'per_244a66b0e001uikP3ZCaHRA0vv',
      toolName: 'bash',
      options: [{ optionId: 'once', kind: 'allow_once' }],
      patterns: ['/tmp/*'],
    }));

    expect(formatted).toContain('"patterns"');
    expect(formatted).not.toContain('per_244a66b0e001uikP3ZCaHRA0vv');
    expect(formatted).not.toContain('requestId');
    expect(formatted).not.toContain('options');
  });

  it('recognizes a native ask without a toolName or patterns field', () => {
    const formatted = formatApprovalArguments(JSON.stringify({
      requestId: 'per_no_shape',
      options: [{ optionId: 'once', kind: 'allow_once' }],
      command: 'ls',
    }));

    expect(formatted).toContain('"command": "ls"');
    expect(formatted).not.toContain('per_no_shape');
  });

  it('applies the no-shape native reduction to the Aria card summary too', () => {
    const summary = argumentView(JSON.stringify({
      requestId: 'per_no_shape',
      options: [{ optionId: 'once', kind: 'allow_once' }],
      command: 'ls',
    })).summary;

    expect(summary).toBe('command: ls');
    expect(summary).not.toContain('per_no_shape');
  });

  it('recognizes string option rows as a native ask', () => {
    const formatted = formatApprovalArguments(JSON.stringify({
      requestId: 'per_string_options',
      options: ['once'],
      command: 'ls',
    }));

    expect(formatted).toContain('"command": "ls"');
    expect(formatted).not.toContain('per_string_options');
  });

  it('does not mistake a tool input with an empty options list for a native ask', () => {
    const summary = argumentView(JSON.stringify({
      requestId: 'tool-field',
      options: [],
      command: 'ls',
    })).summary;

    expect(summary).toContain('requestId: tool-field');
    expect(summary).toContain('command: ls');
  });
});
