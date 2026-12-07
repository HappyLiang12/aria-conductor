# C UI Migration — Page and Shared-Component Inventory

| Coverage | Baseline at `fe7d2b94` |
|---|---|
| Navigation destinations | 12 |
| Additional page modules | 404 fallback + embedded Settings = 14 page files in total |
| Non-test TSX source files | 115: 97 under components, 14 pages, 2 chat, 2 root |
| Static reachability | 111 reachable from `main.tsx`; 4 currently unreferenced wrapper candidates |
| Production CSS files | `src/styles/tokens.css`, `src/styles/index.css`; historical flow CSS files are already absent |
| Ownership | F 37; G 20; A 7; K 4; C 37; W 10; total 115 |
| Disposition | Inventory and plan only. Nothing in this table is marked migrated |
| Related documents | [Guideline](2026-12-06-ui-c-component-guideline.md), [migration plan](../plans/2026-12-06-ui-c-migration-plan.md) |

## 1. Scope and classification

All `src/` paths below are relative to `agent-control-tower/act-dashboard/`.

- **STYLE**: migrate the visible surface to the guideline; keep its domain contract.
- **PROTECT**: retain runtime/context/registration behaviour; change only if a separately reviewed presentation seam requires it.
- **ADOPT**: existing but currently unreferenced wrapper; connect it only through the named consumer task and parity tests.
- **HOLD**: currently unreferenced; retain without shipping a new feature or deleting it under this plan.

Reachability is source evidence, not proof that every exported member renders. The static inspection followed `.ts` intermediaries, value imports/re-exports, the `@/` alias and literal dynamic imports. The route's lazy import is at [App.tsx:20](../../../agent-control-tower/act-dashboard/src/App.tsx#L20). Multi-component files cover **all** their local components and exports: a row for ConfigureModal includes SkillsPane and RuntimePane; a row for ReviewPanels includes its decision and outcome subcomponents.

### Workstream owners

| Owner | Boundary | Depends on |
|---|---|---|
| F — foundation and shell | Tokens, global CSS, shared primitives, layout, notices, notifications, root wiring, 404 | Approved guideline and baseline fixtures |
| G — governed work | Overview, Ops, board, review, task drawer, native asks, housekeeping | F interfaces |
| A — agents and execution records | Crew, Providers, Runs, Agent surfaces | F interfaces; preserved G/C shared contracts |
| K — knowledge and reporting | Knowledge, Memory, Reports, report reader | F interfaces; preserved G/C shared contracts |
| C — conversations and assistant | Both chat routes, floating panel, assistant-ui elements, chat trees/steps | F interfaces; G-owned review/permission contracts |
| W — workflows and configuration | Workflows, Jobs, embedded Settings, Configure, credentials, template editors | F interfaces |

F is the sole global-CSS cleanup owner. It removes/narrows fully migrated conflicting selectors at each packet's integration checkpoint and performs the final audit after all streams integrate; it never waits until the end to excuse a visually broken packet. This does not grant page streams permission to edit `index.css`. Cross-stream use of a file does not create a second owner.

## 2. Complete page matrix

