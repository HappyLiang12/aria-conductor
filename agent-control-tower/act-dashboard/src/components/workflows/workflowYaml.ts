import type { WorkflowNodeRun } from '../../api/dynamicWorkflows';
import { latestNodeRuns } from '../../api/dynamicWorkflows';

/** One declared node, as the definition YAML lists it. */
export interface ParsedWorkflowNode {
  id: string;
  kind: string;
  title: string | null;
}

export interface ParsedWorkflowEdge {
  from: string;
  to: string;
}

export interface ParsedWorkflow {
  slug: string | null;
  entry: string | null;
  nodes: ParsedWorkflowNode[];
  edges: ParsedWorkflowEdge[];
}

interface YamlLine {
  indent: number;
  text: string;
}

function toLines(yaml: string): YamlLine[] {
  const lines: YamlLine[] = [];
  for (const raw of yaml.split(/\r?\n/)) {
    if (!raw.trim() || raw.trimStart().startsWith('#')) continue;
    // The workflow documents are block YAML with spaces only; a tab would make
    // the indentation ambiguous, so the whole document is treated as unparsable.
    if (raw.includes('\t')) return [];
    const indent = raw.length - raw.trimStart().length;
    lines.push({ indent, text: raw.slice(indent).trimEnd() });
  }
  return lines;
}

/** Splits `key: value` at the first unquoted `:` that ends a key. */
function splitKey(text: string): { key: string; value: string } | null {
  let quote: string | null = null;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quote) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === ':' && (index === text.length - 1 || text[index + 1] === ' ')) {
      return { key: text.slice(0, index).trim(), value: text.slice(index + 1).trim() };
    }
  }
  return null;
}

