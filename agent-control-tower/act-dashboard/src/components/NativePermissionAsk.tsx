import { formatTimestamp } from '../utils/formatTime';
import { decisionRef } from '../utils/reference';
import { CopyReferenceButton } from './TechnicalReference';
import type { Approval } from '../types';
import { Badge } from './ui/badge';

/**
 * The normalized correlation of a native permission ask, rendered by every
 * pending surface of the dashboard (Review panels, ReviewQueue, Ops).
 *
 * Native permission asks reach the UI as normal approvals whose reason carries
 * the correlation the backend registered (`PermissionCoordinator.registrationReason`):
 * request id, session, tool and the target kind (`NativePermission.target`).
 * The surfaces render the kind and the ask's expiry from here; a shared string
 * is recognized rather than guessed, and anything unmatched simply stays a
 * gate approval (never an invented kind).
 *
 * The exact rendered shape is pinned on the backend by
 * `PermissionCoordinatorTest.registrationReasonRendersTheExactShapeTheReviewSurfaceParses`
 * (act-execution), so a wording change breaks loudly instead of silently
 * dropping the kind/expiry row and the batch exclusion.
 */

/** The permission kind a normalized native ask belongs to (spec §6.3). */
export type NativePermissionKind = 'NATIVE_TOOL' | 'PLATFORM_MCP';

export interface NativePermissionAsk {
  requestId: string;
  toolName: string;
  kind: NativePermissionKind;
}

export const NATIVE_PERMISSION_REASON =
  /^Native permission request (\S+) from session \S+ for tool (\S+) \((NATIVE_TOOL|PLATFORM_MCP)\)$/;

export function nativePermissionOf(ask: Approval): NativePermissionAsk | null {
  const match = NATIVE_PERMISSION_REASON.exec(ask.reason ?? '');
  if (!match) return null;
  return { requestId: match[1], toolName: match[2], kind: match[3] as NativePermissionKind };
}

/** The kind pill every pending surface renders for a normalized native ask. */
export function NativePermissionKindPill({ permission }: { permission: NativePermissionAsk }) {
  return (
    <Badge variant="destructive" className="text-[12px]! leading-[18px]!">
      Native permission · {permission.kind}
    </Badge>
  );
}

/**
 * The operator-facing sentence for a native permission ask. The raw
 * registration reason carries request/session correlation ids; the surfaces
 * name the tool and its target kind instead, and the request id stays behind
 * Copy reference. Risk and expiry come from {@link NativePermissionFacts}.
 */
export function nativePermissionSummary(permission: NativePermissionAsk): string {
  const surface = permission.kind === 'PLATFORM_MCP' ? 'platform MCP tool' : 'tool';
  return `The ${surface} ${permission.toolName} needs your permission before it runs`;
}

/**
 * The correlation facts of a normalized native ask — tool, request, risk and
 * expiry — rendered identically by every pending surface; the caller owns the
 * surrounding container so each surface keeps its own layout.
 */
export function NativePermissionFacts({
  ask,
  permission,
}: {
  ask: Approval;
  permission: NativePermissionAsk;
}) {
  return (
    <>
      {/* Task 07 fix: a native tool name can be a single unbroken `mcp__…`
          token far wider than its flex row. `wrap-anywhere` (overflow-wrap:
          anywhere) lets the value break mid-token and `min-w-0` lets the flex
          item shrink below its content, so the fact wraps instead of pushing the
          row past `flex-wrap`. Painted overflow is asserted only in a browser;
          `NativePermissionFacts` is a flex item here, so the fix lives on the
          value, not only on the wrapping parent. */}
      <span className="min-w-0 font-mono text-[12px] leading-[18px] wrap-anywhere text-muted-foreground">
        tool {permission.toolName}
      </span>
      <CopyReferenceButton
        size="xs"
        variant="outline"
        label="Copy request"
        reference={decisionRef(permission.requestId, 'permission request')}
      />
      {ask.riskTier && (
        <Badge variant="outline" className="border-warning/50 text-[12px]! leading-[18px]! text-warning">
          risk {ask.riskTier}
        </Badge>
      )}
      {ask.expiresAt && (
        <span className="text-[12px] leading-[18px] text-muted-foreground">
          expires {formatTimestamp(ask.expiresAt)}
        </span>
      )}
    </>
  );
}
