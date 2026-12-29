import { useCallback, useEffect, useState } from 'react';

export const HIDDEN_ORCA_AGENTS_KEY = 'aria.hiddenOrcaAgents.v1';
export const HIDDEN_ORCA_AGENTS_EVENT = 'aria:hidden-orca-agents-changed';
export const ORCA_CAPABILITIES_UPDATED_EVENT = 'aria:orca-capabilities-updated';

function normalizeAgentId(agentId: string): string {
  return agentId.trim().toLowerCase();
}

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function readHiddenIds(): string[] {
  const store = storage();
  if (!store) return [];
  try {
    const raw = store.getItem(HIDDEN_ORCA_AGENTS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const ids: string[] = [];
    for (const item of parsed) {
      if (typeof item !== 'string') continue;
      const normalized = normalizeAgentId(item);
      if (normalized !== '' && !ids.includes(normalized)) ids.push(normalized);
    }
    return ids;
  } catch {
    return [];
  }
}

export function getHiddenOrcaAgents(): Set<string> {
  return new Set(readHiddenIds());
}

export function setOrcaAgentHidden(agentId: string, hidden: boolean): Set<string> {
  const normalized = normalizeAgentId(agentId);
  const next = getHiddenOrcaAgents();
  if (normalized === '') return next;
  if (hidden) next.add(normalized);
  else next.delete(normalized);
  const list = Array.from(next);
  const store = storage();
  if (store) {
    try {
      store.setItem(HIDDEN_ORCA_AGENTS_KEY, JSON.stringify(list));
    } catch {
      // Storage may be unavailable (blocked/quota); the event still syncs mounted UIs.
    }
  }
  try {
    window.dispatchEvent(new CustomEvent(HIDDEN_ORCA_AGENTS_EVENT, { detail: list }));
  } catch {
    // No window (SSR); the returned set still reflects the change.
  }
  return next;
}

export function isOrcaAgentHidden(agentId: string, hidden?: Set<string>): boolean {
  const normalized = normalizeAgentId(agentId);
  if (normalized === '') return false;
  if (hidden) {
    if (hidden.has(normalized)) return true;
    for (const entry of hidden) {
      if (typeof entry === 'string' && normalizeAgentId(entry) === normalized) return true;
    }
    return false;
  }
  return getHiddenOrcaAgents().has(normalized);
}

export function useHiddenOrcaAgents(): [Set<string>, (agentId: string, hidden: boolean) => void] {
  const [hidden, setHidden] = useState<Set<string>>(() => getHiddenOrcaAgents());

  useEffect(() => {
    const refreshFromStorage = () => setHidden(getHiddenOrcaAgents());
    const onHiddenChanged = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      if (Array.isArray(detail)) {
        const ids = detail
          .filter((item): item is string => typeof item === 'string')
          .map(normalizeAgentId)
          .filter((id) => id !== '');
        setHidden(new Set(ids));
        return;
      }
      refreshFromStorage();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === HIDDEN_ORCA_AGENTS_KEY) refreshFromStorage();
    };
    window.addEventListener(HIDDEN_ORCA_AGENTS_EVENT, onHiddenChanged);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(HIDDEN_ORCA_AGENTS_EVENT, onHiddenChanged);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const setAgentHidden = useCallback((agentId: string, isHidden: boolean) => {
    setHidden(setOrcaAgentHidden(agentId, isHidden));
  }, []);

  return [hidden, setAgentHidden];
}
