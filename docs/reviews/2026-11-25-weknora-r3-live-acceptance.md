# WeKnora R3 live acceptance (planner retrieval + gated ask + Aria combined answer)

Date: 2026-12-01. Worktree: `/Users/happy/Documents/project/aria-conductor-retrieval`.
Operator-authorized live run against the local, disposable dataload sidecar and an isolated
Aria backend on port 18080. No commit, no push. Main checkout, main Aria 8080 and
`aria-opensandbox` were not started, stopped or reconfigured by this task.

The 570-document corpus was already loaded and verified before this task; it was not
reimported. Sections below embed the exact commands and the output captured from them.
No token, bearer, bearer hash, question beyond the acceptance questions quoted as facts, raw
answer beyond the acceptance answer lines quoted as facts, or document content is reproduced;
secrets lived only in mode-0600 files outside the repository.

**Final fix wave (same day, after this run).** The independent live-evidence review raised
report/evidence corrections, applied below and marked `Correction (final fix wave …)`. Two
sections were added in that wave: `F5 evidence` (the pinned ask agent's verified-only
configuration, read read-only from the WeKnora database) and `Post-fix probe` (the single ask
that was issued against the fixed build after this acceptance run — it ended degraded and is
**not** an acceptance rerun). No acceptance criterion below was rerun after the fix wave: every
PASS verdict is the verdict of the run described here, and every post-fix behavior that was not
observed live is listed as NOT VERIFIED.

## Environment and provisioning (documented live-test changes)

Starting state observed read-only (same probes at the end of the run):

```
$ podman ps --format '{{.Names}}\t{{.Status}}'
aria-qmd	Up 5 minutes	127.0.0.1:8181->8181/tcp
aria-weknora-dataload-redis	Up 5 minutes	6379/tcp
aria-weknora-dataload-postgres	Up 5 minutes (healthy)	5432/tcp
aria-weknora-dataload-ollama	Up 5 minutes	127.0.0.1:18434->11434/tcp
aria-weknora-dataload-docreader	Up 5 minutes (healthy)	50051/tcp
aria-weknora-dataload-app	Up 5 minutes (healthy)	127.0.0.1:18088->8080/tcp
aria-weknora-dataload-frontend	Up 5 minutes	127.0.0.1:18089->80/tcp
$ curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:18088/health   # 200
$ curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8181/health    # 200
```

Three provisioning changes were made, exactly the ones allowed by the task:

1. **MCP endpoint token rotated** (`mcp_endpoints` id `e03db760-7b0f-43f6-a568-24cbfc963a2b`).
   A token was generated into a 0600 file outside the repository, its SHA-256 written to
   `token_hash` and the first 8 characters to `token_hint`:

   ```
   $ openssl rand -hex 24 | tr -d '\n' > <0600 file>; chmod 600 <0600 file>
   $ HASH=$(shasum -a 256 <0600 file> | cut -d' ' -f1); HINT=$(cut -c1-8 <0600 file)
   $ podman exec aria-weknora-dataload-postgres psql -U postgres -d WeKnora \
       -c "update mcp_endpoints set token_hash='$HASH', token_hint='$HINT', updated_at=now() \
           where id='e03db760-7b0f-43f6-a568-24cbfc963a2b';"
   UPDATE 1
   ```

   Finding: the first token shape tried (`openssl rand -hex 24`, 48 hex chars) was rejected
   by `initialize` with `401 {"error":"unauthorized: invalid token"}`. Re-rotating to the
   shape the endpoint itself issues (`mcp_` + 40 hex = 44 characters, checked with
   `wc -c < <0600 file>`) and hashing the exact string (SHA-256, stored as 64 hex) returned
   `200`. The row also survived the app-container restart later (post-restart search returned
   `200`).

   **Blast radius of the rotation (recorded):** the update overwrote the endpoint's only token
   hash, so whatever token the endpoint previously issued is now permanently invalid for every
   consumer — there is no rollback and no second credential. That is safe here only because
   `e03db760...` serves this disposable dataload sidecar and this task is its only consumer; on a
   shared endpoint the rotation would have to be coordinated with the other consumers first.

2. **Pinned KnowledgeQA model row rebound in place** (id `8e001e61-8050-49eb-b496-8dde581f0abf`,
   the id the pinned agent points at), because the original Qwen endpoint on host port 18090
   is down. This is a test-environment substitution, not a mock: the ask answers came from a
   real local OpenAI-compatible model.

   ```
   UPDATE models
   SET name='inkling-2-mini:latest', display_name='inkling-2-mini',
       description='Live R3 acceptance substitution: host Ollama OpenAI-compatible endpoint (original Qwen 18090 down)',
       parameters = parameters || '{"base_url":"http://192.168.127.254:11434/v1"}'::jsonb,
       updated_at=now()
   WHERE id='8e001e61-8050-49eb-b496-8dde581f0abf';
   UPDATE 1
   $ ... select id,name,display_name,parameters->>'base_url',parameters->'spec'->>'api',parameters->>'provider'
   8e001e61-8050-49eb-b496-8dde581f0abf | inkling-2-mini:latest | inkling-2-mini | http://192.168.127.254:11434/v1 | openai-completions | generic
   ```

   The reachability pre-check from inside the app container succeeded:

   ```
   $ podman exec aria-weknora-dataload-app sh -c 'curl -s http://192.168.127.254:11434/v1/models'
   {"object":"list","data":[{"id":"inkling-2-mini:latest","object":"model", ...}]}
   ```

   The served model is recorded by the sidecar itself:

   ```
   [LLM Request] endpoint=http://192.168.127.254:11434/v1/chat/completions, model=inkling-2-mini:latest, stream=true
   ```

