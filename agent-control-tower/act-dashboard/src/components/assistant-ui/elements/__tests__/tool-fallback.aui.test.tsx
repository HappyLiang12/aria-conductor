import type { ComponentType } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

// The kit's duration hook and the approval state hook read the thread scope,
// which only exists inside a real assistant-ui thread. Standalone renders (this
// file) have no provider, so both are stubbed to a running, answering thread.
vi.mock('@assistant-ui/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@assistant-ui/react')>();
  return {
    ...actual,
    useToolCallElapsed: () => undefined,
    useAuiState: (selector: (state: unknown) => unknown) =>
      selector({
        thread: { voice: undefined, capabilities: { answerToolCall: true } },
      }),
  };
});

import {
  summarizeToolResult,
  ToolFallback,
  type ToolFallbackProps,
} from '../tool-fallback.aui';

const Tool = ToolFallback as unknown as ComponentType<ToolFallbackProps>;

const TOOL_NAME = 'mcp__aria-conductor__recall_memory';
const ARGS_TEXT = '{"text":"PR-145 synthetic marker codename","focusRef":"qa-pr145"}';

function renderTool(overrides: Partial<ToolFallbackProps> = {}) {
  return render(
    <Tool
      type="tool-call"
      toolCallId="call-1"
      toolName={TOOL_NAME}
      args={{ text: 'PR-145 synthetic marker codename', focusRef: 'qa-pr145' }}
      argsText={ARGS_TEXT}
      status={{ type: 'complete' }}
      {...overrides}
    />,
  );
}

describe('ToolFallback compact card (M3)', () => {
  it('names the tool and gives a one-line result summary while collapsed', () => {
    renderTool({ result: { ok: true, data: ['entity-1', 'entity-2', 'entity-3'] } });

    expect(screen.getByText(TOOL_NAME)).toBeInTheDocument();
    expect(screen.getByText(/3 items/)).toBeInTheDocument();
    // The raw payload and the inputSchema-shaped arguments stay out of the
    // transcript until the operator asks for them.
    expect(screen.queryByText(/PR-145 synthetic marker codename/)).not.toBeInTheDocument();
    expect(screen.queryByText(/focusRef/)).not.toBeInTheDocument();
  });

  it('keeps the raw arguments collapsed behind Details after the card is expanded', () => {
    renderTool({ result: { ok: true, data: [] } });

    fireEvent.click(screen.getByRole('button', { name: /Used tool/ }));

    expect(screen.queryByText(/PR-145 synthetic marker codename/)).not.toBeInTheDocument();
    const details = screen.getByRole('button', { name: /Arguments/ });
    expect(details).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(details);

    expect(details).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(ARGS_TEXT)).toBeInTheDocument();

    // The successful result JSON is behind its own explicit expansion.
    expect(screen.queryByText(/\"data\"/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Result/ }));
    expect(screen.getByText(/"data": \[\]/)).toBeInTheDocument();
  });

  it('opens an ask so its controls are visible while the call payload stays collapsed', () => {
    renderTool({
      status: { type: 'requires-action', reason: 'interrupt' },
      approval: {
        id: 'approval-1',
        prompt: 'Allow recall_memory to run?',
        options: [{ id: 'allow-once', kind: 'allow-once', label: 'Allow' }],
      },
    });

    expect(screen.getByRole('button', { name: /Waiting on tool/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(screen.getByText('Allow recall_memory to run?')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument();
    // The request payload is not spilled into the transcript with the ask.
    expect(screen.queryByText(/PR-145 synthetic marker codename/)).not.toBeInTheDocument();
  });

  it.each([
    [{ ok: true, data: [] }, '0 items'],
    [{ ok: true, data: [1, 2] }, '2 items'],
    [{ ok: false, error: 'vault unavailable' }, 'failed: vault unavailable'],
    ['plain text result', 'plain text result'],
    [undefined, null],
  ])('summarizes %j as %j', (result, expected) => {
    expect(summarizeToolResult(result)).toBe(expected);
  });

  it('bounds the summary to one line', () => {
    const long = 'x'.repeat(400);
    const summary = summarizeToolResult(long);

    expect(summary).not.toBeNull();
    expect(summary!.length).toBeLessThanOrEqual(80);
    expect(summary!.endsWith('…')).toBe(true);
  });
});