Route source: [App.tsx:39–58](../../../agent-control-tower/act-dashboard/src/App.tsx#L39). Embedded configuration source: [ConfigureModal.tsx:150–172](../../../agent-control-tower/act-dashboard/src/components/ConfigureModal.tsx#L150).

| Surface / page module | Owner | C target composition | Must retain / exercise | Existing E2E anchors |
|---|---|---|---|---|
| `/` — OverviewPage | G | PageHeader → honest KPI strip → decision/recovery queues → board → supporting summaries/activity | Authoritative all-clear; locked queue ordering; per-item pending; task/review/agent drill-in; mobile lane selection | `decision-first-overview`, `overview-dashboard`, `kanban-board`, `kanban-hitl`, `review-decision-zone` |
| `/crew` — CrewPage | A | Header + roster filters; consistent AgentCard/Catalog; shared forms and confirmations | Create/edit/retire; capability/runtime/health distinctions; selection and agent detail | `crew-crud`, `crew-telemetry`, `journey-crew-deploy-run`, `multi-agent-lifecycle` |
| `/providers` — ProvidersPage | A | Read-only provider inventory with clear health/runtime evidence | No invented provider mutation; unknown is not unhealthy; configuration remedy points to its actual location | `adk-providers`, `core-execution-modes`, `config-knowledge-honesty` |
| `/runs` — RunsPage | A | Header + status/agent filters + readable table + selected detail | Start/pause/resume/cancel where supported; correct record context; unknown usage; replay/error evidence | `runs-page`, `observability-live`, `journey-agent-run-report` |
| `/ops` — OpsPage | G | Actionable approvals, execution list, activity and housekeeping; no competing primary blocks | Native asks and clarification differences; housekeeping dry-run/confirmation; actual runtime states | `ops-monitoring`, `ops-approval-surface`, `core-permissions`, `housekeeping-cleanup` |
| `/knowledge` — KnowledgePage | K | Library/filter/table or list; readable review/editor surface; provenance/diff disclosure | Existing CRUD/review/version actions; validation and operator refusal; no made-up attribution | `knowledge-review`, `journey-knowledge-promotion`, `config-knowledge-honesty` |
| `/memory` — MemoryPage | K | Consistent tabs, result tables, review/provenance detail and authority notice | Existing recall/filter/review actions; scope/sensitivity distinctions; empty vs unavailable | `memory-onboarding` plus existing MemoryPage unit cases |
| `/reports` — ReportsPage | K | Report list + readable selected body; owned generation/amendment controls | Generate/amend/regenerate/archive remain; body iframe stays sandboxed; correct HTML/Markdown rendering | `reports-generation`, `journey-agent-run-report` |
| `/aria` — MainChatPage | C | Conversation selection + assistant-ui thread + stable composer + bounded progress/decisions | SSE authority, REST history/replay/cancel, failed-history exclusion, conversation handoff, draft stability | `aria-main-chat`, `aria-timeout-cancel`, `aria-conversation-id-regression` |
| `/chat` — ChatPage | C | Responsive conversation list/thread; review context; step/delegation disclosure | Current two-pane/mobile switching, selected run/thread, ReviewQueue integration, live events | `chat-smoke`, `mobile-flows`, workflow journey specs |
| `/workflows` — WorkflowsPage | W | Workflow/step cards and template selection using shared form/dialog anatomy | Current template parameters, create/edit/start flows, validation, step ordering, YAML handoff | `workflow-ui-interaction-e2e`, `workflow-template-e2e`, `workflow-validation-e2e`, `journey-workflow-yaml` |
| `/scheduled-jobs` — ScheduledJobsPage | W | Schedule cards/list, filters and keyboard-correct create/edit dialog | One-shot vs recurring, cron validation/preview, toggle/edit/delete and pending states | `scheduled-jobs-page` |
| `*` — NotFoundPage | F | Plain 404 state with a real return link inside the same shell | Correct fallback route and keyboard navigation; no obsolete `.panel/.btn` look | `unknown-route` |
| Configure → LLM Providers — SettingsPage | W | Grouped provider forms/table and explicit save/test/activate controls | All existing settings actions and secret handling; remains embedded, no new URL | `configure-modal-close`, `config-knowledge-honesty` and SettingsPage unit cases |

E2E names above are basenames under `e2e/` with `.spec.ts`; they are existing anchors, not claims of complete C visual coverage or executed results.

## 3. Global and cross-page surfaces

| Surface | Owner | Required migration scope | Critical seam |
|---|---|---|---|
| Shell / sidebar / topbar / mobile nav | F | Navigation, runtime evidence, connection banner, theme, focus and gutters | Expanded default at 1100px; preserve explicit toggle and main-chat height measurement |
| TaskDrawer | G | Chrome, tabs, current task/run/evidence and owned decision controls | Task ↔ in-place ReviewWorkspace transition; preserve action ownership |
| AgentDrawer | A | Agent identity, live activity, current existing controls and evidence | Backlog/live merging, selected agent/run, accurate stop/order feedback |
| ConfigureModal | W | Four tabs: Skills, LLM Providers, System Config, Runtime; all inline subcomponents and footer | Skills is a read-only catalogue; no fabricated permission editor; preserve event-driven tab entry |
| RuntimeCredentialsCard / GitCredentialCard | W | Masking, input, pending/test/store/removal messages and confirmations | Qoder credential stays with LLM Providers; Git credential stays under Runtime |
| Floating Aria panel / FAB | C | FAB, panel header, thread, composer, approvals, clarification, proposals, activity and attachments | A separate production implementation from `/aria`, not an unused duplicate |
| Toast / NotificationBell | F | Shared notification visual language; explicit manual-dismiss transition | Toast dismissal and persisted mark-read remain different operations |
| ConfirmDialog and primitive dialogs/sheets | F | Common focus, naming, action hierarchy and nesting contract | Domain owner supplies consequence and mutation; F does not rewrite its authority |
| ReviewQueue / ReviewPanels / NativePermissionAsk | G | Shared decision/evidence appearance in every consumer | Used by Chat/Ops/Task/board consumers; no duplicated fork in C |
| AriaApprovalCard / Clarification / Proposal and registered tool UIs | C | Panel/page decision appearance and truthful state labels | Native option/expiry/correlation semantics must remain consistent with G consumers |
| MarkdownViewer / ReportContentViewer / DiffPreview | F / K / G respectively | Typography, safe content boundaries, long/wide content, copy/read actions | Renderer ownership is by file; shared consumers preserve existing props and sanitization |
| Template editors and RunTemplateModal | W | Fields, validation, parameters, dialogs and confirmations | Template source and actual runnable workflow remain linked |

### Known capability boundaries

| Boundary | Source evidence | Migration treatment |
|---|---|---|
| Panel image intake is implemented | [ariaAttachments.ts:3–8](../../../agent-control-tower/act-dashboard/src/components/ariaAttachments.ts#L3), [AriaComposer.tsx:55–96](../../../agent-control-tower/act-dashboard/src/components/aria/AriaComposer.tsx#L55) | Preserve picker/paste/drop, JPEG/PNG/WebP, five-image / 4 MiB individual / 10 MiB aggregate limits and pre-stream draft restoration |
| Main-page composer is a separate implementation | [MainChatPage.tsx:548–608](../../../agent-control-tower/act-dashboard/src/pages/MainChatPage.tsx#L548) | Do not claim existing attachment or recovery parity; record and compare its actual capabilities |
| Runtime has no voice adapter registration in the inspected provider | [AriaRuntimeProvider.tsx:22–26](../../../agent-control-tower/act-dashboard/src/chat/AriaRuntimeProvider.tsx#L22) | Generic voice/media exports do not authorize a new voice feature; preserve only connected capabilities |
| Report body isolation is explicit | [ReportContentViewer.tsx:23–27](../../../agent-control-tower/act-dashboard/src/components/ReportContentViewer.tsx#L23) | Assert `sandbox=""` remains; report-page generation/amendment controls are not removed |
| Review Escape preserves editable fields | [ReviewWorkspace.tsx:57–111](../../../agent-control-tower/act-dashboard/src/components/ReviewWorkspace.tsx#L57) | Do not replace with a universal close-on-Escape handler |

## 4. Source-file ownership ledger

Every current non-test TSX appears exactly once in this section. Whole-file ownership includes internal functions, compound exports, inline dialogs and render branches. The ledger is an exhaustive file boundary, not a claim that there are exactly 115 visible widgets.

| Owner | Source path | Disposition / contract |
|---|---|---|
| F | `src/main.tsx` | PROTECT — entry and CSS import |
| F | `src/App.tsx` | PROTECT — routes, lazy boundary and providers |
| F | `src/components/Layout.tsx` | STYLE — shell, connection banner; protect context/height behaviour |
| F | `src/components/DrawerContext.tsx` | PROTECT — selected objects, review transitions and Escape ownership |
| F | `src/components/layout/AmbientInvalidation.tsx` | PROTECT — shared event invalidation, no extra socket |
| F | `src/components/layout/AppSidebar.tsx` | STYLE — grouped navigation, collapsed/expanded states |
| F | `src/components/layout/MobileNav.tsx` | STYLE — narrow navigation and active destination |
| F | `src/components/layout/ShellTopBar.tsx` | STYLE — identity, runtime evidence, counters and theme |
| F | `src/components/layout/PageHeader.tsx` | STYLE — shared page hierarchy and action slot |
| F | `src/components/layout/SectionCard.tsx` | STYLE — titled object/section composition |
| F | `src/components/ConfirmDialog.tsx` | STYLE — retain Cancel-first focus and callback semantics |
| F | `src/components/ErrorNotice.tsx` | STYLE — preserve presentation/remedy producers |
| F | `src/components/StateNotice.tsx` | STYLE — honest shared states |
| F | `src/components/MarkdownViewer.tsx` | STYLE — reading hierarchy; protect sanitization |
| F | `src/components/RuntimeBadge.tsx` | STYLE — evidence-based core/mode |
| F | `src/components/StatusBadge.tsx` | STYLE — semantic state mapping |
| F | `src/components/Toast.tsx` | STYLE + UX-01 — manual dismissal and bounded burst handling |
| F | `src/components/NotificationBell.tsx` | STYLE — preserve persisted read semantics |
| F | `src/pages/NotFoundPage.tsx` | STYLE — fallback state and real return link |
| F | `src/components/ui/alert.tsx` | STYLE — alert anatomy and tones |
| F | `src/components/ui/avatar.tsx` | STYLE — identity fallback and geometry |
| F | `src/components/ui/badge.tsx` | STYLE — semantic badge variants |
| F | `src/components/ui/button.tsx` | STYLE — action hierarchy, size and interaction states |
| F | `src/components/ui/card.tsx` | STYLE — card/header/content/footer anatomy |
| F | `src/components/ui/dialog.tsx` | STYLE — accessible modal foundation |
| F | `src/components/ui/dropdown-menu.tsx` | STYLE — menu geometry and focus |
| F | `src/components/ui/input.tsx` | STYLE — label integration and field states |
| F | `src/components/ui/separator.tsx` | STYLE — neutral hierarchy |
| F | `src/components/ui/sheet.tsx` | STYLE — shared overlay surface |
| F | `src/components/ui/sidebar.tsx` | STYLE — primitive shell geometry; preserve controlled state |
| F | `src/components/ui/skeleton.tsx` | STYLE — loading and reduced motion |
| F | `src/components/ui/textarea.tsx` | STYLE — multiline input and touch type |
| F | `src/components/ui/tooltip.tsx` | STYLE — supplemental help and keyboard access |
| F | `src/components/ui/alert-dialog.tsx` | HOLD — retain unreferenced wrapper; execution plan keeps ConfirmDialog's tested inline role/focus contract |
| F | `src/components/ui/collapsible.tsx` | HOLD — unreferenced wrapper; no automatic new consumer or deletion |
| F | `src/components/ui/scroll-area.tsx` | HOLD — unreferenced wrapper; use only for a demonstrated consumer need |
| F | `src/components/ui/tabs.tsx` | ADOPT — existing unreferenced wrapper for actual converted tab consumers |
| G | `src/pages/OverviewPage.tsx` | STYLE — decision-first composition |
| G | `src/pages/OpsPage.tsx` | STYLE — operations and recovery surfaces |
| G | `src/components/ActivityTimeline.tsx` | STYLE — bounded, truthful activity |
| G | `src/components/ExecutiveSummary.tsx` | STYLE — reduce competing hierarchy, retain honest values |
| G | `src/components/MorningBriefing.tsx` | STYLE — briefing content and source states |
| G | `src/components/AttentionQueue.tsx` | STYLE — recovery items and real remedies |
| G | `src/components/DecisionQueue.tsx` | STYLE — per-item decisions and locked ordering |
| G | `src/components/KanbanBoard.tsx` | STYLE — board and all inline editors/bulk controls |
| G | `src/components/kanban/BoardColumn.tsx` | STYLE — lane state and responsive layout |
| G | `src/components/kanban/KanbanCard.tsx` | STYLE — card identity, transitions and detail |
| G | `src/components/overview/KpiRow.tsx` | STYLE — source-aware metric strip |
| G | `src/components/overview/QueueSection.tsx` | STYLE — queue heading/body/state composition |
| G | `src/components/ReviewWorkspace.tsx` | STYLE — in-place review and return context |
| G | `src/components/ReviewPanels.tsx` | STYLE — all decision/outcome panels; protect action semantics |
| G | `src/components/ReviewQueue.tsx` | STYLE — shared review surface consumed by Chat |
| G | `src/components/ApprovalToolDetails.tsx` | STYLE — disclosed tool evidence |
| G | `src/components/DiffPreview.tsx` | STYLE — safe readable diff |
| G | `src/components/NativePermissionAsk.tsx` | STYLE — native options, expiry and scope |
| G | `src/components/TaskDrawer.tsx` | STYLE — complete task drawer including owned controls |
| G | `src/components/HousekeepingPanel.tsx` | STYLE — preview, selection, confirmation and result |
| A | `src/pages/CrewPage.tsx` | STYLE — roster and all inline create/edit forms |
| A | `src/pages/ProvidersPage.tsx` | STYLE — read-only provider inventory |
| A | `src/pages/RunsPage.tsx` | STYLE — filters, start form, table and RunDetailView |
| A | `src/components/AgentCard.tsx` | STYLE — full agent card and inline controls |
| A | `src/components/AgentCatalog.tsx` | STYLE — catalogue selection and states |
| A | `src/components/AgentTeam.tsx` | STYLE — shared Overview agent list |
| A | `src/components/AgentDrawer.tsx` | STYLE — activity and operational detail |
| K | `src/pages/KnowledgePage.tsx` | STYLE — all library/review/editor branches |
| K | `src/pages/MemoryPage.tsx` | STYLE — all tabs, results and governed mutations |
| K | `src/pages/ReportsPage.tsx` | STYLE — report list, generation/amendment and confirmations |
| K | `src/components/ReportContentViewer.tsx` | STYLE — preserve sandboxed HTML and safe Markdown |
| C | `src/pages/MainChatPage.tsx` | STYLE — complete Aria route and stable composer |
| C | `src/pages/ChatPage.tsx` | STYLE — list/thread, ThreadRow, MessageBubble and HandoffMarker |
| C | `src/chat/AriaRuntimeProvider.tsx` | PROTECT — adapter ownership and decision toolkit registration |
| C | `src/chat/AriaThread.tsx` | STYLE — assistant-ui composition boundary |
| C | `src/components/main-chat/ConversationSidebar.tsx` | STYLE — selected conversation and existing actions |
| C | `src/components/main-chat/ProgressTimeline.tsx` | STYLE — secondary operational progress |
| C | `src/components/chat/ApprovalToolUI.tsx` | STYLE — page-native approval UI; preserve native option semantics |
| C | `src/components/chat/ClarificationToolUI.tsx` | STYLE — question/answer states |
| C | `src/components/chat/MemoryProposalToolUI.tsx` | STYLE — governed proposal presentation |
| C | `src/components/chat/decisionToolkit.tsx` | PROTECT — registered tool names, arguments and mappings |
| C | `src/components/AriaPanel.tsx` | STYLE — floating implementation and domain state preservation |
| C | `src/components/AriaActivityStrip.tsx` | STYLE — contextual activity |
| C | `src/components/AriaApprovalCard.tsx` | STYLE — panel approval presentation |
| C | `src/components/AriaClarificationCard.tsx` | STYLE — panel clarification presentation |
| C | `src/components/AriaProposalCard.tsx` | STYLE — proposals and shared operator-session notice |
| C | `src/components/SlashCommandMenu.tsx` | STYLE — command selection and keyboard behaviour |
| C | `src/components/aria/AriaComposer.tsx` | STYLE — panel draft, image intake and supported controls |
| C | `src/components/aria/AriaFab.tsx` | STYLE — reachable launcher without overlap |
| C | `src/components/aria/AriaMessage.tsx` | STYLE — panel messages and contextual content |
| C | `src/components/aria/AriaPanelHeader.tsx` | STYLE — conversation identity, expand/close/copy controls |
| C | `src/components/aria/AriaThread.tsx` | STYLE — panel thread, not the page thread |
| C | `src/components/assistant-ui/elements/attachment.aui.tsx` | STYLE — existing attachment rendering only |
| C | `src/components/assistant-ui/elements/collapsible-root.tsx` | STYLE — Base UI-backed disclosure used by assistant elements |
| C | `src/components/assistant-ui/elements/file.tsx` | STYLE — existing file presentation |
| C | `src/components/assistant-ui/elements/follow-up-suggestions.aui.tsx` | STYLE — existing suggestion controls; no invented suggestions |
| C | `src/components/assistant-ui/elements/image.tsx` | STYLE — existing image surface |
| C | `src/components/assistant-ui/elements/markdown-text.tsx` | STYLE — assistant Markdown reading |
| C | `src/components/assistant-ui/elements/media-player.tsx` | STYLE — reachable module, not proof of integrated voice/media capability |
| C | `src/components/assistant-ui/elements/reasoning.aui.tsx` | STYLE — assistant-ui reasoning composition/re-exports |
| C | `src/components/assistant-ui/elements/reasoning.tsx` | STYLE — disclosure styling; no fabricated reasoning |
| C | `src/components/assistant-ui/elements/surfaces.tsx` | STYLE — shared assistant surfaces |
| C | `src/components/assistant-ui/elements/thread.aui.tsx` | STYLE — whole compound module; inspect used exports |
| C | `src/components/assistant-ui/elements/tool-fallback.aui.tsx` | STYLE — truthful unsupported/ordinary tool rendering |
| C | `src/components/assistant-ui/elements/tool-group.aui.tsx` | STYLE — grouped tool activity |
| C | `src/components/assistant-ui/elements/tooltip-icon-button.tsx` | STYLE — icon action geometry and accessible name |
| C | `src/components/WorkflowStepper.tsx` | STYLE — current Chat consumer; not presumed Workflows-page ownership |
| C | `src/components/DelegationTree.tsx` | STYLE — current Chat consumer and expandable relationships |
| W | `src/pages/WorkflowsPage.tsx` | STYLE — workflows, StepCard, WorkflowCard and inline editors |
| W | `src/pages/ScheduledJobsPage.tsx` | STYLE — jobs, filters and create/edit modal |
| W | `src/pages/SettingsPage.tsx` | STYLE — embedded provider configuration |
| W | `src/components/ConfigureModal.tsx` | STYLE — shell, SkillsPane, RuntimePane and all tabs |
| W | `src/components/SystemConfigPanel.tsx` | STYLE — typed configuration controls and feedback |
| W | `src/components/RuntimeCredentialsCard.tsx` | STYLE — Qoder credential lifecycle |
| W | `src/components/GitCredentialCard.tsx` | STYLE — Git credential lifecycle |
| W | `src/components/TemplatesPanel.tsx` | STYLE — template list, selection and actions |
| W | `src/components/RunTemplateModal.tsx` | STYLE — parameter entry and start feedback |
| W | `src/components/TemplateEditorModal.tsx` | STYLE — template editor and validation |

## 5. Non-TSX foundations and protected producers

The TSX ledger is not the whole dependency boundary. These files participate in acceptance without becoming a licence for a runtime rewrite.

| Scope | Owner | Treatment |
|---|---|---|
| `src/styles/tokens.css`, `src/styles/index.css` | F | The only current production CSS files; foundation and final cleanup use the same owner |
| `src/styles/__tests__/tokens.test.ts` | F | Update semantic values with approved design; add rendered checks rather than relying on source-string assertions |
| `src/hooks/use-mobile.ts`, `src/hooks/useMediaQuery.ts` | F | Protect existing breakpoint semantics; any consolidation is an explicit reviewed change |
| `src/hooks/useWebSocket.ts` and `components/layout/AmbientInvalidation.tsx` | F | Protect one shared transport/invalidation model |
| `src/api/`, `src/types/` and query/state/format helpers | Consumer owner, coordinator review | Preserve API shapes, authority headers, enums and event semantics; UI formatting changes must identify actual consumers |
| `src/hooks/useDecisionQueue.ts`, `src/hooks/useAttentionQueue.ts` | G | Protect authority, ordering and partial/stale semantics |
| `src/components/ariaAttachments.ts`, `src/components/ariaPanelState.ts` | C | Protect budgets, reducers and draft/attachment recovery |
| `src/chat/ariaAdapter.ts`, `src/components/main-chat/useLiveProgress.ts` | C | Protect answer/progress/replay responsibilities |
| `src/utils/workflowTemplateParams.ts` | W | Preserve parameter extraction and validation |
| Single-domain unit tests | Same source-domain owner | Keep one writer; shared F primitives/providers do not make a domain test mixed-owner. Exception: task 03's cross-cutting StatusBadge display-label sweep is coordinator-owned before foundation handoff, with domain review |
| Mixed-domain unit tests | Coordinator | A unit suite testing subjects from two or more G/A/K/C/W owners is coordinator-owned; domain owners submit assertion changes, not competing edits |
| Shared/new E2E and common browser fixtures | QA (sole writer) | Coordinator schedules/runs/reviews; domain owners supply cases and review, but do not edit shared suites concurrently |
| `src/pages/__tests__/QuickWins.test.tsx` | Coordinator | Covers A Runs and W Workflows; revise the short-UUID fallback assertion under UX-03 and preserve terminal/stale status semantics |
| `package.json`, lockfile, Vite/Vitest/Playwright configuration | Coordinator | No changes expected; any necessity is separately explained and approved |

For unreferenced wrappers, the inspected import graph found no incoming production value import or re-export. ConfirmDialog currently imports React, not `ui/alert-dialog`; matching `data-slot` attributes are not proof of wrapper adoption. Assistant `collapsible-root` uses Base UI directly, not `ui/collapsible`. `ui/tabs` and `ui/scroll-area` are present but not currently reachable. None is an authorized deletion target. The execution plan keeps ConfirmDialog inline, adopts Tabs only through its named consumers, and leaves AlertDialog/Collapsible/ScrollArea on HOLD.

### 5.1 Planned additions register

These files do not exist at the baseline and are excluded from the 115-file count. They are introduced only by the numbered execution tasks; the implementation ledger must record their actual addition without changing the baseline count.

| Proposed path | Owner | Created by |
|---|---|---|
| `src/components/ui/field.tsx` | F | Task 02 |
| `src/components/ui/select.tsx` | F | Task 02 |
| `src/components/ui/choice-control.tsx` | F | Task 02 |
| `src/components/layout/FilterBar.tsx` | F | Task 02 |
| `src/components/ui/__tests__/Field.test.tsx` | F | Task 02 |
| `src/components/ui/__tests__/Button.test.tsx` | F | Task 02 |
| `src/components/ui/__tests__/ChoiceControl.test.tsx` | F | Task 02 |
| `src/components/ui/__tests__/Tabs.test.tsx` | F | Task 02 |
| `e2e/ui-c-helpers.ts` | QA | Task 00 — created 2026-12-06 at `fe7d2b94` |
| `e2e/ui-c-foundation.spec.ts` | QA | Task 01 (the plan's §4 Task 01 carries the first foundation case; the earlier Task 00 attribution was inconsistent with the plan) |
| `e2e/ui-c-page-matrix.spec.ts` | QA | Task 00 — created 2026-12-06 at `fe7d2b94` |
| `e2e/ui-c-overlays.spec.ts` | QA | Task 03, extended by later overlay owners |
| `e2e/ui-c-chat-preservation.spec.ts` | QA | Task 19, extended by 17/18 |
| `e2e/ui-c-governance-seams.spec.ts` | QA | Task 07, extended by later governance consumers |
| `e2e/ui-c-report-boundary.spec.ts` | QA | Task 15 |

No new production Switch primitive is introduced without a connected current consumer. No gallery/example route is added to the product.

Execution register — 2026-12-06, baseline `fe7d2b94cb4d976d13e85d9e57a01cc9b29aef28`: Task 00 created the two QA-owned browser producers `e2e/ui-c-helpers.ts` and `e2e/ui-c-page-matrix.spec.ts`. Both are TypeScript test files outside `src/`, so the 115-file non-test TSX ledger, its owner counts (F37/G20/A7/K4/C37/W10) and every source disposition above are unchanged; the exact-cover reconciliation was re-run at creation time and returned `source_files=115, ledger_rows=115, missing=[], extra=[], duplicates=[]`. Baseline evidence: [2026-12-06-ui-c-baseline.md](../../reviews/2026-12-06-ui-c-baseline.md). Every row in this register was subsequently added by its named execution task; the implementation ledger records the additions without changing the baseline 115-file count.

## 6. Cross-owner seams

| Producer / shared owner | Consumers | Frozen contract / integration check |
|---|---|---|
| F primitives and tokens | G/A/K/C/W | Props/slots/variants before fan-out; no per-page replacement primitive |
| G ReviewQueue / ReviewPanels / native permission UI | C Chat, G Ops/board/task | Native options, clarification finalization, bulk exclusion and per-item pending |
| A AgentTeam / AgentDrawer | G Overview and A Crew | Existing selection/event payload; no renamed callback or guessed agent identity |
| C OperatorSessionNotice in AriaProposalCard | F ErrorNotice, K Memory and C proposals | Preserve export and refusal copy semantics during independent styling |
| F MarkdownViewer | C messages, K reports, G evidence | Sanitization, link handling, code overflow and copy semantics |
| G DiffPreview | Review/evidence consumers | Existing data shape and safe rendering |
| W Configure entry event | F shell, G recovery, API error remedies | Existing tab names and remediation routes remain valid |
| G Ops native status colour | F theme bridge | Migrate `OpsPage.tsx:29` bare `var(--accent)` before F removes the legacy accent owner |
| F global CSS cleanup | Every STYLE file | Remove a selector only after its live consumers migrated and affected E2E hooks remain valid |

## 7. Reconciliation procedure

Before implementation, re-enumerate the current implementation head. Changes since `fe7d2b94` invalidate a claim of complete coverage until the ledger is reconciled. Do not silently assign newly added files to a wildcard owner.

Run from the repository root; this command reads files only:

```bash
python3 - <<'PY'
from pathlib import Path
import re
from collections import Counter
root = Path('agent-control-tower/act-dashboard/src')
doc = Path('docs/superpowers/specs/2026-12-06-ui-c-migration-inventory.md').read_text()
ledger = doc.split('## 4. Source-file ownership ledger', 1)[1].split('## 5.', 1)[0]
rows = re.findall(r'^\| ([FGAKCW]) \| `(src/[^`]+\.tsx)` \|', ledger, re.M)
actual = {
    p.relative_to(root.parent).as_posix()
    for p in root.rglob('*.tsx')
    if '__tests__' not in p.parts and not re.search(r'\.(test|spec)\.tsx$', p.name)
}
listed = [path for _, path in rows]
duplicates = sorted(path for path, n in Counter(listed).items() if n != 1)
missing, extra = sorted(actual - set(listed)), sorted(set(listed) - actual)
print({'source_files': len(actual), 'ledger_rows': len(rows),
       'owners': dict(Counter(owner for owner, _ in rows)),
       'missing': missing, 'extra': extra, 'duplicates': duplicates})
assert not missing and not extra and not duplicates
PY
```

At the design baseline, expected reconciliation is `source_files=115`, `ledger_rows=115`, and empty missing/extra/duplicates. This proves file coverage only. A later implementation must also demonstrate rendered state coverage, shared-consumer parity and the explicit ADOPT/HOLD dispositions.