3. **Operator bearer generated** for the isolated backend (0600 file, passed as
   `ARIA_OPERATOR_BEARER_TOKEN`), used for the REST approval decisions and the operator MCP
   session. No other service state was changed; KB contents, agent pins, endpoint scope and
   the docs corpus were not modified.

## Step 1: build and start the isolated Aria backend

```
$ cd /Users/happy/Documents/project/aria-conductor-retrieval/agent-control-tower
$ mvn -pl act-app -am clean package -DskipTests
...
[INFO] BUILD SUCCESS
[INFO] Total time:  14.334 s
$ ls -lh act-app/target/act-app-0.1.0-SNAPSHOT.jar
... 91M ... act-app-0.1.0-SNAPSHOT.jar
```

The jar was started from a run directory outside the worktree (so the H2 file DB and run
roots are isolated), with:

```
SPRING_PROFILES_ACTIVE=h2
ARIA_OPERATOR_BEARER_TOKEN=<0600 file>
ARIA_MCP_AUTH_MODE=actor            ARIA_MCP_PORT=18080
ARIA_MEMORY_QMD_ENABLED=true        ARIA_MEMORY_QMD_URL=http://127.0.0.1:8181
ARIA_MEMORY_QMD_PROJECT=aria-conductor
ARIA_MEMORY_QMD_VAULT_DIR=$HOME/aria-memory-vault
ARIA_KNOWLEDGE_QMD_ENABLED=true     (same URL/project/vault)
ARIA_KNOWLEDGE_WEKNORA_ENABLED=true
ARIA_KNOWLEDGE_WEKNORA_URL=http://127.0.0.1:18088/mcp/e03db760-7b0f-43f6-a568-24cbfc963a2b
ARIA_KNOWLEDGE_WEKNORA_TOKEN=<0600 file>
ARIA_KNOWLEDGE_WEKNORA_ASK_AGENT_ID=02836ea3-4dcf-4a07-b9b6-9927edd87e4d
ARIA_KNOWLEDGE_WEKNORA_ASK_MODEL_ID=8e001e61-8050-49eb-b496-8dde581f0abf
ARIA_KNOWLEDGE_WEKNORA_ASK_VERIFIED_KB_ID=cff50f92-a11e-4c6d-80ae-b72e9db94a95
ARIA_KNOWLEDGE_WEKNORA_ASK_SESSION_TTL_SECONDS=900
ARIA_KNOWLEDGE_WEKNORA_ASK_RATE_LIMIT_PER_MINUTE=6
ARIA_KNOWLEDGE_WEKNORA_ASK_APPROVAL_REQUIRED=true
ARIA_KNOWLEDGE_WEKNORA_ASK_APPROVAL_TIMEOUT_SECONDS=300
LLM_API_KEY=ollama  LLM_BASE_URL=http://127.0.0.1:11434/v1  LLM_MODEL=inkling-2-mini:latest
ARIA_WORKSPACES_RUNTIME_ROOT=<isolated dir>  ARIA_WORKSPACES_RESULT_ROOT=<isolated dir>
java -jar act-app-0.1.0-SNAPSHOT.jar --server.port=18080
```

Health, the served Aria provider, and the Aria row runtime:

```
$ curl -s http://127.0.0.1:18080/actuator/health
{"status":"UP"}
$ curl -s -H "Authorization: Bearer $OP" http://127.0.0.1:18080/api/v1/llm-providers
[{"name": "Custom", "type": "OPENAI", "baseUrl": "http://127.0.0.1:11434/v1", "defaultModel": "inkling-2-mini:latest", "active": true}]
$ curl -s -H "Authorization: Bearer $OP" http://127.0.0.1:18080/api/v1/agents
Aria 00000000-0000-0000-0000-000000000001  adkProvider=opencode executionMode=None
$ curl -s -X PUT -H "Authorization: Bearer $OP" -H "Content-Type: application/json" \
    http://127.0.0.1:18080/api/v1/agents/runtime -d '{"adkProvider":"opencode","executionMode":"HOST"}'
{"runtime":{"executionMode":"HOST","adkProvider":"opencode"},"updated":4}
$ curl -s -H "Authorization: Bearer $OP" http://127.0.0.1:18080/api/v1/agents/00000000-0000-0000-0000-000000000001
{'id': '00000000-...-0001', 'name': 'Aria', 'adkProvider': 'opencode', 'executionMode': 'HOST'}
```

The fleet runtime convergence route was used because the isolated H2 database also seeds
three SDD agents on the default `opencode`/`SANDBOX` pair, and the per-agent uniformity
guard refuses a mixed fleet (`AgentService.assertNoRuntimeMix`); the convergence route is
the documented surface for this. `AgentLoopEngine` and the core adapters were not modified.

## Criterion 1: planner retrieval through the real `query_knowledge` — PASS (vector-only arm)

An operator MCP session was opened on the isolated backend and one `tools/call` was issued
with only the natural question (no focused query, no KB selector):

```
$ curl -s -D headers -X POST http://127.0.0.1:18080/mcp \
    -H "Authorization: Bearer $OP" -H "Content-Type: application/json" \
    -H "Accept: application/json, text/event-stream" \
    -d '{"jsonrpc":"2.0","id":1,"method":"initialize", ...}'          # 200, Mcp-Session-Id issued
$ curl -s -X POST http://127.0.0.1:18080/mcp -H "Authorization: Bearer $OP" \
    -H "Mcp-Session-Id: $S" -H "Content-Type: application/json" \
    -H "Accept: application/json, text/event-stream" \
    -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"query_knowledge",
         "arguments":{"query":"What Maven command runs the full unit test tier?"}}}'
```

Captured response (SSE frame, parsed):

