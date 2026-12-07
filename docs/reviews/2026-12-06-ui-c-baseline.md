# C UI Migration — Baseline Characterization (Task 00)

| Field | Value |
|---|---|
| Date | 2026-12-06 (HKT) |
| Implementation head | `fe7d2b94cb4d976d13e85d9e57a01cc9b29aef28` |
| Branch / worktree | `feat/ui-c-dense-ops` in the isolated worktree `cca71c/aria-conductor` |
| Program | [C / Dense Operations migration plan](../superpowers/plans/2026-12-06-ui-c-migration-plan.md), [execution task 00](../superpowers/plans/2026-12-06-ui-c-execution-tasks.md) |
| Specs | [C component guideline](../superpowers/specs/2026-12-06-ui-c-component-guideline.md), [migration inventory](../superpowers/specs/2026-12-06-ui-c-migration-inventory.md) |
| Scope | Baseline evidence only. Two QA-owned E2E producers created; inventory register updated. No production UI, backend, package, lockfile, fixture, migration or config edit |
| Overall status | Unit tier PASS (observed); build PASS (observed); inventory exact-cover PASS (observed); browser page matrix NOT RUN (no approved isolated harness); live core/LLM tiers NOT RUN |
| Expected baseline | Not a green C matrix — every unmigrated route is expected to fail literal C title assertions for documented design reasons |

This report is sanitized: no credentials, tokens or personal data are included, and no screenshot/log artifact outside the repository is referenced. Every observed claim cites the exact command and its captured output; source-only claims are labelled `INFERRED` with `file:line` evidence.

## 1. Preflight at the implementation head

Program §8.1 checklist, observed on this head:

| Item | Observed | Evidence |
|---|---|---|
| HEAD | `fe7d2b94cb4d976d13e85d9e57a01cc9b29aef28` | `git rev-parse HEAD` |
| Working tree before edits | Only the four untracked planning Markdown files (`docs/superpowers/plans/2026-12-06-ui-c-{execution-tasks,migration-plan}.md`, `docs/superpowers/specs/2026-12-06-ui-c-{component-guideline,migration-inventory}.md`) | `git status --short` |
| Node | `v20.20.2` | `node --version` |
| pnpm | `9.15.9` | `pnpm --version` |
| Playwright | `1.61.0` (`@playwright/test ^1.61.0`) | `pnpm exec playwright --version`, `act-dashboard/package.json` |
| Dependencies | Present at `agent-control-tower/act-dashboard/node_modules`; no install/update performed by this task | `ls`, package/lockfile untouched (`git status --short -- package.json pnpm-lock.yaml` empty) |
| Browser availability | Google Chrome installed at `/Applications/Google Chrome.app`; Playwright cache also holds `chromium-1228`/`chromium-1255` | `ls` checks |
| Browser channel | Playwright runs `channel: 'chrome'` unless `PLAYWRIGHT_BROWSER_CHANNEL` overrides | `agent-control-tower/act-dashboard/playwright.config.ts` |
| Playwright server startup | None — the config does not start a server | `playwright.config.ts` (no `webServer` block) |

## 2. Inventory reconciliation (run before editing)

Command (inventory Section 7, run from the repository root, read-only), exact result:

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

```
{'source_files': 115, 'ledger_rows': 115, 'owners': {'F': 37, 'G': 20, 'A': 7, 'K': 4, 'C': 37, 'W': 10}, 'missing': [], 'extra': [], 'duplicates': []}
```

The `assert not missing and not extra and not duplicates` guard passed (exit 0). Interpretation:

- 115 non-test TSX source files, 115 unique ledger rows, exact owner counts `F37 / G20 / A7 / K4 / C37 / W10`.
- No file added, removed, duplicated or reassigned since the design baseline. There is no unresolved missing owner.
- The two new E2E producers live under `e2e/` outside `src/`; they do not enter the TSX ledger. The inventory's planned-additions register was updated to record their creation at this head (see Section 9).

## 3. Existing frontend unit/coverage and build results

Both commands were run serially at the head, from `agent-control-tower/act-dashboard`.

### 3.1 Unit suite with coverage — PASS

```bash
(cd agent-control-tower/act-dashboard && pnpm test -- --coverage)
```

Captured output (summary):

```
 Test Files  106 passed (106)
      Tests  1161 passed (1161)
   Start at  20:27:51
   Duration  16.39s (transform 6.20s, setup 26.10s, collect 28.05s, tests 61.40s, environment 53.86s, prepare 7.96s)

 % Coverage report from v8
-------------------|---------|----------|---------|---------|-------------------
All files          |   66.34 |    82.18 |   67.98 |   66.34 |
```

Exit code `0`. The coverage ratchet in `vitest.config.ts` (`lines: 5`, `branches: 60`, `functions: 40`) was met. Classification: **no pre-existing unit failures at this head**; nothing to exempt before migration. (React `act(...)` stderr lines appear in the log from existing suites; they are warnings, not failures.)

