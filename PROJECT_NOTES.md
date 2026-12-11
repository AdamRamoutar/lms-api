# Carivo project notes

Last updated: 2026-12-10

Carivo is a Caribbean exam-prep site (SEA, CSEC, CAPE). Students browse levels, subjects, sections, topics and lessons (video and notes). Parents will pay a subscription. Most students are minors, so safeguarding comes first.

## Current stage

Finished: 5g, the inline video player. Every lesson video is a Bunny Stream video that plays inside Carivo.
Next: 5h, verified progress (a video, the notes and the lesson count as complete only when the student really finished them).

## How to work with me (the AI)

- Teach with questions first. Give code when I'm stuck or ask for it. Explain new terms in plain words.
- Give changes in parts (where each change goes, with a short explanation), not full replacement files, unless I ask for a full function or file.
- For anything new (deployment, database changes), go in very small steps.
- Hold my code to proper standards: clear names, loading, empty and error states, no leftover debugging, comments that explain why, `textContent` and never `innerHTML`.
- Never put secrets in chat or screenshots: no passwords, tokens, API keys or connection strings. Don't paste `.env`.
- Every turn follows this pattern: review what I pasted, name the bugs, give a numbered test table, then the commit commands.
- I read `git diff` on its own before committing. I run `git status` before and after every commit, and expect "working tree clean" at the end. List every file in the `git add` command.
- When a test fails, I give the test number, what I expected, what I saw, and the exact error text.
- Test habits: restart the API after editing `server.js` (Node reads it once), `node --check server.js`, hard refresh the browser (`Ctrl + Shift + R`).
- After pasting, check for duplicate functions: search the function's name, and it must appear once.
- When you can't see my files, ask me to paste them as they are now.

## Rules we follow

- The server checks everything. The page only reflects what the server allows. Hiding a link is only a courtesy.
- The role is read from the database on every admin request, never from the token.
- Database changes are two-phase: expand (add the new thing beside the old), switch the code over, then contract (remove the old). Adding goes database, then API, then frontend. Removing goes the other way: data, frontend, API, then database last.
- Push the API before the frontend when a page needs a new route. Check Render says "Deploy live" before testing the live site.
- Drafts never leak: every student-facing query filters on `is_published`.
- Anything that deletes data warns first, and says what will be lost.
- Every lesson video is a Bunny Stream video from our library. No other hosts, no fallback.

## How we change the database

1. Write a numbered migration in `lms-api/migrations/NNN_name.sql`, wrapped in `BEGIN` and `COMMIT`. Contract migrations start with a guard that stops if old data is left.
2. Run it locally from PowerShell in the `lms-api` folder: `psql -d lms_db -f migrations/NNN_name.sql`. Check with `\d table_name`.
3. Update `schema.sql` to match, and commit both together.
4. On Neon: make a backup branch from main, then paste the migration into the SQL Editor on the main branch and run it. Check with a query on `information_schema.columns`.

## Stack and addresses

- Windows, VS Code, PowerShell, psql, Thunder Client, Live Server on `127.0.0.1:5500`.
- API: folder `lms-api`, repo `AdamRamoutar/lms-api`. Node, Express, pg, bcrypt, jsonwebtoken. Live at `https://lms-api-wco0.onrender.com` on a free Render instance that sleeps, so the first request can take up to a minute. `npm start` runs it, and `npm run dev` restarts on save.
- Database: Postgres on Neon (the "lms" project). Locally `lms_db`. Environment variables: `PORT`, `DATABASE_URL`, `JWT_SECRET`, `FRONTEND_URL`, `BUNNY_LIBRARY_ID`, and `DB_*` for local.
- Video: Bunny Stream, library `835967` (not secret). Player address `https://player.mediadelivery.net/embed/{library}/{videoId}`. The Bunny API key, token key and security key are secret and never leave the Bunny dashboard.
- Frontend: folder `lms-frontend`, repo `AdamRamoutar/lms-frontend`. Plain HTML, CSS and JavaScript, with no build step, as a static site on Render at `https://lms-frontend-sok2.onrender.com`.
- A separate older notes app exists on its own database. Don't mix them up.

## Database (`schema.sql` is the source of truth)

