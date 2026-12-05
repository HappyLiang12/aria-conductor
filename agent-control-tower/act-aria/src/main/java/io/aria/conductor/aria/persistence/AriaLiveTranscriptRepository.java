package io.aria.conductor.aria.persistence;

import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;

public interface AriaLiveTranscriptRepository extends JpaRepository<AriaLiveTranscriptEntity, String> {

    List<AriaLiveTranscriptEntity> findByConversationIdOrderByCreatedAtAsc(String conversationId);

    void deleteByConversationId(String conversationId);
}
