import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { MemoryPage } from '../MemoryPage';
import type {
  MemoryEntityDetail,
  MemoryEntityView,
  MemoryFactView,
  MemoryProposalView,
} from '../../api/memory';
import type { DecisionLesson } from '../../api/lessons';

// The real api/memory module runs; only the transport is mocked, so the tests
// assert the exact wire path and body the MemoryController serves.
vi.mock('../../api/client', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
    defaults: { headers: { common: {} as Record<string, string> } },
  },
}));

import client from '../../api/client';

const get = vi.mocked(client.get);
const post = vi.mocked(client.post);
const patch = vi.mocked(client.patch);

function ok(data: unknown) {
  return Promise.resolve({ data } as never);
}

function entity(over: Partial<MemoryEntityView> = {}): MemoryEntityView {
  return {
    id: 'e1',
    kind: 'PERSON',
    canonicalKey: 'person:happy',
    displayName: 'Happy',
    sensitivity: 'INTERNAL',
    status: 'ACTIVE',
    origin: 'OPERATOR',
    mergedInto: null,
    version: 1,
    createdAt: null,
    updatedAt: null,
    ...over,
  };
}

function fact(over: Partial<MemoryFactView> = {}): MemoryFactView {
  return {
    id: 'f1',
    entityId: 'e1',
    factKey: 'preferred_editor',
    valueText: 'IntelliJ IDEA',
    valueType: 'STRING',
    status: 'ACTIVE',
    origin: 'OPERATOR',
    sensitivity: 'INTERNAL',
    confidence: null,
    validFrom: null,
    validTo: null,
    version: 1,
    ...over,
  };
}

function proposal(over: Partial<MemoryProposalView> = {}): MemoryProposalView {
  return {
    id: 'p1',
    subjectType: 'ENTITY',
    entityId: 'p9',
    factKey: 'person:newfriend',
    valueText: 'Newfriend',
    predicate: null,
    toEntityId: null,
    status: 'PENDING',
    origin: 'EXTRACTION',
    sensitivity: 'INTERNAL',
    confidence: null,
    createdAt: null,
    validFrom: null,
    ...over,
  };
}

function detail(over: Partial<MemoryEntityDetail> = {}): MemoryEntityDetail {
  return {
    entity: entity(),
    facts: [fact()],
    relations: [],
    links: [],
    assertions: [],
    ...over,
  };
}

/** Routes GETs by exact path; entity/proposal lists answer per `status` param. */
function routeGets(options: {
  entities?: (status: string | undefined, q?: string) => unknown;
  proposals?: (status: string | undefined) => unknown;
  lessons?: (status: string | undefined) => unknown;
  relations?: (q?: string) => unknown;
  facts?: (q?: string) => unknown;
  assertions?: (q?: string) => unknown;
  detail?: unknown;
  agents?: unknown;
  vault?: unknown;
}) {
  get.mockImplementation((url: string, config?: { params?: Record<string, string> }) => {
    if (url === '/api/v1/agents') {
      return ok(options.agents ?? []);
    }
    if (url === '/api/v1/lessons') {
      return ok(options.lessons ? options.lessons(config?.params?.status) : []);
    }
    if (url === '/api/v1/memory/vault-status') {
      if (options.vault instanceof Error) return Promise.reject(options.vault);
      return ok(options.vault ?? {
        sources: [
          {
            id: 'memory-vault', label: 'Verified memory vault', enabled: false,
            endpoint: 'http://127.0.0.1:8181', collections: ['memory-verified'],
            state: 'DISABLED', reason: 'qmd-disabled', checkedAt: null,
          },
        ],
      });
    }
    if (url === '/api/v1/memory/entities') {
      return ok(options.entities
        ? options.entities(config?.params?.status, config?.params?.q)
        : []);
    }
    if (url === '/api/v1/memory/proposals') {
      return ok(options.proposals ? options.proposals(config?.params?.status) : []);
    }
    if (url === '/api/v1/memory/relations') {
      return ok(options.relations ? options.relations(config?.params?.q) : []);
    }
    if (url === '/api/v1/memory/facts') {
      return ok(options.facts ? options.facts(config?.params?.q) : []);
    }
    if (url === '/api/v1/memory/assertions') {
      return ok(options.assertions ? options.assertions(config?.params?.q) : []);
    }
    if (url.startsWith('/api/v1/memory/entities/')) {
      const configured = options.detail;
      return ok(
        typeof configured === 'function'
          ? configured(config?.params?.status)
          : configured ?? detail(),
      );
    }
    return Promise.reject(new Error(`unexpected GET ${url}`));
  });
}

function ui(options: { staleTime?: number } = {}) {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: options.staleTime },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <MemoryPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  post.mockResolvedValue({ data: entity() } as never);
  patch.mockResolvedValue({ data: entity() } as never);
});

describe('MemoryPage — floating Aria button clearance', () => {
  it('leaves a bottom safe area so the FAB never covers Retire controls', () => {
    routeGets({});
    const { container } = ui();

    expect(container.querySelector('.memory-page')).toHaveClass('pb-24');
  });
});

