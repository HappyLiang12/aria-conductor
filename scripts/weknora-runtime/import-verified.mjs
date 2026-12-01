import { createHash, randomBytes } from "node:crypto";
import {
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const VERIFIED_SOURCE_ROOT = "/Users/happy/aria-memory-vault/knowledge/verified";
const MAX_ATTEMPTS = 3;
const RETRY_BASE_MS = 250;
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_STATUS_POLLS = 900;
const STATUS_POLL_INTERVAL_MS = 1_000;
const CHUNK_PAGE_SIZE = 100;
const MAX_TOTAL_CHUNKS = 10_000;
const MAX_DOCUMENT_BYTES = 8 * 1024 * 1024;
const MAX_JSON_RESPONSE_BYTES = 256 * 1024;
const MAX_CHUNK_RESPONSE_BYTES = 1024 * 1024;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const MD5 = /^[a-f0-9]{32}$/;
const RETRYABLE_HTTP = new Set([408, 425, 429, 500, 502, 503, 504]);
const TERMINAL_PARSE_STATUSES = new Set(["failed", "cancelled", "deleting"]);
const ACTIVE_PARSE_STATUSES = new Set(["pending", "processing", "finalizing"]);

class ImportError extends Error {
  constructor(code, details = {}) {
    super(code);
    this.name = "ImportError";
    this.code = code;
    this.status = details.status;
    this.retryable = details.retryable === true;
    this.payload = details.payload;
    this.document = details.document;
  }
}

class DocumentFailure extends ImportError {
  constructor(code, document) {
    super(code, { document });
  }
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function defaultLog(entry) {
  console.log(JSON.stringify(entry));
}

function errorCode(error, fallback = "import_failed") {
  return error instanceof ImportError ? error.code : fallback;
}

function isTransientFetchError(error) {
  return (
    error instanceof TypeError ||
    error?.name === "AbortError" ||
    error?.name === "TimeoutError"
  );
}

function requireData(payload, operation) {
  if (!payload || payload.success !== true || payload.data === undefined) {
    throw new ImportError(`${operation}_invalid_response`);
  }
  return payload.data;
}

function readEnvironment(env) {
  const required = [
    "WEKNORA_APP_URL",
    "WEKNORA_ADMIN_EMAIL",
    "WEKNORA_ADMIN_PASSWORD",
    "WEKNORA_VERIFIED_KB_ID",
    "WEKNORA_EMBEDDING_MODEL_ID",
  ];
  for (const name of required) {
    if (typeof env[name] !== "string" || env[name].length === 0) {
      throw new ImportError(`missing_env_${name}`);
    }
  }

  let appUrl;
  try {
    appUrl = new URL(env.WEKNORA_APP_URL);
  } catch {
    throw new ImportError("invalid_app_url");
  }
  if (
    !["http:", "https:"].includes(appUrl.protocol) ||
    appUrl.username ||
    appUrl.password ||
    appUrl.search ||
    appUrl.hash ||
    (appUrl.pathname !== "/" && appUrl.pathname !== "")
  ) {
    throw new ImportError("invalid_app_url");
  }
  if (!SAFE_ID.test(env.WEKNORA_VERIFIED_KB_ID)) {
    throw new ImportError("invalid_kb_id");
  }
  if (!SAFE_ID.test(env.WEKNORA_EMBEDDING_MODEL_ID)) {
    throw new ImportError("invalid_embedding_model_id");
  }

  return {
    baseUrl: appUrl.origin,
    email: env.WEKNORA_ADMIN_EMAIL,
    password: env.WEKNORA_ADMIN_PASSWORD,
    knowledgeBaseId: env.WEKNORA_VERIFIED_KB_ID,
    embeddingModelId: env.WEKNORA_EMBEDDING_MODEL_ID,
  };
}

async function cancelUnreadBody(response) {
  if (!response?.body) return;
  try {
    await response.body.cancel();
  } catch {
    // The body may already be errored or locked; cancellation is best-effort.
  }
}

async function readJsonResponse(response, operation, maxBytes) {
  const contentLength = Number(response.headers?.get?.("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await cancelUnreadBody(response);
    throw new ImportError(`${operation}_response_too_large`);
  }
  if (!response.body) throw new ImportError(`${operation}_invalid_json`);

  let reader;
  try {
    reader = response.body.getReader();
  } catch {
    await cancelUnreadBody(response);
    throw new ImportError(`${operation}_body_read_failed`);
  }

  const chunks = [];
  let total = 0;
  let released = false;
  const releaseReader = () => {
    if (released) return;
    released = true;
    try {
      reader.releaseLock();
    } catch {
      // A failed reader may already be released.
    }
  };

  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      total += result.value.byteLength;
      if (total > maxBytes) {
        throw new ImportError(`${operation}_response_too_large`);
      }
      chunks.push(result.value);
    }
  } catch (error) {
    releaseReader();
    await cancelUnreadBody(response);
    throw error;
  } finally {
    releaseReader();
  }

  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, total));
  } catch {
    throw new ImportError(`${operation}_invalid_json`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new ImportError(`${operation}_invalid_json`);
  }
}

