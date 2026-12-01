import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import * as importer from "./import-verified.mjs";

const { runImport, validateVerifiedSource } = importer;
// Before the fix this falls back to the old unguarded API so the new behavioral
// regressions fail for their intended reason. The fixed suite always uses the
// explicitly test-only unchecked entry point for synthetic filesystem fixtures.
const runFixtureImport = importer.runImportUncheckedForTest ?? runImport;

const VERIFIED_ROOT = "/Users/happy/aria-memory-vault/knowledge/verified";
const ABC_SHA256 = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
const ABC_MD5 = "900150983cd24fb0d6963f7d28e17f72";
const SYNTHETIC_PASSWORD = "synthetic-password-not-a-credential";
const SYNTHETIC_TOKEN = "synthetic-token-not-a-credential";
const SYNTHETIC_CONTENT = "synthetic-document-content-not-for-logging";
const MAX_DOCUMENT_BYTES = 8 * 1024 * 1024;
const MAX_JSON_RESPONSE_BYTES = 256 * 1024;
const MAX_CHUNK_RESPONSE_BYTES = 1024 * 1024;
const MAX_TOTAL_CHUNKS = 10_000;

function syntheticEnv(overrides = {}) {
  return {
    WEKNORA_APP_URL: "http://127.0.0.1:18088",
    WEKNORA_ADMIN_EMAIL: "operator@example.invalid",
    WEKNORA_ADMIN_PASSWORD: SYNTHETIC_PASSWORD,
    WEKNORA_VERIFIED_KB_ID: "kb-synthetic",
    WEKNORA_EMBEDDING_MODEL_ID: "model-synthetic",
    ...overrides,
  };
}

function sha256(content) {
  return createHash("sha256").update(content).digest("hex");
}

function md5(content) {
  return createHash("md5").update(content).digest("hex");
}

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

function trackBodyCancellation(response, onCancel) {
  if (!response.body) return response;
  const cancel = response.body.cancel.bind(response.body);
  response.body.cancel = async (...args) => {
    onCancel();
    return cancel(...args);
  };
  return response;
}

function bodyReadFailureResponse(onCancel) {
  const stream = new ReadableStream({
    start(controller) {
      controller.error(new TypeError("synthetic-body-read-failure"));
    },
  });
  return trackBodyCancellation(new Response(stream, { status: 200 }), onCancel);
}

