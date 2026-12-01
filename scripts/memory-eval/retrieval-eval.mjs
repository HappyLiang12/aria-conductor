#!/usr/bin/env node
// Manual live eval for the qmd read path behind recall_memory / query_knowledge.
//
// This is NOT part of the unit tier and must never be a CI dependency: it needs a running
// qmd server with the verified vault indexed (scripts/qmd-runtime/README.md). It answers one
// question per case through the same request decomposition QmdClient sends (per-sentence
// `vec` searches plus exact code-token `lex` searches), and fails when the expected source
// document is not in the top results -- which is the defect the memory hub tools exist to
// remove (an empty DB answered as "nothing known" while the vault held the document).
//
//   node scripts/memory-eval/retrieval-eval.mjs
//
// Environment (all optional):
//   QMD_URL          qmd base url, default http://127.0.0.1:8181
//   QMD_PROJECT      project scope, default aria-conductor. It must match BOTH
//                    ARIA_MEMORY_QMD_PROJECT and ARIA_KNOWLEDGE_QMD_PROJECT; the knowledge
//                    project is required for a useful query_knowledge vault read.
//   QMD_TIMEOUT_MS   per-request timeout, default 20000 (the client's 5 s is too tight for a
//                    cold embedding model, and this is a manual check, not a turn budget)

const QMD_URL = (process.env.QMD_URL || 'http://127.0.0.1:8181').replace(/\/+$/, '');
const QMD_PROJECT = process.env.QMD_PROJECT || 'aria-conductor';
const TIMEOUT_MS = Number(process.env.QMD_TIMEOUT_MS || 20000);
const LIMIT = 8;
const MIN_SCORE = 0.15;
/** A case passes only when its source is a strong hit, not merely somewhere in the limit. */
const MAX_RANK = 3;

/** One case: the question, the collection it must be answered from, and the source file. */
const cases = [
  {
    question: 'What is the exact field name for the initial prompt in the Aria run API?',
    collection: 'memory-verified',
    expected: 'aria-conductor-api-run-promptseed-2.md',
  },
  {
    question: 'What Maven command runs the full unit test tier?',
    collection: 'memory-verified',
    expected: 'project-verification-quirks.md',
  },
  {
    question: 'What Maven command runs the full unit test tier?',
    collection: 'knowledge-verified',
    expected: 'project-build-configuration-76fab265.md',
  },
];

// The query decomposition below is a JavaScript port of QmdClient#queryParts /
// QmdClient#exactTokens (act-common/.../context/qmd/QmdClient.java). The point of the eval is to
// exercise the same request shape the tools send; if that shape changes, this copy must move too.