async function requestJson({
  operation,
  url,
  token,
  method = "GET",
  body,
  fetchImpl,
  sleep,
  retry = true,
  maxResponseBytes = MAX_JSON_RESPONSE_BYTES,
}) {
  const headers = { Accept: "application/json, text/event-stream" };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined && !(body instanceof FormData)) {
    headers["Content-Type"] = "application/json";
  }

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    let response;
    try {
      response = await fetchImpl(url, {
        method,
        headers,
        body,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      const transient = isTransientFetchError(error);
      if (retry && transient && attempt < MAX_ATTEMPTS) {
        await sleep(RETRY_BASE_MS * 2 ** (attempt - 1));
        continue;
      }
      throw new ImportError(
        transient ? `${operation}_network` : `${operation}_failed`,
      );
    }

    if (response.status === 409 && operation === "upload") {
      let payload;
      try {
        payload = await readJsonResponse(response, "duplicate", maxResponseBytes);
      } catch (error) {
        const transient = isTransientFetchError(error);
        if (retry && transient && attempt < MAX_ATTEMPTS) {
          await sleep(RETRY_BASE_MS * 2 ** (attempt - 1));
          continue;
        }
        if (error instanceof ImportError) {
          if (error.code === "duplicate_invalid_json") {
            throw new ImportError("duplicate_invalid_response", { status: 409 });
          }
          throw error;
        }
        throw new ImportError(
          transient ? "duplicate_network" : "duplicate_body_read_failed",
          { status: 409 },
        );
      }
      throw new ImportError("duplicate_file", { status: 409, payload });
    }

    if (!response.ok) {
      const retryable = RETRYABLE_HTTP.has(response.status);
      await cancelUnreadBody(response);
      if (retry && retryable && attempt < MAX_ATTEMPTS) {
        await sleep(RETRY_BASE_MS * 2 ** (attempt - 1));
        continue;
      }
      throw new ImportError(`${operation}_http_${response.status}`, {
        status: response.status,
        retryable,
      });
    }

    try {
      return await readJsonResponse(response, operation, maxResponseBytes);
    } catch (error) {
      const transient = isTransientFetchError(error);
      if (retry && transient && attempt < MAX_ATTEMPTS) {
        await sleep(RETRY_BASE_MS * 2 ** (attempt - 1));
        continue;
      }
      if (error instanceof ImportError) throw error;
      throw new ImportError(
        transient ? `${operation}_network` : `${operation}_body_read_failed`,
      );
    }
  }

  throw new ImportError(`${operation}_retry_exhausted`);
}

async function login(config, fetchImpl, sleep) {
  const payload = await requestJson({
    operation: "login",
    url: `${config.baseUrl}/api/v1/auth/login`,
    method: "POST",
    body: JSON.stringify({ email: config.email, password: config.password }),
    fetchImpl,
    sleep,
  });
  if (payload?.success !== true || typeof payload.token !== "string" || !payload.token) {
    throw new ImportError("login_invalid_response");
  }
  return payload.token;
}

async function resolveEmbeddingModel(config, token, fetchImpl, sleep) {
  const payload = await requestJson({
    operation: "model",
    url: `${config.baseUrl}/api/v1/models/${encodeURIComponent(config.embeddingModelId)}`,
    token,
    fetchImpl,
    sleep,
  });
  const model = requireData(payload, "model");
  if (
    model?.id !== config.embeddingModelId ||
    model.type !== "Embedding" ||
    model.status !== "active"
  ) {
    throw new ImportError("embedding_model_not_active");
  }
  return model.id;
}

