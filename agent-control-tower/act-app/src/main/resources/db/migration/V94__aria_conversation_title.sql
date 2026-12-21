-- V94: operator-assigned conversation titles (inline rename in the conversation switcher).
-- The switcher otherwise derives a title from the first prompt seed; a row here overrides it.
CREATE TABLE aria_conversation_title (
    conversation_id VARCHAR(36) PRIMARY KEY,
    title VARCHAR(255) NOT NULL,
    updated_at TIMESTAMP NOT NULL
);