### 3.2 Production build — PASS

```bash
(cd agent-control-tower/act-dashboard && pnpm build)
```

Captured output (summary):

```
> tsc -b && vite build
vite v6.4.3 building for production...
✓ 3834 modules transformed.
dist/assets/index-CerOo4Xb.css           251.30 kB │ gzip:  41.29 kB
dist/assets/MainChatPage-DDtVeE-h.js     971.20 kB │ gzip: 288.90 kB
dist/assets/index_D_QIU91I.js          1,006.40 kB │ gzip: 308.86 kB
(!) Some chunks are larger than 500 kB after minification. ...
✓ built in 3.23s
```

Exit code `0`. Classification: build passes; the two >500 kB chunk warnings are pre-existing bundling advisories, not packaging changes of this task (no `package.json`/lockfile/Vite config edit).

## 4. Browser page matrix — producer created, execution NOT RUN

### 4.1 Created sources (QA-owned, verbatim from execution plan §3.1–3.2)

- `agent-control-tower/act-dashboard/e2e/ui-c-helpers.ts` — `setTheme`, `expectPageTitle` (literal 26px/32px h1), `expectControl` (32px desktop / 44px touch, `background-image: none`), `expectNoPageOverflow`.
- `agent-control-tower/act-dashboard/e2e/ui-c-page-matrix.spec.ts` — 13 routes × dark/light breadth-first route/title/overflow cases.

Collection was verified without launching a browser or contacting a server:

```bash
(cd agent-control-tower/act-dashboard && CI=true pnpm exec playwright test \
  e2e/ui-c-page-matrix.spec.ts --project=chromium --workers=1 --list)
```

```
Listing tests:
  [chromium] › ui-c-page-matrix.spec.ts:14:5 › C route / dark
  ...
Total: 26 tests in 1 file
```

The helper's theme contract matches the current implementation (`INFERRED` from source): the shell toggle is a button labelled `Toggle theme` with `aria-pressed` that toggles `document.body.classList.toggle('light', …)` and stores `aria-theme` (`src/components/layout/ShellTopBar.tsx:74-123,266`).

### 4.2 Required run — NOT RUN

The prescribed command was **not executed**:

```bash
(cd agent-control-tower/act-dashboard && CI=true pnpm exec playwright test \
  e2e/ui-c-page-matrix.spec.ts --project=chromium --workers=1)
```

Reason: no approved isolated deterministic stack exists in this environment (program §8.1). Observed preflight state:

| Prerequisite | Observed | Evidence |
|---|---|---|
| `BASE_URL`, `API_URL`, `LOCAL_CI_HEALTH_URL`, `VITE_BACKEND_PORT` | All unset | `env \| grep -E '^(BASE_URL\|API_URL\|LOCAL_CI_HEALTH_URL\|VITE_BACKEND_PORT\|ARIA_)'` → no matches |
| `ARIA_OPERATOR_BEARER_TOKEN`, `ARIA_PEER_CONTROL_TOKEN`, `ARIA_E2E_QODER_CREDENTIAL` | All unset | same command |
| Backend health | No listener on `:8080` (`curl` HTTP `000` to `/actuator/health`) | `curl -s -o /dev/null -w '%{http_code}' http://localhost:8080/actuator/health` |
| Frontend | `:5173` holds an unrelated `node` listener (IPv6 `[::1]:5173`) that answers `HTTP/1.1 404 Not Found` at `/`; it is not a verified build of this head and has no aligned backend | `curl -s -D - http://localhost:5173/`, `lsof -nP -iTCP:5173 -sTCP:LISTEN` |
| Deterministic harness | `CoreE2eApplication`/`CoreE2eSetup` not started (`agent-control-tower/act-app/src/test/java/io/aria/conductor/app/e2e/`) | no process, no credentials |
| Proxy alignment | Not verifiable (no running frontend started with `VITE_BACKEND_PORT`) | — |

Running the matrix against that unverified listener would produce server/identity failures, not design RED, which execution plan §5.3 explicitly forbids labelling as intended RED. No browser, endpoint, credential or screenshot evidence is claimed. All 26 cases remain **NOT RUN**.

## 5. Baseline design expectations from source — INFERRED only

No browser was executed; the following is a source-level characterization of what the 26 cases would assert at this head. It is `INFERRED`, not observed RED/GREEN. Shared basis: `PageHeader` renders `<h1 class="text-2xl leading-8 …">` (`src/components/layout/PageHeader.tsx:17-23`); the global `html, body { font: 13px/1.45 … }` (`src/styles/index.css:54`) makes Tailwind `text-2xl`/`leading-8` resolve to 19.5px/26px rather than 26px/32px (no `--text-2xl` override exists in `src/styles/tokens.css` or the `@theme inline` bridge at `src/styles/index.css:2211`).

