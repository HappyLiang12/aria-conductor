import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RuntimeCredentialsCard } from '../RuntimeCredentialsCard';
import type { QoderCredentialMetadata } from '../../api/runtimeCredentials';
import { ORCA_CAPABILITIES_UPDATED_EVENT } from '../../utils/hiddenOrcaAgents';

vi.mock('../../api/runtimeCredentials', () => ({
  getQoderCredential: vi.fn(),
  putQoderCredential: vi.fn(),
  deleteQoderCredential: vi.fn(),
  testQoderCredential: vi.fn(),
}));
vi.mock('../../api/orcaRuntime', async () => ({
  ...(await vi.importActual<typeof import('../../api/orcaRuntime')>('../../api/orcaRuntime')),
  getOrcaCapabilities: vi.fn(),
}));

import {
  getQoderCredential,
  putQoderCredential,
  deleteQoderCredential,
  testQoderCredential,
} from '../../api/runtimeCredentials';
import { getOrcaCapabilities } from '../../api/orcaRuntime';

const mockedGet = vi.mocked(getQoderCredential);
const mockedPut = vi.mocked(putQoderCredential);
const mockedDelete = vi.mocked(deleteQoderCredential);
const mockedTest = vi.mocked(testQoderCredential);
const mockedCapabilities = vi.mocked(getOrcaCapabilities);

/**
 * The reason the backend serves on `testUnavailableReason` when no probe is
 * wired (T53 F3, `CoreCredentialController.NO_PROBE_REASON`). The card must
 * render THIS text, not invent one.
 */
const BACKEND_SERVED_REASON =
  'Save-time validation is unavailable: the credential is only verified when a Qoder run starts '
  + 'in orca-runtime. The token is stored encrypted and forwarded to orca-runtime as '
  + 'QODER_PERSONAL_ACCESS_TOKEN on Qoder runs; a rejected credential fails the run with '
  + 'E_CREDENTIAL_REJECTED.';

/**
 * Masked metadata with one deliberate deviation from the backend contract:
 * `maskedSecret` carries raw credential material here (a masking regression, or
 * a hostile response). The card must still paint only its own fixed mask —
 * server-provided credential bytes are never rendered.
 */
const CONFIGURED: QoderCredentialMetadata = {
  credentialRef: 'qoder:operator',
  coreId: 'qoder',
  environmentVariable: 'QODER_PERSONAL_ACCESS_TOKEN',
  configured: true,
  testSupported: true,
  maskedSecret: 'fixture-secret-value',
  updatedAt: '2026-09-22T12:00:00Z',
};

/**
 * The exact payload the shipped backend serves for an unconfigured credential:
 * the production wiring has no `CredentialProbe`, so `testSupported` is false
 * and `testUnavailableReason` carries NO_PROBE_REASON (`CoreCredentialController`
 * `74-77`, `110`). It is independent of `configured` — which is why the "save
 * one first" guidance cannot come from the served text.
 */
const UNCONFIGURED: QoderCredentialMetadata = {
  credentialRef: 'qoder:operator',
  coreId: 'qoder',
  environmentVariable: 'QODER_PERSONAL_ACCESS_TOKEN',
  configured: false,
  testSupported: false,
  testUnavailableReason: BACKEND_SERVED_REASON,
  maskedSecret: null,
  updatedAt: null,
};

const COST_DISCLOSURE =
  'One bounded prompt through the pinned core with the configured credential; only '
  + 'provider-reported usage is reported, and unknown usage stays unknown.';

const NOT_WIRED_REASON =
  'The bounded Qoder credential test requires the run-owned core bridge, which is not '
  + 'wired in this component; no model call was made.';

/** The local fallback for a backend older than the T53 contract (no field). */
const NO_PROBE_FALLBACK_REASON =
  'No credential probe is wired in this build, so the dashboard cannot make that call. '
  + 'The Qoder personal access token is stored encrypted and forwarded to orca-runtime as '
  + 'QODER_PERSONAL_ACCESS_TOKEN on Qoder runs; to verify it, dispatch a Qoder run — a rejected '
  + 'credential fails the run with E_CREDENTIAL_REJECTED when the Qoder run starts in orca-runtime.';

