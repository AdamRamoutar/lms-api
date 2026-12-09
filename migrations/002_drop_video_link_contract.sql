-- Contract step of the Bunny switch: every video is a Bunny video now, so the old link column goes.
-- Run only after the API that no longer reads video_link is live.
BEGIN;

-- Safety guard: stop, and undo everything, if any video still has no Bunny ID.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM lesson_videos WHERE bunny_video_id IS NULL) THEN
        RAISE EXCEPTION 'Some videos have no Bunny video ID yet. Move or remove them first.';
    END IF;
END $$;

ALTER TABLE lesson_videos DROP CONSTRAINT lesson_videos_has_source;
-- Dropping the column also drops its check, lesson_video_link_is_web_address.
ALTER TABLE lesson_videos DROP COLUMN video_link;
ALTER TABLE lesson_videos ALTER COLUMN bunny_video_id SET NOT NULL;

COMMIT;