describe('MemoryPage — entity list', () => {
  it('lists ACTIVE entities with their canonical key and asks for the ACTIVE page', async () => {
    routeGets({ entities: () => [entity()] });
    ui();

    expect(await screen.findByText('Happy')).toBeInTheDocument();
    expect(screen.getByText('person:happy')).toBeInTheDocument();
    expect(get).toHaveBeenCalledWith('/api/v1/memory/entities', { params: { status: 'ACTIVE' } });
    // A pending-decision empty inbox is an honest empty state, not a hidden panel.
    expect(get).toHaveBeenCalledWith('/api/v1/memory/proposals', { params: { status: 'PENDING' } });
    expect(await screen.findByText(/no proposals awaiting a decision/i)).toBeInTheDocument();
  });

  it('shows an honest empty state when there is no memory yet', async () => {
    routeGets({});
    ui();

    expect(await screen.findByText(/no memory entities yet/i)).toBeInTheDocument();
  });

  it('shows the loading notice while the first page is in flight', async () => {
    get.mockImplementation(() => new Promise(() => {}));
    ui();

    expect(await screen.findByText('Loading memory…')).toBeInTheDocument();
    expect(screen.getByText('Loading proposals…')).toBeInTheDocument();
  });

  it('renders the backend failure for a 403 read instead of an empty list', async () => {
    get.mockRejectedValue({ response: { status: 403, data: {} } });
    ui();

    expect(await screen.findByText('Failed to load memory entities.')).toBeInTheDocument();
    expect(screen.getByText('Failed to load memory proposals.')).toBeInTheDocument();
    expect(screen.queryByText(/no memory entities yet/i)).not.toBeInTheDocument();
  });

  it('reports the section counts as unavailable on a failed read, never as zero', async () => {
    get.mockRejectedValue({ response: { status: 403, data: {} } });
    ui();

    await screen.findByText('Failed to load memory entities.');
    // A failed read proves nothing about the counts: zero and unknown are
    // different claims, and the heading must not make the zero one.
    expect(screen.queryByText(/\/ 0 active/)).not.toBeInTheDocument();
    expect(screen.queryByText(/\/ 0 pending/)).not.toBeInTheDocument();
    expect(screen.getAllByText(/unavailable/).length).toBeGreaterThanOrEqual(2);
  });

  it('uses the design-system page class and carries no inline metrics', async () => {
    routeGets({
      entities: () => [entity()],
      proposals: (status) => (status === 'PENDING' ? [proposal()] : []),
    });
    const { container } = ui();
    await screen.findByText('Happy');

    const root = container.querySelector('[data-view="memory"]') as HTMLElement;
    expect(root).toHaveClass('memory-page');
    expect(root).not.toHaveAttribute('style');
    // Metrics come from `.memory-page` in index.css; no node keeps an inline one.
    expect(container.querySelectorAll('.memory-page [style]')).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: /new entity/i }));
    const dialog = screen.getByRole('dialog', { name: /create memory entity/i });
    expect(dialog.querySelectorAll('[style]')).toHaveLength(0);
  });

  it('renders the entities and proposal inbox on token card surfaces', async () => {
    routeGets({
      entities: () => [entity()],
      proposals: (status) => (status === 'PENDING' ? [proposal()] : []),
    });
    const { container } = ui();
    await screen.findByText('Happy');

    expect(container.querySelector('[data-slot="page-header"]')).not.toBeNull();
    // Entities and the proposal inbox are both token Card surfaces.
    expect(container.querySelectorAll('[data-slot="card"]').length).toBeGreaterThanOrEqual(2);
  });

  it('renders a non-authority failure as the backend message', async () => {
    get.mockImplementation((url: string) =>
      url === '/api/v1/memory/proposals' || url === '/api/v1/lessons'
        ? ok([])
        : Promise.reject({
            response: { status: 500, data: { message: 'memory store unavailable' } },
          }),
    );
    ui();

    expect(await screen.findByText('memory store unavailable')).toBeInTheDocument();
    expect(screen.queryByTestId('operator-session-notice')).not.toBeInTheDocument();
  });

  // Spec :309-313 ("the operator cannot approve what they cannot see") and review
  // finding M2: this test used to pin the ABSENCE of an Open control on a PENDING
  // row, because the default detail read 404s a pending entity. The requirement
  // changed — the operator review read (`status=PENDING`) now exists — so the pin
  // is inverted deliberately: the row must be openable, and the open must ask for
  // the review read.
  it('opens a PENDING entity through the operator review read (status=PENDING)', async () => {
    routeGets({
      entities: (status) =>
        status === 'PENDING'
          ? [entity({ id: 'p9', status: 'PENDING', origin: 'EXTRACTION', displayName: 'Newfriend' })]
          : [],
      detail: detail({
        entity: entity({
          id: 'p9',
          status: 'PENDING',
          origin: 'EXTRACTION',
          displayName: 'Newfriend',
        }),
        facts: [
          fact({
            id: 'f9',
            entityId: 'p9',
            factKey: 'proposed_nickname',
            valueText: 'Newf',
            status: 'PENDING',
          }),
        ],
      }),
    });
    ui();

    fireEvent.click(await screen.findByRole('tab', { name: 'Pending entities' }));

    expect(await screen.findByText('Newfriend')).toBeInTheDocument();
    expect(get).toHaveBeenCalledWith('/api/v1/memory/entities', { params: { status: 'PENDING' } });
    expect(screen.getByRole('button', { name: 'Open' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Open' }));

    // The operator sees what they are approving: the detail renders the PENDING
    // entity and its proposed PENDING fact.
    expect(await screen.findByText('proposed_nickname')).toBeInTheDocument();
    expect(screen.getByText('Newf')).toBeInTheDocument();
    expect(get).toHaveBeenCalledWith('/api/v1/memory/entities/p9', {
      params: { status: 'PENDING' },
    });
    // Approving is the only way out of PENDING: the mutation surface stays ACTIVE-only.
    expect(screen.queryByRole('button', { name: /retire entity/i })).not.toBeInTheDocument();
    // Same for the fact rows the proposal carries. A PENDING fact is review
    // material: its decision belongs to the proposal card's approve/reject, and a
    // fact-level retire would leave the proposal itself dangling.
    expect(screen.getByText('proposed_nickname')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /retire fact/i })).not.toBeInTheDocument();
    // A review read is read-only: opening it must not fire a mutation.
    expect(post).not.toHaveBeenCalled();
    expect(patch).not.toHaveBeenCalled();
  });
});

