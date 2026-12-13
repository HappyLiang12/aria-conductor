package io.aria.conductor.aria.live;

import com.fasterxml.jackson.core.JsonParser;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.JsonToken;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.aria.conductor.common.model.ApprovalMode;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.BinaryMessage;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.handler.TextWebSocketHandler;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Pattern;

/**
 * The phone-facing end of the live socket (spec X1 / §"Endpoint and handshake", §"Bridge
 * process").
 *
 * <p>The opening act validates {@code hello}, sends {@code ready} immediately (it must not
 * wait for any provider connection), enforces the accepted subprotocol and the hello
 * deadline. Everything after it is one bridge per socket: the conversation's last 20
 * user/assistant turns seed the child's {@code hello}, phone frames are routed down, and
 * the child's control/audio/tool_call lines are routed up. When the bridge cannot be
 * started — disabled live path, unusable credentials, a factory failure, or an unexpected
 * child exit — the socket says {@code bridge_internal} and closes 1011.
 *
 * <p>Limits (spec "Limits"): a text frame over 64 KiB is dropped, a binary frame over
 * 32 KiB is dropped, and an image frame is validated by {@link LiveFrameValidator} and
 * refused with {@code frame_too_large}/{@code frame_invalid} while the socket stays open.
 * A {@code frame} message may legally be larger than 64 KiB (its own limit is 256 KiB of
 * base64), so it alone is read past that cap; one whose envelope exceeds
 * {@link #MAX_FRAME_MESSAGE_BYTES} is answered {@code frame_too_large} and the socket kept,
 * because a silent drop would leave the phone waiting for a reply forever.
 *
 * <p>Ingest is turn-scoped (spec D8): a turn starts at {@code hello}, at the bridge's
 * {@code speech_end} and at every {@code commit}. Within it one frame is accepted — a
 * second is answered {@code frame_invalid} ("one frame per turn") and dropped, the first
 * standing — and an {@code image} commit needs audio sent since the boundary, or it is
 * answered {@code frame_invalid} ("image commit requires audio") and neither the commit
 * nor an image crosses. An accepted frame is forwarded immediately; the pending image is
 * the bridge's until the commit. The commit's own {@code image} flag travels exactly as
 * the phone sent it: in the decided AR order the phone commits at its speech end and the
 * frame arrives ~150 ms later, so the bridge — not this class — holds the commit for it.
 * Both refusals are non-retryable and keep the socket.
 *
 * <p>The AR mode (spec X17) is a small optional capability: {@code ar} before {@code hello}
 * is remembered and carried in the bridge hello, {@code hello.ar} seeds it on reconnect and
 * an {@code ar} after hello is forwarded so the bridge reconfigures in place. A malformed
 * {@code ar} is ignored — never an error, never a close — and the mode gates nothing here
 * beyond what the bridge does with it (spec D4).
 *
 * <p>The direct locator is the backup for a missed render (spec D6): when the bridge's turn
 * ends after a turn that carried a frame and a look-intent transcript but emitted no
 * {@code ar_render}, the turn's frame is asked about directly and, on an answer, one render
 * is forwarded on this same socket. It runs after the turn, on its own threads, and only
 * when {@code aria.live.direct-locator-enabled} is on; the key is the environment's
 * {@code DEEPSEEK_API_KEY} and never appears in a frame or a log line.
 *
 * <p>The container's own text buffer ({@code LiveWebSocketConfig}, raised to 512 KiB for
 * this endpoint and its STOMP co-tenant {@code /ws/events}) is the hard ceiling: a frame
 * message larger than that never reaches this class and the container closes 1009 on it.
 * Everything between {@link #MAX_FRAME_MESSAGE_BYTES} and that buffer is refused here.
 *
 * <p>Logs are metadata only (spec L6): event types, byte counts and close codes, never a
 * payload, a bearer, a key, a workspace or an id beyond a debug phase.
 */
@Component
public class LiveWebSocketHandler extends TextWebSocketHandler {

    /** The one protocol value the phone speaks (spec L3). */
    public static final String PROTOCOL = "aria-live.v1";
    /** The wire header the client offers {@link #PROTOCOL} on. */
    static final String PROTOCOL_HEADER = "Sec-WebSocket-Protocol";
    /** Advertised in {@code ready}; the bridge, not this class, talks to Qwen. */
    static final String MODEL = "qwen3.8-omni-flash-realtime";

    /** Protocol/version refusal (spec close codes). */
    static final int CLOSE_PROTOCOL = 4002;
    /** Bridge authentication refusal (spec close codes). */
    static final int CLOSE_AUTH = 4001;
    /** A failed 120-minute reopen (spec close codes). */
    static final int CLOSE_SESSION_EXPIRED = 4012;
    /** A newer socket took this conversation: the old one stops without being replaced. */
    static final int CLOSE_SUPERSEDED = 4003;
    static final String ERROR_SUPERSEDED = "superseded";
    /** Bridge failure or unexpected child exit (spec close codes). */
    static final int CLOSE_BRIDGE = 1011;

    static final String ERROR_AUTH_FAILED = "auth_failed";
    static final String ERROR_CAPABILITY_MISMATCH = "capability_mismatch";
    static final String ERROR_SESSION_EXPIRED = "session_expired";
    static final String ERROR_BRIDGE_INTERNAL = "bridge_internal";
    static final String ERROR_FRAME_TOO_LARGE = "frame_too_large";
    static final String ERROR_FRAME_INVALID = "frame_invalid";

