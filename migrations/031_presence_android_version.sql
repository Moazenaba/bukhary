-- The phone app's own version and when it was last opened, kept apart from the last platform seen:
-- someone who opens the website after the app keeps their app version on record.
ALTER TABLE user_presence ADD COLUMN IF NOT EXISTS android_version text;
ALTER TABLE user_presence ADD COLUMN IF NOT EXISTS android_seen_at timestamptz;
UPDATE user_presence SET android_version = app_version, android_seen_at = last_seen_at
 WHERE platform = 'android' AND android_version IS NULL;