// T46 Item 4 (final review Minor 4): both reads on this page are bounded pages
// (`MemoryController.DEFAULT_LIST_LIMIT` = 50, `MemoryProposalService.INBOX_LIMIT`
// = 50) and neither response carries a total, so a full page is the ONLY evidence
// the page has that more rows may exist. A length rendered as a total is a silent
// undercount the operator reads as "that is all there is".
describe('MemoryPage — a capped page is never presented as a total', () => {
  const PAGE_CAP = 50;

  it('labels a full entity page as at least that many, not as the count', async () => {
    routeGets({
      entities: () =>
        Array.from({ length: PAGE_CAP }, (_, i) =>
          entity({ id: `e${i}`, canonicalKey: `person:${i}`, displayName: `Person ${i}` }),
        ),
    });
    ui();

    expect(
      await screen.findByText(`/ showing ${PAGE_CAP} of at least ${PAGE_CAP} active`),
    ).toBeInTheDocument();
    expect(screen.queryByText(`/ ${PAGE_CAP} active`)).not.toBeInTheDocument();
  });

  it('labels a full proposal page as at least that many, not as the count', async () => {
    routeGets({
      proposals: () =>
        Array.from({ length: PAGE_CAP }, (_, i) =>
          proposal({ id: `p${i}`, factKey: `fact_${i}`, valueText: `value ${i}` }),
        ),
    });
    ui();

    expect(
      await screen.findByText(`/ showing ${PAGE_CAP} of at least ${PAGE_CAP} pending`),
    ).toBeInTheDocument();
    expect(screen.queryByText(`/ ${PAGE_CAP} pending`)).not.toBeInTheDocument();
  });

  it('a short page still reads as a plain count', async () => {
    // Positive control: below the cap the server returned every row, so the
    // length IS the count and the hedge would be a false hedge.
    routeGets({ entities: () => [entity()], proposals: () => [proposal()] });
    ui();

    expect(await screen.findByText('/ 1 active')).toBeInTheDocument();
    expect(screen.getByText('/ 1 pending')).toBeInTheDocument();
    expect(screen.queryByText(/of at least/)).not.toBeInTheDocument();
  });
});

// D4: agent memory entities carry an `agent:<uuid>` canonical key. The operator
// must read the agent's name, never the UUID; the technical key stays behind
// Copy reference for debugging.
describe('MemoryPage — agent canonical keys render a name (D4)', () => {
  const AGENT_ID = '3f2a1b4c-5d6e-4f70-8a9b-0c1d2e3f4a5b';

  it('shows the agent display name instead of the agent:<uuid> canonical key', async () => {
    routeGets({
      entities: () => [
        entity({
          id: 'e-agent',
          kind: 'AGENT',
          canonicalKey: `agent:${AGENT_ID}`,
          displayName: 'Atlas memory',
        }),
      ],
      agents: [{ id: AGENT_ID, name: 'Atlas-7' }],
    });
    ui();

    expect(await screen.findByText('Atlas-7')).toBeInTheDocument();
    expect(screen.queryByText(new RegExp(AGENT_ID))).not.toBeInTheDocument();
    expect(screen.queryByText(`agent:${AGENT_ID}`)).not.toBeInTheDocument();
    // The technical key is one action away, not on the surface.
    expect(
      screen.getByRole('button', { name: /copy reference for Atlas-7/i }),
    ).toBeInTheDocument();
  });

  it('falls back to the neutral Agent label when the agent is not in the roster', async () => {
    routeGets({
      entities: () => [
        entity({
          id: 'e-agent',
          kind: 'AGENT',
          canonicalKey: `agent:${AGENT_ID}`,
          displayName: 'Retired agent memory',
        }),
      ],
      agents: [],
    });
    ui();

    expect(await screen.findByText('Agent')).toBeInTheDocument();
    expect(screen.queryByText(new RegExp(AGENT_ID))).not.toBeInTheDocument();
  });
});

describe('MemoryPage — entity creation', () => {  it('opens the create dialog, validates the required fields, then posts the entity body', async () => {
    routeGets({});
    ui();

    fireEvent.click(await screen.findByRole('button', { name: /new entity/i }));
    expect(screen.getByRole('dialog', { name: /create memory entity/i })).toBeInTheDocument();

    // Empty submit is refused client-side: no request leaves the page. The
    // first missing field is named, then the next one once it is filled.
    fireEvent.click(screen.getByRole('button', { name: /create entity/i }));
    expect(await screen.findByText('Canonical key is required')).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Canonical key'), {
      target: { value: 'person:happy' },
    });
    fireEvent.click(screen.getByRole('button', { name: /create entity/i }));
    expect(await screen.findByText('Display name is required')).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'PERSON' } });
    fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'Happy' } });
    fireEvent.change(screen.getByLabelText('Sensitivity'), { target: { value: 'CONFIDENTIAL' } });
    fireEvent.click(screen.getByRole('button', { name: /create entity/i }));

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/api/v1/memory/entities', {
        kind: 'PERSON',
        canonicalKey: 'person:happy',
        displayName: 'Happy',
        sensitivity: 'CONFIDENTIAL',
      }),
    );
    expect(await screen.findByText(/entity created/i)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('MemoryPage — proposal inbox', () => {
  it('lists the PENDING proposals and decides one through a confirmation', async () => {
    routeGets({ proposals: (status) => (status === 'PENDING' ? [proposal()] : []) });
    post.mockResolvedValue({ data: proposal({ status: 'ACTIVE' }) } as never);
    ui();

    expect(await screen.findByText('person:newfriend')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));

    const dialog = screen.getByRole('dialog', { name: /confirm memory decision/i });
    expect(dialog).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/api/v1/memory/proposals/p1/decide', {
        decision: 'APPROVE',
      }),
    );
  });

  it('rejects a proposal with the REJECT decision', async () => {
    routeGets({ proposals: (status) => (status === 'PENDING' ? [proposal()] : []) });
    post.mockResolvedValue({ data: proposal({ status: 'RETIRED' }) } as never);
    ui();

    fireEvent.click(await screen.findByRole('button', { name: 'Reject' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/api/v1/memory/proposals/p1/decide', {
        decision: 'REJECT',
      }),
    );
  });

  it('shows settled proposals as their own state, with no decision control', async () => {
    routeGets({
      proposals: (status) =>
        status === 'RETIRED' ? [proposal({ status: 'RETIRED', valueText: 'Retired friend' })] : [],
    });
    ui();

    fireEvent.click(await screen.findByRole('tab', { name: 'Retired proposals' }));

    expect(await screen.findByText(/Retired friend/)).toBeInTheDocument();
    expect(get).toHaveBeenCalledWith('/api/v1/memory/proposals', { params: { status: 'RETIRED' } });
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reject' })).not.toBeInTheDocument();
  });

  it('keeps the confirmation open and reports a refused decision', async () => {
    routeGets({ proposals: (status) => (status === 'PENDING' ? [proposal()] : []) });
    post.mockRejectedValue({
      response: { status: 409, data: { message: 'proposal already decided' } },
    });
    ui();

    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    // Task 35 / Item 2: the refusal renders where the operator is looking —
    // inside the confirmation dialog that caused it. It used to render in the
    // inbox BEHIND the dialog's overlay, which is a notice nobody can see.
    const dialog = screen.getByRole('dialog', { name: /confirm memory decision/i });
    const refusal = await within(dialog).findByText('proposal already decided');
    expect(refusal).toBeVisible();
    // The confirmation stays open: the pin above has always required that.
    expect(screen.getByRole('dialog', { name: /confirm memory decision/i })).toBeInTheDocument();
    // Moved, not duplicated: a second copy behind the dialog would make the
    // document-wide query ambiguous and the refusal look handled twice.
    expect(screen.getAllByText('proposal already decided')).toHaveLength(1);
    const outside = within(document.body)
      .queryAllByText('proposal already decided')
      .filter((node) => !dialog.contains(node));
    expect(outside).toHaveLength(0);
  });

  // The failure belongs inside the decide-proposal confirmation, not behind its
  // overlay.
  it.each([401, 403])('renders a %i failure inside the decision dialog, not behind it', async (status) => {
    routeGets({ proposals: (s) => (s === 'PENDING' ? [proposal()] : []) });
    post.mockRejectedValue({
      response: { status, data: { message: 'DECIDE_RAW_SERVER_TEXT' } },
    });
    ui();

    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    const dialog = screen.getByRole('dialog', { name: /confirm memory decision/i });
    // The server's own wording, inside the dialog the operator is looking at.
    expect(await within(dialog).findByText('DECIDE_RAW_SERVER_TEXT')).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: /confirm memory decision/i })).toBeInTheDocument();
  });
});