const NO_STORED_CREDENTIAL_TEST_REASON =
  'The bounded credential test needs a stored credential — save one first.';

function ui() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <RuntimeCredentialsCard />
    </QueryClientProvider>,
  );
}

describe('RuntimeCredentialsCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedGet.mockResolvedValue(CONFIGURED);
    mockedCapabilities.mockResolvedValue({ ok: true, agents: [] });
  });

  it('renders the fixed mask and never the stored secret', async () => {
    ui();
    expect(await screen.findByText('••••••••')).toBeInTheDocument();
    expect(screen.queryByText('fixture-secret-value')).not.toBeInTheDocument();
    expect(screen.getByText('Configured')).toBeInTheDocument();
    expect(screen.getAllByText('QODER_PERSONAL_ACCESS_TOKEN').length).toBeGreaterThan(0);
  });

  it('describes encrypted storage and orca-runtime forwarding without stale ACP copy', async () => {
    ui();
    await screen.findByText('••••••••');

    const card = screen.getByTestId('runtime-credentials-card');
    expect(card).toHaveTextContent(/stored encrypted/i);
    expect(card).toHaveTextContent(/orca-runtime/);
    expect(card).toHaveTextContent(/QODER_PERSONAL_ACCESS_TOKEN/);
    expect(card).not.toHaveTextContent(/session\/new/i);
    expect(card).not.toHaveTextContent(/ACP session/i);
    expect(card).not.toHaveTextContent(/run-owned core/i);
  });

  it('stores a replacement without echoing it anywhere', async () => {
    mockedPut.mockResolvedValue(CONFIGURED);
    ui();
    await screen.findByText('••••••••');

    const input = screen.getByLabelText('Runtime credential');
    await userEvent.type(input, 'fixture-secret-value');
    await userEvent.click(screen.getByRole('button', { name: 'Save credential' }));

    await waitFor(() => expect(mockedPut).toHaveBeenCalledTimes(1));
    expect(mockedPut).toHaveBeenCalledWith('fixture-secret-value');
    await waitFor(() => expect(screen.getByLabelText('Runtime credential')).toHaveValue(''));
    expect(screen.queryByText('fixture-secret-value')).not.toBeInTheDocument();
    expect(await screen.findByText('••••••••')).toBeInTheDocument();
  });

  // T54 F3: `testSupported:false` means a bad token cannot be caught at save
  // time (the live bar's credential was stored correctly and rejected when the
  // Qoder run started in orca-runtime). The save outcome must say "stored, not
  // verified" and name the action that verifies it — never imply the token works.
  it('says a stored credential was not validated, and what verifies it', async () => {
    const UNPROBEABLE = {
      ...CONFIGURED,
      testSupported: false,
      testUnavailableReason: BACKEND_SERVED_REASON,
    };
    mockedPut.mockResolvedValue(UNPROBEABLE);
    mockedGet.mockResolvedValue(UNPROBEABLE);
    ui();
    await screen.findByText('••••••••');

    await userEvent.type(screen.getByLabelText('Runtime credential'), 'fixture-secret-value');
    await userEvent.click(screen.getByRole('button', { name: 'Save credential' }));

    const notice = await screen.findByTestId('credential-save-notice');
    expect(notice).toHaveTextContent(/stored/i);
    expect(notice).toHaveTextContent(/not validated|not verified/i);
    // The backend's own reason, quoted rather than replaced.
    expect(notice).toHaveTextContent(BACKEND_SERVED_REASON);
    expect(notice).toHaveTextContent(/Configure → LLM Providers/);
    expect(notice).toHaveTextContent(/Qoder runtime credential/);
    expect(notice).toHaveTextContent(/dispatch a Qoder run/i);
    expect(notice).toHaveTextContent(/E_CREDENTIAL_REJECTED/);
    // The secret is never echoed, not even in the notice.
    expect(notice.textContent).not.toContain('fixture-secret-value');
    expect(screen.queryByText('fixture-secret-value')).not.toBeInTheDocument();
  });

  // The operator must learn that save-time validation is impossible BEFORE
  // pressing Save, from the reason the backend served — not after a run fails.
  it('shows the backend\'s testUnavailableReason before any save and hides the dead test button', async () => {
    mockedGet.mockResolvedValue({
      ...CONFIGURED,
      testSupported: false,
      testUnavailableReason: BACKEND_SERVED_REASON,
    });
    ui();

    const reason = await screen.findByTestId('credential-test-unavailable');
    expect(reason).toHaveTextContent(BACKEND_SERVED_REASON);
    expect(screen.queryByRole('button', { name: 'Test credential' })).not.toBeInTheDocument();
    expect(mockedPut).not.toHaveBeenCalled();
    expect(mockedTest).not.toHaveBeenCalled();
  });

  // Positive control for the reason display: a backend whose probe IS wired
  // serves `testUnavailableReason: null`, so nothing is rendered and the test
  // stays available.
  it('renders no unavailability reason when the backend serves null', async () => {
    mockedGet.mockResolvedValue({ ...CONFIGURED, testSupported: true, testUnavailableReason: null });
    ui();
    await screen.findByText('••••••••');

    expect(screen.queryByTestId('credential-test-unavailable')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Test credential' })).toBeEnabled();
  });

  // L5 (live QA): when a probe IS wired but nothing is stored, the test button
  // stays disabled and points at the note above explaining why.
  it('gives the disabled credential test its own reason, pointing at the note above', async () => {
    mockedGet.mockResolvedValue({
      ...UNCONFIGURED,
      testSupported: true,
      testUnavailableReason: null,
    });
    ui();

    const note = await screen.findByTestId('credential-test-unavailable');
    const button = screen.getByRole('button', { name: 'Test credential' });
    expect(button).toBeDisabled();
    const title = button.getAttribute('title') ?? '';
    expect(title).toMatch(/disabled/i);
    expect(title).toMatch(/save-time validation is unavailable/i);
    expect(title).toMatch(/note above/i);
    // The accessible description is the rendered limitation, not a bare state.
    expect(button.getAttribute('aria-describedby')).toBe(note.id);
    expect(note.id).not.toBe('');
  });

  it('leaves an enabled credential test without a disabled reason or description', async () => {
    mockedGet.mockResolvedValue({ ...CONFIGURED, testSupported: true, testUnavailableReason: null });
    ui();
    await screen.findByText('••••••••');

    const button = screen.getByRole('button', { name: 'Test credential' });
    expect(button).toBeEnabled();
    expect(button).not.toHaveAttribute('title');
    expect(button).not.toHaveAttribute('aria-describedby');
  });

  // Backend older than the T53 contract: the field is absent. The card must
  // still explain the disabled test instead of drawing a bare "not supported".
  it('falls back to a local reason when an older backend omits the field', async () => {
    mockedGet.mockResolvedValue({ ...CONFIGURED, testSupported: false });
    ui();

    const reason = await screen.findByTestId('credential-test-unavailable');
    expect(reason).toHaveTextContent(NO_PROBE_FALLBACK_REASON);
  });

  it('reports an unconfigured credential explicitly', async () => {
    mockedGet.mockResolvedValue(UNCONFIGURED);
    ui();
    expect(await screen.findByText('Not configured')).toBeInTheDocument();
    expect(
      screen.getByText('Qoder runs fail admission until an operator stores the runtime credential.'),
    ).toBeInTheDocument();
    expect(screen.queryByText('••••••••')).not.toBeInTheDocument();
  });

  it('runs the explicit credential test and discloses provider-reported usage', async () => {
    mockedTest.mockResolvedValue({
      tested: true,
      authenticated: true,
      model: 'efficient',
      detail: 'provider acknowledged the pinned model',
      usage: { inputTokens: 12, outputTokens: 3 },
      costDisclosure: COST_DISCLOSURE,
    });
    ui();
    await screen.findByText('••••••••');

    await userEvent.click(screen.getByRole('button', { name: 'Test credential' }));

    expect(
      await screen.findByText('Credential test passed — authenticated with model efficient'),
    ).toBeInTheDocument();
    expect(screen.getByText('provider acknowledged the pinned model')).toBeInTheDocument();
    expect(screen.getByText('Provider usage: 12 input / 3 output tokens')).toBeInTheDocument();
    expect(screen.getByText(COST_DISCLOSURE)).toBeInTheDocument();
    expect(mockedTest).toHaveBeenCalledTimes(1);
  });

  it('keeps unknown usage unknown instead of reporting zero', async () => {
    mockedTest.mockResolvedValue({
      tested: true,
      authenticated: true,
      model: 'efficient',
      detail: 'provider acknowledged the pinned model',
      usage: null,
      costDisclosure: COST_DISCLOSURE,
    });
    ui();
    await screen.findByText('••••••••');

    await userEvent.click(screen.getByRole('button', { name: 'Test credential' }));

    expect(
      await screen.findByText('Provider usage: not reported by the provider (unknown, not zero)'),
    ).toBeInTheDocument();
  });

  it('surfaces provider-reported credits with the usage line', async () => {
    mockedTest.mockResolvedValue({
      tested: true,
      authenticated: true,
      model: 'efficient',
      detail: 'provider acknowledged the pinned model',
      usage: { inputTokens: 12, outputTokens: 3, credits: 0.42 },
      costDisclosure: COST_DISCLOSURE,
    });
    ui();
    await screen.findByText('••••••••');

    await userEvent.click(screen.getByRole('button', { name: 'Test credential' }));

    expect(
      await screen.findByText('Provider usage: 12 input / 3 output tokens · 0.42 credits'),
    ).toBeInTheDocument();
  });

  it('reports a refused test with the backend reason and no fabricated result', async () => {
    mockedTest.mockRejectedValue({
      response: { status: 503, data: { tested: false, reason: NOT_WIRED_REASON } },
    });
    ui();
    await screen.findByText('••••••••');

    await userEvent.click(screen.getByRole('button', { name: 'Test credential' }));

    expect(await screen.findByText(NOT_WIRED_REASON)).toBeInTheDocument();
    expect(
      screen.queryByText('Credential test passed — authenticated with model efficient'),
    ).not.toBeInTheDocument();
  });

  it('does not offer the bounded test when this build has no probe, and says why', async () => {
    mockedGet.mockResolvedValue({
      ...CONFIGURED,
      testSupported: false,
      testUnavailableReason: BACKEND_SERVED_REASON,
    });
    ui();
    await screen.findByText('••••••••');

    expect(screen.queryByRole('button', { name: 'Test credential' })).not.toBeInTheDocument();
    expect(screen.getByTestId('credential-test-unavailable')).toHaveTextContent(
      BACKEND_SERVED_REASON,
    );
    expect(mockedTest).not.toHaveBeenCalled();
  });

  // T56 F2: the shipped payload for an unconfigured credential ALSO carries
  // the served probe reason (the production wiring has no probe), and the card
  // used to render it first — hiding the only actionable step. "Save one
  // first" must win over the served reason when nothing is stored; the served
  // reason takes over once a credential exists but cannot be probed (next
  // test), and a wired probe still offers the test (positive control below).
  it('does not offer the bounded test before a credential is stored, and says why', async () => {
    mockedCapabilities.mockResolvedValue({ ok: true, agents: [] });
    mockedGet.mockResolvedValue(UNCONFIGURED);
    ui();
    await screen.findByText('Not configured');

    expect(screen.queryByRole('button', { name: 'Test credential' })).not.toBeInTheDocument();
    const reason = screen.getByTestId('credential-test-unavailable');
    expect(reason).toHaveTextContent(NO_STORED_CREDENTIAL_TEST_REASON);
    // The served probe explanation is real, but it is not the next action.
    expect(reason).not.toHaveTextContent(BACKEND_SERVED_REASON);
    expect(reason).not.toHaveTextContent(/session\/new/);
    expect(mockedTest).not.toHaveBeenCalled();
  });

  it('shows a neutral Checking state while Orca capabilities are pending', async () => {
    mockedCapabilities.mockReturnValue(new Promise(() => {}));
    mockedGet.mockResolvedValue(UNCONFIGURED);
    ui();

    expect(await screen.findByText('Checking runtime…')).toBeInTheDocument();
    expect(screen.queryByText('Not configured')).not.toBeInTheDocument();
  });

  it('shows Available via Orca runtime instead of Not configured when Orca already has qoder', async () => {
    mockedCapabilities.mockResolvedValue({
      ok: true,
      agents: [{ id: 'qoder', name: 'Qoder', authenticated: true }],
    });
    mockedGet.mockResolvedValue(UNCONFIGURED);
    ui();

    expect(await screen.findByText('Available via Orca runtime')).toBeInTheDocument();
    expect(screen.queryByText('Not configured')).not.toBeInTheDocument();
    expect(
      screen.queryByText('Qoder runs fail admission until an operator stores the runtime credential.'),
    ).not.toBeInTheDocument();
  });

  it('keeps the Not configured warning when an Orca qoder entry reports unavailable', async () => {
    mockedCapabilities.mockResolvedValue({
      ok: true,
      agents: [{ id: 'qoder', name: 'Qoder', available: false }],
    });
    mockedGet.mockResolvedValue(UNCONFIGURED);
    ui();

    expect(await screen.findByText('Not configured')).toBeInTheDocument();
    expect(screen.queryByText('Available via Orca runtime')).not.toBeInTheDocument();
  });

  it('surfaces a read rejection verbatim from the backend', async () => {
    mockedGet.mockRejectedValue({
      response: { status: 401, data: { error: 'Operator credential required' } },
    });
    ui();
    expect(await screen.findByText('Operator credential required')).toBeInTheDocument();
    expect(screen.queryByText('••••••••')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Test credential' })).not.toBeInTheDocument();
  });

  it('surfaces a non-rejection read failure verbatim', async () => {
    mockedGet.mockRejectedValue({
      response: { status: 503, data: { error: 'Credential store unavailable' } },
    });
    ui();
    expect(await screen.findByText('Credential store unavailable')).toBeInTheDocument();
    expect(screen.queryByText('••••••••')).not.toBeInTheDocument();
  });

  it('keeps the retained metadata and controls when a background refetch fails', async () => {
    // Any failure (401, 503, network) leaves the last known mask and the
    // controls usable instead of emptying the card, because nothing refetches
    // it back on its own; the error block shows what happened.
    mockedGet
      .mockResolvedValueOnce(CONFIGURED)
      .mockRejectedValueOnce({ response: { status: 503, data: {} } });
    mockedPut.mockResolvedValue(CONFIGURED);
    ui();
    await screen.findByText('••••••••');

    await userEvent.type(screen.getByLabelText('Runtime credential'), 'replacement-value');
    await userEvent.click(screen.getByRole('button', { name: 'Save credential' }));

    expect(
      await screen.findByText('Failed to load the Qoder runtime credential.'),
    ).toBeInTheDocument();
    expect(screen.getByText('••••••••')).toBeInTheDocument();
    expect(screen.getByLabelText('Runtime credential')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove credential' })).toBeInTheDocument();
  });

  it('removes the credential only after the operator confirms', async () => {
    mockedGet.mockResolvedValueOnce(CONFIGURED).mockResolvedValueOnce(UNCONFIGURED);
    mockedDelete.mockResolvedValue(undefined);
    ui();
    await screen.findByText('••••••••');

    await userEvent.click(screen.getByRole('button', { name: 'Remove credential' }));
    expect(mockedDelete).not.toHaveBeenCalled();
    expect(
      screen.getByRole('dialog', { name: 'Remove the Qoder runtime credential?' }),
    ).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(mockedDelete).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('Not configured')).toBeInTheDocument();
  });
});

