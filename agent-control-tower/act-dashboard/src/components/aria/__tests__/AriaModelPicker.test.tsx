import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ARIA_AGENT_ID, AriaModelPicker } from '../AriaModelPicker';
import { getAgent, updateAgent } from '../../../api/agents';
import { getOrcaCapabilities } from '../../../api/orcaRuntime';
import { listProviders } from '../../../api/llmProviders';
import {
  ORCA_CAPABILITIES_UPDATED_EVENT,
  setOrcaAgentHidden,
} from '../../../utils/hiddenOrcaAgents';

vi.mock('../../../api/agents', () => ({
  getAgent: vi.fn(),
  updateAgent: vi.fn(),
}));
vi.mock('../../../api/orcaRuntime', async () => ({
  ...(await vi.importActual<typeof import('../../../api/orcaRuntime')>('../../../api/orcaRuntime')),
  getOrcaCapabilities: vi.fn(),
}));
vi.mock('../../../api/llmProviders', () => ({
  listProviders: vi.fn(),
}));

const mockedGetAgent = vi.mocked(getAgent);
const mockedUpdateAgent = vi.mocked(updateAgent);
const mockedCapabilities = vi.mocked(getOrcaCapabilities);
const mockedListProviders = vi.mocked(listProviders);

function agentFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: ARIA_AGENT_ID,
    name: 'Aria',
    role: 'assistant',
    agentType: 'ADK',
    healthStatus: 'HEALTHY',
    description: '',
    model: '',
    provider: '',
    adkProvider: 'orca',
    executionMode: 'HOST',
    orcaAgentId: '',
    orcaModelId: '',
    createdAt: '2026-01-01T00:00:00Z',
    ...overrides,
  } as never;
}

const capabilitiesFixture = {
  ok: true,
  agents: [
    { id: 'opencode', name: 'OpenCode' },
    { id: 'qoder', name: 'Qoder' },
  ],
  modelsByAgent: {
    opencode: [{ id: 'oc-model-1', label: 'OpenCode Model 1' }],
    qoder: [{ id: 'qoder-efficient', label: 'Qoder Efficient' }],
  },
};

const providersFixture = [
  {
    id: 'ds',
    name: 'DeepSeek',
    type: 'OPENAI',
    baseUrl: '',
    apiKeyMasked: '',
    defaultModel: 'deepseek-flash',
    defaultMaxTokens: 4096,
    active: true,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: null,
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mockedGetAgent.mockResolvedValue(agentFixture());
  mockedCapabilities.mockResolvedValue(capabilitiesFixture);
  mockedListProviders.mockResolvedValue(providersFixture as never);
  mockedUpdateAgent.mockImplementation(async (_id, req) => agentFixture({
    orcaAgentId: req.orcaAgentId ?? '',
    orcaModelId: req.orcaModelId ?? '',
    model: req.model ?? '',
  }));
});

async function renderPicker() {
  render(<AriaModelPicker />);
  const select = await screen.findByTestId('aria-model-picker') as HTMLSelectElement;
  await waitFor(() => expect(getAgent).toHaveBeenCalledWith(ARIA_AGENT_ID));
  await waitFor(() => expect(select.options.length).toBeGreaterThan(1));
  return select;
}