describe('MemoryPage — entity detail and retirement', () => {
  it('opens an ACTIVE entity with the fail-closed default read — no status param at all', async () => {
    routeGets({ entities: () => [entity()] });
    ui();

    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
    expect(await screen.findByText('preferred_editor')).toBeInTheDocument();

    // The default read is fail-closed: the server withholds only PENDING, so an
    // operator detail read returns any non-PENDING entity (ACTIVE, RETIRED or
    // MERGED). The shape is still a security boundary: the call must stay
    // byte-identical, with no `params` key to widen it.
    expect(get.mock.calls.filter(([url]) => url === '/api/v1/memory/entities/e1')).toEqual([
      ['/api/v1/memory/entities/e1'],
    ]);
  });

  it('keys the detail read by status, so a PENDING selection never reuses the ACTIVE shape', async () => {
    routeGets({
      entities: (status) =>
        status === 'PENDING'
          ? [entity({ id: 'e1', status: 'PENDING', displayName: 'Newfriend' })]
          : [entity()],
      detail: (status: string | undefined) =>
        status === 'PENDING'
          ? detail({
              entity: entity({ id: 'e1', status: 'PENDING', displayName: 'Newfriend' }),
              facts: [
                fact({
                  id: 'f9',
                  entityId: 'e1',
                  factKey: 'proposed_nickname',
                  valueText: 'Newf',
                  status: 'PENDING',
                }),
              ],
            })
          : detail(),
    });
    // Stale-forever cache: if the query key ignored the status, the PENDING
    // selection of the same id would be served the cached ACTIVE payload and
    // never hit the wire.
    ui({ staleTime: Infinity });

    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
    expect(await screen.findByText('preferred_editor')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Pending entities' }));
    expect(await screen.findByText('Newfriend')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));

    expect(await screen.findByText('proposed_nickname')).toBeInTheDocument();
    expect(get.mock.calls.filter(([url]) => url === '/api/v1/memory/entities/e1')).toEqual([
      ['/api/v1/memory/entities/e1'],
      ['/api/v1/memory/entities/e1', { params: { status: 'PENDING' } }],
    ]);
  });

  // Positive control for the PENDING pin above: an ACTIVE fact row keeps its
  // Retire control — the mutation is hidden for review material only.
  it('opens the detail, lists its facts, and retires one through the confirmation', async () => {
    routeGets({ entities: () => [entity()] });
    post.mockResolvedValue({ data: fact({ status: 'RETIRED' }) } as never);
    ui();

    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));

    expect(await screen.findByText('preferred_editor')).toBeInTheDocument();
    expect(screen.getByText('IntelliJ IDEA')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /retire fact/i }));
    expect(
      screen.getByRole('dialog', { name: /retire fact/i }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/api/v1/memory/facts/f1/retire', {
        sourceRef: 'dashboard',
      }),
    );
  });

  it('retires an entity through a destructive confirmation (PATCH retire=true)', async () => {
    routeGets({ entities: () => [entity()] });
    ui();

    fireEvent.click(await screen.findByRole('button', { name: /retire entity/i }));
    expect(screen.getByRole('dialog', { name: /retire entity/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith('/api/v1/memory/entities/e1', { retire: true }),
    );
  });

  // Task 30 / Item 2: a PENDING detail was opened with the operator review read.
  // The status used to be derived from the CURRENT tab's list, so switching tabs
  // dropped `status=PENDING`, the detail re-read fail-closed and the open panel
  // said "Failed to load this entity." The review status is now captured at
  // selection time, so the open detail keeps the read it was opened with.
  it('keeps an open PENDING detail across a tab change', async () => {
    routeGets({
      entities: (status) =>
        status === 'PENDING'
          ? [entity({ id: 'p9', status: 'PENDING', origin: 'EXTRACTION', displayName: 'Newfriend' })]
          : [entity()],
      detail: (status: string | undefined) =>
        status === 'PENDING'
          ? detail({
              entity: entity({
                id: 'p9',
                status: 'PENDING',
                origin: 'EXTRACTION',
                displayName: 'Newfriend',
              }),
              facts: [
                fact({
                  id: 'f9',
                  entityId: 'p9',
                  factKey: 'proposed_nickname',
                  valueText: 'Newf',
                  status: 'PENDING',
                }),
              ],
            })
          : detail(),
    });
    ui();

    fireEvent.click(await screen.findByRole('tab', { name: 'Pending entities' }));
    expect(await screen.findByText('Newfriend')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(await screen.findByText('proposed_nickname')).toBeInTheDocument();

    // The PENDING row is absent from the Active list the operator now sees.
    fireEvent.click(screen.getByRole('tab', { name: 'Active entities' }));
    expect(await screen.findByText('Happy')).toBeInTheDocument();

    // The open detail survives: entity, proposed fact and no fail-closed panel.
    expect(screen.getByText('proposed_nickname')).toBeInTheDocument();
    expect(screen.getByText('Newf')).toBeInTheDocument();
    expect(screen.queryByText(/Failed to load this entity/)).not.toBeInTheDocument();
    // The read was never re-issued without the review status.
    expect(get.mock.calls.filter(([url]) => url === '/api/v1/memory/entities/p9')).toEqual([
      ['/api/v1/memory/entities/p9', { params: { status: 'PENDING' } }],
    ]);
  });
});

// Memory mutations report a failure through their own dialog/form error, keeping
// the server's own wording.
describe('MemoryPage — mutation failures', () => {
  it('renders the backend failure text for a 403 create', async () => {
    routeGets({});
    post.mockRejectedValue({ response: { status: 403, data: { message: 'CREATE_RAW_SERVER_TEXT' } } });
    ui();

    fireEvent.click(await screen.findByRole('button', { name: /new entity/i }));
    fireEvent.change(screen.getByLabelText('Canonical key'), { target: { value: 'person:x' } });
    fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'X' } });
    fireEvent.click(screen.getByRole('button', { name: /create entity/i }));

    const dialog = screen.getByRole('dialog', { name: /create memory entity/i });
    expect(await within(dialog).findByText('CREATE_RAW_SERVER_TEXT')).toBeInTheDocument();
    expect(screen.queryByText(/entity was not created — retry/i)).not.toBeInTheDocument();
  });

  it('keeps the ordinary path for a 500 create', async () => {
    routeGets({});
    post.mockRejectedValue({ response: { status: 500, data: { message: 'memory store unavailable' } } });
    ui();

    fireEvent.click(await screen.findByRole('button', { name: /new entity/i }));
    fireEvent.change(screen.getByLabelText('Canonical key'), { target: { value: 'person:x' } });
    fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'X' } });
    fireEvent.click(screen.getByRole('button', { name: /create entity/i }));

    const dialog = screen.getByRole('dialog', { name: /create memory entity/i });
    expect(await within(dialog).findByText('memory store unavailable')).toBeInTheDocument();
    expect(screen.queryByTestId('operator-session-notice')).not.toBeInTheDocument();
    // Positive control for the refusal pin below: a fault is not an authority
    // problem, so the dialog keeps the operator and the ordinary form error.
    expect(screen.getByRole('dialog', { name: /create memory entity/i })).toBeInTheDocument();
  });

  // T48 Item 9 (T47 follow-up #1 — adjudicated P3, real). A taken kind+key
  // answered through `POST /entities` (the operator route, `MemoryController:154-173`)
  // is the memory CONFLICT envelope — `{ok:false,errorType:'CONFLICT',message}`
  // served as a 409 by `MemoryExceptionHandler.handleConflict` — and the dialog
  // renders that `message` through `apiErrorMessage`'s ordinary path
  // (`MemoryPage.tsx:188`). The behaviour was correct and the wording was
  // actionable, but nothing pinned it: a rewrite of that copy, or a new error
  // branch, could have regressed it to an unactionable "retry" with a green suite.
  it('renders the governed 409 wording from POST /entities inside the open dialog', async () => {
    routeGets({});
    const conflict = "an entity with kind PERSON and canonical key 'person:happy' already exists; "
      + 'PATCH it to change its display name or sensitivity';
    post.mockRejectedValue({
      response: { status: 409, data: { ok: false, errorType: 'CONFLICT', message: conflict } },
    });
    ui();

    fireEvent.click(await screen.findByRole('button', { name: /new entity/i }));
    fireEvent.change(screen.getByLabelText('Canonical key'), { target: { value: 'person:happy' } });
    fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'Happy' } });
    fireEvent.click(screen.getByRole('button', { name: /create entity/i }));

    // The server's own actionable wording, in the dialog the operator is looking at.
    const dialog = screen.getByRole('dialog', { name: /create memory entity/i });
    expect(await within(dialog).findByText(conflict)).toBeInTheDocument();
    // It is a conflict, not an authority refusal: no operator-session notice…
    expect(screen.queryByTestId('operator-session-notice')).not.toBeInTheDocument();
    // …and not the generic fallback, which would hide what the operator must do.
    expect(screen.queryByText(/entity was not created — retry/i)).not.toBeInTheDocument();
    // The dialog stays open with the submitted values, so the PATCH remedy is one
    // edit away instead of a lost form.
    expect(screen.getByLabelText('Canonical key')).toHaveValue('person:happy');
    expect(screen.getByLabelText('Display name')).toHaveValue('Happy');
    expect(screen.queryByText(/entity created/i)).not.toBeInTheDocument();
  });
});

