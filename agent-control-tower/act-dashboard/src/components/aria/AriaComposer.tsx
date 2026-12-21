import { useCallback, useLayoutEffect } from 'react';
import type { ClipboardEvent, DragEvent, KeyboardEvent, RefObject } from 'react';
import type { SlashCommandState } from '../../hooks/useSlashCommands';
import type { SlashCommandItem } from '../../utils/slashCommands';
import type { PendingImage } from '../ariaAttachments';
import SlashCommandMenu from '../SlashCommandMenu';
import { Button } from '../ui/button';

/** Hard cap on one draft, mirrored by the visible count under the composer. */
export const ARIA_COMPOSER_MAX_CHARS = 8000;
/** Two rows of 12.5px/1.5 copy, the height the empty composer already had. */
export const MIN_COMPOSER_HEIGHT = 54;
/** Eight rows: long drafts grow to here, then scroll inside the box. */
export const MAX_COMPOSER_HEIGHT = 160;

/** Auto-grow is bounded: never collapses below the empty box, never takes the thread's room. */
export function clampComposerHeight(measured: number): number {
  return Math.min(Math.max(measured, MIN_COMPOSER_HEIGHT), MAX_COMPOSER_HEIGHT);
}

/**
 * The panel composer: waiting-image chips, picker/paste/drop intake, the slash
 * command menu and its pending-skill chip, the textarea and the Send/Cancel
 * control.
 *
 * Wave 2 D1: split out of `AriaPanel` and kept presentational — the attachment
 * budgets, the stream and the cancel path all stay in the panel. Every `.ai-*`
 * hook, the `aria-attachment-input` test id, the placeholder and the control
 * labels are unchanged.
 */
