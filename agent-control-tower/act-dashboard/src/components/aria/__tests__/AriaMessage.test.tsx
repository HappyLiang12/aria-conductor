import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';
import { AriaMessage } from '../AriaMessage';
import type { PanelItem } from '../../ariaPanelState';

function renderMessage(item: PanelItem) {
  return render(
    <AriaMessage
      item={item as never}
      html="<p>Hello</p>"
      isTail={false}
      canRetry={false}
      busy={false}
      onRetry={vi.fn()}
      onOpenConfigure={vi.fn()}
    />,
  );
}

const userItem: PanelItem = {
  kind: 'user',
  id: 'u-1',
  content: 'Hi Aria',
  timestamp: '2026-01-01T10:00:00Z',
};

const assistantItem: PanelItem = {
  kind: 'assistant',
  id: 'a-1',
  content: 'Hello operator',
  timestamp: '2026-01-01T10:00:01Z',
};

describe('AriaMessage alignment', () => {
  it('right-aligns user messages', () => {
    const { container } = renderMessage(userItem);

    const root = container.querySelector('.ai-msg') as HTMLElement;
    expect(root).toHaveClass('ai-msg-user', 'flex-row-reverse');
    const avatar = root.querySelector('.ai-msg-avatar') as HTMLElement;
    expect(avatar).toHaveTextContent('You');
    const body = root.querySelector('.ai-msg-body') as HTMLElement;
    expect(body).toHaveClass('items-end');
    const bubble = root.querySelector('.ai-msg-bubble') as HTMLElement;
    expect(bubble).toHaveClass(
      'w-fit',
      'max-w-[85%]',
      'rounded-tr-sm',
      'border-primary/25',
      'bg-primary/15',
      'text-card-foreground',
    );
    const text = bubble.querySelector('.ai-msg-text') as HTMLElement;
    expect(text).toHaveTextContent('Hi Aria');
    const meta = root.querySelector('.ai-msg-meta') as HTMLElement;
    expect(meta).toHaveClass('justify-end');
  });

  it('keeps assistant messages left-aligned', () => {
    const { container } = renderMessage(assistantItem);

    const root = container.querySelector('.ai-msg') as HTMLElement;
    expect(root).toHaveClass('ai-msg-assistant');
    expect(root).not.toHaveClass('flex-row-reverse');
    const body = root.querySelector('.ai-msg-body') as HTMLElement;
    expect(body).not.toHaveClass('items-end');
    const bubble = root.querySelector('.ai-msg-bubble') as HTMLElement;
    expect(bubble).toHaveClass('max-w-[88%]', 'bg-muted');
    expect(bubble).not.toHaveClass('w-fit');
    const meta = root.querySelector('.ai-msg-meta') as HTMLElement;
    expect(meta).not.toHaveClass('justify-end');
  });
});