| Route | Expected C title | Current source state | Expected literal outcome (INFERRED) |
|---|---|---|---|
| `/` | Overview | Own `<h1>Overview</h1>` `text-2xl leading-8` (`src/pages/OverviewPage.tsx:158`) | Role/level/name pass; 26/32 size fails (19.5/26) |
| `/crew` | Crew | `PageHeader title="👥 Crew"` (`src/pages/CrewPage.tsx:459`) | Exact name fails (emoji prefix); size fails |
| `/providers` | Agent Providers | `PageHeader title="Agent Providers"` (`src/pages/ProvidersPage.tsx:57`) | Name/level pass; size fails |
| `/runs` | Runs | `.page-header` `<h2>` wrapping `text-2xl` span (`src/pages/RunsPage.tsx:138-140`) | Level-1 heading missing; size fails |
| `/ops` | Operations | `PageHeader title="◈ Operations"` (`src/pages/OpsPage.tsx:310`) | Exact name fails; size fails |
| `/knowledge` | Knowledge Governance | `PageHeader title="Knowledge Governance"` (`src/pages/KnowledgePage.tsx:321`) | Name pass; size fails |
| `/memory` | Memory | `PageHeader title="Memory"` (`src/pages/MemoryPage.tsx:313`) | Name pass; size fails |
| `/reports` | Generative UI · Agent Report Workspace | `PageHeader title="📊 Generative UI · Agent Report Workspace"` (`src/pages/ReportsPage.tsx:286`) | Exact name fails (emoji prefix); size fails |
| `/aria` | Aria | No heading; conversation context is a plain `<div class="mc-header-title text-sm …">` (`src/pages/MainChatPage.tsx:510`) | h1 role/level/name fail |
| `/chat` | Run conversations | `PageHeader title="Run conversations"` (`src/pages/ChatPage.tsx:338`) | Name pass; size fails |
| `/workflows` | Workflows | `PageHeader title="Workflows"` (`src/pages/WorkflowsPage.tsx:334`) | Name pass; size fails |
| `/scheduled-jobs` | Scheduled Jobs | `<h2>📅 Scheduled Jobs</h2>` (`.page-header`, `src/pages/ScheduledJobsPage.tsx:192-193`) | Level-1 heading missing; exact name fails; size fails |
| `/ui-c-route-not-found` | Page not found | `<h2>Page not found</h2>` (`src/pages/NotFoundPage.tsx:6`) | Level-1 heading missing |

Already-passing sub-assertions above are characterization (title text that is already correct), not manufactured failures. The `expectNoPageOverflow` results are **NOT VERIFIED** for all routes without a browser. The expected baseline is therefore not a green C matrix, consistent with the task checkpoint; the actual RED/GREEN split must be recorded when an approved harness runs the command in Section 4.2.

## 6. Source/data/breakpoint state register

Breakpoints and theme (source-verified):

| Dimension | Current value | Source |
|---|---|---|
| Sidebar expanded default | `min-width: 1100px` (acceptance boundary 1099/1100) | `src/components/Layout.tsx:108` |
| Mobile navigation switch | `MOBILE_BREAKPOINT = 768` (767/768) | `src/hooks/use-mobile.ts:3` |
| Chat single-pane switch | `max-[900px]` / `min-[901px]` (900/901) | `src/pages/ChatPage.tsx:336-353`, `src/pages/MainChatPage.tsx:479` |
| Acceptance viewports | 320 / 390 / 1024 / 1440 (+ coarse pointer, 200% zoom) | migration plan §9, execution plan task 24 |
| Themes | `body.light` + localStorage `aria-theme`, toggle labelled `Toggle theme` | `src/components/layout/ShellTopBar.tsx:74-123,266` |

Data/fixture producers available at this head:

| Producer class | Actual source | Usable without live core? |
|---|---|---|
| Deterministic core harness (synthetic operator/peer/Qoder credentials, harness-only control routes) | `agent-control-tower/act-app/src/test/java/io/aria/conductor/app/e2e/{CoreE2eApplication,CoreE2eSetup,CoreE2eController,CoreE2eScenarios}.java` | Requires the approved isolated stack — NOT RUN here |
| REST seeding fixtures for E2E | `agent-control-tower/act-dashboard/e2e/fixtures.ts` (`seedAgent`, `seedAdkAgent`, `seedWorkflow`, `seedKnowledgeItem`, `seedKanbanItem`, `seedRun`, `setScenario`, `approveRunApproval`, …); browser authority via `establishOperatorSession` | Needs `API_URL` + operator credential — NOT RUN here |
| Unit fixtures | 106 colocated Vitest suites under `src/**/__tests__/` (executed in Section 3) | Yes — PASS observed |

