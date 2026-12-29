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

Notes for 7c, from reviewing 7b:
- **The import check view lists each accepted answer separately** (for example as separate chips or list items, not joined into one line). Answers are split only on ` | ` with a space each side, so `0.5|1/2` without spaces is one answer, "0.5|1/2", which no student would type. Showing each answer on its own makes that slip visible before importing.
- **The import help says lines of an explanation shouldn't start like an option** (`A)` to `F)`). A line that starts that way is read as a new option, so the explanation is cut short and the question gets an extra option. The check catches most cases (a short answer question then has "both options and an Answer line", and a repeated letter gives "has two A) options"), but not all: after options A) to C), an explanation line starting `D)` becomes a fourth, wrong option without any problem reported. So the help has to warn about it.

### 7d. Student API
- Load a lesson's quiz for a student: questions and options only, never `is_correct` or `accepted_answers`.
- Logged in: start an attempt (the server shuffles and stores the order), answer one question (marked, stored as right or wrong, and the answer sent back with the explanation), finish (score, best score, and the questions to look at again).
- Logged out, free lesson: mark one answer without saving anything.
- The best score per lesson for a subject, for the course page (or added to the existing progress route).
- `/subtopics/:id/context` gains `has_quiz` and `question_count`.

### 7e. The study page's quiz section
A `quiz` entry in `SECTIONS` in `content.js`, with the flow from the mockups: question N of M with a progress bar, options as buttons (or a box for short answers), Check, the result with the right answer and the explanation, Next, and the end screen with Try again. Keyboard and screen reader friendly (`role="status"` for results). Logged-out visitors on free lessons get the try mode and the login note.

Notes for 7e, from 7d:
- **Update the editor's short answer hint and the import help.** The hint says "You can use $maths$", but accepted answers are compared with what a student types, so the server now refuses maths in them. Both should say: write accepted answers the way a student would type them (for example `1/2`, not `$\frac{1}{2}$`). The question, the options and the explanation can still use maths.
- **The help should also say what marking ignores:** capitals, extra spaces, spaces around + − × ÷ = /, a $ in front of a number, and the number's form (0.5, .5 and 1/2 match). Also what it doesn't ignore: `5cm` and `5 cm` are different, and `0.333` doesn't match `1/3`. If either should count, add it as another accepted answer.
- **Call Finish right after the last answer.** An attempt only gets a score when it's finished.
- **Start over** (`{ "restart": true }`) needs a warning first ("Start over? Your answers so far won't count").
- **How the page reacts to each code:** `QUIZ_QUESTION_CHANGED`: redraw the question from `question` and let the student answer again. `QUIZ_QUESTION_REMOVED`: skip to the next question. `QUIZ_ALREADY_ANSWERED`: show `result` as if just answered. `QUIZ_ATTEMPT_EXPIRED`, `QUIZ_ATTEMPT_FINISHED` and `QUIZ_ATTEMPT_NOT_FOUND`: back to the quiz start screen. A 401: the login link, as for the lesson.

**Done (2026-12-29).** `content.js` gained a Quiz section (`renderQuiz`, kept for the visit in `quizView`, so leaving for the notes keeps your place):
- The start screen shows the question count, the best score and the times taken, and resumes an open attempt (Carry on / Start over).
- Questions come one at a time: radio buttons plus Check, or a box for short answers.
- After each answer: right or wrong, the right answer, and the explanation.
- The finish screen shows the score, the best, the questions to look at again, and Try again.
- Try mode for logged-out visitors on free lessons keeps the score in the page and saves nothing.
- Leave quiz is on every question screen. It goes straight back in saved mode and asks first in try mode.
- Every 7d code is handled in `handleAnswerRefusal` (the question on screen) and `handleQuizRefusal` (everything else).
- `notes-format.js` gained `formatInlineNotes` for options, because a label can only hold inline content.
- The editor's short answer hint and the import help share `QUIZ_SHORT_ANSWER_HELP`.