```
ok= True errorType= None   db_items= 0
weknoraDegraded= None
hit: text | maven-dependency-and-module-configuration.md | a5a3d433-... | idx 3 | score 0.6529
hit: text | maven-5.md                                    | 67862136-... | idx 2 | score 0.6333
hit: text | maven-2.md                                    | c128cda5-... | idx 2 | score 0.6095
hit: text | h2-database-file-path.md                      | 802344ed-... | idx 2 | score 0.5813
vault= 0 vaultDegraded= None
```

`h2-database-file-path.md` is in the `weknora` array, every hit is `chunkType=text`, and no
summary or non-text chunk was returned. The call carried exactly one question (the platform's
planner expanded it server-side into the three queries logged below).

Proof that the platform's alias planner produced this retrieval (not a manually focused
query at call time): the WeKnora side logged the query set it received from that single
platform call (platform cap `limit=4` visible), including the operator-dictionary alias:

```
$ podman logs --since 6m aria-weknora-dataload-app | grep 'search_knowledge.go:251'
query="What Maven command runs the full unit test tier?" mode=hybrid limit=4 top_k=30 targets=1 kbs=1
query="Maven clean test h2 profile" mode=hybrid limit=4 top_k=30 targets=1 kbs=1
query="Maven command runs full unit test tier?" mode=hybrid limit=4 top_k=30 targets=1 kbs=1
```

**Correction (final fix wave C1):** a focused manual query *was* used, as the mandated
pre-flight probe, and the same sidecar log records it directly:

```
$ grep -n 'limit=10' /tmp/aria-r3-live/weknora-app.log | head -1
119:INFO [2026-12-01 22:21:56.971] ... search_knowledge.go:251[Execute] |
     [Tool][SearchKnowledge] query="Maven clean test h2 profile" mode=hybrid limit=10 ...
```

The criterion still passes on the platform envelope for a natural question (the single
question above, no focused argument, no KB selector) plus the three `limit=4` planner
queries it produced; the manual probe was a pre-flight sanity check, not the source of the
documented evidence.

**Upstream degradation disclosed (final fix wave C2):** every search in this run requested
`mode=hybrid` (no search requested a pure vector mode), but the keyword arm failed on every
fusion — `ERROR: Unsupported query shape (SQLSTATE XX000)` from ParadeDB, logged 71 times in the
captured sidecar log, with `Result count before fusion: vector=<n>, keyword=0` on all 23 fused
result sets. Retrieval was therefore **vector-only**; the `mode=hybrid` wording above is the
requested mode, not a working hybrid arm. This is a sidecar/ParadeDB limitation observed during
the run, not a platform defect, and the criterion above is a PASS on vector retrieval alone.

## Criterion 2: approval gating

### 2a. Operator-direct `ask_knowledge` refused, no approval row — PASS

```
$ curl -s -H "Authorization: Bearer $OP" .../api/v1/approvals | jq length
0
$ curl -s -X POST http://127.0.0.1:18080/mcp -H "Authorization: Bearer $OP" \
    -H "Mcp-Session-Id: $S" ... -d '{"jsonrpc":"2.0","id":3,"method":"tools/call",
    "params":{"name":"ask_knowledge","arguments":{"question":"<operator-direct probe>"}}}'
{"ok":false,"errorType":"FORBIDDEN","message":"The 'ask_knowledge' approval requires a
 run-scoped caller; an operator-direct MCP call is refused before any approval is registered"}
$ curl -s -H "Authorization: Bearer $OP" .../api/v1/approvals | jq length
0
```

Audit recorded `outcome=forbidden`, `approvalId=""`, `runId=""`, `searchHits=0`.

### 2b. Worker token, PENDING card, DENY, no WeKnora ask — PASS

A live run of the Aria agent was started through the public API
(`POST /api/v1/runs`, agent `00000000-...-0001`, run `68e18ef2-74c7-40e2-92ba-7f7cd600041d`)
on the HOST/opencode placement. `RunMcpWiring` minted a per-run worker token and injected it
into the core process environment. The token used for the 2b and 2c asks was copied from the
live `opencode serve` process environment (`ps eww -p <pid>`, own user) into a 0600 file; no
token was printed. That extraction is **INFERRED, not artifacted**: no file in
`/tmp/aria-r3-live/` captures the `ps eww` output, so the token's provenance rests on the
mode-0600 file plus the fact that it authenticated a worker `initialize` (`200`) while the run
was active.

**Scope note (final fix wave):** the 2b and 2c asks were *operator-issued MCP calls carrying
the run's worker token* — issued from this session to exercise the gate — not
agent-initiated tool calls made by the core during the run. The run existed so that a
`run_id`-scoped worker credential existed; the core's own turn did not invoke `ask_knowledge`.

```
$ curl -s -X POST http://127.0.0.1:18080/mcp -H "Authorization: Bearer $WORKER" \
    -H "Mcp-Session-Id: $S" ... -d '{"jsonrpc":"2.0","id":7,"method":"tools/call",
    "params":{"name":"ask_knowledge","arguments":{"question":"<deny probe question>"}}}' &
pending_approval_id=91cb78bb-23b0-430f-99e2-caa87844ebb2
$ curl -s -X POST -H "Authorization: Bearer $OP" -H "Content-Type: application/json" \
    http://127.0.0.1:18080/api/v1/approvals/91cb78bb-.../decide \
    -d '{"approved":false,"reason":"live acceptance deny probe"}'
{"approvalId":"91cb78bb-23b0-430f-99e2-caa87844ebb2","status":"processed","approved":false}
```

The blocked tool call returned:

```
{"ok":false,"errorType":"FORBIDDEN","message":"The operator denied the 'ask_knowledge'
 approval; the call is refused"}
```

No WeKnora ask occurred. The denied question never reached the sidecar — the exact
deny-question text appears 0 times in the sidecar log, while it appears 14 times for an
approved question:

```
$ podman logs --since 20m aria-weknora-dataload-app | grep -c 'database does the Java'
0
$ podman logs --since 20m aria-weknora-dataload-app | grep -c 'Which file path holds the H2'
14
```

Audit recorded this denial as `outcome=forbidden`, `durationMs=438`, `searchHits=0`, and
`approvalId=""` — the row is **not linked** to the `91cb78bb-...` approval that was denied (2a's
forbidden row is empty for the different reason that no approval ever existed). Reference ids,
answer and hit text are absent too.

### 2c. Approve, answer with verified references and session id — PASS (plumbing only)

Calls with distinct questions were approved via the operator REST decide endpoint. Two early
approved calls returned WeKnora's own 150-character sentinel ("hit the model's per-response
output limit before any text was produced") together with 5 references and a session id.
**Correction (final fix wave C4):** these two are *audited as `outcome=ok`* with their
references and approval ids — `439da58c-...` and `26088b6b-...` in the activity capture below —
because the platform accepts any non-blank answer as a success; nothing in the audit records them
as a model-cap failure. They are excluded from the answer count by this review, not by the
platform. That is a platform limitation worth stating plainly: at the time of this run any
non-blank answer, including a 150-character upstream sentinel, was `outcome=ok`.

After the fix wave the tool refuses that fixed upstream sentinel prefix and returns
`WEKNORA_DEGRADED` with `outcome=model-output-cap` and no answer text
(`agent-control-tower/act-mcp/src/main/java/io/aria/conductor/mcp/tools/AskKnowledgeTools.java:249-254`,
pinned by `AskKnowledgeToolsTest.theUpstreamModelOutputCapSentinelIsRefusedAsADegradedAnswer`).
**This post-fix refusal is NOT VERIFIED live.** The only post-fix ask probe that exists (see
`Post-fix probe` below) hit the 60 s ask timeout instead of returning the sentinel, so no live
call ever exercised the sentinel branch; the evidence for it is the unit test alone.
A third approved call with a distinct question returned a real answer:

```
$ curl -s -X POST .../api/v1/approvals/b3e5afb0-.../decide -d '{"approved":true,...}'
{"approvalId":"b3e5afb0-f7e2-4f4b-b3d6-4f8d09f8be35","status":"processed","approved":true}
```

```
ok= True errorType= None   agentId= 02836ea3-4dcf-4a07-b9b6-9927edd87e4d
sessionId_present= True    reference_count= 5
answer_len= 1940           plannedQueries=["Maven clean test h2 profile"]
refs: maven-build-configuration-with-custom-settings-files-and-tes-2.md,
      backend-build-command-2.md, ...
```

The answer cites the verified documents it retrieved, the pinned agent id matches the pin,
and the response carries an application-issued session id.

**Qualification (final fix wave C2c).** This is a PASS for the **plumbing** — a run-scoped ask
can be approved once and returns an answer, five references, the pin ids and a session id — not
for answer quality. All five references are `chunk_type=summary` chunks (each returned excerpt
begins `# Summary` and is truncated at 301 characters), and the answer itself opens by saying
the exact Maven command is not present in its passages. The summary table and the headline
carry that qualification; the criterion must not be cited as evidence that the ask path retrieves
text chunks or answers the question well.

Approval rows for the run:

```
91cb78bb-... DENIED   ask_knowledge APPROVAL_REQUIRED PUSH
439da58c-... APPROVED ask_knowledge APPROVAL_REQUIRED PUSH
26088b6b-... APPROVED ask_knowledge APPROVAL_REQUIRED PUSH
b3e5afb0-... APPROVED ask_knowledge APPROVAL_REQUIRED PUSH
```

### 2d. Missing pins and caller-supplied KB selector refused before upstream — PASS for the live-tested branches

A second isolated instance of the same jar (same build, port 18081, isolated H2, same
WeKnora endpoint/token, **no ask pins**) answered the operator ask call before the gate:

```
$ curl -s -X POST http://127.0.0.1:18081/mcp ... -d '{"jsonrpc":"2.0","id":2,"method":"tools/call",
    "params":{"name":"ask_knowledge","arguments":{"question":"<blank pin probe>"}}}'
{"ok": false, "errorType": "ASK_UNCONFIGURED",
 "message": "ask_knowledge requires the pinned ask.agent-id, ask.model-id and ask.verified-kb-id"}
$ curl -s -H "Authorization: Bearer $OP" http://127.0.0.1:18081/api/v1/approvals | jq length
0
```

Caller-supplied KB selector: the platform-issued tool schema declares only `question` and
`sessionId`, `required: ["question"]`, with **`additionalProperties: false`**, so no KB, agent,
model or session-owner argument can be declared at all:

```
$ tools/call tools/list -> ask_knowledge
"inputSchema":{"type":"object",
  "properties":{"question":{...},"sessionId":{...}},
  "required":["question"],"additionalProperties":false}
```

The second half of the proof is the outbound request the tool builds: the KB scope is never
taken from the caller. The argument object read by the tool is `{question, sessionId}` only, and
the outbound WeKnora ask payload is a question (plus the post-fix alias-hint suffix) addressed
to the pinned agent/model/KB from configuration — the sidecar logged the KB list it resolved
from the pin, `knowledge base IDs: [cff50f92-a11e-4c6d-80ae-b72e9db94a95]`, for a call whose
arguments carried no KB field.

An ask call that additionally carried `knowledge_base_ids: ["784581dc-..."]` (the derived
KB) was not treated as a selector: the tool ignored/rejected the undeclared argument and the
call still hit the run-scoped gate, which refused it operator-direct, with no new approval
row and no upstream request:

```
{"ok":false,"errorType":"FORBIDDEN","message":"The 'ask_knowledge' approval requires a
 run-scoped caller; ..."}    approvals after: 4 (unchanged)
```