function validateKnowledgeBase(knowledgeBase, config) {
  if (
    !knowledgeBase ||
    typeof knowledgeBase.id !== "string" ||
    !knowledgeBase.id ||
    knowledgeBase.name !== "aria-verified" ||
    (knowledgeBase.type !== undefined && knowledgeBase.type !== "document") ||
    knowledgeBase.embedding_model_id !== config.embeddingModelId ||
    knowledgeBase.indexing_strategy?.vector_enabled !== true ||
    knowledgeBase.indexing_strategy?.keyword_enabled !== true ||
    knowledgeBase.indexing_strategy?.wiki_enabled !== false ||
    knowledgeBase.indexing_strategy?.graph_enabled !== false
  ) {
    throw new ImportError("verified_kb_mismatch");
  }
  return knowledgeBase.id;
}

async function listKnowledgeBases(config, token, fetchImpl, sleep) {
  const payload = await requestJson({
    operation: "kb_list",
    url: `${config.baseUrl}/api/v1/knowledge-bases`,
    token,
    fetchImpl,
    sleep,
  });
  const knowledgeBases = requireData(payload, "kb_list");
  if (!Array.isArray(knowledgeBases)) throw new ImportError("kb_list_invalid_response");
  return knowledgeBases;
}

function selectKnowledgeBaseByName(knowledgeBases, config) {
  const matches = knowledgeBases.filter((item) => item?.name === "aria-verified");
  if (matches.length > 1) throw new ImportError("verified_kb_ambiguous");
  if (matches.length === 1) return validateKnowledgeBase(matches[0], config);
  return null;
}

async function createKnowledgeBase(config, token, fetchImpl, sleep) {
  let createError;
  try {
    const payload = await requestJson({
      operation: "kb_create",
      url: `${config.baseUrl}/api/v1/knowledge-bases`,
      token,
      method: "POST",
      body: JSON.stringify({
        type: "document",
        embedding_model_id: config.embeddingModelId,
        indexing_strategy: {
          vector_enabled: true,
          keyword_enabled: true,
          wiki_enabled: false,
          graph_enabled: false,
        },
        name: "aria-verified",
        description: "Human-verified Aria knowledge",
      }),
      fetchImpl,
      sleep,
      // Creation has no idempotency key. Never blindly repeat an ambiguous POST.
      retry: false,
    });
    return validateKnowledgeBase(requireData(payload, "kb_create"), config);
  } catch (error) {
    createError = error;
  }

  let knowledgeBases;
  try {
    knowledgeBases = await listKnowledgeBases(config, token, fetchImpl, sleep);
  } catch {
    throw createError;
  }
  const reconciled = selectKnowledgeBaseByName(knowledgeBases, config);
  if (reconciled) return reconciled;
  throw createError;
}

async function resolveKnowledgeBase(config, token, fetchImpl, sleep) {
  try {
    const payload = await requestJson({
      operation: "kb_get",
      url: `${config.baseUrl}/api/v1/knowledge-bases/${encodeURIComponent(config.knowledgeBaseId)}`,
      token,
      fetchImpl,
      sleep,
    });
    return validateKnowledgeBase(requireData(payload, "kb_get"), config);
  } catch (error) {
    if (!(error instanceof ImportError) || error.status !== 404) throw error;
  }

  const knowledgeBases = await listKnowledgeBases(config, token, fetchImpl, sleep);
  const existing = selectKnowledgeBaseByName(knowledgeBases, config);
  return existing ?? createKnowledgeBase(config, token, fetchImpl, sleep);
}

async function setup(config, fetchImpl, sleep) {
  const token = await login(config, fetchImpl, sleep);
  const embeddingModelId = await resolveEmbeddingModel(config, token, fetchImpl, sleep);
  const knowledgeBaseId = await resolveKnowledgeBase(config, token, fetchImpl, sleep);
  return { token, embeddingModelId, knowledgeBaseId };
}

async function validateSourceAtRoot(source, verifiedRoot) {
  if (typeof source !== "string" || path.resolve(source) !== path.resolve(verifiedRoot)) {
    throw new ImportError("source_rejected");
  }
  let canonicalRoot;
  let canonicalSource;
  try {
    canonicalRoot = await realpath(verifiedRoot);
    canonicalSource = await realpath(source);
  } catch {
    throw new ImportError("source_unavailable");
  }
  if (canonicalSource !== canonicalRoot || !(await stat(canonicalSource)).isDirectory()) {
    throw new ImportError("source_rejected");
  }
  return canonicalSource;
}

export async function validateVerifiedSource(source) {
  return validateSourceAtRoot(source, VERIFIED_SOURCE_ROOT);
}

