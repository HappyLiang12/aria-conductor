import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { WebLiveBar } from '../WebLiveBar';
import type { UseAriaLiveResult } from '../../../hooks/useAriaLive';

vi.mock('../../../hooks/useAriaLive', () => ({
  useAriaLive: vi.fn(),
}));

import { useAriaLive } from '../../../hooks/useAriaLive';

const mockedUseAriaLive = vi.mocked(useAriaLive);

function liveState(overrides: Partial<UseAriaLiveResult> = {}): UseAriaLiveResult {
  return {
    status: 'idle',
    error: null,
    micOn: false,
    videoSource: 'none',
    stream: null,
    transcript: [],
    arPrimitives: [],
    secureContextSupported: true,
    connect: vi.fn(),
    disconnect: vi.fn(),
    toggleMic: vi.fn().mockResolvedValue(undefined),
    startCamera: vi.fn().mockResolvedValue(undefined),
    startScreenShare: vi.fn().mockResolvedValue(undefined),
    stopVideo: vi.fn(),
    sendFrame: vi.fn().mockReturnValue(false),
    interrupt: vi.fn(),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockedUseAriaLive.mockReturnValue(liveState());
});

describe('WebLiveBar chatBusy gating', () => {
  it('disables Go live while a text turn is running and explains why', () => {
    render(
      <WebLiveBar conversationId="c1" approvalMode="AUTO" chatBusy />,
    );

    const goLive = screen.getByRole('button', { name: 'Go live' });
    expect(goLive).toBeDisabled();
    expect(goLive).toHaveAttribute(
      'title',
      'Finish or stop the current reply before starting Live',
    );
  });

  it('leaves Go live enabled when no turn is running', () => {
    render(<WebLiveBar conversationId="c1" approvalMode="AUTO" />);

    const goLive = screen.getByRole('button', { name: 'Go live' });
    expect(goLive).toBeEnabled();
    expect(goLive).not.toHaveAttribute('title');
  });

  it('still gates Go live after a live error while the turn is running', () => {
    mockedUseAriaLive.mockReturnValue(liveState({ status: 'error', error: 'bridge down' }));
    render(<WebLiveBar conversationId="c1" approvalMode="AUTO" chatBusy />);

    expect(screen.getByRole('button', { name: 'Go live' })).toBeDisabled();
  });

  it('replaces Go live with Hang up once live is ready', () => {
    mockedUseAriaLive.mockReturnValue(liveState({ status: 'ready' }));
    render(<WebLiveBar conversationId="c1" approvalMode="AUTO" chatBusy />);

    expect(screen.queryByRole('button', { name: 'Go live' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hang up' })).toBeEnabled();
  });
});
