import { describe, it, expect, vi } from 'vitest';
import { apiErrorMessage } from '../operatorSession';
import {
  credentialRejectionRemedy,
  errorActionFor,
  errorActionForSurface,
  humanizeErrorText,
  openConfigure,
  presentError,
  presentRunError,
  type ErrorAction,
} from '../errorPresentation';

function tabOf(action?: ErrorAction) {
  return action && 'tab' in action ? action.tab : undefined;
}

function pathOf(action?: ErrorAction) {
  return action && 'path' in action ? action.path : undefined;
}

const CREDENTIAL_TEXT = 'Qoder runtime credential is not configured (qoder:operator).'
  + ' Save a Qoder personal access token in Configure > LLM Providers > Qoder runtime credential.';
const FLEET_TEXT = 'The fleet runtime is mixed; converge it first in Configure > Runtime.';

/**
 * The exact shape the backend now produces for a rejected credential (T53 F3,
 * `HostExecutionBackend.authenticationFailureMessage`): the classification
 * marker FIRST (the Aria timeline clips the reason to 300 chars), then the
 * unchanged handshake sentence. It keeps the phrase "Qoder runtime credential"
 * so the shipped router finds it.
 */
const CREDENTIAL_REJECTED_TEXT = 'E_CREDENTIAL_REJECTED: the core rejected the saved Qoder '
  + 'runtime credential at session/new (E_AUTH_REQUIRED) — a credential failure, not a transport '
  + 'failure; replace the saved credential at PUT /api/v1/cores/qoder/credential and re-dispatch '
  + 'the run. The runtime endpoint of run 961868f4-1a5a-44d3-8923-6129991c16e4 did not '
  + "authenticate the run's control secret (no authenticated answer within PT30S); the runtime "
  + 'was terminated instead of being trusted on its executable name.';

describe('apiErrorMessage carries the actionable backend detail', () => {
  it('prefers message over the reason phrase served by the shared exception handler', () => {
    const error = {
      response: { data: { error: 'Bad Request', message: CREDENTIAL_TEXT } },
    };

    expect(apiErrorMessage(error, 'fallback')).toBe(CREDENTIAL_TEXT);
  });

  it('still reads the { error } shape used by controller rejections', () => {
    const error = { response: { data: { error: 'Unsupported core credential: other' } } };

    expect(apiErrorMessage(error, 'fallback')).toBe('Unsupported core credential: other');
  });

});

describe('errorActionForSurface', () => {
  it('maps every served surface to its fixing action', () => {
    expect(errorActionForSurface('LLM_PROVIDERS')).toEqual({
      tab: 'llm',
      label: 'Open Configure → LLM Providers',
    });
    expect(errorActionForSurface('RUNTIME')).toEqual({
      tab: 'runtime',
      label: 'Open Configure → Runtime',
    });
    expect(errorActionForSurface('SYSTEM_CONFIG')).toEqual({
      tab: 'config',
      label: 'Open Configure → System Config',
    });
    expect(errorActionForSurface('CREW')).toEqual({ path: '/crew', label: 'Open Crew' });
  });

  it('does not guess for an absent or unknown surface', () => {
    expect(errorActionForSurface(null)).toBeUndefined();
    expect(errorActionForSurface('SOMEWHERE_ELSE')).toBeUndefined();
  });
});

describe('errorActionFor (legacy text fallback)', () => {
  it('maps a missing Qoder credential to Configure > LLM Providers', () => {
    expect(errorActionFor(CREDENTIAL_TEXT)).toEqual({
      tab: 'llm',
      label: 'Open Configure → LLM Providers',
    });
  });

  it('maps fleet runtime refusals to Configure > Runtime', () => {
    expect(tabOf(errorActionFor(FLEET_TEXT))).toBe('runtime');
    expect(tabOf(errorActionFor('Runtime mixing is not allowed: the fleet runs qoder/HOST.')))
      .toBe('runtime');
    expect(tabOf(errorActionFor('Unsupported execution mode: qoder/SANDBOX.'))).toBe('runtime');
  });

  it('maps the run deadline to Configure > System Config', () => {
    expect(tabOf(errorActionFor('Run deadline reached at 2026-10-20T12:00:00Z.'))).toBe('config');
  });

  it('maps workspace and agent-lifecycle refusals to Crew', () => {
    expect(pathOf(errorActionFor('Edit the agent\'s workspace settings in Crew.'))).toBe('/crew');
    expect(pathOf(errorActionFor('Cannot create run for a retired agent (a-1).'))).toBe('/crew');
  });

  it('guesses nothing for an unknown failure', () => {
    expect(errorActionFor('The Qoder bridge event stream ended before the prompt settled'))
      .toBeUndefined();
  });
});

