import client from './client';

/**
 * The live bridge's DashScope credentials (Phase 3.1), at
 * `GET/PUT/DELETE /api/v1/aria/live/credentials`.
 *
 * Every read answers masked metadata and the source in force — the saved pair
 * (`db`), the environment (`env`), the legacy 0600 file (`file`) or `none`. A
 * key and a workspace never cross this surface: the card renders its own fixed
 * mask rather than painting a server-provided string.
 */
export const LIVE_CREDENTIALS_PATH = '/api/v1/aria/live/credentials';
export const LIVE_CREDENTIALS_QUERY_KEY = ['aria-live-credentials'];

export type LiveCredentialSource = 'db' | 'env' | 'file' | 'none';

export interface LiveCredentialMetadata {
  configured: boolean;
  source: LiveCredentialSource;
  apiKeyMasked: string | null;
  workspaceMasked: string | null;
  updatedAt: string | null;
}

export interface LiveCredentialInput {
  apiKey: string;
  workspace: string;
}

/** Masked credentials plus where they came from; never a raw value. */
export async function getLiveCredentials(): Promise<LiveCredentialMetadata> {
  const { data } = await client.get<LiveCredentialMetadata>(LIVE_CREDENTIALS_PATH);
  return data;
}

/** Saves the pair to the database; the values are never echoed back. */
export async function putLiveCredentials(input: LiveCredentialInput): Promise<LiveCredentialMetadata> {
  const { data } = await client.put<LiveCredentialMetadata>(LIVE_CREDENTIALS_PATH, {
    apiKey: input.apiKey.trim(),
    workspace: input.workspace.trim(),
  });
  return data;
}

/** Removes the saved pair so the environment and file fallbacks answer again (204). */
export async function deleteLiveCredentials(): Promise<void> {
  await client.delete(LIVE_CREDENTIALS_PATH);
}