// Test-only dependency injection for hermetic canonical-path fixtures. Production
// callers use validateVerifiedSource/runImport, neither of which accepts a root override.
export async function validateVerifiedSourceForTest(source, verifiedRoot) {
  return validateSourceAtRoot(source, verifiedRoot);
}

async function enumerateDocuments(source) {
  const documents = [];
  async function walk(relativeDirectory) {
    const directory = path.join(source, relativeDirectory);
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      throw new ImportError("source_read_failed");
    }
    for (const entry of entries) {
      const relativePath = relativeDirectory
        ? `${relativeDirectory}/${entry.name}`
        : entry.name;
      if (entry.isDirectory()) {
        await walk(relativePath);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
        // Keep enumeration path-only. Workers read and hash at most two files.
        documents.push({ relativePath });
      }
    }
  }
  await walk("");
  documents.sort((left, right) =>
    left.relativePath < right.relativePath ? -1 : left.relativePath > right.relativePath ? 1 : 0,
  );
  return documents;
}

async function readDocument(source, descriptor) {
  const filePath = path.join(source, descriptor.relativePath);
  let handle;
  try {
    const before = await lstat(filePath);
    if (!before.isFile()) throw new ImportError("source_read_failed");
    handle = await open(filePath, "r");
    const info = await handle.stat();
    if (
      !info.isFile() ||
      info.dev !== before.dev ||
      info.ino !== before.ino ||
      !Number.isSafeInteger(info.size) ||
      info.size < 0
    ) {
      throw new ImportError("source_changed_during_read");
    }
    if (info.size > MAX_DOCUMENT_BYTES) throw new ImportError("source_too_large");

    const bytes = Buffer.allocUnsafe(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      const result = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (result.bytesRead === 0) throw new ImportError("source_changed_during_read");
      offset += result.bytesRead;
    }
    const extra = Buffer.allocUnsafe(1);
    const extraRead = await handle.read(extra, 0, 1, bytes.length);
    if (extraRead.bytesRead !== 0) throw new ImportError("source_changed_during_read");
    const after = await handle.stat();
    if (
      after.size !== info.size ||
      after.mtimeMs !== info.mtimeMs ||
      after.ctimeMs !== info.ctimeMs
    ) {
      throw new ImportError("source_changed_during_read");
    }

    return {
      ...descriptor,
      bytes,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      md5: createHash("md5").update(bytes).digest("hex"),
    };
  } catch (error) {
    if (error instanceof ImportError) throw error;
    throw new ImportError("source_read_failed");
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

function validateStateRow(row) {
  const unreadFailure =
    row?.sha256 === "" &&
    row.documentId === "" &&
    row.parseStatus === "not_started" &&
    row.error !== "";
  if (
    !row ||
    typeof row.relativePath !== "string" ||
    !row.relativePath ||
    path.isAbsolute(row.relativePath) ||
    row.relativePath.split("/").some((part) => part === ".." || part === "") ||
    typeof row.sha256 !== "string" ||
    (!SHA256.test(row.sha256) && !unreadFailure) ||
    typeof row.documentId !== "string" ||
    (row.duplicate_of !== undefined && typeof row.duplicate_of !== "string") ||
    (typeof row.duplicate_of === "string" && row.duplicate_of !== "" && !row.documentId) ||
    typeof row.parseStatus !== "string" ||
    typeof row.enableStatus !== "string" ||
    !Number.isInteger(row.chunkCount) ||
    row.chunkCount < 0 ||
    typeof row.error !== "string"
  ) {
    throw new ImportError("invalid_state");
  }
}

class StateStore {
  constructor(statePath, rows) {
    this.statePath = statePath;
    this.rows = rows;
    this.writeQueue = Promise.resolve();
  }

  static async open(statePath) {
    if (typeof statePath !== "string" || !statePath) throw new ImportError("invalid_state_path");
    let raw;
    try {
      raw = await readFile(statePath, "utf8");
    } catch (error) {
      if (error?.code === "ENOENT") return new StateStore(statePath, new Map());
      throw new ImportError("state_read_failed");
    }

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new ImportError("invalid_state");
    }
    if (parsed?.version !== 1 || !Array.isArray(parsed.documents)) {
      throw new ImportError("invalid_state");
    }
    const rows = new Map();
    for (const row of parsed.documents) {
      validateStateRow(row);
      if (rows.has(row.relativePath)) throw new ImportError("invalid_state");
      rows.set(row.relativePath, { ...row });
    }
    return new StateStore(statePath, rows);
  }

  get(relativePath) {
    return this.rows.get(relativePath);
  }

  async commit(row) {
    validateStateRow(row);
    this.rows.set(row.relativePath, { ...row });
    const pending = this.writeQueue.then(() => this.write());
    this.writeQueue = pending.catch(() => {});
    await pending;
  }

  async write() {
    const documents = [...this.rows.values()].sort((left, right) =>
      left.relativePath < right.relativePath ? -1 : left.relativePath > right.relativePath ? 1 : 0,
    );
    const serialized = `${JSON.stringify({ version: 1, documents }, null, 2)}\n`;
    const directory = path.dirname(this.statePath);
    const temporaryPath = `${this.statePath}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`;
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await writeFile(temporaryPath, serialized, { flag: "wx", mode: 0o600 });
      await rename(temporaryPath, this.statePath);
    } catch {
      throw new ImportError("state_write_failed");
    } finally {
      await rm(temporaryPath, { force: true }).catch(() => {});
    }
  }
}