describe('presentRunError', () => {
  it('returns null for an absent or blank message', () => {
    expect(presentRunError(null)).toBeNull();
    expect(presentRunError('   ')).toBeNull();
  });

  it('carries the text and the next step for a known failure', () => {
    expect(presentRunError(CREDENTIAL_TEXT)).toEqual({
      text: CREDENTIAL_TEXT,
      action: { tab: 'llm', label: 'Open Configure → LLM Providers' },
    });
  });

  it('prefers the persisted surface over the message text', () => {
    const presented = presentRunError(
      'Run deadline reached at 2026-10-20T12:00:00Z.',
      'SYSTEM_CONFIG',
      'RUN_DEADLINE_REACHED',
    );

    expect(presented?.action).toEqual({
      tab: 'config',
      label: 'Open Configure → System Config',
    });
    expect(presented?.code).toBe('RUN_DEADLINE_REACHED');
  });

  it('serves the Crew action for a workspace refusal', () => {
    expect(presentRunError('Worktree workspace requires a git repository: /tmp/x.', 'CREW')?.action)
      .toEqual({ path: '/crew', label: 'Open Crew' });
  });

  it('routes a humanized LLM provider failure to Configure → LLM Providers', () => {
    expect(
      presentRunError(
        'Run 6e4213b3-5ab4-4988-9072-1b85cd65ce0d failed: {"name":"APIError","data":{"message":"Country, region, or territory not supported","statusCode":403}}',
      )?.action,
    ).toEqual({ tab: 'llm', label: 'Open Configure → LLM Providers' });
  });
});

// T54 F3, against the T53 backend contract: the failed run's message starts
// with the literal `E_CREDENTIAL_REJECTED` when the core rejected the saved
// credential, and keeps the phrase "Qoder runtime credential". The frontend half
// (1) lets the SHIPPED router find the phrase — no second router — and
// (2) adds the plain-language remedy the transport wording cannot carry.
describe('credential rejection presentation (T54 F3)', () => {
  it('routes through the shipped "Qoder runtime credential" phrase, not a second router', () => {
    // The message carries the phrase, so `errorActionFor` finds the surface
    // that stores the credential with no credential-specific branch.
    expect(errorActionFor(CREDENTIAL_REJECTED_TEXT)).toEqual({
      tab: 'llm',
      label: 'Open Configure → LLM Providers',
    });
    expect(presentRunError(CREDENTIAL_REJECTED_TEXT)?.action).toEqual({
      tab: 'llm',
      label: 'Open Configure → LLM Providers',
    });
  });

  it('names the credential surface and the action that fixes it', () => {
    const remedy = credentialRejectionRemedy(CREDENTIAL_REJECTED_TEXT);

    expect(remedy).not.toBeNull();
    // The place.
    expect(remedy).toMatch(/Configure → LLM Providers/);
    expect(remedy).toMatch(/Qoder runtime credential/);
    // The action.
    expect(remedy).toMatch(/save/i);
    expect(remedy).toMatch(/Qoder personal access token/i);
    expect(remedy).toMatch(/dispatch the run again|run again/i);
    // It says what the operator was looking at, so the two readings connect.
    expect(remedy).toMatch(/rejected/i);
    // It must not blame a transport fault or the run's secret in general.
    expect(remedy).not.toMatch(/executable name/i);
  });

  it('matches the marker case-insensitively, wherever the reason label sits', () => {
    // The Aria panel and the stored timeline both prefix the reason, so the
    // marker is not at index 0 of the rendered string.
    expect(credentialRejectionRemedy(`⚠ 上一回合失敗：${CREDENTIAL_REJECTED_TEXT}`)).not.toBeNull();
    expect(credentialRejectionRemedy(CREDENTIAL_REJECTED_TEXT.replace(
      'E_CREDENTIAL_REJECTED',
      'e_credential_rejected',
    ))).not.toBeNull();
    expect(presentRunError(CREDENTIAL_REJECTED_TEXT)?.remedy).toBe(
      credentialRejectionRemedy(CREDENTIAL_REJECTED_TEXT),
    );
  });

  // A transport failure recorded BEFORE the classification carries no marker,
  // so the frontend cannot know its cause and must not name a credential fix:
  // a diagnosis needs evidence. (Live evidence: run 961868f4's own text.)
  it('does not diagnose an unclassified transport failure as a credential rejection', () => {
    const TRANSPORT_TEXT = 'The runtime endpoint of run 961868f4 did not authenticate the run\'s '
      + "control secret (last: ConnectException: null); the runtime was terminated instead of "
      + 'being trusted on its executable name.';

    expect(credentialRejectionRemedy(TRANSPORT_TEXT)).toBeNull();
    expect(presentRunError(TRANSPORT_TEXT)?.remedy).toBeUndefined();
  });

  // Positive control: an ordinary failure gets no credential remedy, and the
  // presentation shape it always had is unchanged.
  it('leaves an unrelated failure without a remedy', () => {
    expect(credentialRejectionRemedy('relay dead')).toBeNull();
    expect(presentRunError('relay dead')).toEqual({ text: 'relay dead', action: undefined });
    expect(presentRunError(CREDENTIAL_TEXT)?.remedy).toBeUndefined();
  });
});

