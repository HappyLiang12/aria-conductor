package io.aria.conductor.aria.live;

import io.aria.conductor.aria.persistence.AriaLiveTranscriptEntity;
import io.aria.conductor.aria.persistence.AriaLiveTranscriptRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

/**
 * Issue #166: a live turn the first loop answered without dispatching leaves no run, so
 * the conversation timeline could not replay it. The service records the turn's user and
 * assistant text; a turn that dispatched is left to its run.
 */
class LiveTranscriptServiceTest {

    private AriaLiveTranscriptRepository repository;
    private LiveTranscriptService service;
    private final Object socket = new Object();

    @BeforeEach
    void setUp() {
        repository = mock(AriaLiveTranscriptRepository.class);
        service = new LiveTranscriptService(repository);
    }

    @Test
    void recordsTheUserAndAssistantTextOfAnAnsweredTurn() {
        service.beginTurn(socket);
        service.holdUser(socket, "conv-1", "今日天氣點？");
        service.holdAssistant(socket, "conv-1", "今日多雲，二十度。");

        ArgumentCaptor<AriaLiveTranscriptEntity> saved =
                ArgumentCaptor.forClass(AriaLiveTranscriptEntity.class);
        verify(repository, org.mockito.Mockito.times(2)).save(saved.capture());
        List<AriaLiveTranscriptEntity> rows = saved.getAllValues();
        assertThat(rows).extracting(AriaLiveTranscriptEntity::getRole)
                .containsExactly("user", "assistant");
        assertThat(rows).extracting(AriaLiveTranscriptEntity::getContent)
                .containsExactly("今日天氣點？", "今日多雲，二十度。");
        assertThat(rows).allMatch(row -> "conv-1".equals(row.getConversationId()));
        assertThat(rows.get(0).getCreatedAt()).isNotNull();
    }

    @Test
    void leavesADispatchedTurnToItsRun() {
        service.beginTurn(socket);
        service.holdUser(socket, "conv-2", "幫我查機票");
        service.noteToolCall(socket);
        service.holdAssistant(socket, "conv-2", "已經叫 agent 查緊。");

        verifyNoInteractions(repository);
    }

    @Test
    void aNewTurnDropsThePreviousTurnsHeldText() {
        service.beginTurn(socket);
        service.holdUser(socket, "conv-3", "半句");
        service.beginTurn(socket);
        service.holdAssistant(socket, "conv-3", "冇對應問題嘅答案");

        verifyNoInteractions(repository);
    }
}
