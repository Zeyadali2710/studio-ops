-- Optional structured record context on a chat message: {"kind":"case"|"decision","id":"<uuid>"}.
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS context jsonb;
