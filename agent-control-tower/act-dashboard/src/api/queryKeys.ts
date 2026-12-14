export const queryKeys = {
  summary: ['dashboard-summary'] as const,
  providers: ['adk-providers'] as const,
  providerHealth: (id: string) => ['adk-provider-health', id] as const,
  approvals: ['approvals'] as const,
  kanban: ['kanban-items'] as const,
  runs: ['runs'] as const,
  run: (id: string) => ['runs', 'detail', id] as const,
  agents: ['agents'] as const,
  knowledge: ['knowledge'] as const,
  reports: ['reports'] as const,
  notifications: ['notifications'] as const,
  lessons: ['lessons'] as const,
  workflowDefinitions: (category: string, status: string) =>
    ['workflow-definitions', category, status] as const,
  workflowRuns: (status: string, definitionId: string) =>
    ['workflow-runs', status, definitionId] as const,
  workflowRun: (id: string) => ['workflow-runs', 'detail', id] as const,
};