// Task 33 / Item 1: the create dialog's overlay (position:fixed, z-index 2000)
// hid the page-level refusal behind it, so the operator's only visible outcome
// was a dialog that silently did nothing. A document-wide `getByTestId` cannot
// see stacking — that is how the old pin stayed green. These pins scope the
// notice to the dialog's own subtree instead.
describe('MemoryPage — the create refusal is inside the dialog (Task 33)', () => {
  async function submitCreate() {
    fireEvent.click(await screen.findByRole('button', { name: /new entity/i }));
    fireEvent.change(screen.getByLabelText('Canonical key'), { target: { value: 'person:x' } });
    fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'X' } });
    fireEvent.click(screen.getByRole('button', { name: /create entity/i }));
  }

  const createDialog = () => screen.queryByRole('dialog', { name: /create memory entity/i });

  it.each([401, 403])('renders a %i failure within the dialog the operator is looking at', async (status) => {
    routeGets({});
    post.mockRejectedValue({ response: { status, data: { message: 'CREATE_RAW_SERVER_TEXT' } } });
    ui();

    await submitCreate();

    // The failure renders inside the dialog the operator is looking at, and the
    // form context is kept — the dialog must not close and swallow the form.
    expect(
      await within(createDialog() as HTMLElement).findByText('CREATE_RAW_SERVER_TEXT'),
    ).toBeInTheDocument();
    expect(createDialog()).toBeInTheDocument();
    expect(screen.getByLabelText('Canonical key')).toHaveValue('person:x');
  });

  it('closes the dialog and shows no refusal on a successful create', async () => {
    routeGets({});
    ui();

    await submitCreate();

    expect(await screen.findByText(/entity created/i)).toBeInTheDocument();
    expect(createDialog()).not.toBeInTheDocument();
    expect(screen.queryByTestId('operator-session-notice')).not.toBeInTheDocument();
  });
});

