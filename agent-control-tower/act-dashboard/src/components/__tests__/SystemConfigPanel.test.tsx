import { describe, it, expect, beforeEach, vi, type Mock } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SystemConfigPanel } from '../SystemConfigPanel';

vi.mock('../../api/systemConfig', () => ({
  listConfig: vi.fn(),
  updateConfig: vi.fn(),
  resetConfig: vi.fn(),
}));

import { listConfig, updateConfig } from '../../api/systemConfig';

const mockList = listConfig as Mock;
const mockUpdate = updateConfig as Mock;

function renderPanel() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <SystemConfigPanel />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockList.mockResolvedValue([
    {
      configKey: 'aria.tasks.deadline-minutes',
      configValue: '45',
      description: 'Hard run deadline in minutes (range: 1-1440)',
    },
  ]);
  mockUpdate.mockResolvedValue({
    configKey: 'aria.tasks.deadline-minutes',
    configValue: '60',
    description: 'Hard run deadline in minutes (range: 1-1440)',
  });
});

describe('SystemConfigPanel run deadline validation', () => {
  it('uses the shared token input surface so light theme stays readable', async () => {
    renderPanel();
    const input = await screen.findByLabelText('Run Deadline');

    expect(input).toHaveAttribute('data-slot', 'input');
    expect(input.style.background).toBe('');
  });

  it('blocks saving a value outside the documented range', async () => {
    renderPanel();
    const input = await screen.findByLabelText('Run Deadline');

    fireEvent.change(input, { target: { value: '0' } });

    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByTitle('Save Run Deadline')).toBeDisabled();
  });

  it('saves a value inside the range', async () => {
    renderPanel();
    const input = await screen.findByLabelText('Run Deadline');

    fireEvent.change(input, { target: { value: '60' } });
    const save = screen.getByTitle('Save Run Deadline');
    expect(save).toBeEnabled();
    fireEvent.click(save);

    await waitFor(() =>
      expect(mockUpdate).toHaveBeenCalledWith('aria.tasks.deadline-minutes', '60'),
    );
  });

  it('renders one range hint and one apply-timing statement', async () => {
    renderPanel();
    await screen.findByLabelText('Run Deadline');

    const description = screen.getByText(/Hard run deadline in minutes/);
    expect(description).toHaveTextContent('Range: 1–1440 min');
    expect(description.textContent).not.toMatch(/\(range:/i);
    expect(screen.getByText(/Changes take effect on the next request/)).toBeInTheDocument();
    expect(screen.queryByText(/changes take effect immediately/i)).not.toBeInTheDocument();
  });
});

// Task 22: the pane names itself for the Configure tab it owns (level-two
// dialog section) and every numeric row keeps a programmatically associated
// label. The save/reset titles stay the E2E hooks.
describe('SystemConfigPanel anatomy (Task 22)', () => {
  it('names the pane and associates each value with its label', async () => {
    renderPanel();

    expect(
      await screen.findByRole('heading', { name: 'System Config', level: 2 }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Run Deadline')).toBeInTheDocument();
    expect(screen.getByLabelText('LLM Request Timeout')).toBeInTheDocument();
    expect(screen.getByLabelText('Aria SSE Timeout')).toBeInTheDocument();
  });
});
