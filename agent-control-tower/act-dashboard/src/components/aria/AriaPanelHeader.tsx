import { Check, Copy } from 'lucide-react';
import { AriaModelPicker } from './AriaModelPicker';

/**
 * The panel header: identity, the conversation id with its copy control, Clear,
 * expand-into-main-chat and close. Presentational — every action is a callback
 * owned by the panel, so the conversation lifecycle never leaves `AriaPanel`.
 *
 * Wave 2 D1: keeps the `.ai-header*`, `.ai-session-info`, `.ai-copy-btn`,
 * `.ai-clear-btn` and `.ai-close` hooks and every accessible name; the surfaces
 * are the token Card/Border palette.
 */
export function AriaPanelHeader({
  conversationId,
  copied,
  clearing,
  loading,
  busy,
  onCopyConversationId,
  onClear,
  onOpenMainChat,
  onClose,
}: {
  conversationId: string;
  copied: boolean;
  clearing: boolean;
  loading: boolean;
  busy?: boolean;
  onCopyConversationId: () => void;
  onClear: () => void;
  onOpenMainChat: () => void;
  onClose: () => void;
}) {
  return (
    <header className="ai-header relative flex min-w-0 flex-wrap items-center gap-2 border-b border-border bg-card bg-none px-3 pt-3 pb-2 sm:gap-3 sm:px-4 sm:pt-4 sm:pb-3">
      <div className="ai-header-stripe absolute inset-y-0 left-0 w-[3px] bg-primary bg-none" aria-hidden="true" />
      <div
        className="ai-avatar hidden size-9 shrink-0 sm:flex items-center justify-center rounded-full bg-none bg-primary text-sm font-semibold text-primary-foreground font-sans not-italic"
        aria-hidden="true"
      >
        <span>A</span>
      </div>
      <div className="ai-header-text min-w-[9rem] flex-1 sm:min-w-[12rem]">
        <div className="ai-header-title truncate text-lg leading-[26px] font-semibold font-sans not-italic text-card-foreground">Aria</div>
        <div className="ai-header-sub mt-0.5 hidden items-center gap-1.5 text-xs leading-[18px] font-sans tracking-normal normal-case text-muted-foreground sm:flex">
          <span className="ai-pulse-dot inline-block size-1.5 shrink-0 rounded-full bg-primary" aria-hidden="true" />
          <span className="truncate">{loading ? 'Connecting…' : 'Personal Assistant · always on'}</span>
        </div>
      </div>
      <div className="ai-session-info hidden items-center gap-1.5 sm:flex">
        <code
          className="ai-conversation-id rounded border border-border bg-muted px-2 py-0.5 font-mono text-[11px] tracking-wide text-muted-foreground"
          data-conversation-id={conversationId}
        >
          Session
        </code>
        <button
          type="button"
          className="ai-copy-btn flex size-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          onClick={onCopyConversationId}
          aria-label="Copy conversation ID"
          title="Copy conversation ID to clipboard"
          data-copied={copied ? 'true' : 'false'}
        >
          {copied ? <Check className="size-3.5" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
        </button>
        <button
          type="button"
          className="ai-clear-btn h-6 rounded border border-border bg-muted px-2.5 font-mono text-[11px] tracking-wide text-muted-foreground transition-colors hover:border-destructive/50 hover:bg-destructive/10 hover:text-destructive focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          onClick={onClear}
          disabled={clearing}
          aria-busy={clearing || undefined}
          aria-label="Clear and start new conversation"
          title={clearing
            ? 'Clearing this conversation — waiting for the run stop and transcript purge to answer'
            : "Clear and start new conversation — this cancels this conversation's runs and deletes its transcript"}
        >
          {clearing ? 'Clearing…' : 'Clear'}
        </button>
      </div>
      <button
        type="button"
        className="ai-close flex size-7 shrink-0 items-center justify-center rounded-full border border-border bg-muted text-base leading-none text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        onClick={onOpenMainChat}
        aria-label="Open Aria in the main chat"
        title="Open in main chat"
      >
        ⤢
      </button>
      <button
        type="button"
        className="ai-close flex size-7 shrink-0 items-center justify-center rounded-full border border-border bg-muted text-base leading-none text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        onClick={onClose}
        aria-label="Close Aria"
      >
        ×
      </button>
      <div className="flex w-full items-center gap-2 border-t border-border/50 pt-1.5">
        <span className="shrink-0 text-[11px] text-muted-foreground">Model</span>
        <AriaModelPicker disabled={busy} compact className="min-w-0 flex-1" />
      </div>
    </header>
  );
}

export default AriaPanelHeader;
