-- Expand step of quizzes: four new tables. Nothing existing changes, so the live API keeps working.
BEGIN;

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

COMMIT;
