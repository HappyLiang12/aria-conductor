# C UI Migration — Executable Task Plan

> **For agentic workers:** REQUIRED SUB-SKILL after explicit execution authorization: `superpowers:subagent-driven-development` or `superpowers:executing-plans`. Execute the numbered tasks with their RED → implementation → GREEN → review checkpoints. This file contains future implementation instructions; writing it does not authorize application edits or commits.

**Goal:** Execute the full C / Dense Operations migration as individually testable increments, covering every file in the 115-file baseline ledger.

**Architecture:** Shared tokens, controls and shell precede five file-disjoint domain streams. The coordinator owns cross-domain tests and all browser execution; F owns global CSS. A page packet is not GREEN until its obsolete visual class collisions are resolved in the coordinator's integration tree.

**Tech Stack:** Current React 19 / TypeScript / Vite / Tailwind 4 / Base UI / assistant-ui / Vitest / Playwright; no package installation or runtime replacement required by this plan.

**Spec:** [C guideline](../specs/2026-12-06-ui-c-component-guideline.md), [source ledger](../specs/2026-12-06-ui-c-migration-inventory.md).

**Program gates:** [migration plan](2026-12-06-ui-c-migration-plan.md). Its stack preflight, authority constraints, review loop and release gates apply to every task here.

## Global Constraints

- Implementation is NOT STARTED; this delivery changes Markdown only.
- C: 16px root, 14/22px body, 26/32px page title, 13/20px short controls, 12/18px metadata, 32px desktop controls, 44px touch targets, 4/6/10px control/card/overlay radii.
- Preserve existing HSL-channel colour interfaces, `body.light`, stored theme preference and supported breakpoints.
- Preserve API contracts, query keys, event names, domain reducers, approval authority, credential placement, sanitization and transport ownership.
- UX-01–04 are the only specified frontend behaviour/presentation changes. Existing real operations must not be replaced by prototype simulations.
- No new voice/upload capability, Node sidecar, configuration setting, backend endpoint or blanket data mock.
- Existing source owners remain F37 / G20 / A7 / K4 / C37 / W10. New source files get an explicit owner before creation; tests/helpers are included in write-set checks.
- Unit/TypeScript checks may run in isolated owner worktrees. Coordinator serializes builds, coverage, browser suites and shared-stack mutation scenarios.
- A future commit is made only if separately authorized; otherwise preserve the increment uncommitted with its diff and verification record. Never imply that task completion grants push/PR/merge permission.

## 1. File structure and execution order

Paths in task bodies are relative to `agent-control-tower/act-dashboard/`, unless prefixed with `docs/` or `scripts/`. Existing file ownership is exhaustive in inventory Section 4; `PROTECT` files are acceptance inputs, not default rewrite targets.

### New files fixed by this plan

| Proposed file | Owner | Responsibility / first consumer |
|---|---|---|
| `src/components/ui/field.tsx` | F | Accessible field label/help/error composition for Runs, Jobs and configuration |
| `src/components/ui/select.tsx` | F | Styled native select with native props, replacing existing per-page recipes |
| `src/components/ui/choice-control.tsx` | F | Native checkbox/radio input with common focus/target styling; existing group legends remain with consumers |
| `src/components/layout/FilterBar.tsx` | F | Search/filter/reset layout; no data/query engine |
| `src/components/ui/__tests__/Field.test.tsx` | F | Field association and invalid/read-only behaviour |
| `src/components/ui/__tests__/Button.test.tsx` | F | Native disabled and pending-action contract |
| `src/components/ui/__tests__/ChoiceControl.test.tsx` | F | Checkbox/radio native keyboard semantics |
| `src/components/ui/__tests__/Tabs.test.tsx` | F | Controlled selection, disabled tab, keyboard orientation and panel lifetime |
| `e2e/ui-c-helpers.ts` | QA (sole writer) | Shared real-browser style/overflow checks; coordinator schedules/runs/reviews; never imported by `src/` |
| `e2e/ui-c-foundation.spec.ts` | QA (sole writer) | Tokens, shared-control geometry, themes, contrast and responsive foundations |
| `e2e/ui-c-page-matrix.spec.ts` | QA (sole writer) | Route-level appearance and state matrix |
| `e2e/ui-c-overlays.spec.ts` | QA (sole writer) | Overlay focus, keyboard and notification feedback |
| `e2e/ui-c-chat-preservation.spec.ts` | QA (sole writer) | Existing page/panel chat behaviour and layout preservation |
| `e2e/ui-c-governance-seams.spec.ts` | QA (sole writer) | Cross-surface approval/review contracts |
| `e2e/ui-c-report-boundary.spec.ts` | QA (sole writer) | Actual browser isolation and contained report overflow |

No production gallery route is introduced. Tests drive existing pages and components. Do not create a general-purpose data table, additional dialog engine or a second component-library package.

### Task schedule

| Stage | Tasks | Serial boundary |
|---|---|---|
| Baseline | 00 | Exact-head inventory, existing failures and stack identity established first |
| Shared foundation | 01 → 02 → 03 → 04 → 05 | Same F-owned files; do not fan out before task 05 passes |
| Governed stream G | 06 → 07 → 08 | Internal order; independent of other streams once props are frozen |
| Agent stream A | 09 → 10 → 11 → 12 | Internal order |
| Knowledge stream K | 13 → 14 → 15 | Internal order |
| Conversation stream C | 19 → 16 → 17 → 18 | Shared assistant elements first, then their consumers; IDs are stable task identifiers, not mandatory numeric order |
| Workflow/config stream W | 20 → 21 → 22 | Internal order |
| Integration | 23 → 24 | F cleanup, complete QA, independent review and user release decision |

**Each task's closure:** record exact input/output head or uncommitted diff, failing test and reason, passing command output, changed files and remaining NOT RUN tiers. A reviewer may reject one task without accepting another. Within each task, run one checkbox step at a time; fixture creation and individual state assertions are separate edits, not one unreviewed batch.

## 2. Frozen shared interfaces

### 2.1 Existing contracts retained

| Component | Preserved input |
|---|---|
| `PageHeader` | `{ title: string; description?: string; actions?: ReactNode }` |
| `SectionCard` | `{ title: string; count?: number \| string; actions?: ReactNode; children: ReactNode }` |
| `StateNotice` | Existing `kind`, `title`, `message`, `actionLabel`, `onAction` contract; do not add a fabricated source state |
| `StatusBadge` | `{ status: string; size?: 'sm' \| 'md' }`; enums stay unchanged in data |
| `RuntimeBadge` | `{ core?: string \| null; mode?: string \| null }`; unknown remains unknown |
| `ConfirmDialog` | Existing `open/title/message/danger/onConfirm/onCancel`; role remains `dialog` |
| `Button` | Base UI Button props and existing variants/sizes; optional `busy` / `busyLabel` below |
| `OperatorSessionNotice` from AriaProposalCard | `{ actionLabel?: string; crossOrigin?: boolean }`; keep its inline `span role="status"` so ErrorNotice, Memory and ConfirmDialog consumers remain valid |
| Domain cards, providers, contexts and adapters | Existing exported props and callbacks; no cross-stream API redesign |

`ConfirmDialog` currently has bespoke, tested inline focus and Escape behaviour. Keep it inline and restyle it in task 03. The unreferenced `ui/alert-dialog.tsx` is a reviewed HOLD for this migration, not mandatory adoption: switching to a portal/`alertdialog` is unnecessary scope. Tabs is adopted in W/K consumers with explicit lifecycle tests. ScrollArea/Collapsible remain HOLD unless a real consumer requires adoption.

### 2.2 Exact new control API

These are intended implementation declarations, not files created by planning:

```tsx
import type { ComponentProps, ReactNode } from 'react';

type FieldControlProps = {
  id: string;
  'aria-describedby'?: string;
  'aria-invalid'?: true;
};
export interface FieldProps {
  id?: string;
  label: string;
  description?: string;
  error?: string;
  children: (props: FieldControlProps) => ReactNode;
}
export type SelectProps = ComponentProps<'select'>;
export type ChoiceControlProps = Omit<ComponentProps<'input'>, 'type'> & {
  type: 'checkbox' | 'radio';
};
export interface FilterBarProps {
  label: string;
  children: ReactNode;
  onReset?: () => void;
}
```