    static final String ERROR_MESSAGE_HELLO_REJECTED = "hello rejected";
    static final String ERROR_MESSAGE_HELLO_DEADLINE = "hello deadline exceeded";
    static final String ERROR_MESSAGE_BRIDGE_UNAVAILABLE = "live bridge unavailable";
    static final String ERROR_MESSAGE_AUTH_FAILED = "Qwen rejected the bridge credentials";
    static final String ERROR_MESSAGE_SESSION_EXPIRED = "Qwen session expired";
    static final String ERROR_MESSAGE_CAPABILITY = "live bridge capability mismatch";
    static final String ERROR_MESSAGE_FRAME_TOO_LARGE = "frame too large";
    static final String ERROR_MESSAGE_FRAME_ENVELOPE = "frame exceeds 256 KiB base64";
    static final String ERROR_MESSAGE_FRAME_INVALID = "frame invalid";
    static final String ERROR_MESSAGE_FRAME_ONE_PER_TURN = "one frame per turn";
    static final String ERROR_MESSAGE_IMAGE_COMMIT_AUDIO = "image commit requires audio";

    /** A phone control frame may not exceed 64 KiB. */
    static final int MAX_TEXT_FRAME_BYTES = 64 * 1024;
    /** A {@code frame} message: 256 KiB of base64 plus its JSON envelope. */
    static final int MAX_FRAME_MESSAGE_BYTES = 320 * 1024;
    /** A phone audio frame may not exceed 32 KiB of PCM. */
    static final int MAX_BINARY_FRAME_BYTES = 32 * 1024;

    private static final int MAX_CONVERSATION_ID_LENGTH = 36;
    private static final int HELLO_VERSION = LiveFrames.VERSION;
    private static final int IN_RATE = 16000;
    private static final int OUT_RATE = 24000;
    private static final int CHANNELS = 1;
    private static final String AUDIO_FORMAT = "pcm16le";

    /**
     * A question that asks about something in view (spec D6): only these turns may get a
     * backup render, so a conversation about anything else never calls the direct provider.
     */
    static final Pattern LOOK_INTENT =
            Pattern.compile("睇下|睇吓|邊度|邊個|where|what.?s this", Pattern.CASE_INSENSITIVE);

    private static final Logger log = LoggerFactory.getLogger(LiveWebSocketHandler.class);

    private final LiveProperties properties;
    private final LiveBridgeFactory bridges;
    private final ObjectMapper json;
    private final LiveContextSource context;
    private final LiveSessionRegistry registry;
    private final LiveToolCallSink toolCalls;
    private final LiveFrames frames;
    private final LiveLocator locator;
    /** Phase 4: the child runs this socket approved; null in the test seams that do not wire them. */
    private LiveDispatchService dispatches;

    /**
     * Issue #166: the live turn's transcript store. Optional so the direct-instantiation
     * constructors (and tests) keep working; {@link LiveTranscriptService#NONE} keeps no
     * transcripts rather than guessing.
     */
    private LiveTranscriptService liveTranscripts = LiveTranscriptService.NONE;

    /** Test seam: wire a transcript store without the Spring context. */
    void transcripts(LiveTranscriptService service) {
        this.liveTranscripts = service;
    }

    private LiveTranscriptService transcripts() {
        return liveTranscripts != null ? liveTranscripts : LiveTranscriptService.NONE;
    }
    private final ScheduledExecutorService deadlines = Executors.newSingleThreadScheduledExecutor(runnable -> {
        Thread thread = new Thread(runnable, "aria-live-hello-deadline");
        thread.setDaemon(true);
        return thread;
    });
    /**
     * The backup locator's own threads (spec D6): a 1.5 s direct provider call never runs
     * on the bridge's reader thread, so the spoken turn cannot wait for it.
     */
    private final ExecutorService backups = Executors.newVirtualThreadPerTaskExecutor();
    /** Phase 5.1: how long a declared auto/full mode stays in force. */
    @Value("${aria.live.approval-mode-window-ms:1800000}")
    private long approvalModeWindowMs = 1_800_000L;

    @Autowired
    public LiveWebSocketHandler(LiveProperties properties, LiveBridgeFactory bridges, ObjectMapper json,
            LiveContextSource context, LiveSessionRegistry registry,
            ObjectProvider<LiveToolCallSink> toolCalls, LiveFrames frames, ObjectProvider<LiveLocator> locator,
            ObjectProvider<LiveDispatchService> dispatches, ObjectProvider<LiveTranscriptService> liveTranscripts) {
        this(properties, bridges, json, context, registry,
                toolCalls.getIfAvailable(() -> LiveToolCallSink.NONE), frames,
                locator.getIfAvailable(() -> LiveLocator.NONE));
        this.dispatches = dispatches.getIfAvailable();
        this.liveTranscripts = liveTranscripts.getIfAvailable(() -> LiveTranscriptService.NONE);
    }

    LiveWebSocketHandler(LiveProperties properties, LiveBridgeFactory bridges, ObjectMapper json) {
        this(properties, bridges, json, conversationId -> List.of(), new LiveSessionRegistry(),
                LiveToolCallSink.NONE, new LiveFrames(json), LiveLocator.NONE);
    }

    LiveWebSocketHandler(LiveProperties properties, LiveBridgeFactory bridges, ObjectMapper json,
            LiveContextSource context) {
        this(properties, bridges, json, context, new LiveSessionRegistry(), LiveToolCallSink.NONE,
                new LiveFrames(json), LiveLocator.NONE);
    }

    LiveWebSocketHandler(LiveProperties properties, LiveBridgeFactory bridges, ObjectMapper json,
            LiveContextSource context, LiveSessionRegistry registry, LiveToolCallSink toolCalls) {
        this(properties, bridges, json, context, registry, toolCalls, new LiveFrames(json), LiveLocator.NONE);
    }

    LiveWebSocketHandler(LiveProperties properties, LiveBridgeFactory bridges, ObjectMapper json,
            LiveContextSource context, LiveSessionRegistry registry, LiveToolCallSink toolCalls,
            LiveFrames frames) {
        this(properties, bridges, json, context, registry, toolCalls, frames, LiveLocator.NONE);
    }