function isSuccessful(row) {
  return (
    typeof row?.sha256 === "string" &&
    SHA256.test(row.sha256) &&
    typeof row.documentId === "string" &&
    row.documentId.trim().length > 0 &&
    row.parseStatus === "completed" &&
    row.enableStatus === "enabled" &&
    row.chunkCount > 0 &&
    row.error === ""
  );
}

function documentMetadata(document) {
  return {
    source_path: `knowledge/verified/${document.relativePath}`,
    sha256: document.sha256,
    sensitivity: "internal",
    verification: "verified",
  };
}

function uploadStatuses(document) {
  const parseStatus = document?.parse_status ?? "pending";
  const enableStatus = document?.enable_status ?? "disabled";
  if (typeof parseStatus !== "string" || typeof enableStatus !== "string") {
    throw new ImportError("upload_invalid_response");
  }
  return { parseStatus, enableStatus };
}

async function uploadDocument(document, knowledgeBaseId, token, config, fetchImpl, sleep) {
  const form = new FormData();
  form.append(
    "file",
    new Blob([document.bytes], { type: "text/markdown" }),
    document.relativePath,
  );
  form.append("fileName", `verified/${document.relativePath}`);
  form.append("metadata", JSON.stringify(documentMetadata(document)));
  form.append("enable_multimodel", "false");

  let payload;
  try {
    payload = await requestJson({
      operation: "upload",
      url: `${config.baseUrl}/api/v1/knowledge-bases/${encodeURIComponent(knowledgeBaseId)}/knowledge/file`,
      token,
      method: "POST",
      body: form,
      fetchImpl,
      sleep,
    });
  } catch (error) {
    if (!(error instanceof ImportError) || error.code !== "duplicate_file") throw error;
    payload = error.payload;
    const existing = payload?.data;
    if (
      payload?.success !== false ||
      payload?.code !== "duplicate_file" ||
      typeof existing?.id !== "string" ||
      !existing.id ||
      !existing.metadata ||
      typeof existing.metadata.source_path !== "string" ||
      !existing.metadata.source_path ||
      typeof existing.file_hash !== "string" ||
      !MD5.test(existing.file_hash)
    ) {
      throw new ImportError("duplicate_invalid_response");
    }
    if (
      existing.file_hash !== document.md5 ||
      existing.metadata.sha256 !== document.sha256
    ) {
      throw new ImportError("duplicate_hash_mismatch");
    }
    return {
      documentId: existing.id,
      duplicate_of: existing.id,
      ...uploadStatuses(existing),
    };
  }

  const uploaded = requireData(payload, "upload");
  if (
    typeof uploaded?.id !== "string" ||
    !uploaded.id ||
    uploaded.metadata?.sha256 !== document.sha256 ||
    uploaded.file_hash !== document.md5
  ) {
    throw new ImportError("upload_hash_mismatch");
  }
  return {
    documentId: uploaded.id,
    duplicate_of: "",
    ...uploadStatuses(uploaded),
  };
}