- `Field` derives an id with `useId` unless supplied, renders `<label htmlFor>`, attaches help/error ids, and passes those associations through its render function. Error replaces helper copy; it does not duplicate announcements.
- `Select` forwards native children/value/change/disabled/required/ARIA attributes; `ChoiceControl` forwards `name`, value and checked state. Radio arrows remain native; the parent owns `fieldset/legend`.
- Switch is a guideline family only in this scope: do not create a new primitive or turn existing Pause/Resume actions into a toggle without a connected current consumer. Existing booleans keep their native current control semantics.
- `FilterBar` is a named search/filter region with wrapping children. Render “Clear filters” only when a supplied `onReset` applies; never reset a query implicitly.
- Add `busy?: boolean` and `busyLabel?: ReactNode` to Button's existing props. Effective disabled is `disabled || busy`; set `aria-busy` while pending and retain the existing type/callback/ref contract. While busy, `busyLabel` replaces visible children and the accessible name; if omitted, children remain. Do not use busy merely as a decorative spinner.
- Tailwind colour arithmetic wraps channel triples as complete colours, e.g. `color-mix(in oklch, hsl(var(--secondary)) 94%, hsl(var(--foreground)) 6%)`, never `color-mix(... var(--secondary), var(--foreground) ...)`. Focus/active states must not rely on hover alone.

Native wrappers avoid new dependencies. Proposed filenames are introduced only in task 02 and then included in the updated inventory before fan-out.

### 2.3 CSS handoff rule

The original all-at-the-end CSS cleanup cannot be used to excuse a page that still renders incorrectly. For each migrated surface:

1. The domain owner removes obsolete visual classes from its markup while retaining behaviour/test hooks that are still needed.
2. If the same legacy class is both a required test hook and the source of conflicting paint, the owner reports the exact selector/consumer set to F.
3. The coordinator integrates that packet, then F removes or narrows only those fully migrated legacy rules; unmigrated consumers stay intact.
4. Run the packet's browser RED/GREEN in that integration tree. Do not add `!important` or duplicate the component just to turn the packet green.
5. Task 23 performs the final complete cascade audit. Incremental F cleanups and final F cleanup have the same owner.

The final `--accent` ownership change still waits for G task 08 and the remaining CSS consumers. Do not make the semantic triple temporarily feed a bare-colour legacy consumer.

## 3. Test producer code and ownership

All code blocks in this document are future edits with a named destination. They are not executed during planning. Existing test helpers named below were inspected at the baseline; recheck if the implementation head changes.

### 3.1 Browser helper — `e2e/ui-c-helpers.ts`

QA creates this in task 00 before owner streams; the coordinator schedules, runs and reviews it. It checks real rendered elements and literal approved values, not implementation class strings:

```ts
import { expect, type Locator, type Page } from '@playwright/test';

export async function setTheme(page: Page, light: boolean) {
  const current = await page.locator('body').evaluate(el => el.classList.contains('light'));
  if (current !== light) await page.getByRole('button', { name: 'Toggle theme', exact: true }).click();
  await expect.poll(() => page.locator('body').evaluate(el => el.classList.contains('light'))).toBe(light);
}

export async function expectPageTitle(page: Page, name: string) {
  const title = page.getByRole('heading', { level: 1, name, exact: true });
  await expect(title).toBeVisible();
  await expect(title).toHaveCSS('font-size', '26px');
  await expect(title).toHaveCSS('line-height', '32px');
}

export async function expectControl(control: Locator, touch = false) {
  await expect(control).toBeVisible();
  const box = await control.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.height).toBeGreaterThanOrEqual(touch ? 44 : 32);
  if (touch) expect(box!.width).toBeGreaterThanOrEqual(44);
  await expect(control).toHaveCSS('background-image', 'none');
}

export async function expectNoPageOverflow(page: Page) {
  await expect.poll(() => page.evaluate(() =>
    document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
  )).toBe(true);
}
```

This is a reusable measurement helper, not the complete acceptance suite. Page/overlay tasks add their literal state assertions and actual fixture producer. Do not mock every endpoint to `[]`; that masks mounting errors and destroys payload contracts.

### 3.2 Route smoke producer — `e2e/ui-c-page-matrix.spec.ts`

QA creates the route/title cases before page migration; the coordinator runs them; they run against the approved deterministic stack, not a prototype. Existing routes without a conforming title fail for a documented design reason. If a case already passes, retain it as characterization and add the task's unmet interaction/state assertion; do not manufacture a failure by changing a correct expectation.

```ts
import { test } from '@playwright/test';
import { expectNoPageOverflow, expectPageTitle, setTheme } from './ui-c-helpers';

const routes = [
  ['/', 'Overview'], ['/crew', 'Crew'], ['/providers', 'Agent Providers'],
  ['/runs', 'Runs'], ['/ops', 'Operations'], ['/knowledge', 'Knowledge Governance'],
  ['/memory', 'Memory'], ['/reports', 'Generative UI · Agent Report Workspace'],
  ['/aria', 'Aria'], ['/chat', 'Run conversations'], ['/workflows', 'Workflows'],
  ['/scheduled-jobs', 'Scheduled Jobs'], ['/ui-c-route-not-found', 'Page not found'],
] as const;

for (const [route, title] of routes) {
  for (const light of [false, true]) {
    test(`C route ${route} ${light ? 'light' : 'dark'}`, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 960 });
      await page.goto(route);
      await setTheme(page, light);
      await expectPageTitle(page, title);
      await expectNoPageOverflow(page);
    });
  }
}
```

The Aria page uses a stable visible “Aria” `h1` in its existing header and retains `activeTitle` as adjacent conversation context; the composer remains outside the keyed runtime provider. Embedded Settings keeps a level-two heading under Configure, not an additional page `h1`. Remove emoji/decorative prefixes, not substantive product titles. The 404 test deliberately exercises the actual wildcard route.

### 3.3 Unit test placement

Add cases to each existing component/page suite using its current complete fixtures; do not duplicate whole mocks into a new broad “design system” suite. New primitive tests live under `src/components/ui/__tests__/`. No file under `src/` imports `e2e/`: frontend Docker builds do not include E2E sources.

The coordinator exclusively owns the mixed-domain unit suite `src/pages/__tests__/QuickWins.test.tsx`; A/W send expectation changes to that owner. QA is the sole writer of `e2e/fixtures.ts`, common browser helpers and all new/shared C E2E files; the coordinator schedules, runs and reviews them. Existing single-domain suites stay with the domain owner, except for the task 03 cross-cutting StatusBadge label sweep: the coordinator updates affected display assertions once before foundation handoff, and domain owners review their slices. New browser assertions for tasks 06–22 are prepared/applied serially by QA; page implementers do not edit the shared matrix concurrently.

## 4. Numbered execution tasks

### Task 00 — freeze the baseline and acceptance producers

**Files:** read both specs and all ledger entries; create the two E2E files in Section 3 during implementation; update the inventory for new test/source ownership; future baseline report under `docs/reviews/` at the actual execution date.

**Interfaces:** consumes the actual implementation SHA and approved isolated stack; produces a reconciled ledger, known-failure list and executable browser measurements.

- [ ] Run inventory Section 7's exact-cover command and record its output before editing.
- [ ] Complete program Section 8.1 preflight: `BASE_URL`, `API_URL`, proxy port, health and three synthetic credentials must all belong to the same harness; establish browser authority through the existing helper.
- [ ] Record existing frontend test/build results with program Section 8.3 commands; classify failures before migration.
- [ ] Create the two complete browser sources in Section 3; run `CI=true pnpm exec playwright test e2e/ui-c-page-matrix.spec.ts --project=chromium --workers=1` from the dashboard directory.
- [ ] Record which literal design assertions fail and which already pass; do not call all cases RED if some are characterization.
- [ ] Capture the source/data/breakpoint state register and review the file partition. Commit the baseline increment only if commit authorization exists.

**Checkpoint:** no unresolved missing owner, wrong backend target or fake live producer. Expected baseline is not a green C matrix.

### Task 01 — establish C token values and the real type scale

**Modify:** `src/styles/tokens.css`, `src/styles/index.css`, `src/styles/__tests__/tokens.test.ts`. **Test:** proposed `e2e/ui-c-foundation.spec.ts` (QA writes; coordinator runs/reviews).

**Interfaces:** consumes guideline Sections 3.2–3.4; produces stable HSL-triple semantic colours, root/body scale and measured geometry tokens.

- [ ] Add this complete first foundation test:

```ts
import { test, expect } from '@playwright/test';
import { setTheme } from './ui-c-helpers';

test('C foundation separates rem root from reading text', async ({ page }) => {
  await page.goto('/providers');
  await expect(page.locator('html')).toHaveCSS('font-size', '16px');
  await expect(page.locator('body')).toHaveCSS('font-size', '14px');
  await expect(page.locator('body')).toHaveCSS('line-height', '22px');
  await expect(page.locator('body')).toHaveCSS('background-image', 'none');
});

for (const light of [false, true]) {
  test(`C foundation paints the ${light ? 'light' : 'dark'} semantic surfaces`, async ({ page }) => {
    await page.goto('/providers');
    await setTheme(page, light);
    await expect(page.locator('body')).toHaveCSS('background-color', light ? 'rgb(247, 248, 250)' : 'rgb(21, 23, 28)');
    await expect(page.locator('body')).toHaveCSS('background-image', 'none');
    const radius = await page.evaluate(() => {
      const probe = document.createElement('div');
      probe.style.borderRadius = 'var(--radius-lg)';
      document.body.append(probe);
      const value = getComputedStyle(probe).borderRadius;
      probe.remove();
      return value;
    });
    expect(radius).toBe('6px');
  });
}
```

