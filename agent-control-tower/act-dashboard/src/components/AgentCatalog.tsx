import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Rocket } from 'lucide-react';
import { getTemplates, createFromTemplate } from '../api/agents';
import { presentError } from '../api/errorPresentation';
import ErrorNotice from './ErrorNotice';
import { Button } from './ui/button';
import type { AgentTemplate } from '../types';

/**
 * AgentCatalog — hireable agent template grid.
 *
 * Rendered at the bottom of the Crew view. Each tile represents a
 * pre-configured agent role. Pressing "Deploy" issues
 * POST /api/v1/agents/from-template/{name} so the template owns its defaults.
 *
 * C (Task 09): tiles read as one object on the shared card radius; the deploy
 * action is the shared control. The `template-grid` / `.tmpl` / `.nm` hooks,
 * the `.add-btn` selector and the visible "+ Deploy" label stay because crew
 * E2E contracts select them.
 */

function initialsOf(label: string): string {
  const parts = label.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '··';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

export function AgentCatalog() {
  const queryClient = useQueryClient();

  const { data: templates, isLoading, error } = useQuery({
    queryKey: ['agent-templates'],
    queryFn: getTemplates,
  });

  const deployMutation = useMutation({
    mutationFn: (template: AgentTemplate) => createFromTemplate(template.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['agents'] });
      // A catalog hire is an agent create: the header's "N agents" KPI reads
      // the dashboard summary, so it must refresh with the roster.
      queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] });
    },
  });

  return (
    <div
      className="template-grid grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-2.5 p-0"
      data-testid="agent-catalog"
    >
      {isLoading && <div className="text-sm leading-[22px] text-muted-foreground">Loading templates...</div>}
      {error && <ErrorNotice presented={presentError(error, 'Failed to load templates.')} />}
      {deployMutation.error && (
        <ErrorNotice presented={presentError(deployMutation.error, 'The agent could not be deployed.')} />
      )}
      {templates?.map((tpl) => {
        const isPending = deployMutation.isPending && deployMutation.variables?.id === tpl.id;
        return (
          <div
            className="tmpl flex flex-col gap-3 rounded-lg border border-solid border-border bg-card p-4 text-card-foreground transition-colors hover:border-primary/50 hover:bg-card"
            key={tpl.id}
            data-template={tpl.id}
          >
            <div className="top flex items-center gap-2">
              <span
                className="ic flex size-8 items-center justify-center rounded-sm bg-primary/10 text-xs font-semibold text-primary"
                aria-hidden="true"
              >
                {initialsOf(tpl.label)}
              </span>
              <div className="min-w-0">
                <div className="nm text-sm leading-[22px] font-semibold break-words text-foreground">{tpl.label}</div>
                <div className="mt-0.5 text-xs leading-[18px] break-words text-muted-foreground">
                  role · {tpl.role}
                </div>
              </div>
            </div>
            <div className="desc text-sm leading-[22px] break-words text-muted-foreground">{tpl.description}</div>
            {/* `.add-btn` is the frozen deploy selector
                (journey-crew-deploy-run / template-api); the shared Button
                paints it, with the size utilities pinned by the page. */}
            <Button
              type="button"
              size="sm"
              className="add-btn mt-auto self-start px-2.5! py-0! text-[13px]! hover:bg-primary/90!"
              busy={isPending}
              busyLabel="Deploying…"
              onClick={() => deployMutation.mutate(tpl)}
            >
              <Rocket className="size-4" aria-hidden="true" /> + Deploy
            </Button>
          </div>
        );
      })}
    </div>
  );
}

export default AgentCatalog;
