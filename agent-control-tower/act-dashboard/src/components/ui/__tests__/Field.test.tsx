import { it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Field } from '../field';
import { Input } from '../input';
import { Select } from '../select';

it('associates a field error without losing the readable value', () => {
  render(
    <Field label="Agent name" error="Choose a name your team can recognise.">
      {props => <Input {...props} value="Research" readOnly />}
    </Field>,
  );
  const input = screen.getByRole('textbox', { name: 'Agent name' });
  expect(input).toHaveValue('Research');
  expect(input).toHaveAttribute('readonly');
  expect(input).toHaveAttribute('aria-invalid', 'true');
  expect(input).toHaveAccessibleDescription('Choose a name your team can recognise.');
});

it('replaces the helper copy with the error and keeps a supplied id', () => {
  const { rerender } = render(
    <Field id="agent-name" label="Agent name" description="Shown on the overview.">
      {props => <Input {...props} defaultValue="Research" />}
    </Field>,
  );
  const input = screen.getByRole('textbox', { name: 'Agent name' });
  expect(input).toHaveAttribute('id', 'agent-name');
  expect(input).not.toHaveAttribute('aria-invalid');
  expect(input).toHaveAccessibleDescription('Shown on the overview.');

  rerender(
    <Field
      id="agent-name"
      label="Agent name"
      description="Shown on the overview."
      error="Name is already taken."
    >
      {props => <Input {...props} defaultValue="Research" />}
    </Field>,
  );
  expect(screen.queryByText('Shown on the overview.')).not.toBeInTheDocument();
  expect(screen.getByText('Name is already taken.')).toBeInTheDocument();
  expect(input).toHaveAccessibleDescription('Name is already taken.');
});

it('keeps the native required and constrained control semantics', () => {
  render(
    <Field label="Port" description="Use the port the backend exposes.">
      {props => <Input {...props} type="number" min={1} max={65535} required />}
    </Field>,
  );
  const input = screen.getByRole('spinbutton', { name: 'Port' });
  expect(input).toBeRequired();
  expect(input).toHaveAttribute('min', '1');
  expect(input).toHaveAttribute('max', '65535');
  expect(input).toHaveAccessibleDescription('Use the port the backend exposes.');
});

it('keeps native password and URL input types', () => {
  render(
    <>
      <Field label="API key">{props => <Input {...props} type="password" required />}</Field>
      <Field label="Endpoint">{props => <Input {...props} type="url" />}</Field>
    </>,
  );
  const secret = screen.getByLabelText('API key');
  expect(secret).toHaveAttribute('type', 'password');
  expect(secret).toBeRequired();
  const endpoint = screen.getByLabelText('Endpoint');
  expect(endpoint).toHaveAttribute('type', 'url');
});

it('associates a native select without a custom combobox', () => {
  render(
    <Field label="Default core" description="New agents use this core.">
      {props => (
        <Select {...props} defaultValue="opencode">
          <option value="opencode">OpenCode</option>
          <option value="qoder" disabled>Qoder</option>
        </Select>
      )}
    </Field>,
  );
  const select = screen.getByRole('combobox', { name: 'Default core' });
  expect(select).toHaveValue('opencode');
  expect(select).toHaveAccessibleDescription('New agents use this core.');
  expect(screen.getByRole('option', { name: 'Qoder' })).toBeDisabled();
});
