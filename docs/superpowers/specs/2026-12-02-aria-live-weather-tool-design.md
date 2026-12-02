# Aria Live Weather Tool (Phase 3.1) — Design (2026-12-02)

Status: **SUPERSEDED BY UX (2026-12-02, later the same day) — do not implement.** The user
showed that dispatch already answers weather on the glasses end to end: the live model calls
`start_agent_run` (approval), the child opencode/HOST run uses its native WebFetch, and the
result returns as a spoken TOWER line (run `d3d8202e`, 2026-12-02 22:29–22:30 HKT). The
cheaper fix is the live instruction change in the plan's follow-up section, not a new tool.
This document is kept as a follow-up reference only.
Scope: one read-only live-tier tool, `get_weather`, backed by Hong Kong Observatory Open
Data. Live tier only — the MCP catalogue is deliberately unchanged (follow-up decision).

## 1. Problem

On the live channel a weather question is answered with a refusal
("I can't check live weather right now…") because the live tool set has no web or weather
capability at all: its ten reads are DB/service projections and its two writes are
approval-gated dispatches. Dispatch cannot help synchronously: a worker run returns through
the Phase 4 TOWER path, and with no reachable model (oMLX weights missing, temporary proxy
removed) a dispatch fails. The refusal is honest but unhelpful; a deterministic,
HK-specific, keyless source exists.

## 2. Decisions (operator, 2026-12-02)

1. **Egress allowlist:** `data.weather.gov.hk` only.
2. **Cache:** 60 s in-memory, per process.
3. **Output:** the compact JSON in §3.2; `kind:"now"|"forecast"`, `days` 1..9,
   default `now`/`1`; Cantonese text straight from HKO where available.
4. **Scope:** live tier only; **not** added to the MCP catalogue (follow-up decision).
5. **Failure:** whole call capped at **2 s** → `ToolOutcome.Failure("weather unavailable")`;
   no phone error frame, no guessing; logs carry latency/status only.
6. **Instruction:** a weather question calls `get_weather` and is answered in one Cantonese
   sentence; the model must never imply internet access for anything else.
7. `web_search` is deferred until oMLX weights return (provider undecided: Brave vs
   SearXNG vs DDGS). `ask_agent` is a Phase 4 dispatch alias, never a synchronous wait.

## 3. Tool contract

### 3.1 Parameters

```
{"kind": "now" | "forecast"   (optional, default "now"),
 "days": 1..9                (optional, default 1, only meaningful for "forecast")}
```

- No free-form URL, place or language parameter: every outbound request is built from
  enumerated values, so the tool cannot be steered to another host or path.
- `kind:"now"` returns current conditions plus today's forecast; `kind:"forecast"` returns
  today plus `days` forecast entries (HKO publishes 9 days).

### 3.2 Output (bounded, ≤ 1.5 KB)

```json
{"source":"HKO","updatedAt":"2026-12-02T13:10:00+08:00","kind":"now",
 "now":{"place":"香港天文台","tempC":25,"humidity":75,
        "rainfallMaxMm":0,"warnings":["…"]},
 "today":{"date":"2026-12-03","minC":23,"maxC":28,
          "weather":"早晚部分時間多雲。日間大致天晴及炎熱。","psr":null},
 "days":[{"date":"2026-12-03","minC":23,"maxC":28,"weather":"…","psr":"高"}]}
```

- Temperatures/humidity/rainfall are numbers; `warnings` and `weather`/`psr` are HKO's
  Traditional Chinese text verbatim (no translation layer in the server).
- `rainfallMaxMm` is the maximum across HKO's station readings for the update (a single
  speakable number); absent when HKO reports none.
- `days` is absent for `kind:"now"`; `psr` may be null for today (HKO publishes it for
  later days).
- The projection is capped like every live tool value; an over-long document is truncated
  by the existing marked-preview rule, never handed to the model as broken JSON.

### 3.3 Sources

| Request | Endpoint |
|---|---|
| current conditions | `https://data.weather.gov.hk/weatherAPI/opendata/weather.php?dataType=rhrread&lang=tc` |
| forecast | `https://data.weather.gov.hk/weatherAPI/opendata/weather.php?dataType=fnd&lang=tc` |