    LiveWebSocketHandler(LiveProperties properties, LiveBridgeFactory bridges, ObjectMapper json,
            LiveContextSource context, LiveSessionRegistry registry, LiveToolCallSink toolCalls,
            LiveFrames frames, LiveLocator locator) {
        this.properties = properties;
        this.bridges = bridges;
        this.json = json;
        this.context = context;
        this.registry = registry;
        this.toolCalls = toolCalls;
        this.frames = frames;
        this.locator = locator == null ? LiveLocator.NONE : locator;
    }

    @Override
    public void afterConnectionEstablished(WebSocketSession session) {
        LiveSession live = new LiveSession(UUID.randomUUID().toString(), null, session,
                attribute(session, LiveHandshakeInterceptor.OFFERED_PROTOCOL_ATTRIBUTE));
        registry.register(live);
        live.helloDeadline(deadlines.schedule(() -> expireHello(live),
                properties.readyDeadlineMs(), TimeUnit.MILLISECONDS));
        log.debug("aria live socket opened");
    }

    @Override
    protected void handleTextMessage(WebSocketSession session, TextMessage message) {
        LiveSession live = registry.get(session.getId());
        if (live == null) {
            return;
        }
        String payload = message.getPayload();
        int bytes = payload.getBytes(StandardCharsets.UTF_8).length;
        if (bytes > MAX_TEXT_FRAME_BYTES) {
            if (!"frame".equals(probeType(payload))) {
                // Metadata only: a dropped frame is a byte count, never its content.
                log.debug("aria live text frame dropped: bytes={}", bytes);
                return;
            }
            if (bytes > MAX_FRAME_MESSAGE_BYTES) {
                // Past the envelope 256 KiB of base64 can occupy, so it is refused before
                // any parse and the socket stays open for the next (legal) frame.
                log.debug("aria live frame envelope refused: bytes={}", bytes);
                sendError(live, ERROR_FRAME_TOO_LARGE, false, ERROR_MESSAGE_FRAME_ENVELOPE);
                return;
            }
        }
        JsonNode frame;
        try {
            frame = json.readTree(payload);
        } catch (IOException e) {
            refuseOrDrop(live);
            return;
        }
        if (frame == null || !frame.isObject()) {
            refuseOrDrop(live);
            return;
        }
        String type = frame.path("type").asText("");
        if (bytes > MAX_TEXT_FRAME_BYTES && !"frame".equals(type)) {
            // The probe reads the first "type" key while Jackson keeps the last, so the
            // 64 KiB cap is enforced again on the message that was actually parsed.
            log.debug("aria live text frame dropped: bytes={}", bytes);
            return;
        }
        if (!live.helloSeen()) {
            if ("mic".equals(type)) {
                // The phone mirrors its mic state before hello (observed live 2026-11-24).
                // hello carries the authoritative mic flag, so the early frame is ignored
                // rather than refused; every other non-hello frame still closes 4002.
                return;
            }
            if ("ar".equals(type)) {
                // The phone may declare its AR mode before hello (spec X17, D5). There is no
                // bridge to forward it to yet, so it is remembered and carried in the bridge
                // hello; a malformed one is ignored like a duplicate, never a close.
                Boolean ar = arState(frame);
                if (ar != null) {
                    live.arOn(ar);
                }
                return;
            }
            if (!"hello".equals(type) || !live.claimHello() || !validHello(frame)) {
                reject(live);
                return;
            }
            acceptHello(live, frame);
            return;
        }
        route(live, type, frame);
    }

    @Override
    protected void handleBinaryMessage(WebSocketSession session, BinaryMessage message) {
        LiveSession live = registry.get(session.getId());
        if (live == null) {
            return;
        }
        int bytes = message.getPayloadLength();
        if (bytes > MAX_BINARY_FRAME_BYTES) {
            log.debug("aria live binary frame dropped: bytes={}", bytes);
            return;
        }
        LiveBridge bridge = live.bridge();
        if (bridge == null) {
            return;
        }
        if (!live.micOn()) {
            log.debug("aria live binary frame dropped: mic_off bytes={}", bytes);
            return;
        }
        ByteBuffer payload = message.getPayload();
        byte[] pcm = new byte[bytes];
        payload.duplicate().get(pcm);
        bridge.sendBinary(pcm);
        // Only audio the provider actually received counts towards an image commit.
        live.audioSent(pcm.length);
    }

    @Override
    public void afterConnectionClosed(WebSocketSession session, CloseStatus status) {
        LiveSession live = registry.remove(session.getId());
        if (live == null) {
            return;
        }
        live.cancelHelloDeadline();
        live.markClosed();
        transcripts().forget(live);
        if (dispatches != null) {
            // The socket is gone: its child runs' frames have no reader, and their timers
            // must not fire into a closed socket. The runs themselves keep going.
            dispatches.removeSocket(live);
        }
        // The park is released before the child is reaped: a call the bridge is waiting on
        // is answered on its stdin, and closing the child first would drop that last line.
        releasePark(live);
        reap(live);
        log.debug("aria live socket closed: code={}", status.getCode());
    }

    @PreDestroy
    void shutdown() {
        deadlines.shutdownNow();
        backups.shutdownNow();
    }

    /** The registry this handler owns, so a later router can find a run's socket. */
    LiveSessionRegistry registry() {
        return registry;
    }

    // --- hello and ready ------------------------------------------------------------------