describe('RuntimeCredentialsCard runtime sync feedback', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedGet.mockResolvedValue(CONFIGURED);
    mockedCapabilities.mockResolvedValue({ ok: true, agents: [] });
  });

  async function saveCredential() {
    ui();
    await screen.findByText('••••••••');
    await userEvent.type(screen.getByLabelText('Runtime credential'), 'fixture-secret-value');
    await userEvent.click(screen.getByRole('button', { name: 'Save credential' }));
  }

  it('reports a synced credential with the discovered model count', async () => {
    mockedPut.mockResolvedValue({ ...CONFIGURED, runtimeSynced: true, discoveredModelCount: 3 });
    await saveCredential();

    const notice = await screen.findByTestId('credential-save-notice');
    expect(notice).toHaveTextContent(
      'Qoder runtime credential saved and synced to Orca runtime (3 models discovered).',
    );
    expect(notice.textContent).not.toContain('fixture-secret-value');
  });

  it('warns when the synced credential discovers zero models', async () => {
    mockedPut.mockResolvedValue({ ...CONFIGURED, runtimeSynced: true, discoveredModelCount: 0 });
    await saveCredential();

    const notice = await screen.findByTestId('credential-save-notice');
    expect(notice).toHaveTextContent(
      'Qoder runtime credential saved and synced to Orca runtime, but 0 models were discovered. '
        + 'Verify the PAT or network access, then refresh Runtime discovery.',
    );
  });

  it('reports a runtime sync failure with the backend reason and recovery hint', async () => {
    mockedPut.mockResolvedValue({
      ...CONFIGURED,
      runtimeSynced: false,
      discoveredModelCount: null,
      runtimeSyncError: 'orca runtime unreachable',
    });
    await saveCredential();

    const notice = await screen.findByTestId('credential-save-notice');
    expect(notice).toHaveTextContent(
      'Qoder runtime credential saved, but syncing to Orca runtime failed (orca runtime unreachable). '
        + 'Rebuild or start orca-runtime, then refresh Runtime discovery.',
    );
  });

  it('falls back to runtime unreachable when a failed sync carries no error text', async () => {
    mockedPut.mockResolvedValue({
      ...CONFIGURED,
      runtimeSynced: false,
      discoveredModelCount: null,
      runtimeSyncError: null,
    });
    await saveCredential();

    const notice = await screen.findByTestId('credential-save-notice');
    expect(notice).toHaveTextContent(
      'Qoder runtime credential saved, but syncing to Orca runtime failed (runtime unreachable). '
        + 'Rebuild or start orca-runtime, then refresh Runtime discovery.',
    );
  });

  it('refreshes Orca capabilities after save and broadcasts the updated catalog', async () => {
    const refreshed = { ok: true, agents: [{ id: 'qoder', name: 'Qoder' }] };
    mockedPut.mockResolvedValue({ ...CONFIGURED, runtimeSynced: true, discoveredModelCount: 1 });
    mockedCapabilities.mockResolvedValue(refreshed);
    const listener = vi.fn();
    window.addEventListener(ORCA_CAPABILITIES_UPDATED_EVENT, listener);
    try {
      await saveCredential();

      await waitFor(() => expect(mockedCapabilities).toHaveBeenCalledWith(true));
      await waitFor(() => expect(listener).toHaveBeenCalled());
      expect((listener.mock.calls[0][0] as CustomEvent).detail).toEqual(refreshed);
    } finally {
      window.removeEventListener(ORCA_CAPABILITIES_UPDATED_EVENT, listener);
    }
  });
});