Both are unauthenticated and measured at ~40 ms from this desk (2026-12-02). `kind:"now"`
issues both requests in parallel and requires the current-conditions body; a failed
forecast request degrades to `today:null` rather than failing the whole call (the spoken
answer still gets the temperature). A failed current-conditions request fails the call.

### 3.4 Timeout, cache and failure

- **Whole call 2 s** (connect + request + body), no retries; two requests share the budget.
- **60 s cache**, one entry per `(kind, days)` in the process, keyed and refreshed on read;
  a cache hit costs no request. The cache is not persisted and does not survive a restart.
- Any non-2xx, timeout, malformed body, oversized body (> 256 KB) or redirect refusal →
  `ToolOutcome.Failure("weather unavailable")`. The model answers 暫時攞唔到/the limitation
  in one line. **No phone error frame**, no fabricated numbers, no partial JSON.
- Logging: `outcome=render|no_render`, `status`, `ms`, `cache=hit|miss` — never a body, never
  a query string with user text (the query is fixed anyway).

### 3.5 Privacy and safety

- Single fixed egress host over HTTPS, redirects not followed, request built from
  enumerated values; no API key, no user data, no frame or transcript bytes leave the Mac.
- The tool is read-only and never gated; it cannot mutate anything and needs no approval.
- The value is data, not instructions: the bridge treats it as a tool result, and the model
  is instructed not to present anything else as live internet access.

## 4. Wiring

| Layer | Change |
|---|---|
| act-aria live | `WeatherTool` (fetch + parse + cache) called from `LiveToolExecutor` as a new read case; `TOOL_NAMES` gains `get_weather` |
| act-aria config | `aria.live.weather.enabled` (default true when live is enabled), `aria.live.weather.timeout-ms` (2000), `aria.live.weather.cache-ms` (60000) |
| bridge | one `TOOL_DECLARATIONS` entry (13th) + one instruction line |
| phone | **no change** — `tool_status` already renders the chip |
| MCP catalogue | **unchanged** (follow-up decision) |

Instruction line (bridge `INSTRUCTIONS`), in the existing Cantonese style:

> 「問天氣（而家、今日或者未來幾日）就用 get_weather，用一句廣東話講氣溫同雨勢重點。
> 其他嘢你唔識就直講，唔好扮上網。」

## 5. Testing

- **Unit (HKO stub):** valid now/forecast fixtures → the documented projection; HKO 500 /
  slow (> 2 s) / malformed / oversized / redirect → `Failure("weather unavailable")`;
  forecast failure with a good current body → `today:null`, not a failure; cache hit within
  60 s issues no request, a stale entry refetches; the allowlist is the only host called.
- **Executor:** `get_weather` is a read (never `PendingApproval`), output bounded, unknown
  args rejected with a stable failure.
- **Bridge:** the declaration list and the instruction line are asserted exactly, like the
  other tool declarations.
- **Seam (act-app, fake bridge + HKO stub):** a scripted `get_weather` call reaches the
  executor, the model-visible `tool_result` carries the compact JSON, the phone sees
  `tool_status{name:"get_weather",state:"running"→"done"}`, and no error frame is emitted.
- **Live acceptance (post-deploy):** one real turn 「今日會唔會落雨？」 gets a one-sentence
  Cantonese answer grounded in the current HKO text; a forced HKO failure (stub or blocked
  egress) yields 暫時攞唔到 with no phone error and a `weather unavailable` log line.

## 6. Deployment (the post-A2 window)

Bundled with the already-written live-stability items:

- **#2** silent-reopen compensation (bridge dist),
- **#3** 4003 supersede (Java),
- **#4** error-code metadata logging (Java),
- **this** `get_weather` (Java + bridge dist).

One rebuild of the boot jar and one 18080 restart (1–2 min including the H2 lock wait), then
health/live/smoke + a live weather turn + two-socket 4003 check before announcing the new
gate build. Nothing is restarted before the operator signals the end of A2.

## 7. Out of scope / follow-ups

- `web_search` (provider undecided; egress and citation rules need their own spec).
- `ask_agent` as a Phase 4 dispatch alias — never a synchronous wait.
- Whether `get_weather` also enters the MCP catalogue for non-live runs (explicitly
  deferred; the live surface stays at eleven reads + two writes until then).
- Historical climate data, per-district precision, and non-HK locations.
