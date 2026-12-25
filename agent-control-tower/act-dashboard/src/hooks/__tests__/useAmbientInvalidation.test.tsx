import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { useAmbientInvalidation } from '../useAmbientInvalidation';
import { WebSocketContext } from '../../components/Layout';

function wrapper(client: QueryClient, type: string) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <WebSocketContext.Provider
        value={{
          lastMessage: null,
          isConnected: true,
          subscribe: (handler) => {
            handler({ type, payload: { runId: 'r1' }, timestamp: '' });
            return { unsubscribe: () => {} };
          },
        }}
      >
        {children}
      </WebSocketContext.Provider>
    </QueryClientProvider>
  );
}

describe('useAmbientInvalidation', () => {
  it('invalidates the run keys for a run event', () => {
    const client = new QueryClient();
    const spy = vi.spyOn(client, 'invalidateQueries');
    renderHook(() => useAmbientInvalidation(), { wrapper: wrapper(client, 'run.completed') });
    expect(spy).toHaveBeenCalledWith({ queryKey: ['runs'] });
    expect(spy).toHaveBeenCalledWith({ queryKey: ['dashboard-summary'] });
  });

  it('leaves the run lists untouched for a progress frame', () => {
    // `run.progress` streams while a run executes; invalidating the board from
    // the globally mounted hook refetched every list once per frame.
    const client = new QueryClient();
    const spy = vi.spyOn(client, 'invalidateQueries');
    renderHook(() => useAmbientInvalidation(), { wrapper: wrapper(client, 'run.progress') });
    expect(spy).not.toHaveBeenCalled();
  });

  it('invalidates approvals for an approval event', () => {
    const client = new QueryClient();
    const spy = vi.spyOn(client, 'invalidateQueries');
    renderHook(() => useAmbientInvalidation(), { wrapper: wrapper(client, 'approval.decided') });
    expect(spy).toHaveBeenCalledWith({ queryKey: ['approvals'] });
  });

  it('invalidates workflow runs and lessons for an approval event', () => {
    const client = new QueryClient();
    const spy = vi.spyOn(client, 'invalidateQueries');
    renderHook(() => useAmbientInvalidation(), { wrapper: wrapper(client, 'approval.requested') });
    for (const key of [['approvals'], ['dashboard-summary'], ['workflow-runs'], ['lessons']]) {
      expect(spy).toHaveBeenCalledWith({ queryKey: key });
    }
  });

  it('invalidates workflow runs, definitions, approvals and summary for workflow events', () => {
    const client = new QueryClient();
    const spy = vi.spyOn(client, 'invalidateQueries');
    renderHook(() => useAmbientInvalidation(), { wrapper: wrapper(client, 'workflow.run.completed') });
    for (const key of [
      ['workflow-runs'],
      ['workflow-definitions'],
      ['approvals'],
      ['dashboard-summary'],
    ]) {
      expect(spy).toHaveBeenCalledWith({ queryKey: key });
    }
  });
});
