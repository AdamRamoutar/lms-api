# Stage 7: quizzes

Agreed with Adam on 2026-12-23. Build it one step at a time, in the order below. Plan each step first, show the diffs, and wait for Adam to test, commit and push before starting the next one.

## What we're building (the decisions)

1. **One quiz per lesson**, shown as a third section on the study page, next to Video and Notes. It only appears when the lesson has at least one question. Topic-wide quizzes may come later.
2. **Two question types:**
   - **Multiple choice**: one right answer, at least 2 options (up to 6).
   - **Short answer**: a number or a word, marked exactly, with a list of accepted answers. Marking ignores case, extra spaces and spaces around + - × ÷ =, and treats numbers as numbers, so `0.5`, `.5` and `1/2` match each other when 0.5 is accepted.
3. **Maths everywhere:** the question, each option, accepted answers shown to students, and the explanation use the notes format and are drawn with `formatNotes` (see `js/shared/notes-format.js`). The editor reuses the notes toolbar and the maths builder from `js/shared/notes-editor.js` (it may need a compact mode without the big preview).
4. **Feedback after each question:** right or wrong, the correct answer, and the explanation, then "Next question". At the end: the score, the best score, and which questions to look at again. An exam mode with a timer may come later.
5. **Unlimited retakes.** The question order and the option order are shuffled for every attempt. Every attempt shows all of the lesson's questions (no random pool for now).
6. **The mastery score is the best attempt** (as a percentage), shown on the quiz section and on the course page's lesson rows. **It is not part of lesson completion**: completion stays as in 5h.
7. **Import:** a teacher pastes questions in a simple text format (below). It's checked first and shown back, and **nothing is added until there are no problems** (all or nothing, in one transaction).
8. **Safeguarding: store only** each attempt's score, and for each question whether it was right. Never the wrong answer that was typed or chosen.
9. **Free lessons:** logged-out visitors can try the quiz. Their answers are marked, but nothing is saved, and they see a note with a login link.

## Rules that must hold

- **The correct answers never reach the student's browser before they answer.** The quiz the page loads has the questions and options only. The server marks each answer and only then sends back whether it was right, the right answer and the explanation.
- **Drafts never leak.** Students can only load, try and answer quizzes of published lessons, with the same access rules as the lesson's content (free lessons are open; others need a login; subscriptions later).
- **The server checks everything.** It refuses an answer to a question that isn't in the attempt, a second answer to the same question in an attempt, and answers to a finished attempt.
- **Edits never erase progress.** Editing or deleting a question doesn't change past attempts' scores. Deleting a lesson removes its questions and attempts (CASCADE, like everything else). Deleting an account removes its attempts.
- **Anything that deletes warns first.** Deleting a question asks for confirmation, like removing a video.
- Every element is built with `createElement` and `textContent`, and pasted or imported text is never put on the page as HTML.

## The import format

Questions are separated by a blank line. Each starts with `Q:`. A question's text can carry on over several lines until the next marker.

```
Q: What is $\frac{1}{2} + \frac{1}{4}$?
A) $\frac{2}{6}$
*B) $\frac{3}{4}$
C) $\frac{1}{8}$
Explain: Use 4 as the common denominator.

Q: Solve 2x + 3 = 11. x = ?
Answer: 4
Explain: Subtract 3 from both sides, then divide by 2.

Q: Write one half as a decimal.
Answer: 0.5 | 1/2
```

- Multiple choice: lines starting `A)` to `F)`. Exactly one starts with `*` to mark the right answer.
- Short answer: one `Answer:` line. Several accepted answers are separated by ` | `.
- `Explain:` is optional.
- The check reports problems by question number, in plain words, for example: "Question 3 has no right answer marked with *", "Question 5 has both options and an Answer line", "Question 2 has only one option".
- The server does the parsing, so the rules live in one place. The page sends the text and shows back what the server found (a check that saves nothing first, then the real import).

## The steps

### 7a. Database (expand)
Migration `005_quizzes.sql` and the matching `schema.sql` change. A starting point for the plan (improve it if there's a good reason, and explain why):
- `quiz_questions`: id, `subtopic_id` (CASCADE), position (unique per lesson), `kind` (`choice` or `short`, CHECK), `prompt` (text, not empty), `explanation` (text, may be empty), `accepted_answers` (text array: required and non-empty for `short`, empty for `choice`, CHECK), `updated_at`.
- `quiz_options`: id, `question_id` (CASCADE), position (unique per question), `text` (not empty), `is_correct`. A partial unique index allows at most one correct option per question. "Exactly one" and "only for choice questions" are checked by the API, because they span rows.
- `quiz_attempts`: id, `user_id` (CASCADE), `subtopic_id` (CASCADE), `question_ids` (the attempt's shuffled order), `started_at`, `finished_at`, `score`, `question_count`.
- `quiz_attempt_answers`: `attempt_id` (CASCADE), `question_id`, `is_correct`, `answered_at`. Primary key (attempt, question). No column for what was typed or chosen.
- Adam runs it locally, then on Neon after a backup branch.

### 7b. Admin API
Under `/admin` (already admin-only): load a lesson's quiz; add, edit, move up and down, and delete a question (with its options and accepted answers in one request each, inside a transaction, using `lockLesson`); and import (`?check=true` for the check that saves nothing). The admin lesson route says how many questions there are. Reuse the existing helpers (`readBody`, `cleanTitle`-style cleaners, `Refusal`, `withTransaction`, `moveWithinParent`, `handleAdminError`). Size limits on every text.

### 7c. The quiz editor (admin page)
A Quiz part in the lesson editor, under Videos, built like `createVideoManager`: the question list with Edit, move and delete; the add and edit form (type switch, question with the notes toolbar and maths builder, options with "this is the right one", accepted answers, explanation); and the Import box with Check and "Add N questions". Unsaved typing is protected like the video rows (`hasChanges` joins `editorHasChanges`). The tree's lesson line can say "quiz" in `describeLessonContent`.

### 7d. Student API
- Load a lesson's quiz for a student: questions and options only, never `is_correct` or `accepted_answers`.
- Logged in: start an attempt (the server shuffles and stores the order), answer one question (marked, stored as right or wrong, and the answer sent back with the explanation), finish (score, best score, and the questions to look at again).
- Logged out, free lesson: mark one answer without saving anything.
- The best score per lesson for a subject, for the course page (or added to the existing progress route).
- `/subtopics/:id/context` gains `has_quiz` and `question_count`.

### 7e. The study page's quiz section
A `quiz` entry in `SECTIONS` in `content.js`, with the flow from the mockups: question N of M with a progress bar, options as buttons (or a box for short answers), Check, the result with the right answer and the explanation, Next, and the end screen with Try again. Keyboard and screen reader friendly (`role="status"` for results). Logged-out visitors on free lessons get the try mode and the login note.

### 7f. Course page
The best quiz score on each lesson row ("Quiz 80%") and on the quiz tab in the study page's panel.

## Routes

(Filled in after each API step, with the exact request and answer shapes.)