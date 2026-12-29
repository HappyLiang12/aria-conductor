import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  deleteQoderCredential,
  getQoderCredential,
  putQoderCredential,
  testQoderCredential,
  type CredentialTestOutcome,
  type QoderCredentialMetadata,
} from '../api/runtimeCredentials';
import { apiErrorMessage } from '../api/operatorSession';
import { ConfirmDialog } from './ConfirmDialog';
import { StateNotice } from './StateNotice';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card } from './ui/card';
import { Field } from './ui/field';
import { Input } from './ui/input';
import { formatTimestamp } from '../utils/formatTime';
import { getOrcaCapabilities, orcaAgentIdOf, type OrcaCapabilities } from '../api/orcaRuntime';
import { ORCA_CAPABILITIES_UPDATED_EVENT } from '../utils/hiddenOrcaAgents';

/**
 * Managed Qoder runtime credential (plain core credential surface) — masked
 * metadata, an explicit bounded test and (confirmed) removal.
 *
 * Reads are masked by the backend; the card additionally renders its own fixed
 * display mask and never paints `maskedSecret` (or anything else server-sent)
 * into that slot, so a masking regression or a hostile response cannot put
 * credential bytes into the DOM. The replace input is cleared on every outcome
 * and the typed value is only ever sent to `PUT`.
 *
 * The credential test is the single endpoint that may spend an inference
 * credit; a refusal is reported with the backend's own reason, and unknown
 * provider usage is shown as unknown rather than as zero.
 */

/** Fixed display mask owned by the UI; no server-provided string is rendered here. */
export const MASKED_CREDENTIAL_DISPLAY = '••••••••';

/**
 * The limitation note above the buttons. The disabled test button points at it
 * by id, so a disabled control has a reason a screen reader can read out
 * (L5: the paragraph existed, the button itself said nothing).
 */
export const TEST_UNAVAILABLE_NOTE_ID = 'credential-test-unavailable-note';

export const CREDENTIAL_QUERY_KEY = ['qoder-runtime-credential'];

/**
 * Why the bounded test cannot run right now; null when it can. The backend
 * serves this as `testUnavailableReason` (T53 F3), and the served text is what
 * is rendered — this local copy is the fallback for a backend older than that
 * contract, and it names the action that still verifies the token: a stored
 * credential that cannot be probed is only proven by a run.
 */
function fallbackTestUnavailableReason(metadata: QoderCredentialMetadata): string | null {
  if (!metadata.configured) {
    return 'The bounded credential test needs a stored credential — save one first.';
  }
  // `=== false`, not falsy: a backend older than this frontend omits the field,
  // and a missing capability must not read as "no probe wired".
  if (metadata.testSupported === false) {
    return 'No credential probe is wired in this build, so the dashboard cannot make that call. '
      + 'The Qoder personal access token is stored encrypted and forwarded to orca-runtime as '
      + 'QODER_PERSONAL_ACCESS_TOKEN on Qoder runs; to verify it, dispatch a Qoder run — a rejected '
      + 'credential fails the run with E_CREDENTIAL_REJECTED when the Qoder run starts in orca-runtime.';
  }
  return null;
}

/** The backend's stated reason when served; the local fallback otherwise. */
function testUnavailableReason(metadata: QoderCredentialMetadata): string | null {
  // T56 F2: an unconfigured credential is decided FIRST. The shipped backend
  // serves `testUnavailableReason` whenever no probe is wired — including when
  // nothing is stored — so leading with the served text displaced the only
  // actionable step ("save one first") with an explanation of a test that has
  // nothing to test.
  if (!metadata.configured) {
    return 'The bounded credential test needs a stored credential — save one first.';
  }
  return metadata.testUnavailableReason ?? fallbackTestUnavailableReason(metadata);
}

/**
 * What a save actually proved: the platform stored the value, and nothing else.
 * When no probe is wired the token has NOT been validated, and the operator's
 * only verification is a run — a credential the core rejects fails that run
 * under E_CREDENTIAL_REJECTED (T54 F3, contract from T53). Saying "stored" alone
 * read as "working".
 */
