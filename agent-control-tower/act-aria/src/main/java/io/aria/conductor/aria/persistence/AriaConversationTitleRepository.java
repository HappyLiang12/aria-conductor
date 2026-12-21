package io.aria.conductor.aria.persistence;

import org.springframework.data.jpa.repository.JpaRepository;

import java.util.Collection;
import java.util.List;

public interface AriaConversationTitleRepository extends JpaRepository<AriaConversationTitleEntity, String> {

    List<AriaConversationTitleEntity> findByConversationIdIn(Collection<String> conversationIds);

    void deleteByConversationId(String conversationId);
}
