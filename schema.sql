-- The structure of the Carivo database.
-- A fresh database is built from this file. An existing database is changed with ALTER TABLE, and this file is updated to match.

CREATE TABLE users (
    id SERIAL PRIMARY KEY,
    email VARCHAR(255) UNIQUE NOT NULL,
    password VARCHAR(255) NOT NULL,
    -- Who may do what. New accounts are always students, and admins are made by hand in the database.
    role VARCHAR(20) NOT NULL DEFAULT 'student',
    CONSTRAINT users_role_valid CHECK (role IN ('student', 'admin'))
);

CREATE TABLE levels (
    id SERIAL PRIMARY KEY,
    name VARCHAR(50) UNIQUE NOT NULL
);

-- A CAPE unit is its own subject row, so unit is empty for SEA and CSEC.
CREATE TABLE subjects (
    id SERIAL PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    level_id INTEGER NOT NULL REFERENCES levels(id) ON DELETE CASCADE,
    unit INTEGER CHECK (unit IN (1, 2)),
    description TEXT,
    CONSTRAINT unique_subject_per_level UNIQUE (level_id, name)
);

-- A syllabus is divided into modules (CAPE) or sections (SEA and CSEC). The word shown is chosen in the frontend.
CREATE TABLE modules (
    id SERIAL PRIMARY KEY,
    title VARCHAR(255) NOT NULL,
    position INTEGER NOT NULL,
    subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    CONSTRAINT unique_module_position_per_subject UNIQUE (subject_id, position)
);

CREATE TABLE topics (
    id SERIAL PRIMARY KEY,
    title VARCHAR(255) NOT NULL,
    position INTEGER NOT NULL,
    module_id INTEGER NOT NULL REFERENCES modules(id) ON DELETE CASCADE,
    CONSTRAINT unique_topic_position_per_module UNIQUE (module_id, position)
);

-- A lesson. It can have notes, any number of videos (see lesson_videos), or both. Free lessons can be opened without a subscription.
-- A draft is only for admins, and a lesson is published when it is ready for students.
-- A published lesson must have notes or at least one video. Because that depends on another table, the API enforces it.
CREATE TABLE subtopics (
    id SERIAL PRIMARY KEY,
    title VARCHAR(255) NOT NULL,
    note_content TEXT,
    position INTEGER NOT NULL,
    is_free BOOLEAN NOT NULL DEFAULT FALSE,
    is_published BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
    CONSTRAINT unique_subtopic_position_per_topic UNIQUE (topic_id, position)
);

-- One row per video in a lesson. The title is optional, and position is the order within the lesson.
-- A video is a Bunny Stream video ID. Bunny Stream Video is the old way, kept only until every video has moved to Bunny,
-- and every row must have one or the other.
CREATE TABLE lesson_videos (
    id SERIAL PRIMARY KEY,
    subtopic_id INTEGER NOT NULL REFERENCES subtopics(id) ON DELETE CASCADE,
    title VARCHAR(255),
    bunny_video_id UUID NOT NULL,
    duration_seconds INTEGER NOT NULL,
    position INTEGER NOT NULL,
    CONSTRAINT lesson_video_duration_is_positive CHECK (duration_seconds > 0),
    CONSTRAINT unique_video_position_per_lesson UNIQUE (subtopic_id, position)
);

-- One row means a student has marked a lesson complete. Removing the row marks it incomplete again.
CREATE TABLE lesson_progress (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    subtopic_id INTEGER NOT NULL REFERENCES subtopics(id) ON DELETE CASCADE,
    completed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, subtopic_id)
);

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

-- One question in a lesson's quiz. "choice" questions have rows in quiz_options.
-- "short" questions list the answers that are accepted. The API marks them, ignoring case and spaces.
-- "Exactly one right option" and "options only for choice questions" span rows, so the API checks them.
CREATE TABLE quiz_questions (
    id SERIAL PRIMARY KEY,
    subtopic_id INTEGER NOT NULL REFERENCES subtopics(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    kind VARCHAR(10) NOT NULL,
    prompt TEXT NOT NULL,
    explanation TEXT NOT NULL DEFAULT '',
    accepted_answers TEXT[] NOT NULL DEFAULT '{}',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT quiz_question_kind_valid CHECK (kind IN ('choice', 'short')),
    CONSTRAINT quiz_question_prompt_not_empty CHECK (btrim(prompt) <> ''),
    CONSTRAINT quiz_question_answers_match_kind CHECK (
        (kind = 'short' AND cardinality(accepted_answers) > 0)
        OR (kind = 'choice' AND cardinality(accepted_answers) = 0)
    ),
    CONSTRAINT unique_question_position_per_lesson UNIQUE (subtopic_id, position)
);

-- The options of a multiple choice question, in the order the teacher wrote them (students see them shuffled).
CREATE TABLE quiz_options (
    id SERIAL PRIMARY KEY,
    question_id INTEGER NOT NULL REFERENCES quiz_questions(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    text TEXT NOT NULL,
    is_correct BOOLEAN NOT NULL DEFAULT FALSE,
    CONSTRAINT quiz_option_text_not_empty CHECK (btrim(text) <> ''),
    CONSTRAINT unique_option_position_per_question UNIQUE (question_id, position)
);

-- At most one right option per question. The index only holds the rows where is_correct is true,
-- so a second true row for the same question is refused.
CREATE UNIQUE INDEX one_correct_option_per_question ON quiz_options (question_id) WHERE is_correct;

-- One try at a lesson's quiz. question_ids is the shuffled order, chosen by the server when the attempt starts.
-- score is the number answered right, set when the attempt finishes. Nothing typed or chosen is stored.
CREATE TABLE quiz_attempts (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    subtopic_id INTEGER NOT NULL REFERENCES subtopics(id) ON DELETE CASCADE,
    question_ids INTEGER[] NOT NULL,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ,
    score INTEGER,
    CONSTRAINT quiz_attempt_has_questions CHECK (cardinality(question_ids) > 0),
    CONSTRAINT quiz_attempt_score_only_when_finished CHECK ((finished_at IS NULL) = (score IS NULL)),
    CONSTRAINT quiz_attempt_score_in_range CHECK (score IS NULL OR score BETWEEN 0 AND cardinality(question_ids)),
    CONSTRAINT quiz_attempt_finished_after_started CHECK (finished_at IS NULL OR finished_at >= started_at)
);

-- For the best score per student and lesson.
CREATE INDEX quiz_attempts_by_user_and_lesson ON quiz_attempts (user_id, subtopic_id);

-- A student has at most one unfinished attempt per lesson.
CREATE UNIQUE INDEX one_open_attempt_per_user_and_lesson ON quiz_attempts (user_id, subtopic_id) WHERE finished_at IS NULL;

-- Whether each question in an attempt was answered right. The primary key stops a second answer to the same question.
-- On purpose, there is no column for what the student typed or chose.
CREATE TABLE quiz_attempt_answers (
    attempt_id INTEGER NOT NULL REFERENCES quiz_attempts(id) ON DELETE CASCADE,
    question_id INTEGER NOT NULL REFERENCES quiz_questions(id) ON DELETE CASCADE,
    is_correct BOOLEAN NOT NULL,
    answered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (attempt_id, question_id)
);

-- Deleting a question finds its answers quickly.
CREATE INDEX quiz_attempt_answers_by_question ON quiz_attempt_answers (question_id);
