package io.aria.conductor.aria.persistence;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;

/** Operator-assigned conversation title. Overrides the first-prompt title in the switcher. */
@Entity
@Table(name = "aria_conversation_title")
public class AriaConversationTitleEntity {

    @Id
    @Column(name = "conversation_id", length = 36)
    private String conversationId;

    @Column(nullable = false, length = 255)
    private String title;

    @Column(name = "updated_at", nullable = false)
    private Instant updatedAt;

    public AriaConversationTitleEntity() {
    }

    public AriaConversationTitleEntity(String conversationId, String title, Instant updatedAt) {
        this.conversationId = conversationId;
        this.title = title;
        this.updatedAt = updatedAt;
    }

    public String getConversationId() { return conversationId; }
    public void setConversationId(String conversationId) { this.conversationId = conversationId; }
    public String getTitle() { return title; }
    public void setTitle(String title) { this.title = title; }
    public Instant getUpdatedAt() { return updatedAt; }
    public void setUpdatedAt(Instant updatedAt) { this.updatedAt = updatedAt; }
}
