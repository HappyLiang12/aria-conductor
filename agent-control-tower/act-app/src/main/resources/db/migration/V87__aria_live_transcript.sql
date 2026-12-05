-- V87: live turn transcripts (issue #166).
-- A live turn the first loop answered without dispatching creates no run, so its user
-- and assistant text had no home and the conversation timeline could not replay it.

CREATE TABLE aria_live_transcript (
    id VARCHAR(36) PRIMARY KEY,
    conversation_id VARCHAR(36) NOT NULL,
    role VARCHAR(16) NOT NULL,
    content TEXT NOT NULL,
    created_at TIMESTAMP NOT NULL
);

CREATE INDEX idx_live_transcript_conversation
    ON aria_live_transcript(conversation_id, created_at);
