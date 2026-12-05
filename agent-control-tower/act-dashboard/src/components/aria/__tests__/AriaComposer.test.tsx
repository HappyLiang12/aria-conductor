import { createRef, useState } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { SlashCommandState } from '../../../hooks/useSlashCommands';
import {
  ARIA_COMPOSER_MAX_CHARS,
  clampComposerHeight,
  MAX_COMPOSER_HEIGHT,
  MIN_COMPOSER_HEIGHT,
  AriaComposer,
} from '../AriaComposer';

const slash = (): SlashCommandState => ({
  open: false,
  items: [],
  activeIndex: 0,
  pendingSkill: null,
  move: vi.fn(),
  selectCurrent: vi.fn(),
  dismiss: vi.fn(),
  choose: vi.fn(),
  clearSkill: vi.fn(),
  onInputChange: vi.fn(),
});

function Harness({ initial = '', busy = false }: { initial?: string; busy?: boolean }) {
  const [input, setInput] = useState(initial);
  const textareaRef = createRef<HTMLTextAreaElement>();
  const fileInputRef = createRef<HTMLInputElement>();
  return (
    <AriaComposer
      input={input}
      busy={busy}
      gated={false}
      clearing={false}
      loading={false}
      pendingImages={[]}
      attachmentError={null}
      slash={slash()}
      fileInputRef={fileInputRef}
      textareaRef={textareaRef}
      onInputChange={(value) => setInput(value)}
      onKeyDown={() => {}}
      onPaste={() => {}}
      onSelectSkill={() => {}}
      onRemoveImage={() => {}}
      onAddFiles={() => {}}
      onSend={() => {}}
      onCancel={() => {}}
    />
  );
}

describe('AriaComposer auto-grow and count (L2)', () => {
  it('bounds the measured height between the minimum and the maximum', () => {
    expect(clampComposerHeight(10)).toBe(MIN_COMPOSER_HEIGHT);
    expect(clampComposerHeight(90)).toBe(90);
    expect(clampComposerHeight(1000)).toBe(MAX_COMPOSER_HEIGHT);
  });

  it('grows a long draft up to the cap instead of scrolling inside two rows', () => {
    render(<Harness />);
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    Object.defineProperty(textarea, 'scrollHeight', { configurable: true, value: 600 });

    fireEvent.change(textarea, { target: { value: 'line\n'.repeat(120) } });

    expect(textarea.style.height).toBe(`${MAX_COMPOSER_HEIGHT}px`);
    expect(textarea.style.overflowY).toBe('auto');
  });

  it('shows a character count for a draft and hides it when the draft is empty', () => {
    render(<Harness />);
    expect(screen.queryByTestId('aria-compose-count')).not.toBeInTheDocument();

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'hello' } });

    const count = screen.getByTestId('aria-compose-count');
    expect(count).toHaveTextContent(`5 / ${ARIA_COMPOSER_MAX_CHARS}`);
    expect(screen.getByRole('textbox').getAttribute('aria-describedby')).toContain('ai-compose-count');
  });

  it('caps the draft at the advertised character limit', () => {
    render(<Harness />);
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;

    expect(textarea.maxLength).toBe(ARIA_COMPOSER_MAX_CHARS);
  });
});
