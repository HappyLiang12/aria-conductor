import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import {
  HIDDEN_ORCA_AGENTS_KEY,
  HIDDEN_ORCA_AGENTS_EVENT,
  ORCA_CAPABILITIES_UPDATED_EVENT,
  getHiddenOrcaAgents,
  setOrcaAgentHidden,
  isOrcaAgentHidden,
  useHiddenOrcaAgents,
} from '../hiddenOrcaAgents';

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('hiddenOrcaAgents', () => {
  it('starts empty when nothing is stored', () => {
    expect(getHiddenOrcaAgents().size).toBe(0);
    expect(isOrcaAgentHidden('opencode')).toBe(false);
  });

  it('normalizes agent ids with trim and lowercase when writing and reading', () => {
    const next = setOrcaAgentHidden('  OpenCode ', true);
    expect(next.has('opencode')).toBe(true);
    expect(getHiddenOrcaAgents().has('opencode')).toBe(true);
    expect(JSON.parse(localStorage.getItem(HIDDEN_ORCA_AGENTS_KEY) ?? '[]')).toEqual(['opencode']);
    expect(isOrcaAgentHidden('OPENCODE')).toBe(true);
    expect(isOrcaAgentHidden('opencode')).toBe(true);
    expect(isOrcaAgentHidden('qoder')).toBe(false);
  });

  it('removes an id when hidden is false', () => {
    setOrcaAgentHidden('opencode', true);
    const next = setOrcaAgentHidden('opencode', false);
    expect(next.has('opencode')).toBe(false);
    expect(getHiddenOrcaAgents().size).toBe(0);
    expect(JSON.parse(localStorage.getItem(HIDDEN_ORCA_AGENTS_KEY) ?? '[]')).toEqual([]);
  });

  it('dispatches a hidden-agents-changed event with the normalized id list', () => {
    const listener = vi.fn();
    window.addEventListener(HIDDEN_ORCA_AGENTS_EVENT, listener);
    try {
      setOrcaAgentHidden('OpenCode', true);
      expect(listener).toHaveBeenCalledTimes(1);
      const event = listener.mock.calls[0][0] as CustomEvent<string[]>;
      expect(event.detail).toEqual(['opencode']);
    } finally {
      window.removeEventListener(HIDDEN_ORCA_AGENTS_EVENT, listener);
    }
  });

  it('accepts an explicit hidden set in isOrcaAgentHidden', () => {
    expect(isOrcaAgentHidden('qoder', new Set(['qoder']))).toBe(true);
    expect(isOrcaAgentHidden(' QODER ', new Set(['qoder']))).toBe(true);
    expect(isOrcaAgentHidden('opencode', new Set(['qoder']))).toBe(false);
    expect(isOrcaAgentHidden('', new Set(['qoder']))).toBe(false);
  });

  it('tolerates invalid JSON and non-string entries in storage', () => {
    localStorage.setItem(HIDDEN_ORCA_AGENTS_KEY, '{not json');
    expect(getHiddenOrcaAgents().size).toBe(0);

    localStorage.setItem(HIDDEN_ORCA_AGENTS_KEY, JSON.stringify({ hidden: ['opencode'] }));
    expect(getHiddenOrcaAgents().size).toBe(0);

    localStorage.setItem(HIDDEN_ORCA_AGENTS_KEY, JSON.stringify([' OpenCode ', 42, null, '']));
    expect(Array.from(getHiddenOrcaAgents())).toEqual(['opencode']);
  });

  it('tolerates localStorage throwing on read and write', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage blocked');
    });
    const listener = vi.fn();
    window.addEventListener(HIDDEN_ORCA_AGENTS_EVENT, listener);
    try {
      expect(getHiddenOrcaAgents().size).toBe(0);
      const next = setOrcaAgentHidden('qoder', true);
      expect(Array.from(next)).toEqual(['qoder']);
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(HIDDEN_ORCA_AGENTS_EVENT, listener);
    }
  });

  it('tolerates an unavailable localStorage global', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(getHiddenOrcaAgents().size).toBe(0);
    const next = setOrcaAgentHidden('qoder', true);
    expect(Array.from(next)).toEqual(['qoder']);
    expect(isOrcaAgentHidden('qoder', next)).toBe(true);
  });

  it('updates mounted subscribers on hidden-agents-changed and storage events', async () => {
    const { result, unmount } = renderHook(() => useHiddenOrcaAgents());
    expect(result.current[0].size).toBe(0);

    act(() => {
      setOrcaAgentHidden('opencode', true);
    });
    expect(result.current[0].has('opencode')).toBe(true);

    act(() => {
      localStorage.setItem(HIDDEN_ORCA_AGENTS_KEY, JSON.stringify(['qoder']));
      window.dispatchEvent(new StorageEvent('storage', { key: HIDDEN_ORCA_AGENTS_KEY }));
    });
    expect(result.current[0].has('qoder')).toBe(true);
    expect(result.current[0].has('opencode')).toBe(false);

    act(() => {
      result.current[1]('qoder', false);
    });
    expect(result.current[0].has('qoder')).toBe(false);
    unmount();
  });

  it('exposes stable event name constants', () => {
    expect(HIDDEN_ORCA_AGENTS_KEY).toBe('aria.hiddenOrcaAgents.v1');
    expect(HIDDEN_ORCA_AGENTS_EVENT).toBe('aria:hidden-orca-agents-changed');
    expect(ORCA_CAPABILITIES_UPDATED_EVENT).toBe('aria:orca-capabilities-updated');
  });
});
