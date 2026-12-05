import { describe, expect, it, vi, type Mock } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../api/client', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));

import client from '../../../api/client';
import { streamMessage } from '../../../api/aria';
import { updateKanbanItem } from '../../../api/kanban';
import { ApprovalModeBadge } from '../ApprovalModeBadge';
import { ApprovalModeControl } from '../ApprovalModeControl';

describe('ApprovalModeControl', () => {
  it('defaults to AUTO and exposes all three modes', () => {
    render(<ApprovalModeControl value="AUTO" onChange={vi.fn()} onFullRequest={vi.fn()} />);
    expect(screen.getByRole('radio', { name: /auto/i })).toBeChecked();
    expect(screen.getByRole('radio', { name: /ask/i })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /full/i })).toBeInTheDocument();
  });

  it('does not switch to FULL until confirmation', async () => {
    const onChange = vi.fn();
    const onFull = vi.fn();
    render(<ApprovalModeControl value="AUTO" onChange={onChange} onFullRequest={onFull} />);
    await userEvent.click(screen.getByRole('radio', { name: /full/i }));
    expect(onChange).not.toHaveBeenCalled();
    expect(onFull).toHaveBeenCalled();
  });

  it('switches to ASK directly', async () => {
    const onChange = vi.fn();
    const onFull = vi.fn();
    render(<ApprovalModeControl value="AUTO" onChange={onChange} onFullRequest={onFull} />);
    await userEvent.click(screen.getByRole('radio', { name: /ask/i }));
    expect(onChange).toHaveBeenCalledWith('ASK');
    expect(onFull).not.toHaveBeenCalled();
  });

  it('reflects a parent-confirmed FULL value', () => {
    render(<ApprovalModeControl value="FULL" onChange={vi.fn()} onFullRequest={vi.fn()} />);
    expect(screen.getByRole('radio', { name: /full/i })).toBeChecked();
    expect(screen.getByRole('radio', { name: /auto/i })).not.toBeChecked();
  });

  it('groups the three modes as one labelled radiogroup', () => {
    render(<ApprovalModeControl value="AUTO" onChange={vi.fn()} onFullRequest={vi.fn()} />);
    expect(screen.getByRole('radiogroup', { name: /approval mode/i })).toBeInTheDocument();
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
  it('sends the uppercase REST enum on the Aria stream only when supplied', async () => {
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
            }),
          },
        } as unknown as Response;
      }),
    );

    await streamMessage('c1', 'hi', [], {}, undefined, { approvalMode: 'FULL' });
    await streamMessage('c1', 'hi', [], {}, undefined, {});

    expect(bodies[0].approvalMode).toBe('FULL');
    expect(bodies[1]).not.toHaveProperty('approvalMode');
    vi.unstubAllGlobals();
  });

  it('updateKanbanItem PUTs the card approval mode to the item path', async () => {
    const put = client.put as Mock;
    put.mockResolvedValue({ data: { id: 'k 9', approvalMode: 'AUTO' } });

    await expect(updateKanbanItem('k 9', { approvalMode: 'AUTO' })).resolves.toEqual({
      id: 'k 9',
      approvalMode: 'AUTO',
    });
    expect(put).toHaveBeenCalledWith('/api/v1/kanban/items/k%209', { approvalMode: 'AUTO' });
  });
});