- [ ] Coordinator runs `CI=true pnpm exec playwright test e2e/ui-c-foundation.spec.ts --project=chromium --workers=1`; baseline root13px/gradient must fail these assertions, not fail for server startup.
- [ ] Convert the guideline's hex palette to HSL triples in `tokens.css`, including `--success-surface`, `--warning-surface`, `--destructive-surface`; preserve existing names and `body.light`. Add the matching Tailwind bridges `--color-success-surface`, `--color-warning-surface` and `--color-destructive-surface` in `@theme inline`.
- [ ] Retire the duplicate unlayered paint/type/radius owners: reduce the legacy `html, body` rule to reset-only, remove its font/background/color declarations and the legacy root `--radius`, and delete both the default and `body.light` body gradients. Set `html` root16 and body14/22/background/foreground in the semantic base layer. Keep unrelated legacy variables only for unmigrated consumers; they must not redefine semantic token names.
- [ ] Define `--control-height:32px`, `--radius:6px`, and 44px touch target rules. Replace the multiplicative Tailwind radius scale with explicit roles: `--radius-sm:4px`, `--radius-md:4px`, `--radius-lg:6px`, `--radius-xl:10px`, and `--radius-2xl` through `--radius-4xl:10px`; update the old 8px token expectation accordingly.
- [ ] Keep the existing semantic-accent bridge while bare `var(--accent)` consumers remain; do not add another temporary colour alias. Legacy component gradients may remain only on unmigrated surfaces and must not paint the global body or override the new semantic tokens.
- [ ] Run `pnpm test src/styles/__tests__/tokens.test.ts`, `pnpm exec tsc --noEmit` and the foundation browser case. Request review of both token representations and computed values; authorized commit checkpoint: `style(dashboard): establish the C token and typography foundation`.

**Checkpoint:** root/body test GREEN; current application still starts; full page matrix may remain RED on unmigrated pages, explicitly reported.

### Task 02 — freeze common controls and field semantics

**Modify:** `src/components/ui/button.tsx`, `input.tsx`, `textarea.tsx`, `badge.tsx`, `avatar.tsx`, `separator.tsx`, `skeleton.tsx`, `dropdown-menu.tsx`, `tooltip.tsx`, `tabs.tsx`.

**Create:** the four control/layout files and four primitive test files in Section 1. **Preserve:** Base UI props/ref/render behaviour; existing size/variant names.

**Interfaces:** Section 2.2 exactly; do not use Radix `asChild` or introduce a second state mechanism.

- [ ] Create this complete Field behaviour test before the Field implementation:

```tsx
import { it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Field } from '../field';
import { Input } from '../input';

it('associates a field error without losing the readable value', () => {
  render(
    <Field label="Agent name" error="Choose a name your team can recognise.">
      {props => <Input {...props} value="Research" readOnly />}
    </Field>,
  );
  const input = screen.getByRole('textbox', { name: 'Agent name', exact: true });
  expect(input).toHaveValue('Research');
  expect(input).toHaveAttribute('readonly');
  expect(input).toHaveAttribute('aria-invalid', 'true');
  expect(input).toHaveAccessibleDescription('Choose a name your team can recognise.');
});
```

- [ ] Add this Button behaviour case before introducing pending props:

```tsx
import { it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Button } from '../button';

it('blocks duplicate activation while a real operation is pending', async () => {
  const click = vi.fn();
  const view = render(<Button busy busyLabel="Saving" onClick={click}>Save</Button>);
  const pending = screen.getByRole('button', { name: 'Saving', exact: true });
  expect(pending).toBeDisabled();
  expect(pending).toHaveAttribute('aria-busy', 'true');
  await userEvent.click(pending);
  expect(click).not.toHaveBeenCalled();
  view.rerender(<Button onClick={click}>Save</Button>);
  await userEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
  expect(click).toHaveBeenCalledTimes(1);
});
```

- [ ] Add this controlled-tab characterization before adoption; it must exercise the actual Base UI wrapper and may already pass, which is not a manufactured RED:

```tsx
import { it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '../tabs';

function TabsHarness() {
  const [value, setValue] = useState('details');
  return (
    <Tabs value={value} onValueChange={next => setValue(String(next))}>
      <TabsList>
        <TabsTrigger value="details">Details</TabsTrigger>
        <TabsTrigger value="history">History</TabsTrigger>
        <TabsTrigger value="locked" disabled>Locked</TabsTrigger>
      </TabsList>
      <TabsContent value="details">Details panel</TabsContent>
      <TabsContent value="history">History panel</TabsContent>
    </Tabs>
  );
}

it('keeps controlled selection and native tab keyboard behaviour', async () => {
  const user = userEvent.setup();
  render(<TabsHarness />);
  const details = screen.getByRole('tab', { name: 'Details', exact: true });
  const history = screen.getByRole('tab', { name: 'History', exact: true });
  await user.click(history);
  expect(history).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByText('History panel')).toBeVisible();
  await user.click(details);
  expect(details).toHaveAttribute('aria-selected', 'true');
  const locked = screen.getByRole('tab', { name: 'Locked', exact: true });
  expect(locked).toHaveAttribute('aria-disabled', 'true');
  expect(locked).toHaveAttribute('aria-selected', 'false');
});
```

- [ ] Run `pnpm test src/components/ui/__tests__/Field.test.tsx src/components/ui/__tests__/Button.test.tsx`; record missing new interfaces as the initial RED, then ensure behaviour assertions fail before completion of the implementation. Run Tabs.test.tsx separately and retain any already-passing behaviour as characterization.
- [ ] Implement Section 2.2's native wrappers and field associations; add checkbox/radio tests that exercise native label/Space/Arrow selection and disabled state. Use existing required/number/password/URL semantics instead of a new validation library.
- [ ] Normalize every Button variant/size: 32px minimum on desktop, 44px on narrow/coarse-pointer; 13/20px short control copy, 4px corners, 2px focus; keep `xs/sm/icon-*` API names without preserving unreadable 24/28px hit targets. Fix the secondary colour-mix inputs using complete `hsl(...)` colours.
- [ ] Add Tabs wrapper tests using Base UI's actual API: controlled `value`/`onValueChange`, disabled tab, panel lifetime when changing selections, keyboard orientation and tabindex. Do not adopt the wrapper in consumers until these pass; do not add a parallel tab controller.
- [ ] Coordinator extends the foundation browser suite to measure the real topbar “Toggle theme” button and an actual converted field: light/dark, hover/focus, 767/768 and coarse-pointer. Unit tests do not prove painted geometry.
- [ ] Run `pnpm test src/components/ui/__tests__/Field.test.tsx src/components/ui/__tests__/Button.test.tsx src/components/ui/__tests__/ChoiceControl.test.tsx src/components/ui/__tests__/Tabs.test.tsx` and TypeScript, then coordinator browser tests. Review the new APIs before releasing them to page owners; authorized commit checkpoint: `feat(dashboard): define consistent C controls and field semantics`.

**Checkpoint:** exact shared API frozen, no new dependency, no main-source import of test helpers.

### Task 03 — shared surfaces, status, notices and confirmation

**Modify:** `src/components/ui/card.tsx`, `alert.tsx`, `dialog.tsx`, `sheet.tsx`; `src/components/StatusBadge.tsx`, `RuntimeBadge.tsx`, `StateNotice.tsx`, `ErrorNotice.tsx`, `MarkdownViewer.tsx`, `ConfirmDialog.tsx`; `src/components/layout/PageHeader.tsx`, `SectionCard.tsx`.

**Tests:** existing matching suites under `src/components/__tests__/` and `src/components/layout/__tests__/`; proposed overlay browser file is QA-owned.

**Interfaces:** existing props in Section 2.1. Retain StateNotice's actual supported `kind` union; use domain refusal/mutation state instead of pretending it has new state producers.

- [ ] QA creates `e2e/ui-c-overlays.spec.ts` with real shared-dialog focus/Escape/return-focus and painted-surface cases before the overlay conversion; later G/A/W supply cases that QA adds to the same QA-owned file.
- [ ] Replace StatusBadge's obsolete hard-coded-colour expectations with this readable-state behaviour, while retaining size-hook tests:

```tsx
it('keeps unknown and completed states semantically distinct', () => {
  const view = render(<StatusBadge status="COMPLETED" />);
  expect(screen.getByText('Completed', { exact: true })).toBeInTheDocument();
  view.rerender(<StatusBadge status="SOMETHING_NEW" />);
  expect(screen.getByText('Unknown', { exact: true })).toBeInTheDocument();
  expect(screen.queryByText('Completed', { exact: true })).not.toBeInTheDocument();
});
```

