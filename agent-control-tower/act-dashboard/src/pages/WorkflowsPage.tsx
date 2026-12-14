import { Workflow } from 'lucide-react';
import PageFrame from '../components/layout/PageFrame';
import PageHeader from '../components/layout/PageHeader';
import SectionCard from '../components/layout/SectionCard';
import EmptyState from '../components/layout/EmptyState';

/**
 * Post-Wave-1 landing surface. The legacy workflow-chain engine and its
 * `/api/v1/workflows*` endpoints were removed; this page intentionally makes
 * no API calls until the Dynamic Workflow Engine v2 ships.
 */
export function WorkflowsPage() {
  return (
    <PageFrame>
      <PageHeader
        title="Workflows"
        description="Multi-step orchestration across the crew."
      />
      <SectionCard title="Dynamic Workflow Engine v2">
        <EmptyState
          icon={Workflow}
          title="Dynamic Workflow Engine v2 is rolling out"
          description="The legacy workflow chain engine has been retired. Dynamic workflows arrive in Waves 2 and 3. In the meantime, use Runs, the standalone Kanban board, and the Aria Assistant."
        />
      </SectionCard>
    </PageFrame>
  );
}

export default WorkflowsPage;
