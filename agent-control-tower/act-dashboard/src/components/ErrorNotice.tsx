import { useNavigate } from 'react-router-dom';
import { cn } from 'cn';
import {
  openConfigure,
  presentRunError,
  type PresentedError,
} from '../api/errorPresentation';
import { Alert, AlertAction, AlertDescription, AlertTitle } from './ui/alert';
import { Button } from './ui/button';
import { useCopyToClipboard } from '../hooks/use-copy-to-clipboard';

/**
 * A path action is the only one that needs router state. It lives in its own
 * component so a notice with a Configure action (a window event) can render
 * outside a Router, e.g. inside a modal test.
 */
function PathActionButton({ action }: { action: { path: string; label: string } }) {
  const navigate = useNavigate();
  return (
    <Button type="button" variant="outline" size="sm" onClick={() => navigate(action.path)}>
      {action.label}
    </Button>
  );
}

/**
 * One error surface for the dashboard: the backend's own text plus, when the
 * failure names a configuration surface, the button that opens it.
 *
 * Wave 2 F1: the failure renders on the shadcn `Alert` token surface. The
 * `error-notice`/`error-text`/`error-remedy` hooks and the `error-remedy` test
 * id stay as the compatibility shim.
 */
export function ErrorNotice({ presented, className, onRetry }: {
  presented: PresentedError;
  className?: string;
  /** CREW-F17: when the surface can re-run the failed read, offer Retry. */
  onRetry?: () => void;
}) {
  const { isCopied, copyToClipboard } = useCopyToClipboard();
  const action = presented.action;
  const hasActionSlot = Boolean(onRetry || action);
  // A sanitized message keeps the raw server text one click away; an
  // unmangled message keeps the notice exactly as it was (no stray button).
  const rawText = presented.rawText;
  return (
    <Alert
      variant="destructive"
      className={cn(
        'error-notice',
        // The action slot is absolutely positioned in the top-right corner at
        // sm+ only. Two buttons (Retry + a configure action) need the wider
        // gutter there so they stay clear of the title/description; below sm
        // the actions flow inline under the text, so no right gutter is
        // reserved and the copy keeps the full 390px width.
        onRetry && action && 'sm:has-data-[slot=alert-action]:pr-72',
        className,
      )}
    >
      <AlertTitle className="error-text text-sm font-medium break-words">
        {presented.text}
      </AlertTitle>
      {presented.remedy !== undefined && (
        // The cause and the fix, when the server text names neither (T54 F3).
        // C3.3: the remedy is supporting metadata (12/18), not body copy.
        <AlertDescription
          className="error-remedy text-xs leading-[18px] text-muted-foreground"
          data-testid="error-remedy"
        >
          {presented.remedy}
        </AlertDescription>
      )}
      {rawText !== undefined && (
        <AlertDescription className="text-xs text-muted-foreground">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => copyToClipboard(rawText)}
          >
            {isCopied ? 'Copied' : 'Copy error details'}
          </Button>
        </AlertDescription>
      )}
      {hasActionSlot && (
        // One flex action group: two sibling AlertActions both absolute
        // top-right would stack on top of each other. Below sm the group sits
        // inline under the text and starts from the leading edge.
        <AlertAction className="flex flex-wrap items-center justify-start gap-2 sm:justify-end">
          {onRetry && (
            <Button type="button" variant="outline" size="sm" onClick={onRetry}>
              Retry
            </Button>
          )}
          {action && ('tab' in action
            ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => openConfigure(action.tab)}
              >
                {action.label}
              </Button>
            )
            : <PathActionButton action={action} />)}
        </AlertAction>
      )}
    </Alert>
  );
}

export default ErrorNotice;

/** A run's persisted failure rendered with its next step; null-safe. */
export function RunErrorNotice({ message, surface, code, className }: {
  message: string | null | undefined;
  surface?: string | null;
  code?: string | null;
  className?: string;
}) {
  const presented = presentRunError(message, surface, code);
  if (!presented) {
    return null;
  }
  return <ErrorNotice presented={presented} className={className} />;
}
