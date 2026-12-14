import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { WorkflowsPage } from '../WorkflowsPage';

// Wave 1 removed the legacy workflow API. The placeholder must render from
// local copy alone, so any network client call would be a regression.
const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('../../api/client', () => ({
  default: { get, post, delete: vi.fn(), put: vi.fn() },
}));

function renderPage() {
  return render(
    <MemoryRouter>
      <WorkflowsPage />
    </MemoryRouter>,
  );
}

describe('WorkflowsPage placeholder', () => {
  it('keeps the Workflows page title for navigation', () => {
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Workflows' })).toBeInTheDocument();
  });

  it('explains that Dynamic Workflow Engine v2 arrives in Waves 2 and 3', () => {
    renderPage();
    expect(screen.getByText('Dynamic Workflow Engine v2 is rolling out')).toBeInTheDocument();
    expect(screen.getByText(/Waves 2 and 3/)).toBeInTheDocument();
  });

  it('makes no legacy workflow API calls', () => {
    renderPage();
    expect(get).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });
});
