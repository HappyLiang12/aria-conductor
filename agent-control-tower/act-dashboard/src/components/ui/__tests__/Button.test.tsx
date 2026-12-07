import { it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Button } from '../button';

it('blocks duplicate activation while a real operation is pending', async () => {
  const click = vi.fn();
  const view = render(<Button busy busyLabel="Saving" onClick={click}>Save</Button>);
  const pending = screen.getByRole('button', { name: 'Saving' });
  expect(pending).toBeDisabled();
  expect(pending).toHaveAttribute('aria-busy', 'true');
  await userEvent.click(pending);
  expect(click).not.toHaveBeenCalled();
  view.rerender(<Button onClick={click}>Save</Button>);
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(click).toHaveBeenCalledTimes(1);
});