- [ ] Run `pnpm test src/components/__tests__/StatusBadge.test.tsx`; the baseline uppercase/raw fallback must fail for the documented human-state contract. Keep enum values unchanged in APIs and comparisons.
- [ ] Centralize this exact label/tone mapping: HEALTHY→Healthy/success; DEGRADED→Degraded/warning; UNHEALTHY→Unhealthy/danger; RETIRED→Retired/neutral; PENDING→Pending/info; INITIALIZING→Initializing/info; RUNNING→Running/info; EXECUTING→Executing/info; PAUSED→Paused/warning; WAITING_INPUT→Waiting for input/warning; COMPLETED→Completed/success; FAILED→Failed/danger; CANCELLED→Cancelled/neutral; ABORTED→Aborted/danger; APPROVED→Approved/success; DENIED→Denied/danger; EXPIRED→Expired/neutral; DRAFT→Draft/neutral; REJECTED→Rejected/danger; anything else→Unknown/neutral. Do not blanket title-case data enums in reducers. Because this shared component changes copy across domains, the coordinator performs one foundation-phase expectation sweep across the affected baseline suites (15 files matched at `fe7d2b94`), with each domain owner reviewing its slice; normal single-domain ownership resumes after task 05.
- [ ] Set PageHeader h1 to 26/32 and SectionCard heading to 14/22. Use 6px object surfaces, 10px overlays, no card shadow and no blur. Preserve header actions and explanatory body text.
- [ ] Restyle ConfirmDialog in place with shared Buttons and unchanged refs/callbacks/role; retain its Cancel-first danger logic, inline DOM, backdrop cancellation, unique ids and opener restoration. Keep AlertDialog wrapper HOLD.
- [ ] Re-scan all `src/**/*.test.tsx` and existing `e2e/*.spec.ts` for displayed status literals and update only assertions whose label changed under this mapping; retain enum/input/action assertions. Include page/component/browser suites outside the F-owned list in the coordinator sweep.
- [ ] Run `pnpm test src/components/__tests__/ConfirmDialog.test.tsx src/components/__tests__/StatusBadge.test.tsx src/components/__tests__/RuntimeBadge.test.tsx src/components/__tests__/StateNotice.test.tsx src/components/__tests__/ErrorNotice.test.tsx src/components/__tests__/MarkdownViewer.test.tsx src/components/layout/__tests__/PageHeader.test.tsx src/components/layout/__tests__/SectionCard.test.tsx`, then the full frontend suite at task 05 to catch cross-domain copy expectations.
- [ ] Coordinator checks actual nested dialog focus/Escape and title/body paint. Preserve semantic tests; expected class/colour/copy updates must name the design rule. Authorized commit checkpoint: `style(dashboard): unify C surfaces and feedback semantics`.

**Checkpoint:** no loss of authority refusal, sanitization, actionable retry or confirmation keyboard contract.

### Task 04 — manual, bounded notification summaries

**Modify:** `src/components/Toast.tsx`, `NotificationBell.tsx`; their existing unit suites. **Protected:** `src/utils/notificationRoutes.ts` mapping semantics and `useWebSocket` subscription behaviour.

**Interfaces:** preserve browser-only events and known View destinations; add manual local dismiss without calling persisted mark-read APIs.

- [ ] Insert this test inside the existing Toast describe block, using its verified `renderToast`, `emit`, `act`, `fireEvent` and fake timers:

```tsx
it('requires manual dismissal instead of expiring a summary', () => {
  renderToast();
  emit({ type: 'run.completed', payload: { status: 'COMPLETED' }, timestamp: 't1' });
  act(() => vi.advanceTimersByTime(60_000));
  expect(screen.getByText('Run Completed')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss Run Completed', exact: true }));
  expect(screen.queryByText('Run Completed')).not.toBeInTheDocument();
});
```

- [ ] Run `pnpm test src/components/__tests__/Toast.test.tsx -t 'requires manual dismissal'`; baseline removal after five seconds must produce RED.
- [ ] Remove expiry timers; retain event subscription/noise filtering and duplicate delivery handling. For ordinary events, semantic kind is `event.type`; for `aria.notification`, it is the fine-grained `payload.type`, never coarse `resourceType`. Group key is that semantic kind plus the existing resolved destination (or one unknown-destination bucket for that kind). Ordinary non-allowlisted events remain excluded; an unknown fine-grained `payload.type` inside allowlisted `aria.notification` enters one finite Other group. Retain latest safe text/count, not every event payload.
- [ ] Keep at most five groups visible; provide “More notifications” for hidden finite groups. Do not reorder or replace the focused group's controls/text until focus leaves; pending updates may aggregate separately on that group. Manual dismiss clears local summary only.
- [ ] Add tests for 100 same-kind events yielding one count group; 100 allowlisted `aria.notification` events with unknown fine-grained `payload.type` yielding one Other group; unknown outer event types such as `custom.event` remaining excluded; focused group's DOM/control retained; overflow disclosure accessible; dismiss makes no mark-read request; events without destination have no fake View action.
- [ ] Update only timer-specific old expectations under UX-01. Preserve existing burst/route/failed-run/dedup tests; distinguish changed copy from semantic assertions.
- [ ] Run `pnpm test src/components/__tests__/Toast.test.tsx src/components/__tests__/NotificationBell.test.tsx` and coordinator `notification-toast.spec.ts` / `notification-bell.spec.ts` browser gates. Authorized commit checkpoint: `feat(dashboard): make notification summaries explicit and dismissible`.

**Checkpoint:** finite grouping, focus stability and local/persisted separation proved; no no-loss event-history claim.

### Task 05 — shell, fallback and foundation handoff

**Modify:** F STYLE shell entries from ledger: `Layout.tsx`, `layout/AppSidebar.tsx`, `MobileNav.tsx`, `ShellTopBar.tsx`, `ui/sidebar.tsx`, `pages/NotFoundPage.tsx`. **Protect:** `main.tsx`, `App.tsx`, `DrawerContext.tsx`, `AmbientInvalidation.tsx` logic.

**Interfaces:** same groups/URLs, theme preference, health evidence and height measurement.

- [ ] Add foundation tests for the real theme button at coarse-pointer and narrow widths using `expectControl(..., true)`, both themes and no horizontal document overflow; baseline sub-44px control is RED.
- [ ] Add route-matrix 404 `h1` case and preserve existing `NotFoundPage.test.tsx` navigation assertions.
- [ ] Convert shell chrome to C; preserve desktop rail defaults at 1100px, mobile strip/Sheet below768, existing current-route attributes and Configure entry event. F removes conflicting `.rail` paint only after its shell consumers migrate.
- [ ] Make unknown runtime/provider health readable, not a guessed success; preserve source-based values and no duplicated sockets. Apply C to the connection banner rather than using fixed yellow literals.
- [ ] Run `pnpm test src/components/__tests__/Layout.test.tsx src/components/__tests__/DrawerContext.test.tsx src/components/layout/__tests__ src/hooks/__tests__/useAmbientInvalidation.test.tsx src/pages/__tests__/NotFoundPage.test.tsx` and TypeScript.
- [ ] Coordinator runs full frontend coverage/build and the foundation/overlay cases, then shell/theme/404/mobile-navigation existing E2E. Page-layout failures on intentionally unmigrated routes are recorded against tasks 06–22, not patched with F overrides; shell/navigation/focus failures block foundation handoff. Freeze a reviewed foundation head before creating G/A/K/C/W worktrees. Authorized commit checkpoint: `style(dashboard): finish the C shell and responsive navigation`.

**Checkpoint:** Tasks01–05 GREEN on integrated head; new source APIs, tests and owned files added to the ledger; no foundation browser failures handed off as somebody else's page work.

### Task 06 — Overview, queues and board

**Files:** G1 row in program Section5, including all inline Kanban create/edit/bulk controls. **Tests:** `pages/__tests__/OverviewPage.test.tsx`; `components/__tests__/{KanbanBoard,DecisionQueue,AttentionQueue,ExecutiveSummary,MorningBriefing,ActivityTimeline}.test.tsx`.

**Interfaces:** existing query/queue data, locked-ordering and per-item busy callbacks unchanged; consumes F PageHeader/SectionCard/controls and A AgentTeam without editing it.