**Mismatched pins: NOT VERIFIED live.** A true pin mismatch is not producible with a second
backend: sessions are issued by the platform that owns the session store, so a session minted by
a second pinned backend is simply *unissued* here and is refused as `SESSION_INVALID`, not as a
mismatch — that is exactly what the closest live probe below shows. Producing a real mismatch
would need a session issued under different pins by the *same* platform, which this deployment
has no surface to create; the branch is covered by
`agent-control-tower/act-mcp/src/test/java/io/aria/conductor/mcp/tools/AskKnowledgeToolsTest.java:418-421`
("A session issued for different pins is refused even while it is still fresh"). The live probe,
a session id this platform never issued, was refused before the gate:

```
{"ok": false, "errorType": "SESSION_INVALID",
 "message": "The supplied session id was not issued by this platform; start a new approved ask"}
```

### 2e. Audit and approval-payload redaction — PASS

Captured approval payload (deny probe), full document:

```
{"tool":"ask_knowledge","questionSha256":"<64 hex>","questionLength":79,
 "questionPreview":"*** *** *** *** *** ***-*** *** *** *** *** *** *** *** ***?",
 "plannedQueries":[],"agentId":"02836ea3-...","modelId":"8e001e61-...",
 "verifiedKbId":"cff50f92-...","sessionTtlSeconds":900,"rateLimitPerMinute":6,
 "rateLimitRemaining":5,"expiresAt":"2026-12-01T14:29:36.482372Z"}
```

Payload keys are exactly the digest, length, masked preview, alias hints, pinned ids,
retention/rate state and expiry — no raw question, no session value, no KB selector.

Audit rows (`GET /api/v1/dashboard/activity`) carry metadata only:

```
{"questionSha256":"<64 hex>","questionLength":48,"plannedQueries":["Maven clean test h2 profile"],
 "approvalId":"b3e5afb0-...","runId":"68e18ef2-...","agentId":"02836ea3-...",
 "modelId":"8e001e61-...","verifiedKbId":"cff50f92-...","searchHits":4,
 "referenceIds":["6b8db046-...","e2d82ef7-...","3abbb8b8-...","76487e02-...","2cee1466-..."],
 "durationMs":32814,"outcome":"ok"}
```

No raw question, answer, excerpt or hit text is present. `plannedQueries` is the alias hint
(`Maven clean test h2 profile`), never the planner's normalized question forms.

## F5 evidence: the pinned ask agent is configured verified-only (read-only DB)

This is an **operator obligation checked at pin time, not a code assertion**: the platform has no
WeKnora admin credential, so it cannot validate the pinned agent's own configuration, and the
"answers only from the verified KB" property rests entirely on the row below. Read with `SELECT`
only against the dataload sidecar's Postgres (agent `02836ea3-4dcf-4a07-b9b6-9927edd87e4d`,
column `custom_agents.config`); only the named keys are selected, no other config is dumped:

```
select jsonb_pretty(jsonb_build_object(
  'model_id', config->'model_id', 'agent_mode', config->'agent_mode',
  'allowed_tools', config->'allowed_tools',
  'mcp_services', config->'mcp_services', 'mcp_selection_mode', config->'mcp_selection_mode',
  'selected_skills', config->'selected_skills',
  'skills_selection_mode', config->'skills_selection_mode',
  'web_search_enabled', config->'web_search_enabled',
  'web_fetch_enabled', config->'web_fetch_enabled',
  'kb_selection_mode', config->'kb_selection_mode',
  'knowledge_bases', config->'knowledge_bases',
  'embedding_top_k', config->'embedding_top_k', 'rerank_top_k', config->'rerank_top_k',
  'rerank_threshold', config->'rerank_threshold', 'vector_threshold', config->'vector_threshold',
  'keyword_threshold', config->'keyword_threshold', 'citation_enabled', config->'citation_enabled',
  'system_prompt', config->'system_prompt', 'temperature', config->'temperature',
  'max_iterations', config->'max_iterations',
  'max_completion_tokens', config->'max_completion_tokens',
  'retrieve_kb_only_when_mentioned', config->'retrieve_kb_only_when_mentioned'))
from custom_agents where id = '02836ea3-4dcf-4a07-b9b6-9927edd87e4d';

$ podman exec -i aria-weknora-dataload-postgres sh -c \
    'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -f -' < <the statement above>
{
    "model_id": "8e001e61-8050-49eb-b496-8dde581f0abf",
    "agent_mode": "quick-answer",
    "temperature": 0,
    "mcp_services": null,
    "rerank_top_k": 5,
    "allowed_tools": [],
    "system_prompt": "",
    "max_iterations": 10,
    "embedding_top_k": 10,
    "knowledge_bases": ["cff50f92-a11e-4c6d-80ae-b72e9db94a95"],
    "selected_skills": null,
    "citation_enabled": true,
    "rerank_threshold": 0,
    "vector_threshold": 0.5,
    "kb_selection_mode": "selected",
    "keyword_threshold": 0.3,
    "web_fetch_enabled": false,
    "mcp_selection_mode": "none",
    "web_search_enabled": false,
    "max_completion_tokens": 0,
    "skills_selection_mode": "",
    "retrieve_kb_only_when_mentioned": false
}
```

How each field supports the verified-only claim:

- **Knowledge scope.** `kb_selection_mode = "selected"` and `knowledge_bases` holds exactly one
  entry, the verified KB `cff50f92-a11e-4c6d-80ae-b72e9db94a95`. Checked separately in the same
  read-only session: that KB is `aria-verified` (type `document`) with **570** live documents,
  while the derived KB `784581dc-acbf-46a5-812a-92bcdff90793` (`aria-derived`, 1 document) is not
  bound to this agent at all.
