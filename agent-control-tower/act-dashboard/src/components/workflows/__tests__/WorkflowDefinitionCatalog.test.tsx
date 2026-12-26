import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { WorkflowDefinitionCatalog } from '../WorkflowDefinitionCatalog';
import type { WorkflowDefinition } from '../../../api/dynamicWorkflows';
import { QUOTE_YAML } from './fixtures';

function definition(over: Partial<WorkflowDefinition> = {}): WorkflowDefinition {
  return {
    id: 'def-active',
    slug: 'quote-to-order',
    version: 1,
    status: 'ACTIVE',
    name: 'Quote to Order',
    description: 'PA quote workflow',
    category: 'PA',
    inputsSchemaJson: null,
    definitionYaml: QUOTE_YAML,
    createdBy: 'USER',
    createdAt: '2026-12-01T09:00:00Z',
    updatedAt: '2026-12-01T09:00:00Z',
    ...over,
  };
}

function renderCatalog(overrides: {
  definitions?: WorkflowDefinition[];
  onDelete?: (definition: WorkflowDefinition) => void;
  onPublish?: (definition: WorkflowDefinition) => void;
} = {}) {
  const props = {
    definitions: overrides.definitions ?? [],
    phase: 'success' as const,
    category: 'ALL' as const,
    status: 'ALL' as const,
    onCategoryChange: vi.fn(),
    onStatusChange: vi.fn(),
    onRetry: vi.fn(),
    onNew: vi.fn(),
    onEdit: vi.fn(),
    onRun: vi.fn(),
    ...(overrides.onPublish ? { onPublish: overrides.onPublish } : {}),
    ...(overrides.onDelete ? { onDelete: overrides.onDelete } : {}),
  };
  render(<WorkflowDefinitionCatalog {...props} />);
  return props;
}

// W3 QA finding #1: an ACTIVE definition had no route to the read-only editor,
// so it could not be archived from the UI at all. The card now offers Inspect
// YAML (the read-only view that carries the Archive button) next to Run.
describe('WorkflowDefinitionCatalog — ACTIVE definitions', () => {
  it('offers Run and Inspect YAML on an ACTIVE card', async () => {
    const active = definition();
    const props = renderCatalog({ definitions: [active] });

    expect(screen.getByRole('button', { name: 'Run' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Inspect YAML' }));

    expect(props.onEdit).toHaveBeenCalledWith(active);
    expect(props.onRun).not.toHaveBeenCalled();
  });

  it('offers Edit Workflow and Publish on a DRAFT card and never offers Run', async () => {
    const draft = definition({ id: 'def-draft', status: 'DRAFT' });
    const onPublish = vi.fn();
    renderCatalog({ definitions: [draft], onPublish });

    expect(screen.getByRole('button', { name: 'Edit Workflow' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit YAML' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Run' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Inspect YAML' })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Publish' }));
    expect(onPublish).toHaveBeenCalledWith(draft);
  });

  it('offers a Delete action that reports the definition to the caller', async () => {
    const active = definition();
    const onDelete = vi.fn();
    renderCatalog({ definitions: [active], onDelete });

    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onDelete).toHaveBeenCalledWith(active);
  });

  it('keeps catalog titles readable without truncation at intermediate widths', () => {
    renderCatalog({ definitions: [definition()] });

    const catalog = screen.getByTestId('definition-catalog');
    expect(catalog).toHaveClass('xl:grid-cols-1', '2xl:grid-cols-2');

    const title = screen.getByText('Quote to Order');
    expect(title).toHaveClass('line-clamp-2');
    expect(title).not.toHaveClass('truncate');
  });
});
