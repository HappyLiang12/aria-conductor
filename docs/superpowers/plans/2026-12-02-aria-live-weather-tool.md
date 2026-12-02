# Aria Live Weather Tool (Phase 3.1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Status: SUPERSEDED BY UX (2026-12-02) — do not execute.** Dispatch already answers weather
on the glasses (live `start_agent_run` → approval → child opencode/HOST run with native
WebFetch → spoken TOWER). The chosen fix is the instruction change in the spec's follow-up,
not this tool. Kept as a reference for a future deterministic weather read if dispatch
proves too slow or too expensive.

**Architecture:** A `WeatherClient` performs the two fixed HKO GETs (current conditions + forecast) with a shared 2 s budget and no redirects; `WeatherTool` projects them to the compact JSON of the spec, caches per `(kind, days)` for 60 s, and returns `ToolOutcome.Failure("weather unavailable")` on any failure. `LiveToolExecutor` exposes it as a read; the bridge declares it and instructs the model.

**Tech Stack:** Java 21 / Spring Boot 3.3 (`java.net.http.HttpClient`, Jackson), act-aria live package, Node 20 bridge (`packages/qwen-live-bridge`), H2 test profile.

**Spec:** `docs/superpowers/specs/2026-12-02-aria-live-weather-tool-design.md`

## Global Constraints

- Egress: `https://data.weather.gov.hk` only; HTTPS; redirects not followed; request built
  from enumerated values; no key, no user data.
- Whole-call budget **2 s**, no retries; response body capped at 256 KB; 60 s in-process
  cache per `(kind, days)`.
- Failure is `ToolOutcome.Failure("weather unavailable")`; **no phone error frame**, no
  fabricated numbers, no partial JSON.
- Live tier only: `TOOL_NAMES` gains the tool; the MCP catalogue is untouched.
- Logs: latency, status, cache hit only; never a body.
- Phone: no change; `tool_status` already renders.
- Deploy only in the post-A2 window, together with items #2/#3/#4; one 18080 restart.

---

### Task 1: Weather settings

**Files:**
- Create: `agent-control-tower/act-aria/src/main/java/io/aria/conductor/aria/live/WeatherProperties.java`
- Modify: `agent-control-tower/act-aria/src/main/java/io/aria/conductor/aria/live/LiveWebSocketConfig.java` (register the properties class)
- Modify: `agent-control-tower/act-app/src/main/resources/application.yml`
- Test: `agent-control-tower/act-aria/src/test/java/io/aria/conductor/aria/live/WeatherPropertiesTest.java`

**Interfaces:**
- `record WeatherProperties(boolean enabled, long timeoutMs, long cacheMs)` bound to
  `aria.live.weather`; defaults `true`, `2000`, `60000`; non-positive values fall back.

- [ ] **Step 1: Write the failing test**

```java
@Test
void defaultsAndFallbacks() {
    WeatherProperties defaults = new WeatherProperties(false, 0, 0);
    assertThat(defaults.timeoutMs()).isEqualTo(2_000);
    assertThat(defaults.cacheMs()).isEqualTo(60_000);
}
```

- [ ] **Step 2: Run to fail** — `bash scripts/mvn-lane.sh inner act-aria -Dtest=WeatherPropertiesTest`
- [ ] **Step 3: Implement** the record (compact constructor clamps), register it with
  `@EnableConfigurationProperties(WeatherProperties.class)`, and add under `aria.live`:

```yaml
    weather:
      enabled: ${ARIA_LIVE_WEATHER_ENABLED:true}
      timeout-ms: ${ARIA_LIVE_WEATHER_TIMEOUT_MS:2000}
      cache-ms: ${ARIA_LIVE_WEATHER_CACHE_MS:60000}
```

- [ ] **Step 4: Run tests, commit** — `feat(live): add the weather tool settings`

---

### Task 2: HKO client

**Files:**
- Create: `agent-control-tower/act-aria/src/main/java/io/aria/conductor/aria/live/WeatherClient.java`
- Test: `agent-control-tower/act-aria/src/test/java/io/aria/conductor/aria/live/WeatherClientTest.java`

**Interfaces:**
- Produces:
  - `record Current(String place, Integer tempC, Integer humidity, Integer rainfallMaxMm, List<String> warnings, String updatedAt)`
  - `record ForecastDay(String date, Integer minC, Integer maxC, String weather, String psr)`
  - `record Report(Current now, ForecastDay today, List<ForecastDay> days, String updatedAt)` — `now` may be null only when the caller asked for forecast; `today` may be null when the forecast call failed but `now` succeeded.
  - `Optional<Report> fetch(boolean forecast, int days)` — empty on any failure; never throws.