Notes for 7f, from 7e:
- **The panel's Quiz link** gets the best score through `SECTIONS` (its `labelFor`, or a mark drawn by `refreshProgressUi`). The quiz's `isDone` stays `false`, because the quiz isn't part of completion.
- **After a finish, the panel should update without a reload.** The finish answer already carries `best`, so the quiz can hand it to the panel.
- **Decide the "older, smaller quiz" question below before showing best scores on the course page.**

### 7f. Course page
The best quiz score on each lesson row ("Quiz 80%") and on the quiz tab in the study page's panel.

### Later: small follow-ups
- **API: `quiz_attempt_count` on the section and topic impact routes** (`GET /admin/modules/:id/impact` and `GET /admin/topics/:id/impact`). Deleting a section or topic also deletes students' quiz attempts (CASCADE), but the delete dialog can only say how many questions go, because these routes don't count attempts yet. The lesson impact route already sends it. Once added, `describeLosses` in `admin-content.js` lists it for sections and topics too.
- **A best score from an older, smaller version of a quiz can beat newer scores on the full quiz.** The best attempt is the highest share right across every finished attempt, so 100% when the quiz had 2 questions stays the best after it grows to 10, even if the student now gets 9 of 10. Possible fixes: count only attempts with as many questions as the quiz has now; or show the best "on the current quiz" beside the all-time best. Either way the student's past attempts stay as they are (edits never erase progress). It's an API change in `loadBestScore` and `BEST_ATTEMPT_ORDER`, plus the wording on the page.

## Routes

(Filled in after each API step, with the exact request and answer shapes.)

### Admin (7b)

All of these are under `/admin`, so they need an admin's token (401 and 403 as for every admin route). An id that isn't a positive whole number gives 400 `{ "error": "Invalid lesson id." }` or `"Invalid question id."`. Anything unexpected gives 500 `{ "error": "Internal server error" }`. None of them look at `is_published`: drafts and live lessons are edited the same way, and changes to a live quiz show at once.

**A question**, as every answer below sends it:
```json
{
  "id": 12,
  "position": 1,
  "kind": "choice",
  "prompt": "What is $\\frac{1}{2} + \\frac{1}{4}$?",
  "explanation": "Use 4 as the common denominator.",
  "accepted_answers": [],
  "updated_at": "2026-12-24T15:04:05.000Z",
  "options": [
    { "id": 40, "position": 1, "text": "$\\frac{2}{6}$", "is_correct": false },
    { "id": 41, "position": 2, "text": "$\\frac{3}{4}$", "is_correct": true }
  ]
}
```
A `short` question has `"options": []` and its answers in `accepted_answers`, for example `["0.5", "1/2"]`. Options come in the teacher's order. `explanation` is `""` when there isn't one.

**The body to add or edit a question** (the whole question every time):
```json
{ "kind": "choice", "prompt": "...", "explanation": "...", "options": [{ "text": "...", "is_correct": true }, { "text": "...", "is_correct": false }] }
{ "kind": "short", "prompt": "...", "explanation": "...", "accepted_answers": ["0.5", "1/2"] }
```
- `kind`: `"choice"` or `"short"`.
- `prompt`: text, trimmed, 1 to 2000 characters.
- `explanation`: optional. Not sent, `null` and blank all mean none. Up to 2000 characters, trimmed.
- `choice`: 2 to 6 `options`, each with `text` (1 to 500 characters, trimmed, none the same, ignoring case) and `is_correct` (must be `true` or `false`), exactly one `true`. `accepted_answers` must be left out, `null` or `[]`.
- `short`: 1 to 10 `accepted_answers`, each text of 1 to 100 characters, trimmed. Repeats (ignoring case) are dropped quietly. `options` must be left out, `null` or `[]`. No maths (added in 7d): an answer that `formatNotes` would draw as maths is refused with "Write accepted answers the way a student would type them, for example 1/2 instead of $\frac{1}{2}$." The import reports it as "Question 3: Write accepted answers…". Money like `$5` isn't maths, so it's allowed.
- Breaking any rule gives 400 `{ "error": "<the first problem, in plain words>" }`.

