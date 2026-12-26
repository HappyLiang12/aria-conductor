import { Eye, Pencil, Play, Trash2, Upload, Workflow } from 'lucide-react';
import type {
  WorkflowCategory,
  WorkflowDefinition,
  WorkflowDefinitionStatus,
} from '../../api/dynamicWorkflows';
import type { QueryPhase } from '../../utils/queryState';
import { EmptyState } from '../layout/EmptyState';
import { StateNotice } from '../StateNotice';
import { StatusBadge } from '../StatusBadge';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Select } from '../ui/select';

export interface WorkflowDefinitionCatalogProps {
  definitions: WorkflowDefinition[];
  phase: QueryPhase;
  category: WorkflowCategory | 'ALL';
  status: WorkflowDefinitionStatus | 'ALL';
  onCategoryChange: (category: WorkflowCategory | 'ALL') => void;
  onStatusChange: (status: WorkflowDefinitionStatus | 'ALL') => void;
  onRetry: () => void;
  onNew: () => void;
  onEdit: (definition: WorkflowDefinition) => void;
  onRun: (definition: WorkflowDefinition) => void;
  onPublish?: (definition: WorkflowDefinition) => void;
  onDelete?: (definition: WorkflowDefinition) => void;
  publishingId?: string | null;
}

const CATEGORIES: Array<WorkflowCategory | 'ALL'> = ['ALL', 'PA', 'FACTORY', 'DEV', 'HOMELAB', 'CUSTOM'];
const STATUSES: Array<WorkflowDefinitionStatus | 'ALL'> = ['ALL', 'ACTIVE', 'DRAFT', 'ARCHIVED'];

function formatUpdatedAt(iso: string): string {
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? iso : new Date(parsed).toLocaleString();
}

/** Filterable template catalog: one card per slug/version revision. */
export function WorkflowDefinitionCatalog({
  definitions,
  phase,
  category,
  status,
  onCategoryChange,
  onStatusChange,
  onRetry,
  onNew,
  onEdit,
  onRun,
  onPublish,
  onDelete,
  publishingId = null,
}: WorkflowDefinitionCatalogProps) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Category
          <Select
            value={category}
            aria-label="Filter by category"
            onChange={(event) => onCategoryChange(event.target.value as WorkflowCategory | 'ALL')}
          >
            {CATEGORIES.map((value) => (
              <option key={value} value={value}>{value}</option>
            ))}
          </Select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Status
          <Select
            value={status}
            aria-label="Filter by status"
            onChange={(event) => onStatusChange(event.target.value as WorkflowDefinitionStatus | 'ALL')}
          >
            {STATUSES.map((value) => (
              <option key={value} value={value}>{value}</option>
            ))}
          </Select>
        </label>
      </div>

      {phase === 'loading' && <StateNotice kind="loading" title="Loading workflow templates…" />}
      {phase === 'error' && (
        <StateNotice
          kind="error"
          title="Workflow templates unavailable"
          message="The definition catalog could not be loaded."
          actionLabel="Retry"
          onAction={onRetry}
        />
      )}
      {phase === 'stale' && (
        <StateNotice
          kind="stale"
          title="Refresh failed — showing the last known templates"
          actionLabel="Retry"
          onAction={onRetry}
        />
      )}
      {phase === 'success' && definitions.length === 0 && (
        <EmptyState
          icon={Workflow}
          title="No workflow templates"
          description="Create a YAML definition, validate it, then publish it to make it runnable."
          action={<Button type="button" size="sm" onClick={onNew}>New workflow</Button>}
        />
      )}

      {definitions.length > 0 && (
        <ul className="m-0 grid list-none gap-2 p-0 md:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2" data-testid="definition-catalog">
          {definitions.map((definition) => (
            <li
              key={definition.id}
              className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-card p-3"
              data-testid={`definition-card-${definition.id}`}
            >
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 line-clamp-2 break-words text-sm font-semibold text-card-foreground" title={definition.name}>
                  {definition.name}
                </span>
                <StatusBadge status={definition.status} />
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span className="font-mono">{definition.slug}@{definition.version}</span>
                <Badge variant="outline">{definition.category}</Badge>
                <span>by {definition.createdBy}</span>
              </div>
              {definition.description && (
                <p className="m-0 line-clamp-2 text-xs leading-[18px] break-words text-muted-foreground">
                  {definition.description}
                </p>
              )}
              <span className="text-[11px] text-muted-foreground">
                Updated {formatUpdatedAt(definition.updatedAt)}
              </span>
              <div className="flex flex-wrap gap-2">
                {definition.status === 'ACTIVE' && (
                  <Button type="button" size="sm" onClick={() => onRun(definition)}>
                    <Play aria-hidden="true" />
                    Run
                  </Button>
                )}
                {definition.status === 'DRAFT' && (
                  <>
                    <Button type="button" size="sm" variant="outline" onClick={() => onEdit(definition)}>
                      <Pencil aria-hidden="true" />
                      Edit Workflow
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={publishingId === definition.id}
                      busy={publishingId === definition.id}
                      onClick={() => onPublish?.(definition)}
                    >
                      <Upload aria-hidden="true" />
                      Publish
                    </Button>
                  </>
                )}
                {(definition.status === 'ACTIVE' || definition.status === 'ARCHIVED') && (
                  <Button type="button" size="sm" variant="outline" onClick={() => onEdit(definition)}>
                    <Eye aria-hidden="true" />
                    Inspect YAML
                  </Button>
                )}
                {onDelete && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="text-destructive"
                    onClick={() => onDelete(definition)}
                  >
                    <Trash2 aria-hidden="true" />
                    Delete
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default WorkflowDefinitionCatalog;
