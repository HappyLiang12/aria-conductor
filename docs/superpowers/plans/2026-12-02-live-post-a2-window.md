# Live Post-A2 Deploy Window — Checklist

Status: queued 2026-12-02. Nothing here runs before the operator signals the end of the A2
device gate. The gate stack is 18080 (P3 `.env`, live enabled); 8080 is untouched and was
stopped by its owner at 21:37.

## Contents of the window

| Item | Kind | State before the window |
|---|---|---|
| #2 silent-reopen compensation | bridge dist | partially live (#1's `turn_timeout` already reports a turn lost across a reopen to new connections; the replay-once variant is not written) |
| #3 4003 supersede (one conversation, one live socket) | Java | code + test committed (`11f2b000`), not deployed |
| #4 error-code metadata on a bridge `error` | Java | not written |
| Instruction batch (approval line, live-web dispatch, Cantonese-only) | bridge dist | text agreed, not applied |
| get_weather | — | **superseded by UX**; do not execute the weather plan |

Out of scope: permission modes (ask/auto/full) — Phase 5.1; read-auth and `decidedBy` —
production gates, explicitly not current work (see
`docs/superpowers/specs/2026-12-02-aria-live-production-gates.md`).

## #2 — silent-reopen compensation

- On a provider reopen, if a phone turn was armed and unanswered, re-issue its
  `response.create` **once** after the new session is configured; if the replay also yields
  no `response.created` within the watchdog's window, the existing non-retryable
  `turn_timeout` stands (never a second request loop).
- A replay is only sent when no tool call is outstanding (an approval park is not a lost
  turn).
- Test: reopen mid-turn → exactly one replay; a second reopen does not replay again; a turn
  that times out emits exactly one `turn_timeout`.

## #3 — 4003 supersede (already written)

- `LiveWebSocketHandler.supersedeOlder`: a newer validated hello for the same
  `conversationId` closes the older socket with close code **4003**, reason `superseded`;
  the old bridge is reaped by its own close.
- Test exists (`aNewerSocketForTheSameConversationClosesTheOlderOneWith4003`); the phone
  maps 4003 to "superseded" and stops retrying.

## #4 — error code in the log

- When the bridge forwards a phone `error` control, log **the code only** (never the
  provider text or a payload): e.g. `aria live control error: code=turn_timeout`. Java-side;
  the future diagnostic gap (a 3-minute silent provider error) closes without touching the
  wire.

## Instruction batch (exact text, bridge `INSTRUCTIONS`)

```
如果你要用 start_agent_run 或者 run_skill（要你批准嘅工具），先用一句廣東話講「呢一步要你批准」，然後即刻叫工具，講完唔好停低等。
用戶問即時或要上網先攞到嘅資料（天氣、新聞、價格、匯率、賽果等），而現有工具冇答案，就叫 start_agent_run 派一個合適嘅 agent 去查；唔知揀邊個就用 list_agents。批准之後講一句「已經叫 agent 查緊」，唔好拒絕，亦唔准作數據或者扮上網。
叫完 agent 之後唔好講已完成；完成或者失敗會另外通知。無論用戶用英文、普通話定廣東話，一律用廣東話回答。
```

- Dist-only: `pnpm build` in `packages/qwen-live-bridge`; new sockets load it; no Java
  restart. Existing children keep the old instructions until they reconnect.

## Late addition (2026-12-02, dist-only, no restart)

Approved after the first post-window smoke found the model announcing the line and then not
calling the tool:

- **Instruction (a)**: same response (say the line, then call `start_agent_run`), never ask
  the user for an agent id, default agent `00000000-0000-0000-0000-000000000001` (Aria), and
  admit a failed call instead of pretending.
- **Stall watchdog (d)**: after the first output/audio delta, a 10 s liveness timer resets on
  every delta; if it expires with no new delta, no `response.done` and no outstanding tool
  call, the bridge sends `turn_timeout` (retryable:false) and clears the turn. It never fires
  while an approval is pending (an outstanding tool call clears it). The phone's 20 s local
  watchdog stays the last resort.
- Deployed as a dist swap: `session.js` `f7b85e814241fb58`, dist tree
  `f569187d2f262271`. New connections only; no Java restart.

## Steps

1. Build: `mvn -pl act-aria install -DskipTests` then `mvn -f agent-control-tower/act-app/pom.xml clean package -DskipTests`; verify the boot jar embeds the fresh act-aria (unzip `BOOT-INF/lib/act-aria-*.jar` and `javap` the changed class — the stale-SNAPSHOT trap).
2. Rebuild the bridge dist and record its tree hash.
3. Stop 18080, wait for the H2 file lock (not just the port), start with the P3 `.env` on 18080.
4. Verify: health `UP`; GET live `426`; WS upgrade with the phone token `OPEN`; typed smoke
   turn answers; an AR look still ends with `speech_end`; two sockets on one conversation →
   the old closes **4003**; an approved `start_agent_run` still dispatches with
   `origin:"dispatch"` frames; a normal answer no longer triggers `turn_timeout`; the
   approval line is spoken before the card.
5. Report the new gate build (source head, jar sha256 prefix, dist tree hash, restart time)
   and the verification output. Rollback: restore the previous jar/dist and restart; no
   migration is involved.
