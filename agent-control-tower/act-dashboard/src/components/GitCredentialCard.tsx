import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import {
  GIT_PACK_CREDENTIAL_KEY,
  GIT_PACK_ID,
  storePackCredential,
  type PackCredentialStoreResult,
} from '../api/packCredentials';
import { apiErrorMessage } from '../api/operatorSession';
import { Button } from './ui/button';
import { Card } from './ui/card';
import { Field } from './ui/field';
import { Input } from './ui/input';

/**
 * F8 (SDD hardening): editor for the git pack credential (`pack-git-0001`).
 *
 * The workflow git handoff resolves its token from this pack, but the Configure
 * surface had no editor — the operator had to curl the store endpoint. The card
 * mirrors RuntimeCredentialsCard: a masked input, a single write, the typed
 * value cleared whatever the outcome, and the stored secret never rendered.
 *
 * Two honest limits are stated instead of papered over:
 * - the endpoint has no read route (GET answers 405), so the card cannot show
 *   whether a credential is stored — saving replaces it;
 * - the backend resolves the token per git operation, so a store takes effect
 *   on the next operation and answers `restartRequired: false`. The restart
 *   wording is kept only for an older backend that omits the field.
 */

export interface GitCredentialStoreOutcome {
  result: PackCredentialStoreResult;
  /** True while the running backend still resolves the token only at startup. */
  restartRequired: boolean;
}

export const GIT_CREDENTIAL_STORED_RESTART =
  'Credential stored. The git token is resolved once at backend startup, so restart the backend '
  + 'before the next workflow run uses it.';

export const GIT_CREDENTIAL_STORED_IMMEDIATE =
  'Credential stored — new workflow runs resolve it without a restart.';

export function restartRequiredOf(result: PackCredentialStoreResult): boolean {
  // Only an explicit false lifts the restart requirement: an older backend
  // omits the field and still resolves the token in an eager bean.
  return result.restartRequired !== false;
}

export function GitCredentialCard() {
  const [secret, setSecret] = useState('');
  const [outcome, setOutcome] = useState<GitCredentialStoreOutcome | null>(null);
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: (value: string) =>
      storePackCredential(GIT_PACK_ID, { key: GIT_PACK_CREDENTIAL_KEY, value }),
    onSuccess: (result) => {
      setError(null);
      setOutcome({ result, restartRequired: restartRequiredOf(result) });
    },
    onError: (err: unknown) => {
      setOutcome(null);
      setError(apiErrorMessage(err, 'The git credential could not be stored.'));
    },
    onSettled: () => {
      // The typed secret never outlives the request, whatever the outcome.
      setSecret('');
    },
  });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const value = secret.trim();
    if (!value) {
      setError('A git credential value is required');
      return;
    }
    setError(null);
    setOutcome(null);
    save.mutate(value);
  };

  return (
    <Card
      className="mt-6 gap-3! p-4"
      data-testid="git-credential-card"
    >
      <h3 className="text-sm leading-[22px] font-semibold text-foreground">Git pack credential</h3>
      <p className="text-sm leading-[22px] text-muted-foreground">
        The workflow git handoff resolves its token from <code className="rounded bg-muted px-1 py-0.5 text-xs text-foreground">{GIT_PACK_ID}</code> as{' '}
        <code className="rounded bg-muted px-1 py-0.5 text-xs text-foreground">{GIT_PACK_CREDENTIAL_KEY}</code>. The value is stored by the backend and never
        returned to the dashboard.
      </p>
      <p className="text-xs leading-[18px] text-muted-foreground">
        The pack credential endpoint has no read route, so this editor cannot show whether one is
        stored — saving replaces the stored value.
      </p>

      <form onSubmit={submit}>
        <Field id="git-credential-value" label="Git credential (GITHUB_TOKEN)">
          {(control) => (
            <Input
              {...control}
              type="password"
              autoComplete="off"
              value={secret}
              placeholder="Paste a GitHub token with repo access"
              onChange={(e) => setSecret(e.target.value)}
            />
          )}
        </Field>
        <div className="actions mt-2.5 flex flex-wrap gap-2">
          <Button type="submit" size="sm" disabled={save.isPending}>
            {save.isPending ? 'Storing…' : 'Save git credential'}
          </Button>
        </div>
      </form>

      {outcome && (
        <div
          role="status"
          className="mt-2 text-xs leading-[18px] text-foreground"
          data-testid="git-credential-outcome"
        >
          <div>{outcome.restartRequired ? GIT_CREDENTIAL_STORED_RESTART : GIT_CREDENTIAL_STORED_IMMEDIATE}</div>
          {outcome.result.key && !outcome.restartRequired && (
            <div className="text-muted-foreground">Stored key: {outcome.result.key}</div>
          )}
        </div>
      )}
      {error && (
        <div role="alert" className="mt-2 text-xs leading-[18px] text-destructive">
          {error}
        </div>
      )}
    </Card>
  );
}

export default GitCredentialCard;