- Construction: `WeatherClient(ObjectMapper json, HttpClient client, String baseUrl, long timeoutMs)`;
  the production bean passes `BASE_URL = "https://data.weather.gov.hk"`; tests pass a local
  stub URL. Requests: `GET {baseUrl}/weatherAPI/opendata/weather.php?dataType=rhrread|fnd&lang=tc`,
  `HttpClient.Redirect.NEVER`, body read capped at 256 KB.

- [ ] **Step 1: Write failing tests with a local `HttpServer`** (mirror
  `DeepSeekLocatorTest`): valid fixtures → parsed records; 500 / slow (> timeout) / malformed
  / 300-redirect / oversized → empty; forecast failure with a good current body → `Report`
  with `today == null` (forecast mode) and no exception; the only path requested is
  `/weatherAPI/opendata/weather.php`.
- [ ] **Step 2: Run to fail**
- [ ] **Step 3: Implement** the two GETs sharing one 2 s deadline (parallel `sendAsync`,
  `CompletableFuture.allOf` with the remaining budget), JSON parsing by field name, and the
  body cap.

```java
// current conditions (rhrread)
// temperature.data[] -> pick place "香港天文台", else first; humidity.value; rainfall.data[].max -> max
// warningMessage[] -> messages (TC strings)
// forecast (fnd)
// weatherForecast[] -> {forecastDate, forecastMintemp.value, forecastMaxtemp.value,
//                        forecastWeather, psr}
```

- [ ] **Step 4: Run tests, commit** — `feat(live): fetch HKO weather within 2 s`

---

### Task 3: Projection, cache and failure

**Files:**
- Create: `agent-control-tower/act-aria/src/main/java/io/aria/conductor/aria/live/WeatherTool.java`
- Test: `agent-control-tower/act-aria/src/test/java/io/aria/conductor/aria/live/WeatherToolTest.java`

**Interfaces:**
- Produces: `Optional<Map<String, Object>> weather(boolean forecast, int days)`; the map is
  exactly the spec §3.2 shape (`source`, `updatedAt`, `kind`, `now?`, `today?`, `days?`).
- Cache: `ConcurrentHashMap<String, Entry>` keyed `forecast?days:now`, `Entry(report, at)`;
  hit while `now - at < cacheMs`; a failed fetch is not cached.
- Uses an injected `java.time.Clock` for tests.

