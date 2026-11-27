ALTER TABLE messages
  ADD COLUMN author_avatar_json TEXT CHECK (
    author_avatar_json IS NULL
    OR (json_valid(author_avatar_json) AND json_type(author_avatar_json) = 'object')
  );
