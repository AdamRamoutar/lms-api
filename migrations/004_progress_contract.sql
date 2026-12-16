-- Contract step of verified progress: every video has its length from Bunny, so the database now requires it.
-- Run only after the API without the fill-lengths route is live.
BEGIN;

-- Safety guard: stop, and change nothing, if any video is still missing its length.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM lesson_videos WHERE duration_seconds IS NULL) THEN
        RAISE EXCEPTION 'Some videos have no length yet. Fill them in before running this.';
    END IF;
END $$;

ALTER TABLE lesson_videos ALTER COLUMN duration_seconds SET NOT NULL;

COMMIT;