// Task 14 / C migration: labels come from the shared Field surface, the status
// filters are a real tablist (roving focus, aria-selected), the create dialog is
// a keyboard-operable aria-modal, provenance never becomes a raw id, a refused
// detail read is the operator-session notice, and an open review detail still
// sends no mutation. The first five are real RED against the pre-migration page.
describe('MemoryPage — C labels, tabs, keyboard and provenance (Task 14)', () => {
  it('associates every create-form control with its label through the shared Field surface', async () => {
    routeGets({});
    ui();

    fireEvent.click(await screen.findByRole('button', { name: /new entity/i }));
    const dialog = screen.getByRole('dialog', { name: /create memory entity/i });

    for (const name of ['Kind', 'Canonical key', 'Display name', 'Sensitivity']) {
      const control = within(dialog).getByLabelText(name);
      const field = control.closest('[data-slot="field"]');
      expect(field).not.toBeNull();
      expect(field!.querySelector('label')?.textContent).toBe(name);
    }

    // The sensitivity control stays a native <select> (the shared Select wraps
    // one), so its keyboard semantics are the platform's, not a hand-rolled box.
    const sensitivity = within(dialog).getByLabelText('Sensitivity');
    expect(sensitivity.tagName).toBe('SELECT');
    expect(sensitivity).toHaveAttribute('data-slot', 'select');
  });

  it('exposes the entity status filter as a tablist with roving keyboard selection', async () => {
    const user = userEvent.setup();
    routeGets({ entities: () => [entity()] });
    ui();

    const active = await screen.findByRole('tab', { name: 'Active entities' });
    const pending = screen.getByRole('tab', { name: 'Pending entities' });
    expect(active).toHaveAttribute('aria-selected', 'true');
    expect(pending).toHaveAttribute('aria-selected', 'false');
    // Narrow/coarse pointer keeps a ≥44px hit target for the label row.
    expect(active).toHaveClass('min-h-11');

    active.focus();
    await user.keyboard('{ArrowRight}');
    expect(pending).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(pending).toHaveAttribute('aria-selected', 'true');
    expect(get).toHaveBeenCalledWith('/api/v1/memory/entities', { params: { status: 'PENDING' } });
  });

  it('exposes the proposal status filter as a tablist', async () => {
    const user = userEvent.setup();
    routeGets({
      proposals: (status) =>
        status === 'RETIRED'
          ? [proposal({ status: 'RETIRED', valueText: 'Retired friend' })]
          : [],
    });
    ui();

    const retired = await screen.findByRole('tab', { name: 'Retired proposals' });
    expect(retired).toHaveAttribute('aria-selected', 'false');
    await user.click(retired);
    expect(retired).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByText(/Retired friend/)).toBeInTheDocument();
  });

  it('dismisses the create dialog with Escape without submitting', async () => {
    const user = userEvent.setup();
    routeGets({});
    ui();

    fireEvent.click(await screen.findByRole('button', { name: /new entity/i }));
    expect(screen.getByRole('dialog', { name: /create memory entity/i })).toBeInTheDocument();
    // The first control owns focus inside the aria-modal, so the Escape reaches
    // the dialog's own window handler rather than a detached node.
    await waitFor(() => expect(screen.getByLabelText('Kind')).toHaveFocus());
    await user.keyboard('{Escape}');

    expect(screen.queryByRole('dialog', { name: /create memory entity/i })).not.toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
  });

  it('labels a proposal with no recorded key instead of falling back to its id', async () => {
    routeGets({
      proposals: (status) =>
        status === 'PENDING'
          ? [proposal({ id: 'uuid-raw-proposal', factKey: null, predicate: null })]
          : [],
    });
    ui();

    expect(await screen.findByText('Unknown key')).toBeInTheDocument();
    expect(screen.queryByText('uuid-raw-proposal')).not.toBeInTheDocument();
  });

  it('never prints the proposal id in the decision confirmation', async () => {
    routeGets({
      proposals: (status) =>
        status === 'PENDING'
          ? [
              proposal({
                id: 'uuid-raw-proposal',
                factKey: null,
                predicate: null,
                valueText: 'A new friend',
              }),
            ]
          : [],
    });
    ui();

    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    const dialog = screen.getByRole('dialog', { name: /confirm memory decision/i });
    expect(within(dialog).queryByText(/uuid-raw-proposal/)).not.toBeInTheDocument();
    expect(within(dialog).getByText(/A new friend/)).toBeInTheDocument();
  });

  it('shows the entity origin as provenance and names an unknown origin honestly', async () => {
    routeGets({
      entities: () => [entity({ origin: null })],
      detail: detail({ entity: entity({ origin: null }) }),
    });
    ui();

    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
    expect(await screen.findByText('preferred_editor')).toBeInTheDocument();
    expect(screen.getByText(/origin unknown/i)).toBeInTheDocument();
  });

  it('renders the backend failure when the detail read fails', async () => {
    get.mockImplementation((url: string) => {
      if (url === '/api/v1/memory/entities') return ok([entity()]);
      if (url === '/api/v1/memory/proposals') return ok([]);
      if (url.startsWith('/api/v1/memory/entities/')) {
        return Promise.reject({ response: { status: 403, data: {} } });
      }
      return Promise.reject(new Error(`unexpected GET ${url}`));
    });
    ui();

    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));

    expect(await screen.findByText('Failed to load this entity.')).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
    expect(patch).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// QA M2: vault degradation was only visible in raw tool JSON. The page states
// the real read-path state — off, degraded with its code, or unavailable —
// and never claims healthy without a successful probe.
// ---------------------------------------------------------------------------
describe('MemoryPage vault health (M2)', () => {
  const source = (over: Record<string, unknown> = {}) => ({
    id: 'memory-vault',
    label: 'Verified memory vault',
    enabled: true,
    endpoint: 'http://127.0.0.1:8181',
    collections: ['memory-verified'],
    state: 'AVAILABLE',
    reason: null,
    checkedAt: '2026-12-03T09:00:00Z',
    ...over,
  });

  it('shows a disabled vault with the reason the retrieval path reports', async () => {
    routeGets({ vault: { sources: [source({ enabled: false, state: 'DISABLED', reason: 'qmd-disabled' })] } });
    ui();

    const chip = await screen.findByTestId('vault-source-memory-vault');
    expect(chip).toHaveAttribute('data-vault-state', 'DISABLED');
    expect(chip).toHaveTextContent(/verified memory vault/i);
    expect(chip).toHaveTextContent(/off/i);
    // KM-F7: friendly wording in the badge, raw code only in the tooltip.
    expect(chip).toHaveTextContent(/external vault not configured/i);
    expect(chip).not.toHaveTextContent(/qmd-disabled/);
    expect(chip).toHaveAttribute('title', expect.stringContaining('qmd-disabled'));
  });

  it('shows a degraded vault with its real reason code', async () => {
    routeGets({ vault: { sources: [source({ state: 'DEGRADED', reason: 'qmd-error' })] } });
    ui();

    const chip = await screen.findByTestId('vault-source-memory-vault');
    expect(chip).toHaveAttribute('data-vault-state', 'DEGRADED');
    expect(chip).toHaveTextContent(/degraded/i);
    expect(chip).toHaveTextContent(/vault read degraded/i);
    expect(chip).not.toHaveTextContent(/qmd-error/);
    expect(chip).toHaveAttribute('title', expect.stringContaining('qmd-error'));
  });

  it('never paints an unavailable status read as healthy', async () => {
    routeGets({ vault: new Error('vault status unreachable') });
    ui();

    expect(await screen.findByTestId('vault-health-unavailable')).toHaveTextContent(
      /vault health unavailable/i,
    );
    expect(screen.queryByText(/vault available/i)).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// W4-B: decision lessons (the compounding loop's operator-facing surface).
// `DecisionLessonController` serves `/api/v1/lessons`; a CANDIDATE lesson is
// verified (promoted into governed memory) or dismissed, and both mutations
// must refresh lessons AND the memory reads they can change.
// ---------------------------------------------------------------------------
function lesson(over: Partial<DecisionLesson> = {}): DecisionLesson {
  return {
    id: 'l1',
    decisionId: 'd1',
    workflowRunId: 'run-1',
    domain: 'quote-to-order',
    userDecision: 'APPROVE',
    userComment: 'Require a PO number on every quote',
    ruleSummary: 'Require a PO number before quoting',
    evidenceJson: null,
    status: 'CANDIDATE',
    hitCount: 2,
    memoryFactId: null,
    knowledgeItemId: null,
    createdAt: '2026-12-10T10:00:00Z',
    updatedAt: '2026-12-10T11:00:00Z',
    ...over,
  };
}

describe('MemoryPage — Lessons Learned', () => {
  async function openLessons() {
    fireEvent.click(await screen.findByRole('tab', { name: 'Lessons Learned' }));
  }

  it('lists lessons with domain, rule, decision, comment, hit count and timestamps', async () => {
    routeGets({ lessons: () => [lesson()] });
    ui();
    await openLessons();

    expect(
      await screen.findByText('Require a PO number before quoting'),
    ).toBeInTheDocument();
    expect(screen.getByText('quote-to-order')).toBeInTheDocument();
    expect(screen.getByText(/APPROVE/)).toBeInTheDocument();
    expect(screen.getByText(/Require a PO number on every quote/)).toBeInTheDocument();
    expect(screen.getByText(/2 hits/i)).toBeInTheDocument();
    expect(screen.getByText('Candidate')).toBeInTheDocument();
    expect(screen.getByText(/Created/)).toBeInTheDocument();
    expect(screen.getByText(/Updated/)).toBeInTheDocument();
    expect(get).toHaveBeenCalledWith('/api/v1/lessons', { params: {} });
  });

  it('filters by status through the server and narrows Promoted to memory-linked lessons', async () => {
    routeGets({
      lessons: (status) =>
        status === 'VERIFIED'
          ? [
              lesson({
                id: 'l1',
                status: 'VERIFIED',
                ruleSummary: 'Promoted rule',
                memoryFactId: 'fact-1234',
              }),
              lesson({ id: 'l2', status: 'VERIFIED', ruleSummary: 'Unlinked rule' }),
            ]
          : [],
    });
    ui();
    await openLessons();

    fireEvent.click(await screen.findByRole('tab', { name: 'Verified lessons' }));
    expect(await screen.findByText('Unlinked rule')).toBeInTheDocument();
    expect(get).toHaveBeenCalledWith('/api/v1/lessons', { params: { status: 'VERIFIED' } });

    fireEvent.click(screen.getByRole('tab', { name: 'Promoted lessons' }));
    expect(await screen.findByText('Promoted rule')).toBeInTheDocument();
    expect(screen.queryByText('Unlinked rule')).not.toBeInTheDocument();
    // The promoted row links into governed memory by its fact id.
    expect(screen.getByText(/fact-1234/)).toBeInTheDocument();
  });

  it('verifies a candidate lesson and refreshes lessons and memory on settle', async () => {
    // The server promotes on verify; the page learns the new status only through
    // the invalidation refetch, so the stub flips once the mutation lands.
    let promoted = false;
    routeGets({
      lessons: () => [
        promoted
          ? lesson({ status: 'VERIFIED', memoryFactId: 'fact-9' })
          : lesson(),
      ],
    });
    post.mockImplementation(() => {
      promoted = true;
      return Promise.resolve({
        data: lesson({ status: 'VERIFIED', memoryFactId: 'fact-9' }),
      } as never);
    });
    ui();
    await openLessons();

    await screen.findByText('Require a PO number before quoting');
    const lessonReads = get.mock.calls.filter(([url]) => url === '/api/v1/lessons').length;
    const entityReads = get.mock.calls.filter(
      ([url]) => url === '/api/v1/memory/entities',
    ).length;

    fireEvent.click(screen.getByRole('button', { name: 'Verify & Promote' }));

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/api/v1/lessons/l1/verify'),
    );
    expect(await screen.findByText(/lesson verified/i)).toBeInTheDocument();

    // The refetched row is the promoted lesson: it links its memory fact and
    // the candidate-only controls are gone.
    await waitFor(() => expect(screen.getByText(/fact-9/)).toBeInTheDocument());
    const card = screen.getByTestId('decision-lesson');
    expect(within(card).getByText('Verified')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Verify & Promote' })).not.toBeInTheDocument();
    expect(get.mock.calls.filter(([url]) => url === '/api/v1/lessons').length)
      .toBeGreaterThan(lessonReads);
    expect(get.mock.calls.filter(([url]) => url === '/api/v1/memory/entities').length)
      .toBeGreaterThan(entityReads);
  });

  it('dismisses a candidate lesson', async () => {
    routeGets({ lessons: () => [lesson()] });
    post.mockResolvedValue({ data: lesson({ status: 'DISMISSED' }) } as never);
    ui();
    await openLessons();

    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }));

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/api/v1/lessons/l1/dismiss'),
    );
    expect(await screen.findByText(/lesson dismissed/i)).toBeInTheDocument();
  });

  it('shows settled lessons as their own state, with no decision controls', async () => {
    routeGets({
      lessons: () => [lesson({ status: 'VERIFIED', memoryFactId: 'fact-1' })],
    });
    ui();
    await openLessons();

    expect(
      await screen.findByText('Require a PO number before quoting'),
    ).toBeInTheDocument();
    const card = screen.getByTestId('decision-lesson');
    expect(within(card).getByText('Verified')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Verify & Promote' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Dismiss' })).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// F-02: full memory explorer tabs + keyword search.
// ---------------------------------------------------------------------------
describe('MemoryPage — explorer tabs and keyword search (F-02)', () => {
  function relation(over: Record<string, unknown> = {}) {
    return {
      id: 'r1',
      fromEntityId: 'e1',
      predicate: 'WORKS_ON',
      toEntityId: 'e2',
      status: 'ACTIVE',
      origin: 'OPERATOR',
      sensitivity: 'INTERNAL',
      confidence: 0.9,
      validFrom: '2026-12-01T09:00:00Z',
      validTo: null,
      ...over,
    };
  }

  it('exposes the five explorer tabs', async () => {
    routeGets({});
    ui();

    for (const label of ['Entities', 'Relations', 'Facts', 'Assertions', 'Lessons Learned']) {
      expect(await screen.findByRole('tab', { name: label })).toBeInTheDocument();
    }
  });

  it('lists active relations with entity names on the Relations tab', async () => {
    routeGets({
      entities: () => [
        entity({ id: 'e1', displayName: 'Happy' }),
        entity({ id: 'e2', canonicalKey: 'project:aria', displayName: 'Aria Project' }),
      ],
      relations: () => [relation()],
    });
    ui();
    fireEvent.click(await screen.findByRole('tab', { name: 'Relations' }));

    expect(await screen.findByText('WORKS_ON')).toBeInTheDocument();
    expect(await screen.findByText('Happy')).toBeInTheDocument();
    expect(screen.getByText('Aria Project')).toBeInTheDocument();
    expect(get).toHaveBeenCalledWith('/api/v1/memory/relations', {
      params: { status: 'ACTIVE' },
    });
  });

  it('lists global facts with entity labels on the Facts tab', async () => {
    routeGets({
      entities: () => [entity({ id: 'e1', displayName: 'Happy' })],
      facts: () => [fact({ entityId: 'e1', factKey: 'timezone', valueText: 'UTC' })],
    });
    ui();
    fireEvent.click(await screen.findByRole('tab', { name: 'Facts' }));

    expect(await screen.findByText('timezone')).toBeInTheDocument();
    expect(screen.getByText('UTC')).toBeInTheDocument();
    expect(screen.getAllByText('Happy').length).toBeGreaterThan(0);
    expect(get).toHaveBeenCalledWith('/api/v1/memory/facts', {
      params: { status: 'ACTIVE' },
    });
  });

  it('lists the global audit timeline on the Assertions tab', async () => {
    routeGets({
      assertions: () => [
        {
          id: 'a1',
          subjectType: 'ENTITY',
          subjectId: 'e1',
          action: 'CREATE',
          actorType: 'OPERATOR',
          actorRef: 'local-operator',
          sourceRef: 'dashboard',
          beforeJson: null,
          afterJson: null,
          createdAt: '2026-12-01T09:00:00Z',
        },
      ],
    });
    ui();
    fireEvent.click(await screen.findByRole('tab', { name: 'Assertions' }));

    expect(await screen.findByText('CREATE')).toBeInTheDocument();
    expect(screen.getByText(/local-operator/)).toBeInTheDocument();
    expect(get).toHaveBeenCalledWith('/api/v1/memory/assertions', { params: {} });
  });

  it('passes the keyword search to the entity API and shows matching rows', async () => {
    routeGets({
      entities: (_status, q) =>
        q === 'happy' ? [entity({ displayName: 'Happy' })] : [
          entity({ id: 'e2', displayName: 'Other' }),
        ],
    });
    ui();
    await screen.findByText('Other');

    fireEvent.change(screen.getByLabelText('Search memory'), { target: { value: 'happy' } });

    expect(await screen.findByText('Happy')).toBeInTheDocument();
    expect(get).toHaveBeenCalledWith('/api/v1/memory/entities', {
      params: { status: 'ACTIVE', q: 'happy' },
    });
  });

  it('passes the keyword search to relations, facts and assertions APIs', async () => {
    routeGets({});
    ui();
    fireEvent.change(screen.getByLabelText('Search memory'), { target: { value: 'urgent' } });

    fireEvent.click(screen.getByRole('tab', { name: 'Relations' }));
    await waitFor(() =>
      expect(get).toHaveBeenCalledWith('/api/v1/memory/relations', {
        params: { status: 'ACTIVE', q: 'urgent' },
      }),
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Facts' }));
    await waitFor(() =>
      expect(get).toHaveBeenCalledWith('/api/v1/memory/facts', {
        params: { status: 'ACTIVE', q: 'urgent' },
      }),
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Assertions' }));
    await waitFor(() =>
      expect(get).toHaveBeenCalledWith('/api/v1/memory/assertions', {
        params: { q: 'urgent' },
      }),
    );
  });
});
