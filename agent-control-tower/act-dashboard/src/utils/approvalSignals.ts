/** A decision committed; the page may need to surface the run's next pending ask. */
export const APPROVAL_SETTLED_EVENT = 'aria:approval-settled';

export function announceApprovalSettled(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(APPROVAL_SETTLED_EVENT));
  }
}

export function onApprovalSettled(listener: () => void): () => void {
  window.addEventListener(APPROVAL_SETTLED_EVENT, listener);
  return () => window.removeEventListener(APPROVAL_SETTLED_EVENT, listener);
}