const SENTENCE_BOUNDARY = /(?<=[?？!！。;；\n])|(?<=\.)\s+(?=[A-Z])/;
const TOKEN = /[A-Za-z0-9_./:#-]{3,64}/g;
const MAX_QUERY_PARTS = 6;
const MAX_EXACT_TOKENS = 4;
const MAX_PART_CHARS = 1000;

/** Up to six per-sentence parts, so one multi-question turn is not diluted into one vector. */
function queryParts(text) {
  if (!text || !text.trim()) {
    return [];
  }
  const parts = [];
  for (const raw of text.trim().split(SENTENCE_BOUNDARY)) {
    const part = raw.trim();
    if (!part) {
      continue;
    }
    parts.push(part.length > MAX_PART_CHARS ? part.slice(0, MAX_PART_CHARS) : part);
    if (parts.length === MAX_QUERY_PARTS) {
      break;
    }
  }
  if (parts.length === 0) {
    const fallback = text.trim();
    parts.push(fallback.length > MAX_PART_CHARS ? fallback.slice(0, MAX_PART_CHARS) : fallback);
  }
  return parts;
}

/** Up to four exact code-like tokens, kept as `lex` searches so an identifier is not diluted. */
function exactTokens(text) {
  if (!text || !text.trim()) {
    return [];
  }
  const tokens = new Set();
  for (const match of text.matchAll(TOKEN)) {
    const token = match[0].replace(/^[.:#-]+|[.:#-]+$/g, '');
    if (token.length < 4 || !/\p{L}/u.test(token)) {
      continue;
    }
    const codeLike = /[_.\/#]/.test(token)
      || /[a-z][A-Z]/.test(token)
      || /^[A-Z][a-z0-9]+[A-Z]/.test(token);
    if (codeLike) {
      tokens.add(token);
    }
    if (tokens.size === MAX_EXACT_TOKENS) {
      break;
    }
  }
  return [...tokens];
}

/**
 * The same scope/sensitivity filter QmdClient builds for a project-scoped read: the user scope
 * plus the configured project, clamped at INTERNAL. Kept in step with
 * QmdClient#filter (act-common/.../context/qmd/QmdClient.java).
 */
function filter(project) {
  return {
    operator: 'and',
    operands: [
      {
        operator: 'or',
        operands: [
          { field: 'scope', operator: 'eq', value: 'user' },
          { field: 'scope', operator: 'eq', value: `project:${project}` },
        ],
      },
      { field: 'sensitivity', operator: 'in', value: ['PUBLIC', 'INTERNAL'] },
    ],
  };
}

/** One search: the client's decomposition plus the filter, limit and minScore it sends. */
function body(testCase) {
  const searches = [];
  for (const part of queryParts(testCase.question)) {
    searches.push({ type: 'vec', query: part });
  }
  for (const token of exactTokens(testCase.question)) {
    searches.push({ type: 'lex', query: token });
  }
  return {
    searches,
    intent: testCase.question,
    collections: [testCase.collection],
    limit: LIMIT,
    minScore: MIN_SCORE,
    rerank: false,
    filter: filter(QMD_PROJECT),
  };
}

/** The file path of a result: qmd returns `file`, older shapes nest it under metadata. */
function fileOf(result) {
  return result?.file || result?.metadata?.file || '';
}

async function search(testCase) {
  const response = await fetch(`${QMD_URL}/query`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body(testCase)),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`qmd answered HTTP ${response.status} for /query`);
  }
  const payload = await response.json();
  return Array.isArray(payload?.results) ? payload.results : [];
}

async function runCase(testCase) {
  const label = `${testCase.collection}/${testCase.expected}`;
  let results;
  try {
    results = await search(testCase);
  } catch (error) {
    console.error(`FAIL  ${label}`);
    console.error(`      qmd unreachable or rejected the request: ${error.message}`);
    console.error(`      is qmd running at ${QMD_URL}? see scripts/qmd-runtime/README.md`);
    return false;
  }

  const index = results.findIndex((result) => fileOf(result).endsWith(testCase.expected));
  const rank = index < 0 ? null : index + 1;
  if (rank !== null && rank <= MAX_RANK) {
    console.log(`PASS  ${label}  (rank ${rank}, score ${Number(results[index].score ?? 0).toFixed(3)})`);
    return true;
  }

  console.error(`FAIL  ${label}`);
  if (rank === null) {
    console.error(`      "${testCase.question}" did not return the expected source.`);
  } else {
    console.error(`      expected source was rank ${rank}, above the top-${MAX_RANK} pass rule.`);
  }
  if (results.length === 0) {
    console.error('      no results at all (empty index, wrong collection or over-tight filter?)');
  } else {
    console.error(`      top ${Math.min(results.length, 5)} of ${results.length}:`);
    for (const result of results.slice(0, 5)) {
      console.error(`        ${Number(result.score ?? 0).toFixed(3)}  ${fileOf(result) || '(no file)'}`);
    }
  }
  return false;
}

async function main() {
  console.log(`qmd ${QMD_URL}  project=${QMD_PROJECT}  limit=${LIMIT}  minScore=${MIN_SCORE}  maxRank=${MAX_RANK}`);
  let passed = 0;
  for (const testCase of cases) {
    if (await runCase(testCase)) {
      passed += 1;
    }
  }
  console.log(`${passed}/${cases.length} cases passed`);
  if (passed !== cases.length) {
    process.exitCode = 1;
  }
}

await main();
