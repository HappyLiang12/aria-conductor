import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LiveCredentialsCard, MASKED_CREDENTIAL_DISPLAY } from '../LiveCredentialsCard';
import type { LiveCredentialMetadata } from '../../api/liveCredentials';

vi.mock('../../api/liveCredentials', () => ({
  getLiveCredentials: vi.fn(),
  putLiveCredentials: vi.fn(),
  deleteLiveCredentials: vi.fn(),
  LIVE_CREDENTIALS_QUERY_KEY: ['aria-live-credentials'],
}));

import {
  getLiveCredentials,
  putLiveCredentials,
  deleteLiveCredentials,
} from '../../api/liveCredentials';

const mockedGet = vi.mocked(getLiveCredentials);
const mockedPut = vi.mocked(putLiveCredentials);
const mockedDelete = vi.mocked(deleteLiveCredentials);

/**
 * One deliberate deviation from the backend contract: the masked fields carry
 * raw credential material. The card must still paint only its own fixed mask —
 * a server-provided string is never rendered.
 */
const CONFIGURED_DB: LiveCredentialMetadata = {
  configured: true,
  source: 'db',
  apiKeyMasked: 'sk-raw-fixture-value',
  workspaceMasked: 'ws-raw-fixture-value',
  updatedAt: '2026-12-13T09:00:00Z',
};

function metadata(source: LiveCredentialMetadata['source']): LiveCredentialMetadata {
  if (source === 'none') {
    return { configured: false, source, apiKeyMasked: null, workspaceMasked: null, updatedAt: null };
  }
  return { ...CONFIGURED_DB, source };
}

function ui() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <LiveCredentialsCard />
    </QueryClientProvider>,
  );
}

describe('LiveCredentialsCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedGet.mockResolvedValue(CONFIGURED_DB);
  });

  it('renders the fixed mask and never a server-sent mask value', async () => {
    ui();
    expect(await screen.findByText(MASKED_CREDENTIAL_DISPLAY)).toBeInTheDocument();
    expect(screen.getByTestId('live-credential-source')).toHaveTextContent('DB');
    expect(screen.queryByText('sk-raw-fixture-value')).not.toBeInTheDocument();
    expect(screen.queryByText('ws-raw-fixture-value')).not.toBeInTheDocument();
  });

  it.each([
    ['env', 'ENV'],
    ['file', 'FILE'],
  ] as const)('shows the %s source as a %s badge and blocks removal', async (source, label) => {
    mockedGet.mockResolvedValue(metadata(source));
    ui();
    expect(await screen.findByTestId('live-credential-source')).toHaveTextContent(label);
    expect(screen.getByRole('button', { name: 'Remove credentials' })).toBeDisabled();
  });

  it('shows Not configured when no source answers', async () => {
    mockedGet.mockResolvedValue(metadata('none'));
    ui();
    expect(await screen.findByTestId('live-credential-source')).toHaveTextContent('Not configured');
    expect(screen.getByRole('button', { name: 'Remove credentials' })).toBeDisabled();
  });

  it('saves a new key and workspace and clears both inputs', async () => {
    mockedPut.mockResolvedValue(CONFIGURED_DB);
    ui();
    await screen.findByText(MASKED_CREDENTIAL_DISPLAY);

    await userEvent.type(screen.getByLabelText('API Key'), 'sk-new-key');
    await userEvent.type(screen.getByLabelText('Workspace ID'), 'ws-new-space');
    await userEvent.click(screen.getByRole('button', { name: 'Save credentials' }));

    await waitFor(() => expect(mockedPut).toHaveBeenCalledTimes(1));
    expect(mockedPut.mock.calls[0][0]).toEqual({ apiKey: 'sk-new-key', workspace: 'ws-new-space' });
    await waitFor(() => expect(screen.getByLabelText('API Key')).toHaveValue(''));
    expect(screen.getByLabelText('Workspace ID')).toHaveValue('');
    expect(screen.queryByText('sk-new-key')).not.toBeInTheDocument();
    expect(await screen.findByTestId('live-credential-notice')).toHaveTextContent(/stored/i);
  });

  it('refuses a save missing one half without calling the API', async () => {
    ui();
    await screen.findByText(MASKED_CREDENTIAL_DISPLAY);
    await userEvent.type(screen.getByLabelText('API Key'), 'sk-only');
    await userEvent.click(screen.getByRole('button', { name: 'Save credentials' }));
    expect(await screen.findByText(/Both an API key and a workspace are required/i)).toBeInTheDocument();
    expect(mockedPut).not.toHaveBeenCalled();
  });

  it('removes a database pair only after the confirmation', async () => {
    mockedDelete.mockResolvedValue(undefined);
    ui();
    await screen.findByText(MASKED_CREDENTIAL_DISPLAY);

    await userEvent.click(screen.getByRole('button', { name: 'Remove credentials' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent('Remove the live credentials?');
    expect(mockedDelete).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(mockedDelete).toHaveBeenCalledTimes(1));
    expect(await screen.findByTestId('live-credential-notice')).toHaveTextContent(/removed/i);
  });
});