- [ ] Coordinator runs `ui-c-page-matrix.spec.ts -g 'C route / '` for RED: the old Overview title has its own `text-2xl`, not shared26px. Add actual queue partial/loading/error and long-card cases using existing Overview/queue fixtures.
- [ ] Replace the Overview title block with `<PageHeader title="Overview" description="Decisions first — what waits on you, then the board." />`; compose one clear decision hierarchy, preserving all-clear authority checks.
- [ ] Replace all board card/lane/status/empty/editor controls with C compositions. Preserve actual lane set, native drag source events, mobile selector and correct task detail; no simulated stage selector from the prototype.
- [ ] Pin keyboard focus after real card movement and per-item pending with existing callback fixtures; retain meaningful operational controls instead of hiding them to simplify screenshots.
- [ ] Run `pnpm test src/pages/__tests__/OverviewPage.test.tsx src/components/__tests__/KanbanBoard.test.tsx src/components/__tests__/DecisionQueue.test.tsx src/components/__tests__/AttentionQueue.test.tsx src/components/__tests__/ExecutiveSummary.test.tsx src/components/__tests__/MorningBriefing.test.tsx src/components/__tests__/ActivityTimeline.test.tsx` and TypeScript.
- [ ] Coordinator integrates any required F selector retirement, then runs `decision-first-overview`, `overview-dashboard`, `kanban-board`, `kanban-keyboard`, `kanban-hitl` and the C route/state cases. Authorized commit checkpoint: `style(dashboard): migrate the complete C Overview and board`.

**Checkpoint:** populated, partial, empty and long-content boards usable; no queue truthfulness or drag regression.

### Task 07 — review, native asks and task detail

**Files:** `ReviewWorkspace.tsx`, `ReviewPanels.tsx`, `ReviewQueue.tsx`, `ApprovalToolDetails.tsx`, `DiffPreview.tsx`, `NativePermissionAsk.tsx`, `TaskDrawer.tsx`.

**Interfaces:** preserve existing callbacks, native options, expiration/correlation, ask-less transitions, bulk exclusion and drawer/review mutual exclusion.

- [ ] QA creates `e2e/ui-c-governance-seams.spec.ts` and adds target-geometry assertions to the actual seeded TaskDrawer/native-ask flow: major title18px, readable body14px, 44px touch actions, no raw id in primary name; run against the foundation+oldG tree to establish the specific remaining RED.
- [ ] Reuse `ReviewPanels.test.tsx` cases for native bulk exclusion, clarification and ask-less outcomes; add a declined mutation fixture asserting the entered request-changes reason remains and no success state is shown.
- [ ] Migrate the complete drawer and review body, not only chrome; keep review actions in their existing authorized zones and result evidence read-only. Preserve editable-field Escape and nested Cancel-first confirmations.
- [ ] Run `pnpm test src/components/__tests__/TaskDrawer.test.tsx src/components/__tests__/ReviewPanels.test.tsx src/components/__tests__/ReviewWorkspace.test.tsx src/components/__tests__/ReviewQueue.test.tsx` and TypeScript.
- [ ] Coordinator runs `review-decision-zone`, `core-permissions`, `approvals-decision-flow` and the new governed/overlay tests; verify a different task opens different evidence and returns to its own trigger.
- [ ] Request a producer/consumer seam review with C tool cards before marking GREEN. Authorized commit checkpoint: `style(dashboard): migrate governed review and task surfaces`.

**Checkpoint:** native questions are not generic boolean approvals; no duplicated authorization or lost input.

### Task 08 — Ops and housekeeping

**Files:** `pages/OpsPage.tsx`, `components/HousekeepingPanel.tsx`; corresponding existing tests. **Consumes:** G07 asks/review and F controls; emits no new event/API contract.

- [ ] Run C `/ops` page-title case for RED on the decorative-prefix heading; add a browser case for the existing cleanup preview before execution, with long names and both themes.
- [ ] Use `<PageHeader title="Operations" ...>` through its existing description/actions expressions; replace legacy panel/approval/button/brief styling throughout the page, retaining refresh schedules and domain handlers.
- [ ] Change the current bare-colour `var(--accent)` INITIALIZING dot to the semantic info/primary role using `hsl(var(--primary))`; record this closes the G side of the accent seam.
- [ ] Migrate selection/dry-run/confirmation/result inside Housekeeping; a click on preview never executes cleanup; preserve observed counts and failures.
- [ ] Run `pnpm test src/pages/__tests__/OpsPage.test.tsx src/components/__tests__/HousekeepingPanel.test.tsx`; coordinator runs `ops-monitoring`, `ops-approval-surface`, `housekeeping-cleanup`, C `/ops` and governed cases.
- [ ] Review and close G ownership, including shared ReviewQueue consumed by C. Authorized commit checkpoint: `style(dashboard): migrate operations and cleanup safeguards`.

**Checkpoint:** complete G source set owned and verified; cleanup is still governed, not a demo transition.

### Task 09 — Crew, catalog and shared agent identity

**Files:** `pages/CrewPage.tsx`, `components/{AgentCard,AgentCatalog,AgentTeam}.tsx` and corresponding existing suites.

**Interfaces:** same agent/domain callbacks; AgentTeam remains compatible with Overview.

- [ ] Coordinator runs C `/crew` for RED on the emoji title and adds coarse-pointer checks on actual roster actions; extend existing fixtures for missing health/cost data rather than inventing zeroes.
- [ ] Set the existing PageHeader title to `Crew`; convert cards, test/stale rail, catalog, create/edit fields and retire controls as a single surface. Keep the origin-based test/stale folding behaviour.
- [ ] Use Field/Select/ChoiceControl for the existing controls; retain runtime combinations, capability constraints and existing validation. Icons replace emoji without becoming new accessible text.
- [ ] Keep role/capability, health, runtime and current assignment distinct; unknown agent label is human-readable, not a short UUID.
- [ ] Run `pnpm test src/pages/__tests__/CrewPage.test.tsx src/components/__tests__/AgentCard.test.tsx src/components/__tests__/AgentCatalog.test.tsx` and TypeScript; coordinator runs `crew-crud`, `crew-telemetry`, `journey-crew-deploy-run` and C route/state checks.
- [ ] Verify AgentTeam in the integrated Overview. Authorized commit checkpoint: `style(dashboard): migrate Crew and agent identity to C`.

**Checkpoint:** no hidden test/stale agents exposed to make a test pass; shared identity remains compatible.

### Task 10 — AgentDrawer

**Files:** `components/AgentDrawer.tsx`, `components/__tests__/AgentDrawer.test.tsx`.

**Interfaces:** same open/selected agent/run and backlog/live merge semantics; no stop/injection authority changes.

- [ ] Extend the existing two-agent selection fixture to assert no first-agent title/activity leaks into the second selection; coordinator pins real drawer text14px and touch actions44px for RED where current paint diverges.
- [ ] Migrate header, runtime/status, stream, evidence and existing operational controls using F primitives; retain all live reducers, subscriptions and stable selected-run logic.
- [ ] Preserve focus return and safe nested confirmation; no placeholder avatar glow or raw internal ids in primary labels.
- [ ] Run `pnpm test src/components/__tests__/AgentDrawer.test.tsx` and TypeScript; coordinator executes AgentDrawer flows in `multi-agent-lifecycle`, `agent-dev-workflow-governance` and the C overlay suite.
- [ ] Review backlog/live and stop feedback specifically. Authorized commit checkpoint: `style(dashboard): migrate the complete agent activity drawer`.

**Checkpoint:** C appearance does not drop incoming frames or imply an unconfirmed stop.

### Task 11 — Runs and selected run detail

**Files:** `pages/RunsPage.tsx`; `pages/__tests__/RunsPage.live.test.tsx`. Coordinator exclusively edits `pages/__tests__/QuickWins.test.tsx`.

**Interfaces:** current filters/create/pause/resume/cancel/detail callbacks; data enums unchanged; consumes F fields/statuses.

- [ ] Replace the obsolete short-UUID expectation in QuickWins with this case in its existing `RunsPage agent display names` describe block:

```tsx
it('names unavailable agent context without exposing an internal fallback id', async () => {
  mockListAgents.mockResolvedValue([]);
  mockListRuns.mockResolvedValue([run('r-2', 'deadbeef-1234-5678-9abc-def012345678', 'FAILED')]);
  renderPage(<RunsPage />);
  expect(await screen.findByRole('cell', { name: 'Agent unavailable', exact: true })).toBeInTheDocument();
  expect(screen.queryByText('deadbeef', { exact: true })).not.toBeInTheDocument();
});
```

- [ ] Coordinator records RED with `pnpm test src/pages/__tests__/QuickWins.test.tsx -t 'names unavailable agent'` and the C `/runs` missing-h1 case.
- [ ] Replace the page h2 block with PageHeader `Runs`, compose the existing status/agent filters with `FilterBar`, and use actual human agent/task context. Fall back to “Agent unavailable”, not a guessed name or fabricated producer.
- [ ] Migrate start form, table, buttons and RunDetailView. Null usage stays unreported; each row opens its own run evidence; pause/resume/cancel preserve existing handlers and pending/error semantics.
- [ ] Run `pnpm test src/pages/__tests__/RunsPage.live.test.tsx`; coordinator runs full QuickWins, `runs-page`, `observability-live`, `journey-agent-run-report` and C `/runs` after any F selector retirement.
- [ ] Authorized commit checkpoint: `style(dashboard): migrate run management with readable identity`.