- `users`: id, email (unique), password (hash), role (`student` or `admin`, default `student`).
- `levels`, then `subjects` (optional `unit` 1 or 2 for CAPE, `description`), then `modules` (title, position), then `topics` (title, position), then `subtopics` (the lessons).
- `subtopics`: title, `note_content`, position, `is_free`, `is_published` (default false), `updated_at`, `topic_id`.
- `lesson_videos`: one row per video, `subtopic_id`, optional title, `bunny_video_id` (uuid, required), position.
- `lesson_progress`: primary key `(user_id, subtopic_id)`, `completed_at`. Set by a manual button for now. 5h replaces it with verified progress.
- Unique positions: modules per subject, topics per module, lessons per topic, videos per lesson.
- `ON DELETE CASCADE` all the way down, so deleting a lesson removes its videos and every student's progress on it.
- A published lesson must have notes, a video, or both. The API enforces this (`findPublishProblems`), and the database cannot, because it spans two tables.
- Wording: the table `modules` shows as "Section" for SEA and CSEC and "Module" for CAPE (`moduleLabel` in `level-details.js`). Each CAPE unit is its own subject row.

## API

Helpers in `server.js`: `parsePositiveInt`, `readToken`, `authenticateToken`, `optionalAuth`, `rejectToken`, `requireAdmin`, `loadCurrentUser`, `readBody`, `cleanTitle`, `cleanNotes`, `cleanVideoTitle`, `cleanBunnyVideoId`, `buildBunnyEmbedUrl`, `formatVideo` (adds `embed_url`), `readVideoSource`, `findPublishProblems`, `Refusal`, `handleAdminError`, `withTransaction`, `lockLesson`, `moveWithinParent` with `ORDERED_TABLES`, `loadAdminLessons`, `loadVideos`.

Public: `GET /levels`, `/levels/:id`, `/levels/:id/subjects` (optional `?unit`), `/subjects/:id/outline` (only topics with a live lesson, and sections with at least one such topic), `/topics/:id/subtopics` (live only), `/subtopics/:id/context` (public details, no content), `/subtopics/:id` (content and the `videos` list with `embed_url`: free lessons are open, others need a login). `POST /register`, `POST /login`, `GET /me`.

Student (token): `PUT` and `DELETE /subtopics/:id/progress`, `GET /subjects/:id/progress`.

Admin: everything under `/admin` passes `app.use('/admin', authenticateToken, requireAdmin)`, placed above the admin routes. Routes: `GET /admin/subjects`, `/admin/subjects/:id/tree`, `/admin/topics/:id/lessons`, `/admin/lessons/:id` (includes `publish_problems`), `/admin/lessons|modules|topics/:id/impact`, and `/admin/attention` (optional `?subject`: drafts ready to publish, empty lessons, hidden topics and sections, empty subjects). Create: lesson (`POST /admin/topics/:id/lessons`), section (`/admin/subjects/:id/modules`), topic (`/admin/modules/:id/topics`), video (`/admin/lessons/:id/videos`, body `{ title, bunny_video }`). `POST /admin/lessons/:id/publish` and `/unpublish`. Move (`POST .../move` with `{ direction }`) for lessons, videos, modules and topics. `PATCH` lesson, video (`title` and/or `bunny_video`), module and topic. `DELETE` lesson (must be unpublished), video, module and topic (refused while a live lesson is inside).

`bunny_video` accepts a Bunny embed or play address from our library, or a bare video ID. `video_link` is refused.

Codes: 401 `NO_TOKEN`, `TOKEN_EXPIRED`, `INVALID_TOKEN`. 403 `FORBIDDEN`. 409 `LESSON_WOULD_BE_EMPTY`, `LESSON_NOT_READY`, `LESSON_IS_LIVE`, `CONTAINS_LIVE_LESSONS`.

## Frontend

