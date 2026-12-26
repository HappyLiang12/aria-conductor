import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { streamMessage } from '../../../api/aria';
import { ApprovalModeBadge } from '../ApprovalModeBadge';
import { ApprovalModeControl } from '../ApprovalModeControl';

const radio = (name: RegExp) => screen.getByRole('radio', { name });

describe('ApprovalModeControl', () => {
  it('defaults to AUTO and exposes all three modes', () => {
    render(<ApprovalModeControl value="AUTO" onChange={vi.fn()} onFullRequest={vi.fn()} />);
    expect(radio(/auto/i)).toBeChecked();
    expect(radio(/ask/i)).toBeInTheDocument();
    expect(radio(/full/i)).toBeInTheDocument();
  });

  it('resolves an absent value to ASK (stored NULL semantics)', () => {
    const { rerender } = render(<ApprovalModeControl onChange={vi.fn()} onFullRequest={vi.fn()} />);
    expect(radio(/ask/i)).toBeChecked();
    rerender(<ApprovalModeControl value={null} onChange={vi.fn()} onFullRequest={vi.fn()} />);
    expect(radio(/ask/i)).toBeChecked();
  });

  it('does not switch to FULL until confirmation', async () => {
    const onChange = vi.fn();
    const onFull = vi.fn();
    render(<ApprovalModeControl value="AUTO" onChange={onChange} onFullRequest={onFull} />);
    await userEvent.click(radio(/full/i));
    expect(onChange).not.toHaveBeenCalled();
    expect(onFull).toHaveBeenCalled();
  });

  it('switches to ASK directly', async () => {
    const onChange = vi.fn();
    const onFull = vi.fn();
    render(<ApprovalModeControl value="AUTO" onChange={onChange} onFullRequest={onFull} />);
    await userEvent.click(radio(/ask/i));
    expect(onChange).toHaveBeenCalledWith('ASK');
    expect(onFull).not.toHaveBeenCalled();
  });

  it('reflects a parent-confirmed FULL value', () => {
    render(<ApprovalModeControl value="FULL" onChange={vi.fn()} onFullRequest={vi.fn()} />);
    expect(radio(/full/i)).toBeChecked();
    expect(radio(/auto/i)).not.toBeChecked();
  });

  it('groups the three modes as one labelled radiogroup', () => {
    render(<ApprovalModeControl value="AUTO" onChange={vi.fn()} onFullRequest={vi.fn()} />);
    expect(screen.getByRole('radiogroup', { name: /approval mode/i })).toBeInTheDocument();
  });

  it('describes FULL as keeping the human checkpoints, not plan/finalize phases', () => {
    // The dashboard's checkpoints are clarification/question/review asks; the
    // legacy "plan and finalize" wording promised gates this surface never had.
    render(<ApprovalModeControl value="AUTO" onChange={vi.fn()} onFullRequest={vi.fn()} />);
    const hint = radio(/full/i).getAttribute('title') ?? '';
    expect(hint).toContain('clarification');
    expect(hint).toContain('question');
    expect(hint).toContain('review');
    expect(hint).not.toContain('plan and finalize');
  });

  it('moves roving focus with arrow keys without selecting or requesting FULL', async () => {
    const onChange = vi.fn();
    const onFull = vi.fn();
    render(<ApprovalModeControl value="AUTO" onChange={onChange} onFullRequest={onFull} />);

    radio(/auto/i).focus();
    await userEvent.keyboard('{ArrowRight}');

    expect(radio(/full/i)).toHaveFocus();
    expect(radio(/full/i)).not.toBeChecked();
    expect(radio(/auto/i)).toBeChecked();
    expect(onFull).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('wraps arrow focus across the group without opening the FULL confirmation', async () => {
    const onChange = vi.fn();
    const onFull = vi.fn();
    render(<ApprovalModeControl value="ASK" onChange={onChange} onFullRequest={onFull} />);

    radio(/ask/i).focus();
    await userEvent.keyboard('{ArrowLeft}'); // wraps ASK -> FULL

    expect(radio(/full/i)).toHaveFocus();
    expect(radio(/ask/i)).toBeChecked();
    expect(onFull).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('requests FULL on Enter without changing value and keeps the checked radio as the tab stop', async () => {
    const onChange = vi.fn();
    const onFull = vi.fn();
    render(<ApprovalModeControl value="AUTO" onChange={onChange} onFullRequest={onFull} />);

    radio(/auto/i).focus();
    await userEvent.keyboard('{ArrowRight}'); // focus FULL
    await userEvent.keyboard('{Enter}');

    expect(onFull).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
    expect(radio(/auto/i)).toBeChecked();
    expect(radio(/full/i)).not.toBeChecked();
    // A cancelled confirmation must leave focus and the roving tab stop on the
    // radio that is actually checked.
    expect(radio(/auto/i)).toHaveFocus();
    expect(radio(/auto/i)).toHaveAttribute('tabindex', '0');
    expect(radio(/full/i)).toHaveAttribute('tabindex', '-1');
  });

  it('requests FULL on Space without changing value', async () => {
    const onChange = vi.fn();
    const onFull = vi.fn();
    render(<ApprovalModeControl value="AUTO" onChange={onChange} onFullRequest={onFull} />);

    radio(/auto/i).focus();
    await userEvent.keyboard('{ArrowRight}'); // focus FULL
    await userEvent.keyboard(' ');

    expect(onFull).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
    expect(radio(/auto/i)).toBeChecked();
  });

  it('selects ASK with Enter', async () => {
    const onChange = vi.fn();
    const onFull = vi.fn();
    render(<ApprovalModeControl value="AUTO" onChange={onChange} onFullRequest={onFull} />);

    radio(/auto/i).focus();
    await userEvent.keyboard('{ArrowLeft}'); // focus ASK
    await userEvent.keyboard('{Enter}');

    expect(onChange).toHaveBeenCalledWith('ASK');
    expect(onFull).not.toHaveBeenCalled();
  });

  it('selects AUTO with Space', async () => {
    const onChange = vi.fn();
    const onFull = vi.fn();
    render(<ApprovalModeControl value="ASK" onChange={onChange} onFullRequest={onFull} />);

    radio(/ask/i).focus();
    await userEvent.keyboard('{ArrowRight}'); // focus AUTO
    await userEvent.keyboard(' ');

    expect(onChange).toHaveBeenCalledWith('AUTO');
    expect(onFull).not.toHaveBeenCalled();
  });

  it('locks the control when disabled', async () => {
    const onChange = vi.fn();
    const onFull = vi.fn();
    render(
      <ApprovalModeControl
        value="AUTO"
        onChange={onChange}
        onFullRequest={onFull}
        disabled
      />,
    );

    expect(radio(/auto/i)).toBeDisabled();
    await userEvent.click(radio(/ask/i));
    await userEvent.click(radio(/full/i));
    expect(onChange).not.toHaveBeenCalled();
    expect(onFull).not.toHaveBeenCalled();
  });
});

describe('ApprovalModeBadge', () => {
  it('renders the mode label', () => {
    render(<ApprovalModeBadge mode="FULL" />);
    expect(screen.getByText(/full/i)).toHaveAttribute('data-approval-mode', 'FULL');
  });

  it('treats a null mode as ASK, matching the stored NULL semantics', () => {
    render(<ApprovalModeBadge mode={null} />);
    expect(screen.getByText(/ask/i)).toHaveAttribute('data-approval-mode', 'ASK');
  });
});

describe('approval mode wire contracts', () => {
  it('sends the uppercase REST enum, defaulting an absent mode to the safe ASK default', async () => {
    const bodies: Record<string, unknown>[] = [];
    const sse =
      'event: done\ndata: {"runId":"r1","conversationId":"c1","intent":""}\n\n';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        // A minimal body reader: the whole stream arrives in one read.
        let sent = false;
        return {
          ok: true,
          body: {
            getReader: () => ({
              read: async () => {
                if (sent) return { value: undefined, done: true };
                sent = true;
                return { value: new TextEncoder().encode(sse), done: false };
              },
              releaseLock: () => {},
            }),
          },
        } as unknown as Response;
      }),
    );

    await streamMessage('c1', 'hi', [], {}, undefined, { approvalMode: 'FULL' });
    await streamMessage('c1', 'hi', [], {}, undefined, {});

    expect(bodies[0].approvalMode).toBe('FULL');
    // Absent now means ASK on the client too: a dashboard caller that forgets
    // to declare a mode gets the safe confirmation posture, matching the server.
    expect(bodies[1].approvalMode).toBe('ASK');
    vi.unstubAllGlobals();
  });
});