    private void acceptHello(LiveSession live, JsonNode hello) {
        live.cancelHelloDeadline();
        live.bindConversation(hello.path("conversationId").asText());
        live.micOn(hello.path("mic").asBoolean(true));
        JsonNode ar = hello.get("ar");
        if (ar != null && ar.isBoolean()) {
            // The phone's own AR state on reconnect (spec D5). A hello without the field
            // keeps whatever an `ar` frame before it declared.
            live.arOn(ar.booleanValue());
        }
        JsonNode arCommit = hello.get("arCommit");
        if (arCommit != null && arCommit.isBoolean()) {
            // The phone drives every AR turn itself, first look included (D5 amendment):
            // skip the commit guard so the handshake already runs with no turn detection.
            live.arCommit(arCommit.booleanValue());
        }
        // The client kind (web / phone / glasses) is metadata only and optional: a hello that
        // omits it, or names something newer than this build, is accepted exactly the same.
        live.client(LiveFrames.client(hello));
        // Phase 5.1: the live approval posture is declared per socket and re-declared on
        // reconnect; an unknown value is ask, never an error.
        JsonNode approvalMode = hello.get("approvalMode");
        applyApprovalMode(live, ApprovalMode.parse(
                approvalMode != null && approvalMode.isTextual() ? approvalMode.asText() : null));
        live.clientAddress(clientAddress(live));
        // The opening turn starts empty: no frame, no audio of its own, no backup candidate.
        live.beginTurn();
        live.beginBackupTurn();
        send(live, ready(live));
        log.debug("aria live hello accepted");
        if (live.offerSubprotocol() != null && !PROTOCOL.equals(live.ws().getAcceptedProtocol())) {
            // Refused by what Spring actually accepted, not by the raw header: a
            // client offering "aria-live.v1, x" was served aria-live.v1 and stays
            // open (spec L3), while an offer the server could not honour gets its
            // ready frame and then a clean 4002. No child is spawned for this.
            close(live, CLOSE_PROTOCOL, ERROR_CAPABILITY_MISMATCH);
            return;
        }
        supersedeOlder(live);
        try {
            live.bridge(bridges.open(live, new BridgeListener(live)));
            if (live.closed()) {
                // The hello deadline fired while the child was starting: the socket is
                // gone, so the child must go with it rather than outlive its only reader.
                reap(live);
                return;
            }
            live.bridge().send(bridgeHello(live));
        } catch (RuntimeException e) {
            // The reason is a class name only: a failure message could carry a path or a
            // credential fragment, and none of it belongs in a log line.
            log.debug("aria live bridge unavailable: reason={}", e.getClass().getSimpleName());
            bridgeUnavailable(live);
        }
    }

    /**
     * One conversation has one live socket (2026-12-02): a newer validated socket closes
     * the older one with 4003 so the two sessions cannot both run the same conversation
     * and split the phone's state. The old socket's bridge is reaped by its own close.
     */
    private void supersedeOlder(LiveSession live) {
        String conversationId = live.conversationId();
        if (conversationId == null || conversationId.isBlank()) {
            return;
        }
        for (LiveSession other : List.copyOf(registry.all())) {
            if (other != live && !other.closed()
                    && conversationId.equals(other.conversationId())) {
                close(other, CLOSE_SUPERSEDED, ERROR_SUPERSEDED);
                log.debug("aria live socket superseded: conversation={}", conversationId);
            }
        }
    }

    /** {@code {"type":"hello","v":1,"conversationId":…,"context":[…]}} — spec Task 2 Step 4. */
    private String bridgeHello(LiveSession live) {
        List<LiveContextSource.Entry> entries;
        try {
            List<LiveContextSource.Entry> seeded = context.context(live.conversationId());
            entries = seeded == null ? List.of() : seeded;
        } catch (RuntimeException e) {
            log.debug("aria live context unavailable: reason={}", e.getClass().getSimpleName());
            entries = List.of();
        }
        Map<String, Object> hello = new LinkedHashMap<>();
        hello.put("type", "hello");
        hello.put("v", HELLO_VERSION);
        hello.put("conversationId", live.conversationId());
        // The AR mode the bridge configures its provider session from (spec D4, D5) and
        // whether the phone drives its own turns from the first look (D5 amendment).
        hello.put("ar", live.arOn());
        hello.put("arCommit", live.arCommit());
        // Issue #166: the model must know a mode that already settles approvals, or it
        // speaks an ask the server decided before the card could appear.
        hello.put("approvalMode", live.effectiveApprovalMode(Instant.now()).wireName());
        if (live.client() != null) {
            // Omitted for a hello that declared no kind, so an old bridge sees the shape it knew.
            hello.put("client", live.client());
        }
        hello.put("context", entries);
        try {
            return json.writeValueAsString(hello);
        } catch (JsonProcessingException e) {
            // The context is plain strings; this cannot happen. Say hello without it
            // rather than fail the socket over a seed.
            log.debug("aria live hello not serializable");
            return "{\"type\":\"hello\",\"v\":" + HELLO_VERSION + ",\"conversationId\":"
                    + quote(live.conversationId()) + ",\"ar\":" + live.arOn()
                    + ",\"arCommit\":" + live.arCommit() + ",\"context\":[]}";
        }
    }

    private Map<String, Object> ready(LiveSession live) {
        Map<String, Object> ready = new LinkedHashMap<>();
        ready.put("type", "ready");
        ready.put("v", HELLO_VERSION);
        ready.put("sessionId", live.id());
        ready.put("model", MODEL);
        ready.put("modalities", List.of("text", "audio"));
        ready.put("maxSessionSec", properties.maxSessionSeconds());
        // The acknowledgement the phone waits for before its first AR look: this socket's
        // bridge is started in manual mode (D5 amendment).
        ready.put("arCommit", live.arCommit());
        // The accepted live approval posture (Phase 5.1); an expired window reads as ask.
        ready.put("approvalMode", live.effectiveApprovalMode(Instant.now()).wireName());
        ready.put("approvalModeExpiresAt", approvalModeExpiresAt(live));
        return ready;
    }

    // --- phone frames after hello ---------------------------------------------------------

