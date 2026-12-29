# Carivo project notes (CLAUDE.md)

Last updated: 2026-12-29

Carivo is a Caribbean exam-prep site (SEA, CSEC, CAPE). Students browse levels, subjects, sections, topics and lessons (video and notes). Parents will pay a subscription. Most students are minors, so safeguarding comes first.

## Working in Claude Code (read this first)

These rules come from how Adam works. They apply to every session.

- **Plan before changing anything.** For each step, first say which files you'll change and what each change does, and wait for Adam to approve. Then make the changes, one file at a time, so each diff can be reviewed.
- **Adam reviews every diff and does every commit and push himself.** Never run `git commit`, `git push`, `git reset`, `git checkout --`, or anything that deletes or rewrites files or history. You may run `git status` and `git diff`. When a step is done, give him the exact `git add` (every file listed by name), commit message and push commands, with `git status` before and after.
- **Never read, print or edit `.env`**, and never print secrets, tokens, connection strings or the Bunny API key in the terminal or in chat. Never touch the Neon database. Never paste the live API's admin token anywhere.
- **Database changes are Adam's to run.** Write the migration file (`migrations/NNN_name.sql`, inside `BEGIN`/`COMMIT`) and the `schema.sql` change, explain them in plain words, then give him the commands to run locally (`\i '...'` at the `lms_db=#` prompt) and the Neon steps (backup branch first, then the SQL Editor on main). Don't run psql yourself.
- **You may run, after asking:** `node --check server.js`, starting the API locally (`npm run dev`), and requests to `http://localhost:3000` to test routes (using a token Adam gives you for a local test account only). Stop any process you started when you're done.
- **Teach as you go.** Adam is learning. Explain new terms in plain words, say why each change is made, and keep comments in the code explaining why. Big steps can be generated in bulk, but always explain them.
- **Code standards:** clear names; loading, empty and error states; no leftover debugging; `createElement` and `textContent`, never `innerHTML` (the only exception is KaTeX drawing maths); one function updates one thing; comments that explain why. Follow the existing patterns in the files (look at how `content.js`, `progress.js`, `admin-content.js` and `server.js` already do things) instead of inventing new ones.
- **Every step ends with a numbered test table** (what to do, what to expect), including phone width, dark theme and the Console. Adam runs the tests and reports failures as: test number, expected, saw, exact error text.
- **The current work is in `QUIZ_PLAN.md`.** Work one step at a time, in its order. Don't start the next step until Adam says the current one is tested, committed and pushed. After each API step, update the "Routes" part of `QUIZ_PLAN.md` with the exact request and answer shapes, so the frontend steps can use them.
- **The two repos are separate folders:** `lms-api` and `lms-frontend` (both on Adam's Desktop). API steps happen in `lms-api`, page steps in `lms-frontend`. If a page step needs to see the API, ask before reading `../lms-api/server.js`.

## Current stage

Finished: stage 6, maths and formatting in notes. Notes can have headings, lists, bold, italic and maths (drawn by KaTeX). The editor has a toolbar, a maths builder, smart paste from Word and Google Docs, a live preview, and a Hide panel button.
Next: quizzes, step 7f (best quiz scores on the course page and the study page's panel). Done so far: 7a tables, 7b admin API, 7c editor, 7d student API, 7e the study page's quiz section.

## How to work with me (the AI)

- Teach with questions first. Give code when I'm stuck or ask for it. Explain new terms in plain words.
- Give changes in parts (where each change goes, with a short explanation), not full replacement files, unless I ask for a full function or file. For big additions (like 5h), generate the bulk of the code, explain it, and I paste it.
- For anything new (deployment, database changes), go in very small steps.
- Hold my code to proper standards: clear names, loading, empty and error states, no leftover debugging, comments that explain why, `textContent` and never `innerHTML`.
- Never put secrets in chat or screenshots: no passwords, tokens, API keys or connection strings. Don't paste `.env`.
- Every turn follows this pattern: review what I pasted, name the bugs, give a numbered test table, then the commit commands. For long test lists, walk me through the setup and where to look.
- After `git add`, if `git status` still shows anything under "Untracked files" or "Changes not staged", stop and check before committing.
- I read `git diff` on its own before committing. I run `git status` before and after every commit, and expect "working tree clean" at the end. List every file in the `git add` command.
- When a test fails, I give the test number, what I expected, what I saw, and the exact error text (Console, the request's Response tab, or Render's Logs).
- Test habits: restart the API after editing `server.js` (Node reads it once), `node --check server.js`, hard refresh the browser (`Ctrl + Shift + R`).
- After pasting, check for duplicate functions: search the function's name, and it must appear once.
- When you can't see my files, ask me to paste them as they are now.

## Rules we follow

- The server checks everything. The page only reflects what the server allows. Hiding a link is only a courtesy.
- The role is read from the database on every admin request, never from the token.
- Database changes are two-phase: expand (add the new thing beside the old), switch the code over, then contract (remove the old). Adding goes database, then API, then frontend. Removing goes the other way: data, frontend, API, then database last.
- Push the API before the frontend when a page needs a new route. Check Render says "Deploy live" before testing the live site.
- A new environment variable goes in `.env` and on Render's lms-api service, before the code that needs it is pushed.
- Drafts never leak: every student-facing query filters on `is_published`.
- Anything that deletes data warns first, and says what will be lost.
- Every lesson video is a Bunny Stream video from our library. No other hosts, no fallback.
- Progress is secondary: if tracking fails, the lesson still shows and plays.
- Other people's scripts are kept as our own copy in `js/vendor`, never loaded from someone else's server, because any script on our pages can read the login token.
- Notes are plain text with simple marks. Pages build every element themselves with `textContent`. Only maths goes to KaTeX, with `trust: false` and size limits. Pasted HTML is only read (DOMParser), never put on the page.

## How we change the database

1. Write a numbered migration in `lms-api/migrations/NNN_name.sql`, wrapped in `BEGIN` and `COMMIT`. Contract migrations start with a guard that stops if old data is left.
2. Run it locally from the `lms_db=#` prompt: `\i 'C:/Users/adamr/OneDrive/Desktop/lms-api/migrations/NNN_name.sql'` (forward slashes, quotes at both ends). Check with `\d table_name`.
3. Update `schema.sql` to match, and commit both together.
4. On Neon: make a backup branch from main, then paste the migration into the SQL Editor on the main branch and run it. Check with a query on `information_schema.columns`.

Migrations so far: 001 Bunny ID (expand), 002 drop the old video link (contract), 003 progress tables (expand), 004 video length required (contract), 005 quiz tables (expand).

## Stack and addresses

- Windows, VS Code, PowerShell, psql, Thunder Client, Live Server on `127.0.0.1:5500`.
- API: folder `lms-api`, repo `AdamRamoutar/lms-api`. Node, Express, pg, bcrypt, jsonwebtoken. Live at `https://lms-api-wco0.onrender.com` on a free Render instance that sleeps, so the first request can take up to a minute. `npm start` runs it, and `npm run dev` restarts on save.
- Database: Postgres on Neon (the "lms" project). Locally `lms_db`. Environment variables: `PORT`, `DATABASE_URL`, `JWT_SECRET`, `FRONTEND_URL`, `BUNNY_LIBRARY_ID`, `BUNNY_API_KEY`, and `DB_*` for local.
- Video: Bunny Stream, library `835967` (not secret). Player address `https://player.mediadelivery.net/embed/{library}/{videoId}`. The API reads each video's length from `https://video.bunnycdn.com/library/{library}/videos/{videoId}` with the `AccessKey` header. The Bunny API key, token key and security key are secret and never leave `.env`, Render and the Bunny dashboard.
- Frontend: folder `lms-frontend`, repo `AdamRamoutar/lms-frontend`. Plain HTML, CSS and JavaScript, with no build step, as a static site on Render at `https://lms-frontend-sok2.onrender.com`.
- A separate older notes app exists on its own database. Don't mix them up.

## Database (`schema.sql` is the source of truth)

- `users`: id, email (unique), password (hash), role (`student` or `admin`, default `student`).
- `levels`, then `subjects` (optional `unit` 1 or 2 for CAPE, `description`), then `modules` (title, position), then `topics` (title, position), then `subtopics` (the lessons).
- `subtopics`: title, `note_content`, position, `is_free`, `is_published` (default false), `updated_at`, `topic_id`.
- `lesson_videos`: one row per video, `subtopic_id`, optional title, `bunny_video_id` (uuid, required), `duration_seconds` (required, from Bunny), position.
- `lesson_progress`: primary key `(user_id, subtopic_id)`, `completed_at`. Written only by the server, once every part of the lesson is done. Old manual completions are kept.
- `video_progress`: primary key `(user_id, video_id)`, `watched` (an `int4multirange` of the seconds played, merged by the database), `last_report_at`, `completed_at`.
- `notes_progress`: primary key `(user_id, subtopic_id)`, `opened_at` (server time), `completed_at`.
- `quiz_questions`: one lesson's questions, `subtopic_id`, position, `kind` (`choice` or `short`), `prompt` (not empty), `explanation` (default empty), `accepted_answers` (text array: required for `short`, empty for `choice`; written the way a student types them, never maths, which the API refuses), `updated_at`.
- `quiz_options`: the options of a `choice` question, `question_id`, position, `text` (not empty), `is_correct`. At most one right option per question (a partial unique index). "Exactly one" and "only for choice questions" span rows, so the API checks them.
- `quiz_attempts`: `user_id`, `subtopic_id`, `question_ids` (the shuffled order, an integer array), `started_at`, `finished_at`, `score` (the number right, set only when finished; the percentage is `score` / `cardinality(question_ids)`). At most one unfinished attempt per student per lesson.
- `quiz_attempt_answers`: primary key `(attempt_id, question_id)`, `is_correct`, `answered_at`. On purpose, nothing the student typed or chose is stored.
- Unique positions: modules per subject, topics per module, lessons per topic, videos per lesson, questions per lesson, options per question.
- `ON DELETE CASCADE` all the way down, so deleting a lesson removes its videos, quiz questions and every student's progress and attempts on it. Deleting a user removes all their progress and attempts. Deleting a question removes its right/wrong marks, but past attempts keep their score.
- A published lesson must have notes, a video, or both. The API enforces this (`findPublishProblems`), and the database cannot, because it spans two tables.
- Wording: the table `modules` shows as "Section" for SEA and CSEC and "Module" for CAPE (`moduleLabel` in `level-details.js`). Each CAPE unit is its own subject row.

## API

Helpers in `server.js`: `parsePositiveInt`, `readToken`, `authenticateToken`, `optionalAuth`, `rejectToken`, `requireAdmin`, `loadCurrentUser`, `readBody`, `cleanTitle`, `cleanNotes`, `cleanVideoTitle`, `cleanBunnyVideoId`, `buildBunnyEmbedUrl`, `fetchBunnyVideoLength`, `formatVideo` (adds `embed_url`), `readVideoSource`, `findPublishProblems`, `Refusal`, `handleAdminError`, `withTransaction`, `lockLesson`, `moveWithinParent` with `ORDERED_TABLES`, `loadAdminLessons`, `loadVideos`. Quizzes: `cleanQuizText`, `cleanOptions`, `cleanAcceptedAnswers`, `cleanQuestion` (the one definition of a valid question, used by add, edit and import), `parseQuizImport`, `describeQuizOverflow`, `loadQuiz`, `loadQuestion`, `insertQuestion`, `lockQuestionLesson`, and the `QUIZ_*` size limits. Progress: `secondsNeededToWatch`, `secondsNeededToRead`, `hasNotes`, `readWatchedRanges`, `completeLessonIfDone`, `handleProgressError`. Student quizzes: `formatStudentQuestion` (the only way a question reaches a student: named fields only, no answers) and `buildReveal` (the right answer and explanation, only after answering), `shuffle`, `orderOptionsForAttempt`, `normaliseAnswerText`, `parseAnswerNumber`, `isShortAnswerRight`, `readStudentAnswer`, `markAnswer`, `loadQuizLesson` (the access rules), `lockAttempt`, `findOpenAttempt`, `pruneDeletedQuestions`, `finishAttempt`, `closeOpenAttempt`, `startSavedAttempt`, `loadBestScore`, `containsMaths` with `findMathsEnd` (a copy of the rule in `notes-format.js`: keep the two the same), `ATTEMPT_COLUMNS`, `BEST_ATTEMPT_ORDER`, `QUIZ_TYPED_ANSWER_MAX_LENGTH`, `QUIZ_ATTEMPT_MAX_AGE_DAYS`.

Public: `GET /levels`, `/levels/:id`, `/levels/:id/subjects` (optional `?unit`), `/subjects/:id/outline` (only topics with a live lesson, and sections with at least one such topic), `/topics/:id/subtopics` (live only), `/subtopics/:id/context` (public details, no content, with `has_quiz` and `question_count`), `/subtopics/:id` (content and the `videos` list with `embed_url` and `duration_seconds`: free lessons are open, others need a login). `POST /register`, `POST /login`, `GET /me`. Quiz, with optional login and the lesson's access rules (try mode for logged-out visitors on free lessons; a bad token is refused even there): `GET /subtopics/:id/quiz` (summary, best score, open attempt), `POST /subtopics/:id/quiz/start` (start or resume; `{ restart: true }`), `POST /subtopics/:id/quiz/check` (free lessons only, saves nothing).

Student (token): `GET /subjects/:id/progress` (completed lessons), `GET /subjects/:id/continue` (the lesson for the Continue button: `kind` is `start`, `continue`, `next`, `done` or `empty`), `GET /subtopics/:id/progress` (part by part), `POST /videos/:id/watch` (body `{ ranges: [{ from, to }] }`), `POST /subtopics/:id/notes/open`, `POST /subtopics/:id/notes/read`. `POST /quiz-attempts/:id/answers` (body `{ question_id, option_id }` or `{ question_id, answer }`), `POST /quiz-attempts/:id/finish`, `GET /subjects/:id/quiz-scores` (best per live lesson). Exact shapes are in the Routes part of `QUIZ_PLAN.md`.

Admin: everything under `/admin` passes `app.use('/admin', authenticateToken, requireAdmin)`, placed above the admin routes. Routes: `GET /admin/subjects`, `/admin/subjects/:id/tree`, `/admin/topics/:id/lessons`, `/admin/lessons/:id` (includes `publish_problems`), `/admin/lessons|modules|topics/:id/impact`, and `/admin/attention` (optional `?subject`). Create: lesson (`POST /admin/topics/:id/lessons`), section (`/admin/subjects/:id/modules`), topic (`/admin/modules/:id/topics`), video (`/admin/lessons/:id/videos`, body `{ title, bunny_video }`, length fetched from Bunny). `POST /admin/lessons/:id/publish` and `/unpublish`. Move (`POST .../move` with `{ direction }`) for lessons, videos, modules and topics. `PATCH` lesson, video (`title` and/or `bunny_video`; a different Bunny video clears students' watched seconds for that row, not their lesson completions), module and topic. `DELETE` lesson (must be unpublished), video, module and topic (refused while a live lesson is inside). Quizzes (the exact shapes are in the Routes part of `QUIZ_PLAN.md`): `GET /admin/lessons/:id/quiz` (with the right answers), `POST /admin/lessons/:id/questions` (add at the end), `PUT /admin/questions/:id` (the whole question every time), `POST /admin/questions/:id/move`, `DELETE /admin/questions/:id`, and `POST /admin/lessons/:id/questions/import` (body `{ text }`; `?check=true` saves nothing, the real import is all or nothing). Lesson rows, the tree, the lesson route and the impact and delete answers include quiz counts.

Codes: 401 `NO_TOKEN`, `TOKEN_EXPIRED`, `INVALID_TOKEN`. 403 `FORBIDDEN`. 409 `LESSON_WOULD_BE_EMPTY`, `LESSON_NOT_READY`, `LESSON_IS_LIVE`, `CONTAINS_LIVE_LESSONS`, `REPORT_TOO_FAST`, `NOTES_NOT_OPENED`, `NOTES_TOO_SOON` (with `seconds_left`), `LESSON_HAS_NO_NOTES`, `BUNNY_VIDEO_NOT_READY`, `QUIZ_FULL` (up to 100 questions per lesson), `QUIZ_EMPTY`, `QUIZ_ATTEMPT_FINISHED`, `QUIZ_ATTEMPT_EXPIRED`, `QUIZ_QUESTION_REMOVED`, `QUIZ_QUESTION_CHANGED` (with `question`), `QUIZ_ALREADY_ANSWERED` (with `result`), `QUIZ_NOT_ALL_ANSWERED` (with `unanswered_count`), `QUIZ_ATTEMPT_NEEDED`. 404 `QUIZ_ATTEMPT_NOT_FOUND`. 400 `BUNNY_VIDEO_NOT_FOUND`, `QUIZ_IMPORT_PROBLEMS` (with `problems`), `QUIZ_QUESTION_NOT_IN_ATTEMPT`. 503 `BUNNY_UNAVAILABLE`.

## Frontend

- Pages (all must stay in the top folder, because `getSafeNextPage` only accepts plain `.html` names): `index.html` (landing placeholder that sends logged-in students to levels), `levels.html`, `subjects.html`, `course.html`, `content.html` (the study page), `login.html`, `register.html`, `admin.html`, `admin-content.html`.
- `<body data-layout="auth|app|site">`, and `data-sidebar="collapsed"` on course and admin pages.
- Shared scripts in `js/shared`: `config.js` (`API_URL`, `SITE_NAME`), `auth.js` (token helpers, `buildRequestHeaders`, `fetchCurrentUser`), `theme.js` (in the head), `nav.js`, `header.js` (`setUpPage`, the app shell), `level-details.js`, `cards.js`, `api.js` (`fetchJson`, `fetchAdminJson`, `sendAdminJson` which returns `{ ok, status, data }`), `admin-access.js` (admin access, toasts with an optional link, item notices, "where the admin was", shared wording), `attention.js` (the needs attention list), `drawer.js` (the phone drawer), `progress.js` (`postProgress` and `createWatchTracker`, the study page's video tracking), `notes-format.js` (`formatNotes`, used by the study page and the editor preview, and `formatInlineNotes`, one inline `span`, for quiz options inside labels; each formula records where it came from in `data-source-start` and `data-source-end`), `notes-editor.js` (`createNotesEditor(textarea, { isCompact, name })`: the toolbar, the maths builder dialog, smart paste and the preview. Compact mode returns `area`, and its toolbar shows only in the active box. The active box changes when a press ends, not on pointerdown, so buttons below a box get their click).
- `js/vendor/playerjs.min.js`: our own copy of Bunny's Player.js. To update it, download the latest from Bunny, check it, and commit the new copy.
- `js/vendor/katex/`: our own copy of KaTeX 0.19.1 (`katex.min.js`, `katex.min.css`, `fonts/`). The CSS must sit next to the `fonts` folder. Without the CSS, maths shows doubled (like "43" beside ¾).
- Script order: `config`, `auth`, `nav`, `header`, the others, then the page's own script last. On the study page: `api`, then `vendor/playerjs.min.js`, then `progress`, then `vendor/katex/katex.min.js`, then `notes-format`, then `content`. On the admin content page: the shared scripts, then `vendor/katex/katex.min.js`, `notes-format`, `notes-editor`, then `admin-content`. Both pages load `js/vendor/katex/katex.min.css` before `styles.css`.
- Page scripts in `js/pages`: one per page.
- One stylesheet, `css/styles.css`, with design tokens for light and dark themes. Media queries stay at the end of their section.
- Admin content page: a Hide panel button beside "Back to admin" (remembered in `localStorage`; "Show in structure" brings the panel back). `currentTree` holds the data, and `renderTree()` redraws `treeContainer` from it. The rule: ask the server, update `currentTree`, then `renderTree()`. Edit structure mode, the ⋯ menu, slide animations on move, a delete dialog, the breadcrumb with "Show in structure", the subject overview, and a resizable side panel (width saved in `localStorage`). The Quiz part (`createQuizManager`): question cards (`createQuestionView`), one add or edit form at a time (`createQuestionForm`), and the Import box (Check, then Add only the checked text). The short answer hint and the import help share `QUIZ_SHORT_ANSWER_HELP`.
- Study page: the Bunny player in a 16:9 frame, a video picker when there are several, no autoplay. `lessonProgress` holds the student's progress and `refreshProgressUi()` draws every mark from it (badge, panel ticks, video list ticks, progress lines). The tracker starts with `queueMicrotask`, once the iframe is in the page, inside a try/catch. Notes use an invisible `.notes-end` line and an IntersectionObserver.
- Study page quiz (`renderQuiz`, `createQuiz`): built once per visit and kept in `quizView`. One screen box (`.lesson-quiz-screen`) is redrawn per screen (start, question, score), with a `role="status"` notice line above it.
  - The POSTs use `postProgress`. The summary uses `fetchQuizSummary`.
  - Refusals go to `handleAnswerRefusal` (the question on screen) and then `handleQuizRefusal` (everything else).
  - `askToConfirm` is the inline confirm for Start over and try mode's Leave. Focus goes to Keep going, and Escape cancels.
  - `sendFromButton` disables a button while its request is out. Leave quiz is also disabled during Check and See your score.
  - Check sits outside the form, tied to it with the `form` attribute, so Enter still checks.
  - The finish is sent straight after the last answer. See your score sends it again if that failed.
  - Classes are `lesson-quiz-*`, so they never clash with the editor's `.quiz-*`.
- Course page: overall bar, topic and section percentages, and the Continue block (`createContinueBlock()`) in the panel and on the overview. The panel's click listener only handles `a[data-topic-id]` and `a[data-about]`.
- Patterns: build elements with `createElement` and `textContent`, update one place from one function, `history.pushState` for in-page navigation, `details` and `summary` for outlines, a stale-answer counter or `isConnected` check for async work, messages that fade or clear when you click away, `aria-current`, `aria-pressed` and `aria-expanded` drive the styles, `role="status"` for announcements, browser storage wrapped in try/catch.

## Decisions

- Edits to a live lesson are visible at once. Edits never erase progress. Delete warns what will be lost, and a live lesson must be unpublished first.
- Several videos per lesson, all on Bunny Stream, played inline. No autoplay when switching videos (for now). Paid videos get Bunny token authentication (signed, expiring links) at the subscriptions stage.
- Verified completion: a video counts at 90% of its seconds played (the page builds pieces from Player.js `timeupdate`, a jump starts a new piece, and the server merges them, so rewatching never counts twice and skipping leaves a gap). Reports go every 15 seconds and on pause, end, tab hidden and switching. The server refuses any report claiming more than 2x the real time since the last one (plus 5 seconds; the first report up to 40; any report up to 120). Notes count when the student reaches the end and they have been open for a third of normal reading time (250 words a minute), between 10 seconds and 5 minutes, in one sitting. A lesson is complete when every part it has is done. A lesson completed earlier stays complete.
- What's stored about a student's watching is only the seconds played, the last report time and the completion times. No play or pause log, no IP addresses, no device details.
- Quizzes are a separate mastery score that isn't required for completion.
- Quiz attempts: one open attempt per student per lesson (Start resumes it, so two tabs share it). The question order is shuffled and stored per attempt, and the option order comes from a hash of the attempt and option ids. Only right or wrong is stored. An attempt open over 7 days can't be answered, and the next Start finishes it if fully answered, otherwise deletes it. Questions deleted mid-attempt don't count. Edited choice questions get new option ids, so an old id is refused with the current question. Retakes are unlimited, and the best score is the highest share right.
- Quiz on the study page:
  - Options are radio buttons plus Check, so a student can change their mind before checking.
  - Accepted answers are shown as plain text, exactly as a student would type them.
  - Carry on after a refresh is a button, not automatic.
  - Leave quiz asks first only in try mode, where nothing is saved.
  - In try mode the score lives only in the page.
- Short answer marking ignores capitals, extra spaces, spaces around + − × ÷ = /, and a $ in front of a number, and compares numbers as exact fractions (0.5 = .5 = 1/2 = 2/4, 1 1/2 = 1.5 = 3/2, 1,000 = 1000). Nothing else is guessed: `5cm` ≠ `5 cm`, `0.333` ≠ `1/3`.
- No on/off switch for progress. Students see progress per section and topic, so focusing on one area still shows real progress. "My subjects" can come later.
- Teachers: a paid trial lesson first, then a fee per accepted lesson paid monthly. A monthly bonus pool (20% of net revenue) is shared by qualified completions, with each paying student's share split among the teachers that student used. Profiles show a photo, a bio and one business contact link, never a personal phone number. A lawyer writes the contract.
- Launch with 5 to 6 mostly complete subjects, and the pool tracking working. A small calendar (pick subjects, exam countdown) is a stretch item. Flashcards come after launch.
- Notes marks: `# Heading`, `## Smaller heading`, `- item`, `1. item`, `**bold**`, `*italic*`, `$maths$`, `$$ maths on its own line $$`, and `\$` `\*` `\\` for the plain characters. Money is safe: "$5 and $10" stays text (the opening `$` must be followed by a non-space, the closing one can't be followed by a digit). `3*4` stays as typed. Old plain notes look the same as before.
- The maths builder is our own, built on KaTeX: a box per kind (fraction, power, root, or maths code) with a live drawing, and clicking maths in the preview reopens it. MathLive could replace it later without changing any notes.
- Smart paste keeps headings, lists, bold and italic from Word and Google Docs. Pictures and Word equations show as `[picture not copied]`. Ctrl + Shift + V pastes plain text.

## Roadmap

Done: notes app, API and database, login, themes, the app shell and phone layout, levels, subjects, course page, study page, phone drawer, roles, drafts, several videos, the admin API, the admin pages, tree editing (5f-6), the needs attention list (5f-7), the inline Bunny player (5g), verified progress with Continue and section progress (5h), and maths and formatting in notes (stage 6).

Next: quizzes, step 7f (best quiz scores on the course page and the study page's panel). Done so far: 7a tables, 7b admin API, 7c editor, 7d student API, 7e the study page's quiz section.

Before launch, in order: quizzes (with an editor and an import tool), teachers table and author on each lesson, subscriptions and a paid server (with Bunny token authentication), teacher pay report, landing page with the teachers' section, privacy and safety (terms, privacy policy, rate limiting, backups, password reset, lowercase emails), real content. Stretch: my subjects and exam countdown.

After launch: student flashcards, a full calendar, points and badges, profiles and bookmarks, leaderboards, chat, quiz battles, an AI study helper, analytics, version history, drag-and-drop reordering in the admin tree.

Housekeeping: delete the Neon backup branches (`backup-before-bunny`, `backup-before-drop-video-link`, `backup-before-progress`, `backup-before-progress-contract`) once confident, restrict Bunny embed domains to Carivo, add a favicon, rename `handleAdminError` to `handleRouteError` (it's used by student routes too), replace the placeholder level descriptions on the live site, apply the SSL setting fix to the notes API, write real subject descriptions and section names, replace emoji with an icon set, fade-in animations, tidy the `.unit-card` CSS and spacing in `nav.js`.

## Open questions

- Which 5 to 6 subjects launch, who teaches each, and roughly how many lessons each syllabus has.
- The upfront budget for lesson fees, and the hours per week each teacher can give.
- Which Bunny delivery region Caribbean viewers are billed as (ask Bunny support).
- Payment provider for the countries served.
- How video tracking behaves on phones with the screen locked or the browser in the background (test on a real phone before launch).