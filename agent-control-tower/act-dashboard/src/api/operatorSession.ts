/**
 * The backend's own error message when one was served. `{ message }` first: the
 * shared exception handler puts the actionable detail there and the reason
 * phrase ("Bad Request") in `error`. Then `{ error }` for the controllers that
 * serve rejections as `{ error }`, `{ reason }` for a refused credential test,
 * `{ detail }` as the last resort. Call sites that want the transport message
 * (network/timeout/status) as the fallback pass `(error as Error)?.message`
 * themselves.
 *
 * The operator-session/CSRF machinery this module used to carry is gone: the
 * dashboard runs the backend's unified, unauthenticated policy, so no caller
 * needs to establish or attach an operator session. Only this shared error-text
 * helper remains, and it is imported by the dashboard's error surfaces.
 */
export function apiErrorMessage(error: unknown, fallback: string): string {
  const data = (error as { response?: { data?: Record<string, unknown> } } | undefined)?.response
    ?.data;
  for (const key of ['message', 'error', 'reason', 'detail']) {
    const value = data?.[key];
    if (typeof value === 'string' && value.trim() !== '') {
      return value;
    }
  }
  return fallback;
}
