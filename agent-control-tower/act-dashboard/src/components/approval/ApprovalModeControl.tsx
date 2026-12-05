import { cn } from 'cn';
import type { ApprovalMode } from '../../types';
import { Button } from '../ui/button';

const MODES: { value: ApprovalMode; label: string; hint: string }[] = [
  { value: 'ASK', label: 'Ask', hint: 'Every tool action waits for your approval.' },
  { value: 'AUTO', label: 'Auto', hint: 'Routine tool actions run; actions that need a human still ask.' },
  {
    value: 'FULL',
    label: 'Full',
    hint: 'All tool actions run without approval. Human checkpoints (plan and finalize) remain.',
  },
];

/** Selected-segment tone: the FULL segment carries the destructive/danger token. */
const SELECTED_TONE: Record<ApprovalMode, string> = {
  ASK: 'border-border bg-background text-foreground shadow-xs',
  AUTO: 'border-primary/30 bg-primary/10 text-primary shadow-xs',
  FULL: 'border-destructive/40 bg-destructive/10 text-destructive shadow-xs',
};

export interface ApprovalModeControlProps {
  value: ApprovalMode;
  onChange: (mode: ApprovalMode) => void;
  /**
   * Selecting FULL never calls `onChange` directly: the parent confirms
   * (ConfirmDialog) and only then calls `onChange('FULL')`.
   */
  onFullRequest: () => void;
  size?: 'sm' | 'md';
  className?: string;
}

/**
 * The three-way approval authority picker: a segmented control with radio
 * semantics so keyboard users move between the modes exactly as in a radio
 * group. Uppercase REST enum values leave as-is; the live glasses protocol's
 * lowercase names are a separate surface and never travel through here.
 */
export function ApprovalModeControl({
  value,
  onChange,
  onFullRequest,
  size = 'sm',
  className,
}: ApprovalModeControlProps) {
  const select = (mode: ApprovalMode) => {
    if (mode === value) return;
    if (mode === 'FULL') onFullRequest();
    else onChange(mode);
  };

  const moveFocus = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    const delta =
      event.key === 'ArrowRight' || event.key === 'ArrowDown'
        ? 1
        : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
          ? -1
          : 0;
    if (delta === 0) return;
    event.preventDefault();
    const next = MODES[(index + delta + MODES.length) % MODES.length];
    select(next.value);
    event.currentTarget.parentElement
      ?.querySelector<HTMLButtonElement>(`[data-approval-mode="${next.value}"]`)
      ?.focus();
  };

  return (
    <div
      role="radiogroup"
      aria-label="Approval mode"
      className={cn(
        'inline-flex items-center gap-0.5 rounded-lg border border-border bg-muted/50 p-0.5',
        className,
      )}
    >
      {MODES.map((mode, index) => {
        const selected = mode.value === value;
        return (
          <Button
            key={mode.value}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={mode.label}
            data-approval-mode={mode.value}
            data-state={selected ? 'on' : 'off'}
            tabIndex={selected ? 0 : -1}
            title={mode.hint}
            variant="ghost"
            size={size === 'sm' ? 'xs' : 'sm'}
            className={cn(
              'rounded-md px-2 font-medium',
              selected
                ? SELECTED_TONE[mode.value]
                : 'text-muted-foreground hover:text-foreground',
              !selected && mode.value === 'FULL' && 'text-destructive/80 hover:bg-destructive/10 hover:text-destructive',
            )}
            onClick={() => select(mode.value)}
            onKeyDown={(event) => moveFocus(event, index)}
          >
            {mode.label}
          </Button>
        );
      })}
    </div>
  );
}

export default ApprovalModeControl;