- **No tools.** `allowed_tools` is an empty array, `mcp_selection_mode = "none"`,
  `mcp_services = null` and `selected_skills = null` with an empty `skills_selection_mode`; the
  tenant has 0 enabled `mcp_services` rows, so the agent has no tool, MCP service or skill it
  could call instead of answering from the KB.
- **No web retrieval.** `web_search_enabled = false` and `web_fetch_enabled = false`.
- **Answer shape.** `agent_mode = "quick-answer"` (single-shot QA over retrieved chunks, not an
  iterative agent loop), `citation_enabled = true` (references are expected back), `temperature
  = 0`, `max_iterations = 10`, and `max_completion_tokens = 0` — no per-response cap is configured
  on this row, which is why the 150-character output-cap sentinel seen in 2c came from the local
  model/provider and not from the agent configuration.
- **Retrieval depth.** `embedding_top_k = 10`, `rerank_top_k = 5`, `vector_threshold = 0.5`,
  `keyword_threshold = 0.3`, `rerank_threshold = 0`; `retrieve_kb_only_when_mentioned = false`
  (the ask always retrieves from the pinned KB).
- **Model.** `model_id = 8e001e61-8050-49eb-b496-8dde581f0abf`, the pinned `KnowledgeQA` row
  rebound to `inkling-2-mini:latest` as documented under provisioning.
- **System prompt.** `system_prompt = ""` (empty): no operator-authored instructions are added, so
  the answer is shaped by the retrieved passages and WeKnora's built-in KnowledgeQA prompt.

The sidecar confirms this row is the configuration the ask actually used (lines from the ask in
2c): `Using custom agent's model_id: 8e001e61-...`, `Using custom agent's temperature: 0.000000`,
`Using custom agent's thinking: false`, `Multi-turn disabled by custom agent, clearing history`,
and `Assembled pipeline (8 stages), hasKB=true, webSearch=false, history=false`.

Limits of this evidence: it is a point-in-time read of the configuration, and nothing in Aria
enforces it. Editing the agent row later (adding a KB to `knowledge_bases`, enabling
`web_search_enabled`, selecting an MCP service) would not be detected by the platform, so this
check must be repeated whenever the pin is reused.

## Criterion 3: Aria combined answer — PASS for the literal wiring; WeKnora provenance of the Maven command NOT VERIFIED

Real Aria chat path, qmd memory and qmd knowledge enabled, operator bearer:

```
$ curl -s -N -X POST http://127.0.0.1:18080/api/v1/aria/chat/stream \
    -H "Authorization: Bearer $OP" -H "Content-Type: application/json" \
    -H "Accept: text/event-stream" \
    -d '{"conversationId":"r3-live-combined-1","message":"Answer both parts in one short
         answer. (1) Which request-body field names the initial prompt when starting a run
         through the Aria Conductor run API? (2) Which exact Maven command runs the full
         unit test tier for the backend? Quote the command exactly."}'
event:message
data:{"content":"(1) `promptSeed` (not `prompt`). (2) `mvn clean test -Dspring.profiles.active=h2`"}
event:done
data:{"runId":"7a29ac9b-ada6-4de3-aad6-a07d87828d5e","conversationId":"r3-live-combined-1","intent":"run.start"}
```

The final answer contains both required strings (exact-substring check: `promptSeed` = 1 hit,
`mvn clean test -Dspring.profiles.active=h2` = 1 hit). Run manifest:

```
$ curl -s -H "Authorization: Bearer $OP" \
    http://127.0.0.1:18080/api/v1/memory/runs/7a29ac9b-.../context-manifest
turn 2 adapter STREAM degraded [] dropped []
  section memory:qmd  sources ['qmd://memory-verified/projects/aria-conductor/aria-conductor-api-run-promptseed-2.md',
                              'qmd://.../project-verification-quirks.md',
                              'qmd://.../feedback-bash-tool-command-hygiene.md',
                              'qmd://.../mcp-opencode-brainstorm-decisions.md']  chars=2517
  section knowledge:weknora sources ['weknora://cff50f92-a11e-4c6d-80ae-b72e9db94a95/...#0',
                                     'weknora://cff50f92-.../...#0',
                                     'weknora://cff50f92-.../...#3',
                                     'weknora://cff50f92-.../...#2']  chars=1799
  section tools (60 names) ...
```

`memory:qmd` and `knowledge:weknora` are present with verified sources, the WeKnora sources
are all under the verified KB `cff50f92...`, no `knowledge:qmd` fallback section is present,
no derived KB id appears anywhere in the manifest, and `degraded` is empty.

**Correction (final fix wave C3).** Restated as a PASS for the **literal combined-answer /
manifest wiring** only. What the evidence supports: one Aria turn returned a single answer
containing both required strings, and that turn's manifest records a `memory:qmd` section and a
`knowledge:weknora` section whose sources are all under the verified KB `cff50f92...`, with no
derived KB and nothing degraded. What it does **not** support is WeKnora provenance for the
Maven command: neither required string appears in any `knowledge:weknora` source, both are
explainable from the `memory:qmd` sources of the same turn, and the manifest is metadata only —
section ids, source ids, character and token counts, plus 60 tool names — so it carries no chunk
text from which provenance could be read. **Maven-command WeKnora provenance: NOT VERIFIED.**

The `tools` count is also corrected here: the manifest section lists **60** names, while the
catalogue (`ToolCatalog`) registers **68**. The difference is not a truncation (the section is
`truncated: false`): ten catalogue tools are absent from this projection
(`activate_llm_provider`, `create_llm_provider`, `update_llm_provider`, `delete_llm_provider`,
`test_llm_provider`, `decide_approval`, `decide_memory_proposal`, `forget_fact`,
`housekeeping_execute`, `retire_agent`) and two prompt tools (`WebFetch`, `WebSearch`) are not in
the MCP catalogue at all.

