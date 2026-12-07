# C / Dense Operations — Full-Site UI Migration Plan

> **For agentic workers:** After explicit implementation authorization, use `superpowers:subagent-driven-development` or `superpowers:executing-plans` with the file ownership and gates below. This document is a planning deliverable, not permission to start coding, install packages, commit, push or open PRs.

**Goal:** Migrate every current dashboard page and shared visual surface to the selected C design language without changing the backend, authority model or runtime contracts.

**Architecture:** Keep the current React/Vite application, shadcn/Base UI primitives and assistant-ui runtime. Establish the shared foundation first, migrate file-disjoint page/domain workstreams, then remove legacy CSS and validate the integrated tree as one release. The exhaustive source ledger, not the sidebar alone, determines coverage.

**Tech Stack:** Existing React 19, TypeScript, Vite 6, Tailwind 4, Base UI, assistant-ui, TanStack Query, Vitest and Playwright. No new runtime dependency or sidecar.

**Spec:** [C Component Guideline](../specs/2026-12-06-ui-c-component-guideline.md) and [complete inventory](../specs/2026-12-06-ui-c-migration-inventory.md).

| Planning fact | Value |
|---|---|
| Status | Execution-ready planning package; implementation NOT STARTED |
| Task-level runbook | [25 numbered execution tasks](2026-12-06-ui-c-execution-tasks.md), with fixed interfaces, TDD seeds, exact commands and review checkpoints |
| Baseline | `fe7d2b94cb4d976d13e85d9e57a01cc9b29aef28`, inspected 2026-12-06 |
| Coverage | 12 destinations + 404 + embedded Settings; 115 non-test TSX files; two production CSS files |
| Delivery | One coordinated C release; no page group is presented as the completed full-site refresh |
| Current edits allowed | Markdown only |
| Runtime acceptance | NOT RUN for this proposal; prototype evidence is not production evidence |

## Global Constraints

- C is the only production direction; light mode is C's light counterpart; retain the user's existing theme preference.
- Root 16px; body 14/22px; page title 26/32px; default controls 32px; touch targets at least 44px; card radius 6px.
- Keep existing HSL-triple semantic colour interfaces until all consumers of an intentionally changed interface are updated together; this plan does not require changing that format.
- Preserve routes, query keys, API payloads, authority headers, event names, reducers, persisted conversation semantics and backend validation.
- Only UX-01 through UX-04 in the guideline authorize proposed frontend behaviour/accessible-copy changes; acceptance of the design package is still required.
- No backend changes, credentials relocation, voice/upload capability expansion, new permissions, new density-setting product feature or invented progress metric.
- One owner per existing file; common fixtures and test helpers count as shared files.
- No concurrent local builds, coverage runs or Playwright suites against the same stack/output directories.
- Do not weaken semantic tests to satisfy new markup. Explicitly revise only tests whose expected behaviour changes under a named UX rule.
- Do not delete an unreferenced wrapper, legacy file or branch merely because it appears unused; follow the specific disposition and cleanup gate.
- Commits, pushes, PR creation, merges, package installation and shared-environment actions need their own authorization.

## 1. Deliverables and dependencies

| Package | Result | Owner | Prerequisite | Release status |
|---|---|---|---|---|
| D0 — characterization | Source coverage, baseline states and preserved-contract checklist | Coordinator / QA | Design accepted | Internal evidence only |
| F1 — token foundation | C values, actual type/geometry and stable theme interface | F | D0 | Internal integration boundary |
| F2 — component foundation | Shared controls, feedback, overlays, shell and explicit UX repairs | F | F1 | Internal integration boundary |
| G — governed work | Overview, Ops, board, reviews, task drawer and housekeeping | G | F2 contracts frozen | Released only with the full bundle |
| A — agents and runs | Crew, Providers, Runs and agent surfaces | A | F2 contracts frozen | Released only with the full bundle |
| K — knowledge and reports | Knowledge, Memory, Reports and safe reader | K | F2 contracts frozen | Released only with the full bundle |
| C — conversations | Chat, Aria page/panel, assistant elements and chat diagrams | C | F2 + preserved G interfaces | Released only with the full bundle |
| W — workflows/configuration | Workflows, Jobs, Settings, Configure and credentials | W | F2 contracts frozen | Released only with the full bundle |
| F3 — cleanup | Legacy styling removed after its consumers migrate | F | G/A/K/C/W integrated | Full bundle |
| Q — integrated acceptance | Cross-page functional, visual, accessibility and live-contract evidence | Coordinator / QA | F3 | Required release gate |

```mermaid
flowchart LR
    D0[Characterize actual head] --> F1[C tokens and geometry]
    F1 --> F2[Shared components and shell]
    F2 --> G[Governed work]
    F2 --> A[Agents and runs]
    F2 --> K[Knowledge and reports]
    F2 --> C[Conversations]
    F2 --> W[Workflows and configuration]
    G --> F3[Single-owner CSS cleanup]
    A --> F3
    K --> F3
    C --> F3
    W --> F3
    F3 --> Q[Integrated QA and review]
    Q --> U[User release decision]
```