function saveNotice(metadata: QoderCredentialMetadata): string {
  if (metadata.runtimeSynced === true) {
    const discoveredModelCount = metadata.discoveredModelCount ?? 0;
    if (discoveredModelCount > 0) {
      return `Qoder runtime credential saved and synced to Orca runtime (${discoveredModelCount} model${discoveredModelCount === 1 ? '' : 's'} discovered).`;
    }
    return 'Qoder runtime credential saved and synced to Orca runtime, but 0 models were discovered. Verify the PAT or network access, then refresh Runtime discovery.';
  }
  if (metadata.runtimeSynced === false) {
    return `Qoder runtime credential saved, but syncing to Orca runtime failed (${metadata.runtimeSyncError ?? 'runtime unreachable'}). Rebuild or start orca-runtime, then refresh Runtime discovery.`;
  }
  const base = `Credential stored — mask ${MASKED_CREDENTIAL_DISPLAY}, variable ${metadata.environmentVariable}. `
    + 'It was not validated';
  const reason = testUnavailableReason(metadata);
  if (reason !== null) {
    return `${base}: ${reason} The Qoder personal access token is stored encrypted and forwarded to `
      + 'orca-runtime as QODER_PERSONAL_ACCESS_TOKEN on Qoder runs. To verify it, keep the value in '
      + 'Configure → LLM Providers → Qoder runtime credential — save a Qoder personal access token '
      + 'the qoder CLI accepts — and dispatch a Qoder run; a rejected credential fails that run with '
      + 'E_CREDENTIAL_REJECTED when the Qoder run starts in orca-runtime.';
  }
  return `${base} yet — use Test credential to verify it before relying on it.`;
}

function usageLine(outcome: CredentialTestOutcome): string {
  const usage = outcome.usage;
  const parts: string[] = [];
  if (usage && (usage.inputTokens != null || usage.outputTokens != null)) {
    parts.push(`${usage.inputTokens ?? 0} input / ${usage.outputTokens ?? 0} output tokens`);
  }
  if (usage?.credits != null) {
    parts.push(`${usage.credits} credits`);
  }
  if (parts.length === 0) {
    return 'Provider usage: not reported by the provider (unknown, not zero)';
  }
  return `Provider usage: ${parts.join(' · ')}`;
}


function qoderEntryAvailable(entry: Record<string, unknown>): boolean {
  for (const key of ['available', 'authenticated', 'ready', 'enabled', 'loggedIn', 'logged_in', 'configured']) {
    const value = entry[key];
    if (value === false) return false;
    if (typeof value === 'string'
      && /unavailable|unauthenticated|not.?configured|logged.?out|disabled|error/i.test(value)) {
      return false;
    }
  }
  for (const key of ['status', 'state']) {
    const value = entry[key];
    if (typeof value === 'string'
      && /unavailable|unauthenticated|not.?configured|logged.?out|disabled|error|fail/i.test(value)) {
      return false;
    }
  }
  return true;
}

/**
 * The Orca runtime may already authenticate Qoder itself. When it reports the
 * qoder agent as available/authenticated, an empty local credential store is
 * not a "not configured" warning — it is simply optional here.
 */
function orcaReportsQoderAvailable(capabilities: OrcaCapabilities | undefined): boolean {
  if (!capabilities || capabilities.ok === false) return false;
  const record = capabilities as Record<string, unknown>;
  for (const key of ['qoderAvailable', 'qoderAuthenticated']) {
    if (record[key] === true) return true;
    if (record[key] === false) return false;
  }
  const topQoder = record.qoder;
  if (topQoder === true) return true;
  if (topQoder === false) return false;
  if (topQoder && typeof topQoder === 'object' && !Array.isArray(topQoder)) {
    return qoderEntryAvailable(topQoder as Record<string, unknown>);
  }
  const agents = Array.isArray(capabilities.agents) ? capabilities.agents : [];
  const match = agents.find((agent) => {
    const id = orcaAgentIdOf(agent);
    if (id && id.toLowerCase() === 'qoder') return true;
    if (agent && typeof agent === 'object') {
      const obj = agent as Record<string, unknown>;
      return ['name', 'kind', 'slug', 'agentId', 'id'].some(
        (key) => typeof obj[key] === 'string' && (obj[key] as string).trim().toLowerCase() === 'qoder',
      );
    }
    return false;
  });
  if (!match) return false;
  if (typeof match === 'object' && match !== null) {
    return qoderEntryAvailable(match as Record<string, unknown>);
  }
  return true;
}