- [ ] **Step 1: Write failing tests**
  - `now` projects `now` + `today` and omits `days`;
  - `forecast(3)` projects `today` + 3 entries (HKO's 9-day list sliced);
  - a second call inside 60 s makes **no** client call (counting stub client); at 61 s it
    refetches;
  - an empty client result → `Optional.empty()` and nothing cached;
  - TC strings pass through verbatim; `psr` null is omitted or null as documented (choose one
    in the test and keep it).
- [ ] **Step 2: Run to fail**
- [ ] **Step 3: Implement** the projection with insertion-ordered maps (stable JSON) and the
  cache; keep values under the existing 2 KB live-output cap by construction (the projection
  is small; the executor's cap stays the backstop).
- [ ] **Step 4: Run tests, commit** — `feat(live): project and cache the weather answer`

---

### Task 4: Expose it as a live read tool

**Files:**
- Modify: `agent-control-tower/act-aria/src/main/java/io/aria/conductor/aria/live/LiveToolExecutor.java`
- Test: `agent-control-tower/act-aria/src/test/java/io/aria/conductor/aria/live/LiveToolExecutorTest.java`

**Interfaces:**
- `TOOL_NAMES` gains `"get_weather"`; `WRITE_TOOL_NAMES` unchanged.
- Param parsing: `kind` (default `now`, only `now`|`forecast`), `days` (default 1, clamp or
  reject outside 1..9 with a stable `Failure` — choose reject, like `optionalPositiveInt`).
- Success → `value(map)`; empty → `new ToolOutcome.Failure("weather unavailable")`.
- Disabled (`WeatherProperties.enabled() == false`) → same failure (no egress).

- [ ] **Step 1: Write failing executor tests** — a read that never parks; valid/now,
  forecast/3; bad `kind`/`days` → stable failure; a stub `WeatherTool` returning empty →
  `Failure("weather unavailable")`; the JSON is the spec shape; gated-write behaviour is
  unchanged.
- [ ] **Step 2: Run to fail**
- [ ] **Step 3: Implement** the case and the declaration plumbing.
- [ ] **Step 4: Run tests, commit** — `feat(live): answer weather from the live tool tier`

---

### Task 5: Bridge declaration and instruction

**Files:**
- Modify: `packages/qwen-live-bridge/src/session.ts` (`TOOL_DECLARATIONS`, `INSTRUCTIONS`)
- Test: `packages/qwen-live-bridge/test/session.test.ts`

**Interfaces:**
- Declaration:

```ts
{
  type: 'function',
  function: {
    name: 'get_weather',
    description: 'Hong Kong weather now or the coming days. Use for any weather question.',
    parameters: {
      type: 'object',
      properties: {
        kind: { type: 'string', description: 'now or forecast; omit for now.' },
        days: { type: 'integer', description: 'Forecast days 1-9; omit for 1.' },
      },
      required: [],
    },
  },
},
```

- Instruction line added verbatim:
  「問天氣（而家、今日或者未來幾日）就用 get_weather，用一句廣東話講氣溫同雨勢重點。其他嘢你唔識就直講，唔好扮上網。」

- [ ] **Step 1: Write failing tests** — the declared tool names now include `get_weather`
  (exact list), and the instructions contain the new line.
- [ ] **Step 2: Run to fail** — `npx vitest run`
- [ ] **Step 3: Implement both; `pnpm build`.**
- [ ] **Step 4: Commit** — `feat(live): declare the weather tool to the model`

---

### Task 6: Seam test and conformance notes

**Files:**
- Modify: `agent-control-tower/act-aria/src/test/resources/live/fake-bridge.mjs` (a
  `weather` mode: one `get_weather` function call, then a closing turn)
- Test: `agent-control-tower/act-app/src/test/java/io/aria/conductor/app/LiveWeatherIntegrationTest.java`
- Test: `agent-control-tower/act-aria/src/test/java/io/aria/conductor/aria/live/LiveDispatchListenerTest` is unrelated; do not touch.

**Interfaces:** the integration test points the `WeatherClient` at a local HKO stub
(constructor-injected base URL), runs the scripted call, and asserts the bridge receipt's
`tool_result` contains the compact JSON and the phone saw
`tool_status{name:"get_weather",state:"running"→"done"}` with no error frame.

- [ ] **Step 1: Failing test** (fake bridge weather mode + stub).
- [ ] **Step 2: Implement the scripted mode only; run** — `bash scripts/mvn-lane.sh itg act-app -Dit.test=LiveWeatherIntegrationTest` (after `mvn -pl act-aria install -DskipTests`, per the stale-SNAPSHOT trap).
- [ ] **Step 3: Commit** — `test(live): prove the weather tool seam end to end`

---

### Task 7: Deploy with #2/#3/#4 in the post-A2 window

**Steps:**
- [ ] Build: `mvn -pl act-aria install -DskipTests` then `mvn -f act-app/pom.xml clean package -DskipTests` (the boot jar must embed the fresh act-aria; verify with a `javap`/grep inside `BOOT-INF/lib`).
- [ ] Rebuild the bridge dist (`pnpm build` in `packages/qwen-live-bridge`).
- [ ] Stop 18080, wait for the H2 lock, start with the P3 `.env` on 18080.
- [ ] Verify: health `UP`, GET live `426`, WS upgrade with the phone token `OPEN`, typed smoke turn answers, `get_weather` live turn 「今日會唔會落雨？」 answers one Cantonese sentence, two sockets on the same conversation → old one closes **4003**, and a forced HKO failure yields 暫時攞唔到 with `weather unavailable` logged and no phone error.
- [ ] Report the new gate build ids (source head, jar sha256 prefix, dist tree hash) and the restart time; no restart before the operator signals the end of A2.

## Self-review

- Spec §3.2 shape and §3.4 failure rules appear in Tasks 2–4 verbatim; §4 wiring in Tasks 4–5;
  §5 tests in Tasks 2, 3, 4, 6; the deploy bundle in Task 7.
- No new MCP tool, no phone change, no new dependency; single allowlisted host.
- The cache is per `(kind, days)` and not persisted; a failure is never cached.