**Checkpoint:** preserve QuickWins Workflows assertions while intentionally replacing its UUID presentation expectation.

### Task 12 — provider inventory

**Files:** `pages/ProvidersPage.tsx`, `pages/__tests__/ProvidersPage.test.tsx`.

**Interfaces:** existing read-only core/provider API and health state; no added editor.

- [ ] Extend the existing health-error fixture so unavailable evidence is not rendered Healthy or zero providers; coordinator adds real table/status type and boundary checks to `/providers` for remaining visual RED.
- [ ] Convert both provider/runtime tables, statuses, links and source-state surfaces to C; keep title `Agent Providers`, read-only role and actual Configure remedy.
- [ ] Do not move RuntimeCredentialsCard into this route or invent runtime support.
- [ ] Run `pnpm test src/pages/__tests__/ProvidersPage.test.tsx`; coordinator runs `adk-providers`, `core-execution-modes`, `config-knowledge-honesty` and C provider cases.
- [ ] Review A's full ledger disposition. Authorized commit checkpoint: `style(dashboard): migrate provider inventory without changing configuration scope`.

**Checkpoint:** provider status reflects evidence, not request success/failure guesses.

### Task 13 — knowledge governance

**Files:** `pages/KnowledgePage.tsx`, `pages/__tests__/KnowledgePage.test.tsx`.

**Interfaces:** existing library/version/review/editor API and operator authority; G DiffPreview/C notice are consumed without forks.

- [ ] Add failing label/keyboard assertions for current raw filter/review form controls using existing page fixtures; coordinator checks long ownership/resource labels and small mobile decision targets on `/knowledge`.
- [ ] Migrate every branch: promotion path, agent spaces, submitted review, unified library, submit form, view/review/promote dialogs. Retain title `Knowledge Governance` and all existing controls.
- [ ] Associate fields through Field; use existing Tabs where a tabset exists; preserve editor draft lifecycle and actual permission refusal.
- [ ] Run `pnpm test src/pages/__tests__/KnowledgePage.test.tsx` and TypeScript; coordinator runs `knowledge-review`, `journey-knowledge-promotion`, `config-knowledge-honesty` and C knowledge state cases.
- [ ] Review provenance/attribution and unsafe-content boundary. Authorized commit checkpoint: `style(dashboard): migrate all knowledge governance surfaces`.

**Checkpoint:** partial ownership data is labelled, not filled with ids or invented attribution.

### Task 14 — memory

**Files:** `pages/MemoryPage.tsx`, `pages/__tests__/MemoryPage.test.tsx`.

**Interfaces:** existing entity/fact/proposal/recall/sensitivity/authority semantics; same session notice contract.

- [ ] Extend the actual read-only/operator-refusal fixtures: detail remains readable and prohibited mutation controls do not send requests; add keyboard access/label tests for tabs and raw selects before conversion.
- [ ] Migrate entity list, Proposal Inbox, detail/provenance, search/filter controls, create/edit and retirement confirmations. Keep human display names, no UUID fallback in labels.
- [ ] Preserve unknown, loading, filtered empty and failure states; do not auto-run recall or add a server cache.
- [ ] Run `pnpm test src/pages/__tests__/MemoryPage.test.tsx`; coordinator executes `memory-onboarding` and new C memory state/authority cases in both themes.
- [ ] Review all tabs and collapsed disclosures, not only the first view. Authorized commit checkpoint: `style(dashboard): migrate memory governance and provenance`.

**Checkpoint:** no new authority, data mutation or inferred attribution.

### Task 15 — reports and isolated content

**Files:** `pages/ReportsPage.tsx`, `components/ReportContentViewer.tsx` and their existing test files. QA owns `e2e/ui-c-report-boundary.spec.ts`.

**Interfaces:** HTML stays `sandbox=""`; Markdown stays sanitized; ReportsPage still owns generate/amend/regenerate/archive.

- [ ] QA creates `e2e/ui-c-report-boundary.spec.ts` with a harmless parent-mutation sentinel and wide-content case before the reader conversion; record the actual browser result rather than a jsdom inference.
- [ ] Add this structural characterization to `ReportContentViewer.test.tsx`:

```tsx
it('retains a fully sandboxed HTML report boundary', () => {
  const { container } = render(<ReportContentViewer content="<!doctype html><html><body>Report</body></html>" title="Report" />);
  const frame = container.querySelector('iframe');
  expect(frame).not.toBeNull();
  expect(frame).toHaveAttribute('sandbox', '');
});
```

- [ ] This sandbox attribute already exists; label that test characterization, not RED. Establish RED from the C report heading emoji/size and real wide-content/overlay appearance, not by weakening the sandbox.
- [ ] Remove only the decorative title prefix; retain `Generative UI · Agent Report Workspace` text. Migrate list, reader, editor and owned actions; keep view-only result-body context distinct from page mutations.
- [ ] Extend K tests for safe Markdown, correct selected report and failed amend draft retention; no unit claim of actual iframe execution isolation.
- [ ] Run `pnpm test src/pages/__tests__/ReportsPage.test.tsx src/components/__tests__/ReportContentViewer.test.tsx` and TypeScript. Coordinator uses a harmless browser sentinel that tries to set a parent-only marker from iframe content and asserts it remains unset; test actual wide report overflow in the same browser suite.
- [ ] Run `reports-generation`, `journey-agent-run-report`, C report boundary and page cases. Authorized commit checkpoint: `style(dashboard): migrate reports while retaining content isolation`.

**Checkpoint:** no unsafe HTML path, no loss of report-page capabilities and no unit-only browser isolation claim.

### Task 16 — Chat records, workflow steps and delegation

**Files:** `pages/ChatPage.tsx`, `components/WorkflowStepper.tsx`, `DelegationTree.tsx`; corresponding four existing test suites (live/mobile plus two components).

**Interfaces:** current selected thread/run, G ReviewQueue, workflow step/handoff shape and mobile switching.

- [ ] Extend `ChatPage.mobile.test.tsx` with preserved selection after pane/back transitions and unreadable/overflow state on long labels; coordinator checks 900/901 boundary before styling.
- [ ] Migrate ThreadRow/MessageBubble/HandoffMarker and all list/thread/search/review/injection controls; preserve title `Run conversations` and actual thread selection.
- [ ] Style stepper/tree evidence with shared statuses and readable relationships; no invented activity animation, timeline percentages or new tree runtime.
- [ ] Run `pnpm test src/pages/__tests__/ChatPage.live.test.tsx src/pages/__tests__/ChatPage.mobile.test.tsx src/components/__tests__/WorkflowStepper.test.tsx src/components/__tests__/DelegationTree.test.tsx` and TypeScript.
- [ ] Coordinator runs `chat-smoke`, `mobile-flows` and C route/governance seam cases using the integrated G ReviewQueue.
- [ ] Authorized commit checkpoint: `style(dashboard): migrate run conversations and orchestration context`.

**Checkpoint:** selected record/step context survives responsive mode changes.

### Task 17 — main Aria page and registered tool cards

**Files:** `pages/MainChatPage.tsx`, `chat/AriaThread.tsx`, `components/main-chat/{ConversationSidebar,ProgressTimeline}.tsx`, `components/chat/{ApprovalToolUI,ClarificationToolUI,MemoryProposalToolUI}.tsx`. **Protect:** AriaRuntimeProvider, decisionToolkit, ariaAdapter and useLiveProgress contracts.

- [ ] Coordinator runs C `/aria` for RED on the absent `h1`; add tests for draft persistence while history/runtime remounts and for pending/cancel state using existing MainChatPage fixtures.
- [ ] Use a stable visible `Aria` heading in the existing header, keep `activeTitle` as conversation context and preserve the conversation collapse control. Do not move the composer under the keyed provider.
- [ ] Migrate list/thread, progress, errors, slash controls and native tool cards. Keep POST SSE answer authority, operational progress secondary, REST replay and abort-plus-cancel semantics.
- [ ] Do not add uploads or voice here because the panel or generic element library contains controls. Preserve current supported features only.
- [ ] Run `pnpm test src/pages/__tests__/MainChatPage.test.tsx src/components/chat/__tests__/ApprovalToolUI.test.tsx src/components/chat/__tests__/ClarificationToolUI.test.tsx src/components/chat/__tests__/MemoryProposalToolUI.test.tsx` and TypeScript.
- [ ] Coordinator runs `aria-main-chat`, `aria-timeout-cancel`, `aria-conversation-id-regression`, C chat preservation and G/C native-option seam cases. Authorized commit checkpoint: `style(dashboard): migrate Aria page without changing turn ownership`.

**Checkpoint:** draft remains stable; failed cancel is not presented as a stopped run; no feature-parity claim beyond tested behaviour.

### Task 18 — floating Aria panel, attachments and decisions

