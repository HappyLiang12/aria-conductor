import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CopyReferenceButton } from '../TechnicalReference';
import { runRef, UUID_PATTERN } from '../../utils/reference';

const UUID = '3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607';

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

describe('CopyReferenceButton', () => {
  it('copies the technical id while rendering only a human label', async () => {
    const writeText = stubClipboard();
    render(<CopyReferenceButton reference={runRef(UUID, 'Run finished')} />);

    const button = screen.getByRole('button', { name: /copy reference/i });
    expect(button).toHaveTextContent('Copy reference');
    expect(button.textContent ?? '').not.toMatch(UUID_PATTERN);
    expect(button.textContent ?? '').not.toMatch(/[0-9a-f]{8}/i);

    await userEvent.click(button);

    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0][0]).toContain(UUID);
  });

  it('confirms the copy in place without exposing the id', async () => {
    stubClipboard();
    render(<CopyReferenceButton reference={runRef(UUID)} />);

    await userEvent.click(screen.getByRole('button', { name: /copy reference/i }));

    const copied = await screen.findByRole('button', { name: /reference copied/i });
    expect(copied).toHaveTextContent('Copied');
    expect(copied.textContent ?? '').not.toMatch(UUID_PATTERN);
  });
});
