import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  deleteLiveCredentials,
  getLiveCredentials,
  putLiveCredentials,
  LIVE_CREDENTIALS_QUERY_KEY,
  type LiveCredentialMetadata,
  type LiveCredentialSource,
} from '../api/liveCredentials';
import { apiErrorMessage } from '../api/operatorSession';
import { ConfirmDialog } from './ConfirmDialog';
import { StateNotice } from './StateNotice';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card } from './ui/card';
import { Field } from './ui/field';
import { Input } from './ui/input';
import { formatTimestamp } from '../utils/formatTime';

/**
 * The live bridge's DashScope credential (Phase 3.2) — the pair the Qwen live
 * session runs with: an API key and a workspace id, read from the saved pair,
 * the environment or the legacy 0600 file.
 *
 * Like `RuntimeCredentialsCard`, the card owns its display mask: the fixed
 * `MASKED_CREDENTIAL_DISPLAY` is painted, and neither `apiKeyMasked` nor
 * `workspaceMasked` (or anything else server-sent) is ever rendered into the
 * mask slot. The replace inputs are cleared on every save outcome and after a
 * removal, and the typed values are only ever sent to `PUT`.
 *
 * Only a `db` pair can be removed here; `env` and `file` are read-only sources
 * configured outside the dashboard, and the note states so instead of offering
 * a delete that would only fall through to the next source.
 */

/** Fixed display mask owned by the UI; no server-provided string is rendered here. */
export const MASKED_CREDENTIAL_DISPLAY = '••••••••';

const SOURCE_BADGES: Readonly<
  Record<LiveCredentialSource, { label: string; className: string }>
> = {
  db: {
    label: 'DB',
    className: 'border-success/40 bg-success/10 text-success',
  },
  env: {
    label: 'ENV',
    className: 'border-primary/40 bg-primary/10 text-primary',
  },
  file: {
    label: 'FILE',
    className: 'border-border bg-muted text-muted-foreground',
  },
  none: {
    label: 'Not configured',
    className: 'border-warning/40 bg-warning/10 text-warning',
  },
};

/** Why the source backs the pair; what Save and Remove actually change. */
function sourceNote(metadata: LiveCredentialMetadata): string | null {
  switch (metadata.source) {
    case 'env':
      return 'The environment pair (DASHSCOPE_API_KEY + DASHSCOPE_WORKSPACE) is in force. Saving here stores a database pair that takes precedence; removing it falls back to the environment.';
    case 'file':
      return 'The legacy credentials file is in force. Saving here stores a database pair that takes precedence; removing it falls back to the file.';
    default:
      return null;
  }
}