async function pollDocument(documentId, token, config, fetchImpl, sleep) {
  let last = { parseStatus: "pending", enableStatus: "disabled" };
  for (let poll = 1; poll <= MAX_STATUS_POLLS; poll += 1) {
    const payload = await requestJson({
      operation: "status",
      url: `${config.baseUrl}/api/v1/knowledge/${encodeURIComponent(documentId)}`,
      token,
      fetchImpl,
      sleep,
    });
    const document = requireData(payload, "status");
    if (typeof document?.parse_status !== "string" || typeof document?.enable_status !== "string") {
      throw new ImportError("status_invalid_response");
    }
    last = {
      parseStatus: document.parse_status,
      enableStatus: document.enable_status,
    };
    if (TERMINAL_PARSE_STATUSES.has(last.parseStatus)) {
      throw new DocumentFailure("parse_failed", last);
    }
    if (last.parseStatus === "completed") {
      if (last.enableStatus === "enabled") return last;
      if (last.enableStatus === "disabled") {
        throw new DocumentFailure("document_disabled", last);
      }
      throw new ImportError("status_invalid_response");
    }
    if (!ACTIVE_PARSE_STATUSES.has(last.parseStatus)) {
      throw new ImportError("status_invalid_response");
    }
    if (poll < MAX_STATUS_POLLS) await sleep(STATUS_POLL_INTERVAL_MS);
  }
  throw new DocumentFailure("poll_timeout", last);
}

async function fetchChunkPage(documentId, page, token, config, fetchImpl, sleep) {
  const payload = await requestJson({
    operation: "chunks",
    url: `${config.baseUrl}/api/v1/chunks/${encodeURIComponent(documentId)}?page=${page}&page_size=${CHUNK_PAGE_SIZE}`,
    token,
    fetchImpl,
    sleep,
    maxResponseBytes: MAX_CHUNK_RESPONSE_BYTES,
  });
  if (
    !Array.isArray(payload?.data) ||
    !Number.isInteger(payload.total) ||
    payload.total < 0 ||
    payload.total > MAX_TOTAL_CHUNKS ||
    payload.page !== page ||
    payload.page_size !== CHUNK_PAGE_SIZE ||
    payload.data.length > CHUNK_PAGE_SIZE
  ) {
    throw new ImportError("chunks_invalid_response");
  }
  return payload;
}

async function fetchReadyChunks(documentId, token, config, fetchImpl, sleep) {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      let total = null;
      let page = 1;
      const seen = new Set();
      while (total === null || seen.size < total) {
        if (page > Math.ceil(MAX_TOTAL_CHUNKS / CHUNK_PAGE_SIZE)) {
          throw new ImportError("chunks_invalid_response");
        }
        const payload = await fetchChunkPage(documentId, page, token, config, fetchImpl, sleep);
        if (total !== null && payload.total !== total) {
          throw new ImportError("chunks_not_ready", { retryable: true });
        }
        total = payload.total;
        if (total === 0 || payload.data.length === 0) {
          throw new ImportError("chunks_not_ready", { retryable: true });
        }
        for (const chunk of payload.data) {
          if (
            typeof chunk?.id !== "string" ||
            !chunk.id ||
            seen.has(chunk.id) ||
            chunk.index_status !== "ready" ||
            seen.size >= MAX_TOTAL_CHUNKS
          ) {
            throw new ImportError("chunks_not_ready", { retryable: true });
          }
          seen.add(chunk.id);
        }
        if (seen.size > total) throw new ImportError("chunks_invalid_response");
        page += 1;
      }
      return total;
    } catch (error) {
      if (
        error instanceof ImportError &&
        error.code === "chunks_not_ready" &&
        attempt < MAX_ATTEMPTS
      ) {
        await sleep(RETRY_BASE_MS * 2 ** (attempt - 1));
        continue;
      }
      throw error;
    }
  }
  throw new ImportError("chunks_not_ready");
}

function releaseBuffer(bytes) {
  if (Buffer.isBuffer(bytes)) bytes.fill(0);
}

