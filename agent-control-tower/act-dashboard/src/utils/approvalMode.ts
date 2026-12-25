import type { ApprovalMode } from '../types';

/**
 * Safe default approval posture for dashboard chat surfaces: ask before any
 * tool action. The mode selector sits beside the composer so switching to
 * AUTO is still one click when an operator wants routine writes to run.
 */
export const DEFAULT_APPROVAL_MODE: ApprovalMode = 'ASK';
