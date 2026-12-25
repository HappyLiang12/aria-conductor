import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useWebSocketContext } from '../components/Layout';
import { queryKeys } from '../api/queryKeys';
import { isRunLifecycleEvent } from '../utils/wsEvents';

const APPROVAL_EVENTS = ['approval.requested', 'approval.decided', 'approval.expired'];

export function keysForAmbientEvent(type: string): readonly (readonly unknown[])[] {
  // One whitelist for every surface: `isRunLifecycleEvent` keeps high-frequency
  // `run.progress` frames run-scoped (AgentDrawer/RunDetailView), so the globally
  // mounted hook cannot turn them into a board/list refetch storm.
  if (isRunLifecycleEvent(type)) return [queryKeys.runs, queryKeys.summary];
  if (APPROVAL_EVENTS.includes(type)) {
    return [queryKeys.approvals, queryKeys.summary, ['workflow-runs'], queryKeys.lessons];
  }
  if (type.startsWith('workflow.')) {
    return [['workflow-runs'], ['workflow-definitions'], queryKeys.approvals, queryKeys.summary];
  }
  if (type.startsWith('kanban.')) return [queryKeys.kanban, queryKeys.summary];
  if (type.startsWith('knowledge.')) return [queryKeys.knowledge];
  if (type.startsWith('report.')) return [queryKeys.reports];
  if (type === 'agent.created') return [queryKeys.agents];
  return [];
}

export function useAmbientInvalidation(): void {
  const client = useQueryClient();
  const { subscribe } = useWebSocketContext();
  useEffect(() => subscribe((event) => {
    for (const key of keysForAmbientEvent(event.type)) {
      void client.invalidateQueries({ queryKey: key });
    }
  }).unsubscribe, [client, subscribe]);
}