    private void route(LiveSession live, String type, JsonNode frame) {
        switch (type) {
            case "hello" -> reject(live);
            case "text" -> {
                Map<String, Object> text = new LinkedHashMap<>();
                String typed = frame.path("text").asText("");
                text.put("type", "text");
                text.put("text", typed);
                // Issue #166: a typed turn has no input_transcript to hold; the frame is
                // the user line the conversation timeline records.
                transcripts().holdUser(live, live.conversationId(), typed);
                forward(live, text);
            }
            case "mic" -> {
                boolean on = frame.path("on").asBoolean(true);
                live.micOn(on);
                Map<String, Object> mic = new LinkedHashMap<>();
                mic.put("type", "mic");
                mic.put("on", on);
                forward(live, mic);
            }
            case "cancel" -> forward(live, Map.of("type", "cancel"));
            case "ar" -> ar(live, frame);
            case "approvalMode" -> approvalMode(live, frame);
            case "frame" -> acceptFrame(live, frame);
            case "commit" -> commit(live, frame);
            default -> log.debug("aria live phone frame dropped: type={}", type.isBlank() ? "absent" : type);
        }
    }

    /**
     * A mid-session mode change (Phase 5.1), validated exactly like the hello declaration and
     * echoed back so the phone can show what the server runs.
     */
    private void approvalMode(LiveSession live, JsonNode frame) {
        JsonNode mode = frame.get("mode");
        applyApprovalMode(live, ApprovalMode.parse(
                mode != null && mode.isTextual() ? mode.asText() : null));
        Map<String, Object> echo = new LinkedHashMap<>();
        echo.put("type", "approvalMode");
        echo.put("v", HELLO_VERSION);
        echo.put("mode", live.effectiveApprovalMode(Instant.now()).wireName());
        echo.put("approvalModeExpiresAt", approvalModeExpiresAt(live));
        send(live, echo);
        // Issue #166: carry the settled mode down to the bridge so the instructions in
        // force match what the server actually does.
        if (live.bridge() != null) {
            live.bridge().send("{\"type\":\"mode\",\"mode\":\"" + echo.get("mode") + "\"}");
        }
    }

    /** Absolute expiry for a non-ask mode, epoch ms; null when the socket runs ask. */
    private static Long approvalModeExpiresAt(LiveSession live) {
        ApprovalMode effective = live.effectiveApprovalMode(Instant.now());
        return effective == ApprovalMode.ASK || live.approvalModeExpiresAt() == null
                ? null : live.approvalModeExpiresAt().toEpochMilli();
    }

    private void applyApprovalMode(LiveSession live, ApprovalMode mode) {
        live.approvalMode(mode, mode.settlesPolicy()
                ? Instant.now().plusMillis(approvalModeWindowMs) : null);
    }

    /** The client address for the audit line; trusted-proxy handling stays in the resolver. */
    private static String clientAddress(LiveSession live) {
        try {
            var remote = live.ws() == null ? null : live.ws().getRemoteAddress();
            return remote == null || remote.getAddress() == null
                    ? null : remote.getAddress().getHostAddress();
        } catch (RuntimeException e) {
            return null;
        }
    }

    private void acceptFrame(LiveSession live, JsonNode frame) {
        LiveFrameValidator.Result result = LiveFrameValidator.validate(
                frame.path("mime").asText(null), frame.path("dataBase64").asText(null));
        if (result.failure() == LiveFrameValidator.Failure.TOO_LARGE) {
            // Not retryable: the phone must shrink the frame, never resend the same bytes
            // (contract error table). The envelope refusal above answers identically.
            sendError(live, ERROR_FRAME_TOO_LARGE, false, ERROR_MESSAGE_FRAME_TOO_LARGE);
            return;
        }
        if (!result.accepted()) {
            sendError(live, ERROR_FRAME_INVALID, true, ERROR_MESSAGE_FRAME_INVALID);
            return;
        }
        if (live.bridge() == null) {
            // A frame that cannot cross is not the turn's frame: claiming it would refuse
            // the phone's next (real) frame and leave a commit announcing an image the
            // bridge never saw.
            log.debug("aria live phone frame dropped: no bridge");
            return;
        }
        if (!live.claimFrame()) {
            // One frame per turn (spec D8): the turn's frame already stands, so this one is
            // refused rather than replacing it. Not retryable — the phone resends next turn.
            sendError(live, ERROR_FRAME_INVALID, false, ERROR_MESSAGE_FRAME_ONE_PER_TURN);
            return;
        }
        if (properties.directLocatorEnabled()) {
            // The direct locator's question (spec D6): the turn's own bytes, kept in memory
            // only and dropped at the turn end. Storing them needs no second decode — the
            // validator already decoded the frame it accepted.
            live.backupFrame(result.jpeg());
        }
        // Straight down: the bridge holds the pending image until the utterance's commit
        // (spec X10), so nothing is buffered here and an uncommitted frame dies with the
        // bridge's own turn.
        Map<String, Object> image = new LinkedHashMap<>();
        image.put("type", "image");
        image.put("dataBase64", frame.path("dataBase64").asText());
        if (!forward(live, image)) {
            // The claim follows the forward: a frame that never crossed is owed to the
            // phone rather than counted against it.
            live.releaseFrame();
        }
    }

    /**
     * The phone's AR capability (spec X17): {@code {"type":"ar","v":1,"on":bool}}. It is
     * remembered for the socket's life (hello carries it into a reconnect) and forwarded
     * so the bridge reconfigures its turn detection in place (spec D4). A frame that is
     * not this protocol's version, or whose {@code on} is not a boolean, is ignored — it
     * is an optional capability, and a stale build must not lose the socket over it.
     */
    private void ar(LiveSession live, JsonNode frame) {
        Boolean on = arState(frame);
        if (on == null) {
            log.debug("aria live phone frame dropped: type=ar");
            return;
        }
        live.arOn(on);
        Map<String, Object> ar = new LinkedHashMap<>();
        ar.put("type", "ar");
        ar.put("on", on);
        forward(live, ar);
    }