export function RuntimeCredentialsCard() {
  const queryClient = useQueryClient();
  const [secret, setSecret] = useState('');
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const metadataQuery = useQuery({
    queryKey: CREDENTIAL_QUERY_KEY,
    queryFn: getQoderCredential,
  });

  const refreshOrcaCapabilities = async () => {
    try {
      const data = await getOrcaCapabilities(true);
      queryClient.setQueryData(['orca-capabilities'], data);
      window.dispatchEvent(
        new CustomEvent(ORCA_CAPABILITIES_UPDATED_EVENT, { detail: data }),
      );
    } catch {
      // Discovery refresh is best-effort; the save/delete outcome stands.
    }
  };

  const save = useMutation({
    mutationFn: (value: string) => putQoderCredential(value),
    onSuccess: (metadata: QoderCredentialMetadata) => {
      setError(null);
      setNotice(saveNotice(metadata));
      queryClient.invalidateQueries({ queryKey: CREDENTIAL_QUERY_KEY });
      void refreshOrcaCapabilities();
    },
    onError: (err: unknown) => {
      setNotice(null);
      setError(apiErrorMessage(err, 'The credential could not be stored.'));
    },
    onSettled: () => {
      // The typed secret never outlives the request, whatever the outcome.
      setSecret('');
    },
  });

  const test = useMutation({
    mutationFn: testQoderCredential,
    onSuccess: () => setError(null),
    onError: () => setError(null),
  });

  const remove = useMutation({
    mutationFn: deleteQoderCredential,
    onSuccess: () => {
      setError(null);
      setNotice('Credential removed — future launches can no longer resolve it.');
      queryClient.invalidateQueries({ queryKey: CREDENTIAL_QUERY_KEY });
      void refreshOrcaCapabilities();
    },
    onError: (err: unknown) => {
      setNotice(null);
      setError(apiErrorMessage(err, 'The credential could not be removed.'));
    },
  });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const value = secret.trim();
    if (!value) {
      setError('A runtime credential value is required');
      return;
    }
    setNotice(null);
    setError(null);
    save.mutate(value);
  };

  const metadata = metadataQuery.data;
  const testUnavailable = metadata ? testUnavailableReason(metadata) : null;
  const capabilitiesQuery = useQuery({
    queryKey: ['orca-capabilities'],
    queryFn: () => getOrcaCapabilities(false),
    enabled: metadata !== undefined && metadata.configured === false,
    retry: false,
    staleTime: 30_000,
  });
  const checkingOrca = metadata !== undefined
    && metadata.configured === false
    && capabilitiesQuery.isPending;
  const orcaQoderAvailable = orcaReportsQoderAvailable(capabilitiesQuery.data);
  const showTestButton = metadata?.testSupported !== false;

  return (
    <Card
      className="card mt-6 gap-3! p-4"
      data-testid="runtime-credentials-card"
    >
      <h3 className="text-sm leading-[22px] font-semibold text-foreground">
        Qoder runtime credential
      </h3>
      <p className="text-sm leading-[22px] text-muted-foreground">
        Stored encrypted by the platform and forwarded to orca-runtime as{' '}
        <code className="rounded bg-muted px-1 py-0.5 text-xs text-foreground">
          QODER_PERSONAL_ACCESS_TOKEN
        </code>{' '}
        on Qoder runs. Reads are masked — the stored secret is never returned to the dashboard.
      </p>

      {metadataQuery.isLoading && (
        <div className="loading-spinner">
          <div className="spinner" />
          <span>Loading runtime credential…</span>
        </div>
      )}

      {metadataQuery.isError && (
        <StateNotice
          kind="error"
          title={apiErrorMessage(metadataQuery.error, 'Failed to load the Qoder runtime credential.')}
        />
      )}

      {/* A failed read keeps the last known metadata and the controls: the
          error block above shows what happened while the mask, timestamp and
          actions stay usable instead of emptying the card. */}
      {metadata && (
        <>
          <div className="rf-meta mb-2.5 flex flex-wrap items-center gap-2">
            {metadata.configured ? (
              <>
                <Badge
                  variant="outline"
                  className="rounded-sm border-success/40 bg-success/10 px-2 py-0.5 text-xs leading-[18px] font-medium tracking-normal normal-case text-success"
                >
                  Configured
                </Badge>
                <span className="font-mono text-[13px] tracking-widest text-foreground">
                  {MASKED_CREDENTIAL_DISPLAY}
                </span>
                <span className="text-xs leading-[18px] text-muted-foreground">
                  injected as{' '}
                  <code className="rounded bg-muted px-1 py-0.5 text-xs text-foreground">
                    {metadata.environmentVariable}
                  </code>
                </span>
                <span className="text-xs leading-[18px] text-muted-foreground">
                  updated {formatTimestamp(metadata.updatedAt)}
                </span>
              </>
            ) : checkingOrca ? (
              <>
                <Badge
                  variant="outline"
                  className="rounded-sm border-border bg-muted px-2 py-0.5 text-xs leading-[18px] font-medium tracking-normal normal-case text-muted-foreground"
                >
                  Checking runtime…
                </Badge>
                <span className="text-xs leading-[18px] text-muted-foreground">
                  Checking whether the Orca runtime already provides Qoder.
                </span>
              </>
            ) : orcaQoderAvailable ? (
              <>
                <Badge
                  variant="outline"
                  className="rounded-sm border-success/40 bg-success/10 px-2 py-0.5 text-xs leading-[18px] font-medium tracking-normal normal-case text-success"
                >
                  Available via Orca runtime
                </Badge>
                <span className="text-xs leading-[18px] text-muted-foreground">
                  The Orca runtime reports Qoder as available; storing a credential here is optional.
                </span>
              </>
            ) : (
              <>
                <Badge
                  variant="outline"
                  className="rounded-sm border-warning/40 bg-warning/10 px-2 py-0.5 text-xs leading-[18px] font-medium tracking-normal normal-case text-warning"
                >
                  Not configured
                </Badge>
                <span className="text-xs leading-[18px] text-muted-foreground">
                  Qoder runs fail admission until an operator stores the runtime credential.
                </span>
              </>
            )}
          </div>

          <form onSubmit={submit}>
            <Field id="runtime-credential-value" label="Runtime credential">
              {(control) => (
                <Input
                  {...control}
                  type="password"
                  autoComplete="off"
                  value={secret}
                  placeholder="Paste the Qoder runtime credential"
                  onChange={(e) => setSecret(e.target.value)}
                />
              )}
            </Field>
            {/* T54 F3: stated BEFORE the controls, because it is what the
                operator needs to know before pressing Save: this build cannot
                pre-validate the token. The backend serves the wording. */}
            {testUnavailable && (
              <div
                id={TEST_UNAVAILABLE_NOTE_ID}
                data-testid="credential-test-unavailable"
                className="mt-2 text-[11.5px] text-muted-foreground"
              >
                {testUnavailable}
              </div>
            )}
            <div className="actions mt-2.5 flex flex-wrap gap-2">
              <Button type="submit" disabled={save.isPending}>
                {save.isPending ? 'Storing…' : 'Save credential'}
              </Button>
              {showTestButton && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={test.isPending || testUnavailable !== null}
                  aria-describedby={testUnavailable ? TEST_UNAVAILABLE_NOTE_ID : undefined}
                  title={
                    testUnavailable
                      ? 'Disabled: save-time validation is unavailable — only a dispatched run verifies '
                        + 'this credential. The note above the buttons states the exact limitation.'
                      : undefined
                  }
                  onClick={() => {
                    setNotice(null);
                    setError(null);
                    // A fresh test start clears the previous outcome so a stale
                    // result is never read as this call's result.
                    test.reset();
                    test.mutate();
                  }}
                >
                  {test.isPending ? 'Testing…' : 'Test credential'}
                </Button>
              )}
              <Button
                type="button"
                variant="destructive"
                disabled={remove.isPending || !metadata.configured}
                onClick={() => setConfirmingRemove(true)}
              >
                Remove credential
              </Button>
            </div>
          </form>

          {notice && (
            <div data-testid="credential-save-notice" className="mt-2 text-[11.5px] text-foreground">
              {notice}
            </div>
          )}
          {error && (
            <div className="mt-2 text-[11.5px] text-destructive">{error}</div>
          )}

          {test.data && <TestOutcomeBlock outcome={test.data} />}
          {test.isError && (
            <div className="mt-2.5">
              <StateNotice
                kind="error"
                title={apiErrorMessage(test.error, 'The credential test could not be run.')}
              />
            </div>
          )}
        </>
      )}

      <ConfirmDialog
        open={confirmingRemove}
        title="Remove the Qoder runtime credential?"
        message={
          <>
            Future Qoder launches can no longer resolve the credential. Runs that already
            received it are ended through the normal cancellation path — removal alone does not
            revoke them.
          </>
        }
        danger
        onConfirm={() => {
          setConfirmingRemove(false);
          remove.mutate();
        }}
        onCancel={() => setConfirmingRemove(false)}
      />
    </Card>
  );
}

function TestOutcomeBlock({ outcome }: { outcome: CredentialTestOutcome }) {
  if (!outcome.tested) {
    return (
      <div className="mt-2.5">
        <StateNotice
          kind="error"
          title={outcome.reason ?? 'The credential test was refused; no model call was made.'}
        />
      </div>
    );
  }
  return (
    <div className="mt-2.5 space-y-1 text-xs leading-[18px]">
      <Badge
        variant="outline"
        className={`rounded-sm ${
          outcome.authenticated
            ? 'border-success/40! bg-success/10! text-success!'
            : 'border-destructive/40! bg-destructive/10! text-destructive!'
        }`}
      >
        {outcome.authenticated
          ? `Credential test passed — authenticated with model ${outcome.model ?? 'unknown'}`
          : 'Credential test failed — the provider rejected the credential'}
      </Badge>
      {outcome.detail && <div>{outcome.detail}</div>}
      <div>{usageLine(outcome)}</div>
      {outcome.costDisclosure && (
        <div className="mt-1.5 text-muted-foreground">{outcome.costDisclosure}</div>
      )}
    </div>
  );
}

export default RuntimeCredentialsCard;
