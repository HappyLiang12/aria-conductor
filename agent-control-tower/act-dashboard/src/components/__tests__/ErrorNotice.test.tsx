import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { ErrorNotice, RunErrorNotice } from '../ErrorNotice';

function LocationTracker({ paths }: { paths: string[] }) {
  const location = useLocation();
  paths.push(location.pathname);
  return null;
}

function renderNotice(presented: {
  text: string;
  rawText?: string;
  action?: { tab: 'llm' | 'runtime' | 'config'; label: string } | { path: string; label: string };
}) {
  const paths: string[] = [];
  render(
    <MemoryRouter initialEntries={['/runs']}>
      <LocationTracker paths={paths} />
      <ErrorNotice presented={presented} />
    </MemoryRouter>,
  );
  return paths;
}

describe('ErrorNotice', () => {
  it('renders the backend text and opens Configure on the action tab', async () => {
    const listener = vi.fn();
    window.addEventListener('act:open-configure', listener);

    renderNotice({
      text: 'Qoder runtime credential is not configured (qoder:operator).',
      action: { tab: 'llm', label: 'Open Configure → LLM Providers' },
    });

    expect(screen.getByRole('alert')).toHaveTextContent('Qoder runtime credential is not configured');
    await userEvent.click(screen.getByRole('button', { name: /LLM Providers/ }));

    expect(listener).toHaveBeenCalledTimes(1);
    expect((listener.mock.calls[0][0] as CustomEvent).detail).toEqual({ tab: 'llm' });
    window.removeEventListener('act:open-configure', listener);
  });

  it('navigates to Crew for a workspace action', async () => {
    const paths = renderNotice({
      text: 'Edit the agent\'s workspace settings in Crew.',
      action: { path: '/crew', label: 'Open Crew' },
    });

    await userEvent.click(screen.getByRole('button', { name: 'Open Crew' }));

    expect(paths[paths.length - 1]).toBe('/crew');
  });

  it('renders the failure on the token alert surface', () => {
    renderNotice({ text: 'The bridge stream ended.' });

    expect(screen.getByRole('alert')).toHaveAttribute('data-slot', 'alert');
  });

  it('offers Retry when the surface can re-run the failed read (CREW-F17)', async () => {
    const onRetry = vi.fn();
    render(
      <MemoryRouter>
        <ErrorNotice presented={{ text: 'The server could not complete this request.' }} onRetry={onRetry} />
      </MemoryRouter>,
    );

    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('keeps Retry and a configure action in one non-overlapping action slot', async () => {
    const onRetry = vi.fn();
    render(
      <MemoryRouter>
        <ErrorNotice
          presented={{
            text: 'The server could not complete this request.',
            action: { tab: 'llm', label: 'Open Configure → LLM Providers' },
          }}
          onRetry={onRetry}
        />
      </MemoryRouter>,
    );

    const alert = screen.getByRole('alert');
    // Both controls live in ONE action group: two sibling AlertActions are both
    // absolutely positioned top-right and would cover each other.
    const slots = alert.querySelectorAll('[data-slot="alert-action"]');
    expect(slots).toHaveLength(1);
    const slot = slots[0] as HTMLElement;
    expect(slot.className).toContain('flex');
    const retry = within(slot).getByRole('button', { name: 'Retry' });
    expect(within(slot).getByRole('button', { name: /LLM Providers/ })).toBeInTheDocument();
    // The wider two-button group reserves a matching right gutter at sm+ only;
    // below sm the actions flow inline and the gutter is dropped so the copy
    // keeps the narrow-screen width.
    expect(alert.className).toContain('sm:has-data-[slot=alert-action]:pr-72');
    expect(alert.className).not.toMatch(/(?:^|\s)has-data-\[slot=alert-action\]:pr-72/);
    expect(slot.className).toContain('max-sm:static');
    expect(slot.className).toContain('max-sm:mt-2');
    expect(slot.className).toContain('max-sm:justify-start');
    expect(slot.className).toContain('justify-start');
    expect(slot.className).toContain('sm:justify-end');

    await userEvent.click(retry);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('renders no action button when the failure names no fixable surface', () => {
    renderNotice({ text: 'The bridge stream ended.' });

    expect(screen.getByRole('alert')).toHaveTextContent('The bridge stream ended.');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('keeps the raw server text behind Copy error details after redaction', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const raw = 'Run 3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607 failed';
    try {
      renderNotice({ text: 'Run failed', rawText: raw });

      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent('Run failed');
      expect(alert.textContent ?? '').not.toMatch(/3f2a1b4c/);

      await userEvent.click(screen.getByRole('button', { name: /copy error details/i }));
      expect(writeText).toHaveBeenCalledWith(raw);
    } finally {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    }
  });
});

// T54 F3, against the T53 backend contract: a run that failed because the
// Qoder core rejected the saved credential carries `E_CREDENTIAL_REJECTED` at
// the front of its message. The run surfaces must read as a credential problem
// with a fix, not as an unactionable security/transport fault.
describe('RunErrorNotice credential rejection (T54 F3)', () => {
  const MESSAGE = 'E_CREDENTIAL_REJECTED: the core rejected the saved Qoder runtime credential at '
    + 'session/new (E_AUTH_REQUIRED) — a credential failure, not a transport failure; replace the '
    + 'saved credential at PUT /api/v1/cores/qoder/credential and re-dispatch the run. The runtime '
    + 'endpoint of run 961868f4 did not authenticate the run\'s control secret (no authenticated '
    + 'answer within PT30S); the runtime was terminated instead of being trusted on its executable '
    + 'name.';

  it('renders the remedy and the credential action beside the failure', async () => {
    const listener = vi.fn();
    window.addEventListener('act:open-configure', listener);

    render(<RunErrorNotice message={MESSAGE} />);

    const notice = screen.getByRole('alert');
    expect(notice).toHaveTextContent(/control secret/);
    expect(notice).toHaveTextContent(/Qoder runtime credential/);
    expect(notice).toHaveTextContent(/Qoder personal access token/i);
    await userEvent.click(screen.getByRole('button', { name: /LLM Providers/ }));
    expect((listener.mock.calls[0][0] as CustomEvent).detail).toEqual({ tab: 'llm' });
    window.removeEventListener('act:open-configure', listener);
  });

  // A transport failure recorded before the classification is a different
  // failure and must not be relabelled (evidence, not guesswork).
  it('does not add a credential remedy to an unclassified transport failure', () => {
    render(
      <RunErrorNotice
        message={'The runtime endpoint of run 961868f4 did not authenticate the run\'s control '
          + 'secret (last: ConnectException: null).'}
      />,
    );

    expect(screen.getByRole('alert')).not.toHaveTextContent(/Qoder personal access token/i);
    expect(screen.queryByTestId('error-remedy')).toBeNull();
  });

  it('leaves an unrelated run failure as the plain notice', () => {
    render(<RunErrorNotice message="relay dead" surface={null} />);

    expect(screen.getByRole('alert')).toHaveTextContent('relay dead');
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByTestId('error-remedy')).toBeNull();
  });
});
