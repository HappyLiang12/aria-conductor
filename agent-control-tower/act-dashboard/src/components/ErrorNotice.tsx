import { useNavigate } from 'react-router-dom';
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
  // A sanitized message keeps the raw server text one click away; an
  // unmangled message keeps the notice exactly as it was (no stray button).
  const rawText = presented.rawText;
  return (
    <Alert
      variant="destructive"
      className={className ? `error-notice ${className}` : 'error-notice'}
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
      {onRetry && (
        <AlertAction>
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>
            Retry
          </Button>
        </AlertAction>
      )}
      {action && (
        <AlertAction>
          {('tab' in action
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