| Route | Body | Success | Refusals |
|---|---|---|---|
| `GET /admin/lessons/:id/quiz` | | 200, the lesson's questions in order (`[]` when it has none) | 404 `Lesson not found.` |
| `POST /admin/lessons/:id/questions` | add or edit body | 201, the new question (added at the end) | 400 the rule broken. 404 `Lesson not found.` 409 `QUIZ_FULL` (a quiz holds up to 100 questions) |
| `PUT /admin/questions/:id` | add or edit body | 200, the question as saved. Its options are rebuilt, so they get new ids | 400 the rule broken. 404 `Question not found.` |
| `POST /admin/questions/:id/move` | `{ "direction": "up" }` or `"down"` | 200, the whole quiz in its new order. Already first or last: 200 with nothing changed | 400 `direction must be "up" or "down".` 404 `Not found.` |
| `DELETE /admin/questions/:id` | | 200, the questions that are left, in order | 404 `Question not found.` |
| `POST /admin/lessons/:id/questions/import?check=true` | `{ "text": "<pasted questions>" }` | 200, the check (below). Saves nothing | 400 `Paste some questions to import.` or over 50,000 characters. 404 `Lesson not found.` |
| `POST /admin/lessons/:id/questions/import` | `{ "text": "<pasted questions>" }` | 201 `{ "added": 3, "questions": [<the whole quiz, in order>] }` | 400 as above. 400 `QUIZ_IMPORT_PROBLEMS`. 404 `Lesson not found.` 409 `QUIZ_FULL` |

Adding, editing, deleting and importing set the lesson's `updated_at`. Moving doesn't, because students get the questions shuffled anyway.

**The import check's answer** (always 200, even when there are problems):
```json
{
  "ok": false,
  "existing_count": 4,
  "problems": [
    { "question": 3, "message": "Question 3 has no right answer marked with *." },
    { "question": null, "message": "Line 1 comes before the first Q: line." }
  ],
  "questions": [
    { "kind": "short", "prompt": "...", "explanation": "", "accepted_answers": ["4"], "options": [] }
  ]
}
```
- `ok` is `true` only when `problems` is empty.
- `question` is the question's number in the pasted text (1 for the first `Q:`), or `null` for a problem that isn't about one question: text before the first `Q:`, no questions found, or too many questions for the quiz.
- `questions` are the questions that were read without problems, ready to show back. They have no `id`, `position` or `updated_at` yet, and their options have only `text` and `is_correct`. When some questions have problems, the others are still listed, so the page can show both.
- `existing_count` is how many questions the quiz has now, so the page can say "Add 3 questions (the quiz will have 7)".

**The real import** reads the text again (it may have changed since the check). If there's any problem, nothing is added and the answer is 400 `{ "error": "Nothing was added. Fix the problems and check again.", "code": "QUIZ_IMPORT_PROBLEMS", "problems": [<as above>] }`. The text is read before the lesson is looked up, so pasting text with problems for a lesson that doesn't exist gives this 400, not 404. Otherwise every question goes in at the end, in the pasted order, in one transaction.

**Existing routes that gained quiz counts:**
- `GET /admin/lessons/:id`, each lesson in `GET /admin/topics/:id/lessons`, and each lesson in `GET /admin/subjects/:id/tree`: `question_count`.
- `GET /admin/lessons/:id/impact`: `question_count` and `quiz_attempt_count`. `DELETE /admin/lessons/:id`: `deleted` gains `questions` and `quiz_attempts`.
- `GET /admin/modules/:id/impact` and `GET /admin/topics/:id/impact`: `question_count`. Their `DELETE`: `deleted` gains `questions`.

New codes: 409 `QUIZ_FULL`, 400 `QUIZ_IMPORT_PROBLEMS`.

### Student (7d)

The right answers never reach the browser before the student answers. Questions are sent without `is_correct`, `accepted_answers`, `explanation` or `position`. The right answer and the explanation come back only in the answer to a question that has just been answered (or was answered earlier in the same attempt). Only right or wrong is stored, never what was typed or chosen.

