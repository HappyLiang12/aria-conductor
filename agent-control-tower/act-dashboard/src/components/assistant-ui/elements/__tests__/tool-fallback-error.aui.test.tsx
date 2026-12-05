import type { ComponentType } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

// Standalone renders carry no message-part scope; see tool-fallback.aui.test.tsx.
vi.mock('@assistant-ui/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@assistant-ui/react')>();
  return { ...actual, useToolCallElapsed: () => undefined };
});

import {
  describeToolFailure,
  ToolFallback,
  type ToolFallbackProps,
} from '../tool-fallback.aui';

const Tool = ToolFallback as unknown as ComponentType<ToolFallbackProps>;

const TOOL_NAME = 'mcp__aria-conductor__list_runs';
const ACP_DENIAL = 'Error: Permission denied by the ACP client.';

function renderTool(overrides: Partial<ToolFallbackProps> = {}) {
  const view = render(
    <Tool
      type="tool-call"
      toolCallId="call-1"
      toolName={TOOL_NAME}
      args={{}}
      argsText={'{"status":"RUNNING"}'}
      status={{ type: 'complete' }}
      {...overrides}
    />,
  );
  return view;
}

const failureToolLine = (container: HTMLElement) =>
  container.querySelector('[data-slot="tool-fallback-error-tool"]');

describe('ToolFallback failure surface (M6)', () => {
  it('names the tool and gives recovery steps for an ACP permission denial', () => {
    const copy = describeToolFailure(TOOL_NAME, ACP_DENIAL);

    expect(copy.kind).toBe('permission');
    expect(copy.title).toBe('Permission denied by the ACP client');
    expect(copy.hint).toContain(TOOL_NAME);
    expect(copy.hint).toMatch(/approve/i);
    expect(copy.hint).toMatch(/retry/i);
    expect(copy.hint).toMatch(/open the run/i);
    expect(copy.raw).toContain(ACP_DENIAL);
  });

  it('does not leave the refusal as a bare sentence in the transcript', () => {
    const { container } = renderTool({ isError: true, result: ACP_DENIAL });

    // Collapsed, the trigger already states what went wrong...
    const trigger = screen.getByRole('button', { name: /Failed tool/ });
    expect(trigger).toHaveTextContent(/permission denied by the ACP client/i);

    fireEvent.click(trigger);

    // ...and the expanded card names the tool and the way out.
    expect(screen.getByText('Permission denied by the ACP client')).toBeInTheDocument();
    expect(failureToolLine(container)).toHaveTextContent(TOOL_NAME);
    expect(screen.getByText(/open the run/i)).toBeInTheDocument();
  });

  it('keeps the raw error behind an explicit expansion', () => {
    renderTool({ isError: true, result: ACP_DENIAL });
    fireEvent.click(screen.getByRole('button', { name: /Failed tool/ }));

    expect(screen.queryByText(ACP_DENIAL)).not.toBeInTheDocument();
    const raw = screen.getByRole('button', { name: /Raw error/ });
    expect(raw).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(raw);

    expect(raw).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(ACP_DENIAL)).toBeInTheDocument();
  });

  it('derives a timeout recovery instead of repeating the raw text', () => {
    const copy = describeToolFailure(TOOL_NAME, 'Error: tool timed out after 120s');

    expect(copy.kind).toBe('timeout');
    expect(copy.title).toBe('Tool timed out');
    expect(copy.hint).toMatch(/retry/i);
  });

  it('falls back to a generic retry/open-run hint for an unclassified failure', () => {
    const copy = describeToolFailure(TOOL_NAME, 'Error: unexpected end of stream');

    expect(copy.kind).toBe('failed');
    expect(copy.title).toBe('Tool failed');
    expect(copy.hint).toMatch(/retry/i);
    expect(copy.hint).toMatch(/open the run/i);
  });

  it('surfaces an incomplete status error with the same recovery copy', () => {
    const { container } = renderTool({
      status: { type: 'incomplete', reason: 'error', error: ACP_DENIAL },
    });

    fireEvent.click(screen.getByRole('button', { name: /Failed tool/ }));

    expect(screen.getByText('Permission denied by the ACP client')).toBeInTheDocument();
    expect(failureToolLine(container)).toHaveTextContent(TOOL_NAME);
  });
});