**Files:** `components/AriaPanel.tsx`, `AriaActivityStrip.tsx`, `AriaApprovalCard.tsx`, `AriaClarificationCard.tsx`, `AriaProposalCard.tsx`, `SlashCommandMenu.tsx`, and all five `components/aria/` TSX entries.

**Interfaces:** same global launcher and conversation handoff; retain attachment budgets, reducers, retry and actual decision producers.

- [ ] Add failure/readonly keyboard and long-content cases to existing panel/card tests; coordinator pins FAB/send overlap and body/target sizes before changing appearance.
- [ ] Migrate FAB/header/messages/composer/attachment chips/preview/decision cards/activity as one surface. Retain JPEG/PNG/WebP checks, five-image/4MiB/10MiB limits and pre-stream rejection restoration.
- [ ] Preserve external settlement/deduplication and shared OperatorSessionNotice export consumed by F/K; do not change C-owned notice props during parallel work.
- [ ] Run `pnpm test src/components/__tests__/AriaPanel.test.tsx src/components/__tests__/AriaApprovalCard.test.tsx src/components/__tests__/AriaClarificationCard.test.tsx src/components/__tests__/AriaProposalCard.test.tsx src/components/__tests__/AriaActivityStrip.test.tsx src/components/__tests__/SlashCommandMenu.test.tsx` and TypeScript.
- [ ] Coordinator runs `aria-attachments`, `aria-engine-unification`, `aria-session-id`, `fab-send-overlap` plus C chat/overlay matrix. Actual live ask tests remain separately authorized and cannot be replaced by fabricated approval JSON.
- [ ] Authorized commit checkpoint: `style(dashboard): migrate the complete floating Aria experience`.

**Checkpoint:** panel and page share visual rules while their existing capability differences stay explicit.

### Task 19 — assistant-ui elements

**Files:** the 14 exact `components/assistant-ui/elements/*.tsx` entries in inventory Section4, from `attachment.aui.tsx` through `tooltip-icon-button.tsx`.

**Interfaces:** preserve compound exports and assistant-ui state bindings. Reachability of a file does not mean every exported voice/media control is enabled.

- [ ] QA creates `e2e/ui-c-chat-preservation.spec.ts` and adds focused screenshot/computed-style assertions for rendered message/tool/reasoning/attachment examples; each case uses its existing typed message/tool fixture, not a fabricated operational producer. Tasks 17/18 supply cases that QA adds to this same QA-owned suite.
- [ ] Normalize compound surfaces, Markdown, tools, suggestions, file/image/media and icon buttons. Preserve reasoning disclosure and truthful terminal states; no generated reasoning or progress.
- [ ] Keep component exports, runtime context and input handlers unchanged. Use F controls only where their semantics match the actual assistant-ui component.
- [ ] Run `pnpm test src/pages/__tests__/MainChatPage.test.tsx src/components/chat/__tests__ src/components/__tests__/AriaPanel.test.tsx` and TypeScript; coordinator exercises all reachable visual branches in chat-preservation cases.
- [ ] Review the whole C-owned set, including page/panel seams and PROTECT entries with zero unintended changes. Authorized commit checkpoint: `style(dashboard): unify assistant-ui element surfaces`.

**Checkpoint:** no unsupported feature activated to make the element catalogue look complete.

### Task 20 — workflows and templates

**Files:** `pages/WorkflowsPage.tsx`, `components/{TemplatesPanel,RunTemplateModal,TemplateEditorModal}.tsx`; matching existing suites. Coordinator owns QuickWins.

**Interfaces:** same template parameters, step order, YAML parser/handoff and workflow API; C owns WorkflowStepper/DelegationTree, not W.

- [ ] Add invalid-template and pending-start input tests to existing template suites; coordinator pins keyboard close/focus of current raw YAML/merge dialogs before conversion.
- [ ] Migrate page, WorkflowCard, StepCard, selection/merge/YAML dialogs, template list/editor and launch fields. Preserve current buttons/callbacks and confirmation consequences.
- [ ] Use F Field/Select/Dialog anatomy; keep actual parsing and validation. Do not add a new YAML editor/library or workflow execution mechanism.
- [ ] Run `pnpm test src/pages/__tests__/WorkflowsPage.test.tsx src/components/__tests__/TemplatesPanel.test.tsx src/components/__tests__/RunTemplateModal.test.tsx`; coordinator runs full QuickWins after A11/W20 changes.
- [ ] Coordinator runs `workflow-ui-interaction-e2e`, `workflow-template-e2e`, `workflow-validation-e2e`, `workflow-yaml-e2e`, `journey-workflow-yaml` and C page/overlay cases. Authorized commit checkpoint: `style(dashboard): migrate workflows and template operations`.

**Checkpoint:** actual runnable template/parameter linkage retained; no competing shared-test edits.

### Task 21 — scheduled jobs

**Files:** `pages/ScheduledJobsPage.tsx`, `pages/__tests__/ScheduledJobsPage.test.tsx`.

**Interfaces:** existing one-shot/recurring parser, preview, mutation callbacks and confirm-delete behaviour.

- [ ] Add this test inside the existing token-surface describe block, using its inspected `ui()` and `mockListJobs` fixtures:

```tsx
it('exposes the create form as an accessible named dialog', async () => {
  ui();
  await userEvent.click(screen.getByRole('button', { name: /New Job/ }));
  expect(screen.getByRole('dialog', { name: 'New Job', exact: true })).toBeInTheDocument();
  expect(screen.getByRole('textbox', { name: 'Title', exact: true })).toBeInTheDocument();
});
```

- [ ] Run `pnpm test src/pages/__tests__/ScheduledJobsPage.test.tsx -t 'accessible named dialog'`; baseline `.modal-dialog` lacks the required named-dialog semantics. Record failure reason.
- [ ] Convert the header to PageHeader `Scheduled Jobs`; compose existing category/status filters with `FilterBar` and use shared Dialog/Field/Select/ChoiceControl for the complete create/edit surface. Retain actual cron preview, schedule parsing, defaults and notification fields.
- [ ] Coordinator deliberately updates old `.page-header h2` selector expectations to role-based h1 under UX-02; keep job title/count/schedule/action semantics pinned.
- [ ] Run the full ScheduledJobsPage suite and TypeScript; coordinator runs `scheduled-jobs-page` plus keyboard/readonly/error/long C overlay cases.
- [ ] Authorized commit checkpoint: `style(dashboard): migrate jobs and accessible schedule forms`.

**Checkpoint:** create/edit/confirm-delete all usable by keyboard; a cancel/backdrop action never deletes a job.

### Task 22 — Configure, Settings and credentials

**Files:** `components/ConfigureModal.tsx`, `SystemConfigPanel.tsx`, `RuntimeCredentialsCard.tsx`, `GitCredentialCard.tsx`, `pages/SettingsPage.tsx` and their existing suites.

**Interfaces:** existing `act:open-configure` tabs `skills/llm/config/runtime`; no new route; Qoder credential remains under LLM Providers, Git under Runtime.

- [ ] Coordinator adds the browser case in Section5.2 for tab keyboard operation, Settings heading and durable focus return; raw `div role=tab` controls must fail keyboard reachability before conversion.
- [ ] Adopt existing Base UI Tabs with explicit values and shared Field/Select/ChoiceControl. Preserve which panes mount/unmount and which drafts survive closing; do not infer lifecycle from visual tab appearance.
- [ ] Convert SkillsPane/RuntimePane, Settings forms/table, SystemConfig controls and both credential cards. Preserve known lifetimes, masked values, clear-after-settlement and stored-versus-verified distinctions.
- [ ] Preserve hidden/closed modal inertness and Escape priority. No unsupported permission editing is added to the read-only skill catalogue.
- [ ] Run `pnpm test src/components/__tests__/ConfigureModal.test.tsx src/pages/__tests__/SettingsPage.test.tsx src/components/__tests__/SystemConfigPanel.test.tsx src/components/__tests__/RuntimeCredentialsCard.test.tsx src/components/__tests__/GitCredentialCard.test.tsx` and TypeScript.
- [ ] Coordinator runs `configure-modal-close`, `config-knowledge-honesty`, relevant `core-permissions` and C overlay tests; verify actual remediation links still open the right tab. Authorized commit checkpoint: `style(dashboard): migrate configuration and credential surfaces`.

**Checkpoint:** no secret leak, credential relocation, invented revoke action or hidden focus target.

### Task 23 — integrated cascade closure and exact-cover gate

**Files:** F's `styles/index.css`, `styles/tokens.css`, token tests; coordinator-owned mixed-domain unit tests, QA-owned E2E selectors and ledger updates. No page-owner file is silently reassigned.

**Interfaces:** all 115 baseline entries plus approved new files have explicit disposition; G08 has closed the bare-accent dependency.