// Wave 2 D5: the credential editor is a token Card surface; the
// `runtime-credentials-card` test id and every label stay.
describe('RuntimeCredentialsCard token surface (Wave 2 D5)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedGet.mockResolvedValue(CONFIGURED);
    mockedCapabilities.mockResolvedValue({ ok: true, agents: [] });
  });

  it('renders the editor on a token card surface with its hooks intact', async () => {
    ui();

    const card = await screen.findByTestId('runtime-credentials-card');
    expect(card).toHaveAttribute('data-slot', 'card');
    expect(card).toHaveClass('card');
    expect(await screen.findByText('••••••••')).toBeInTheDocument();
    expect(card.querySelector('[data-slot="input"]')).not.toBeNull();
  });
});

// Task 22: the configuration card keeps a named component heading and a
// label-associated masked field after the shared Field composition.
describe('RuntimeCredentialsCard configuration anatomy (Task 22)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedGet.mockResolvedValue(CONFIGURED);
    mockedCapabilities.mockResolvedValue({ ok: true, agents: [] });
  });

  it('names the credential section and associates its masked field', async () => {
    ui();

    expect(
      screen.getByRole('heading', { name: 'Qoder runtime credential', level: 3 }),
    ).toBeInTheDocument();
    const input = await screen.findByLabelText('Runtime credential');
    expect(input).toHaveAttribute('type', 'password');
    expect(input).toHaveAttribute('autocomplete', 'off');
  });
});