Five page/domain workstreams may operate concurrently only after F2 is accepted and their write sets are disjoint. A shared-file finding returns to its owner; consumers do not implement local forks. QA and planning can proceed while independent owners work, but the integration stack and its builds/E2E remain serial. The linked execution task plan defines the task-level code/test steps and fixed interfaces; this program document remains the authority for scope and integration gates.

F retires fully migrated, conflicting legacy selectors at each packet's integration checkpoint so that packet can actually become visually GREEN; F3 is the final complete audit, not permission to defer all cascade defects until the end. Page owners never edit global CSS or add override patches. Within C, migrate shared assistant elements (C4) before the consuming page/panel packets; preserve the same whole-file owners.

## 2. Frozen interfaces and high-risk seams

| Interface / seam | Source anchor | Contract to retain |
|---|---|---|
| Routes and lazy Aria page | [App.tsx:39–58](../../../agent-control-tower/act-dashboard/src/App.tsx#L39) | Same URLs and catch-all; no `/settings` route |
| Drawer and review transitions | [DrawerContext.tsx:61–99](../../../agent-control-tower/act-dashboard/src/components/DrawerContext.tsx#L61) | Correct selected object; task drawer and in-place review remain mutually exclusive; collapse returns to the task |
| Editable-field Escape handling | [DrawerContext.tsx:132–149](../../../agent-control-tower/act-dashboard/src/components/DrawerContext.tsx#L132), [ReviewWorkspace.tsx:57–111](../../../agent-control-tower/act-dashboard/src/components/ReviewWorkspace.tsx#L57) | Do not close an underlying layer or discard a draft |
| SSE answer stream | [api/aria.ts:129–220](../../../agent-control-tower/act-dashboard/src/api/aria.ts#L129) | POST SSE remains authoritative for the assistant turn |
| Operational events | [hooks/useWebSocket.ts:68–106](../../../agent-control-tower/act-dashboard/src/hooks/useWebSocket.ts#L68), [useLiveProgress.ts:6–38](../../../agent-control-tower/act-dashboard/src/components/main-chat/useLiveProgress.ts#L6) | Shared STOMP source, secondary progress and existing invalidation; no extra socket per component |
| Cancellation and replay | [MainChatPage.tsx:345–421](../../../agent-control-tower/act-dashboard/src/pages/MainChatPage.tsx#L345) | Abort SSE and request server cancellation when possible; failed cancellation stays visible; timeout is not a proven server stop |
| Native permission and clarification | [NativePermissionAsk.tsx:30–61](../../../agent-control-tower/act-dashboard/src/components/NativePermissionAsk.tsx#L30), [ReviewPanels.tsx:63–89](../../../agent-control-tower/act-dashboard/src/components/ReviewPanels.tsx#L63) | Preserve offered options, expiry/correlation and bulk exclusion; do not translate every ask into boolean approve/deny |
| Page tool registration | [decisionToolkit.tsx:45–48](../../../agent-control-tower/act-dashboard/src/components/chat/decisionToolkit.tsx#L45) | Same tool names/arguments; visual changes do not alter protocol classification |
| Page/panel state | [AriaPanel.tsx:706–768](../../../agent-control-tower/act-dashboard/src/components/AriaPanel.tsx#L706), [MainChatPage.tsx:548–608](../../../agent-control-tower/act-dashboard/src/pages/MainChatPage.tsx#L548) | Two reachable implementations; preserve each current capability and test shared handoff explicitly; do not assert pre-existing full parity |
| Image intake | [ariaAttachments.ts:3–8](../../../agent-control-tower/act-dashboard/src/components/ariaAttachments.ts#L3) | Panel limits, format checks, retry and pre-stream restoration; no new main-page upload feature |
| Credential placement | [ConfigureModal.tsx:154–171](../../../agent-control-tower/act-dashboard/src/components/ConfigureModal.tsx#L154) | Qoder credential beside LLM Providers; Git credential under Runtime; remediation links retain their destination |
| Safe result rendering | [ReportContentViewer.tsx:23–34](../../../agent-control-tower/act-dashboard/src/components/ReportContentViewer.tsx#L23) | HTML stays sandboxed; Markdown stays sanitized; ReportsPage still owns its existing mutations |
| Legacy accent format | [OpsPage.tsx:29](../../../agent-control-tower/act-dashboard/src/pages/OpsPage.tsx#L29), [index.css:2206–2218](../../../agent-control-tower/act-dashboard/src/styles/index.css#L2206) | G removes its bare-colour consumer before F completes the semantic accent cutover |

These are source-derived preservation requirements. Existing tests are evidence producers when executed, not evidence that the migration already passed.

## 3. Task D0 — characterize the implementation head

**Files read:** the complete inventory ledger, current routes, both CSS files, existing component/page tests, `playwright.config.ts`, `vitest.config.ts`, `scripts/local-ci.sh` and the current harness setup. No production edits.

**Consumes:** accepted C guideline; the implementation head and approved local-stack access.

**Produces:** a reconciled inventory and a baseline review artifact under `docs/reviews/YYYY-MM-DD-ui-c-baseline.md`, with actual date and head recorded; sanitized committed evidence only. This report is a future implementation artifact, not created by this planning delivery.

- [ ] Re-run the inventory reconciliation command; account for every addition/deletion since `fe7d2b94`.
- [ ] Record actual route and embedded-overlay entry paths, including Configure's four tabs and both Aria implementations.
- [ ] Establish current unit/build/E2E results before editing; classify pre-existing failures, environment failures and unavailable live prerequisites.
- [ ] Capture each page and shared overlay in both themes with representative data, plus empty/error/long-content states where applicable.
- [ ] Separate synthetic component fixtures, deterministic harness workflows and real core/LLM evidence; never call a stubbed producer live.
- [ ] Record baseline capability gaps, especially main-page attachments/voice and cross-surface recovery; do not silently expand the migration to implement them.

**Acceptance:** no missing file owner; every planned state has a named fixture/producer and test target; unavailable live cases are NOT RUN, not fabricated.

## 4. Tasks F1 and F2 — establish the common foundation

### F1. Tokens, typography and geometry

**Modify later:** `src/styles/tokens.css`, `src/styles/index.css`, `src/styles/__tests__/tokens.test.ts`. F is the only owner of these files throughout the program.

**Consumes:** guideline Section 3 palette/scale; current HSL-triple consumers and theme preference.

**Produces:** a stable C theme interface, 16px root, 14px body, canonical geometry, dark/light pair and reduced-motion rules.

- [ ] Write failing rendered-style checks for the root, real shared buttons/fields, page/section text and both themes; source-string tests alone are insufficient.
- [ ] Populate C values while retaining HSL-triple representation and the existing public semantic names; add Tailwind bridges for the three new surface tokens.
- [ ] Remove the root 13px scale, duplicate unlayered paint/type/radius owners, and both default/light body gradients; set the intended C canvas and readable body independently.
- [ ] Establish 4/6/10px geometry roles, 32px controls, 44px touch targets and 48px minimum rows; do not clip wrapped content.
- [ ] Remove the duplicate unlayered radius owner when its existing global consumers are verified; retain the existing accent bridge until the G/F3 seam closes.
- [ ] Run targeted token tests and rendered foundation tests; inspect computed values and painted contrast on real controls.

**Acceptance:** G-TOKEN/G-TYPE for the shared foundation; palette and geometry do not depend on the order in which pages mount. Legacy page styling may still exist on the internal integration branch, but must not be reported as a shipped C page.

### F2a. Shared primitives and state patterns

**Modify later:** F-owned UI wrappers and `ConfirmDialog`, `ErrorNotice`, `StateNotice`, `MarkdownViewer`, `StatusBadge`, `RuntimeBadge`, `PageHeader`, `SectionCard` from the ledger.

**Fixed new-file contracts:** `src/components/ui/field.tsx`, `select.tsx`, `choice-control.tsx`, and `src/components/layout/FilterBar.tsx`; exact props, consumers and tests are defined in execution task02. Native checkbox/radio controls retain their current group semantics. Switch remains a guideline family, not a new production primitive without a current connected consumer. These files are proposed, not created by this documentation change; no registry/package installation is required merely to obtain a visual style.

**Consumes:** F1 tokens; existing props and callback semantics.

**Produces:** guideline C01–C17 and C19–C22 primitives/patterns, with documented variants and no page-owned alternatives.

- [ ] Add focused unit cases for busy/disabled/read-only, associated labels, error text, focus and correct callbacks before changing implementations.
- [ ] Consolidate button, input, badge/status and page/section variants; replace colour maps with the semantic roles while preserving enum meanings.
- [ ] Adopt the existing Tabs wrapper in actual consumers during their owner tasks, preserving orientation, keyboard selection and panel lifecycle. Keep ConfirmDialog's tested inline implementation and role while restyling it; AlertDialog is HOLD because portal/role replacement is not needed for this migration.
- [ ] Keep currently unreferenced Collapsible/ScrollArea on HOLD unless a concrete conversion needs them; no cleanup deletion is authorized here.
- [ ] Preserve sanitized Markdown and disclosed diagnostic paths; do not add unsafe raw-HTML rendering.
- [ ] Verify destructive Cancel-first focus, nested overlay priority and return to a durable opener in a real browser.

**Acceptance:** all relevant existing shared-component tests pass; new states have behaviour assertions; contrast/keyboard/touch checks pass. The API error-presentation and operator-session producers are unchanged.

### F2b. Shell, notifications and fallback

**Modify later:** the remaining F STYLE entries: Layout, layout components, Toast, NotificationBell and NotFoundPage. F PROTECT files change only if a reviewed integration seam requires it.

**Consumes:** F2a component interfaces; existing navigation, runtime health and notification event contracts.

**Produces:** one shell and global feedback language across every route; explicit UX-01 manual notification summaries.

- [ ] Write tests for the manual-dismiss policy before removing timed Toast expectations; preserve event routing, duplicate filtering and noise exclusion.
- [ ] Implement finite grouped summaries exactly as guideline Section 8 specifies: five visible groups, explicit access to remaining groups, stable focused controls, no automatic expiry and no false persisted-history claim.
- [ ] Convert navigation/chrome and connection banner without changing route groups, theme persistence, socket ownership or expanded-sidebar breakpoint.
- [ ] Preserve unknown provider/runtime/usage states; never promote a failed probe to a health verdict.
- [ ] Convert NotFoundPage and verify its return link in the same shell.
- [ ] Freeze exported props, shared variants and ownership before page workstreams begin; record intentional expectation changes under UX-01/02/03/04.

**Acceptance:** shell usable at 320/390/1024/1440 and 200% zoom; no FAB/send/control overlap; notification groups require manual dismissal; existing persisted mark-read behaviour remains independent.

## 5. Page/domain work packets

Each row is a separately reviewable unit within its owner stream. **Files** means the page module plus the explicitly named shared files; all other shared components are consumed, not edited. The exhaustive ledger controls any abbreviation.

### Common execution contract for every packet

- [ ] Add or extend the named page/domain tests for actual behaviour and the target state matrix; record a failing assertion before changing a behaviour.
- [ ] Replace the complete surface's visual composition, including inline forms, menus, tooltips, confirmations and detail branches—not just the page header.
- [ ] Consume F primitives; retain current handlers, API shapes, state lifetimes, query keys and test attributes.
- [ ] Verify valid/invalid input, pending/error recovery, empty/filtered/stale/partial states where the producer supports them, long content and authority refusal.
- [ ] Run the packet's unit tests and TypeScript check; request a scoped source review. No page stream runs shared-stack Playwright or global CSS cleanup.
- [ ] Hand off exact changed files, state/fixture coverage and any unresolved producer gap; the coordinator runs the packet's browser gates serially.

The checklist is mandatory for each packet; a completed header or token import is not a completed packet.

### G — governed work

| Packet | Files owned | Required outcome / preservation | Existing tests to extend and browser gate |
|---|---|---|---|
| G1 Overview and board | OverviewPage, ActivityTimeline, ExecutiveSummary, MorningBriefing, AttentionQueue, DecisionQueue, KanbanBoard, kanban/*, overview/* | Decision-first composition; honest aggregate states; complete card/lane/editor/bulk surfaces; native drag and mobile lane selection unchanged | `OverviewPage`/board/queue unit suites; `decision-first-overview`, `overview-dashboard`, `kanban-board`, `kanban-keyboard`, `kanban-hitl` |
| G2 Review and task detail | ReviewWorkspace, ReviewPanels, ReviewQueue, ApprovalToolDetails, DiffPreview, NativePermissionAsk, TaskDrawer | Correct selected task and evidence; native options/expiry; clarification vs approval; ask-less transitions; bulk exclusion; editable-field Escape; return focus | `ReviewPanels.test.tsx`, `ReviewWorkspace.test.tsx`, `TaskDrawer.test.tsx`; `review-decision-zone`, `core-permissions`, `approvals-decision-flow` |
| G3 Ops and housekeeping | OpsPage, HousekeepingPanel | Complete approval/run/activity/cleanup surfaces; preserve scan → preview → confirmed execution; migrate bare `var(--accent)` consumer for F3 | `OpsPage.test.tsx` and housekeeping suite; `ops-monitoring`, `ops-approval-surface`, `housekeeping-cleanup` |

**Cross-owner acceptance:** C Chat still consumes G ReviewQueue; C-native ask cards agree with G options and authority; A AgentTeam remains usable in Overview. No page-local replacement for a shared decision component.

### A — agents and execution records

| Packet | Files owned | Required outcome / preservation | Existing tests to extend and browser gate |
|---|---|---|---|
| A1 Crew and agent identity | CrewPage, AgentCard, AgentCatalog, AgentTeam | Cohesive roster/card/forms; correct capability/runtime/health distinctions; shared agent identity in Overview | `CrewPage.test.tsx` and agent component suites; `crew-crud`, `crew-telemetry`, `journey-crew-deploy-run` |
| A2 Agent detail | AgentDrawer | Complete drawer, activity, evidence and current operational controls; preserve backlog/live merging and selected run | AgentDrawer unit suites; `multi-agent-lifecycle`, `agent-dev-workflow-governance` |
| A3 Runs | RunsPage, including RunDetailView | Filters, start form, table, row actions and correct per-record detail; truthful missing usage and cancellation status | `RunsPage.live.test.tsx` and existing run units; `runs-page`, `observability-live`, `journey-agent-run-report` |
| A4 Providers | ProvidersPage | Read-only provider/core inventory; unknown and failed health probes remain distinct; actual configuration remedy | Existing provider tests; `adk-providers`, `core-execution-modes`, `config-knowledge-honesty` |

### K — knowledge, memory and reports

| Packet | Files owned | Required outcome / preservation | Existing tests to extend and browser gate |
|---|---|---|---|
| K1 Knowledge | KnowledgePage | Full library/review/editor composition, validation and provenance; retain existing review authority and version flows | `KnowledgePage.test.tsx`; `knowledge-review`, `journey-knowledge-promotion`, `config-knowledge-honesty` |
| K2 Memory | MemoryPage | All tabs, search/results, review and operator-session refusal; explicit empty/partial/unavailable states | `MemoryPage.test.tsx`; `memory-onboarding` plus new visual state cases |
| K3 Reports | ReportsPage, ReportContentViewer | List/detail and generate/amend/regenerate/archive controls retained; readable Markdown; sandboxed HTML; no result-body approval duplication | `ReportsPage.test.tsx`, `ReportContentViewer.test.tsx`; `reports-generation`, `journey-agent-run-report`; add explicit iframe-sandbox assertion |

### C — conversations and assistant surfaces

| Packet | Files owned | Required outcome / preservation | Existing tests to extend and browser gate |
|---|---|---|---|
| C1 Chat records and orchestration view | ChatPage, WorkflowStepper, DelegationTree | Consistent list/thread/review composition; current single-pane mobile flow; existing relationships and step evidence | `ChatPage.live.test.tsx`, `ChatPage.mobile.test.tsx`; `chat-smoke`, `mobile-flows`, workflow journey specs |
| C2 Main Aria page | MainChatPage, chat/AriaThread, main-chat/* visual files, components/chat/* | Readable assistant-ui page and stable composer; preserve runtime/provider/tool registration, history/replay, SSE abort + REST cancel, failure display | `MainChatPage.test.tsx` and tool UI suites; `aria-main-chat`, `aria-timeout-cancel`, `aria-conversation-id-regression` |
| C3 Floating Aria panel | AriaPanel, AriaActivityStrip, AriaApprovalCard, AriaClarificationCard, AriaProposalCard, SlashCommandMenu, aria/* | Complete panel/FAB/header/thread/composer/decision styling; image/paste/drop limits and draft recovery; no invented feature parity | `AriaPanel.test.tsx`, attachment/state suites; `aria-attachments`, `aria-engine-unification`, `aria-session-id`, `fab-send-overlap` |
| C4 Assistant element library | All 14 reachable `assistant-ui/elements/*` TSX files in the ledger | Consistent message, reasoning, tool, image/file/media, suggestion and icon-action styling; inspect which exports actually mount | Existing consumer tests plus new assistant state cases; C2/C3 integrated browser gate |

C PROTECT entries include AriaRuntimeProvider and decisionToolkit; a style migration does not rewrite the adapter or invent a voice adapter. File reachability of media/voice controls is not authorization to enable them. Full page/panel feature parity is out of scope; **visual consistency and preservation of current behaviour are in scope**.

### W — workflows, scheduled jobs and configuration

| Packet | Files owned | Required outcome / preservation | Existing tests to extend and browser gate |
|---|---|---|---|
| W1 Workflows and templates | WorkflowsPage, TemplatesPanel, RunTemplateModal, TemplateEditorModal | Complete workflow/step/template/list/editor/start surfaces; retain parameter validation and actual workflow linkage | Existing workflow/template units; `workflow-ui-interaction-e2e`, `workflow-template-e2e`, `workflow-validation-e2e`, `workflow-yaml-e2e`, `journey-workflow-yaml` |
| W2 Jobs | ScheduledJobsPage | Keyboard-correct create/edit dialog; schedule-type controls, cron preview, validation, toggles and pending states | `ScheduledJobsPage.test.tsx`; `scheduled-jobs-page` |
| W3 Configure and credentials | ConfigureModal, SettingsPage, SystemConfigPanel, RuntimeCredentialsCard, GitCredentialCard | All four tabs, inline panes, settings types, secret masking and lifecycle; preserve open-tab events, draft state and credential placement | `ConfigureModal.test.tsx`, `SettingsPage.test.tsx`, `RuntimeCredentialsCard.test.tsx` and config/credential units; `configure-modal-close`, `config-knowledge-honesty`, `core-permissions` |

### File ownership verification

G/A/K/C/W packets are subdivisions of the inventory, not independent ownership lists. An existing source file must remain with its inventory owner even if another packet renders it. QA-owned new/shared E2E files and browser fixtures, plus coordinator-owned mixed-domain unit suites, are not edited simultaneously by page streams. In particular, [QuickWins.test.tsx:5–6,111–149](../../../agent-control-tower/act-dashboard/src/pages/__tests__/QuickWins.test.tsx#L5) covers A-owned Runs and W-owned Workflows: the coordinator owns its changes, revises its short-UUID expectation under UX-03, and preserves the stale/terminal-status assertions. Before fan-out, register any other unit suite whose subjects span multiple page/domain owners with that same coordinator; ordinary imports of F primitives/providers do not change a single-domain suite's owner.

## 6. Task F3 — close the cascade and remove legacy styling

**Modify later:** `src/styles/index.css`, `src/styles/tokens.css` if the final accent bridge changes, and F's related tests. Domain files remain with their owners.

**Consumes:** all STYLE packets integrated; zero unresolved cross-owner contract changes; G3's accent consumer migrated.

**Produces:** one effective design system, not token classes overridden by legacy selectors.

- [ ] Enumerate selectors and custom-property consumers from the integrated tree; distinguish styling, test hooks, dynamically constructed classes and nonvisual state hooks.
- [ ] Remove each legacy page/overlay/button/panel/gradient block only after its live consumers use C components.
- [ ] Close the accent seam atomically: no bare `var(--accent)` colour consumer remains; remove the legacy unlayered owner; make the Tailwind accent mapping consume the semantic HSL triple.
- [ ] Retain required nonvisual layout, scrollbar, global accessibility and theme bridge rules; do not delete a hook merely because its old styling disappears.
- [ ] Do not schedule deletion of historical `main-chat.css`, `chat-flow.css` or similar files: they are already absent at the baseline. Re-inventory instead of replaying the old Wave 2 cleanup list.
- [ ] Verify styles with the actual cascade and both themes, then run the complete integrated frontend gate.

**Acceptance:** no legacy selector changes the intended C appearance; no new `!important` patchwork; current source file dispositions are reconciled. An unused library wrapper remains HOLD unless its deletion is explicitly approved separately.

## 7. Named new acceptance producers

The following are **proposed test files to create during implementation**. They do not exist as evidence for this documentation delivery. QA is the sole writer of every new E2E file; domain owners supply fixtures/cases and review the result, but never edit the shared suite concurrently.

| Proposed file | Owner | Cases it must actually execute |
|---|---|---|
| `e2e/ui-c-foundation.spec.ts` | QA (sole writer; F supplies cases/review) | Real computed root/body/control/radius values; dark/light tokens; touch targets; painted foreground/background contrast, including input borders against card/canvas/muted/selected surfaces; reduced motion |
| `e2e/ui-c-page-matrix.spec.ts` | QA | All 12 destinations, 404 and embedded Settings; correct heading/primary action; representative populated + empty + error/long states; contained overflow |
| `e2e/ui-c-overlays.spec.ts` | QA (sole writer; F/G/A/W supply cases/review) | Configure four tabs, task/agent drawers, nested destructive confirmation, notification stack/centre; focus trap, Escape priority and durable opener |
| `e2e/ui-c-chat-preservation.spec.ts` | QA (sole writer; C supplies cases/review) | Page/panel handoff, draft retention, producer-correct pending/error/cancel/replay, attachment rejection/restoration where implemented, no FAB/composer overlap |
| `e2e/ui-c-governance-seams.spec.ts` | QA (sole writer; G/C supply cases/review) | Native options vs boolean approval, clarification, external settlement, per-item busy states, correct selected record and read-only result boundary |
| Existing `src/components/__tests__/Toast.test.tsx` | F | Manual dismissal, finite grouping, duplicate filtering, focused-group stability, overflow disclosure and independent persisted mark-read behaviour |
| Existing `src/components/__tests__/ReportContentViewer.test.tsx` | K | In jsdom, assert the empty `sandbox` attribute, chosen HTML/Markdown path and sanitization-facing markup; do not claim browser isolation or painted overflow |
| `e2e/ui-c-report-boundary.spec.ts` | QA (sole writer; K supplies cases/review) | In a real browser, harmless hostile-HTML sentinels cannot mutate the parent context; sandbox remains empty; wide HTML/Markdown/code content stays within its reader; preserve existing report-page actions |
| Existing domain/component suites | Respective owner | Each intentional UX change and newly exposed branch; semantic actions remain pinned |

### Required state-fixture register

QA records this register before implementing the corresponding test, using actual project fixture names and producer paths rather than invented endpoints.

| Case | Producer requirement | Assertion |
|---|---|---|
| Empty | Successful authoritative empty response or real empty workflow state | Empty message, no error, correct existing next action |
| Loading | Controlled pending request | Named loading state; unknown metrics not zero |
| Error / stale / partial | Existing API/query-state failure paths | Retained data/draft; actual remedy; no contradictory success |
| Busy / duplicate | Controlled in-flight domain mutation | Affected action deduplicated; unrelated item still operable |
| Authority denied | Existing refusal envelope/operator-session handling | Mutation refused; explanation and permitted read paths remain |
| Native ask / expiry | Real permission producer or existing deterministic harness | Exact offered options, correct correlation, expiry/settlement state |
| Long / mixed-language | Synthetic presentation fixture in unit/browser tier, clearly labelled | Wrapping and action reachability; no technical-ID fallback |
| Live answer / cancel | Real core/SSE producer and server cancellation path | Streaming/replay/cancel behaviour, not a fabricated card or timer |
| Touch / keyboard / zoom | Real browser input and viewport/zoom state | Focus order, touch target, no clipped content or document overflow |

Synthetic presentation data is valid for component layout tests. It is not valid evidence of a live approval, credential minting, core execution or backend event. Do not seed a real database by bypassing the system pipeline merely to make a screenshot pass.

## 8. Verification commands and prerequisites

All commands in this section are **future implementation gates**, not executed as part of this documentation-only task. Run from the task worktree root unless a subshell is shown; never change into the original checkout.

### 8.1 Preflight

1. Record implementation SHA, worktree, actual `node --version`, `pnpm --version`, package/lockfile state and installed browser availability.
2. Reconcile the inventory and existing test filenames against that SHA.
3. Use an approved isolated deterministic stack for browser mutation cases. Follow the current [Start Stack recipe](../../../.github/actions/start-stack/action.yml#L50): generate per-run synthetic operator/peer/Qoder credentials, launch `CoreE2eApplication` with isolated work/data roots and process transport, and complete `CoreE2eSetup` against that same backend. Do not treat a plain backend health response as completed harness setup. Live core cases require separately approved runtime/credentials and cost scope.
4. Export `BASE_URL` (frontend), `API_URL` (backend origin only, without `/api/v1`) and `LOCAL_CI_HEALTH_URL` for that one isolated stack. [fixtures.ts:22](../../../agent-control-tower/act-dashboard/e2e/fixtures.ts#L22) otherwise sends fixture traffic to localhost:8080 independently of the browser URL. Require `ARIA_OPERATOR_BEARER_TOKEN`, `ARIA_PEER_CONTROL_TOKEN` and `ARIA_E2E_QODER_CREDENTIAL` from the same harness setup; never print or commit their values.
5. Start the frontend with `VITE_BACKEND_PORT` matching `API_URL` and verify the actual running Vite/preview proxy configuration before fixtures mutate data. Merely exporting the variable after startup is not a check. Confirm browser and direct-API access reach the same fixture records through the approved setup flow. Browser-driven decisions must use the existing `establishOperatorSession` helper; possession of the bearer environment variable alone does not establish a browser cookie/CSRF session.
6. Playwright configuration does not start a server. Do not reuse the old prototype preview, a stale worktree server, or a shared live database as a substitute for the implementation under test.
7. Do not install packages automatically. `scripts/local-ci.sh frontend` invokes `pnpm install --frozen-lockfile`; installation permission must already exist before calling it.

### 8.2 Owner inner loop

Use current dependencies; one owner per worktree. Choose the actual existing test path for the packet being edited:

```bash
(cd agent-control-tower/act-dashboard && pnpm test src/components/__tests__/ConfirmDialog.test.tsx)
(cd agent-control-tower/act-dashboard && pnpm exec tsc --noEmit)
```

The first command is the concrete F2 dialog example. The page packet tables name the corresponding existing suites; list/verify their full paths before executing. No page stream runs full coverage, `pnpm build`, Maven or shared-stack Playwright concurrently with another stream's gate.

### 8.3 Coordinator frontend gate

With dependencies already installed, this is the direct no-install equivalent of the test/build portion of the local frontend lane:

```bash
(cd agent-control-tower/act-dashboard && pnpm test -- --coverage)
(cd agent-control-tower/act-dashboard && pnpm build)
```

After installation permission is granted, the existing repository lane is:

```bash
bash scripts/local-ci.sh frontend
```

Do not weaken the existing coverage ratchet. Coverage numbers do not establish state completeness.

### 8.4 Coordinator browser gates

Check the actual verified stack, then run the new C suite after those proposed files exist:

```bash
: "${BASE_URL:?Set BASE_URL to the verified implementation frontend}"
: "${API_URL:?Set API_URL to the same isolated backend origin, without /api/v1}"
: "${LOCAL_CI_HEALTH_URL:?Set LOCAL_CI_HEALTH_URL to that backend health endpoint}"
: "${VITE_BACKEND_PORT:?Verify the running frontend was started with this backend port}"
: "${ARIA_OPERATOR_BEARER_TOKEN:?Complete synthetic operator harness setup first}"
: "${ARIA_PEER_CONTROL_TOKEN:?Complete synthetic peer harness setup first}"
: "${ARIA_E2E_QODER_CREDENTIAL:?Complete synthetic Qoder harness setup first}"
export BASE_URL API_URL LOCAL_CI_HEALTH_URL VITE_BACKEND_PORT
export ARIA_OPERATOR_BEARER_TOKEN ARIA_PEER_CONTROL_TOKEN ARIA_E2E_QODER_CREDENTIAL
node -e 'const a=new URL(process.env.API_URL), h=new URL(process.env.LOCAL_CI_HEALTH_URL); if(a.pathname!=="/" || a.search || a.hash || a.origin!==h.origin || a.port!==process.env.VITE_BACKEND_PORT) throw new Error("Isolated API, health and configured proxy origins are not aligned");'
curl -fsS "$LOCAL_CI_HEALTH_URL"
(cd agent-control-tower/act-dashboard && CI=true pnpm exec playwright test \
  e2e/ui-c-foundation.spec.ts e2e/ui-c-page-matrix.spec.ts \
  e2e/ui-c-overlays.spec.ts e2e/ui-c-chat-preservation.spec.ts \
  e2e/ui-c-governance-seams.spec.ts e2e/ui-c-report-boundary.spec.ts \
  --project=chromium --workers=1)
```

Then run the complete existing browser suite, not only new visual cases:

```bash
(cd agent-control-tower/act-dashboard && CI=true pnpm exec playwright test --project=chromium --workers=1)
```

The existing combined browser/API lane is available when its full harness prerequisites and live-test authorization are satisfied:

```bash
bash scripts/local-ci.sh e2e
```

`local-ci.sh e2e` checks the health endpoint and uses one worker. It does not start the stack. A skipped real-LLM case remains NOT RUN even when the process exits successfully. Do not claim API/core/sandbox verification from browser-only rendering cases.

### 8.5 Pre-handoff scope check

```bash
git status --short
git diff --stat
git diff --check
```

For the eventual implementation, inspect staged and untracked files as well as committed changes. `local-ci.sh affected` compares its base with `HEAD` and does not include unstaged work; do not use it alone to validate an uncommitted worktree. Once authorized commits exist, run the affected lane against a verified base and separately run its requested E2E tier.

Backend unit/integration tiers are NOT RUN for a frontend-only migration unless an unexpected backend/packaging change is separately authorized. A need to change a backend producer is a scope gate, not permission to widen this plan silently.

## 9. Integrated acceptance checklist

| Gate | Required evidence | Failure handling |
|---|---|---|
| Coverage | 115-file ledger reconciled to actual head; all routes/embedded overlays owned; ADOPT/HOLD dispositions explicit | Stop if a new file or surface is missing |
| Visual consistency | All destination pages, 404, Settings and overlay states in both C themes | Return incomplete whole surfaces to their owner |
| Responsive | 320, 390, 1024 and 1440px; coarse-pointer targets; 200% zoom | Fix real overflow/focus/touch issue, not screenshot masking |
| State coverage | Named applicable states and producers; no blanket all-clear after failed queries | Missing producer is NOT VERIFIED and a named follow-up |
| Shared seams | G/C approval parity, A/G agent context, C/F authority notice, W/F remediation navigation | Fix the owning component, not consumer-specific forks |
| Chat/runtime preservation | Existing deterministic cases plus authorized live producer/cancel/replay checks | Distinguish model/runtime/environment failures from UI regression |
| Security boundary | Sanitization, iframe sandbox, secret masking, authority headers and read-only result ownership preserved | Block release on a regression |
| UX changes | UX-01–04 expectations explicitly implemented and tested; no unrelated behaviour changes | Reopen design scope if additional behaviour is required |
| Cascade cleanup | Painted styles match C; old hooks no longer carry legacy visuals | F owns cleanup; no new `!important` workaround |
| Integrated regression | Full frontend unit/coverage/build and browser suite on the same final tree | No final PASS from per-stream green results alone |

Evidence belongs in dated `docs/reviews/` artifacts. Only reference screenshot/log/HAR files committed with the report after removing secrets and personal deployment details. Record the exact SHA, theme, viewport, fixture/producer and observed result. Empty evidence cells mean NOT VERIFIED; a design diagram, source-string assertion or prototype screenshot is not a production pass.

### 9.1 Independent visual and behavioural review loop

1. Freeze the integrated head and build a clean, isolated stack. Bind every capture to that head, backend/frontend health, browser, viewport, theme and migration/API-seeded data provenance.
2. Capture the same page/overlay/state matrix for four independent read-only reviewers, each using a different installed UI lens: `ui-ux-pro-max`, `design-system`, `ui-styling`, and `design`. Reviewers inspect the same images without coordinating their conclusions; they do not edit source or operate the shared stack.
3. Each finding names severity, screen/region, observed defect and acceptance criterion. Screenshot-only reviewers mark interaction/focus/contrast claims they cannot establish as NOT VERIFIED rather than guessing.
4. Deduplicate findings and route every Critical/High defect to its owning workstream. Keep the QA input frozen; fix writers and QA readers do not share a mutable worktree.
5. Re-run local gates after fixes, capture the same matrix from the new exact head, and repeat the same four review lenses. A missing lens is NOT RUN; an earlier-head PASS does not survive a fix automatically.
6. Use an independent Desktop/peer QA seat for real keyboard/UI/API/core flows when available. Its source access is read-only; it may use its own approved isolated stack but must not restart shared services, modify credentials or delete user data.
7. Release readiness requires no unresolved Critical/High visual findings, passing integrated functional gates, and explicitly reported unverified live prerequisites. Four screenshot reviews do not substitute for behavioural acceptance.

This loop is future implementation acceptance. The current documentation-only delivery does not start a stack or claim these visual reviews have run.

## 10. Integration, rollback and release boundaries

- Integrate reviewed workstreams into one integration branch in a fixed recorded order; re-run the combined-tree seams after all streams land.
- Keep the currently shipped UI unchanged until the full C bundle passes; no partial-wave “full replacement” announcement.
- Use bounded, reviewed commits only after commit authorization; keep history linear according to repository/user policy.
- Roll back a failed integration unit with a reviewed revert, not a hard reset, forced push or deletion of another worktree's changes.
- No feature flags or long-lived dual design systems are required. Temporary legacy styling exists only within the unshipped integration sequence and must close at F3.
- The user decides when to authorize implementation and later publication/merge. This plan authorizes neither.

## 11. Planning completion criteria

This documentation package is complete when the guideline, source ledger, page matrix, owners, dependencies, explicit UX deltas and acceptance producers are internally consistent and source-linked. It does **not** claim the 115 files have been migrated, that the current UI passes C acceptance, or that all prototype interactions exist in the product.

Next approval boundary: review this package, then explicitly authorize implementation against the current source head. Until then, the deliverable remains Markdown only.