    /** @return the requested AR state; null when the frame is not a valid {@code ar} frame */
    private static Boolean arState(JsonNode frame) {
        if (frame.path("v").asInt(-1) != HELLO_VERSION) {
            return null;
        }
        JsonNode on = frame.get("on");
        return on != null && on.isBoolean() ? on.booleanValue() : null;
    }

    private void commit(LiveSession live, JsonNode frame) {
        boolean wantsImage = frame.path("image").asBoolean(false);
        // The commit closes its turn whether or not it is forwarded: the audio it names
        // belongs to the turn it ends, and the utterance it starts owns its own question.
        // In the AR order the frame follows this commit, so it is stamped to this utterance.
        boolean audioSeen = live.closeTurn();
        live.beginUtterance();
        if (wantsImage && !audioSeen) {
            // The provider rejects an image-only commit (spec D4/D8). Nothing is forwarded:
            // neither the commit nor an image the bridge would append with no audio.
            sendError(live, ERROR_FRAME_INVALID, false, ERROR_MESSAGE_IMAGE_COMMIT_AUDIO);
            return;
        }
        // The flag travels exactly as the phone sent it (spec D4 AR ordering): the phone
        // sends commit{image:true} at speech_end and its frame ~150 ms later, so Java must
        // not rewrite the flag from what it has already seen. The bridge (Task 3) holds
        // the commit for that frame, and a commit{image:false} passes through unchanged.
        Map<String, Object> commit = new LinkedHashMap<>();
        commit.put("type", "commit");
        commit.put("image", wantsImage);
        forward(live, commit);
    }

    /** @return true when the line reached the bridge; false when there was none or it could not be built */
    private boolean forward(LiveSession live, Map<String, Object> message) {
        LiveBridge bridge = live.bridge();
        if (bridge == null) {
            return false;
        }
        try {
            bridge.send(json.writeValueAsString(message));
            return true;
        } catch (JsonProcessingException e) {
            log.debug("aria live bridge frame not serializable");
            return false;
        }
    }

    // --- bridge → phone -------------------------------------------------------------------

    private final class BridgeListener implements LiveBridgeListener {

        private final LiveSession live;
        /**
         * The code of the last {@code error} event that crossed this socket; null before
         * the first. A failed reopen sends {@code session_expired} and then
         * {@code fatal{4012}}: the fatal repeats an error the phone already heard, so only
         * that repetition is suppressed. A fatal that names a *different* failure still
         * owes the phone its own reason — a stale error is not the current one.
         */
        private final AtomicReference<String> lastErrorCode = new AtomicReference<>();

        BridgeListener(LiveSession live) {
            this.live = live;
        }

        @Override
        public void onControl(String payload) {
            String type = eventType(payload);
            if ("error".equals(type)) {
                // The code only: the provider's text can quote the request and never
                // reaches a log line. This closes the "silent provider error" diagnosis gap.
                log.debug("aria live control error: code={}", eventCode(payload));
            }
            if ("speech_end".equals(type)) {
                // The bridge's turn end is the phone's next turn: the frame it may attach
                // and the audio its image commit needs are both counted from here. The next
                // utterance also asks its own question, so the backup's transcript resets —
                // unless the phone's own commit already opened this utterance, in which case
                // this is the same boundary and the commit's frame stays attached.
                transcripts().beginTurn(live);
                live.beginTurn();
                live.speechEnded();
            }
            if ("input_transcript".equals(type)) {
                // The backup locator's question (spec D6): only the final transcript counts,
                // and it is held on the socket, never logged.
                finalTranscript(live, payload);
                persistTranscript(live, type, payload);
            }
            if ("output_transcript".equals(type)) {
                // Issue #166: the answered turn's spoken text, for the conversation timeline.
                persistTranscript(live, type, payload);
            }
            if ("ar_render".equals(type)) {
                // The display tool's audit trace (spec D2): the render id and nothing else.
                // The label, the caption and the box stay on the wire — never in a log line.
                // This turn already has its render, so the direct backup must not add one.
                live.renderForwarded();
                log.debug("aria live -> phone ar_render: renderId={}", renderId(payload));
            }
            String code = errorCode(payload);
            if (code != null) {
                lastErrorCode.set(code);
            }
            log.debug("aria live -> phone control: type={}", type);
            sendRaw(live, payload);
        }

        @Override
        public void onAudio(byte[] pcm) {
            sendBinary(live, pcm);
        }

        @Override
        public void onToolCall(String json) {
            try {
                toolCalls.onToolCall(live, json);
            } catch (RuntimeException e) {
                log.debug("aria live tool call sink failed: reason={}", e.getClass().getSimpleName());
            }
        }

        @Override
        public void onTurnDone() {
            try {
                toolCalls.onTurnDone(live);
            } catch (RuntimeException e) {
                log.debug("aria live turn-end sink failed: reason={}", e.getClass().getSimpleName());
            }
            backup(live);
        }

        @Override
        public void onFatal(int code) {
            log.debug("aria live bridge fatal: code={}", code);
            Fatal fatal = Fatal.of(code);
            // Exactly one error per failure: the fatal's own code is the only error it may
            // consider already delivered, and the compare-and-set keeps two concurrent
            // fatals from both sending.
            String previous = lastErrorCode.getAndSet(fatal.errorCode());
            fatal(live, fatal, !fatal.errorCode().equals(previous));
        }

        @Override
        public void onExit(int code) {
            log.debug("aria live bridge exited: code={}", code);
            if (!live.closed()) {
                // The child died under an open socket: say why, then 1011 (spec close codes).
                bridgeUnavailable(live);
            }
        }