export function LiveCredentialsCard() {
  const queryClient = useQueryClient();
  const [apiKey, setApiKey] = useState('');
  const [workspace, setWorkspace] = useState('');
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const metadataQuery = useQuery({
    queryKey: LIVE_CREDENTIALS_QUERY_KEY,
    queryFn: getLiveCredentials,
  });

  const clearInputs = () => {
    setApiKey('');
    setWorkspace('');
  };

  const save = useMutation({
    mutationFn: putLiveCredentials,
    onSuccess: () => {
      setError(null);
      setNotice(
        `Live credentials stored — mask ${MASKED_CREDENTIAL_DISPLAY}. The next live session uses them.`,
      );
      clearInputs();
      void queryClient.invalidateQueries({ queryKey: LIVE_CREDENTIALS_QUERY_KEY });
    },
    onError: (err: unknown) => {
      setNotice(null);
      setError(apiErrorMessage(err, 'The live credentials could not be stored.'));
    },
    onSettled: clearInputs,
  });

  const remove = useMutation({
    mutationFn: deleteLiveCredentials,
    onSuccess: () => {
      setError(null);
      setNotice('Live credentials removed — the environment and file fallbacks answer again.');
      clearInputs();
      void queryClient.invalidateQueries({ queryKey: LIVE_CREDENTIALS_QUERY_KEY });
    },
    onError: (err: unknown) => {
      setNotice(null);
      setError(apiErrorMessage(err, 'The live credentials could not be removed.'));
    },
  });

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const key = apiKey.trim();
    const space = workspace.trim();
    if (!key || !space) {
      setError('Both an API key and a workspace are required.');
      return;
    }
    setNotice(null);
    setError(null);
    save.mutate({ apiKey: key, workspace: space });
  };

  const metadata = metadataQuery.data;
  const badge = metadata ? SOURCE_BADGES[metadata.source] : null;
  const note = metadata ? sourceNote(metadata) : null;

  return (
    <Card className="card mt-6 gap-3! p-4" data-testid="live-credentials-card">
      <h3 className="text-sm leading-[22px] font-semibold text-foreground">
        Live voice &amp; vision credentials
      </h3>
      <p className="text-sm leading-[22px] text-muted-foreground">
        The DashScope pair the Aria live session runs with. Reads are masked — neither the key
        nor the workspace is ever returned to the dashboard.
      </p>

      {metadataQuery.isLoading && (
        <div className="loading-spinner">
          <div className="spinner" />
          <span>Loading live credentials…</span>
        </div>
      )}

      {metadataQuery.isError && (
        <StateNotice
          kind="error"
          title={apiErrorMessage(metadataQuery.error, 'Failed to load the live credentials.')}
        />
      )}

      {metadata && (
        <>
          <div className="rf-meta mb-2.5 flex flex-wrap items-center gap-2">
            <Badge
              variant="outline"
              data-testid="live-credential-source"
              className={`rounded-sm px-2 py-0.5 text-xs leading-[18px] font-medium tracking-normal normal-case ${badge?.className ?? ''}`}
            >
              {badge?.label ?? 'Not configured'}
            </Badge>
            {metadata.configured ? (
              <>
                <span className="font-mono text-[13px] tracking-widest text-foreground">
                  {MASKED_CREDENTIAL_DISPLAY}
                </span>
                {metadata.updatedAt && (
                  <span className="text-xs leading-[18px] text-muted-foreground">
                    updated {formatTimestamp(metadata.updatedAt)}
                  </span>
                )}
              </>
            ) : (
              <span className="text-xs leading-[18px] text-muted-foreground">
                Live sessions fail until a DashScope pair is stored or supplied by the environment.
              </span>
            )}
          </div>

          {note && (
            <p className="mb-2.5 text-[11.5px] leading-[18px] text-muted-foreground">{note}</p>
          )}

          <form onSubmit={submit} className="flex flex-col gap-3">
            <Field id="live-api-key" label="API Key">
              {(control) => (
                <Input
                  {...control}
                  type="password"
                  autoComplete="off"
                  value={apiKey}
                  placeholder="Paste the DashScope API key"
                  onChange={(event) => setApiKey(event.target.value)}
                />
              )}
            </Field>
            <Field id="live-workspace" label="Workspace ID">
              {(control) => (
                <Input
                  {...control}
                  type="text"
                  autoComplete="off"
                  value={workspace}
                  placeholder="Paste the DashScope workspace id"
                  onChange={(event) => setWorkspace(event.target.value)}
                />
              )}
            </Field>
            <div className="actions flex flex-wrap gap-2">
              <Button type="submit" disabled={save.isPending}>
                {save.isPending ? 'Saving…' : 'Save credentials'}
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={remove.isPending || metadata.source !== 'db'}
                title={
                  metadata.source === 'db'
                    ? 'Remove the saved pair'
                    : 'Only a database-stored pair can be removed here'
                }
                onClick={() => setConfirmingRemove(true)}
              >
                Remove credentials
              </Button>
            </div>
          </form>

          {notice && (
            <div data-testid="live-credential-notice" className="mt-2 text-[11.5px] text-foreground">
              {notice}
            </div>
          )}
          {error && <div className="mt-2 text-[11.5px] text-destructive">{error}</div>}
        </>
      )}

      <ConfirmDialog
        open={confirmingRemove}
        title="Remove the live credentials?"
        message={
          <>
            The saved DashScope pair is deleted and the environment and file fallbacks answer
            again. An already-open live session keeps the credentials it started with.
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

export default LiveCredentialsCard;