async function processDocument({
  document,
  previous,
  store,
  knowledgeBaseId,
  token,
  config,
  fetchImpl,
  sleep,
  onReady,
}) {
  let readyReleased = false;
  const releaseReady = () => {
    if (readyReleased) return;
    readyReleased = true;
    onReady?.();
  };
  let row = previous
    ? { ...previous, error: "" }
    : {
        relativePath: document.relativePath,
        sha256: "",
        documentId: "",
        duplicate_of: "",
        parseStatus: "not_started",
        enableStatus: "unknown",
        chunkCount: 0,
        error: "",
      };
  let bytes = null;

  try {
    const loaded = await readDocument(document.source, document);
    bytes = loaded.bytes;

    if (previous?.documentId && previous.sha256 !== loaded.sha256) {
      row = { ...previous, error: "source_changed" };
      await store.commit(row);
      return { row, outcome: "failed" };
    }

    if (previous?.sha256 === loaded.sha256 && isSuccessful(previous)) {
      releaseBuffer(bytes);
      bytes = null;
      loaded.bytes = undefined;
      row = { ...previous, duplicate_of: previous.duplicate_of ?? "", error: "" };
      return { row, outcome: row.duplicate_of ? "duplicate" : "skipped" };
    }

    if (previous?.sha256 === loaded.sha256) {
      row = { ...previous, duplicate_of: previous.duplicate_of ?? "", error: "" };
    } else {
      row = {
        relativePath: document.relativePath,
        sha256: loaded.sha256,
        documentId: "",
        duplicate_of: "",
        parseStatus: "not_started",
        enableStatus: "unknown",
        chunkCount: 0,
        error: "",
      };
    }

    if (!row.documentId) {
      row = {
        relativePath: row.relativePath,
        sha256: row.sha256,
        documentId: "",
        duplicate_of: "",
        parseStatus: "not_started",
        enableStatus: "unknown",
        chunkCount: 0,
        error: "",
      };
      await store.commit(row);
      // Release the next sorted path only after this row is prepared. The upload
      // below starts synchronously before the released worker can continue.
      releaseReady();
      let uploaded;
      try {
        uploaded = await uploadDocument(
          { ...loaded, bytes },
          knowledgeBaseId,
          token,
          config,
          fetchImpl,
          sleep,
        );
      } finally {
        releaseBuffer(bytes);
        bytes = null;
        loaded.bytes = undefined;
      }
      row = { ...row, ...uploaded, error: "" };
      await store.commit(row);
    } else {
      // A retained remote identity is always polled, including failed, cancelled,
      // and deleting rows. The importer never deletes or blindly replaces it.
      releaseBuffer(bytes);
      bytes = null;
      loaded.bytes = undefined;
      releaseReady();
    }

    let completed;
    let pollError;
    try {
      completed = await pollDocument(row.documentId, token, config, fetchImpl, sleep);
    } catch (error) {
      pollError = error;
    }

    if (pollError) {
      const retainedIdMissing =
        previous?.documentId &&
        row.documentId === previous.documentId &&
        pollError instanceof ImportError &&
        pollError.code === "status_http_404" &&
        pollError.status === 404;
      if (!retainedIdMissing) throw pollError;

      // Only an authenticated status 404 proves operator deletion. Re-read the
      // immutable source before clearing the stale identity or uploading again.
      const replacement = await readDocument(document.source, document);
      bytes = replacement.bytes;
      if (replacement.sha256 !== row.sha256) {
        row = { ...previous, error: "source_changed" };
        await store.commit(row);
        return { row, outcome: "failed" };
      }
      row = {
        relativePath: row.relativePath,
        sha256: row.sha256,
        documentId: "",
        duplicate_of: "",
        parseStatus: "not_started",
        enableStatus: "unknown",
        chunkCount: 0,
        error: "",
      };
      await store.commit(row);
      let uploaded;
      try {
        uploaded = await uploadDocument(
          { ...replacement, bytes },
          knowledgeBaseId,
          token,
          config,
          fetchImpl,
          sleep,
        );
      } finally {
        releaseBuffer(bytes);
        bytes = null;
        replacement.bytes = undefined;
      }
      row = { ...row, ...uploaded, error: "" };
      await store.commit(row);
      completed = await pollDocument(row.documentId, token, config, fetchImpl, sleep);
    }

    row = { ...row, ...completed, error: "" };
    row.chunkCount = await fetchReadyChunks(row.documentId, token, config, fetchImpl, sleep);
    await store.commit(row);
    return { row, outcome: row.duplicate_of ? "duplicate" : "imported" };
  } catch (error) {
    const operatorRecoveryRequired = Boolean(
      previous?.documentId &&
      row.documentId === previous.documentId &&
      TERMINAL_PARSE_STATUSES.has(previous.parseStatus) &&
      error instanceof DocumentFailure &&
      TERMINAL_PARSE_STATUSES.has(error.document?.parseStatus),
    );
    row = {
      ...row,
      ...(error instanceof DocumentFailure ? error.document : {}),
      error: operatorRecoveryRequired ? "operator_recovery_required" : errorCode(error),
    };
    await store.commit(row);
    return { row, outcome: "failed" };
  } finally {
    releaseReady();
    releaseBuffer(bytes);
  }
}