State register mapping (program §7 rows) to producers, with baseline execution status:

| State | Producer that exists | Baseline status |
|---|---|---|
| Empty / loading / error / stale / partial | Existing per-page unit fixtures and query-state suites (executed in §3) | Unit characterization exists; browser states NOT RUN |
| Busy / duplicate activation | Domain mutation fixtures in existing unit suites | Unit characterization exists; browser NOT RUN |
| Authority denied | Operator-session refusal paths in unit suites (`establishOperatorSession` for browser) | Unit characterization exists; browser NOT RUN |
| Native ask / expiry | Harness scenarios via `e2e/fixtures.ts` + `CoreE2e*` routes | NOT RUN (no harness) |
| Long / mixed-language | Synthetic presentation fixtures permitted in unit/browser tier | Not yet created for C matrix — follow-up in page tasks |
| Live answer / cancel / replay | Real core + SSE + server cancellation | NOT RUN (needs separately approved live runtime/cost scope) |
| Touch / keyboard / zoom | Real browser input/viewport/coarse pointer | NOT RUN (no harness) |

## 7. Baseline failure classification

| Tier | Result | Classification |
|---|---|---|
| Inventory exact-cover | PASS (`115/115`, no missing/extra/duplicate) | Coverage evidence only; not rendered-state proof |
| Frontend unit + coverage | PASS (`106` files, `1161` tests, exit 0) | No pre-existing failures |
| Frontend build | PASS (exit 0; chunk-size advisories only) | No pre-existing failure |
| Page-matrix browser suite | NOT RUN | Environment prerequisite missing (no approved isolated stack), not a product verdict |
| Existing browser suite / live core / LLM tiers | NOT RUN | Outside this task's available harness; no fabricated PASS |

## 8. NOT RUN register

- `CI=true pnpm exec playwright test e2e/ui-c-page-matrix.spec.ts --project=chromium --workers=1` — no approved isolated stack (Section 4.2).
- Complete existing Playwright suite (`CI=true pnpm exec playwright test --project=chromium --workers=1`) — same prerequisite.
- `bash scripts/local-ci.sh e2e` / `frontend` lanes — would require installation/harness authorization not granted to this task.
- Any live core/SSE/cancel/replay, credential or LLM evidence — requires separately approved runtime and cost scope.
- Screenshot-based visual review (four-lens loop) — future task 24.

## 9. Ownership, file partition and changed files

Ownership review at the head (Section 2): every one of the 115 non-test TSX files has exactly one of `F/G/A/K/C/W`; no overlap, no orphan. The file partition is unchanged by this task.

Changed/created files in this increment:

| File | Change |
|---|---|
| `agent-control-tower/act-dashboard/e2e/ui-c-helpers.ts` | Created — QA-owned browser measurement helper (execution plan §3.1) |
| `agent-control-tower/act-dashboard/e2e/ui-c-page-matrix.spec.ts` | Created — QA-owned route/title/overflow matrix (execution plan §3.2) |
| `docs/superpowers/specs/2026-12-06-ui-c-migration-inventory.md` | Updated §5.1 planned-additions register: the two files above recorded as created 2026-12-06 at `fe7d2b94`; `e2e/ui-c-foundation.spec.ts` attribution corrected to Task 01 to match execution plan §4 Task 01 (was listed as Task 00) |
| `docs/reviews/2026-12-06-ui-c-baseline.md` | This report |

No production UI source, backend, `package.json`, lockfile, fixture, migration or Vite/Vitest/Playwright configuration was edited. The four untracked planning Markdown files keep their original content except the authorized inventory register update above.

## 10. Concerns and follow-ups

1. **No approved stack in this environment**: the browser matrix and all live tiers remain NOT RUN. The coordinator must execute Section 4.2 on an approved isolated harness before any C page can claim observed RED/GREEN.
2. **Stale foreign listener on `:5173`**: a `node` process answers 404 there. It must not be treated as the frontend under test; the harness run needs its own `BASE_URL`/`VITE_BACKEND_PORT`.
3. **Inventory/plan inconsistency fixed**: `e2e/ui-c-foundation.spec.ts` was registered as "Task 00" in the inventory but is produced by execution task 01; the register now matches the plan.
4. **Title metric**: baseline root is 13px (`src/styles/index.css:54`), so `text-2xl` headings compute to 19.5px — the 26/32 literal fails on every route even where the title text already matches (INFERRED; must be confirmed in the browser once the harness exists).
5. **Unit coverage vs. UI surface**: overall lines 66.34% with generated `ui/*` wrappers and several pages well below that; coverage numbers do not establish state completeness (program §8.3).
6. **Commit state**: see the Task 00 hand-off report for the exact local commit and any files intentionally left uncommitted (the planning-doc register update and `.superpowers` report are not part of the source commit).
