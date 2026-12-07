import { it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '../tabs';

function TabsHarness() {
  const [value, setValue] = useState('details');
  return (
    <Tabs value={value} onValueChange={next => setValue(String(next))}>
      <TabsList>
        <TabsTrigger value="details">Details</TabsTrigger>
        <TabsTrigger value="history">History</TabsTrigger>
        <TabsTrigger value="locked" disabled>Locked</TabsTrigger>
      </TabsList>
      <TabsContent value="details">Details panel</TabsContent>
      <TabsContent value="history">History panel</TabsContent>
    </Tabs>
  );
}

it('keeps controlled selection and native tab keyboard behaviour', async () => {
  const user = userEvent.setup();
  render(<TabsHarness />);
  const details = screen.getByRole('tab', { name: 'Details' });
  const history = screen.getByRole('tab', { name: 'History' });
  await user.click(history);
  expect(history).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByText('History panel')).toBeVisible();
  await user.click(details);
  expect(details).toHaveAttribute('aria-selected', 'true');
  const locked = screen.getByRole('tab', { name: 'Locked' });
  expect(locked).toHaveAttribute('aria-disabled', 'true');
  expect(locked).toHaveAttribute('aria-selected', 'false');
});

it('reports controlled changes through onValueChange only', async () => {
  const user = userEvent.setup();
  const changes: string[] = [];
  function Harness() {
    const [value, setValue] = useState('details');
    return (
      <Tabs
        value={value}
        onValueChange={next => {
          changes.push(String(next));
          setValue(String(next));
        }}
      >
        <TabsList>
          <TabsTrigger value="details">Details</TabsTrigger>
          <TabsTrigger value="history">History</TabsTrigger>
        </TabsList>
        <TabsContent value="details">Details panel</TabsContent>
        <TabsContent value="history">History panel</TabsContent>
      </Tabs>
    );
  }

  render(<Harness />);
  await user.click(screen.getByRole('tab', { name: 'History' }));
  expect(changes).toEqual(['history']);
  expect(screen.getByRole('tab', { name: 'History' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
});

it('unmounts inactive panels by default', async () => {
  const user = userEvent.setup();
  render(
    <Tabs defaultValue="details">
      <TabsList>
        <TabsTrigger value="details">Details</TabsTrigger>
        <TabsTrigger value="history">History</TabsTrigger>
      </TabsList>
      <TabsContent value="details">Details panel</TabsContent>
      <TabsContent value="history">History panel</TabsContent>
    </Tabs>,
  );

  expect(screen.getByText('Details panel')).toBeVisible();
  expect(screen.queryByText('History panel')).not.toBeInTheDocument();
  await user.click(screen.getByRole('tab', { name: 'History' }));
  expect(screen.getByText('History panel')).toBeVisible();
  expect(screen.queryByText('Details panel')).not.toBeInTheDocument();
});

it('keeps an inactive panel mounted and hidden only when the consumer asks', async () => {
  const user = userEvent.setup();
  render(
    <Tabs defaultValue="details">
      <TabsList>
        <TabsTrigger value="details">Details</TabsTrigger>
        <TabsTrigger value="history">History</TabsTrigger>
      </TabsList>
      <TabsContent value="details">Details panel</TabsContent>
      <TabsContent value="history" keepMounted>History panel</TabsContent>
    </Tabs>,
  );

  const mounted = screen.getByText('History panel');
  expect(mounted).toBeInTheDocument();
  expect(mounted).not.toBeVisible();
  await user.click(screen.getByRole('tab', { name: 'History' }));
  expect(screen.getByText('History panel')).toBeVisible();
});

it('keeps roving tabindex and horizontal keyboard navigation', async () => {
  const user = userEvent.setup();
  render(<TabsHarness />);
  const details = screen.getByRole('tab', { name: 'Details' });
  const history = screen.getByRole('tab', { name: 'History' });
  const locked = screen.getByRole('tab', { name: 'Locked' });

  expect(details).toHaveAttribute('tabindex', '0');
  expect(history).toHaveAttribute('tabindex', '-1');
  expect(locked).toHaveAttribute('tabindex', '-1');

  details.focus();
  await user.keyboard('[ArrowRight]');
  expect(history).toHaveFocus();
  expect(history).toHaveAttribute('aria-selected', 'false');
  await user.click(history);
  expect(history).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByText('History panel')).toBeVisible();

  await user.keyboard('[Home]');
  expect(details).toHaveFocus();
  expect(details).toHaveAttribute('aria-selected', 'false');
  // Base UI moves the roving highlight to the last tab, disabled or not, and
  // keeps it unselected; activation stays blocked by aria-disabled.
  await user.keyboard('[End]');
  expect(locked).toHaveFocus();
  expect(locked).toHaveAttribute('aria-disabled', 'true');
  expect(locked).toHaveAttribute('aria-selected', 'false');
});

it('follows the orientation prop for keyboard navigation', async () => {
  const user = userEvent.setup();
  render(
    <Tabs defaultValue="details" orientation="vertical">
      <TabsList>
        <TabsTrigger value="details">Details</TabsTrigger>
        <TabsTrigger value="history">History</TabsTrigger>
      </TabsList>
      <TabsContent value="details">Details panel</TabsContent>
      <TabsContent value="history">History panel</TabsContent>
    </Tabs>,
  );

  const details = screen.getByRole('tab', { name: 'Details' });
  const history = screen.getByRole('tab', { name: 'History' });
  details.focus();
  await user.keyboard('[ArrowDown]');
  expect(history).toHaveFocus();
  await user.keyboard('[ArrowUp]');
  expect(details).toHaveFocus();
});
