package io.aria.conductor.aria.persistence;

import jakarta.persistence.*;
import java.time.Instant;
import java.util.UUID;

/**
 * One persisted live turn line (issue #166): a conversation-keyed user/assistant transcript
 * of a turn the first loop answered without dispatching. Turns that dispatched are replayed
 * from their run instead.
 */
@Entity
@Table(name = "aria_live_transcript", indexes = {
        @Index(name = "idx_live_transcript_conversation", columnList = "conversation_id, created_at")
})
public class AriaLiveTranscriptEntity {

    @Id
    @Column(length = 36)
    private String id;

    @Column(name = "conversation_id", nullable = false, length = 36)
    private String conversationId;

    @Column(nullable = false, length = 16)
    private String role;

    @Column(nullable = false, columnDefinition = "TEXT")
    private String content;

    @Column(name = "created_at", nullable = false)
    private Instant createdAt;

    public AriaLiveTranscriptEntity() {
    }

    public AriaLiveTranscriptEntity(String conversationId, String role, String content,
                                    Instant createdAt) {
        this.id = UUID.randomUUID().toString();
        this.conversationId = conversationId;
        this.role = role;
        this.content = content;
        this.createdAt = createdAt;
    }

    public String getId() { return id; }
    public String getConversationId() { return conversationId; }
    public String getRole() { return role; }
    public String getContent() { return content; }
    public Instant getCreatedAt() { return createdAt; }
}