async function readState(statePath) {
  try {
    return JSON.parse(await readFile(statePath, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), "weknora-import-test-"));
  const source = path.join(root, "aria-memory-vault", "knowledge", "verified");
  const state = path.join(root, "state", "import-state.json");
  await mkdir(source, { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, source, state };
}

async function writeDocuments(source, documents) {
  for (const [relativePath, content] of Object.entries(documents)) {
    const target = path.join(source, relativePath);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
}

async function writeState(statePath, documents) {
  await mkdir(path.dirname(statePath), { recursive: true });
  await writeFile(
    statePath,
    JSON.stringify({ version: 1, documents }, null, 2),
    { mode: 0o600 },
  );
}

function successfulRow(relativePath, overrides = {}) {
  return {
    relativePath,
    sha256: ABC_SHA256,
    documentId: "doc-existing",
    duplicate_of: "",
    parseStatus: "completed",
    enableStatus: "enabled",
    chunkCount: 2,
    error: "",
    ...overrides,
  };
}

function remoteDocument({
  id = "doc-existing",
  content = "abc",
  relativePath = "original.md",
  kbId = "kb-synthetic",
  parseStatus = "completed",
  enableStatus = "enabled",
  overrides = {},
} = {}) {
  return {
    id,
    knowledge_base_id: kbId,
    type: "file",
    file_name: `verified/${relativePath}`,
    file_type: "md",
    file_size: Buffer.byteLength(content),
    file_hash: md5(content),
    parse_status: parseStatus,
    enable_status: enableStatus,
    metadata: {
      source_path: `knowledge/verified/${relativePath}`,
      sha256: sha256(content),
      sensitivity: "internal",
      verification: "verified",
    },
    ...overrides,
  };
}

function headerValue(headers, name) {
  if (headers instanceof Headers) return headers.get(name);
  return headers?.[name];
}

function createFakeApi(options = {}) {
  const calls = {
    sequence: [],
    requests: [],
    loginBodies: [],
    uploads: [],
    uploadAttempts: 0,
    statusAttempts: 0,
    chunkAttempts: 0,
    activeUploads: 0,
    maxActiveUploads: 0,
    stateAtStatus: [],
    kbCreateBodies: [],
    bodyCancels: [],
    remoteDocuments: new Map(),
    knowledgeBases: [],
  };
  let successfulUploads = 0;
  let createdKnowledgeBases = 0;
  let uploadBodyReadFailures = options.uploadBodyReadFailures ?? 0;
  let kbCreateCommitFailures = options.kbCreateCommitFailures ?? 0;
  const documentPaths = new Map();

  const knowledgeBase = {
    id: "kb-synthetic",
    name: "aria-verified",
    type: "document",
    embedding_model_id: "model-synthetic",
    indexing_strategy: {
      vector_enabled: true,
      keyword_enabled: true,
      wiki_enabled: false,
      graph_enabled: false,
    },
    ...options.kbOverride,
    indexing_strategy: {
      vector_enabled: true,
      keyword_enabled: true,
      wiki_enabled: false,
      graph_enabled: false,
      ...options.kbOverride?.indexing_strategy,
    },
  };
  if (!options.kbMissing) calls.knowledgeBases.push(structuredClone(knowledgeBase));
  for (const document of options.initialDocuments ?? []) {
    calls.remoteDocuments.set(document.id, structuredClone(document));
  }

  function errorResponse(body, status, label) {
    return trackBodyCancellation(jsonResponse(body, status), () => {
      calls.bodyCancels.push(label);
    });
  }

  function methodNotAllowed(method, label) {
    return errorResponse({ success: false }, 405, label);
  }

  async function fetchImpl(url, init = {}) {
    const parsed = new URL(url);
    const method = init.method ?? "GET";
    const label = `${method} ${parsed.pathname}${parsed.search}`;
    const authorization = headerValue(init.headers, "Authorization");
    calls.sequence.push(label);
    calls.requests.push({ method, pathname: parsed.pathname, search: parsed.search, authorization });

    if (parsed.pathname !== "/api/v1/auth/login" && authorization !== `Bearer ${SYNTHETIC_TOKEN}`) {
      return errorResponse({ success: false, message: "synthetic-auth-body-must-not-leak" }, 401, label);
    }

    if (parsed.pathname === "/api/v1/auth/login") {
      if (method !== "POST") return methodNotAllowed(method, label);
      let body;
      try {
        body = JSON.parse(init.body);
      } catch {
        return errorResponse({ success: false }, 400, label);
      }
      calls.loginBodies.push(body);
      if (body.email !== "operator@example.invalid" || body.password !== SYNTHETIC_PASSWORD) {
        return errorResponse({ success: false }, 401, label);
      }
      if (options.onLogin) await options.onLogin();
      return jsonResponse({ success: true, token: SYNTHETIC_TOKEN });
    }

    if (parsed.pathname === "/api/v1/models/model-synthetic") {
      if (method !== "GET") return methodNotAllowed(method, label);
      return jsonResponse({
        success: true,
        data: { id: "model-synthetic", type: "Embedding", status: "active" },
      });
    }

    if (parsed.pathname === "/api/v1/knowledge-bases/kb-synthetic") {
      if (method !== "GET") return methodNotAllowed(method, label);
      if (options.kbMissing || !calls.knowledgeBases.some((item) => item.id === "kb-synthetic")) {
        return errorResponse({ success: false }, 404, label);
      }
      return jsonResponse({ success: true, data: structuredClone(knowledgeBase) });
    }

    if (parsed.pathname === "/api/v1/knowledge-bases" && method === "GET") {
      return jsonResponse({ success: true, data: structuredClone(calls.knowledgeBases) });
    }

    if (parsed.pathname === "/api/v1/knowledge-bases" && method === "POST") {
      let body;
      try {
        body = JSON.parse(init.body);
      } catch {
        return errorResponse({ success: false }, 400, label);
      }
      calls.kbCreateBodies.push(body);
      createdKnowledgeBases += 1;
      const created = {
        ...structuredClone(knowledgeBase),
        ...body,
        id: createdKnowledgeBases === 1 ? "kb-created" : `kb-created-${createdKnowledgeBases}`,
      };
      // Model the server commit independently of the response the client sees.
      calls.knowledgeBases.push(structuredClone(created));
      if (kbCreateCommitFailures > 0) {
        kbCreateCommitFailures -= 1;
        return errorResponse({ success: false }, 503, label);
      }
      return jsonResponse({ success: true, data: created }, 201);
    }

    if (parsed.pathname === "/api/v1/knowledge-bases" && method !== "GET" && method !== "POST") {
      return methodNotAllowed(method, label);
    }

    const uploadMatch = parsed.pathname.match(
      /^\/api\/v1\/knowledge-bases\/([^/]+)\/knowledge\/file$/,
    );
    if (uploadMatch) {
      if (method !== "POST") return methodNotAllowed(method, label);
      calls.uploadAttempts += 1;
      calls.activeUploads += 1;
      calls.maxActiveUploads = Math.max(calls.maxActiveUploads, calls.activeUploads);
      try {
        const form = init.body;
        assert.ok(form instanceof FormData, "upload body must be multipart FormData");
        const file = form.get("file");
        assert.ok(file && typeof file.text === "function", "upload must include a file");
        const content = await file.text();
        const upload = {
          kbId: decodeURIComponent(uploadMatch[1]),
          fileName: form.get("fileName"),
          metadata: JSON.parse(form.get("metadata")),
          enableMultimodel: form.get("enable_multimodel"),
          content,
          authorization,
        };
        calls.uploads.push(upload);
        const relativePath = upload.metadata.source_path.replace(/^knowledge\/verified\//, "");

        if (options.onUpload) {
          const override = await options.onUpload(upload, calls);
          if (override) return override;
        }
        if (options.uploadDelayMs) {
          await new Promise((resolve) => setTimeout(resolve, options.uploadDelayMs));
        }
        if (calls.uploadAttempts <= (options.uploadFailures ?? 0)) {
          return errorResponse(
            { success: false, message: "synthetic-server-body-must-not-leak" },
            503,
            label,
          );
        }
        if (uploadBodyReadFailures > 0) {
          uploadBodyReadFailures -= 1;
          return bodyReadFailureResponse(() => calls.bodyCancels.push(label));
        }
        if (options.duplicateResponse) {
          return options.duplicateResponse(upload, calls);
        }

        const fileHash = md5(content);
        const existing = [...calls.remoteDocuments.values()].find(
          (document) =>
            document.knowledge_base_id === upload.kbId &&
            document.type === "file" &&
            document.file_type.toLowerCase() === "md" &&
            document.file_hash === fileHash &&
            !["failed", "deleting"].includes(document.parse_status),
        );
        if (existing) {
          documentPaths.set(existing.id, relativePath);
          return jsonResponse(
            {
              success: false,
              code: "duplicate_file",
              data: structuredClone(existing),
            },
            409,
          );
        }

        successfulUploads += 1;
        const documentId = `doc-${successfulUploads}`;
        const document = remoteDocument({
          id: documentId,
          content,
          relativePath,
          kbId: upload.kbId,
          parseStatus: "pending",
          enableStatus: "disabled",
        });
        calls.remoteDocuments.set(documentId, structuredClone(document));
        documentPaths.set(documentId, relativePath);
        return jsonResponse({ success: true, data: structuredClone(document) }, 201);
      } finally {
        calls.activeUploads -= 1;
      }
    }

    const statusMatch = parsed.pathname.match(/^\/api\/v1\/knowledge\/([^/]+)$/);
    if (statusMatch) {
      if (method !== "GET") return methodNotAllowed(method, label);
      calls.statusAttempts += 1;
      const id = decodeURIComponent(statusMatch[1]);
      const remote = calls.remoteDocuments.get(id);
      if (!remote) return errorResponse({ success: false }, 404, label);
      if (options.statePath) {
        calls.stateAtStatus.push({
          id,
          relativePath: documentPaths.get(id),
          state: await readState(options.statePath),
        });
      }
      if (calls.statusAttempts <= (options.statusFailures ?? 0)) {
        return errorResponse({ success: false }, 503, label);
      }
      const status = options.statusFor
        ? options.statusFor(id, calls.statusAttempts)
        : { parse_status: "completed", enable_status: "enabled" };
      remote.parse_status = status.parse_status;
      remote.enable_status = status.enable_status;
      return jsonResponse({ success: true, data: { id, ...status } });
    }

    const chunkMatch = parsed.pathname.match(/^\/api\/v1\/chunks\/([^/]+)$/);
    if (chunkMatch) {
      if (method !== "GET") return methodNotAllowed(method, label);
      calls.chunkAttempts += 1;
      const id = decodeURIComponent(chunkMatch[1]);
      const page = Number(parsed.searchParams.get("page"));
      const pageSize = Number(parsed.searchParams.get("page_size"));
      if (pageSize !== 100) return errorResponse({ success: false }, 400, label);
      const body = options.chunksFor
        ? await options.chunksFor(id, page)
        : {
            data: [
              { id: "chunk-1", index_status: "ready" },
              { id: "chunk-2", index_status: "ready" },
            ],
            page,
            page_size: 100,
            total: 2,
          };
      if (body instanceof Response) return body;
      return jsonResponse({ success: true, ...body });
    }

    throw new Error(`unexpected fake API request: ${label}`);
  }

  return { fetchImpl, calls };
}

async function importFixture({ source, state, api, env, logs, concurrency = 2 }) {
  return runFixtureImport({
    source,
    state,
    concurrency,
    env: env ?? syntheticEnv(),
    fetchImpl: api.fetchImpl,
    sleep: async () => {},
    log: (entry) => logs.push(entry),
  });
}

test("canonical source validation has a hermetic positive fixture and rejects lookalikes", async (t) => {
  assert.equal(typeof importer.validateVerifiedSourceForTest, "function");
  const f = await fixture(t);
  const canonical = await realpath(f.source);
  assert.equal(await importer.validateVerifiedSourceForTest(f.source, f.source), canonical);
  assert.equal(await importer.validateVerifiedSourceForTest(`${f.source}/`, f.source), canonical);

  const pending = path.join(f.root, "aria-memory-vault", "knowledge", "pending");
  await mkdir(pending, { recursive: true });
  await assert.rejects(importer.validateVerifiedSourceForTest(pending, f.source), /source_rejected/);
  await assert.rejects(validateVerifiedSource(f.source), /source_rejected/);
  await assert.rejects(validateVerifiedSource(`${f.source}/../pending`), /source_rejected/);
});

test("public runImport rejects pending and lookalike roots before enumeration or authentication", async (t) => {
  const f = await fixture(t);
  const pending = path.join(f.root, "aria-memory-vault", "knowledge", "pending");
  await mkdir(pending, { recursive: true });
  await writeDocuments(pending, { "hidden.md": SYNTHETIC_CONTENT });

  for (const source of [pending, f.source]) {
    const api = createFakeApi();
    const logs = [];
    const result = await runImport({
      source,
      state: f.state,
      concurrency: 2,
      env: syntheticEnv(),
      fetchImpl: api.fetchImpl,
      sleep: async () => {},
      log: (entry) => logs.push(entry),
    });
    assert.equal(result.exitCode, 1);
    assert.equal(api.calls.sequence.length, 0);
    assert.deepEqual(logs.at(-1), { event: "error", error: "source_rejected" });
    assert.equal(await readState(f.state), null);
  }
});

test("the CLI rejects pending source with a real nonzero process exit", async (t) => {
  const f = await fixture(t);
  const script = fileURLToPath(new URL("./import-verified.mjs", import.meta.url));
  const child = spawnSync(
    process.execPath,
    [
      script,
      "--source",
      "/Users/happy/aria-memory-vault/knowledge/pending",
      "--state",
      f.state,
      "--concurrency",
      "2",
    ],
    { encoding: "utf8", env: {} },
  );

  assert.equal(child.status, 1);
  assert.match(child.stdout, /source_rejected/);
  assert.equal(await readState(f.state), null);
});

test("uploads use deterministic path order and persist provisional and final state", async (t) => {
  const f = await fixture(t);
  await writeDocuments(f.source, {
    "z.md": "z",
    "nested/b.md": "b",
    "a.md": SYNTHETIC_CONTENT,
  });
  const api = createFakeApi({ statePath: f.state });
  const logs = [];

  const result = await importFixture({ ...f, api, logs });

  assert.equal(result.exitCode, 0);
  assert.deepEqual(
    api.calls.uploads.map((upload) => upload.fileName),
    ["verified/a.md", "verified/nested/b.md", "verified/z.md"],
  );
  assert.deepEqual(api.calls.uploads[0].metadata, {
    source_path: "knowledge/verified/a.md",
    sha256: "ff18f293220ec3820de2b0f0c4057155181040e7a5a326405ac270f9efb2b359",
    sensitivity: "internal",
    verification: "verified",
  });
  assert.equal(api.calls.uploads[0].enableMultimodel, "false");
  assert.equal(api.calls.uploads[0].kbId, "kb-synthetic");

  assert.equal(api.calls.stateAtStatus.length, 3);
  for (const snapshot of api.calls.stateAtStatus) {
    const provisional = snapshot.state?.documents.find(
      (row) => row.documentId === snapshot.id,
    );
    assert.ok(provisional, "document id must be state-backed before status polling");
    assert.equal(provisional.relativePath, snapshot.relativePath);
    assert.equal(provisional.parseStatus, "pending");
    assert.equal(provisional.error, "");
  }

  const state = await readFile(f.state, "utf8");
  const parsed = JSON.parse(state);
  assert.deepEqual(
    parsed.documents.map((row) => row.relativePath),
    ["a.md", "nested/b.md", "z.md"],
  );
  assert.ok(parsed.documents.every((row) => row.parseStatus === "completed"));
  assert.ok(parsed.documents.every((row) => row.enableStatus === "enabled"));
  assert.ok(parsed.documents.every((row) => row.chunkCount === 2));
  assert.ok(parsed.documents.every((row) => row.error === ""));
  assert.ok(!state.includes(SYNTHETIC_CONTENT));
  assert.ok(!JSON.stringify(logs).includes(SYNTHETIC_PASSWORD));
  assert.ok(!JSON.stringify(logs).includes(SYNTHETIC_TOKEN));
  assert.ok(!JSON.stringify(logs).includes(SYNTHETIC_CONTENT));
});

test("the fake enforces and observes the full authenticated request sequence", async (t) => {
  const f = await fixture(t);
  await writeDocuments(f.source, { "sequence.md": "abc" });
  const api = createFakeApi();

  const result = await importFixture({ ...f, api, logs: [] });

  assert.equal(result.exitCode, 0);
  assert.deepEqual(api.calls.sequence, [
    "POST /api/v1/auth/login",
    "GET /api/v1/models/model-synthetic",
    "GET /api/v1/knowledge-bases/kb-synthetic",
    "POST /api/v1/knowledge-bases/kb-synthetic/knowledge/file",
    "GET /api/v1/knowledge/doc-1",
    "GET /api/v1/chunks/doc-1?page=1&page_size=100",
  ]);
  assert.deepEqual(api.calls.loginBodies, [{
    email: "operator@example.invalid",
    password: SYNTHETIC_PASSWORD,
  }]);
  assert.equal(api.calls.uploads[0].authorization, `Bearer ${SYNTHETIC_TOKEN}`);
  assert.ok(api.calls.requests.slice(1).every((request) => request.authorization === `Bearer ${SYNTHETIC_TOKEN}`));
});

test("missing and wrong bearer tokens fail closed on setup and status requests", async (t) => {
  for (const target of ["model", "status"]) {
    await t.test(target, async (t) => {
      const f = await fixture(t);
      await writeDocuments(f.source, { "auth.md": "abc" });
      const base = createFakeApi();
      const fetchImpl = (url, init = {}) => {
        const pathname = new URL(url).pathname;
        const strip =
          (target === "model" && pathname === "/api/v1/models/model-synthetic") ||
          (target === "status" && pathname.startsWith("/api/v1/knowledge/"));
        if (!strip) return base.fetchImpl(url, init);
        const headers = new Headers(init.headers);
        if (target === "model") headers.delete("Authorization");
        else headers.set("Authorization", "Bearer wrong-synthetic-token");
        return base.fetchImpl(url, { ...init, headers });
      };
      const logs = [];

      const result = await importFixture({ ...f, api: { fetchImpl }, logs });

      assert.equal(result.exitCode, 1);
      if (target === "model") {
        assert.deepEqual(logs.at(-1), { event: "error", error: "model_http_401" });
      } else {
        assert.equal((await readState(f.state)).documents[0].error, "status_http_401");
      }
      assert.equal(base.calls.chunkAttempts, 0);
      assert.ok(!JSON.stringify(logs).includes("synthetic-auth-body-must-not-leak"));
      if (target === "model") assert.equal(base.calls.uploadAttempts, 0);
      else assert.equal(base.calls.uploadAttempts, 1);
    });
  }
});

test("document processing never exceeds concurrency two", async (t) => {
  const f = await fixture(t);
  await writeDocuments(
    f.source,
    Object.fromEntries(Array.from({ length: 5 }, (_, index) => [`${index}.md`, `${index}`])),
  );
  const api = createFakeApi({ uploadDelayMs: 15 });

  const result = await importFixture({ ...f, api, logs: [] });

  assert.equal(result.exitCode, 0);
  assert.equal(api.calls.maxActiveUploads, 2);
  assert.equal(result.imported, 5);
});

test("paths are enumerated before auth while file contents are read lazily by workers", async (t) => {
  const f = await fixture(t);
  await writeDocuments(f.source, { "lazy.md": "before-authentication" });
  const api = createFakeApi({
    onLogin: async () => {
      await writeDocuments(f.source, {
        "lazy.md": "after-authentication",
        "late.md": "not-enumerated",
      });
    },
  });

  const result = await importFixture({ ...f, api, logs: [] });

  assert.equal(result.exitCode, 0);
  assert.equal(result.total, 1);
  assert.equal(api.calls.uploads.length, 1);
  assert.equal(api.calls.uploads[0].content, "after-authentication");
});

test("an oversized Markdown file is rejected before upload", async (t) => {
  const f = await fixture(t);
  const file = path.join(f.source, "oversized.md");
  await writeFile(file, "x");
  await truncate(file, MAX_DOCUMENT_BYTES + 1);
  const api = createFakeApi();

  const result = await importFixture({ ...f, api, logs: [] });

  assert.equal(result.exitCode, 1);
  assert.equal(result.failed, 1);
  assert.equal(api.calls.uploadAttempts, 0);
  const row = (await readState(f.state)).documents[0];
  assert.equal(row.documentId, "");
  assert.equal(row.error, "source_too_large");
});

test("matching SHA-256 state is skipped", async (t) => {
  const f = await fixture(t);
  await writeDocuments(f.source, { "same.md": "abc" });
  await writeState(f.state, [successfulRow("same.md")]);
  const api = createFakeApi({ initialDocuments: [remoteDocument()] });

  const result = await importFixture({ ...f, api, logs: [] });

  assert.equal(result.exitCode, 0);
  assert.equal(result.skipped, 1);
  assert.equal(result.imported, 0);
  assert.equal(api.calls.uploadAttempts, 0);
  assert.equal((await readState(f.state)).documents[0].documentId, "doc-existing");
});

test("changed content fails closed without replacing or duplicating the remote source", async (t) => {
  const f = await fixture(t);
  await writeDocuments(f.source, { "changed.md": "new-content" });
  await writeState(f.state, [successfulRow("changed.md")]);
  const original = remoteDocument({ relativePath: "changed.md" });
  const api = createFakeApi({ initialDocuments: [original] });

  for (let run = 1; run <= 2; run += 1) {
    const result = await importFixture({ ...f, api, logs: [] });
    assert.equal(result.exitCode, 1);
    assert.equal(result.failed, 1);
    const state = await readState(f.state);
    assert.equal(state.documents[0].sha256, ABC_SHA256);
    assert.equal(state.documents[0].documentId, "doc-existing");
    assert.equal(state.documents[0].error, "source_changed");
    assert.equal(api.calls.remoteDocuments.size, 1, `run ${run} must not create a stale duplicate`);
    assert.deepEqual(api.calls.remoteDocuments.get("doc-existing"), original);
  }
  assert.equal(api.calls.uploadAttempts, 0);
  assert.equal(api.calls.statusAttempts, 0);
});

test("same content at a different path is a duplicate alias to the stored remote document", async (t) => {
  const f = await fixture(t);
  await writeDocuments(f.source, { "copy.md": "abc" });
  const api = createFakeApi({ initialDocuments: [remoteDocument()] });

  const result = await importFixture({ ...f, api, logs: [] });

  assert.equal(result.exitCode, 0);
  assert.equal(result.duplicates, 1);
  assert.equal(result.imported, 0);
  assert.equal(api.calls.remoteDocuments.size, 1);
  const row = (await readState(f.state)).documents[0];
  assert.equal(row.documentId, "doc-existing");
  assert.equal(row.duplicate_of, "doc-existing");
  assert.equal(row.error, "");
  assert.equal(api.calls.remoteDocuments.get("doc-existing").metadata.source_path, "knowledge/verified/original.md");
});

test("concurrent same-content paths share one remote content-hash document", async (t) => {
  const f = await fixture(t);
  await writeDocuments(f.source, { "a.md": "abc", "b.md": "abc" });
  const api = createFakeApi({ uploadDelayMs: 10 });

  const result = await importFixture({ ...f, api, logs: [] });

  assert.equal(result.exitCode, 0);
  assert.equal(result.imported, 1);
  assert.equal(result.duplicates, 1);
  assert.equal(api.calls.remoteDocuments.size, 1);
  const state = await readState(f.state);
  assert.equal(state.documents[0].documentId, state.documents[1].documentId);
  assert.equal(state.documents.filter((row) => row.duplicate_of).length, 1);
});

test("a duplicate response with the wrong content MD5 fails closed", async (t) => {
  const f = await fixture(t);
  await writeDocuments(f.source, { "wrong-hash.md": "abc" });
  const api = createFakeApi({
    duplicateResponse: () => jsonResponse({
      success: false,
      code: "duplicate_file",
      data: remoteDocument({ overrides: { file_hash: "0".repeat(32) } }),
    }, 409),
  });

  const result = await importFixture({ ...f, api, logs: [] });

  assert.equal(result.exitCode, 1);
  assert.equal((await readState(f.state)).documents[0].error, "duplicate_hash_mismatch");
  assert.equal(api.calls.remoteDocuments.size, 0);
});

test("a duplicate response without metadata fails closed", async (t) => {
  const f = await fixture(t);
  await writeDocuments(f.source, { "missing-metadata.md": "abc" });
  const existing = remoteDocument();
  delete existing.metadata;
  const api = createFakeApi({
    duplicateResponse: () => jsonResponse({
      success: false,
      code: "duplicate_file",
      data: existing,
    }, 409),
  });

  const result = await importFixture({ ...f, api, logs: [] });

  assert.equal(result.exitCode, 1);
  assert.equal((await readState(f.state)).documents[0].error, "duplicate_invalid_response");
});

test("a malformed duplicate 409 response fails closed without retrying", async (t) => {
  const f = await fixture(t);
  await writeDocuments(f.source, { "malformed-duplicate.md": "abc" });
  const api = createFakeApi({
    duplicateResponse: () => new Response("{not-json", {
      status: 409,
      headers: { "Content-Type": "application/json" },
    }),
  });

  const result = await importFixture({ ...f, api, logs: [] });

  assert.equal(result.exitCode, 1);
  assert.equal(api.calls.uploadAttempts, 1);
  assert.equal((await readState(f.state)).documents[0].error, "duplicate_invalid_response");
});

test("transient upload and status failures are retried within the cap", async (t) => {
  const f = await fixture(t);
  await writeDocuments(f.source, { "retry.md": "abc" });
  const api = createFakeApi({ uploadFailures: 2, statusFailures: 1 });

  const result = await importFixture({ ...f, api, logs: [] });

  assert.equal(result.exitCode, 0);
  assert.equal(api.calls.uploadAttempts, 3);
  assert.equal(api.calls.statusAttempts, 2);
  const row = (await readState(f.state)).documents[0];
  assert.equal(row.parseStatus, "completed");
  assert.equal(row.chunkCount, 2);
});

test("persistent transient upload failure stops after three attempts and cancels every body", async (t) => {
  const f = await fixture(t);
  await writeDocuments(f.source, { "capped.md": "abc" });
  const api = createFakeApi({ uploadFailures: 99 });
  const logs = [];

  const result = await importFixture({ ...f, api, logs });

  assert.equal(result.exitCode, 1);
  assert.equal(result.failed, 1);
  assert.equal(api.calls.uploadAttempts, 3);
  assert.equal(api.calls.bodyCancels.length, 3);
  const row = (await readState(f.state)).documents[0];
  assert.equal(row.documentId, "");
  assert.equal(row.parseStatus, "not_started");
  assert.equal(row.error, "upload_http_503");
  assert.ok(!JSON.stringify(logs).includes("synthetic-server-body-must-not-leak"));
});

test("transient response-body read failures retry and cancel the failed bodies", async (t) => {
  const f = await fixture(t);
  await writeDocuments(f.source, { "body-retry.md": "abc" });
  const api = createFakeApi({ uploadBodyReadFailures: 2 });

  const result = await importFixture({ ...f, api, logs: [] });

  assert.equal(result.exitCode, 0);
  assert.equal(api.calls.uploadAttempts, 3);
  assert.equal(api.calls.bodyCancels.length, 2);
  assert.equal((await readState(f.state)).documents[0].error, "");
});

test("persistent response-body read failures stop after three attempts", async (t) => {
  const f = await fixture(t);
  await writeDocuments(f.source, { "body-cap.md": "abc" });
  const api = createFakeApi({ uploadBodyReadFailures: 99 });

  const result = await importFixture({ ...f, api, logs: [] });

  assert.equal(result.exitCode, 1);
  assert.equal(api.calls.uploadAttempts, 3);
  assert.equal(api.calls.bodyCancels.length, 3);
  assert.equal((await readState(f.state)).documents[0].error, "upload_network");
});

test("malformed JSON is terminal and is not retried", async (t) => {
  const f = await fixture(t);
  await writeDocuments(f.source, { "malformed-json.md": "abc" });
  const api = createFakeApi({
    onUpload: () => new Response("{not-json", {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }),
  });

  const result = await importFixture({ ...f, api, logs: [] });

  assert.equal(result.exitCode, 1);
  assert.equal(api.calls.uploadAttempts, 1);
  assert.equal((await readState(f.state)).documents[0].error, "upload_invalid_json");
});

test("an oversized non-chunk JSON response is rejected and cancelled before parsing", async (t) => {
  const f = await fixture(t);
  await writeDocuments(f.source, { "large-json.md": "abc" });
  const base = createFakeApi();
  let cancellations = 0;
  const fetchImpl = (url, init = {}) => {
    if (new URL(url).pathname !== "/api/v1/models/model-synthetic") {
      return base.fetchImpl(url, init);
    }
    const body = JSON.stringify({
      success: true,
      data: { id: "model-synthetic", type: "Embedding", status: "active", padding: "x".repeat(MAX_JSON_RESPONSE_BYTES) },
    });
    return trackBodyCancellation(new Response(body, {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Content-Length": String(Buffer.byteLength(body)),
      },
    }), () => { cancellations += 1; });
  };
  const logs = [];

  const result = await importFixture({ ...f, api: { fetchImpl }, logs });

  assert.equal(result.exitCode, 1);
  assert.equal(cancellations, 1);
  assert.deepEqual(logs.at(-1), { event: "error", error: "model_response_too_large" });
  assert.equal(base.calls.uploadAttempts, 0);
});

test("terminal parse failure is recorded without leaking server content and does not stop other files", async (t) => {
  const f = await fixture(t);
  await writeDocuments(f.source, { "bad.md": "bad", "good.md": "good" });
  const api = createFakeApi({
    statusFor: (id) =>
      id === "doc-1"
        ? {
            parse_status: "failed",
            enable_status: "disabled",
            error_message: "synthetic-parser-content-must-not-leak",
          }
        : { parse_status: "completed", enable_status: "enabled" },
  });
  const logs = [];

  const result = await importFixture({ ...f, api, logs });

  assert.equal(result.exitCode, 1);
  assert.equal(result.failed, 1);
  assert.equal(result.imported, 1);
  const state = await readState(f.state);
  const bad = state.documents.find((row) => row.relativePath === "bad.md");
  const good = state.documents.find((row) => row.relativePath === "good.md");
  assert.equal(bad.documentId, "doc-1");
  assert.equal(bad.parseStatus, "failed");
  assert.equal(bad.enableStatus, "disabled");
  assert.equal(bad.error, "parse_failed");
  assert.equal(good.parseStatus, "completed");
  assert.ok(!JSON.stringify({ state, logs }).includes("synthetic-parser-content-must-not-leak"));
});

test("resume of a failed remote row requires operator recovery without re-upload or count drift", async (t) => {
  const f = await fixture(t);
  await writeDocuments(f.source, { "resume-failed.md": "abc" });
  const api = createFakeApi({
    statusFor: () => ({ parse_status: "failed", enable_status: "disabled" }),
  });
  const logs = [];

  const first = await importFixture({ ...f, api, logs });
  assert.equal(first.exitCode, 1);
  assert.equal((await readState(f.state)).documents[0].error, "parse_failed");

  for (let run = 2; run <= 3; run += 1) {
    const resumed = await importFixture({ ...f, api, logs });
    assert.equal(resumed.exitCode, 1);
    assert.equal(resumed.failed, 1);
    assert.equal(api.calls.uploadAttempts, 1, `run ${run} must not upload a second row`);
    assert.equal(api.calls.statusAttempts, run, `run ${run} must poll the retained id once`);
    assert.equal(api.calls.chunkAttempts, 0);
    assert.equal(api.calls.remoteDocuments.size, 1);
    const row = (await readState(f.state)).documents[0];
    assert.equal(row.documentId, "doc-1");
    assert.equal(row.parseStatus, "failed");
    assert.equal(row.error, "operator_recovery_required");
    assert.deepEqual([...api.calls.remoteDocuments.keys()], [row.documentId]);
  }
  assert.deepEqual(logs.at(-2), {
    event: "document",
    status: "failed",
    relativePath: "resume-failed.md",
    documentId: "doc-1",
    duplicate_of: "",
    parseStatus: "failed",
    enableStatus: "disabled",
    chunkCount: 0,
    error: "operator_recovery_required",
  });
});

test("resume of a cancelled remote row polls once and never loops or re-uploads", async (t) => {
  const f = await fixture(t);
  await writeDocuments(f.source, { "resume-cancelled.md": "abc" });
  const api = createFakeApi({
    statusFor: () => ({ parse_status: "cancelled", enable_status: "disabled" }),
  });

  const first = await importFixture({ ...f, api, logs: [] });
  assert.equal(first.exitCode, 1);
  const second = await importFixture({ ...f, api, logs: [] });

  assert.equal(second.exitCode, 1);
  assert.equal(second.failed, 1);
  assert.equal(api.calls.uploadAttempts, 1);
  assert.equal(api.calls.statusAttempts, 2);
  assert.equal(api.calls.chunkAttempts, 0);
  assert.equal(api.calls.remoteDocuments.size, 1);
  const row = (await readState(f.state)).documents[0];
  assert.equal(row.documentId, "doc-1");
  assert.equal(row.parseStatus, "cancelled");
  assert.equal(row.error, "operator_recovery_required");
});

test("operator reparse completes on the same remote id without a replacement upload", async (t) => {
  const f = await fixture(t);
  await writeDocuments(f.source, { "operator-reparse.md": "abc" });
  const api = createFakeApi({
    statusFor: (_id, attempt) => attempt === 1
      ? { parse_status: "failed", enable_status: "disabled" }
      : { parse_status: "completed", enable_status: "enabled" },
  });

  const first = await importFixture({ ...f, api, logs: [] });
  assert.equal(first.exitCode, 1);
  const second = await importFixture({ ...f, api, logs: [] });

  assert.equal(second.exitCode, 0);
  assert.equal(second.imported, 1);
  assert.equal(api.calls.uploadAttempts, 1);
  assert.equal(api.calls.statusAttempts, 2);
  assert.equal(api.calls.remoteDocuments.size, 1);
  const row = (await readState(f.state)).documents[0];
  assert.equal(row.documentId, "doc-1");
  assert.equal(row.parseStatus, "completed");
  assert.equal(row.enableStatus, "enabled");
  assert.equal(row.chunkCount, 2);
  assert.equal(row.error, "");
});

test("a verified 404 after operator deletion clears the stale id and uploads one replacement", async (t) => {
  const f = await fixture(t);
  await writeDocuments(f.source, { "operator-delete.md": "abc" });
  const api = createFakeApi({
    statusFor: (id) => id === "doc-1"
      ? { parse_status: "failed", enable_status: "disabled" }
      : { parse_status: "completed", enable_status: "enabled" },
  });

  const first = await importFixture({ ...f, api, logs: [] });
  assert.equal(first.exitCode, 1);
  assert.equal((await readState(f.state)).documents[0].documentId, "doc-1");
  // The operator's asynchronous delete has completed; the fake now returns a real 404.
  api.calls.remoteDocuments.delete("doc-1");
  const secondRunStart = api.calls.sequence.length;

  const second = await importFixture({ ...f, api, logs: [] });

  assert.equal(second.exitCode, 0);
  assert.equal(second.imported, 1);
  assert.equal(api.calls.uploadAttempts, 2);
  assert.equal(api.calls.statusAttempts, 3);
  assert.equal(api.calls.remoteDocuments.size, 1);
  assert.deepEqual([...api.calls.remoteDocuments.keys()], ["doc-2"]);
  assert.deepEqual(api.calls.sequence.slice(secondRunStart, secondRunStart + 7), [
    "POST /api/v1/auth/login",
    "GET /api/v1/models/model-synthetic",
    "GET /api/v1/knowledge-bases/kb-synthetic",
    "GET /api/v1/knowledge/doc-1",
    "POST /api/v1/knowledge-bases/kb-synthetic/knowledge/file",
    "GET /api/v1/knowledge/doc-2",
    "GET /api/v1/chunks/doc-2?page=1&page_size=100",
  ]);
  const row = (await readState(f.state)).documents[0];
  assert.equal(row.documentId, "doc-2");
  assert.equal(row.duplicate_of, "");
  assert.equal(row.parseStatus, "completed");
  assert.equal(row.error, "");
});

test("a deleting remote row records operator guidance without uploading", async (t) => {
  const f = await fixture(t);
  await writeDocuments(f.source, { "deleting.md": "abc" });
  await writeState(f.state, [successfulRow("deleting.md", {
    documentId: "doc-deleting",
    parseStatus: "deleting",
    enableStatus: "disabled",
    chunkCount: 0,
    error: "parse_failed",
  })]);
  const api = createFakeApi({
    initialDocuments: [remoteDocument({
      id: "doc-deleting",
      relativePath: "deleting.md",
      parseStatus: "deleting",
      enableStatus: "disabled",
    })],
    statusFor: () => ({ parse_status: "deleting", enable_status: "disabled" }),
  });
  const logs = [];

  const result = await importFixture({ ...f, api, logs });

  assert.equal(result.exitCode, 1, JSON.stringify({ result, logs, sequence: api.calls.sequence }));
  assert.equal(result.failed, 1, JSON.stringify(logs));
  assert.equal(api.calls.uploadAttempts, 0);
  assert.equal(api.calls.statusAttempts, 1);
  assert.equal(api.calls.chunkAttempts, 0);
  assert.equal(api.calls.remoteDocuments.size, 1);
  const row = (await readState(f.state)).documents[0];
  assert.equal(row.documentId, "doc-deleting");
  assert.equal(row.parseStatus, "deleting");
  assert.equal(row.error, "operator_recovery_required");
  assert.equal(logs.find((entry) => entry.event === "document").error, "operator_recovery_required");
});

test("status timeouts and 5xx responses never authorize replacement of a retained id", async (t) => {
  for (const mode of ["timeout", "http-503"]) {
    await t.test(mode, async (t) => {
      const f = await fixture(t);
      await writeDocuments(f.source, { "unverified-absence.md": "abc" });
      await writeState(f.state, [successfulRow("unverified-absence.md", {
        documentId: "doc-failed",
        parseStatus: "failed",
        enableStatus: "disabled",
        chunkCount: 0,
        error: "parse_failed",
      })]);
      const base = createFakeApi({
        initialDocuments: [remoteDocument({
          id: "doc-failed",
          relativePath: "unverified-absence.md",
          parseStatus: "failed",
          enableStatus: "disabled",
        })],
        statusFailures: mode === "http-503" ? 99 : 0,
      });
      let statusAttempts = 0;
      const fetchImpl = (url, init = {}) => {
        if (mode === "timeout" && new URL(url).pathname === "/api/v1/knowledge/doc-failed") {
          statusAttempts += 1;
          throw new TypeError("synthetic-status-timeout");
        }
        return base.fetchImpl(url, init);
      };

      const result = await importFixture({ ...f, api: { fetchImpl }, logs: [] });

      assert.equal(result.exitCode, 1);
      assert.equal(base.calls.uploadAttempts, 0);
      assert.equal(base.calls.remoteDocuments.size, 1);
      assert.equal(mode === "timeout" ? statusAttempts : base.calls.statusAttempts, 3);
      const row = (await readState(f.state)).documents[0];
      assert.equal(row.documentId, "doc-failed");
      assert.equal(row.parseStatus, "failed");
      assert.equal(row.error, mode === "timeout" ? "status_network" : "status_http_503");
    });
  }
});

test("an otherwise successful row with an empty document id is not skipped", async (t) => {
  const f = await fixture(t);
  await writeDocuments(f.source, { "empty-id.md": "abc" });
  await writeState(f.state, [successfulRow("empty-id.md", { documentId: "" })]);

  const result = await importFixture({ ...f, api: createFakeApi(), logs: [] });

  assert.equal(result.exitCode, 0);
  assert.equal(result.skipped, 0);
  assert.equal(result.imported, 1);
  const row = (await readState(f.state)).documents[0];
  assert.equal(row.documentId, "doc-1");
  assert.equal(row.error, "");
});

test("completed disabled is an immediate document_disabled terminal result", async (t) => {
  const f = await fixture(t);
  await writeDocuments(f.source, { "disabled.md": "abc" });
  const api = createFakeApi({
    statusFor: () => ({ parse_status: "completed", enable_status: "disabled" }),
  });

  const result = await importFixture({ ...f, api, logs: [] });

  assert.equal(result.exitCode, 1);
  assert.equal(api.calls.statusAttempts, 1);
  assert.equal(api.calls.chunkAttempts, 0);
  const row = (await readState(f.state)).documents[0];
  assert.equal(row.parseStatus, "completed");
  assert.equal(row.enableStatus, "disabled");
  assert.equal(row.error, "document_disabled");
});

test("setup creates aria-verified only after id and name resolution fail", async (t) => {
  const f = await fixture(t);
  await writeDocuments(f.source, { "setup.md": "abc" });
  const api = createFakeApi({ kbMissing: true });

  const result = await importFixture({ ...f, api, logs: [] });

  assert.equal(result.exitCode, 0);
  assert.equal(api.calls.kbCreateBodies.length, 1);
  assert.deepEqual(api.calls.kbCreateBodies[0], {
    type: "document",
    embedding_model_id: "model-synthetic",
    indexing_strategy: {
      vector_enabled: true,
      keyword_enabled: true,
      wiki_enabled: false,
      graph_enabled: false,
    },
    name: "aria-verified",
    description: "Human-verified Aria knowledge",
  });
  assert.equal(api.calls.uploads[0].kbId, "kb-created");
  assert.ok(api.calls.sequence.indexOf("POST /api/v1/knowledge-bases") < api.calls.sequence.findIndex((call) => call.endsWith("/knowledge/file")));
});

test("an ambiguously failed KB create is reconciled by re-listing instead of retried", async (t) => {
  const f = await fixture(t);
  await writeDocuments(f.source, { "ambiguous-create.md": "abc" });
  const api = createFakeApi({ kbMissing: true, kbCreateCommitFailures: 1 });

  const result = await importFixture({ ...f, api, logs: [] });

  assert.equal(result.exitCode, 0);
  assert.equal(api.calls.kbCreateBodies.length, 1);
  assert.equal(api.calls.knowledgeBases.length, 1);
  assert.equal(api.calls.uploads[0].kbId, "kb-created");
  assert.deepEqual(api.calls.sequence.slice(0, 6), [
    "POST /api/v1/auth/login",
    "GET /api/v1/models/model-synthetic",
    "GET /api/v1/knowledge-bases/kb-synthetic",
    "GET /api/v1/knowledge-bases",
    "POST /api/v1/knowledge-bases",
    "GET /api/v1/knowledge-bases",
  ]);
});

test("existing KB validation rejects each indexing strategy mismatch", async (t) => {
  const cases = [
    ["vector_enabled", false],
    ["keyword_enabled", false],
    ["wiki_enabled", true],
    ["graph_enabled", true],
  ];
  for (const [flag, value] of cases) {
    await t.test(flag, async (t) => {
      const f = await fixture(t);
      await writeDocuments(f.source, { "kb.md": "abc" });
      const api = createFakeApi({ kbOverride: { indexing_strategy: { [flag]: value } } });
      const logs = [];

      const result = await importFixture({ ...f, api, logs });

      assert.equal(result.exitCode, 1);
      assert.deepEqual(logs.at(-1), { event: "error", error: "verified_kb_mismatch" });
      assert.equal(api.calls.uploadAttempts, 0);
    });
  }
});

test("chunk pages are all fetched and every chunk must be ready", async (t) => {
  const f = await fixture(t);
  await writeDocuments(f.source, { "chunks.md": "abc" });
  const api = createFakeApi({
    chunksFor: (_id, page) => {
      if (page === 1) {
        return {
          data: Array.from({ length: 100 }, (_, index) => ({
            id: `chunk-${index}`,
            index_status: "ready",
          })),
          page: 1,
          page_size: 100,
          total: 101,
        };
      }
      return {
        data: [{ id: "chunk-100", index_status: "ready" }],
        page: 2,
        page_size: 100,
        total: 101,
      };
    },
  });

  const result = await importFixture({ ...f, api, logs: [] });

  assert.equal(result.exitCode, 0);
  assert.equal(api.calls.chunkAttempts, 2);
  assert.equal((await readState(f.state)).documents[0].chunkCount, 101);
});

test("a non-ready chunk is retried, recorded as terminal, and exits nonzero", async (t) => {
  const f = await fixture(t);
  await writeDocuments(f.source, { "not-ready.md": "abc" });
  const api = createFakeApi({
    chunksFor: (_id, page) => ({
      data: [{ id: "chunk-1", index_status: "processing" }],
      page,
      page_size: 100,
      total: 1,
    }),
  });

  const result = await importFixture({ ...f, api, logs: [] });

  assert.equal(result.exitCode, 1);
  assert.equal(api.calls.chunkAttempts, 3);
  const row = (await readState(f.state)).documents[0];
  assert.equal(row.parseStatus, "completed");
  assert.equal(row.enableStatus, "enabled");
  assert.equal(row.error, "chunks_not_ready");
});

test("an oversized chunk JSON response is rejected before retention and cancelled", async (t) => {
  const f = await fixture(t);
  await writeDocuments(f.source, { "large-chunks.md": "abc" });
  const oversized = "x".repeat(MAX_CHUNK_RESPONSE_BYTES + 1);
  const api = createFakeApi({
    chunksFor: (_id, page) => {
      const body = JSON.stringify({
        success: true,
        data: [{ id: oversized, index_status: "ready" }],
        page,
        page_size: 100,
        total: 1,
      });
      return trackBodyCancellation(new Response(body, {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Content-Length": String(Buffer.byteLength(body)),
        },
      }), () => api.calls.bodyCancels.push("oversized chunks"));
    },
  });

  const result = await importFixture({ ...f, api, logs: [] });

  assert.equal(result.exitCode, 1);
  assert.equal(api.calls.chunkAttempts, 1);
  assert.equal(api.calls.bodyCancels.length, 1);
  assert.equal((await readState(f.state)).documents[0].error, "chunks_response_too_large");
});

test("a chunk total above the explicit corpus limit is rejected before pagination", async (t) => {
  const f = await fixture(t);
  await writeDocuments(f.source, { "too-many-chunks.md": "abc" });
  const api = createFakeApi({
    chunksFor: (_id, page) => ({
      data: [{ id: "chunk-1", index_status: "ready" }],
      page,
      page_size: 100,
      total: MAX_TOTAL_CHUNKS + 1,
    }),
  });

  const result = await importFixture({ ...f, api, logs: [] });

  assert.equal(result.exitCode, 1);
  assert.equal(api.calls.chunkAttempts, 1);
  assert.equal((await readState(f.state)).documents[0].error, "chunks_invalid_response");
});

test("concurrency other than two is rejected before authentication", async (t) => {
  const f = await fixture(t);
  const api = createFakeApi();
  const logs = [];

  const result = await importFixture({ ...f, api, logs, concurrency: 3 });

  assert.equal(result.exitCode, 1);
  assert.equal(api.calls.sequence.length, 0);
  assert.deepEqual(logs.at(-1), { event: "error", error: "concurrency_must_be_two" });
});

test("an incomplete matching-hash row resumes its document without re-uploading", async (t) => {
  const f = await fixture(t);
  await writeDocuments(f.source, { "resume.md": "abc" });
  await writeState(f.state, [successfulRow("resume.md", {
    documentId: "doc-resume",
    parseStatus: "processing",
    enableStatus: "disabled",
    chunkCount: 0,
  })]);
  const api = createFakeApi({
    initialDocuments: [remoteDocument({
      id: "doc-resume",
      relativePath: "resume.md",
      parseStatus: "processing",
      enableStatus: "disabled",
    })],
  });

  const result = await importFixture({ ...f, api, logs: [] });

  assert.equal(result.exitCode, 0);
  assert.equal(result.imported, 1);
  assert.equal(result.skipped, 0);
  assert.equal(api.calls.uploadAttempts, 0);
  assert.equal(api.calls.statusAttempts, 1);
  const row = (await readState(f.state)).documents[0];
  assert.equal(row.documentId, "doc-resume");
  assert.equal(row.parseStatus, "completed");
  assert.equal(row.chunkCount, 2);
});

test("persistent transient status failure stops after three attempts", async (t) => {
  const f = await fixture(t);
  await writeDocuments(f.source, { "status-cap.md": "abc" });
  const api = createFakeApi({ statusFailures: 99 });

  const result = await importFixture({ ...f, api, logs: [] });

  assert.equal(result.exitCode, 1);
  assert.equal(api.calls.uploadAttempts, 1);
  assert.equal(api.calls.statusAttempts, 3);
  assert.equal(api.calls.bodyCancels.length, 3);
  const row = (await readState(f.state)).documents[0];
  assert.equal(row.documentId, "doc-1");
  assert.equal(row.parseStatus, "pending");
  assert.equal(row.error, "status_http_503");
});

test("recursive traversal never follows a Markdown symlink", async (t) => {
  const f = await fixture(t);
  const pending = path.join(f.root, "knowledge", "pending");
  await mkdir(pending, { recursive: true });
  await writeFile(path.join(pending, "hidden.md"), SYNTHETIC_CONTENT);
  await writeDocuments(f.source, { "good.md": "abc" });
  await symlink(path.join(pending, "hidden.md"), path.join(f.source, "linked.md"));
  const api = createFakeApi();

  const result = await importFixture({ ...f, api, logs: [] });

  assert.equal(result.exitCode, 0);
  assert.equal(result.total, 1);
  assert.equal(result.imported, 1);
  assert.deepEqual(
    api.calls.uploads.map((upload) => upload.fileName),
    ["verified/good.md"],
  );
  const state = await readState(f.state);
  assert.deepEqual(state.documents.map((row) => row.relativePath), ["good.md"]);
});
