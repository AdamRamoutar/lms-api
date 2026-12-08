-- Bunny Stream videos, phase 1 of 3: expand.
-- Adds the Bunny video ID beside the old link. The old link becomes optional,
-- but every video must still have one or the other. The running code keeps working, because it still sends a link.
BEGIN;

ALTER TABLE lesson_videos ADD COLUMN bunny_video_id uuid;

ALTER TABLE lesson_videos ALTER COLUMN video_link DROP NOT NULL;

ALTER TABLE lesson_videos
    ADD CONSTRAINT lesson_videos_has_source
    CHECK (bunny_video_id IS NOT NULL OR video_link IS NOT NULL);

COMMIT;