**Who may use them** (the same rules as the lesson's content):

| The lesson is... | No token | A bad or expired token | A good token |
|---|---|---|---|
| missing or a draft | 404 `Lesson not found.` | 404 | 404 (admins too) |
| live and free | try mode: marked, nothing saved | 401 `TOKEN_EXPIRED` / `INVALID_TOKEN` | saved mode |
| live, not free | 401 `NO_TOKEN` | 401 | saved mode |

A bad token is refused even on a free lesson, so a student whose login expired doesn't drop into try mode without noticing. Ids that aren't positive whole numbers give 400 `Invalid lesson id.`, `Invalid attempt id.` or `Invalid subject id.`. Anything unexpected gives 500.

**A question, as a student sees it.** Options come in this attempt's order: the same every time the attempt is loaded, different for each attempt, and random each time in try mode. A `short` question has `"options": []`.
```json
{ "id": 7, "kind": "choice", "prompt": "...", "options": [{ "id": 22, "text": "..." }, { "id": 20, "text": "..." }] }
```

**The reveal**, sent once a question has been answered:
```json
{ "is_correct": false, "correct_option_id": 20, "accepted_answers": [], "explanation": "..." }
```
For a `short` question, `correct_option_id` is `null` and `accepted_answers` lists them. `explanation` is `""` when there isn't one.

**A score:** `{ "score": 8, "question_count": 10, "percent": 80, "finished_at": "..." }`. `percent` is rounded to a whole number. The best attempt has the highest share right, and for a tie the earliest.

**The answer body** (routes `answers` and `check`): `{ "question_id": 7, "option_id": 22 }` or `{ "question_id": 9, "answer": "1/2" }`. Both ids must be JSON numbers. Exactly one of `option_id` or `answer` must be sent. `answer` is text, 1 to 200 characters after trimming. Otherwise 400, with one of: `question_id must be the id of a question in this quiz.`, `Send option_id for a multiple choice question, or answer for a short answer question.`, `option_id must be the id of one of the question's options.`, `Type an answer.`, `An answer can be up to 200 characters.`

| Route | Login | Success | Refusals |
|---|---|---|---|
| `GET /subtopics/:id/quiz` | optional | 200 `{ mode, question_count, attempt_count, best, open_attempt }` (below) | 401, 404 as in the table |
| `POST /subtopics/:id/quiz/start` | optional | 200 `{ mode, resumed, attempt, questions }` (below) | 401, 404. 409 `QUIZ_EMPTY` |
| `POST /quiz-attempts/:id/answers` | needed | 201 `{ question_id, ...the reveal, answered_count, question_count }` | 400 the body. 404 `QUIZ_ATTEMPT_NOT_FOUND`, `Lesson not found.` 409 `QUIZ_ATTEMPT_FINISHED`, `QUIZ_ATTEMPT_EXPIRED`, `QUIZ_QUESTION_REMOVED`, `QUIZ_ALREADY_ANSWERED` (with `result`, the reveal), `QUIZ_QUESTION_CHANGED` (with `question`). 400 `QUIZ_QUESTION_NOT_IN_ATTEMPT` |
| `POST /quiz-attempts/:id/finish` | needed | 200 (below) | 404 `QUIZ_ATTEMPT_NOT_FOUND`, `Lesson not found.` 409 `QUIZ_NOT_ALL_ANSWERED` (with `unanswered_count`), `QUIZ_EMPTY` |
| `POST /subtopics/:id/quiz/check` | optional | 200 `{ question_id, ...the reveal }`. Saves nothing | 400 the body. 401, 404 as in the table. 409 `QUIZ_ATTEMPT_NEEDED` (logged in on a lesson that isn't free). 404 `Question not found.` (not in this lesson). 409 `QUIZ_QUESTION_CHANGED` |
| `GET /subjects/:id/quiz-scores` | needed | 200, a list (below) | 401 |

**`GET /subtopics/:id/quiz`**, for the screen before Start. It only reads.
```json
{ "mode": "saved", "question_count": 10, "attempt_count": 3,
  "best": { "score": 8, "question_count": 10, "percent": 80, "finished_at": "..." },
  "open_attempt": { "id": 41, "started_at": "...", "answered_count": 4, "question_count": 10 } }
```
`attempt_count` counts finished attempts. `best` and `open_attempt` are `null` when there isn't one. An open attempt over 7 days old is shown as `null`. In try mode: `"mode": "try"`, `attempt_count: 0`, `best: null`, `open_attempt: null`. A lesson with no questions gives `question_count: 0`, not an error.

**`POST /subtopics/:id/quiz/start`**, body `{}` or `{ "restart": true }`:
```json
{ "mode": "saved", "resumed": true,
  "attempt": { "id": 41, "started_at": "...", "question_count": 3, "answered_count": 1 },
  "questions": [ { "id": 7, "kind": "choice", "prompt": "...", "options": [...], "result": { ...the reveal } },
                 { "id": 9, "kind": "short", "prompt": "...", "options": [], "result": null } ] }
```
- One open attempt per student per lesson. Start resumes it (`resumed: true`), so a second tab gets the same attempt. Otherwise a new one starts, with the question order shuffled.
- `result` is filled only for questions already answered in this attempt. What was chosen isn't stored, so a resumed question shows right or wrong and the right answer.
- An open attempt over 7 days old, or any open attempt when `restart` is true, is closed first: finished (and scored) if every question was answered, otherwise deleted.
- Questions deleted since the attempt began are dropped from it. Questions added since then join the next attempt.
- Try mode: `"mode": "try"`, `"attempt": null`, every `result` `null`, and nothing is saved.

**`POST /quiz-attempts/:id/finish`:**
```json
{ "attempt_id": 41, "score": 2, "question_count": 3, "percent": 67, "already_finished": false,
  "best": { "score": 3, "question_count": 3, "percent": 100, "finished_at": "..." }, "is_new_best": false,
  "review": [ { "question_id": 9, "prompt": "...", "correct_option_id": null, "accepted_answers": ["0.5", "1/2"], "explanation": "..." } ] }
```
- Every question still in the attempt must be answered first. Questions deleted during the attempt are dropped and don't count against the score.
- Allowed after 7 days, because it only seals answers already given.
- Finishing twice gives 200 with the same result and `already_finished: true`.
- `review` lists the questions answered wrong, in attempt order. `is_new_best` is true when this attempt is now the best.

**`GET /subjects/:id/quiz-scores`:** the best finished attempt on each live lesson of the subject. Lessons without one aren't listed.
```json
[ { "subtopic_id": 12, "topic_id": 3, "score": 8, "question_count": 10, "percent": 80, "finished_at": "...", "attempt_count": 3 } ]
```

**Marking a short answer.** Both sides are tidied the same way:
1. `−` and `–` become `-`.
2. A `$` directly before a number is dropped.
3. The text is trimmed and lowercased.
4. Runs of spaces become one space.
5. Spaces around `+ - × ÷ = /` are removed.

Then, if both sides are numbers, they're compared as exact fractions. Otherwise the tidied text must match exactly. The numbers read (with an optional `+` or `-` in front):
- whole numbers: `4`, `007`
- decimals with a digit after the point: `0.5`, `.5`
- thousands in proper groups of three: `1,000`, `12,345.5`
- fractions: `1/2`, `6/4`
- mixed numbers with a fraction under 1: `1 1/2`

Not numbers: `5.`, `50%`, `5 cm`, `1e3`, `½`, `0,5`, `1,00`. `0.333` doesn't match `1/3`.

**`GET /subtopics/:id/context`** gained `question_count` and `has_quiz` (`question_count > 0`).

New codes: 400 `QUIZ_QUESTION_NOT_IN_ATTEMPT`. 404 `QUIZ_ATTEMPT_NOT_FOUND`. 409 `QUIZ_EMPTY`, `QUIZ_ATTEMPT_FINISHED`, `QUIZ_ATTEMPT_EXPIRED`, `QUIZ_QUESTION_REMOVED`, `QUIZ_QUESTION_CHANGED`, `QUIZ_ALREADY_ANSWERED`, `QUIZ_NOT_ALL_ANSWERED`, `QUIZ_ATTEMPT_NEEDED`.