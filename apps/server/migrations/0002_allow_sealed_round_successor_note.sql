DROP TRIGGER IF EXISTS trg_messages_no_insert_into_sealed_round;

CREATE TRIGGER IF NOT EXISTS trg_messages_no_insert_into_sealed_round
BEFORE INSERT ON messages
WHEN NEW.scope_kind = 'clarification_round'
  AND NEW.message_kind != 'agent_text'
  AND EXISTS (
    SELECT 1
    FROM clarification_rounds
    WHERE id = NEW.clarification_round_id AND status = 'sealed'
  )
BEGIN
  SELECT RAISE(ABORT, 'cannot insert non-agent message into sealed clarification round');
END;