export function AriaComposer({
  input,
  busy,
  gated,
  clearing,
  loading,
  pendingImages,
  attachmentError,
  slash,
  fileInputRef,
  textareaRef,
  onInputChange,
  onKeyDown,
  onPaste,
  onSelectSkill,
  onRemoveImage,
  onAddFiles,
  onSend,
  onCancel,
}: {
  input: string;
  busy: boolean;
  gated: boolean;
  clearing: boolean;
  loading: boolean;
  pendingImages: PendingImage[];
  attachmentError: string | null;
  slash: SlashCommandState;
  fileInputRef: RefObject<HTMLInputElement | null>;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  onInputChange: (value: string, caret: number) => void;
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  onPaste: (event: ClipboardEvent<HTMLTextAreaElement>) => void;
  onSelectSkill: (item: SlashCommandItem) => void;
  onRemoveImage: (id: string) => void;
  onAddFiles: (files: FileList | File[]) => void;
  onSend: () => void;
  onCancel: () => void;
}) {
  // The draft owns the box height: grow with the content up to the cap, then
  // let the textarea scroll instead of hiding lines in a fixed two-row box.
  const resizeComposer = useCallback(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = 'auto';
    const measured = textarea.scrollHeight;
    textarea.style.height = `${clampComposerHeight(measured)}px`;
    textarea.style.overflowY = measured > MAX_COMPOSER_HEIGHT ? 'auto' : 'hidden';
  }, [textareaRef]);

  useLayoutEffect(() => {
    resizeComposer();
  }, [input, resizeComposer]);

  const countVisible = input.length > 0;

  return (
    <div
      className="ai-compose relative flex flex-col flex-nowrap items-stretch gap-2 border-t border-border bg-card p-3"
      onDragOver={(event: DragEvent<HTMLDivElement>) => event.preventDefault()}
      onDrop={(event: DragEvent<HTMLDivElement>) => {
        event.preventDefault();
        if (event.dataTransfer.files.length > 0) void onAddFiles(event.dataTransfer.files);
      }}
    >
      {pendingImages.length > 0 && (
        <div className="ai-compose-attachments flex flex-wrap gap-1.5">
          {pendingImages.map((image) => {
            const isImage = image.mimeType.startsWith('image/');
            return (
              <span
                key={image.id}
                className="ai-attachment-chip inline-flex items-center gap-1.5 rounded-md border border-border bg-muted px-2 py-1 text-xs leading-[18px] text-muted-foreground"
                title={image.textPreview || image.filename}
              >
                {isImage ? (
                  <img src={image.previewUrl} alt={image.filename} className="ai-attachment-thumb size-8 rounded object-cover" />
                ) : (
                  <span
                    className="ai-attachment-thumb ai-attachment-file-badge flex size-8 items-center justify-center rounded bg-background font-mono text-[10px] font-semibold text-muted-foreground"
                    aria-hidden="true"
                  >
                    {(image.filename.split('.').pop() ?? 'txt').slice(0, 4).toUpperCase()}
                  </span>
                )}
                <span className="flex min-w-0 flex-col">
                  <span className="ai-attachment-name max-w-40 truncate">{image.filename}</span>
                  {!isImage && image.textPreview && (
                    <span className="ai-attachment-preview max-w-40 truncate text-[11px] text-muted-foreground">
                      {image.textPreview}
                    </span>
                  )}
                </span>
                <button
                  type="button"
                  className="text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                  onClick={() => onRemoveImage(image.id)}
                  aria-label={`Remove ${image.filename}`}
                >
                  ✕
                </button>
              </span>
            );
          })}
        </div>
      )}
      {attachmentError && (
        <div className="ai-attachment-error text-xs leading-[18px] text-destructive" role="alert">{attachmentError}</div>
      )}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,.txt,.md,.json,.yaml,.yml,.csv,.log,text/plain,text/markdown,application/json,application/yaml,text/csv"
        multiple
        className="ai-attach-input hidden"
        data-testid="aria-attachment-input"
        onChange={(event) => {
          if (event.target.files) void onAddFiles(event.target.files);
          event.target.value = '';
        }}
      />
      {slash.open && (
        <SlashCommandMenu
          items={slash.items}
          activeIndex={slash.activeIndex}
          onHover={(index) => slash.move(index - slash.activeIndex)}
          onSelect={onSelectSkill}
        />
      )}
      {slash.pendingSkill && !slash.open && (
        <div className="ai-skill-chip inline-flex w-fit items-center gap-1.5 rounded-full border border-border bg-muted px-2 py-1 text-xs leading-[18px] text-muted-foreground">
          <span>/{slash.pendingSkill.name}</span>
          <button
            type="button"
            className="text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            onClick={slash.clearSkill}
            aria-label="Remove skill"
          >
            ✕
          </button>
        </div>
      )}
      {/* Scope before the input: readable body copy, not all-caps fine print. */}
      <p id="ai-scope-note" className="ai-scope-note w-full px-1 text-sm leading-5 text-muted-foreground">
        Aria can act on the live system.{' '}
        <strong className="font-semibold text-foreground">Approvals are required</strong>{' '}
        before destructive actions.
      </p>
      <textarea
        ref={textareaRef}
        className="ai-compose-input w-full min-h-10 max-h-[200px] flex-none resize-none rounded-lg border border-input bg-background px-3 py-2 text-sm leading-[22px] text-foreground placeholder:text-muted-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        value={input}
        onChange={(event) => onInputChange(event.target.value, event.target.selectionStart ?? event.target.value.length)}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        placeholder="Message Aria…"
        title="Type / for skills"
        rows={2}
        maxLength={ARIA_COMPOSER_MAX_CHARS}
        style={{ maxHeight: MAX_COMPOSER_HEIGHT }}
        disabled={busy || gated || clearing || loading}
        aria-controls={slash.open ? 'slash-command-listbox' : undefined}
        aria-activedescendant={slash.open && slash.items[slash.activeIndex] ? `slash-opt-${slash.items[slash.activeIndex].id}` : undefined}
        aria-describedby={countVisible ? 'ai-scope-note ai-compose-count' : 'ai-scope-note'}
      />
      <div className="flex w-full items-center gap-2">
        <button
          type="button"
          className="ai-attach-btn inline-flex size-8 items-center justify-center rounded-lg border border-border bg-muted text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:opacity-50"
          onClick={() => fileInputRef.current?.click()}
          disabled={busy || gated || clearing || loading}
          aria-label="Attach files"
          title="Attach images or text files (JPEG, PNG, WebP, .txt, .md, .json, .yaml, .yml, .csv, .log; up to 5)"
        >
          <span aria-hidden="true">📎</span>
        </button>
        <div className="ml-auto flex items-center gap-2">
          {countVisible && (
            <span
              id="ai-compose-count"
              data-testid="aria-compose-count"
              className="ai-compose-count text-[11px] leading-[18px] tabular-nums text-muted-foreground"
            >
              {input.length} / {ARIA_COMPOSER_MAX_CHARS}
            </span>
          )}
          {busy ? (
            <Button
              type="button"
              size="sm"
              variant="destructive"
              className="ai-cancel-btn"
              onClick={onCancel}
              aria-label="Cancel request"
            >
              <span aria-hidden="true">✕</span>
              <span>Cancel</span>
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              className="ai-action-btn"
              onClick={onSend}
              disabled={!input.trim() || gated || clearing || loading}
              aria-label="Send message"
              title={!input.trim()
                ? 'Type a message to send'
                : gated
                  ? 'Answer the pending decision first'
                  : clearing
                    ? 'Clearing this conversation…'
                    : loading
                      ? 'Connecting…'
                      : 'Send message (Enter)'}
            >
              <span className="ai-action-glyph" aria-hidden="true">↗</span>
              <span className="ai-action-label">Send</span>
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

export default AriaComposer;