function splitInline(text: string): string[] {
  const parts: string[] = [];
  let quote: string | null = null;
  let current = '';
  for (const char of text) {
    if (quote) {
      if (char === quote) quote = null;
      current += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
      continue;
    }
    if (char === ',') {
      parts.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function parseScalar(raw: string): unknown {
  const text = raw.trim();
  if (!text) return null;
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) {
    return text.slice(1, -1);
  }
  if (text.startsWith('[') && text.endsWith(']')) {
    const inner = text.slice(1, -1).trim();
    return inner ? splitInline(inner).map(parseScalar) : [];
  }
  if (text === 'null' || text === '~') return null;
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text);
  return text;
}

function isMapping(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseMapping(
  lines: YamlLine[],
  index: number,
  indent: number,
): { value: Record<string, unknown>; next: number } {
  const value: Record<string, unknown> = {};
  let cursor = index;
  while (
    cursor < lines.length
    && lines[cursor].indent === indent
    && !lines[cursor].text.startsWith('- ')
  ) {
    const entry = splitKey(lines[cursor].text);
    cursor += 1;
    if (!entry) continue;
    if (entry.value === '') {
      if (cursor < lines.length && lines[cursor].indent > indent) {
        const child = parseBlock(lines, cursor, lines[cursor].indent);
        value[entry.key] = child.value;
        cursor = child.next;
      } else {
        value[entry.key] = null;
      }
    } else {
      value[entry.key] = parseScalar(entry.value);
    }
  }
  return { value, next: cursor };
}

function parseSequence(
  lines: YamlLine[],
  index: number,
  indent: number,
): { value: unknown[]; next: number } {
  const items: unknown[] = [];
  let cursor = index;
  while (cursor < lines.length && lines[cursor].indent === indent && lines[cursor].text.startsWith('- ')) {
    const rest = lines[cursor].text.slice(2).trim();
    cursor += 1;
    const entry = splitKey(rest);
    if (entry && /^[A-Za-z_][\w-]*$/.test(entry.key)) {
      const item: Record<string, unknown> = {};
      if (entry.value === '') {
        if (cursor < lines.length && lines[cursor].indent > indent) {
          const child = parseBlock(lines, cursor, lines[cursor].indent);
          item[entry.key] = child.value;
          cursor = child.next;
        } else {
          item[entry.key] = null;
        }
      } else {
        item[entry.key] = parseScalar(entry.value);
      }
      // Remaining keys of this sequence item continue at a deeper indent.
      while (cursor < lines.length && lines[cursor].indent > indent) {
        const child = parseBlock(lines, cursor, lines[cursor].indent);
        cursor = child.next;
        if (isMapping(child.value)) {
          Object.assign(item, child.value);
        } else {
          break;
        }
      }
      items.push(item);
    } else {
      items.push(parseScalar(rest));
    }
  }
  return { value: items, next: cursor };
}

function parseBlock(
  lines: YamlLine[],
  index: number,
  indent: number,
): { value: unknown; next: number } {
  return lines[index].text.startsWith('- ')
    ? parseSequence(lines, index, indent)
    : parseMapping(lines, index, indent);
}

function targetName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const target = value.trim();
  if (!target || target.toUpperCase() === 'END') return null;
  return target;
}

/**
 * Parses the workflow DSL subset the engine accepts: block mappings and
 * sequences, inline `[a, b]` lists and scalar leaves. Anything richer (anchors,
 * multi-line scalars) is outside the DSL, so an unreadable document simply
 * yields `null` and the caller falls back to the node-run ledger.
 */
export function parseWorkflowYaml(yaml: string): ParsedWorkflow | null {
  try {
    const lines = toLines(yaml);
    if (lines.length === 0 || lines[0].indent !== 0) return null;
    const root = parseBlock(lines, 0, 0).value;
    if (!isMapping(root)) return null;

    const nodes: ParsedWorkflowNode[] = [];
    const rawNodes = Array.isArray(root.nodes) ? root.nodes : [];
    for (const raw of rawNodes) {
      if (!isMapping(raw)) continue;
      const id = typeof raw.id === 'string' ? raw.id.trim() : '';
      if (!id) continue;
      nodes.push({
        id,
        kind: typeof raw.kind === 'string' ? raw.kind.trim().toUpperCase() : 'UNKNOWN',
        title: typeof raw.title === 'string' ? raw.title : null,
      });
    }
    if (nodes.length === 0) return null;

    const known = new Set(nodes.map((node) => node.id));
    const edges: ParsedWorkflowEdge[] = [];
    const seen = new Set<string>();
    const addEdge = (from: string, to: string | null) => {
      if (!to || !known.has(to) || to === from) return;
      const key = `${from}->${to}`;
      if (seen.has(key)) return;
      seen.add(key);
      edges.push({ from, to });
    };

    for (const raw of rawNodes) {
      if (!isMapping(raw) || typeof raw.id !== 'string') continue;
      const from = raw.id.trim();
      addEdge(from, targetName(raw.next));
      if (Array.isArray(raw.routes)) {
        for (const route of raw.routes) {
          if (isMapping(route)) addEdge(from, targetName(route.goto ?? route.next));
        }
      }
      if (isMapping(raw.parallel) && Array.isArray(raw.parallel.branches)) {
        for (const branch of raw.parallel.branches) {
          if (!isMapping(branch) || !Array.isArray(branch.nodes)) continue;
          for (const branchNode of branch.nodes) {
            if (typeof branchNode === 'string') addEdge(from, branchNode.trim());
          }
        }
      }
    }

    const entry = typeof root.entry === 'string' && known.has(root.entry.trim())
      ? root.entry.trim()
      : nodes[0].id;
    return {
      slug: typeof root.slug === 'string' ? root.slug : null,
      entry,
      nodes,
      edges,
    };
  } catch {
    return null;
  }
}

export interface WorkflowGraphNode {
  id: string;
  kind: string;
  title: string;
  level: number;
  row: number;
  status: string;
  attempt: number;
  durationMs: number | null;
}

export interface WorkflowGraph {
  entry: string | null;
  nodes: WorkflowGraphNode[];
  edges: ParsedWorkflowEdge[];
  levelCount: number;
}

/**
 * Merges the declaration (YAML) with the run ledger: YAML supplies the shape,
 * the latest node-run attempt supplies status/attempt/duration, and
 * `activeNodeIds` covers a node the engine has activated but not yet appended.
 */
export function buildWorkflowGraph(
  yaml: string | null | undefined,
  nodeRuns: WorkflowNodeRun[],
  activeNodeIds: string[] = [],
): WorkflowGraph {
  const parsed = yaml ? parseWorkflowYaml(yaml) : null;
  const latest = latestNodeRuns(nodeRuns);
  const active = new Set(activeNodeIds);

  const declarations: ParsedWorkflowNode[] = parsed?.nodes
    ?? Array.from(new Set(nodeRuns.map((nodeRun) => nodeRun.nodeId))).map((nodeId) => {
      const nodeRun = latest.get(nodeId);
      return { id: nodeId, kind: nodeRun?.kind ?? 'UNKNOWN', title: null };
    });
  const edges = parsed?.edges ?? [];

  const adjacency = new Map<string, string[]>();
  for (const edge of edges) {
    const targets = adjacency.get(edge.from) ?? [];
    targets.push(edge.to);
    adjacency.set(edge.from, targets);
  }

  const levels = new Map<string, number>();
  const entry = parsed?.entry ?? declarations[0]?.id ?? null;
  if (entry) {
    levels.set(entry, 0);
    const queue = [entry];
    while (queue.length > 0) {
      const current = queue.shift() as string;
      const currentLevel = levels.get(current) ?? 0;
      for (const target of adjacency.get(current) ?? []) {
        if (!levels.has(target)) {
          levels.set(target, currentLevel + 1);
          queue.push(target);
        }
      }
    }
  }

  let maxLevel = 0;
  for (const level of levels.values()) maxLevel = Math.max(maxLevel, level);
  for (const declaration of declarations) {
    if (!levels.has(declaration.id)) levels.set(declaration.id, maxLevel + 1);
  }
  maxLevel = 0;
  for (const level of levels.values()) maxLevel = Math.max(maxLevel, level);

  const rows = new Map<number, number>();
  const nodes: WorkflowGraphNode[] = declarations.map((declaration) => {
    const level = levels.get(declaration.id) ?? 0;
    const row = rows.get(level) ?? 0;
    rows.set(level, row + 1);
    const nodeRun = latest.get(declaration.id);
    const status = nodeRun?.status ?? (active.has(declaration.id) ? 'RUNNING' : 'PENDING');
    return {
      id: declaration.id,
      kind: declaration.kind,
      title: declaration.title ?? declaration.id,
      level,
      row,
      status,
      attempt: nodeRun?.attempt ?? 0,
      durationMs: nodeRun?.durationMs ?? null,
    };
  });

  return { entry, nodes, edges, levelCount: maxLevel + 1 };
}

export function formatDuration(durationMs: number | null): string {
  if (durationMs === null || !Number.isFinite(durationMs) || durationMs < 0) return '—';
  if (durationMs < 1000) return `${Math.round(durationMs)}ms`;
  const seconds = durationMs / 1000;
  const roundedTenths = Math.round(seconds * 10) / 10;
  if (roundedTenths < 60) return `${roundedTenths.toFixed(1)}s`;
  const totalSeconds = Math.round(seconds);
  if (totalSeconds >= 86400) {
    const days = Math.floor(totalSeconds / 86400);
    const hours = Math.floor((totalSeconds % 86400) / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    return `${days}d ${hours}h ${minutes}m`;
  }
  if (totalSeconds >= 3600) {
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const rest = totalSeconds % 60;
    return `${hours}h ${minutes}m ${rest}s`;
  }
  const minutes = Math.floor(totalSeconds / 60);
  const rest = totalSeconds % 60;
  return `${minutes}m ${rest}s`;
}
