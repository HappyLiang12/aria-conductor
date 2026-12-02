import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  NativePermissionFacts,
  nativePermissionOf,
  nativePermissionSummary,
} from '../NativePermissionAsk';
import type { Approval } from '../../types';

const REQUEST_ID = '3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607';
const SESSION_ID = '7c1d2e3f-4a5b-6c7d-8e9f-0a1b2c3d4e5f';

function nativeAsk(over: Partial<Approval> = {}): Approval {
  return {
    id: 'a-native',
    runId: 'run-abc',
    status: 'PENDING',
    reason: `Native permission request ${REQUEST_ID} from session ${SESSION_ID} for tool write_file (NATIVE_TOOL)`,
    requestedAt: '2026-09-22T11:55:00Z',
    expiresAt: '2026-09-22T12:05:00Z',
    riskTier: 'WRITE_LOCAL',
    askType: 'APPROVAL',
    ...over,
  } as Approval;
}

function stubClipboard() {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
  return writeText;
}

afterEach(() => {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
});

describe('NativePermissionFacts', () => {
  it('renders the request id through Copy request, never as visible copy', async () => {
    const writeText = stubClipboard();
    const ask = nativeAsk();
    const permission = nativePermissionOf(ask);
    expect(permission).not.toBeNull();

    render(<NativePermissionFacts ask={ask} permission={permission!} />);

    expect(screen.queryByText(new RegExp(`request ${REQUEST_ID}`))).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain(REQUEST_ID);
    expect(document.body.textContent).not.toContain(SESSION_ID);
    expect(document.body.textContent).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/i);

    await userEvent.click(screen.getByRole('button', { name: 'Copy request for permission request' }));
    expect(writeText).toHaveBeenCalledWith(
      JSON.stringify({ kind: 'decision', id: REQUEST_ID }),
    );
  });

  it('summarizes a native ask with its tool and target kind, not its correlation', () => {
    const permission = nativePermissionOf(nativeAsk())!;
    const summary = nativePermissionSummary(permission);

    expect(summary).toBe('The tool write_file needs your permission before it runs');
    expect(summary).not.toContain(REQUEST_ID);
    expect(nativePermissionSummary({ ...permission, kind: 'PLATFORM_MCP' }))
      .toBe('The platform MCP tool write_file needs your permission before it runs');
  });
});
