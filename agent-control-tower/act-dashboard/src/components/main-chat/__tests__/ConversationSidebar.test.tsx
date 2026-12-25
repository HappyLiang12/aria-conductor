import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ConversationSidebar } from '../ConversationSidebar';
import type { ConversationListItem } from '../../../api/ariaConversations';

const ITEMS: ConversationListItem[] = [
  { conversationId: 'conv-1', title: 'Deploy the crew', lastMessageAt: '2026-11-20T10:00:00Z', runCount: 2 },
  { conversationId: 'conv-2', title: 'Check runs', lastMessageAt: '2026-11-21T10:00:00Z', runCount: 1 },
];

function renderSidebar(overrides: Record<string, unknown> = {}) {
  const props = {
    items: ITEMS,
    activeId: 'conv-1',
    loading: false,
    error: null,
    disabled: false,
    onNew: vi.fn(),
    onSelect: vi.fn(),
    onDelete: vi.fn(),
    onRename: vi.fn(),
    ...overrides,
  };
  render(<ConversationSidebar {...props} />);
  return props;
}

describe('ConversationSidebar inline rename (F-04)', () => {
  it('opens an inline input and submits the trimmed title on form submit', async () => {
    const onRename = vi.fn().mockResolvedValue(undefined);
    renderSidebar({ onRename });

    fireEvent.click(screen.getByRole('button', { name: 'Rename conversation Deploy the crew' }));
    const input = screen.getByLabelText('Rename conversation Deploy the crew');
    fireEvent.change(input, { target: { value: '  Deploy v2  ' } });
    fireEvent.submit(input.closest('form') as HTMLFormElement);

    await waitFor(() => expect(onRename).toHaveBeenCalledWith('conv-1', 'Deploy v2'));
    expect(await screen.findByRole('button', { name: 'Deploy the crew' })).toBeInTheDocument();
  });

  it('cancels with Escape without calling onRename', () => {
    const onRename = vi.fn();
    renderSidebar({ onRename });

    fireEvent.click(screen.getByRole('button', { name: 'Rename conversation Deploy the crew' }));
    const input = screen.getByLabelText('Rename conversation Deploy the crew');
    fireEvent.change(input, { target: { value: 'Changed' } });
    fireEvent.keyDown(input, { key: 'Escape' });

    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(onRename).not.toHaveBeenCalled();
  });

  it('ignores an empty rename and keeps the original title', async () => {
    const onRename = vi.fn();
    renderSidebar({ onRename });

    fireEvent.click(screen.getByRole('button', { name: 'Rename conversation Deploy the crew' }));
    const input = screen.getByLabelText('Rename conversation Deploy the crew');
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.submit(input.closest('form') as HTMLFormElement);

    await waitFor(() =>
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument(),
    );
    expect(onRename).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Deploy the crew' })).toBeInTheDocument();
  });

  it('keeps the inline editor open when the rename is refused', async () => {
    const onRename = vi.fn().mockRejectedValue(new Error('rename failed'));
    renderSidebar({ onRename });

    fireEvent.click(screen.getByRole('button', { name: 'Rename conversation Deploy the crew' }));
    const input = screen.getByLabelText('Rename conversation Deploy the crew');
    fireEvent.change(input, { target: { value: 'Broken' } });
    fireEvent.submit(input.closest('form') as HTMLFormElement);

    await waitFor(() => expect(onRename).toHaveBeenCalled());
    expect(screen.getByLabelText('Rename conversation Deploy the crew')).toHaveValue('Broken');
  });

  it('disables rename when the sidebar is disabled while a turn runs', () => {
    renderSidebar({ disabled: true });
    expect(screen.getByRole('button', { name: 'Rename conversation Deploy the crew' }))
      .toBeDisabled();
  });
});

describe('ConversationSidebar ordering', () => {
  it('lists conversations newest-first and sinks unparseable dates to the bottom', () => {
    renderSidebar({
      items: [
        { conversationId: 'c-old', title: 'Old', lastMessageAt: '2026-11-01T10:00:00Z', runCount: 1 },
        { conversationId: 'c-bad', title: 'Undated', lastMessageAt: 'not-a-date', runCount: 1 },
        { conversationId: 'c-new', title: 'Newest', lastMessageAt: '2026-11-21T10:00:00Z', runCount: 1 },
        { conversationId: 'c-mid', title: 'Middle', lastMessageAt: '2026-11-10T10:00:00Z', runCount: 1 },
      ],
    });

    const titles = Array.from(document.querySelectorAll('.mc-conversation-open'))
      .map((node) => node.textContent?.trim());
    expect(titles).toEqual(['Newest', 'Middle', 'Old', 'Undated']);
  });
});