## Criterion 4: WeKnora-down fallback — PASS

Only the WeKnora app container was stopped; postgres, redis, ollama, docreader, frontend and
qmd stayed up:

```
$ podman stop aria-weknora-dataload-app
aria-weknora-dataload-app
$ curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:18088/health
000
$ podman ps --format '{{.Names}}\t{{.Status}}'
aria-weknora-dataload-redis  Up      aria-weknora-dataload-postgres Up (healthy)
aria-weknora-dataload-ollama Up      aria-weknora-dataload-docreader Up (healthy)
aria-weknora-dataload-frontend Up
```

The same combined prompt was rerun on a new conversation:

```
event:message
data:{"content":"1. `promptSeed` (not `prompt`) — e.g. `{\"agentId\":\"...\",\"promptSeed\":\"...\",\"maxIterations\":8}`.\n2. `mvn clean test -Dspring.profiles.active=h2` (the full-suite authoritative gate; ...)"}
event:done
data:{"runId":"5749536d-a55b-4afd-b35e-75d07f3273ce", ...}
```

Both required strings are present. Manifest:

```
turn 2 degraded ['knowledge:weknora:knowledge-recall-degraded'] dropped []
  section memory:qmd      sources [4 qmd://memory-verified/... files]  chars=2517
  section knowledge:qmd   sources ['qmd://knowledge-verified/.../aria-conductor-4b4ad4.md',
                                   '.../project-build-configuration-eba23730.md',
                                   '.../worktree-bash-cwd-set-location-2.md',
                                   '.../llm-db-llmprovider.md']  chars=2217
  section knowledge:weknora sources [] chars=0
```

qmd fallback is recorded with the degradation reason `knowledge:weknora:knowledge-recall-degraded`;
memory:qmd is unaffected; no derived source. The app container was restarted and returned
to `200`, and the rotated token still authenticated a search afterwards (`200`).

## Criterion 5: reconciliation and isolation — PASS (with one external observation)

- **No derived KB source used.** Both manifests contain no `784581dc-...` (derived) id; the
  combined-run WeKnora sources are all `cff50f92-...` (verified), and every `query_knowledge`
  hit carried `knowledgeBaseId=cff50f92-...`. The derived id also appears 0 times in the
  sidecar log (`grep -c 784581dc`) and 0 times in the audit activity captured above.
- **Corpus not reimported or altered.** No import or write command was run. After the live
  run the verified KB still holds exactly 570 live documents whose newest write predates the
  run:

  ```
  docs=570  oldest=2026-11-24 20:27:52Z  newest=2026-11-24 21:49:27Z  last_update=2026-11-24 21:49:43Z
  ```

- **OpenSandbox untouched.** `aria-opensandbox` remains `Exited (0)` (created 2026-11-13);
  it was never started or stopped by this task.
- **Main 8080.** This task started nothing on 8080 and issued no call to it for control. At
  task start port 8080 was down (`curl -> 000`). During the run a backend from a different
  worktree appeared on 8080:

  ```
  java PID 44074 started Tue Dec 1 22:34:17 2026, classpath /Users/happy/.qoder/worktrees/app/b420ea/aria-conductor/...
  main8080=200
  ```

  It is not the jar or worktree of this task (this task's only backend was `--server.port=18080`,
  stopped below), so it is reported as an external concurrent process, not as a change made
  here. Likewise the main checkout was not operated on.

## Shutdown

```
$ kill <isolated backend pid>            # graceful shutdown hook completed
$ curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:18080/actuator/health
000
$ ps -axo pid,command | grep -E 'server.port=1808[01]|opencode serve'   # none
$ podman ps --format '{{.Names}}\t{{.Status}}'
aria-qmd Up   aria-weknora-dataload-app Up (healthy)   aria-weknora-dataload-* Up
aria-opensandbox Exited (0)
$ curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:18088/health   # 200
$ curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:8181/health    # 200
```

The 18081 pin-probe instance and the run's `opencode serve` child are gone as well. No
commit and no push were made.

## Post-fix probe (fixed build, one ask) — degraded, not an acceptance rerun

**Correction (final fix wave).** The fix-wave code report states that no post-fix live ask probe
was run; that is wrong. One was, at 22:53 on the same day, against a jar built at 22:53 from the
fixed `AskKnowledgeTools` (`agent-control-tower/act-app/target/act-app-0.1.0-SNAPSHOT.jar`,
compiled class 22:52). It is recorded here because it is the only post-fix live evidence, but it
is **not** a rerun of any criterion: its single call never reached an answer, and no criterion of
this report was re-executed afterwards.

What was run: a fresh run (`4b863228-110d-4465-bd35-82aa373f8f7d`, a one-line "reply OK, no
tools" seed) on a restarted isolated backend, whose worker token carried one `ask_knowledge` with
the criterion-1 question; the operator approved the card once. Backend log
`/tmp/aria-r3-live/backend-postfix.log`; captured artifacts `/tmp/aria-r3-live/*-postfix.*`;
sidecar evidence from the container's own log.

Observed:

- **Verified search before approval.** The sidecar logged the verified searches (the question, its
  alias and its normalized form, all `limit=4`) at 22:53:49.10-49.64; the approval `ed9f0955-...`
  was requested at 22:53:49.747 and delivered at 22:53:52.302; the upstream ask started only at
  22:53:52.4. The audit row's `searchHits=4` confirms the pre-approval search had hits.
- **Alias-hint suffix reached the pinned agent.** WeKnora's KnowledgeQA received the question
  followed by `\n\nFocused verified-search terms: Maven clean test h2 profile`
  (`stage=MemoryRecall ... query_len=108`, `stage=Search ... rewrite_query="<question>\n\nFocused
  verified-search terms: Maven clean test h2 profile"`).
- **Ask degraded at the server bound.** The ask returned
  `{"ok":false,"errorType":"WEKNORA_DEGRADED","message":"The verified ask agent degraded
  (weknora-ask-timeout); no answer is returned"}` after about 63.5 s (audit `durationMs=63457`),
  with `referenceIds=[]`. The audit row records the new `outcome=degraded`, and the approval
  payload stayed alias-only (`plannedQueries` = the alias, masked preview, `questionLength=48`).

What it does not establish: the sentinel-refusal branch (the model timed out instead of returning
the sentinel, so that branch remains unit-test-only), any answer-quality or reference claim, and
criteria 1-5, none of which was rerun. Verdict for this probe: plumbing-level only.

**Ordering correction (2026-12-02, after an independent code review).** The shipped ordering was
changed back to approval-first: `McpApprovalGate.request` now precedes `retriever.search`, so a
denied, expired, timed-out or operator-direct call makes no upstream call at all, including the
verified search. The probe above (search before the card) is historical for the superseded
ordering and is not evidence for the final head. The corrected ordering is covered by
`AskKnowledgeToolsTest` (deny/operator-direct -> `verifyNoInteractions(weKnoraClient)`;
gate -> search -> ask), but no post-correction live ask was rerun. The ordering rows below are
therefore unit-level PASS / live NOT VERIFIED for the final head.

## Result summary

| # | Criterion | Result |
|---|-----------|--------|
| 1 | Planner retrieval returns `h2-database-file-path.md`, text-only, via the alias plan | PASS — retrieval was vector-only (the keyword arm was rejected upstream on every fusion) |
| 2a | Operator-direct `ask_knowledge` refused, no approval row | PASS |
| 2b | Worker PENDING card, DENY returns FORBIDDEN, no WeKnora ask | PASS (operator-issued MCP call carrying the run's worker token) |
| 2·order | Approval precedes search and ask; deny/operator-direct make no upstream call, including search | PASS at unit level; live NOT VERIFIED for the final head (the probe above used the superseded search-first ordering) |
| 2c | Approved ask returns an answer with verified references and session id | PASS for the plumbing only — all five references are `chunk_type=summary`; the answer says the command is absent from its passages; two earlier approved calls hit the model's output cap, are audited `ok`, and are not counted |
| 2d | Missing pins and caller-supplied KB selector refused before upstream | PASS |
| 2d | Mismatched pins refused live | NOT VERIFIED (not producible live; a second backend's session is unissued, not mismatched — see 2d) |
| 2d | Post-fix refusal of the fixed upstream sentinel prefix | NOT VERIFIED live (unit test only — `AskKnowledgeToolsTest`; the single post-fix probe timed out instead) |
| 2e | Audit metadata and approval payload redacted | PASS |
| 3 | Aria combined answer with `memory:qmd` + `knowledge:weknora`, no derived source | PASS for the literal combined-answer/manifest wiring; **Maven-command WeKnora provenance NOT VERIFIED** |
| 4 | WeKnora-down fallback records degradation and uses qmd | PASS |
| 5 | Derived KB unused, corpus unchanged, OpenSandbox untouched, main 8080 not touched by this task | PASS (8080 externally started by another worktree; observed, not caused here) |
| F5 | Pinned ask agent configured verified-only | EVIDENCED by a read-only DB read (operator obligation at pin time; not a code assertion, not enforced) |

Observed limitations, reported rather than inferred away:

- The local substitute chat model (`inkling-2-mini:latest`) sometimes exhausts the
  per-response output budget before emitting text; two approved asks returned that upstream
  sentinel, and the platform audited both as `outcome=ok`. The acceptance answer was obtained on
  a later approved call.
- The pinned ask agent received only the original question at the time of this run (Ruling 19,
  superseded in the fix wave by the alias-hint suffix documented under `Post-fix probe`); its
  upstream retrieval is the sidecar's own semantic top-5. One answer therefore said the exact
  Maven command was not in its retrieved passages even though the verified corpus contains it in
  a text chunk of `h2-database-file-path.md` (confirmed directly against the endpoint). This is
  expected R3 ask behavior, not a planner regression; the planner path in criterion 1 did
  retrieve the document.
- True cross-pin session mismatch was not reproducible live (2d).
- The keyword arm of the sidecar's hybrid search was rejected by ParadeDB for the whole run, so
  every retrieval claim here is a vector-retrieval claim.

## NOT VERIFIED (explicit)

- **Post-fix sentinel refusal.** The tool now refuses the fixed WeKnora output-cap sentinel as
  `WEKNORA_DEGRADED`/`outcome=model-output-cap` with no answer text
  (`AskKnowledgeTools.java:249-254`); no live call exercised that branch. The single post-fix
  probe ended in `weknora-ask-timeout`, so the evidence is the unit test alone.
- **Post-fix happy path.** No post-fix live ask returned an answer, an approval round trip with a
  real answer, or a reference set; the post-fix probe above is degraded and proves ordering and
  the refusal envelope only.
- **Maven-command WeKnora provenance (criterion 3).** Both required strings are explainable from
  `memory:qmd`; the manifest is metadata only. The combined answer is a wiring PASS, not evidence
  that WeKnora supplied either string.
- **True cross-pin session mismatch (2d).** Not producible on this deployment; unit test only.
- **F5 is a point-in-time read.** The pinned agent's verified-only configuration is an operator
  obligation; nothing in Aria re-checks it, and it was read once, not monitored.
- **Corrected approval-first ordering live.** The final head gates before the verified search, so
  deny/operator-direct/timeout make no upstream call; this is proven by
  `AskKnowledgeToolsTest` (unit) but the post-correction ordering was not rerun live. The earlier
  search-first probe is superseded.
- No acceptance criterion was rerun after the fix wave, and no claim above is a post-fix PASS.