- [ ] Reconcile the exact current file set with the inventory; confirm PROTECT entries have no unreviewed semantic diff and HOLD wrappers were neither deleted nor falsely marked adopted.
- [ ] Run all C browser cases on the integrated tree; capture remaining legacy-painted failures before removing CSS. Baseline tests must target computed output, not merely absence of a selector string.
- [ ] Remove fully migrated `.btn`, `.panel`, modal/page-specific, gradient and hard-coded status rules; retain only required global layout/accessibility/scrollbar/theme bridge. Preserve test/state hooks or have QA deliberately update selectors in QA-owned E2E and the coordinator update mixed-domain unit expectations.
- [ ] Complete the accent seam in one change: zero bare `var(--accent)` colour consumers, one semantic HSL owner, and `--color-accent: hsl(var(--accent))`. Verify selected/focused surfaces in both themes.
- [ ] Run full unit/coverage, build and existing browser suite serially. Known obsolete uppercase, emoji, h2 or timed-toast assertions are changed only under their explicit UX/design rule, not blanket deleted.
- [ ] Compare the merged tree's source coverage and state register before review. Authorized commit checkpoint: `style(dashboard): remove legacy styling after the C migration`.

**Checkpoint:** no mixture hidden behind `!important`; old flow CSS already absent is not scheduled for deletion again.

### Task 24 — final acceptance and independent review

**Files:** QA's six new C suites, existing test files owned by the coordinator, dated sanitized `docs/reviews/` evidence. No new product feature.

**Interfaces:** consumes the frozen integrated head and approved isolated stack; produces observed per-criterion results, not a generic green badge.

- [ ] Run the program's full stack identity/token/proxy preflight; verify `API_URL` fixtures and browser requests address the same implementation backend.
- [ ] Run every new C suite and the complete existing browser suite serially; report skipped credential/core/LLM cases separately as NOT RUN.
- [ ] Execute all actual page, inline form, menu, overlay and state branches registered by tasks06–22 at 320/390/1024/1440, light/dark, plus 767/768, 900/901, 1099/1100 breakpoints, coarse pointer, keyboard, 200% zoom and reduced motion.
- [ ] Capture the exact-head visual matrix and send the same capture set to four independent read-only UI lenses from program Section9.1; retain source/runtime separation.
- [ ] Route defects to the same file owner; fix in a separate worktree, rerun tests and repeat the same four visual lenses on the new final head. An earlier PASS does not survive a new fix automatically.
- [ ] Record actual core/replay/cancel/permission producers in live cases; never substitute the prototype, fabricated approval data or jsdom for their evidence.
- [ ] Run final inventory, `git diff --check`, source scope and secret/sensitive-artifact review; request user release authorization only after all required gates are resolved.

**Checkpoint:** one full-site C bundle; no claim of complete migration from per-stream tests, token adoption or screenshot review alone. No push/merge is automatic.

## 5. Additional concrete browser seeds

These cases are written by QA before the corresponding production conversion. They supplement—not replace—the domain fixture/state register. They are not all expected to fail at baseline; preservation checks that already pass are explicitly characterization.

### 5.1 Touch-control foundation

Append to `e2e/ui-c-foundation.spec.ts`; import `expectControl` and `expectNoPageOverflow` from Section3's helper:

```ts
test('C narrow shell keeps its theme control reachable', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/providers');
  await expectControl(page.getByRole('button', { name: 'Toggle theme', exact: true }), true);
  await expectNoPageOverflow(page);
});
```

Add a separate Playwright browser context with `hasTouch: true` and `isMobile: true` for coarse-pointer assertions; viewport resizing alone is not proof of pointer modality. Do not use CSS `zoom` alone to claim browser 200% zoom acceptance.

### 5.2 Configure keyboard and embedded Settings

Create/append to `e2e/ui-c-overlays.spec.ts`:

```ts
import { test, expect } from '@playwright/test';

test('C Configure exposes keyboard tabs and returns focus to its opener', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto('/');
  const opener = page.getByRole('button', { name: 'Open configuration', exact: true });
  await opener.click();
  const dialog = page.getByRole('dialog', { name: /Configure/ });
  await expect(dialog).toBeVisible();
  const skills = dialog.getByRole('tab', { name: 'Skills', exact: true });
  await skills.focus();
  await page.keyboard.press('ArrowRight');
  const llm = dialog.getByRole('tab', { name: 'LLM Providers', exact: true });
  await expect(llm).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(llm).toHaveAttribute('aria-selected', 'true');
  await expect(dialog.getByRole('heading', { name: 'Settings', level: 2 })).toBeVisible();
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
});
```

Preserve the existing closed-state `.modal/.modal-scrim` visibility/inertness assertions; new keyboard tests do not authorize deletion of those regression cases. Programmatic `focus()` is used here to isolate arrow behaviour; the full keyboard gate must also reach the trigger/tab through actual Tab navigation.

### 5.3 No fabricated RED

For pure restyling, a literal computed-style or responsive assertion can provide RED. For preserved behaviour, a passing characterization is the correct baseline. For a new API, a missing export can be the first failure, but finish with real user-visible behaviour assertions after the module exists. Never label a timeout caused by a dead server, wrong API origin, missing credential or stale dataset as the intended RED.

## 6. Exact command map

Set the dashboard directory as a **subshell** for these commands; the main session remains in the isolated repository worktree. Unit commands in tasks are relative to the dashboard. No `npx` fallback that installs an unintended package.

| Gate | Command | Executor |
|---|---|---|
| One task's listed unit files | `pnpm test` followed by the exact paths printed in that task | Owner |
| TypeScript | `pnpm exec tsc --noEmit` | Owner in its worktree |
| Full frontend | `pnpm test -- --coverage` then `pnpm build` | Coordinator, serial |
| C foundation | `CI=true pnpm exec playwright test e2e/ui-c-foundation.spec.ts --project=chromium --workers=1` | Coordinator |
| C pages | `CI=true pnpm exec playwright test e2e/ui-c-page-matrix.spec.ts --project=chromium --workers=1` | Coordinator |
| C overlays | `CI=true pnpm exec playwright test e2e/ui-c-overlays.spec.ts --project=chromium --workers=1` | Coordinator |
| C chat | `CI=true pnpm exec playwright test e2e/ui-c-chat-preservation.spec.ts --project=chromium --workers=1` | Coordinator |
| C authority seams | `CI=true pnpm exec playwright test e2e/ui-c-governance-seams.spec.ts --project=chromium --workers=1` | Coordinator |
| C report isolation | `CI=true pnpm exec playwright test e2e/ui-c-report-boundary.spec.ts --project=chromium --workers=1` | Coordinator |
| Existing regression suite | `CI=true pnpm exec playwright test --project=chromium --workers=1` | Coordinator |

For existing E2E basenames named in tasks, resolve to `e2e/<basename>.spec.ts`, which the preceding inventory audit verified. No invented test filename is treated as existing evidence. A task's browser suite runs only after its explicit proposed producer has been created.

## 7. Commit and handoff policy

Each task has a suggested new-commit message for the implementation phase. Before any commit, obtain applicable authorization, inspect status and staged/unstaged changes, stage exact owned files only, run required checks, then create a new commit; never amend/skip hooks automatically. If commits are not authorized, keep the verified increment as a scoped uncommitted diff and report that fact.

At the end of planning, the user chooses execution mode:

1. **Subagent-driven:** foundation sequentially; then G/A/K/C/W in isolated worktrees with source review per task and coordinator-only browser gates.
2. **Inline:** execute the same task order in this session with review checkpoints; file ownership, TDD and final four-lens QA still apply.

Neither choice waives separate permissions for installation, live core costs, shared-stack changes, publication or merge.

## 8. Planning self-review

| Check | Result |
|---|---|
| Spec coverage | Guideline Sections 2–7 map to tasks 01–22; Section 8 UX deltas map to tasks 03/04/09–22; Section 9 maps to every owner task; Section 10 maps to 23/24 |
| Source coverage | Baseline ledger remains 115 unique entries; planned additions are separately registered; no source file is deleted or reassigned by this plan |
| Task independence | Tasks 00–05 are serial; G/A/K/C/W are file-disjoint after the foundation freeze; C executes shared elements before page/panel consumers |
| Interface consistency | Section 2.2 names the exact new APIs; existing domain props remain frozen; ConfirmDialog/AlertDialog and Switch dispositions are explicit |
| Test ownership | QA alone writes shared/new E2E and browser fixtures; domain owners write single-domain units; the coordinator owns mixed-domain QuickWins and runs/reviews browser gates |
| Verification | Task-local RED/GREEN, coordinator browser gates, full frontend/browser suites and final four-lens review are named; unrun live tiers remain NOT RUN |
| Placeholder scan | No unresolved placeholders; proposed files are explicitly future work, not evidence of implementation |
| Planning evidence | Local document links and source line bounds validated; task numbering 00–24 complete; 115-file exact-cover reconciliation passed |
| Not verified | No application tests, builds, browser flows, live core calls or production UI changes were executed for this planning delivery |