function createSummary() {
  return {
    exitCode: 1,
    total: 0,
    imported: 0,
    skipped: 0,
    duplicates: 0,
    failed: 0,
    chunkCount: 0,
  };
}

async function executeImport({
  source,
  state,
  concurrency = 2,
  env = process.env,
  fetchImpl = globalThis.fetch,
  sleep = defaultSleep,
  log = defaultLog,
} = {}) {
  const summary = createSummary();
  try {
    if (concurrency !== 2) {
      log({ event: "error", error: "concurrency_must_be_two" });
      return summary;
    }

    const config = readEnvironment(env);
    const documents = await enumerateDocuments(source);
    for (const document of documents) document.source = source;
    summary.total = documents.length;
    const store = await StateStore.open(state);
    const { token, embeddingModelId, knowledgeBaseId } = await setup(config, fetchImpl, sleep);
    log({
      event: "setup",
      status: "ready",
      documentCount: documents.length,
      knowledgeBaseId,
      embeddingModelId,
    });

    let cursor = 0;
    let previousReady = Promise.resolve();
    async function worker() {
      while (cursor < documents.length) {
        const document = documents[cursor];
        cursor += 1;
        let markReady;
        const ready = new Promise((resolve) => { markReady = resolve; });
        const priorReady = previousReady;
        previousReady = ready;
        await priorReady;
        const previous = store.get(document.relativePath);
        const result = await processDocument({
          document,
          previous,
          store,
          knowledgeBaseId,
          token,
          config,
          fetchImpl,
          sleep,
          onReady: markReady,
        });
        if (result.outcome === "imported") {
          summary.imported += 1;
          summary.chunkCount += result.row.chunkCount;
        } else if (result.outcome === "duplicate") {
          summary.duplicates += 1;
          summary.chunkCount += result.row.chunkCount;
        } else if (result.outcome === "skipped") {
          summary.skipped += 1;
          summary.chunkCount += result.row.chunkCount;
        } else {
          summary.failed += 1;
          summary.chunkCount += result.row.chunkCount;
        }
        log({
          event: "document",
          status: result.outcome,
          relativePath: result.row.relativePath,
          documentId: result.row.documentId,
          duplicate_of: result.row.duplicate_of ?? "",
          parseStatus: result.row.parseStatus,
          enableStatus: result.row.enableStatus,
          chunkCount: result.row.chunkCount,
          error: result.row.error,
        });
      }
    }

    await Promise.all([worker(), worker()]);
    if (documents.length === 0) await store.write();
    summary.exitCode = summary.failed === 0 ? 0 : 1;
    log({
      event: "summary",
      status: summary.exitCode === 0 ? "completed" : "failed",
      total: summary.total,
      imported: summary.imported,
      skipped: summary.skipped,
      duplicates: summary.duplicates,
      failed: summary.failed,
      chunkCount: summary.chunkCount,
    });
    return summary;
  } catch (error) {
    log({ event: "error", error: errorCode(error) });
    return summary;
  }
}

export async function runImport(options = {}) {
  const summary = createSummary();
  let source;
  try {
    source = await validateVerifiedSource(options.source);
  } catch (error) {
    (options.log ?? defaultLog)({ event: "error", error: errorCode(error) });
    return summary;
  }
  return executeImport({ ...options, source });
}

// Explicitly test-only: synthetic filesystem fixtures must not weaken runImport's
// canonical verified-source boundary. Do not use this entry point for live imports.
export async function runImportUncheckedForTest(options = {}) {
  return executeImport(options);
}

function parseArgs(argv) {
  const values = {};
  const allowed = new Set(["--source", "--state", "--concurrency"]);
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (!allowed.has(argument)) throw new ImportError("invalid_arguments");
    if (Object.hasOwn(values, argument)) throw new ImportError("invalid_arguments");
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) throw new ImportError("invalid_arguments");
    values[argument] = value;
    index += 1;
  }
  if (!values["--source"] || !values["--state"]) throw new ImportError("invalid_arguments");
  return {
    source: values["--source"],
    state: values["--state"],
    concurrency: values["--concurrency"] === undefined ? 2 : Number(values["--concurrency"]),
  };
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    defaultLog({ event: "error", error: errorCode(error, "invalid_arguments") });
    return 1;
  }
  return (await runImport({ ...options, env })).exitCode;
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  main().then((exitCode) => {
    process.exitCode = exitCode;
  });
}