describe('AriaModelPicker', () => {
  it('renders discovered Orca CLI models and LLM providers', async () => {
    await renderPicker();

    expect(screen.getByRole('option', { name: 'DeepSeek · deepseek-flash (active)' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'OpenCode · OpenCode Model 1' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Qoder · Qoder Efficient' })).toBeInTheDocument();
    const orcaGroup = screen.getByRole('group', { name: 'Orca CLI Models' });
    expect(within(orcaGroup).getByRole('option', { name: 'Qoder · Qoder Efficient' })).toBeInTheDocument();
    const llmGroup = screen.getByRole('group', { name: 'LLM Providers' });
    expect(within(llmGroup).getByRole('option', { name: 'DeepSeek · deepseek-flash (active)' })).toBeInTheDocument();
  });

  it('offers a Default entry for a discovered CLI with no models', async () => {
    mockedCapabilities.mockResolvedValue({
      ok: true,
      agents: [
        { id: 'opencode', name: 'OpenCode' },
        { id: 'qoder', name: 'Qoder' },
      ],
      modelsByAgent: {},
    });
    await renderPicker();

    expect((screen.getByRole('option', { name: 'OpenCode · Default' }) as HTMLOptionElement).value).toBe('orca:opencode:');
    expect((screen.getByRole('option', { name: 'Qoder · Default' }) as HTMLOptionElement).value).toBe('orca:qoder:');
  });

  it('saves a Qoder Orca model selection', async () => {
    const select = await renderPicker();
    const user = userEvent.setup();

    await user.selectOptions(select, 'orca:qoder:qoder-efficient');

    await waitFor(() => expect(mockedUpdateAgent).toHaveBeenCalledWith(ARIA_AGENT_ID, {
      orcaAgentId: 'qoder',
      orcaModelId: 'qoder-efficient',
      model: '',
    }));
  });

  it('saves an LLM provider model selection', async () => {
    const select = await renderPicker();
    const user = userEvent.setup();

    await user.selectOptions(select, 'llm:deepseek-flash');

    await waitFor(() => expect(mockedUpdateAgent).toHaveBeenCalledWith(ARIA_AGENT_ID, {
      orcaAgentId: '',
      orcaModelId: '',
      model: 'deepseek-flash',
    }));
  });

  it('clears all routing fields when selecting Default', async () => {
    mockedGetAgent.mockResolvedValue(agentFixture({
      orcaAgentId: 'qoder',
      orcaModelId: 'qoder-efficient',
    }));
    const select = await renderPicker();
    await waitFor(() => expect(select).toHaveValue('orca:qoder:qoder-efficient'));
    const user = userEvent.setup();

    await user.selectOptions(select, '');

    await waitFor(() => expect(mockedUpdateAgent).toHaveBeenCalledWith(ARIA_AGENT_ID, {
      orcaAgentId: '',
      orcaModelId: '',
      model: '',
    }));
  });

  it('labels the Default option with the active provider model', async () => {
    await renderPicker();

    expect((screen.getByRole('option', { name: 'Default (DeepSeek · deepseek-flash)' }) as HTMLOptionElement).value).toBe('');
  });

  it('keeps a saved routing value selectable when it is not in the discovered catalog', async () => {
    mockedGetAgent.mockResolvedValue(agentFixture({
      orcaAgentId: 'custom-cli',
      orcaModelId: 'custom-model',
    }));
    await renderPicker();

    const option = await screen.findByRole('option', { name: 'custom-cli · custom-model' }) as HTMLOptionElement;
    expect(option.value).toBe('orca:custom-cli:custom-model');
  });

  it('degrades silently when the mount reads reject', async () => {
    mockedGetAgent.mockRejectedValue(new Error('agent down'));
    mockedCapabilities.mockRejectedValue(new Error('orca down'));
    mockedListProviders.mockRejectedValue(new Error('providers down'));

    render(<AriaModelPicker />);

    const select = await screen.findByTestId('aria-model-picker');
    await waitFor(() => {
      expect(mockedGetAgent).toHaveBeenCalled();
      expect(mockedCapabilities).toHaveBeenCalled();
      expect(mockedListProviders).toHaveBeenCalled();
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(select).toHaveValue('');
    expect(screen.getByRole('option', { name: 'Default' })).toBeInTheDocument();
  });

  it('syncs another picker through the aria:model-updated event', async () => {
    await renderPicker();

    act(() => {
      window.dispatchEvent(new CustomEvent('aria:model-updated', {
        detail: { orcaAgentId: 'qoder', orcaModelId: 'qoder-efficient', model: '' },
      }));
    });

    const select = screen.getByTestId('aria-model-picker') as HTMLSelectElement;
    await waitFor(() => expect(select).toHaveValue('orca:qoder:qoder-efficient'));
  });

  it('shows a Qoder terminal-only title when Qoder is selected', async () => {
    mockedGetAgent.mockResolvedValue(agentFixture({
      orcaAgentId: 'qoder',
      orcaModelId: 'qoder-efficient',
    }));
    const select = await renderPicker();

    await waitFor(() => expect(select).toHaveAttribute('title', 'Qoder runs in terminal-only mode'));
  });

  it('fires aria:model-updated after a successful save', async () => {
    await renderPicker();
    const listener = vi.fn();
    window.addEventListener('aria:model-updated', listener);
    const select = screen.getByTestId('aria-model-picker');

    fireEvent.change(select, { target: { value: 'llm:deepseek-flash' } });

    await waitFor(() => expect(listener).toHaveBeenCalled());
    const event = listener.mock.calls[0][0] as CustomEvent;
    expect(event.detail).toMatchObject({ model: 'deepseek-flash' });
    window.removeEventListener('aria:model-updated', listener);
  });

  it('removes hidden agents from the picker while keeping visible ones', async () => {
    setOrcaAgentHidden('opencode', true);
    await renderPicker();

    expect(screen.queryByRole('option', { name: 'OpenCode · OpenCode Model 1' })).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Qoder · Qoder Efficient' })).toBeInTheDocument();
  });

  it('updates models immediately when ORCA_CAPABILITIES_UPDATED_EVENT fires', async () => {
    await renderPicker();
    expect(screen.getByRole('option', { name: 'Qoder · Qoder Efficient' })).toBeInTheDocument();

    act(() => {
      window.dispatchEvent(new CustomEvent(ORCA_CAPABILITIES_UPDATED_EVENT, {
        detail: {
          ok: true,
          agents: [{ id: 'qoder', name: 'Qoder' }],
          modelsByAgent: { qoder: [{ id: 'qoder-pro', label: 'Qoder Pro' }] },
        },
      }));
    });

    expect(await screen.findByRole('option', { name: 'Qoder · Qoder Pro' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Qoder · Qoder Efficient' })).not.toBeInTheDocument();
    expect(mockedCapabilities).not.toHaveBeenCalledWith(true);
  });

  it('keeps the currently selected agent visible even when hidden', async () => {
    setOrcaAgentHidden('opencode', true);
    mockedGetAgent.mockResolvedValue(agentFixture({
      orcaAgentId: 'opencode',
      orcaModelId: 'oc-model-1',
    }));
    const select = await renderPicker();
    await waitFor(() => expect(select).toHaveValue('orca:opencode:oc-model-1'));

    expect(screen.getByRole('option', { name: 'OpenCode · OpenCode Model 1' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Qoder · Qoder Efficient' })).toBeInTheDocument();
  });
});
