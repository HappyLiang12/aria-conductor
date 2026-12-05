package io.aria.conductor.aria.live;

import io.aria.conductor.aria.persistence.AriaLiveTranscriptEntity;
import io.aria.conductor.aria.persistence.AriaLiveTranscriptRepository;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Issue #166: persists a live turn the first loop answered without dispatching. A turn that
 * dispatched already has a run whose trajectory replays it, so it is left to the run.
 *
 * <p>State is per socket and never crosses turns: {@link #beginTurn} drops whatever a
 * previous turn held. The hooks are called from the socket's bridge-reader thread; the
 * per-socket state object serializes them.
 */
@Service
public class LiveTranscriptService {

    /** The absence of this collaborator (direct-instantiation handlers keep no transcripts). */
    public static final LiveTranscriptService NONE = new LiveTranscriptService(null);

    private final AriaLiveTranscriptRepository repository;
    private final Clock clock;
    private final Map<Object, Turn> turns = new ConcurrentHashMap<>();

    @Autowired
    public LiveTranscriptService(AriaLiveTranscriptRepository repository) {
        this(repository, Clock.systemUTC());
    }

    LiveTranscriptService(AriaLiveTranscriptRepository repository, Clock clock) {
        this.repository = repository;
        this.clock = clock;
    }

    /** A new turn boundary (speech end): nothing from the previous turn carries over. */
    public void beginTurn(Object socket) {
        turns.put(socket, new Turn());
    }

    /**
     * The turn's final input transcript, written at once: a client that dies (RST, process
     * kill) never reaches a boundary, and the utterance must still replay.
     */
    @Transactional
    public void holdUser(Object socket, String conversationId, String text) {
        if (text == null || text.isBlank() || repository == null) {
            return;
        }
        Turn turn = turns.computeIfAbsent(socket, key -> new Turn());
        synchronized (turn) {
            turn.userSeen = true;
            repository.save(new AriaLiveTranscriptEntity(
                    conversationId, "user", text, clock.instant()));
        }
    }

    /**
     * The turn's final output transcript. A turn that called a tool is its run's to replay;
     * an answered turn is recorded here, user line first when one was held.
     */
    @Transactional
    public void holdAssistant(Object socket, String conversationId, String text) {
        if (text == null || text.isBlank() || repository == null) {
            return;
        }
        Turn turn = turns.get(socket);
        if (turn == null) {
            return;
        }
        synchronized (turn) {
            if (!turn.userSeen) {
                // An answer with no user speech (a system-injected line) is not a
                // conversation turn.
                return;
            }
            turn.assistantPersisted = true;
            repository.save(new AriaLiveTranscriptEntity(
                    conversationId, "assistant", text, clock.instant()));
        }
    }

    /** The socket is gone: its turn state goes with it (the user line is already written). */
    public void forget(Object socket) {
        turns.remove(socket);
    }

    private static final class Turn {
        boolean userSeen;
        boolean assistantPersisted;
    }
}
