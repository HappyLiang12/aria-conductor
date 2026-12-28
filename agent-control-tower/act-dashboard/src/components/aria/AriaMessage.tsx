import { credentialRejectionRemedy } from '../../api/errorPresentation';
import { formatTimestamp } from '../../utils/formatTime';
import type { PanelItem } from '../ariaPanelState';

type UserItem = Extract<PanelItem, { kind: 'user' }>;
type AssistantItem = Extract<PanelItem, { kind: 'assistant' }>;

/** The two items the transcript draws as a chat bubble (the rest are cards). */
export type AriaChatItem = UserItem | AssistantItem;

/**
 * One chat bubble: the operator's turn (with the thumbnails its send carried) or
 * Aria's answer (rendered markdown, or the failure bubble with its remedy).
 *
 * Wave 2 D1: split out of `AriaPanel`; it stays presentational. The `.ai-msg*`
 * hooks, the `credential-remedy` test id and the Retry control's accessible name
 * are unchanged — the aria E2E specs select `.ai-msg-user`, `.ai-msg-assistant`
 * and `.ai-msg-bubble-error`.
 */
export function AriaMessage({
  item,
  html,
  isTail,
  canRetry,
  busy,
  onRetry,
  onOpenConfigure,
}: {
  item: AriaChatItem;
  html: string;
  isTail: boolean;
  canRetry: boolean;
  busy: boolean;
  onRetry: () => void;
  onOpenConfigure: () => void;
}) {
  const isUser = item.kind === 'user';
  const remedy = item.kind === 'assistant' && item.error === true
    ? credentialRejectionRemedy(item.content)
    : null;

  const bubbleClass = isUser
    ? 'w-fit max-w-[85%] min-w-0 rounded-2xl rounded-tr-sm border border-primary/25 bg-primary/15 px-3 py-2 text-sm leading-[22px] break-words text-card-foreground'
    : `max-w-[88%] min-w-0 rounded-2xl border px-3 py-2 text-sm leading-[22px] break-words text-card-foreground ${item.kind === 'assistant' && item.error ? 'ai-msg-bubble-error border-destructive/45 bg-destructive/10' : 'border-border bg-none bg-muted'}`;

  return (
    <div className={`ai-msg ai-msg-${item.kind} flex min-w-0 items-start gap-2${isUser ? ' flex-row-reverse' : ''}`}>
      <div
        className="ai-msg-avatar mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border border-border bg-none bg-muted text-[10px] text-muted-foreground font-sans not-italic"
        aria-hidden="true"
      >
        {item.kind === 'user' ? 'You' : 'A'}
      </div>
      <div className={`ai-msg-body flex min-w-0 flex-1 flex-col gap-1${isUser ? ' items-end' : ''}`}>
        <div className={`ai-msg-bubble ${bubbleClass}`}>
          {item.kind === 'user' && item.attachments && item.attachments.length > 0 && (
            // The turn's files, drawn from the client's own object URLs: nothing
            // about the bytes is ever persisted or restored, so a re-read
            // transcript shows text only.
            <div className="ai-msg-attachments mb-2 flex flex-wrap gap-1.5">
              {item.attachments.map((attachment) =>
                attachment.mimeType.startsWith('image/') ? (
                  <img
                    key={attachment.previewUrl}
                    src={attachment.previewUrl}
                    alt={attachment.filename}
                    className="ai-msg-attachment-thumb size-16 rounded-md border border-border object-cover"
                  />
                ) : (
                  <span
                    key={`${attachment.filename}-${attachment.previewUrl}`}
                    className="ai-msg-attachment-file inline-flex max-w-56 flex-col rounded-md border border-border bg-background px-2 py-1 text-xs leading-[18px] text-card-foreground"
                    title={attachment.textPreview || attachment.filename}
                  >
                    <span className="ai-attachment-name truncate font-medium">
                      {attachment.filename}
                    </span>
                    {attachment.textPreview && (
                      <span className="ai-msg-attachment-preview truncate text-[11px] text-muted-foreground">
                        {attachment.textPreview}
                      </span>
                    )}
                  </span>
                ),
              )}
            </div>
          )}
          {item.kind === 'assistant' && item.error === true && remedy !== null && (
            // T54 F3: a failure whose server text names no fix leads with the
            // cause and the action, then keeps the original wording below it as
            // the record the operator can quote.
            <div className="ai-msg-remedy mb-2 rounded-md border border-border bg-background p-2" data-testid="credential-remedy">
              <p className="ai-msg-remedy-text m-0 text-sm leading-[22px] text-card-foreground">{remedy}</p>
              <button
                type="button"
                className="btn mt-1.5 inline-flex h-7 cursor-pointer items-center rounded-md border border-border bg-background px-2.5 text-xs leading-[18px] font-medium text-foreground transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                onClick={onOpenConfigure}
              >
                Open Configure → LLM Providers
              </button>
            </div>
          )}
          {item.kind === 'assistant' ? (
            <div
              className="ai-msg-md markdown-content text-sm leading-[22px] break-words"
              dangerouslySetInnerHTML={{ __html: html }}
            />
          ) : (
            <div className="ai-msg-text whitespace-pre-wrap break-words">{item.content}</div>
          )}
        </div>
        <div className={`ai-msg-meta flex items-center gap-2 text-xs leading-[18px] font-sans tracking-normal normal-case text-muted-foreground${isUser ? ' justify-end' : ''}`}>
          {item.kind === 'user' ? 'You' : 'Aria'} ·{' '}
          {formatTimestamp(item.timestamp)}
          {item.kind === 'assistant' && item.error === true && canRetry && isTail && (
            <button
              type="button"
              className="ai-retry ml-1 inline-flex h-6 cursor-pointer items-center rounded-full border border-border px-2 text-xs leading-[18px] tracking-normal normal-case text-primary transition-colors hover:bg-muted disabled:opacity-40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
              onClick={onRetry}
              disabled={busy}
            >
              Retry
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export default AriaMessage;