- Pages (all must stay in the top folder, because `getSafeNextPage` only accepts plain `.html` names): `index.html` (landing placeholder that sends logged-in students to levels), `levels.html`, `subjects.html`, `course.html`, `content.html` (the study page), `login.html`, `register.html`, `admin.html`, `admin-content.html`.
- `<body data-layout="auth|app|site">`, and `data-sidebar="collapsed"` on course and admin pages.
- Shared scripts in `js/shared`: `config.js` (`API_URL`, `SITE_NAME`), `auth.js` (token helpers, `buildRequestHeaders`, `fetchCurrentUser`), `theme.js` (in the head), `nav.js`, `header.js` (`setUpPage`, the app shell), `level-details.js`, `cards.js`, `api.js` (`fetchJson`, `fetchAdminJson`, `sendAdminJson` which returns `{ ok, status, data }`), `admin-access.js` (admin access, toasts with an optional link, item notices, "where the admin was", shared wording), `attention.js` (the needs attention list, used on the admin home and the subject overview), `drawer.js` (the phone drawer).
- Script order: `config`, `auth`, `nav`, `header`, the others, then the page's own script last.
- Page scripts in `js/pages`: one per page.
- One stylesheet, `css/styles.css`, with design tokens for light and dark themes. Media queries stay at the end of their section.
- Admin content page: `currentTree` holds the data, and `renderTree()` redraws `treeContainer` from it. The rule: ask the server, update `currentTree`, then `renderTree()`. Edit structure mode, the ⋯ menu, slide animations on move, a delete dialog, the breadcrumb with "Show in structure", the subject overview, and a resizable side panel (width saved in `localStorage`).
- Study page: the Bunny player in a 16:9 frame (`color-scheme: normal` on the iframe stops a white edge), a video picker when there are several, the heading shows the video's title, no autoplay.
- Patterns: build elements with `createElement` and `textContent`, update one place from one function, `history.pushState` for in-page navigation (`history.scrollRestoration = 'manual'` on the admin content page), `details` and `summary` for outlines, a stale-answer counter for async loads, messages that fade or clear when you click away, `aria-current`, `aria-pressed` and `aria-expanded` drive the styles, browser storage wrapped in try/catch.

## Decisions

- Edits to a live lesson are visible at once. Edits never erase progress. Delete warns what will be lost, and a live lesson must be unpublished first.
- Several videos per lesson, all on Bunny Stream, played inline. No autoplay when switching videos (for now). Paid videos get Bunny token authentication (signed, expiring links) at the subscriptions stage.
- Verified completion replaces the manual button: a video counts at 90% played (media time, 2x speed allowed, skipping doesn't count), notes count when read to the end after a minimum time, and quizzes are a separate mastery score that isn't required for completion.
- Teachers: a paid trial lesson first, then a fee per accepted lesson paid monthly. A monthly bonus pool (20% of net revenue) is shared by qualified completions, with each paying student's share split among the teachers that student used. It begins once tracking exists. Profiles show a photo, a bio and one business contact link, never a personal phone number. A lawyer writes the contract.
- Launch with 5 to 6 mostly complete subjects, and the pool tracking working. A small calendar (pick subjects, exam countdown) is a stretch item. Flashcards come after launch.
- Notes are plain text for now. Maths rendering and simple formatting come later.

## Roadmap

Done: notes app, API and database, login, themes, the app shell and phone layout, levels, subjects, course page, study page, phone drawer, progress (manual), roles, drafts, several videos, the admin API, the admin pages, tree editing (5f-6), the needs attention list (5f-7), and the inline Bunny player (5g).

Next: **5h** verified progress.

Before launch, in order: maths and formatting in notes, quizzes (with an editor and an import tool), teachers table and author on each lesson, subscriptions and a paid server (with Bunny token authentication), teacher pay report, landing page with the teachers' section, privacy and safety (terms, privacy policy, rate limiting, backups, password reset, lowercase emails), real content. Stretch: my subjects and exam countdown.

After launch: student flashcards, a full calendar, points and badges, profiles and bookmarks, leaderboards, chat, quiz battles, an AI study helper, analytics, version history, drag-and-drop reordering in the admin tree.

Housekeeping: delete the Neon backup branches `backup-before-bunny` and `backup-before-drop-video-link` once confident, restrict Bunny embed domains to Carivo, replace the placeholder level descriptions on the live site, apply the SSL setting fix to the notes API, write real subject descriptions and section names, replace emoji with an icon set, fade-in animations, tidy the `.unit-card` CSS and spacing in `nav.js`.

## Open questions

- Which 5 to 6 subjects launch, who teaches each, and roughly how many lessons each syllabus has.
- The upfront budget for lesson fees, and the hours per week each teacher can give.
- Which Bunny delivery region Caribbean viewers are billed as (ask Bunny support).
- Payment provider for the countries served.