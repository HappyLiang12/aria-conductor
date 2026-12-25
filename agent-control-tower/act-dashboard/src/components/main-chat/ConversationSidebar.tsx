import { useMemo, useRef, useState } from 'react';
import type { ConversationListItem } from '../../api/ariaConversations';
import { Card } from '../ui/card';
import { Button } from '../ui/button';
import { StateNotice } from '../StateNotice';
import { sortByRecentActivity } from '../../utils/conversationOrder';

interface Props {
  items: ConversationListItem[];
  activeId: string | null;
  loading: boolean;
  error: string | null;
  disabled: boolean;
  onNew: () => void;
  onSelect: (conversationId: string) => void;
  onDelete: (conversationId: string) => void;
  onRename?: (conversationId: string, title: string) => void | Promise<void>;
}

/**
 * The conversation rail: New chat, loading/empty/error states and one row per
 * conversation with open/rename/delete controls.
 *
 * Wave 2 D6: the rail is a token Card inside the preserved `.mc-sidebar` hook.
 * `.mc-conversation-list`, `.mc-conversation-open`, `.mc-conversation-rename`
 * and `.mc-conversation-delete` stay because the aria-main-chat E2E drives them;
 * the styling is token classes.
 */
export function ConversationSidebar({
  items, activeId, loading, error, disabled, onNew, onSelect, onDelete, onRename,
}: Props) {
  const orderedItems = useMemo(() => sortByRecentActivity(items), [items]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  const beginRename = (item: ConversationListItem) => {
    if (disabled || !onRename) return;
    setEditingId(item.conversationId);
    setDraft(item.title);
  };

  const commitRename = async (item: ConversationListItem) => {
    const next = draft.trim();
    if (!onRename || !next || next === item.title) {
      setEditingId(null);
      return;
    }
    try {
      await onRename(item.conversationId, next);
      setEditingId(null);
    } catch {
      // The parent surfaces the refusal; keep the draft open for correction.
    }
  };

  return (
    <aside className="mc-sidebar flex min-h-0 flex-col border-r border-border max-[900px]:fixed max-[900px]:top-[var(--top-stack-h,67px)] max-[900px]:bottom-0 max-[900px]:left-[84px] max-[900px]:z-[60] max-[900px]:w-[260px] max-[900px]:bg-background max-[900px]:shadow-xl">
      <Card className="flex min-h-0 flex-1 flex-col gap-2 rounded-none border-0 bg-transparent p-2.5 shadow-none ring-0 [--card-spacing:0px]">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="mc-new-chat justify-start"
          onClick={onNew}
          disabled={disabled}
        >
          <span aria-hidden="true">＋</span> New chat
        </Button>
        {error && (
          <StateNotice kind="error" title="Could not load conversations" message={error} />
        )}
        {loading ? (
          <div className="mc-sidebar-empty px-1 py-1.5 text-xs leading-[18px] text-muted-foreground">Loading…</div>
        ) : orderedItems.length === 0 ? (
          <div className="mc-sidebar-empty px-1 py-1.5 text-xs leading-[18px] text-muted-foreground">No conversations yet.</div>
        ) : (
          <ul className="mc-conversation-list flex list-none flex-col gap-0.5 p-0">
            {orderedItems.map((item) => {
              const active = item.conversationId === activeId;
              const editing = editingId === item.conversationId;
              return (
                <li
                  key={item.conversationId}
                  className={`mc-conversation flex items-center rounded-lg transition-colors hover:bg-muted ${active ? 'active bg-accent' : ''}`}
                >
                  {editing ? (
                    <form
                      className="flex min-w-0 flex-1 items-center gap-1 px-1 py-1"
                      onSubmit={(event) => {
                        event.preventDefault();
                        void commitRename(item);
                      }}
                    >
                      <input
                        ref={inputRef}
                        autoFocus
                        type="text"
                        className="mc-conversation-rename min-w-0 flex-1 rounded-md border border-input bg-background px-2 py-1 text-xs leading-[18px] text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        aria-label={`Rename conversation ${item.title}`}
                        value={draft}
                        maxLength={120}
                        disabled={disabled}
                        onChange={(event) => setDraft(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Escape') {
                            event.preventDefault();
                            setEditingId(null);
                          }
                        }}
                        onBlur={() => {
                          void commitRename(item);
                        }}
                      />
                    </form>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="mc-conversation-open min-w-0 flex-1 rounded-lg px-2 py-2 text-left text-foreground disabled:opacity-60"
                        onClick={() => onSelect(item.conversationId)}
                        disabled={disabled}
                        aria-current={active ? 'true' : undefined}
                        title={`${item.title} (${item.runCount} run${item.runCount === 1 ? '' : 's'})`}
                      >
                        <span className="mc-conversation-title block overflow-hidden text-xs leading-[18px] text-ellipsis whitespace-nowrap">
                          {item.title}
                        </span>
                      </button>
                      {onRename && (
                        <button
                          type="button"
                          className="mc-conversation-rename-btn mr-0.5 flex size-6 shrink-0 items-center justify-center rounded-md text-xs leading-none text-muted-foreground opacity-100 transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 md:opacity-0 md:[.mc-conversation:hover_&]:opacity-100"
                          aria-label={`Rename conversation ${item.title}`}
                          title="Rename conversation"
                          onClick={() => beginRename(item)}
                          disabled={disabled}
                        >
                          ✎
                        </button>
                      )}
                    </>
                  )}
                  <button
                    type="button"
                    className="mc-conversation-delete mr-1 flex size-6 shrink-0 items-center justify-center rounded-md text-sm leading-none text-muted-foreground opacity-100 transition-opacity hover:bg-destructive/10 hover:text-destructive focus-visible:opacity-100 md:opacity-0 md:[.mc-conversation:hover_&]:opacity-100"
                    aria-label={`Delete conversation ${item.title}`}
                    onClick={() => onDelete(item.conversationId)}
                    disabled={disabled}
                  >
                    ×
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </aside>
  );
}