        /** @return the code of a phone {@code error} event, or null when this is not one */
        private String errorCode(String payload) {
            try {
                JsonNode event = json.readTree(payload == null ? "" : payload);
                if (event == null || !"error".equals(event.path("type").asText(""))) {
                    return null;
                }
                return event.path("code").asText("");
            } catch (IOException e) {
                return null;
            }
        }
    }

    // --- sending and closing --------------------------------------------------------------

    private void send(LiveSession live, Map<String, Object> payload) {
        frames.toPhone(live, payload);
    }


    /** The event type only: a log line never carries a payload. */
    /** The stable error code of a bridge error control; bounded, never the message. */
    String eventCode(String payload) {
        try {
            String code = json.readTree(payload).path("code").asText("?");
            return code.length() > 32 ? code.substring(0, 32) : code;
        } catch (Exception e) {
            return "unparseable";
        }
    }

    private String eventType(String payload) {
        try {
            return json.readTree(payload).path("type").asText("?");
        } catch (Exception e) {
            return "unparseable";
        }
    }

    /** The {@code ar_render} audit id only: null when the line carries none. */
    private String renderId(String payload) {
        try {
            JsonNode event = json.readTree(payload == null ? "" : payload);
            return event == null ? null : event.path("renderId").asText(null);
        } catch (IOException e) {
            return null;
        }
    }

    // --- the direct backup locator (spec D6) ----------------------------------------------

    /** Keeps the turn's final input transcript; deltas and unreadable controls are ignored. */
    private void finalTranscript(LiveSession live, String payload) {
        try {
            JsonNode event = json.readTree(payload == null ? "" : payload);
            if (event != null && event.path("final").asBoolean(false)) {
                live.backupTranscript(event.path("text").asText(""));
            }
        } catch (IOException e) {
            // Not a transcript this class can read: the backup simply does not arm.
        }
    }

    /**
     * Issue #166: records the turn's final transcripts. A turn that answered without a tool
     * call has no run, so the conversation timeline would otherwise lose it.
     */
    private void persistTranscript(LiveSession live, String type, String payload) {
        LiveTranscriptService service = transcripts();
        if (service == LiveTranscriptService.NONE) {
            return;
        }
        try {
            JsonNode event = json.readTree(payload == null ? "" : payload);
            if (!event.path("final").asBoolean(false)) {
                return;
            }
            String text = event.path("text").asText("");
            if ("input_transcript".equals(type)) {
                service.holdUser(live, live.conversationId(), text);
            } else {
                service.holdAssistant(live, live.conversationId(), text);
            }
        } catch (IOException e) {
            // Not a transcript this class can read: nothing is recorded.
        }
    }

    /**
     * The turn-end backup (spec D6): a turn that carried a frame and a look-intent question
     * and rendered nothing gets one direct locator call, off the bridge's thread. The spoken
     * turn is untouched — nothing here writes to the bridge, waits on the phone, or delays a
     * control — and a failure, a timeout or a late answer is silent. The turn's own frame and
     * transcript are dropped here whatever the outcome.
     */
    private void backup(LiveSession live) {
        LiveSession.Backup pending = live.claimBackup();
        try {
            if (pending == null || !properties.directLocatorEnabled()
                    || !LOOK_INTENT.matcher(pending.transcript()).find()) {
                return;
            }
            backups.execute(() -> locate(live, pending));
        } finally {
            live.endBackupTurn();
        }
    }

    /** Runs one direct lookup and, if it still belongs to the turn, forwards its render. */
    private void locate(LiveSession live, LiveSession.Backup pending) {
        long started = System.nanoTime();
        Optional<LiveLocator.Render> render;
        try {
            render = locator.locate(pending.transcript(), pending.frame());
        } catch (RuntimeException e) {
            log.debug("aria live direct locator failed: reason={}", e.getClass().getSimpleName());
            return;
        }
        if (render == null || render.isEmpty() || !live.claimBackupRender(pending.turn())) {
            return;
        }
        String renderId = UUID.randomUUID().toString();
        frames.toPhone(live, LiveFrames.arRender(renderId, render.get()));
        // The backup's audit trace: its id, its source and its cost — never the box or the
        // words, and never the provider's answer.
        log.debug("aria live -> phone ar_render: renderId={} source=direct ms={}", renderId,
                (System.nanoTime() - started) / 1_000_000);
    }

    private void sendRaw(LiveSession live, String payload) {
        frames.toPhoneRaw(live, payload);
    }

    private void sendBinary(LiveSession live, byte[] pcm) {
        if (live.closed() || pcm == null || pcm.length == 0) {
            return;
        }
        synchronized (live.lock()) {
            try {
                live.ws().sendMessage(new BinaryMessage(pcm));
            } catch (IOException | IllegalStateException e) {
                log.debug("aria live binary send failed");
            }
        }
    }

    private void sendError(LiveSession live, String code, boolean retryable, String message) {
        Map<String, Object> error = new LinkedHashMap<>();
        error.put("type", "error");
        error.put("v", HELLO_VERSION);
        error.put("code", code);
        error.put("retryable", retryable);
        error.put("message", message);
        send(live, error);
    }

    /** {@code bridge_internal}, retryable, then 1011 — every way the bridge can be missing. */
    private void bridgeUnavailable(LiveSession live) {
        sendError(live, ERROR_BRIDGE_INTERNAL, true, ERROR_MESSAGE_BRIDGE_UNAVAILABLE);
        close(live, CLOSE_BRIDGE, ERROR_BRIDGE_INTERNAL);
    }

