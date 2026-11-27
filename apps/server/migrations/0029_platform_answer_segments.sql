-- Canonical answers are immutable. Freeze the formatting version, not a second
-- copy of their text. Existing pending deliveries retain their original bytes.
ALTER TABLE platform_outbound_intents ADD COLUMN text_delivery_version INTEGER
  CHECK (text_delivery_version IS NULL OR text_delivery_version = 1);
