-- Expand step of verified progress: new tables beside the old manual lesson_progress, which keeps working.
BEGIN;

-- Each video's length in whole seconds. The API reads it from Bunny (never from the student's page),
-- so "90% watched" can be checked. Empty until 5h-2 fills it in; made required in the contract step.
ALTER TABLE lesson_videos
    ADD COLUMN duration_seconds integer
    CONSTRAINT lesson_video_duration_is_positive CHECK (duration_seconds > 0);

-- Which seconds of a video a student has played, merged by the database so rewatching never counts twice
-- and skipping leaves a gap. last_report_at lets the server refuse more than 2x real time between reports.
CREATE TABLE video_progress (
    user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    video_id integer NOT NULL REFERENCES lesson_videos(id) ON DELETE CASCADE,
    watched int4multirange NOT NULL DEFAULT '{}',
    last_report_at timestamptz NOT NULL DEFAULT now(),
    completed_at timestamptz,
    PRIMARY KEY (user_id, video_id)
);

-- When a student opened a lesson's notes (the server's clock, so the page can't fake reading time)
-- and when they finished reading them.
CREATE TABLE notes_progress (
    user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    subtopic_id integer NOT NULL REFERENCES subtopics(id) ON DELETE CASCADE,
    opened_at timestamptz NOT NULL DEFAULT now(),
    completed_at timestamptz,
    PRIMARY KEY (user_id, subtopic_id),
    CONSTRAINT notes_completed_after_opened CHECK (completed_at IS NULL OR completed_at >= opened_at)
);

COMMIT;