    /**
     * A bridge {@code fatal} (spec X9): the code names both the close the phone sees and the
     * error frame that explains it. The error is sent unless the same error already crossed
     * this socket — a failed reopen emits {@code session_expired} itself, then
     * {@code fatal{4012}}, and the contract forbids a second error for one failure.
     */
    private void fatal(LiveSession live, Fatal fatal, boolean errorOwed) {
        if (errorOwed) {
            sendError(live, fatal.errorCode(), fatal.retryable(), fatal.message());
        }
        close(live, fatal.closeCode(), fatal.errorCode());
    }

    /** The fatal close codes the bridge contract names, mapped to the phone's error set. */
    record Fatal(int closeCode, String errorCode, boolean retryable, String message) {

        static Fatal of(int code) {
            return switch (code) {
                case CLOSE_AUTH -> new Fatal(CLOSE_AUTH, ERROR_AUTH_FAILED, false, ERROR_MESSAGE_AUTH_FAILED);
                case CLOSE_PROTOCOL ->
                        new Fatal(CLOSE_PROTOCOL, ERROR_CAPABILITY_MISMATCH, false, ERROR_MESSAGE_CAPABILITY);
                case CLOSE_SESSION_EXPIRED ->
                        new Fatal(CLOSE_SESSION_EXPIRED, ERROR_SESSION_EXPIRED, true, ERROR_MESSAGE_SESSION_EXPIRED);
                // 1011 and anything a bridge should not have sent: the retryable internal failure.
                default -> new Fatal(CLOSE_BRIDGE, ERROR_BRIDGE_INTERNAL, true, ERROR_MESSAGE_BRIDGE_UNAVAILABLE);
            };
        }
    }

    /** {@code capability_mismatch} then 4002: the hello-side refusal. */
    private void reject(LiveSession live) {
        refuse(live, ERROR_MESSAGE_HELLO_REJECTED);
    }

    private void refuseOrDrop(LiveSession live) {
        if (live.helloSeen()) {
            log.debug("aria live phone frame dropped: unparseable");
            return;
        }
        reject(live);
    }

    private void refuse(LiveSession live, String message) {
        sendError(live, ERROR_CAPABILITY_MISMATCH, false, message);
        close(live, CLOSE_PROTOCOL, ERROR_CAPABILITY_MISMATCH);
    }

    private void close(LiveSession live, int code, String reason) {
        live.cancelHelloDeadline();
        if (!live.markClosed()) {
            return;
        }
        // As in the container's own close callback: answer the held call while the child
        // can still read it, then reap.
        releasePark(live);
        reap(live);
        try {
            live.ws().close(new CloseStatus(code, reason));
        } catch (IOException | IllegalStateException e) {
            log.debug("aria live close failed");
        }
    }

    /**
     * No park may outlive the socket that answers it: a WAITING_INPUT run whose socket is
     * gone has no finalize and no approval route left. Idempotent — both the close path
     * here and the container's own close callback release it, and the second release is a
     * no-op.
     */
    private void releasePark(LiveSession live) {
        try {
            toolCalls.onClosed(live);
        } catch (RuntimeException e) {
            log.debug("aria live close sink failed: reason={}", e.getClass().getSimpleName());
        }
    }

    /** No socket close may leave a child behind (spec §Deployment). */
    private void reap(LiveSession live) {
        LiveBridge bridge = live.bridge();
        if (bridge == null) {
            return;
        }
        try {
            bridge.close();
        } catch (RuntimeException e) {
            log.debug("aria live bridge close failed: reason={}", e.getClass().getSimpleName());
        }
    }

    private void expireHello(LiveSession live) {
        if (!live.closed()) {
            log.debug("aria live hello deadline missed");
            // Same shape as the invalid-hello refusal: say why, then close.
            refuse(live, ERROR_MESSAGE_HELLO_DEADLINE);
        }
    }

    // --- validation -----------------------------------------------------------------------

    private static boolean validHello(JsonNode hello) {
        if (hello.path("v").asInt(-1) != HELLO_VERSION) {
            return false;
        }
        String conversationId = hello.path("conversationId").asText("");
        if (conversationId.isBlank() || conversationId.length() > MAX_CONVERSATION_ID_LENGTH) {
            return false;
        }
        JsonNode audio = hello.path("audio");
        return audio.path("inRate").asInt(-1) == IN_RATE
                && audio.path("outRate").asInt(-1) == OUT_RATE
                && AUDIO_FORMAT.equals(audio.path("format").asText(""))
                && audio.path("channels").asInt(-1) == CHANNELS;
    }

    /**
     * The cheap type probe an oversized text frame gets: it reads only up to {@code type},
     * so a 300 KiB blob is classified without materialising its base64 value. A frame the
     * probe cannot read is not a {@code frame}. It reads the first {@code type} key while
     * Jackson keeps the last, so the caller re-checks the parsed type before trusting it.
     */
    private String probeType(String payload) {
        try (JsonParser parser = json.getFactory().createParser(payload)) {
            if (parser.nextToken() != JsonToken.START_OBJECT) {
                return "";
            }
            while (parser.nextToken() == JsonToken.FIELD_NAME) {
                String name = parser.currentName();
                JsonToken value = parser.nextToken();
                if ("type".equals(name)) {
                    return parser.getValueAsString("");
                }
                if (value != null && value.isStructStart()) {
                    parser.skipChildren();
                }
            }
        } catch (IOException e) {
            return "";
        }
        return "";
    }

    private static String attribute(WebSocketSession session, String name) {
        Object value = session.getAttributes().get(name);
        return value instanceof String text ? text : null;
    }

    private static String quote(String value) {
        if (value == null) {
            return "\"\"";
        }
        StringBuilder quoted = new StringBuilder("\"");
        for (char c : value.toCharArray()) {
            if (c == '"' || c == '\\') {
                quoted.append('\\');
            }
            quoted.append(c);
        }
        return quoted.append('"').toString();
    }
}
