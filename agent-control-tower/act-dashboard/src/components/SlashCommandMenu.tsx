import type { SlashCommandItem } from '../utils/slashCommands';

interface Props {
  items: SlashCommandItem[];
  activeIndex: number;
  onHover: (index: number) => void;
  onSelect: (item: SlashCommandItem) => void;
}

/**
 * Pure presentational slash-command autocomplete popup.
 * Rendered inside `.ai-compose` (position:relative parent).
 */
export default function SlashCommandMenu({ items, activeIndex, onHover, onSelect }: Props) {
  if (items.length === 0) {
    return (
      <div className="ai-slash ai-slash-empty rounded-lg border border-border bg-popover p-3 text-sm leading-[22px] text-muted-foreground">
        No skills yet — author one in Knowledge (type=SKILL), then it appears here.
      </div>
    );
  }

  return (
    <div
      className="ai-slash rounded-lg border border-border bg-popover p-1 shadow-lg max-h-[280px] overflow-y-auto"
      role="listbox"
      id="slash-command-listbox"
      aria-label="Available skills"
    >
      {items.map((item, i) => (
        <div
          key={item.id}
          className={`ai-slash-item flex items-center gap-2.5 rounded-md px-3 py-2 ${i === activeIndex ? 'bg-accent' : ''}`}
          role="option"
          id={`slash-opt-${item.id}`}
          aria-selected={i === activeIndex}
          onMouseEnter={() => onHover(i)}
          onMouseDown={(e) => { e.preventDefault(); onSelect(item); }}
        >
          <span className="ai-slash-cmd font-mono text-[13px] leading-5 font-semibold text-primary whitespace-nowrap min-w-[90px]">{item.command}</span>
          <span className="ai-slash-desc text-[13px] leading-5 text-muted-foreground truncate">{item.description}</span>
        </div>
      ))}
    </div>
  );
}
