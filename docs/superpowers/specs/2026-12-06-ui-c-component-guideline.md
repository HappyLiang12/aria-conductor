# Aria UI Component Guideline — C / Dense Operations

| Item | Contract |
|---|---|
| Design baseline | C / Dense Operations: graphite surfaces, compact operations, one restrained accent |
| Status | Complete design proposal for review; C direction selected; production implementation NOT AUTHORIZED |
| Scope | All 12 navigation destinations, the 404 fallback, embedded Settings, global overlays and shared components |
| Deliverables | This guideline; [migration inventory](2026-12-06-ui-c-migration-inventory.md); [migration plan](../plans/2026-12-06-ui-c-migration-plan.md) |
| Source baseline | `fe7d2b94cb4d976d13e85d9e57a01cc9b29aef28`, inspected 2026-12-06 |
| Change boundary | Markdown only. No application, test, fixture, dependency, configuration, API or database changes in this delivery |
| Implementation stack | Existing React 19, Vite, Tailwind 4, shadcn/Base UI, assistant-ui, Lucide and TanStack Query |
| Release model | One coherent full-site release, assembled from separately reviewable workstreams |

## 1. Reading guide and authority

| Reader | Start here | Required outcome |
|---|---|---|
| Designer / product owner | Sections 2–4 and 8 | Agree on the visual language, anatomy and explicit UX changes |
| Component implementer | Sections 3–7 | Build shared primitives and states without per-page styling forks |
| Page implementer | Sections 5–9 and the inventory | Compose existing domain behaviour using the same contracts |
| QA / reviewer | Section 10 and plan gates | Verify both appearance and interaction; do not equate token adoption with completion |

C is the only production target. A/B remain prototype comparisons, not product themes. Light mode is the light counterpart of C, not direction A. The local interactive prototype is a visual reference, not production source, not a fixture producer and not proof of live backend behaviour; this document is self-contained and does not depend on a machine-local artifact.

