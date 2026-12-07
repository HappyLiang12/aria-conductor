import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ChoiceControl } from '../choice-control';

describe('ChoiceControl', () => {
  it('keeps the native checkbox label, Space and disabled semantics', async () => {
    const user = userEvent.setup();
    render(
      <>
        <label htmlFor="notify">
          <ChoiceControl id="notify" type="checkbox" name="notify" /> Notify me
        </label>
        <label htmlFor="archived">
          <ChoiceControl id="archived" type="checkbox" name="archived" disabled /> Archived
        </label>
      </>,
    );

    const checkbox = screen.getByRole('checkbox', { name: 'Notify me' });
    expect(checkbox).not.toBeChecked();
    await user.click(screen.getByText('Notify me'));
    expect(checkbox).toBeChecked();

    checkbox.focus();
    await user.keyboard('[Space]');
    expect(checkbox).not.toBeChecked();

    const disabled = screen.getByRole('checkbox', { name: 'Archived' });
    expect(disabled).toBeDisabled();
    await user.click(screen.getByText('Archived'));
    expect(disabled).not.toBeChecked();
  });

  it('keeps native radio arrow selection, forwarding name and value', async () => {
    const user = userEvent.setup();
    render(
      <fieldset>
        <legend>Runtime</legend>
        <label>
          <ChoiceControl type="radio" name="runtime" value="opencode" defaultChecked /> OpenCode
        </label>
        <label>
          <ChoiceControl type="radio" name="runtime" value="qoder" /> Qoder
        </label>
        <label>
          <ChoiceControl type="radio" name="runtime" value="locked" disabled /> Locked
        </label>
      </fieldset>,
    );

    const opencode = screen.getByRole('radio', { name: 'OpenCode' });
    const qoder = screen.getByRole('radio', { name: 'Qoder' });
    const locked = screen.getByRole('radio', { name: 'Locked' });
    expect(opencode).toBeChecked();
    expect(qoder).toHaveAttribute('name', 'runtime');
    expect(qoder).toHaveAttribute('value', 'qoder');

    opencode.focus();
    await user.keyboard('[ArrowDown]');
    expect(qoder).toBeChecked();
    expect(opencode).not.toBeChecked();

    await user.keyboard('[ArrowDown]');
    expect(locked).not.toBeChecked();
    expect(opencode).toBeChecked();
  });
});