describe('presentError', () => {
  it('uses the backend message and its served surface', () => {
    const error = {
      response: {
        data: { error: 'Conflict', message: FLEET_TEXT, surface: 'RUNTIME', code: 'FLEET_RUNTIME_MIXED' },
      },
    };

    expect(presentError(error, 'fallback')).toEqual({
      text: FLEET_TEXT,
      action: { tab: 'runtime', label: 'Open Configure → Runtime' },
      code: 'FLEET_RUNTIME_MIXED',
    });
  });

  it('falls back to text classification for a legacy body without a surface', () => {
    const error = { response: { data: { error: 'Conflict', message: FLEET_TEXT } } };

    expect(tabOf(presentError(error, 'fallback').action)).toBe('runtime');
  });

  it('falls back without an action when the backend gave no usable text', () => {
    expect(presentError(new Error('network down'), 'Something failed'))
      .toEqual({ text: 'Something failed' });
  });
});

describe('presentError redacts technical ids from visible text', () => {
  const uuid = '3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607';

  it('strips a run uuid but keeps the raw text for Copy error details', () => {
    const presented = presentError(
      { response: { status: 500, data: { message: `Run ${uuid} failed` } } },
      'x',
    );

    expect(presented.text).not.toContain(uuid);
    expect(presented.rawText).toContain(uuid);
  });

  it('rewrites the developer-facing generic 500 body and keeps the raw text (CREW-F17)', () => {
    const raw = 'An unexpected error occurred. Check the backend log for the stack trace.';
    const presented = presentError(
      { response: { status: 500, data: { message: raw } } },
      'x',
    );

    expect(presented.text).toMatch(/server could not complete this request/i);
    expect(presented.text).not.toMatch(/stack trace/i);
    expect(presented.rawText).toBe(raw);
  });

  it('keeps clean text untouched, with no copy affordance', () => {
    const presented = presentError(
      { response: { status: 500, data: { message: 'store unavailable' } } },
      'x',
    );

    expect(presented.text).toBe('store unavailable');
    expect('rawText' in presented).toBe(false);
  });

  it('redacts a persisted run failure the same way', () => {
    const presented = presentRunError(`Run ${uuid} failed`, null, null);

    expect(presented).not.toBeNull();
    expect(presented!.text).not.toContain(uuid);
    expect(presented!.rawText).toContain(uuid);
  });
});

describe('humanizeErrorText', () => {
  it('turns raw APIError JSON (including a truncated blob) into 401 guidance', () => {
    const raw = '{"name":"APIError","data":{"message":"Invalid API key","statusCode":401,"isRetryable":false}}';
    const expected = 'The AI service rejected the API key (401). Check Configure → LLM Providers.';
    expect(humanizeErrorText(raw)).toBe(expected);
    expect(humanizeErrorText('{"name":"APIError","data":{"message":"Invalid API key","statusCode":401')).toBe(expected);
    expect(humanizeErrorText(raw)).not.toContain('APIError');
  });

  it('matches 403, timeout and 5xx failures before generic JSON syntax', () => {
    expect(humanizeErrorText('HTTP 403 Forbidden')).toMatch(/rejected the API key \(403\).*Configure → LLM Providers/);
    expect(humanizeErrorText('Request timed out while waiting for model')).toMatch(/timed out/i);
    expect(humanizeErrorText('HTTP 502 Bad Gateway')).toMatch(/temporarily unavailable/i);
    expect(humanizeErrorText('{"error":"upstream"}')).toMatch(/temporarily unavailable/i);
  });

  it('keeps other APIError messages and unknown plain text readable', () => {
    expect(humanizeErrorText('{"name":"APIError","data":{"message":"Provider quota exceeded","statusCode":429}}'))
      .toBe('The AI service returned an error: Provider quota exceeded');
    expect(humanizeErrorText('relay dead')).toBe('relay dead');
  });

  it('names the Qoder model inference quota failure instead of a generic API-key error', () => {
    expect(
      humanizeErrorText(
        'ModelInferenceError: inference.remoteChat.stream failed (403): {"pricingUrl":"https://qoder.com/pricing?client=qoder"}',
      ),
    ).toBe(
      'Qoder CLI model inference failed (403 quota or plan limit). Switch model or check your Qoder subscription.',
    );
  });

  it('humanizes a persisted run failure blob and preserves the raw text for copy', () => {
    const raw = 'Run 2a33ee39-ed29-400e-be52-0ba4b2cb3e68 failed: '
      + '{"name":"APIError","data":{"message":"Invalid API key","statusCode":401}}';
    const presented = presentRunError(raw);

    expect(presented).not.toBeNull();
    expect(presented!.text).toBe(
      'The AI service rejected the API key (401). Check Configure → LLM Providers.',
    );
    expect(presented!.rawText).toBe(raw);
  });
});

describe('openConfigure', () => {
  it('dispatches the tab-aware configure event the modal listens for', () => {
    const listener = vi.fn();
    window.addEventListener('act:open-configure', listener);

    openConfigure('runtime');

    expect(listener).toHaveBeenCalledTimes(1);
    expect((listener.mock.calls[0][0] as CustomEvent).detail).toEqual({ tab: 'runtime' });
    window.removeEventListener('act:open-configure', listener);
  });
});