After approval, these rules supersede visual values in the [2026-11-24 visual system](2026-11-24-ui-refresh-design.md#5-visual-system) and the [2026-11-25 program](2026-11-25-ui-refresh-wave2-program-design.md). Existing domain, authority, transport and workflow contracts remain authoritative. A visual rule cannot silently override them. Implementation still requires a separate explicit go-ahead.

### 1.1 Current-source anchors

| Source fact | Evidence |
|---|---|
| 12 destination routes plus a catch-all | [App.tsx:39–58](../../../agent-control-tower/act-dashboard/src/App.tsx#L39) |
| Settings is embedded in Configure, not a `/settings` route | [ConfigureModal.tsx:150–172](../../../agent-control-tower/act-dashboard/src/components/ConfigureModal.tsx#L150) |
| Global panels, drawers and notifications are mounted outside the page outlet | [Layout.tsx:136–156](../../../agent-control-tower/act-dashboard/src/components/Layout.tsx#L136) |
| The root currently sets 13px type | [styles/index.css:54](../../../agent-control-tower/act-dashboard/src/styles/index.css#L54) |
| Semantic colours are HSL channel triples | [styles/tokens.css:1–55](../../../agent-control-tower/act-dashboard/src/styles/tokens.css#L1) |
| The theme bridge works around a legacy `--accent` collision | [styles/index.css:2206–2247](../../../agent-control-tower/act-dashboard/src/styles/index.css#L2206) |
| Base UI, not Radix, backs the installed Button and Tabs | [ui/button.tsx:1](../../../agent-control-tower/act-dashboard/src/components/ui/button.tsx#L1), [ui/tabs.tsx:3](../../../agent-control-tower/act-dashboard/src/components/ui/tabs.tsx#L3) |
| StatusBadge currently supplies hard-coded colours | [StatusBadge.tsx:8–48](../../../agent-control-tower/act-dashboard/src/components/StatusBadge.tsx#L8) |
| Toast expiry differs from notification-centre behaviour | [Toast.tsx:19–22](../../../agent-control-tower/act-dashboard/src/components/Toast.tsx#L19), [NotificationBell.tsx:14–17](../../../agent-control-tower/act-dashboard/src/components/NotificationBell.tsx#L14) |

## 2. Visual and information principles

| Rule | Required | Prohibited |
|---|---|---|
| Density without compression | 14px reading text; compact spacing; predictable alignment | Shrinking the root font or essential copy to fit more data |
| Hierarchy before containers | Page → section → object → detail | Repeated cards inside cards to manufacture hierarchy |
| Action clarity | One primary action per independent decision context | Several equally prominent competing actions in one context |
| Quiet surfaces | Solid fills, 1px separators, neutral page chrome | Gradients, aurora backgrounds, glow, blur and decorative telemetry |
| Colour with meaning | Accent for action/focus; semantic tones for status | Different brand colours by page; colour-only state distinctions |
| Human-readable identity | Task title, agent name and resource name first | Raw IDs as primary titles, accessible names, toast text or fallbacks |
| Truthful feedback | Separate unknown, zero, stale, empty, partial and failed | Treating failed queries or missing usage as zero/success |
| Progressive disclosure | Keep the next decision visible; expand supporting evidence | Hiding the only available remedy or duplicating an approval action |
| Familiar mechanisms | Existing routes, group names and business terminology | New navigation architecture, commands or capabilities invented by the redesign |

```mermaid
flowchart TD
    T[Canonical tokens] --> P[Accessible primitives]
    P --> S[Shared state and layout patterns]
    S --> D[Domain components]
    D --> R[Pages and global overlays]
    B[Existing APIs, authority and runtime state] --> D
    Q[Interaction and visual acceptance] --> P
    Q --> R
```

## 3. Foundations

### 3.1 Token architecture and ownership

Keep the implementation in the existing token and theme files; no additional token package or generator is required.

| Layer | Responsibility | Examples |
|---|---|---|
| Primitive | Canonical colour and measurement values, defined once | Graphite palette, spacing scale, radius scale |
| Semantic | Existing public purpose-based variables | `--background`, `--foreground`, `--primary`, `--input`, `--success` |
| Component | Only measurements or roles that actually vary by component | Control height, table-row minimum, drawer width, overlay elevation |

- `styles/tokens.css` owns semantic values and theme overrides; `styles/index.css` owns the Tailwind bridge and global foundations.
- Keep the shipped `body.light` theme mechanism and its persisted preference; C defaults to dark only when no preference exists.
- Palette tables use hex for review. Production colour variables remain **HSL channel triples** while consumers use `hsl(var(--token))`; never paste a full hex colour into that interface.
- Use installed Tailwind/Base UI conventions, including `render` where supported; do not copy Radix-only `asChild` examples into Base UI wrappers.
- Do not add new `!important` overrides, legacy colour aliases, inline colour literals or page-owned status maps.
- Preserve the existing accent bridge until its remaining bare-colour consumers are migrated; the plan gives that seam an explicit cutover gate.

### 3.2 C semantic palette

Values are normative targets. Identical colours may share a primitive; their semantic roles remain distinct.

| Semantic token / role | Dark | Light | Use |
|---|---|---|---|
| `--background` | `#15171C` | `#F7F8FA` | Page canvas |
| `--card`, `--popover` | `#1D2027` | `#FFFFFF` | Object and floating surfaces |
| `--foreground`, card/popover foreground | `#F0F1F5` | `#20232B` | Primary reading |
| `--muted`, `--secondary` | `#262A33` | `#F1F3F6` | Quiet grouping, hover and subordinate fills |
| `--muted-foreground` | `#A6ADBC` | `#646B78` | Supporting text, metadata, placeholders |
| `--secondary-foreground` | `#F0F1F5` | `#20232B` | Text on neutral controls |
| `--primary`, `--ring`, `--link` | `#A3B7FF` | `#315EE8` | Main action, focus and links |
| `--primary-foreground` | `#172040` | `#FFFFFF` | Text and icons on primary controls |
| `--accent` | `#29334D` | `#EDF2FF` | Selected surface, not a second brand hue |
| `--accent-foreground` | `#F0F1F5` | `#20232B` | Selected-surface reading |
| `--border` | `#373E4B` | `#E0E4EA` | Nonessential separators and card boundaries |
| `--input` | `#758095` | `#838C99` | Required field/control boundary |
| `--success` / `--success-surface` | `#8FD3AC` / `#223A30` | `#24724F` / `#EDF7F0` | Confirmed completion / healthy evidence |
| `--warning` / `--warning-surface` | `#E8C281` / `#3B3327` | `#956012` / `#FFF7E8` | Waiting on a decision, degraded or stale |
| `--destructive` / `--destructive-surface` | `#F3A5AE` / `#402B33` | `#B23E46` / `#FFF0F1` | Failure and consequential actions |
| Disabled content | Muted foreground at 50% opacity | Muted foreground at 50% opacity | Inactive controls only; not readable explanatory text |

Sidebar colours alias card/foreground/muted/primary/border. Scrollbars use muted foreground on a transparent track; do not introduce a separate ungoverned palette.

**Prototype normalization:** the light input boundary changes from `#9199A6` to `#838C99`: calculated contrast increases from the prototype's 2.87:1 on white to 3.40:1 on white, 3.20:1 on canvas, 3.06:1 on muted and 3.04:1 on selected surfaces. All four field-boundary pairings are required acceptance cases. The prototype's incidental 5/7/14px corners, 22px sample padding and sub-12px mobile metadata are not additional production tokens; use the scales below. This is a documented refinement, not a claim that the prototype or current product already conforms.

### 3.3 Typography

Use the existing system-sans family; no font download. Use system monospace only for code, actual diagnostic references and aligned numeric evidence. Use tabular numerals for comparable values.

| Role | Size / line height | Weight | Use |
|---|---|---|---|
| Root | 16px | — | Stable rem conversion; not the default body size |
| Page title | 26 / 32px | 600 | One `h1` per page |
| Major section / dialog title | 18 / 26px | 600 | Major reading or decision grouping |
| Component heading | 14 / 22px | 600 | Card, panel and table-section heading |
| Body / chat / substantive errors | 14 / 22px | 400 | Default reading; never reduced by density |
| Labels / compact data cells / buttons | 13 / 20px | 400–600 | Short operational content |
| Metadata / badges / helper text | 12 / 18px | 400–500 | Secondary, nonessential details |
| Editable text on touch layouts | 16 / 24px | 400 | Avoid mobile auto-zoom and cramped input |
| Metric value | 24 / 30px | 600 | A real measured value with provenance |

Use sentence case. Uppercase is reserved for short optional section eyebrows, never whole tables or status labels. Long names wrap to two lines before truncation; the complete value remains available in the detail surface. A tooltip is not the only way to read essential content.

### 3.4 Geometry, density, motion and layers

| Token / rule | Value |
|---|---|
| Spacing scale | 4, 8, 12, 16, 24, 32, 48px |
| Default gap / card padding | 16px; 12px for deliberately compact subgroups |
| Page gutter | 24px desktop; 16px narrow |
| Control visual height | 32px default; 36px roomy form control; 40px large composer control |
| Touch / narrow target | Minimum 44 × 44px; enlarge target without overlapping adjacent targets |
| Table-row minimum | 48px compact; 56px multiline/comfortable; never a fixed clipping height |
| Control radius | 4px |
| Card / row-selection radius | 6px |
| Dialog / detached popover radius | 10px |
| Full-height sheet edge | 0px at the viewport edge |
| Badge radius | 4px; full pills reserved for an actual pill-shaped control |
| Icon scale | 16px controls; 18px section actions; 24px informative empty state |
| Icon stroke | Lucide defaults or consistent 1.5–2px SVG; no emoji icons |
| Border | 1px; use input token where boundary contrast is necessary |
| Focus | 2px solid ring, 2px offset; not clipped by overflow |
| Motion | 180ms ease-out for state/overlay changes; no continuous decorative animation |
| Reduced motion | No nonessential transforms, smooth scrolling or shimmer |
| Elevation | None on page cards; one restrained shadow on floating menus/dialogs only |
| Layers | Base 0, sticky chrome 10, dropdown 30, sheet 40, dialog 50, toast 60, tooltip 70 |

Density is a shared design setting, not a per-page font override. The existing product need not acquire a new density-control feature; compact C is the default. Existing roomy/touch variants are component/layout choices. The prototype's global density switch is an evaluation aid, not authorization to ship a new setting.

### 3.5 Layout and responsive contract

| Width / context | Required behaviour |
|---|---|
| 1440px and wider | Readable working area; use available space for tables/boards rather than oversized empty KPI cards |
| 1100px and wider | Existing expanded desktop sidebar default remains; explicit operator toggle remains respected |
| 768–1099px | Collapsed desktop rail default; main content does not overflow |
| Below 768px | Preserve the visible horizontal mobile-nav strip and the sidebar Sheet; no replacement navigation scheme |
| 640px and below / coarse pointer | 44px targets, one-column forms, single conversation pane, full-width or full-height sheets |
| 390px and 320px | No document-level horizontal scroll; tables/code may scroll inside labelled containers |
| 200% zoom / enlarged text | Actions and essential text remain reachable; no fixed-height clipping |

The [existing shell](../../../agent-control-tower/act-dashboard/src/components/Layout.tsx#L103) deliberately uses 1100px for expanded navigation; [use-mobile.ts:3](../../../agent-control-tower/act-dashboard/src/hooks/use-mobile.ts#L3) and [MobileNav.tsx:27–36](../../../agent-control-tower/act-dashboard/src/components/layout/MobileNav.tsx#L27) define the separate 768px mobile boundary. Chat's existing 900px pane breakpoint is also preserved. Add boundary checks at 767/768, 900/901 and 1099/1100px; a component does not redefine a global breakpoint.

Page anatomy: page title + concise purpose + primary action → optional filters/tabs → data or state surface → contextual detail. Keep metadata subordinate. Do not repeat the same KPI in shell, page header and summary at equal prominence.

## 4. Shared interaction and state contract

### 4.1 State matrix

| State | Visible result | Actions / focus | Data rule |
|---|---|---|---|
| Initial loading | Stable skeleton or explicit loading text; `aria-busy` on the relevant region | Disable only actions requiring that data | Unknown values display `—`, not zero |
| Refreshing | Existing content plus unobtrusive refresh state | Preserve selection, scroll and focus | Do not replace populated content with an initial skeleton |
| Successful empty | Explain what belongs here and one relevant next step | Offer an existing, authorized action | Only after an authoritative successful response |
| Filtered empty | Name the filter context | Clear/reset filters | Do not imply no records exist |
| Error | Plain-language failure, preserved input and an actual remedy | Retry only the failed operation; no simultaneous success message | Do not discard a draft or replace stale content with fake zeroes |
| Stale / disconnected | Last-known data explicitly labelled; refresh/reconnect state | Existing read paths stay usable | No assertion that all sources are healthy |
| Partial | Identify unavailable sources or missing scope | Retry the failed portion if supported | Aggregate is explicitly incomplete |
| Pending mutation | Stable button width and task-specific label | Deduplicate the affected action, not unrelated rows | Success only after the authoritative acknowledgement |
| Read-only / authority refused | Explain why modification is unavailable | Reading and copying remain available; every mutation entry point is guarded | Never invent permission from a frontend label |
| Expired / externally resolved | Updated terminal label with next valid navigation | Remove/disable obsolete decision actions | Reconcile authoritative state instead of resubmitting blindly |
| Long / mixed-language content | Wrap names, preserve CJK and unbroken text boundaries | No overlap with actions; detail reveals full content | No raw-ID fallback |
| Success | Confirm the actual result and destination if useful | Keep context; notification is manually dismissible | A simulation or queued request is not execution completion |

The prototype's Stress mode is not a product error model. Production disables or retries the specific failed operation; an unrelated chat conversation or record is not globally disabled because another operation failed.

### 4.2 Keyboard and overlay ownership

- DOM order follows visual reading order; all controls are reachable without a pointer.
- Tabs use roving focus, arrow keys and Home/End; counts/icons are excluded from the accessible tab name.
- Menu triggers expose expanded state; Escape closes the active menu and returns focus to its persistent trigger.
- Dialogs name their title/description, trap focus and restore the durable opener; destructive confirmation initially focuses Cancel.
- A nested confirmation owns Escape before its underlying sheet. Preserve editor, composer and active-drawer Escape handling; do not close multiple layers with one press.
- A moved/re-rendered board card retains focus on its replacement control; closing details returns to the selected record, not the first row.
- A toast never steals focus or covers the only action. A new event must not remove a focused notification.

### 4.3 Accessibility and content

| Area | Requirement |
|---|---|
| Contrast | Normal text ≥ 4.5:1; large text and necessary non-text boundaries/focus indicators ≥ 3:1 on the actual painted surface |
| State | Text/icon accompanies colour; screen-reader status for asynchronous results; alerts for actionable failures |
| Field | Visible label, programmatic association, linked help/error, `aria-invalid`, preserved typed value |
| Icon-only action | Action-oriented accessible name; tooltip supplements rather than replaces the name |
| Links | Navigation is a link; mutation is a button; no clickable `div` pretending to be a control |
| Disabling | Native disabled semantics for unavailable mutations; visible reason remains readable |
| Copy | State the exact copied item; report success only after clipboard success; retain a selectable fallback on failure |
| Sensitive data | Mask reusable secrets; label one-time/reusable, validity, revocation and device scope where known |
| Error copy | What failed → effect on current work → action the recipient can actually take |
| Diagnostics | Details/Copy reference behind disclosure; no secrets or technical IDs in primary UI/ARIA/error fallbacks |

## 5. Component catalogue

These are contracts for component families, not a request to install a new library. Extend current primitives only where a current consumer needs the capability. Existing reusable components and file ownership are enumerated in the inventory.

| ID / family | Anatomy and variants | Mandatory states / interaction | Adoption boundary |
|---|---|---|---|
| C01 Button / icon action / link | Leading icon, verb label, optional trailing icon; primary, secondary, outline, quiet, destructive, link | Default, hover, pressed, focus, disabled, pending; stable width; 32px default / 44px touch | One shared `ui/button`; remove page-owned `.btn*` recipes after consumers migrate |
| C02 Field / Input / Textarea | Label → control → helper/error; password, number, URL and multiline retain native semantics | Required, invalid, disabled, read-only, pending; no placeholder-only label; preserve draft | Reuse Input/Textarea; add a thin Field composition for actual repeated use |
| C03 Select / searchable selection | Label, selected value, options, empty result; native select acceptable when sufficient | Keyboard/typeahead, long options, invalid/disabled; selected label never replaced with raw ID | Existing package primitives or a styled native select; no new combobox dependency |
| C04 Checkbox / Radio / Switch | Native semantics; group legend; entire label is the hit target | Checked, unchecked, indeterminate where used, focus, disabled; arrows for radio groups | Reusable wrappers needed for current jobs/forms/settings, not page-specific controls |
| C05 Tabs / segmented view | One selected label; line tabs for sections, segmented control for view modes | Keyboard selection, disabled tab, overflow; retain mounted content only when its state requires it | Existing `ui/tabs`; settings panes retain their current state lifecycle |
| C06 Menu / tooltip / popover | Persistent trigger, named actions, separators only for groups | Escape and return focus; click-away; no essential content exclusively on hover | Existing menu/tooltip; do not reimplement keyboard interaction per page |
| C07 Badge / StatusBadge / RuntimeBadge | Short readable label + optional status icon/dot; neutral/success/info/warning/danger | Unknown and unreported are distinct; tooltip only adds detail | Domain enums mapped centrally; runtime core/mode stays evidence-based |
| C08 Card / SectionCard / open section | Optional heading, description, action slot, content, optional footer | Interactive card has one accessible primary target; nested controls remain separate | Use Card for one object; use open sections and dividers for page hierarchy |
| C09 PageHeader / FilterBar | One `h1`, description, action slot; filters directly before their dataset | Wrap controls on narrow widths; expose clear filters only when filters apply | Existing layout primitives become the composition boundary |
| C10 Table / list / row actions | Human title first, secondary identity below; status column; aligned times/numbers; quiet row action | Selected, loading, empty, filtered empty, stale/error; correct record detail; contained horizontal scroll | Shared table anatomy; no universal data engine or pagination without an existing need |
| C11 Dialog / AlertDialog | Title, consequence, bounded scroll body, cancel/confirm footer | Focus trap, Cancel-first destructive focus, Escape, pending confirm, error recovery | Existing dialog primitives; retain domain confirmations and server-side checks |
| C12 Sheet / drawer | Named object, status, read-only context or explicitly owned actions, close control | Correct object, stable opener, nested modal priority, narrow full-height layout | Task/Agent/Config roles stay distinct; do not make all drawers read-only indiscriminately |
| C13 Alert / ErrorNotice / StateNotice | Icon, clear title, optional description, real recovery action | Error, stale, partial, loading, empty, authority refusal; no unexplained raw exceptions | Reuse existing error-presentation and query-state producers |
| C14 Toast / notification centre | Event title, optional valid destination, manual close; unread centre stays separate | Manual dismissal, focus-safe burst handling, no countdown, no native OS notification | Explicit UX change from current timed Toast; no new notification service |
| C15 Skeleton / progress | Structure-matched placeholder; labelled determinate or indeterminate progress | Reduced motion; progress only when a producer supplies it; no invented percentages | Existing skeleton; native progress with shared styling if needed |
| C16 Avatar / identity | Initials or existing image, role/name, evidence-backed availability | Missing image/name has human-readable fallback; health distinct from capability and assignment | Existing avatar plus Agent identity composition |
| C17 Markdown / code / diff / report | Stable reading column, code block, copy, headings, contained wide content | Sanitized rendering, long lines, loading/error, copy failure, keyboard links | Existing MarkdownViewer/ReportContentViewer/DiffPreview; no renderer replacement |
| C18 Attachment / file / media | Name/type, preview, remove, progress/error, clear upload boundary | Pending, invalid, failed, retry/remove; image-only chat rules remain; no new media capability | Existing assistant-ui elements are styled only when actually reachable |
| C19 Date / time / schedule / numeric config | Existing native input and parser, explicit units, preview where supported | Invalid expression, timezone context, bounds from current API; do not invent precision | Jobs/System Config keep existing parsers, limits and preview semantics |
| C20 Tree / stepper / activity | Named step, authoritative state, expandable evidence, relationship lines | Running, waiting, failed, completed, absent/partial evidence; keyboard expand | Existing WorkflowStepper/DelegationTree/ActivityTimeline; no new visualization runtime |
| C21 Scroll / separator / collapsible | Shared surfaces, visible scroll affordance, independent overflow regions | Focus not clipped; keyboard scroll; reduced motion; collapsed state remains truthful | Existing ScrollArea/Separator/Collapsible |
| C22 Sidebar / mobile navigation | Existing groups, active destination, collapse control and Configure access | Current route, compact/expanded, mobile, keyboard, no duplicate focus targets | Keep existing URLs and Operate / Build / Chat / System grouping |

### 5.1 Button and field state details

| State | Button | Field |
|---|---|---|
| Default | Variant tokens, no page shadow | Surface fill, input-token boundary |
| Hover | Neutral surface or a single primary hover tone; no gradient | Input boundary retains contrast |
| Pressed | No layout shift; subtle fill change | Selection/caret remains native |
| Focus-visible | Shared ring outside the control | Same ring; error border is not the focus indicator |
| Disabled | Noninteractive; 50% treatment only on the control | Noninteractive; readable reason outside opacity layer |
| Read-only | Mutation disabled, detail link available | Value remains selectable and readable |
| Pending | Verb-specific label; duplicate submission blocked | Preserve values; freeze only fields unsafe to change |
| Invalid / failed | Failure near the attempted action; retry only if meaningful | Linked message below the affected field; retain draft |

Do not add a UI-only timeout that re-enables an unresolved mutation. Do not fake success to make a prototype transition appear complete.

## 6. Domain patterns

| Pattern | Required composition | Preserved semantics |
|---|---|---|
| Decision card | Requester → requested action → resource/scope → evidence → one decision area | Existing approval mode, native permission and server authority; no fabricated approvals |
| Clarification | Question, options/free text, answer action, pending/resolved state | Existing answer envelope and refusal semantics; keep draft on rejected submission |
| Proposal / memory review | Proposed change, provenance/diff, explicit accept/reject where authorized | Existing operator-session gate; no direct storage mutation from a visual control |
| Attention / recovery queue | Human-actionable item, consequence and working remedy | Keep authoritative sourcing/order; unresolved unlinked failures are a separately tracked product gap |
| Agent card | Name, role/capabilities, evidence-backed health, runtime, current task, existing actions | Health, capability, runtime and workload are separate concepts; do not invent telemetry |
| Run row and detail | Task/agent label, truthful status/usage/duration, right record context, evidence | Null usage is unreported; detail/result readers do not gain approval authority |
| Kanban card / lane | Human title, agent, state, next valid action, detail access | Current lane set, transitions, native drag behaviour and mobile lane selection; no prototype-only transition shortcuts |
| Review workspace | Task context, outputs/diff/evidence, explicit decision zone | Existing in-place expansion and return-to-task relationship, per-item pending state |
| Conversation list | Human conversation label, last activity, selection, existing new/archive actions | Page/panel use the same conversation and existing persistence model |
| Assistant thread | Message author, readable content, attachments, bounded tool activity, pending/cancel status | SSE/REST/STOMP responsibilities, deduplication and replay remain; styling does not alter producers |
| Composer | Draft, attachment/skill controls, approval selector where present, send/cancel/voice where present | Actual enabled/busy state, IME handling, attachment limits, voice lifecycle; no new model/runtime |
| Tool / reasoning / delegation | Human-readable action, actual running/terminal state, optional details | No fabricated progress, invented reasoning or ID-based visible titles |
| Credentials / configuration | Configuration-owned sections, masked value, scope/lifetime, clear save/test/revoke actions where present | No client-derived identity, no API-key echo, no unimplemented revoke or permission controls |
| Housekeeping | Measured scope, dry-run preview, consequence and confirmation | Existing scan/preview/execute gates and actual counts; never execute from a specimen |

### 6.1 Approval, permission and authentication boundary

| Surface | Allowed UI role | Not allowed |
|---|---|---|
| Existing decision zone | Present the exact pending request and route the existing authorized action | Infer permission from button visibility or auto-approve because a card looks safe |
| Read-only result / report body | Read, expand and copy approved diagnostic reference | Add a duplicate approval or publish action; this does not remove ReportsPage's existing generate/amend/regenerate/archive controls |
| Task/Agent drawers | Preserve the actions already owned by that domain surface | Apply the prototype's generic read-only drawer rule to all existing operational drawers |
| Authority refusal | Render the existing operator-session remedy; keep unrelated reading available | Suggest a configuration action the recipient cannot perform |
| Credentials | Configure once in the existing configuration area | Move secrets into per-agent cards or expose them in logs/screenshots |
| Runtime/mode choice | Use supported combinations and the existing fleet application flow | Invent a runtime fallback or present an unsupported combination as selectable |

The migration changes presentation and specifically listed frontend UX contracts; it does not change API authorization, credential scope, backend validation or audit ownership.

## 7. Composition rules for every page

| Surface type | Layout | Primary action | Secondary content |
|---|---|---|---|
| Decision workspace | Queue first, board/work second, supporting context last | Existing pending decision | Diagnostics and history disclosed on demand |
| Record management | Header → filters → table/list → selected detail | Existing create/start action | Bulk or consequential actions in explicit context |
| Knowledge/report reader | Header → provenance/state → readable content → owned review actions | Existing review/edit/export action, if supported | Versions and diagnostics in tabs/disclosure |
| Configuration | Grouped fields → consequences → save/apply result | Existing apply/save action | Help and technical details below fields |
| Chat | Conversation selection → thread → composer | Send or cancel, not both equally primary | Tool activity and approvals remain contextual |
| Scheduled work | Schedule/title/state → next occurrence → supported edit actions | Existing new job action | Cron explanation and validation beside input |

Common footer chrome, repeated KPI ribbons and decorative panels are not mandatory. The inventory specifies the required composition for each actual page.

## 8. Explicit changes versus preservation

| ID | Current → target | Classification | Required acceptance producer |
|---|---|---|---|
| UX-01 | Timed Toast → manual dismissal with bounded visible stack and access to pending notifications | Frontend behaviour change, not cosmetic | New timer-advance/manual-dismiss/burst-focus tests plus notification E2E; retain event routing/deduplication |
| UX-02 | Mixed text/icon/legacy controls → shared keyboard-correct controls | Accessibility repair | Keyboard/browser tests on converted controls, including Configure and Jobs |
| UX-03 | Raw IDs/errors in primary copy → human label and disclosed diagnostics | Presentation/accessible-name repair only | DOM and accessible-name tests from actual payloads; no invented producer data |
| UX-04 | Unknown/stale presentation → explicit honest state | Presentation repair where the current producer already distinguishes it | Query-state tests and failed/partial-source browser cases |
| KEEP-01 | Routing, query keys, API payloads, approval modes, transport and persistence | Unchanged | Existing semantic/contract tests remain |
| KEEP-02 | Current domain actions and authority | Unchanged | Preserve producer/consumer behaviour across all entry points |
| GAP-01 | A source cannot provide a friendly identity, correct recovery capability or missing state | Not solved by cosmetic migration | Record a named backend/product follow-up; do not fabricate a label, action or metric |

For UX-01, notifications are bounded **summaries**, not a new event log. Group by the existing allowlisted event kind and resolved, known destination; unknown fine-grained kinds share an “Other notifications” summary rather than creating unlimited keys. Each group retains its latest safe message and a count, not an unbounded list of events. Show at most five groups; an explicit “More notifications” disclosure reveals the remaining finite groups. Keep a focused group stable during bursts. No group expires automatically; manual dismissal clears that local summary only and does not mark persisted notifications read. A View action opens the actual destination; durable decisions remain in their authoritative queues, not in a toast. Retain existing duplicate-event filtering and noise exclusion. This is an explicit frontend UX change with new burst/coalescing tests, not a no-loss event-history guarantee or a backend schema change.

## 9. Implementation rules

1. Page code composes shared components; it does not duplicate button, status, field, modal or state-notice styling.
2. Preserve exported component props, API clients, query keys, event names and domain reducers unless a separately approved change requires otherwise.
3. Shared files have one owner; page workstreams cannot edit global CSS or a sibling's component.
4. Keep stable test hooks until tests are deliberately migrated; a hook class is not permission to keep its legacy styling.
5. Do not revive currently unreferenced components merely to demonstrate completeness; the inventory assigns them an explicit disposition.
6. A local canvas/native specimen is not a drop-in replacement for a shipped Base UI or assistant-ui component.
7. Keep Markdown/HTML sanitization and attachment validation intact; no new `dangerouslySetInnerHTML` path.
8. No new runtime dependency, Node sidecar, chart package, routing layer, feature flag or API surface is part of this migration.

## 10. Acceptance and evidence

| Gate | Pass criterion | Evidence producer | Current status |
|---|---|---|---|
| G-COVER | Every route, embedded surface and visual source file has one inventory disposition and owner | Inventory reconciliation against the implementation head | Design inventory only; implementation NOT RUN |
| G-TOKEN | One token authority; no mixed colour representations; no legacy rule overrides C components | Computed-style probes plus source/selector audit | NOT RUN |
| G-TYPE | Actual computed title/body/control sizes match Section 3, including restored 16px root | Browser computed styles, not class-name inspection | NOT RUN |
| G-STATE | Loading, empty, filtered empty, error, stale, partial, pending, denied and long-content cases behave correctly where applicable | Component tests and real browser flow fixtures with named producers | NOT RUN |
| G-A11Y | Keyboard, overlay focus, labels, contrast, zoom, touch and reduced motion requirements hold | Painted-element measurements and keyboard/browser cases | NOT RUN |
| G-PARITY | Existing transport, approval, replay, cancellation, workflow and credential contracts remain | Existing unit/E2E suites plus scoped live producer cases | NOT RUN |
| G-FULL | All production surfaces ship as C together, with no hidden legacy remainder | Per-page/overlay review plus integrated release gate | NOT RUN |

Candidate palette calculations on opaque specified backgrounds:

| Pair | Dark ratio | Light ratio |
|---|---:|---:|
| Main text / surface | 14.44:1 | 15.71:1 |
| Secondary text / surface | 7.24:1 | 5.36:1 |
| Primary text / primary fill | 8.18:1 | 5.39:1 |
| Input boundary / card surface | 4.10:1 | 3.40:1 |
| Success / success surface | 7.04:1 | 5.33:1 |
| Warning / warning surface | 7.38:1 | 4.98:1 |
| Danger / danger surface | 6.71:1 | 5.17:1 |

These are mathematical palette checks, not painted-element or full-product accessibility results. Reproduce with the sRGB relative-luminance formula: normalize each channel to 0–1; use `c / 12.92` for `c <= 0.04045`, otherwise `((c + 0.055) / 1.055)^2.4`; combine with `0.2126R + 0.7152G + 0.0722B`; ratio is `(lighter + 0.05) / (darker + 0.05)`. Alpha, hover, disabled and nested surfaces require separate measurements.

The migration plan defines runnable gates and named future acceptance files. Until those producers run on the implementation head, no page or component is marked migrated or production-ready.
