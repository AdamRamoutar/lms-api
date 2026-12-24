require('dotenv').config();
const express = require('express');
const cors = require('cors');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');

// ---------- Settings ----------

const PORT = process.env.PORT || 3000;
const PASSWORD_MIN_LENGTH = 8;
const BCRYPT_ROUNDS = 10;
const TOKEN_LIFETIME = '1h';
const TITLE_MAX_LENGTH = 255;
const VIDEO_LINK_MAX_LENGTH = 2048;

// Bunny Stream: the library every lesson video belongs to, and the only player addresses accepted.
// The library ID comes from the environment, so it is written in one place. It isn't secret: it's in every embed address.
const BUNNY_LIBRARY_ID = process.env.BUNNY_LIBRARY_ID;

// Secret. Lets the API ask Bunny about videos in our library (their length). Lives only in .env and on Render.
const BUNNY_API_KEY = process.env.BUNNY_API_KEY;
const BUNNY_API_TIMEOUT_MS = 8000;

const BUNNY_PLAYER_HOSTS = ['player.mediadelivery.net', 'iframe.mediadelivery.net'];

// A Bunny video ID is a UUID: 8-4-4-4-12 hexadecimal characters, like 1539c3a3-aaa1-4bda-82fe-0b7955da0309.
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The columns every video answer uses, written once so the routes can't drift apart.
const VIDEO_COLUMNS = 'id, title, bunny_video_id, duration_seconds, position';

const BUNNY_VIDEO_ERROR = 'A video must be a Bunny Stream video from this library: paste its embed address or its video ID.';

// Quizzes: size limits on every text, so one request can't fill the database or make a quiz too long to sit.
const QUIZ_PROMPT_MAX_LENGTH = 2000;
const QUIZ_EXPLANATION_MAX_LENGTH = 2000;
const QUIZ_OPTION_MAX_LENGTH = 500;
const QUIZ_ANSWER_MAX_LENGTH = 100;       // a short answer is a number or a word
const QUIZ_MIN_OPTIONS = 2;
const QUIZ_MAX_OPTIONS = 6;               // A) to F)
const QUIZ_MAX_ACCEPTED_ANSWERS = 10;
const QUIZ_MAX_QUESTIONS = 100;           // per lesson: every attempt shows every question
const QUIZ_IMPORT_MAX_LENGTH = 50000;     // stays under Express's 100 kB limit for a JSON body

// The columns every question answer uses, written once so the routes can't drift apart.
const QUESTION_COLUMNS = 'id, position, kind, prompt, explanation, accepted_answers, updated_at';

// ---------- Setup ----------

const app = express();
app.use(express.json());
app.use(cors({ origin: process.env.FRONTEND_URL || 'http://127.0.0.1:5500' }));

// On Render the whole connection comes from DATABASE_URL. Locally, the separate DB_ values are used.
// The timeouts are only set for local use: a hosted database can take a moment to wake up,
// and a short connection timeout would make the first request fail.
const pool = new Pool(
    process.env.DATABASE_URL
        ? { connectionString: process.env.DATABASE_URL }
        : {
            user: process.env.DB_USER,
            host: process.env.DB_HOST,
            database: process.env.DB_NAME,
            password: process.env.DB_PASSWORD,
            port: process.env.DB_PORT,
            max: 20,
            idleTimeoutMillis: 30000,
            connectionTimeoutMillis: 2000
        }
);

// Without the library ID, Bunny videos can't be added or played, so the problem is said once, at startup.
if (!BUNNY_LIBRARY_ID) {
    console.warn('BUNNY_LIBRARY_ID is not set: Bunny videos cannot be added or played.');
}

if (!BUNNY_API_KEY) {
    console.warn('BUNNY_API_KEY is not set: adding or changing a video will fail until it is.');
}

// ---------- Helpers ----------

// Turns a value from the address into a whole number of at least 1, or null if it isn't one.
function parsePositiveInt(value) {
    const number = Number(value);

    return Number.isInteger(number) && number >= 1 ? number : null;
}

// Why a token was refused. The code is what a page reacts to, and the message is a fallback it can show.
// The wording is general, because the same codes are used by the lesson route and the progress routes.
const AUTH_MESSAGES = {
    NO_TOKEN: 'Please log in to continue.',
    TOKEN_EXPIRED: 'Your session has expired. Please log in again.',
    INVALID_TOKEN: 'Your login is not valid. Please log in again.'
};

// Every refusal has the same shape, whichever route produces it.
function rejectToken(res, code) {
    return res.status(401).json({ error: AUTH_MESSAGES[code], code });
}

// Reads the login token from a request. Returns the logged-in student, or the code that says why there isn't one.
function readToken(req) {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return { error: 'NO_TOKEN' };
    }

    try {
        const user = jwt.verify(authHeader.split(' ')[1], process.env.JWT_SECRET, { algorithms: ['HS256'] });
        return { user };
    }
    catch (err) {
        return { error: err.name === 'TokenExpiredError' ? 'TOKEN_EXPIRED' : 'INVALID_TOKEN' };
    }
}

// Blocks the request unless the student is logged in.
function authenticateToken(req, res, next) {
    const { user, error } = readToken(req);

    if (error) {
        return rejectToken(res, error);
    }

    req.user = user;
    next();
}

// Reads the login token if there is one, but never blocks the request.
// Routes decide for themselves what a missing or bad token means.
function optionalAuth(req, res, next) {
    const { user, error } = readToken(req);

    if (user) {
        req.user = user;
    }
    else {
        req.authError = error;
    }

    next();
}

// Looks up a student's current account in the database. The token only says who they are, and it stays valid
// for an hour, so a role kept in it could be out of date. Returns null if the account no longer exists.
async function loadCurrentUser(userId) {
    const result = await pool.query('SELECT id, email, role FROM users WHERE id = $1', [userId]);

    return result.rows[0] ?? null;
}

// Lets only admins through. It must come after authenticateToken, because it needs req.user.
async function requireAdmin(req, res, next) {
    try {
        const user = await loadCurrentUser(req.user.userId);

        // The token still verifies for up to an hour after an account is deleted, so to the page this is an invalid login.
        if (!user) {
            return rejectToken(res, 'INVALID_TOKEN');
        }

        // 403 means "I know who you are, and you may not do this". 401 would mean "I don't know who you are".
        if (user.role !== 'admin') {
            return res.status(403).json({ error: 'You do not have access to this.', code: 'FORBIDDEN' });
        }

        req.currentUser = user;
        next();
    }
    catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Internal server error' });
    }
}

// The body of an admin request, or an empty object if it isn't a plain object.
function readBody(req) {
    const body = req.body;

    return body !== null && typeof body === 'object' && !Array.isArray(body) ? body : {};
}

// A title from an admin form: real text, no longer than the column allows. Returns the cleaned title, or null if it isn't valid.
function cleanTitle(value) {
    if (typeof value !== 'string') {
        return null;
    }

    const title = value.trim();

    return title !== '' && title.length <= TITLE_MAX_LENGTH ? title : null;
}

// Notes may be empty. Blank notes are stored as null, so "has notes" never has to wonder about empty text.
// Returns { ok: true, value } or { ok: false } when the value isn't text or null.
function cleanNotes(value) {
    if (value === null) {
        return { ok: true, value: null };
    }

    if (typeof value !== 'string') {
        return { ok: false };
    }

    return { ok: true, value: value.trim() === '' ? null : value };
}

// What stops a lesson from being published. An empty list means it's ready.
// This is the one definition of the rules: the publish route enforces it, the edit route protects live lessons with it,
// and the editor's checklist shows it.
function findPublishProblems({ title, note_content, video_count }) {
    const problems = [];

    if (typeof title !== 'string' || title.trim() === '') {
        problems.push({ code: 'MISSING_TITLE', message: 'Add a title.' });
    }

    const hasNotes = typeof note_content === 'string' && note_content.trim() !== '';

    if (!hasNotes && video_count === 0) {
        problems.push({ code: 'MISSING_CONTENT', message: 'Add notes or at least one video.' });
    }

    return problems;
}

// A refusal that carries its own answer, so work inside a transaction can stop and roll back cleanly.
class Refusal extends Error {
    constructor(status, body) {
        super(body.error);
        this.status = status;
        this.body = body;
    }
}

// Sends the right answer for a failed admin request: a planned refusal keeps its own answer, anything else is a 500.
function handleAdminError(res, err) {
    if (err instanceof Refusal) {
        return res.status(err.status).json(err.body);
    }

    // 23514 is a check violation. Only the link check means "not a web address": the table now has another check,
    // and any other violation is a real bug, so it falls through to the 500 below and is logged.
    if (err.code === '23514' && err.constraint === 'lesson_video_link_is_web_address') {
        return res.status(400).json({ error: 'A video link must be a web address starting with http:// or https://.' });
    }

    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
}

// Runs several changes as one unit: they all happen, or none do. The work gets its own connection to use.
async function withTransaction(work) {
    const client = await pool.connect();

    try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
    }
    catch (err) {
        await client.query('ROLLBACK');
        throw err;
    }
    finally {
        client.release();
    }
}

// Locks a lesson's row until the transaction ends, so two requests changing its videos take turns.
// Returns what the rules need to know about the lesson, or stops the request if there is no such lesson.
async function lockLesson(client, lessonId) {
    const result = await client.query(
        'SELECT title, note_content, is_published FROM subtopics WHERE id = $1 FOR UPDATE',
        [lessonId]
    );

    if (result.rowCount === 0) {
        throw new Refusal(404, { error: 'Lesson not found.' });
    }

    return result.rows[0];
}

// A video's title is optional. A blank title is stored as null, and the page then shows "Video 1", "Video 2".
// Returns { ok: true, value } or { ok: false } when the value isn't text or null, or is too long.
function cleanVideoTitle(value) {
    if (value === null) {
        return { ok: true, value: null };
    }

    if (typeof value !== 'string') {
        return { ok: false };
    }

    const title = value.trim();

    if (title.length > TITLE_MAX_LENGTH) {
        return { ok: false };
    }

    return { ok: true, value: title === '' ? null : title };
}

// A Bunny video from an admin form: either a bare video ID, or an embed or play address copied from Bunny.
// An address must be https, on Bunny's player, and for THIS library. That is the allow-list: nothing else is accepted.
// Returns the video ID in lower case, or null if it isn't valid.
function cleanBunnyVideoId(value) {
    if (typeof value !== 'string') {
        return null;
    }

    const text = value.trim();

    if (UUID_PATTERN.test(text)) {
        return text.toLowerCase();
    }

    let url;

    try {
        url = new URL(text);
    }
    catch {
        return null;
    }

    if (url.protocol !== 'https:' || !BUNNY_PLAYER_HOSTS.includes(url.hostname)) {
        return null;
    }

    // The path is /embed/LIBRARY/VIDEO or /play/LIBRARY/VIDEO. filter(Boolean) drops the empty piece before the first slash.
    const [kind, libraryId, videoId] = url.pathname.split('/').filter(Boolean);

    if ((kind !== 'embed' && kind !== 'play') || libraryId !== BUNNY_LIBRARY_ID || !UUID_PATTERN.test(videoId ?? '')) {
        return null;
    }

    return videoId.toLowerCase();
}

// The address of Bunny's player for one video. Built only here, so the library ID is used in one place.
function buildBunnyEmbedUrl(videoId) {
    return `https://player.mediadelivery.net/embed/${BUNNY_LIBRARY_ID}/${videoId}`;
}

// Asks Bunny how long a video is, in whole seconds. The length comes from Bunny and never from a student's page,
// so "90% watched" means 90% of the real video. It refuses rather than guesses when Bunny can't say yet.
// Called before a transaction starts, so the database is never held waiting on the network.
async function fetchBunnyVideoLength(videoId) {
    if (!BUNNY_API_KEY || !BUNNY_LIBRARY_ID) {
        throw new Error('BUNNY_API_KEY and BUNNY_LIBRARY_ID must be set to look up video lengths.');
    }

    let response;

    try {
        response = await fetch(`https://video.bunnycdn.com/library/${BUNNY_LIBRARY_ID}/videos/${videoId}`, {
            headers: { AccessKey: BUNNY_API_KEY, Accept: 'application/json' },
            signal: AbortSignal.timeout(BUNNY_API_TIMEOUT_MS)
        });
    }
    catch (err) {
        // No answer at all (network down, or slower than the timeout). Worth retrying, so it's a 503.
        throw new Refusal(503, {
            error: 'Bunny could not be reached to check this video. Try again in a moment.',
            code: 'BUNNY_UNAVAILABLE'
        });
    }

    if (response.status === 404) {
        throw new Refusal(400, {
            error: 'Bunny has no video with that ID in this library.',
            code: 'BUNNY_VIDEO_NOT_FOUND'
        });
    }

    if (!response.ok) {
        // A 401 here means our API key is wrong: a setup problem, not the admin's mistake, so it's logged as a 500.
        throw new Error(`Bunny answered ${response.status} when asked about video ${videoId}.`);
    }

    const details = await response.json();
    const seconds = Math.round(Number(details.length));

    // Bunny reports a length of 0 until it has finished processing an upload.
    if (!Number.isFinite(seconds) || seconds <= 0) {
        throw new Refusal(409, {
            error: 'Bunny is still processing this video. Wait until it shows as finished in Bunny, then save again.',
            code: 'BUNNY_VIDEO_NOT_READY'
        });
    }

    return seconds;
}

// A video as the pages receive it: the stored columns, plus the player address for a Bunny video.
function formatVideo(row) {
    return { ...row, embed_url: row.bunny_video_id ? buildBunnyEmbedUrl(row.bunny_video_id) : null };
}

// Reads which Bunny video a request names. An old video_link is refused rather than ignored, so a page from before
// the switch can't believe its change was saved. { none: true } means the request didn't touch the video (a rename).
function readVideoSource(body) {
    if (body.video_link !== undefined) {
        return { error: BUNNY_VIDEO_ERROR };
    }
    if (body.bunny_video === undefined) {
        return { none: true };
    }
    const bunnyVideoId = cleanBunnyVideoId(body.bunny_video);
    if (!bunnyVideoId) {
        return { error: BUNNY_VIDEO_ERROR };
    }
    return { bunnyVideoId };
}

// A lesson's videos in order, ready to send: each Bunny video comes with its player address.
async function loadVideos(client, lessonId) {
    const result = await client.query(
        `SELECT ${VIDEO_COLUMNS} FROM lesson_videos WHERE subtopic_id = $1 ORDER BY position`,
        [lessonId]
    );

    return result.rows.map(formatVideo);
}

// The lessons in a topic, drafts included, with what an admin needs to see at a glance.
// "Has notes" means real text, so a blank note counts as no note.
async function loadAdminLessons(client, topicId) {
    const result = await client.query(
        `SELECT st.id, st.title, st.position, st.is_free, st.is_published, st.updated_at,
                (COALESCE(btrim(st.note_content), '') <> '') AS has_notes,
                (SELECT COUNT(*)::int FROM lesson_videos AS lv WHERE lv.subtopic_id = st.id) AS video_count,
                (SELECT COUNT(*)::int FROM quiz_questions AS qq WHERE qq.subtopic_id = st.id) AS question_count
         FROM subtopics AS st
         WHERE st.topic_id = $1
         ORDER BY st.position`,
        [topicId]
    );

    return result.rows;
}

// ---------- Quiz helpers ----------

// Quiz text from an admin form or an import: real text, trimmed, no longer than the limit. Returns the text, or null.
function cleanQuizText(value, maxLength) {
    if (typeof value !== 'string') {
        return null;
    }

    const text = value.trim();

    return text !== '' && text.length <= maxLength ? text : null;
}

// "Not sent", null and [] all mean the same thing: an empty list. So the editor can always send both lists.
function isEmptyList(value) {
    return value === undefined || value === null || (Array.isArray(value) && value.length === 0);
}

// The options of a multiple choice question: 2 to 6, each with text, all different, exactly one right.
// Returns { ok: true, value } or { ok: false, error }.
function cleanOptions(value) {
    if (!Array.isArray(value) || value.length < QUIZ_MIN_OPTIONS || value.length > QUIZ_MAX_OPTIONS) {
        return { ok: false, error: `A multiple choice question needs ${QUIZ_MIN_OPTIONS} to ${QUIZ_MAX_OPTIONS} options.` };
    }

    const options = [];
    const textsSeen = new Set();

    for (const entry of value) {
        // entry?.text is undefined for anything that isn't an object, so it fails the text check below.
        const text = cleanQuizText(entry?.text, QUIZ_OPTION_MAX_LENGTH);

        if (text === null) {
            return { ok: false, error: `Every option needs text, up to ${QUIZ_OPTION_MAX_LENGTH} characters.` };
        }

        if (typeof entry.is_correct !== 'boolean') {
            return { ok: false, error: 'Each option must say whether it is the right one (is_correct true or false).' };
        }

        // Two options that look the same would make the question unfair, so they're refused.
        const textKey = text.toLowerCase();

        if (textsSeen.has(textKey)) {
            return { ok: false, error: 'Two options have the same text. Each option must be different.' };
        }

        textsSeen.add(textKey);
        options.push({ text, is_correct: entry.is_correct });
    }

    // The database allows at most one right option. "Exactly one" spans rows, so it's checked here.
    if (options.filter((option) => option.is_correct).length !== 1) {
        return { ok: false, error: 'Mark exactly one option as the right answer.' };
    }

    return { ok: true, value: options };
}

// The accepted answers of a short answer question: 1 to 10, each with text. Repeats are dropped quietly,
// because "0.5" twice is a slip, not a problem worth stopping the save for.
// Returns { ok: true, value } or { ok: false, error }.
function cleanAcceptedAnswers(value) {
    if (!Array.isArray(value) || value.length === 0) {
        return { ok: false, error: 'A short answer question needs at least one accepted answer.' };
    }

    if (value.length > QUIZ_MAX_ACCEPTED_ANSWERS) {
        return { ok: false, error: `A question can have up to ${QUIZ_MAX_ACCEPTED_ANSWERS} accepted answers.` };
    }

    const answers = [];
    const answersSeen = new Set();

    for (const entry of value) {
        const answer = cleanQuizText(entry, QUIZ_ANSWER_MAX_LENGTH);

        if (answer === null) {
            return { ok: false, error: `Every accepted answer needs text, up to ${QUIZ_ANSWER_MAX_LENGTH} characters.` };
        }

        const answerKey = answer.toLowerCase();

        if (!answersSeen.has(answerKey)) {
            answersSeen.add(answerKey);
            answers.push(answer);
        }
    }

    return { ok: true, value: answers };
}

// Checks one question, as an admin sent it or as the import read it, and returns it ready to store.
// This is the one definition of a valid question: add, edit and import all use it.
// Returns { ok: true, value: { kind, prompt, explanation, accepted_answers, options } } or { ok: false, error }.
function cleanQuestion(body) {
    const { kind } = body;

    if (kind !== 'choice' && kind !== 'short') {
        return { ok: false, error: 'kind must be "choice" or "short".' };
    }

    const prompt = cleanQuizText(body.prompt, QUIZ_PROMPT_MAX_LENGTH);

    if (prompt === null) {
        return { ok: false, error: `The question needs text, up to ${QUIZ_PROMPT_MAX_LENGTH} characters.` };
    }

    // The explanation is optional: not sent, null and blank all mean "no explanation".
    let explanation = '';

    if (body.explanation !== undefined && body.explanation !== null) {
        if (typeof body.explanation !== 'string' || body.explanation.trim().length > QUIZ_EXPLANATION_MAX_LENGTH) {
            return { ok: false, error: `The explanation must be text, up to ${QUIZ_EXPLANATION_MAX_LENGTH} characters.` };
        }

        explanation = body.explanation.trim();
    }

    if (kind === 'choice') {
        // Refused rather than ignored, so a page that sent both can't believe both were saved.
        if (!isEmptyList(body.accepted_answers)) {
            return { ok: false, error: 'A multiple choice question has options, not accepted answers.' };
        }

        const options = cleanOptions(body.options);

        if (!options.ok) {
            return options;
        }

        return { ok: true, value: { kind, prompt, explanation, accepted_answers: [], options: options.value } };
    }

    if (!isEmptyList(body.options)) {
        return { ok: false, error: 'A short answer question has accepted answers, not options.' };
    }

    const answers = cleanAcceptedAnswers(body.accepted_answers);

    if (!answers.ok) {
        return answers;
    }

    return { ok: true, value: { kind, prompt, explanation, accepted_answers: answers.value, options: [] } };
}

// The markers of the import format (see QUIZ_PLAN.md). Options are capitals only, so a line like
// "a) find x" inside a question stays part of the question.
const IMPORT_QUESTION_LINE = /^Q:\s*(.*)$/i;
const IMPORT_OPTION_LINE = /^(\*?)\s*([A-F])\)\s*(.*)$/;
const IMPORT_ANSWER_LINE = /^Answer:\s*(.*)$/i;
const IMPORT_EXPLAIN_LINE = /^Explain:\s*(.*)$/i;
const IMPORT_OPTION_LETTERS = 'ABCDEF';

// Accepted answers are split on a bar with a space each side, so an answer like |-3| stays whole.
const IMPORT_ANSWER_SEPARATOR = ' | ';

// The first problem with a question's option letters: they must run A), B), C)... with none repeated or skipped.
// Only the first is reported, so one slip doesn't give a list of problems. Returns the message, or null.
function findOptionLetterProblem(draft) {
    const lettersSeen = new Set();

    for (const [index, option] of draft.options.entries()) {
        if (lettersSeen.has(option.letter)) {
            return `Question ${draft.number} has two ${option.letter}) options.`;
        }

        const expected = IMPORT_OPTION_LETTERS[index];

        if (option.letter !== expected) {
            return `Question ${draft.number}'s options skip a letter or are out of order: expected ${expected}), found ${option.letter}).`;
        }

        lettersSeen.add(option.letter);
    }

    return null;
}

// The problems with how one imported question is written (its markers), before its content is checked.
function findDraftProblems(draft) {
    const problems = [];
    const number = draft.number;
    const hasOptions = draft.options.length > 0;
    const hasAnswer = draft.answerLines.length > 0;

    if (draft.promptLines.join('\n').trim() === '') {
        problems.push(`Question ${number} has no question text after Q:.`);
    }

    if (hasOptions && hasAnswer) {
        problems.push(`Question ${number} has both options and an Answer line.`);
    }
    else if (!hasOptions && !hasAnswer) {
        problems.push(`Question ${number} has no options and no Answer line.`);
    }
    else if (hasOptions) {
        if (draft.options.length === 1) {
            problems.push(`Question ${number} has only one option.`);
        }
        else if (draft.options.length > QUIZ_MAX_OPTIONS) {
            problems.push(`Question ${number} has more than ${QUIZ_MAX_OPTIONS} options.`);
        }

        const starCount = draft.options.filter((option) => option.isCorrect).length;

        if (starCount === 0) {
            problems.push(`Question ${number} has no right answer marked with *.`);
        }
        else if (starCount > 1) {
            problems.push(`Question ${number} has more than one answer marked with *.`);
        }

        const letterProblem = findOptionLetterProblem(draft);

        if (letterProblem) {
            problems.push(letterProblem);
        }
    }

    if (draft.answerLines.length > 1) {
        problems.push(`Question ${number} has more than one Answer line. Put every accepted answer on one line, separated by | (a space each side).`);
    }

    if (draft.explanations.length > 1) {
        problems.push(`Question ${number} has more than one Explain line.`);
    }

    // An answer is one line, so text after it (that isn't a marker) has nowhere to go.
    if (draft.hasTextAfterAnswer) {
        problems.push(`Question ${number} has text after its Answer line. Start it with Explain:, or move it above the Answer line.`);
    }

    return problems;
}

// Reads pasted questions in the import format. Saves nothing: text in, { questions, problems } out.
// questions are ready to store (each passed cleanQuestion). problems are { question: number or null, message }.
// The server does the reading, so the format's rules live in one place.
function parseQuizImport(text) {
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    const drafts = [];
    const problems = [];
    let draft = null;
    // Where a line with no marker goes: the lines of the question, of the last option, or of the explanation.
    // null after an Answer line, because an answer is one line.
    let carryOn = null;
    let reportedTextBeforeFirstQuestion = false;

    lines.forEach((line, index) => {
        const trimmed = line.trimStart();
        const questionMatch = IMPORT_QUESTION_LINE.exec(trimmed);
        const optionMatch = IMPORT_OPTION_LINE.exec(trimmed);
        const answerMatch = IMPORT_ANSWER_LINE.exec(trimmed);
        const explainMatch = IMPORT_EXPLAIN_LINE.exec(trimmed);

        if (questionMatch) {
            draft = {
                number: drafts.length + 1,
                promptLines: [questionMatch[1]],
                options: [],
                answerLines: [],
                explanations: [],
                hasTextAfterAnswer: false
            };
            drafts.push(draft);
            carryOn = draft.promptLines;
            return;
        }

        if (draft === null) {
            // Only the first stray line is reported, so a pasted paragraph doesn't give a problem per line.
            if (trimmed !== '' && !reportedTextBeforeFirstQuestion) {
                problems.push({ question: null, message: `Line ${index + 1} comes before the first Q: line.` });
                reportedTextBeforeFirstQuestion = true;
            }
            return;
        }

        if (optionMatch) {
            const option = { letter: optionMatch[2], isCorrect: optionMatch[1] === '*', lines: [optionMatch[3]] };
            draft.options.push(option);
            carryOn = option.lines;
            return;
        }

        if (answerMatch) {
            draft.answerLines.push(answerMatch[1]);
            carryOn = null;
            return;
        }

        if (explainMatch) {
            const explanationLines = [explainMatch[1]];
            draft.explanations.push(explanationLines);
            carryOn = explanationLines;
            return;
        }

        // Blank lines are kept too, so a question can have paragraphs or a $$ ... $$ block. The ends are trimmed later.
        if (carryOn !== null) {
            carryOn.push(line);
        }
        else if (trimmed !== '') {
            draft.hasTextAfterAnswer = true;
        }
    });

    if (drafts.length === 0) {
        problems.push({ question: null, message: 'No questions found. Each question starts with Q:.' });
    }

    const questions = [];

    for (const current of drafts) {
        const draftProblems = findDraftProblems(current);

        if (draftProblems.length > 0) {
            draftProblems.forEach((message) => problems.push({ question: current.number, message }));
            continue;
        }

        const isChoice = current.options.length > 0;
        const fields = {
            prompt: current.promptLines.join('\n'),
            explanation: current.explanations.length === 1 ? current.explanations[0].join('\n') : ''
        };

        // The same check as the editor's, so an imported question can never be one the editor would refuse.
        const cleaned = cleanQuestion(isChoice
            ? {
                ...fields,
                kind: 'choice',
                options: current.options.map((option) => ({ text: option.lines.join('\n'), is_correct: option.isCorrect }))
            }
            : { ...fields, kind: 'short', accepted_answers: current.answerLines[0].split(IMPORT_ANSWER_SEPARATOR) });

        if (!cleaned.ok) {
            problems.push({ question: current.number, message: `Question ${current.number}: ${cleaned.error}` });
            continue;
        }

        questions.push(cleaned.value);
    }

    return { questions, problems };
}

// Why adding some questions would make the quiz too long, or null when they fit.
function describeQuizOverflow(existingCount, addingCount) {
    if (existingCount + addingCount <= QUIZ_MAX_QUESTIONS) {
        return null;
    }

    if (addingCount === 1) {
        return `A quiz can have up to ${QUIZ_MAX_QUESTIONS} questions, and this one is full.`;
    }

    return `This quiz has ${existingCount} questions, and adding ${addingCount} would make ${existingCount + addingCount}. A quiz can have up to ${QUIZ_MAX_QUESTIONS}.`;
}

// Puts each question's options (in order) inside it, in the shape every quiz answer uses.
// Options come in a second query rather than a join, so each question appears once.
async function attachOptions(client, questionRows) {
    if (questionRows.length === 0) {
        return [];
    }

    const result = await client.query(
        `SELECT id, question_id, position, text, is_correct
         FROM quiz_options
         WHERE question_id = ANY($1::int[])
         ORDER BY position`,
        [questionRows.map((row) => row.id)]
    );

    return questionRows.map((row) => ({
        ...row,
        options: result.rows
            .filter((option) => option.question_id === row.id)
            .map(({ id, position, text, is_correct }) => ({ id, position, text, is_correct }))
    }));
}

// A lesson's quiz in order, for the admin editor. Includes the right answers, so it's for admins only.
async function loadQuiz(client, lessonId) {
    const result = await client.query(
        `SELECT ${QUESTION_COLUMNS} FROM quiz_questions WHERE subtopic_id = $1 ORDER BY position`,
        [lessonId]
    );

    return attachOptions(client, result.rows);
}

// One question in the same shape, for the answers to add and edit.
async function loadQuestion(client, questionId) {
    const result = await client.query(`SELECT ${QUESTION_COLUMNS} FROM quiz_questions WHERE id = $1`, [questionId]);
    const [question] = await attachOptions(client, result.rows);

    return question;
}

async function countQuestions(client, lessonId) {
    const result = await client.query('SELECT COUNT(*)::int AS total FROM quiz_questions WHERE subtopic_id = $1', [lessonId]);

    return result.rows[0].total;
}

// Saves a question's options at positions 1, 2, 3... One at a time, because they share one connection anyway.
async function insertOptions(client, questionId, options) {
    for (const [index, option] of options.entries()) {
        await client.query(
            'INSERT INTO quiz_options (question_id, position, text, is_correct) VALUES ($1, $2, $3, $4)',
            [questionId, index + 1, option.text, option.is_correct]
        );
    }
}

// Saves a checked question (from cleanQuestion) at the end of a lesson's quiz, with its options. Returns its id.
// The caller must hold the lesson's lock, so two saves can't take the same position.
async function insertQuestion(client, lessonId, question) {
    const result = await client.query(
        `INSERT INTO quiz_questions (subtopic_id, position, kind, prompt, explanation, accepted_answers)
         VALUES ($1, (SELECT COALESCE(MAX(position), 0) + 1 FROM quiz_questions WHERE subtopic_id = $1), $2, $3, $4, $5)
         RETURNING id`,
        [lessonId, question.kind, question.prompt, question.explanation, question.accepted_answers]
    );
    const questionId = result.rows[0].id;

    await insertOptions(client, questionId, question.options);

    return questionId;
}

// Locks the lesson a question belongs to and returns the lesson's id, or stops the request if there's no such question.
// The question is looked for again after the lock, because another request may have deleted it while we waited.
async function lockQuestionLesson(client, questionId) {
    const found = await client.query('SELECT subtopic_id FROM quiz_questions WHERE id = $1', [questionId]);

    if (found.rowCount === 0) {
        throw new Refusal(404, { error: 'Question not found.' });
    }

    const lessonId = found.rows[0].subtopic_id;
    await lockLesson(client, lessonId);

    const stillThere = await client.query('SELECT 1 FROM quiz_questions WHERE id = $1', [questionId]);

    if (stillThere.rowCount === 0) {
        throw new Refusal(404, { error: 'Question not found.' });
    }

    return lessonId;
}

// The tables whose rows have an order within a parent. Table and column names can't be sent as values in a query,
// so they come from this fixed list and never from a request.
const ORDERED_TABLES = {
    modules: { parentTable: 'subjects', parentColumn: 'subject_id' },
    topics: { parentTable: 'modules', parentColumn: 'module_id' },
    subtopics: { parentTable: 'topics', parentColumn: 'topic_id' },
    // Locking the parent lesson here is the same lock as lockLesson, so moves wait for adds, edits and deletes.
    quiz_questions: { parentTable: 'subtopics', parentColumn: 'subtopic_id' }
};

// Moves a row one place up or down among the rows with the same parent. Returns the parent's id.
async function moveWithinParent(client, table, id, direction) {
    const config = ORDERED_TABLES[table];

    if (!config) {
        throw new Error(`Not an ordered table: ${table}`);
    }

    const { parentTable, parentColumn } = config;

    // Locking the parent makes everyone moving its children take turns.
    await client.query(
        `SELECT 1 FROM ${parentTable} WHERE id = (SELECT ${parentColumn} FROM ${table} WHERE id = $1) FOR UPDATE`,
        [id]
    );

    // Read after the lock, so the position is never out of date.
    const found = await client.query(`SELECT ${parentColumn} AS parent_id, position FROM ${table} WHERE id = $1`, [id]);

    if (found.rowCount === 0) {
        throw new Refusal(404, { error: 'Not found.' });
    }

    const { parent_id: parentId, position } = found.rows[0];

    // The neighbour is the next row in that direction, so gaps left by deleted rows don't matter.
    const neighbour = await client.query(
        direction === 'up'
            ? `SELECT id, position FROM ${table} WHERE ${parentColumn} = $1 AND position < $2 ORDER BY position DESC LIMIT 1`
            : `SELECT id, position FROM ${table} WHERE ${parentColumn} = $1 AND position > $2 ORDER BY position ASC LIMIT 1`,
        [parentId, position]
    );

    // Already first or last: nothing to move.
    if (neighbour.rowCount === 0) {
        return parentId;
    }

    const other = neighbour.rows[0];

    // Two rows can't share a place, so the swap goes in three moves, via a temporary place.
    await client.query(`UPDATE ${table} SET position = -1 WHERE id = $1`, [id]);
    await client.query(`UPDATE ${table} SET position = $2 WHERE id = $1`, [other.id, position]);
    await client.query(`UPDATE ${table} SET position = $2 WHERE id = $1`, [id, other.position]);

    return parentId;
}

// ---------- Browsing: levels, subjects, topics, lessons ----------
// Titles are public. Only a lesson's content is protected.

app.get('/levels', async (req, res) => {
    try {
        const result = await pool.query('SELECT id, name FROM levels ORDER BY id');
        res.json(result.rows);
    }
    catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

app.get('/levels/:id', async (req, res) => {
    const levelId = parsePositiveInt(req.params.id);

    if (levelId === null) {
        return res.status(400).json({ error: 'Invalid level id.' });
    }

    try {
        const result = await pool.query('SELECT id, name FROM levels WHERE id = $1', [levelId]);

        if (result.rowCount === 0) {
            return res.status(404).json({ error: 'Level not found.' });
        }

        res.json(result.rows[0]);
    }
    catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// The subjects of a level, optionally only one CAPE unit. A level with no subjects returns an empty list.
app.get('/levels/:id/subjects', async (req, res) => {
    const levelId = parsePositiveInt(req.params.id);
    const unit = req.query.unit === undefined ? null : Number(req.query.unit);

    if (levelId === null) {
        return res.status(400).json({ error: 'Invalid level id.' });
    }

    if (unit !== null && ![1, 2].includes(unit)) {
        return res.status(400).json({ error: 'Invalid unit.' });
    }

    try {
        // A null unit means "any unit", so the same query serves both cases.
        const result = await pool.query(
            `SELECT id, name, level_id, unit, description
             FROM subjects
             WHERE level_id = $1 AND ($2::int IS NULL OR unit = $2)
             ORDER BY id`,
            [levelId, unit]
        );

        res.json(result.rows);
    }
    catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// A subject's outline: its details, then each section with its topics. Students only see topics that have a live lesson,
// and sections that have at least one such topic, so a new, empty section stays invisible until something in it is ready.
app.get('/subjects/:id/outline', async (req, res) => {
    const subjectId = parsePositiveInt(req.params.id);

    if (subjectId === null) {
        return res.status(400).json({ error: 'Invalid subject id.' });
    }

    try {
        const subjectResult = await pool.query(
            `SELECT s.id, s.name, s.description, s.unit, l.id AS level_id, l.name AS level_name
             FROM subjects AS s
             JOIN levels AS l ON l.id = s.level_id
             WHERE s.id = $1`,
            [subjectId]
        );

        if (subjectResult.rowCount === 0) {
            return res.status(404).json({ error: 'Subject not found.' });
        }

        // The two lists don't depend on each other, so they run together.
        const [modulesResult, topicsResult] = await Promise.all([
            pool.query(
                'SELECT id, title, position FROM modules WHERE subject_id = $1 ORDER BY position',
                [subjectId]
            ),
            // A plain JOIN to the live lessons means a topic with none doesn't appear at all.
            pool.query(
                `SELECT t.id, t.module_id, t.title, t.position, COUNT(st.id)::int AS lesson_count
                 FROM topics AS t
                 JOIN modules AS m ON m.id = t.module_id
                 JOIN subtopics AS st ON st.topic_id = t.id AND st.is_published
                 WHERE m.subject_id = $1
                 GROUP BY t.id
                 ORDER BY t.position`,
                [subjectId]
            )
        ]);

        const modules = modulesResult.rows
            .map((moduleRow) => ({
                ...moduleRow,
                topics: topicsResult.rows.filter((topicRow) => topicRow.module_id === moduleRow.id)
            }))
            // A section with no visible topics is hidden too.
            .filter((moduleRow) => moduleRow.topics.length > 0);

        res.json({ ...subjectResult.rows[0], modules });
    }
    catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// The lessons in a topic. A topic with no lessons returns an empty list.
app.get('/topics/:id/subtopics', async (req, res) => {
    const topicId = parsePositiveInt(req.params.id);

    if (topicId === null) {
        return res.status(400).json({ error: 'Invalid topic id.' });
    }

    try {
        const result = await pool.query(
            'SELECT id, title, is_free FROM subtopics WHERE topic_id = $1 AND is_published ORDER BY position',
            [topicId]
        );

        res.json(result.rows);
    }
    catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// A lesson's public details: its title, where it sits in the syllabus, and which sections it has.
// It never includes the video link or the notes, so a visitor can see what a locked lesson is without being able to read it.
app.get('/subtopics/:id/context', async (req, res) => {
    const lessonId = parsePositiveInt(req.params.id);

    if (lessonId === null) {
        return res.status(400).json({ error: 'Invalid lesson id.' });
    }

    try {
        const result = await pool.query(
            `SELECT st.id,
                    st.title,
                    st.is_free,
                    EXISTS (SELECT 1 FROM lesson_videos AS lv WHERE lv.subtopic_id = st.id) AS has_video,
                    (SELECT COUNT(*)::int FROM lesson_videos AS lv WHERE lv.subtopic_id = st.id) AS video_count,
                    (st.note_content IS NOT NULL) AS has_notes,
                    t.id AS topic_id,
                    t.title AS topic_title,
                    s.id AS subject_id,
                    s.name AS subject_name,
                    l.name AS level_name
             FROM subtopics AS st
             JOIN topics AS t ON t.id = st.topic_id
             JOIN modules AS m ON m.id = t.module_id
             JOIN subjects AS s ON s.id = m.subject_id
             JOIN levels AS l ON l.id = s.level_id
             WHERE st.id = $1 AND st.is_published`,
            [lessonId]
        );

        if (result.rowCount === 0) {
            return res.status(404).json({ error: 'Lesson not found.' });
        }

        res.json(result.rows[0]);
    }
    catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// A lesson's content. Free lessons are open to everyone, and the rest need a logged-in student.
app.get('/subtopics/:id', optionalAuth, async (req, res) => {
    const lessonId = parsePositiveInt(req.params.id);

    if (lessonId === null) {
        return res.status(400).json({ error: 'Invalid lesson id.' });
    }

    try {
        const result = await pool.query(
            'SELECT title, note_content, is_free FROM subtopics WHERE id = $1 AND is_published',
            [lessonId]
        );

        if (result.rowCount === 0) {
            return res.status(404).json({ error: 'Lesson not found.' });
        }

        const lesson = result.rows[0];

        if (!lesson.is_free && !req.user) {
            return rejectToken(res, req.authError);
        }

        // Only after the access check, so a locked lesson's videos are never even read for a visitor.
        const videos = await loadVideos(pool, lessonId);

        res.json({ ...lesson, videos });
    }
    catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// ---------- Progress (logged-in students only) ----------

// The logged-in student's completed lessons in one subject, each with its topic, so a page can count them per topic.
// A subject with no progress, or one that doesn't exist, returns an empty list: the answer is "nothing completed".
app.get('/subjects/:id/progress', authenticateToken, async (req, res) => {
    const subjectId = parsePositiveInt(req.params.id);

    if (subjectId === null) {
        return res.status(400).json({ error: 'Invalid subject id.' });
    }

    try {
        const result = await pool.query(
            `SELECT lp.subtopic_id, st.topic_id
             FROM lesson_progress AS lp
             JOIN subtopics AS st ON st.id = lp.subtopic_id
             JOIN topics AS t ON t.id = st.topic_id
             JOIN modules AS m ON m.id = t.module_id
             WHERE lp.user_id = $1 AND m.subject_id = $2 AND st.is_published
             ORDER BY lp.subtopic_id`,
            [req.user.userId, subjectId]
        );

        res.json(result.rows);
    }
    catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Where the student should go next in a subject, for the course page's Continue button. The lesson they were last busy
// with, if it isn't finished; otherwise the first unfinished lesson after it in course order (or from the start).
// A student who hasn't begun gets the first lesson. Only live lessons count.
app.get('/subjects/:id/continue', authenticateToken, async (req, res) => {
    const subjectId = parsePositiveInt(req.params.id);

    if (subjectId === null) {
        return res.status(400).json({ error: 'Invalid subject id.' });
    }

    try {
        // Every live lesson in course order, each with whether it's complete and the student's latest activity on it.
        // GREATEST skips empty values, so a lesson only has a time if something happened on it.
        const result = await pool.query(
            `SELECT st.id, st.title, t.id AS topic_id, t.title AS topic_title,
                    (lp.completed_at IS NOT NULL) AS is_complete,
                    GREATEST(
                        lp.completed_at,
                        np.opened_at,
                        np.completed_at,
                        (SELECT MAX(vp.last_report_at)
                         FROM video_progress AS vp
                         JOIN lesson_videos AS lv ON lv.id = vp.video_id
                         WHERE lv.subtopic_id = st.id AND vp.user_id = $1)
                    ) AS last_activity_at
             FROM subtopics AS st
             JOIN topics AS t ON t.id = st.topic_id
             JOIN modules AS m ON m.id = t.module_id
             LEFT JOIN lesson_progress AS lp ON lp.subtopic_id = st.id AND lp.user_id = $1
             LEFT JOIN notes_progress AS np ON np.subtopic_id = st.id AND np.user_id = $1
             WHERE m.subject_id = $2 AND st.is_published
             ORDER BY m.position, t.position, st.position`,
            [req.user.userId, subjectId]
        );

        const lessons = result.rows;

        if (lessons.length === 0) {
            return res.json({ kind: 'empty', lesson: null });
        }

        // The lesson the student touched most recently, or -1 if they haven't touched any.
        let latestIndex = -1;

        lessons.forEach((lesson, index) => {
            if (lesson.last_activity_at
                && (latestIndex === -1 || lesson.last_activity_at > lessons[latestIndex].last_activity_at)) {
                latestIndex = index;
            }
        });

        const isUnfinished = (lesson) => !lesson.is_complete;
        let kind;
        let next;

        if (latestIndex === -1) {
            kind = 'start';
            next = lessons.find(isUnfinished) ?? null;
        }
        else if (isUnfinished(lessons[latestIndex])) {
            kind = 'continue';
            next = lessons[latestIndex];
        }
        else {
            kind = 'next';
            next = lessons.slice(latestIndex + 1).find(isUnfinished) ?? lessons.find(isUnfinished) ?? null;
        }

        if (next === null) {
            return res.json({ kind: 'done', lesson: null });
        }

        res.json({
            kind,
            lesson: { id: next.id, title: next.title, topic_id: next.topic_id, topic_title: next.topic_title }
        });
    }
    catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// ---------- Verified progress (logged-in students only) ----------

// What "finished" means. The page reports what happened; these rules, on the server, decide what counts.
const WATCHED_SHARE_NEEDED = 0.9;        // a video counts once 90% of its seconds have been played
const PLAYBACK_MAX_RATE = 2;             // the fastest speed allowed: 2x
const REPORT_SLACK_SECONDS = 5;          // room for timers that fire a little late
const FIRST_REPORT_MAX_SECONDS = 40;     // the first report has no earlier one to measure from
const REPORT_MAX_SECONDS = 120;          // no single report can claim more than this, however long the gap
const REPORT_MAX_RANGES = 20;
const READING_WORDS_PER_MINUTE = 250;
const NOTES_TIME_SHARE = 1 / 3;          // a third of normal reading time
const NOTES_MIN_SECONDS = 10;
const NOTES_MAX_SECONDS = 300;           // even very long notes never ask for more than 5 minutes

// How many seconds of a video must be played for it to count.
function secondsNeededToWatch(durationSeconds) {
    return Math.ceil(durationSeconds * WATCHED_SHARE_NEEDED);
}

// How long the notes must stay open before "read to the end" is believed: a third of normal reading time,
// between 10 seconds and 5 minutes. Short notes that fit on one screen still need the 10 seconds.
function secondsNeededToRead(noteContent) {
    const words = noteContent.trim().split(/\s+/).length;
    const readingSeconds = (words / READING_WORDS_PER_MINUTE) * 60;
    const needed = Math.round(readingSeconds * NOTES_TIME_SHARE);

    return Math.min(NOTES_MAX_SECONDS, Math.max(NOTES_MIN_SECONDS, needed));
}

function hasNotes(noteContent) {
    return typeof noteContent === 'string' && noteContent.trim() !== '';
}

// Reads the pieces of a video the page says were played, in seconds of video time, like { from: 0, to: 15.2 }.
// Returns { ranges } in whole seconds (cut at the video's end, empty pieces dropped), or { error }.
// Rounding to the nearest second keeps back-to-back reports joined: 14.6 ends one piece and starts the next as 15.
function readWatchedRanges(body, durationSeconds) {
    const pieces = body.ranges;

    if (!Array.isArray(pieces) || pieces.length === 0 || pieces.length > REPORT_MAX_RANGES) {
        return { error: `Send ranges: a list of 1 to ${REPORT_MAX_RANGES} pieces like { "from": 0, "to": 15 }.` };
    }

    const ranges = [];

    for (const piece of pieces) {
        const from = Number(piece?.from);
        const to = Number(piece?.to);

        if (!Number.isFinite(from) || !Number.isFinite(to) || from < 0 || to <= from) {
            return { error: 'Each piece needs a from and a to in seconds, with to after from.' };
        }

        const start = Math.round(from);
        const end = Math.min(Math.round(to), durationSeconds);

        if (end > start) {
            ranges.push({ start, end });
        }
    }

    return { ranges };
}

// Marks the lesson complete for this student once every part it has is done: every video, and the notes if it has
// notes. Safe to call again and again. Returns when the lesson was completed, or null if it isn't yet.
// A lesson completed before stays complete even if a video is added later: edits never erase progress.
async function completeLessonIfDone(client, userId, lessonId) {
    await client.query(
        `INSERT INTO lesson_progress (user_id, subtopic_id)
         SELECT $1, st.id
         FROM subtopics AS st
         WHERE st.id = $2
           AND st.is_published
           AND (COALESCE(btrim(st.note_content), '') = ''
                OR EXISTS (SELECT 1 FROM notes_progress AS np
                           WHERE np.user_id = $1 AND np.subtopic_id = st.id AND np.completed_at IS NOT NULL))
           AND NOT EXISTS (SELECT 1 FROM lesson_videos AS lv
                           WHERE lv.subtopic_id = st.id
                             AND NOT EXISTS (SELECT 1 FROM video_progress AS vp
                                             WHERE vp.user_id = $1 AND vp.video_id = lv.id
                                               AND vp.completed_at IS NOT NULL))
         ON CONFLICT (user_id, subtopic_id) DO NOTHING`,
        [userId, lessonId]
    );

    const result = await client.query(
        'SELECT completed_at FROM lesson_progress WHERE user_id = $1 AND subtopic_id = $2',
        [userId, lessonId]
    );

    return result.rows[0]?.completed_at ?? null;
}

// Sends the right answer for a failed progress request. The token still verifies for up to an hour after an account
// is deleted, and its inserts then fail on the user_id foreign key, so to the page that is an invalid login.
// A lesson or video deleted mid-request fails on its own key, which is simply "not found".
function handleProgressError(res, err) {
    if (err.code === '23503' && typeof err.constraint === 'string') {
        if (err.constraint.endsWith('_user_id_fkey')) {
            return rejectToken(res, 'INVALID_TOKEN');
        }

        if (err.constraint.endsWith('_subtopic_id_fkey') || err.constraint.endsWith('_video_id_fkey')) {
            return res.status(404).json({ error: 'Lesson not found.' });
        }
    }

    handleAdminError(res, err);
}

// Records seconds of a video the student played. The page sends a report every 15 seconds or so while playing, plus
// one on pause, at the end, and when the page is closed. The server checks each report against its own clock: no
// more than 2x the time that really passed since the last accepted report. The video counts at 90% of its seconds.
app.post('/videos/:id/watch', authenticateToken, async (req, res) => {
    const videoId = parsePositiveInt(req.params.id);

    if (videoId === null) {
        return res.status(400).json({ error: 'Invalid video id.' });
    }

    const body = readBody(req);
    const userId = req.user.userId;

    try {
        const outcome = await withTransaction(async (client) => {
            // Only videos in live lessons count: a draft is invisible to students, so it can't be watched either.
            const found = await client.query(
                `SELECT lv.subtopic_id, lv.duration_seconds
                 FROM lesson_videos AS lv
                 JOIN subtopics AS st ON st.id = lv.subtopic_id
                 WHERE lv.id = $1 AND st.is_published`,
                [videoId]
            );

            if (found.rowCount === 0) {
                throw new Refusal(404, { error: 'Video not found.' });
            }

            const lessonId = found.rows[0].subtopic_id;
            const durationSeconds = found.rows[0].duration_seconds;

            const read = readWatchedRanges(body, durationSeconds);

            if (read.error) {
                throw new Refusal(400, { error: read.error });
            }

            // FOR UPDATE locks the student's row, so two reports arriving together are checked one after the other.
            const previous = await client.query(
                `SELECT EXTRACT(EPOCH FROM (NOW() - last_report_at)) AS seconds_since
                 FROM video_progress
                 WHERE user_id = $1 AND video_id = $2
                 FOR UPDATE`,
                [userId, videoId]
            );

            const claimedSeconds = read.ranges.reduce((total, range) => total + (range.end - range.start), 0);
            const allowedSeconds = previous.rowCount === 0
                ? FIRST_REPORT_MAX_SECONDS
                : Math.min(REPORT_MAX_SECONDS, Number(previous.rows[0].seconds_since) * PLAYBACK_MAX_RATE + REPORT_SLACK_SECONDS);

            if (claimedSeconds > allowedSeconds) {
                throw new Refusal(409, {
                    error: 'That is more video than could have been played in the time that passed.',
                    code: 'REPORT_TOO_FAST'
                });
            }

            // range_agg joins the pieces into one set, and + merges that into what was already watched, so seconds
            // played twice count once and a skipped part stays a gap. (A report that was all past the end adds nothing.)
            if (read.ranges.length > 0) {
                await client.query(
                    `INSERT INTO video_progress (user_id, video_id, watched, last_report_at)
                     SELECT $1, $2, range_agg(int4range(piece.start_second, piece.end_second)), NOW()
                     FROM unnest($3::int[], $4::int[]) AS piece(start_second, end_second)
                     ON CONFLICT (user_id, video_id) DO UPDATE
                     SET watched = video_progress.watched + EXCLUDED.watched,
                         last_report_at = EXCLUDED.last_report_at`,
                    [userId, videoId, read.ranges.map((range) => range.start), read.ranges.map((range) => range.end)]
                );
            }

            const state = await client.query(
                `SELECT completed_at,
                        (SELECT COALESCE(SUM(upper(piece) - lower(piece)), 0) FROM unnest(watched) AS piece)::int AS watched_seconds
                 FROM video_progress
                 WHERE user_id = $1 AND video_id = $2`,
                [userId, videoId]
            );

            const watchedSeconds = state.rows[0]?.watched_seconds ?? 0;
            let completedAt = state.rows[0]?.completed_at ?? null;
            const secondsNeeded = secondsNeededToWatch(durationSeconds);

            if (completedAt === null && watchedSeconds >= secondsNeeded) {
                const marked = await client.query(
                    `UPDATE video_progress SET completed_at = NOW()
                     WHERE user_id = $1 AND video_id = $2
                     RETURNING completed_at`,
                    [userId, videoId]
                );

                completedAt = marked.rows[0].completed_at;
            }

            return {
                video_id: videoId,
                duration_seconds: durationSeconds,
                seconds_needed: secondsNeeded,
                watched_seconds: watchedSeconds,
                completed_at: completedAt,
                lesson_completed_at: await completeLessonIfDone(client, userId, lessonId)
            };
        });

        res.json(outcome);
    }
    catch (err) {
        handleProgressError(res, err);
    }
});

// Starts the reading clock when a student opens a lesson's notes. The time comes from the server, so a page can't
// claim it was open longer than it was. Each visit restarts the clock until the notes are finished, so the reading
// time has to happen in one sitting. Once finished, opening them again changes nothing.
app.post('/subtopics/:id/notes/open', authenticateToken, async (req, res) => {
    const lessonId = parsePositiveInt(req.params.id);

    if (lessonId === null) {
        return res.status(400).json({ error: 'Invalid lesson id.' });
    }

    const userId = req.user.userId;

    try {
        const lesson = await pool.query('SELECT note_content FROM subtopics WHERE id = $1 AND is_published', [lessonId]);

        if (lesson.rowCount === 0) {
            return res.status(404).json({ error: 'Lesson not found.' });
        }

        const noteContent = lesson.rows[0].note_content;

        if (!hasNotes(noteContent)) {
            return res.status(409).json({ error: 'This lesson has no notes.', code: 'LESSON_HAS_NO_NOTES' });
        }

        await pool.query(
            `INSERT INTO notes_progress (user_id, subtopic_id)
             VALUES ($1, $2)
             ON CONFLICT (user_id, subtopic_id) DO UPDATE
             SET opened_at = NOW()
             WHERE notes_progress.completed_at IS NULL`,
            [userId, lessonId]
        );

        const state = await pool.query(
            'SELECT opened_at, completed_at FROM notes_progress WHERE user_id = $1 AND subtopic_id = $2',
            [userId, lessonId]
        );

        res.json({
            opened_at: state.rows[0].opened_at,
            completed_at: state.rows[0].completed_at,
            seconds_needed: secondsNeededToRead(noteContent)
        });
    }
    catch (err) {
        handleProgressError(res, err);
    }
});

// Records that the student reached the end of the notes. The page decides "reached the end" (it's the only one
// that can see the scrolling); the server decides whether enough time has passed since the notes were opened.
app.post('/subtopics/:id/notes/read', authenticateToken, async (req, res) => {
    const lessonId = parsePositiveInt(req.params.id);

    if (lessonId === null) {
        return res.status(400).json({ error: 'Invalid lesson id.' });
    }

    const userId = req.user.userId;

    try {
        const outcome = await withTransaction(async (client) => {
            const lesson = await client.query('SELECT note_content FROM subtopics WHERE id = $1 AND is_published', [lessonId]);

            if (lesson.rowCount === 0) {
                throw new Refusal(404, { error: 'Lesson not found.' });
            }

            const noteContent = lesson.rows[0].note_content;

            if (!hasNotes(noteContent)) {
                throw new Refusal(409, { error: 'This lesson has no notes.', code: 'LESSON_HAS_NO_NOTES' });
            }

            const found = await client.query(
                `SELECT completed_at, EXTRACT(EPOCH FROM (NOW() - opened_at)) AS seconds_open
                 FROM notes_progress
                 WHERE user_id = $1 AND subtopic_id = $2
                 FOR UPDATE`,
                [userId, lessonId]
            );

            if (found.rowCount === 0) {
                throw new Refusal(409, { error: 'Open the notes before finishing them.', code: 'NOTES_NOT_OPENED' });
            }

            let completedAt = found.rows[0].completed_at;
            const secondsNeeded = secondsNeededToRead(noteContent);

            if (completedAt === null) {
                const secondsOpen = Number(found.rows[0].seconds_open);

                if (secondsOpen < secondsNeeded) {
                    throw new Refusal(409, {
                        error: 'Keep reading: the notes have not been open long enough yet.',
                        code: 'NOTES_TOO_SOON',
                        seconds_left: Math.ceil(secondsNeeded - secondsOpen)
                    });
                }

                const marked = await client.query(
                    `UPDATE notes_progress SET completed_at = NOW()
                     WHERE user_id = $1 AND subtopic_id = $2
                     RETURNING completed_at`,
                    [userId, lessonId]
                );

                completedAt = marked.rows[0].completed_at;
            }

            return {
                completed_at: completedAt,
                seconds_needed: secondsNeeded,
                lesson_completed_at: await completeLessonIfDone(client, userId, lessonId)
            };
        });

        res.json(outcome);
    }
    catch (err) {
        handleProgressError(res, err);
    }
});

// The student's progress on one lesson, part by part, for the study page: each video's watched seconds and the notes.
app.get('/subtopics/:id/progress', authenticateToken, async (req, res) => {
    const lessonId = parsePositiveInt(req.params.id);

    if (lessonId === null) {
        return res.status(400).json({ error: 'Invalid lesson id.' });
    }

    const userId = req.user.userId;

    try {
        const lesson = await pool.query('SELECT note_content FROM subtopics WHERE id = $1 AND is_published', [lessonId]);

        if (lesson.rowCount === 0) {
            return res.status(404).json({ error: 'Lesson not found.' });
        }

        const noteContent = lesson.rows[0].note_content;

        // Every video in the lesson, with zeros for the ones the student hasn't started (LEFT JOIN).
        const videos = await pool.query(
            `SELECT lv.id AS video_id,
                    lv.duration_seconds,
                    vp.completed_at,
                    (SELECT COALESCE(SUM(upper(piece) - lower(piece)), 0) FROM unnest(vp.watched) AS piece)::int AS watched_seconds
             FROM lesson_videos AS lv
             LEFT JOIN video_progress AS vp ON vp.video_id = lv.id AND vp.user_id = $1
             WHERE lv.subtopic_id = $2
             ORDER BY lv.position`,
            [userId, lessonId]
        );

        const notes = hasNotes(noteContent)
            ? await pool.query(
                'SELECT opened_at, completed_at FROM notes_progress WHERE user_id = $1 AND subtopic_id = $2',
                [userId, lessonId]
            )
            : null;

        const completion = await pool.query(
            'SELECT completed_at FROM lesson_progress WHERE user_id = $1 AND subtopic_id = $2',
            [userId, lessonId]
        );

        res.json({
            lesson_completed_at: completion.rows[0]?.completed_at ?? null,
            notes: notes === null ? null : {
                opened_at: notes.rows[0]?.opened_at ?? null,
                completed_at: notes.rows[0]?.completed_at ?? null,
                seconds_needed: secondsNeededToRead(noteContent)
            },
            videos: videos.rows.map((video) => ({
                video_id: video.video_id,
                duration_seconds: video.duration_seconds,
                seconds_needed: secondsNeededToWatch(video.duration_seconds),
                watched_seconds: video.watched_seconds,
                completed_at: video.completed_at
            }))
        });
    }
    catch (err) {
        handleProgressError(res, err);
    }
});

// ---------- Admin (admins only) ----------

// One gate for everything under /admin, so a route added later can't forget it.
// It must stay above every admin route, because Express runs things from the top down.
app.use('/admin', authenticateToken, requireAdmin);

// The lessons in a topic, drafts included.
app.get('/admin/topics/:id/lessons', async (req, res) => {
    const topicId = parsePositiveInt(req.params.id);

    if (topicId === null) {
        return res.status(400).json({ error: 'Invalid topic id.' });
    }

    try {
        const topicResult = await pool.query('SELECT 1 FROM topics WHERE id = $1', [topicId]);

        if (topicResult.rowCount === 0) {
            return res.status(404).json({ error: 'Topic not found.' });
        }

        res.json(await loadAdminLessons(pool, topicId));
    }
    catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// One lesson in full, for the editor: its content, its place in the syllabus, and its videos. Drafts are included.
app.get('/admin/lessons/:id', async (req, res) => {
    const lessonId = parsePositiveInt(req.params.id);

    if (lessonId === null) {
        return res.status(400).json({ error: 'Invalid lesson id.' });
    }

    try {
        const lessonResult = await pool.query(
            `SELECT st.id, st.title, st.note_content, st.position, st.is_free, st.is_published, st.updated_at,
                    (SELECT COUNT(*)::int FROM quiz_questions AS qq WHERE qq.subtopic_id = st.id) AS question_count,
                    t.id AS topic_id, t.title AS topic_title,
                    s.id AS subject_id, s.name AS subject_name
             FROM subtopics AS st
             JOIN topics AS t ON t.id = st.topic_id
             JOIN modules AS m ON m.id = t.module_id
             JOIN subjects AS s ON s.id = m.subject_id
             WHERE st.id = $1`,
            [lessonId]
        );

        if (lessonResult.rowCount === 0) {
            return res.status(404).json({ error: 'Lesson not found.' });
        }

        const lesson = lessonResult.rows[0];
        const videos = await loadVideos(pool, lessonId);

        res.json({
            ...lesson,
            videos,
            publish_problems: findPublishProblems({ ...lesson, video_count: videos.length })
        });
    }
    catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Creates a new lesson at the end of a topic. It starts as an empty draft, so students can't see it.
app.post('/admin/topics/:id/lessons', async (req, res) => {
    const topicId = parsePositiveInt(req.params.id);

    if (topicId === null) {
        return res.status(400).json({ error: 'Invalid topic id.' });
    }

    const title = cleanTitle(readBody(req).title);

    if (title === null) {
        return res.status(400).json({ error: `A title is required, up to ${TITLE_MAX_LENGTH} characters.` });
    }

    try {
        // The position is worked out in the same statement as the insert: one more than the highest in this topic.
        const result = await pool.query(
            `INSERT INTO subtopics (title, position, topic_id)
             VALUES ($1, (SELECT COALESCE(MAX(position), 0) + 1 FROM subtopics WHERE topic_id = $2), $2)
             RETURNING id, title, position, is_free, is_published, updated_at`,
            [title, topicId]
        );

        res.status(201).json(result.rows[0]);
    }
    catch (err) {
        // 23503 is a foreign key violation: the topic doesn't exist.
        if (err.code === '23503') {
            return res.status(404).json({ error: 'Topic not found.' });
        }

        // 23505 is a unique violation: another lesson took the same position at the same moment.
        if (err.code === '23505') {
            return res.status(409).json({ error: 'Another lesson was added at the same moment. Please try again.' });
        }

        console.error(err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Changes a lesson's title, notes or free setting. Only the fields sent are changed.
// It never changes is_published or the order: publishing has its own rules, and ordering has its own route.
app.patch('/admin/lessons/:id', async (req, res) => {
    const lessonId = parsePositiveInt(req.params.id);

    if (lessonId === null) {
        return res.status(400).json({ error: 'Invalid lesson id.' });
    }

    const body = readBody(req);
    const hasTitle = 'title' in body;
    const hasNotes = 'note_content' in body;
    const hasFree = 'is_free' in body;

    if (!hasTitle && !hasNotes && !hasFree) {
        return res.status(400).json({ error: 'Send at least one of: title, note_content, is_free.' });
    }

    try {
        const currentResult = await pool.query(
            `SELECT title, note_content, is_free, is_published,
                    (SELECT COUNT(*)::int FROM lesson_videos AS lv WHERE lv.subtopic_id = subtopics.id) AS video_count
             FROM subtopics
             WHERE id = $1`,
            [lessonId]
        );

        if (currentResult.rowCount === 0) {
            return res.status(404).json({ error: 'Lesson not found.' });
        }

        const current = currentResult.rows[0];
        let title = current.title;
        let notes = current.note_content;
        let isFree = current.is_free;

        if (hasTitle) {
            const cleaned = cleanTitle(body.title);

            if (cleaned === null) {
                return res.status(400).json({ error: `A title is required, up to ${TITLE_MAX_LENGTH} characters.` });
            }

            title = cleaned;
        }

        if (hasNotes) {
            const cleaned = cleanNotes(body.note_content);

            if (!cleaned.ok) {
                return res.status(400).json({ error: 'Notes must be text, or null to clear them.' });
            }

            notes = cleaned.value;
        }

        if (hasFree) {
            if (typeof body.is_free !== 'boolean') {
                return res.status(400).json({ error: 'is_free must be true or false.' });
            }

            isFree = body.is_free;
        }

        // A live lesson must keep meeting the publishing rules, at every save.
        if (current.is_published && findPublishProblems({ title, note_content: notes, video_count: current.video_count }).length > 0) {
            return res.status(409).json({
                error: 'A live lesson needs notes or at least one video. Add one, or unpublish the lesson first.',
                code: 'LESSON_WOULD_BE_EMPTY'
            });
        }

        const result = await pool.query(
            `UPDATE subtopics
             SET title = $1, note_content = $2, is_free = $3, updated_at = NOW()
             WHERE id = $4
             RETURNING id, title, note_content, position, is_free, is_published, updated_at`,
            [title, notes, isFree, lessonId]
        );

        res.json(result.rows[0]);
    }
    catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Makes a lesson visible to students, but only if it meets the publishing rules.
// The check and the change happen in one statement, so nothing can slip in between them.
app.post('/admin/lessons/:id/publish', async (req, res) => {
    const lessonId = parsePositiveInt(req.params.id);

    if (lessonId === null) {
        return res.status(400).json({ error: 'Invalid lesson id.' });
    }

    try {
        // Publishing a lesson that is already published changes nothing, including its "last edited" time.
        const result = await pool.query(
            `UPDATE subtopics
             SET is_published = TRUE,
                 updated_at = CASE WHEN is_published THEN updated_at ELSE NOW() END
             WHERE id = $1
               AND btrim(title) <> ''
               AND (COALESCE(btrim(note_content), '') <> ''
                    OR EXISTS (SELECT 1 FROM lesson_videos AS lv WHERE lv.subtopic_id = subtopics.id))
             RETURNING id, title, position, is_free, is_published, updated_at`,
            [lessonId]
        );

        if (result.rowCount === 1) {
            return res.json(result.rows[0]);
        }

        // Nothing changed: either there is no such lesson, or it isn't ready. Find out which, and say why.
        const lessonResult = await pool.query(
            `SELECT title, note_content,
                    (SELECT COUNT(*)::int FROM lesson_videos AS lv WHERE lv.subtopic_id = subtopics.id) AS video_count
             FROM subtopics
             WHERE id = $1`,
            [lessonId]
        );

        if (lessonResult.rowCount === 0) {
            return res.status(404).json({ error: 'Lesson not found.' });
        }

        const problems = findPublishProblems(lessonResult.rows[0]);

        res.status(409).json({
            error: problems.length > 0 ? 'This lesson is not ready to publish.' : 'The lesson changed while publishing. Please try again.',
            code: 'LESSON_NOT_READY',
            problems
        });
    }
    catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Hides a lesson from students again. Nothing is deleted, and students keep their progress on it.
app.post('/admin/lessons/:id/unpublish', async (req, res) => {
    const lessonId = parsePositiveInt(req.params.id);

    if (lessonId === null) {
        return res.status(400).json({ error: 'Invalid lesson id.' });
    }

    try {
        const result = await pool.query(
            `UPDATE subtopics
             SET is_published = FALSE,
                 updated_at = CASE WHEN is_published THEN NOW() ELSE updated_at END
             WHERE id = $1
             RETURNING id, title, position, is_free, is_published, updated_at`,
            [lessonId]
        );

        if (result.rowCount === 0) {
            return res.status(404).json({ error: 'Lesson not found.' });
        }

        res.json(result.rows[0]);
    }
    catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Internal server error' });
    }

});

// Adds a video at the end of a lesson's list. bunny_video is the embed (or play) address copied from Bunny, or just the video ID.
// Until the old links are removed (step 5g-5), video_link is still accepted on its own, so the current editor keeps working.
app.post('/admin/lessons/:id/videos', async (req, res) => {
    const lessonId = parsePositiveInt(req.params.id);

    if (lessonId === null) {
        return res.status(400).json({ error: 'Invalid lesson id.' });
    }

    const body = readBody(req);
    const source = readVideoSource(body);

    if (source.error) {
        return res.status(400).json({ error: source.error });
    }

    if (source.none) {
        return res.status(400).json({ error: BUNNY_VIDEO_ERROR });
    }

    const title = cleanVideoTitle(body.title ?? null);

    if (!title.ok) {
        return res.status(400).json({ error: `A video title must be text, up to ${TITLE_MAX_LENGTH} characters.` });
    }

    try {
        // Asked before the transaction, so the lesson isn't locked while we wait on Bunny.
        const durationSeconds = await fetchBunnyVideoLength(source.bunnyVideoId);
        const video = await withTransaction(async (client) => {
            await lockLesson(client, lessonId);

            const result = await client.query(
                `INSERT INTO lesson_videos (subtopic_id, title, bunny_video_id, duration_seconds, position)
                 VALUES ($1, $2, $3, $4, (SELECT COALESCE(MAX(position), 0) + 1 FROM lesson_videos WHERE subtopic_id = $1))
                 RETURNING ${VIDEO_COLUMNS}`,
                [lessonId, title.value, source.bunnyVideoId, durationSeconds]
            );

            await client.query('UPDATE subtopics SET updated_at = NOW() WHERE id = $1', [lessonId]);

            return formatVideo(result.rows[0]);
        });

        res.status(201).json(video);
    }
    catch (err) {
        handleAdminError(res, err);
    }
});

// Changes a video's title, or its source. Only what is sent is changed.
// A new source replaces the old one completely: sending a Bunny video clears the old link, which is how a video moves to Bunny.
app.patch('/admin/videos/:id', async (req, res) => {
    const videoId = parsePositiveInt(req.params.id);

    if (videoId === null) {
        return res.status(400).json({ error: 'Invalid video id.' });
    }

    const body = readBody(req);
    const hasTitle = 'title' in body;
    const source = readVideoSource(body);

    if (source.error) {
        return res.status(400).json({ error: source.error });
    }

    if (!hasTitle && source.none) {
        return res.status(400).json({ error: 'Send at least one of: title, bunny_video.' });
    }

    let newTitle = null;

    if (hasTitle) {
        const cleaned = cleanVideoTitle(body.title);

        if (!cleaned.ok) {
            return res.status(400).json({ error: `A video title must be text, up to ${TITLE_MAX_LENGTH} characters.` });
        }

        newTitle = cleaned.value;
    }

    const hasSource = !source.none;

       try {
        // Only a new video needs its length checked. A rename never calls Bunny.
        const durationSeconds = hasSource ? await fetchBunnyVideoLength(source.bunnyVideoId) : null;

        const video = await withTransaction(async (client) => {
            const found = await client.query('SELECT subtopic_id, bunny_video_id FROM lesson_videos WHERE id = $1', [videoId]);

            if (found.rowCount === 0) {
                throw new Refusal(404, { error: 'Video not found.' });
            }

            const lessonId = found.rows[0].subtopic_id;
            await lockLesson(client, lessonId);

            const result = await client.query(
                `UPDATE lesson_videos
                 SET title = CASE WHEN $2 THEN $3 ELSE title END,
                     bunny_video_id = CASE WHEN $4 THEN $5::uuid ELSE bunny_video_id END,
                     duration_seconds = CASE WHEN $4 THEN $6 ELSE duration_seconds END
                 WHERE id = $1
                 RETURNING ${VIDEO_COLUMNS}`,
                [videoId, hasTitle, newTitle ?? null, hasSource, source.bunnyVideoId ?? null, durationSeconds]
            );

            // Seconds watched of the old video say nothing about the new one, so they go.
            // Lesson completions live in lesson_progress and are untouched: edits never erase progress.
            if (hasSource && found.rows[0].bunny_video_id !== source.bunnyVideoId) {
                await client.query('DELETE FROM video_progress WHERE video_id = $1', [videoId]);
            }

            await client.query('UPDATE subtopics SET updated_at = NOW() WHERE id = $1', [lessonId]);

            return formatVideo(result.rows[0]);
        });

        res.json(video);
    }
    catch (err) {
        handleAdminError(res, err);
    }
});

// Moves a video one place up or down in its lesson. Sends back the lesson's videos in their new order.
app.post('/admin/videos/:id/move', async (req, res) => {
    const videoId = parsePositiveInt(req.params.id);

    if (videoId === null) {
        return res.status(400).json({ error: 'Invalid video id.' });
    }

    const direction = readBody(req).direction;

    if (direction !== 'up' && direction !== 'down') {
        return res.status(400).json({ error: 'direction must be "up" or "down".' });
    }

    try {
        const videos = await withTransaction(async (client) => {
            const found = await client.query('SELECT subtopic_id, position FROM lesson_videos WHERE id = $1', [videoId]);

            if (found.rowCount === 0) {
                throw new Refusal(404, { error: 'Video not found.' });
            }

            const { subtopic_id: lessonId, position } = found.rows[0];
            await lockLesson(client, lessonId);

            // The neighbour is the next video in that direction, so gaps left by removed videos don't matter.
            const neighbour = await client.query(
                direction === 'up'
                    ? 'SELECT id, position FROM lesson_videos WHERE subtopic_id = $1 AND position < $2 ORDER BY position DESC LIMIT 1'
                    : 'SELECT id, position FROM lesson_videos WHERE subtopic_id = $1 AND position > $2 ORDER BY position ASC LIMIT 1',
                [lessonId, position]
            );

            // Already first or last: nothing to move.
            if (neighbour.rowCount === 0) {
                return loadVideos(client, lessonId);
            }

            const other = neighbour.rows[0];

            // Two videos can't share a place, so the swap goes in three moves, via a temporary place.
            await client.query('UPDATE lesson_videos SET position = -1 WHERE id = $1', [videoId]);
            await client.query('UPDATE lesson_videos SET position = $2 WHERE id = $1', [other.id, position]);
            await client.query('UPDATE lesson_videos SET position = $2 WHERE id = $1', [videoId, other.position]);

            await client.query('UPDATE subtopics SET updated_at = NOW() WHERE id = $1', [lessonId]);

            return loadVideos(client, lessonId);
        });

        res.json(videos);
    }
    catch (err) {
        handleAdminError(res, err);
    }
});

// Removes a video. A live lesson can't lose its last piece of content, so that is refused.
app.delete('/admin/videos/:id', async (req, res) => {
    const videoId = parsePositiveInt(req.params.id);

    if (videoId === null) {
        return res.status(400).json({ error: 'Invalid video id.' });
    }

    try {
        const videos = await withTransaction(async (client) => {
            const found = await client.query('SELECT subtopic_id FROM lesson_videos WHERE id = $1', [videoId]);

            if (found.rowCount === 0) {
                throw new Refusal(404, { error: 'Video not found.' });
            }

            const lessonId = found.rows[0].subtopic_id;
            const lesson = await lockLesson(client, lessonId);
            const count = await client.query('SELECT COUNT(*)::int AS total FROM lesson_videos WHERE subtopic_id = $1', [lessonId]);

            // The rules are checked as they would be AFTER the removal.
            const wouldBeEmpty = findPublishProblems({
                title: lesson.title,
                note_content: lesson.note_content,
                video_count: count.rows[0].total - 1
            }).length > 0;

            if (lesson.is_published && wouldBeEmpty) {
                throw new Refusal(409, {
                    error: 'A live lesson needs notes or at least one video. Add notes, or unpublish the lesson first.',
                    code: 'LESSON_WOULD_BE_EMPTY'
                });
            }

            await client.query('DELETE FROM lesson_videos WHERE id = $1', [videoId]);
            await client.query('UPDATE subtopics SET updated_at = NOW() WHERE id = $1', [lessonId]);

            return loadVideos(client, lessonId);
        });

        res.json(videos);
    }
    catch (err) {
        handleAdminError(res, err);
    }
});

// ---------- Admin: quizzes ----------
// A quiz isn't part of publishing (a lesson still needs notes or a video), so none of these check is_published.
// Changes to a live lesson's quiz show at once, like edits to its notes.

// A lesson's quiz in order, with the right answers, for the editor. Drafts are included.
app.get('/admin/lessons/:id/quiz', async (req, res) => {
    const lessonId = parsePositiveInt(req.params.id);

    if (lessonId === null) {
        return res.status(400).json({ error: 'Invalid lesson id.' });
    }

    try {
        const lessonResult = await pool.query('SELECT 1 FROM subtopics WHERE id = $1', [lessonId]);

        if (lessonResult.rowCount === 0) {
            return res.status(404).json({ error: 'Lesson not found.' });
        }

        res.json(await loadQuiz(pool, lessonId));
    }
    catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Adds a question, with its options or accepted answers, at the end of a lesson's quiz.
app.post('/admin/lessons/:id/questions', async (req, res) => {
    const lessonId = parsePositiveInt(req.params.id);

    if (lessonId === null) {
        return res.status(400).json({ error: 'Invalid lesson id.' });
    }

    const cleaned = cleanQuestion(readBody(req));

    if (!cleaned.ok) {
        return res.status(400).json({ error: cleaned.error });
    }

    try {
        const question = await withTransaction(async (client) => {
            await lockLesson(client, lessonId);

            // Counted under the lock, so two tabs can't both add the 100th question.
            const overflow = describeQuizOverflow(await countQuestions(client, lessonId), 1);

            if (overflow) {
                throw new Refusal(409, { error: overflow, code: 'QUIZ_FULL' });
            }

            const questionId = await insertQuestion(client, lessonId, cleaned.value);
            await client.query('UPDATE subtopics SET updated_at = NOW() WHERE id = $1', [lessonId]);

            return loadQuestion(client, questionId);
        });

        res.status(201).json(question);
    }
    catch (err) {
        handleAdminError(res, err);
    }
});

// Replaces a question with what was sent: the whole question every time, because its parts depend on each other
// (changing kind changes whether it has options or accepted answers).
// Past attempts keep their scores and right/wrong marks: edits never erase progress.
app.put('/admin/questions/:id', async (req, res) => {
    const questionId = parsePositiveInt(req.params.id);

    if (questionId === null) {
        return res.status(400).json({ error: 'Invalid question id.' });
    }

    const cleaned = cleanQuestion(readBody(req));

    if (!cleaned.ok) {
        return res.status(400).json({ error: cleaned.error });
    }

    try {
        const question = await withTransaction(async (client) => {
            const lessonId = await lockQuestionLesson(client, questionId);
            const { kind, prompt, explanation, accepted_answers: acceptedAnswers, options } = cleaned.value;

            await client.query(
                `UPDATE quiz_questions
                 SET kind = $2, prompt = $3, explanation = $4, accepted_answers = $5, updated_at = NOW()
                 WHERE id = $1`,
                [questionId, kind, prompt, explanation, acceptedAnswers]
            );

            // The options are rebuilt from scratch. That's safe because no attempt stores an option id:
            // on purpose, nothing a student chose is kept.
            await client.query('DELETE FROM quiz_options WHERE question_id = $1', [questionId]);
            await insertOptions(client, questionId, options);
            await client.query('UPDATE subtopics SET updated_at = NOW() WHERE id = $1', [lessonId]);

            return loadQuestion(client, questionId);
        });

        res.json(question);
    }
    catch (err) {
        handleAdminError(res, err);
    }
});

// Moves a question one place up or down. Sends back the whole quiz in its new order.
// The lesson's "last edited" time isn't changed: students get the questions shuffled, so the order changes nothing they see.
app.post('/admin/questions/:id/move', async (req, res) => {
    const questionId = parsePositiveInt(req.params.id);

    if (questionId === null) {
        return res.status(400).json({ error: 'Invalid question id.' });
    }

    const direction = readBody(req).direction;

    if (direction !== 'up' && direction !== 'down') {
        return res.status(400).json({ error: 'direction must be "up" or "down".' });
    }

    try {
        const questions = await withTransaction(async (client) => {
            const lessonId = await moveWithinParent(client, 'quiz_questions', questionId, direction);

            return loadQuiz(client, lessonId);
        });

        res.json(questions);
    }
    catch (err) {
        handleAdminError(res, err);
    }
});

// Deletes a question with its options. Its right/wrong marks in past attempts go too (CASCADE),
// but those attempts keep their scores. The page asks before calling this.
app.delete('/admin/questions/:id', async (req, res) => {
    const questionId = parsePositiveInt(req.params.id);

    if (questionId === null) {
        return res.status(400).json({ error: 'Invalid question id.' });
    }

    try {
        const questions = await withTransaction(async (client) => {
            const lessonId = await lockQuestionLesson(client, questionId);

            await client.query('DELETE FROM quiz_questions WHERE id = $1', [questionId]);
            await client.query('UPDATE subtopics SET updated_at = NOW() WHERE id = $1', [lessonId]);

            return loadQuiz(client, lessonId);
        });

        res.json(questions);
    }
    catch (err) {
        handleAdminError(res, err);
    }
});

// Reads pasted questions in the import format (see QUIZ_PLAN.md).
// With ?check=true it saves nothing and says what it found. Without it, it adds every question at the end,
// or nothing at all if there's any problem (all or nothing, in one transaction).
app.post('/admin/lessons/:id/questions/import', async (req, res) => {
    const lessonId = parsePositiveInt(req.params.id);

    if (lessonId === null) {
        return res.status(400).json({ error: 'Invalid lesson id.' });
    }

    const isCheck = req.query.check === 'true';
    const text = readBody(req).text;

    if (typeof text !== 'string' || text.trim() === '') {
        return res.status(400).json({ error: 'Paste some questions to import.' });
    }

    if (text.length > QUIZ_IMPORT_MAX_LENGTH) {
        return res.status(400).json({
            error: `An import can be up to ${QUIZ_IMPORT_MAX_LENGTH} characters. Split it into smaller parts.`
        });
    }

    // Read again on the real import too, because the text may have changed since the check.
    const { questions, problems } = parseQuizImport(text);

    try {
        if (isCheck) {
            const lessonResult = await pool.query('SELECT 1 FROM subtopics WHERE id = $1', [lessonId]);

            if (lessonResult.rowCount === 0) {
                return res.status(404).json({ error: 'Lesson not found.' });
            }

            const existingCount = await countQuestions(pool, lessonId);
            const overflow = describeQuizOverflow(existingCount, questions.length);
            const allProblems = overflow ? [...problems, { question: null, message: overflow }] : problems;

            return res.json({ ok: allProblems.length === 0, problems: allProblems, questions, existing_count: existingCount });
        }

        if (problems.length > 0) {
            return res.status(400).json({
                error: 'Nothing was added. Fix the problems and check again.',
                code: 'QUIZ_IMPORT_PROBLEMS',
                problems
            });
        }

        const quiz = await withTransaction(async (client) => {
            await lockLesson(client, lessonId);

            const overflow = describeQuizOverflow(await countQuestions(client, lessonId), questions.length);

            if (overflow) {
                throw new Refusal(409, { error: overflow, code: 'QUIZ_FULL' });
            }

            for (const question of questions) {
                await insertQuestion(client, lessonId, question);
            }

            await client.query('UPDATE subtopics SET updated_at = NOW() WHERE id = $1', [lessonId]);

            return loadQuiz(client, lessonId);
        });

        res.status(201).json({ added: questions.length, questions: quiz });
    }
    catch (err) {
        handleAdminError(res, err);
    }
});

// What deleting a lesson would remove, so the page can say so before it asks.
app.get('/admin/lessons/:id/impact', async (req, res) => {
    const lessonId = parsePositiveInt(req.params.id);

    if (lessonId === null) {
        return res.status(400).json({ error: 'Invalid lesson id.' });
    }

    try {
        const result = await pool.query(
            `SELECT st.title, st.is_published,
                (SELECT COUNT(*):: int FROM lesson_videos AS lv WHERE lv.subtopic_id = st.id) AS video_count,
            (SELECT COUNT(*)::int FROM lesson_progress AS lp WHERE lp.subtopic_id = st.id) AS students_completed,
            (SELECT COUNT(*)::int FROM quiz_questions AS qq WHERE qq.subtopic_id = st.id) AS question_count,
            (SELECT COUNT(*)::int FROM quiz_attempts AS qa WHERE qa.subtopic_id = st.id) AS quiz_attempt_count
             FROM subtopics AS st
             WHERE st.id = $1`,
            [lessonId]
        );

        if (result.rowCount === 0) {
            return res.status(404).json({ error: 'Lesson not found.' });
        }

        res.json(result.rows[0]);
    }
    catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Deletes a lesson, its videos, and every student's completed mark for it. A live lesson must be unpublished first.
app.delete('/admin/lessons/:id', async (req, res) => {
    const lessonId = parsePositiveInt(req.params.id);

    if (lessonId === null) {
        return res.status(400).json({ error: 'Invalid lesson id.' });
    }

    try {
        const deleted = await withTransaction(async (client) => {
            const lesson = await lockLesson(client, lessonId);

            if (lesson.is_published) {
                throw new Refusal(409, {
                    error: 'This lesson is live. Unpublish it first, then delete it.',
                    code: 'LESSON_IS_LIVE'
                });
            }

            // Counted before the delete, so the answer can say what was removed.
            const counts = await client.query(
                `SELECT(SELECT COUNT(*):: int FROM lesson_videos WHERE subtopic_id = $1) AS videos,
            (SELECT COUNT(*)::int FROM lesson_progress WHERE subtopic_id = $1) AS students_completed,
            (SELECT COUNT(*)::int FROM quiz_questions WHERE subtopic_id = $1) AS questions,
            (SELECT COUNT(*)::int FROM quiz_attempts WHERE subtopic_id = $1) AS quiz_attempts`,
                [lessonId]
            );

            await client.query('DELETE FROM subtopics WHERE id = $1', [lessonId]);

            return { title: lesson.title, ...counts.rows[0] };
        });

        res.json({ message: 'Lesson deleted.', deleted });
    }
    catch (err) {
        handleAdminError(res, err);
    }
});

// Every subject with its level, for the admin's subject picker.
app.get('/admin/subjects', async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT s.id, s.name, s.unit, l.id AS level_id, l.name AS level_name
             FROM subjects AS s
             JOIN levels AS l ON l.id = s.level_id
             ORDER BY l.id, s.id`
        );

        res.json(result.rows);
    }
    catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// The whole structure of a subject for the content tree: sections, topics and lessons, drafts included.
app.get('/admin/subjects/:id/tree', async (req, res) => {
    const subjectId = parsePositiveInt(req.params.id);

    if (subjectId === null) {
        return res.status(400).json({ error: 'Invalid subject id.' });
    }

    try {
        const subjectResult = await pool.query(
            `SELECT s.id, s.name, s.description, s.unit, l.name AS level_name
             FROM subjects AS s
             JOIN levels AS l ON l.id = s.level_id
             WHERE s.id = $1`,
            [subjectId]
        );

        if (subjectResult.rowCount === 0) {
            return res.status(404).json({ error: 'Subject not found.' });
        }

        // The three lists don't depend on each other, so they run together.
        const [modulesResult, topicsResult, lessonsResult] = await Promise.all([
            pool.query('SELECT id, title, position FROM modules WHERE subject_id = $1 ORDER BY position', [subjectId]),
            pool.query(
                `SELECT t.id, t.module_id, t.title, t.position
                 FROM topics AS t
                 JOIN modules AS m ON m.id = t.module_id
                 WHERE m.subject_id = $1
                 ORDER BY t.position`,
                [subjectId]
            ),
            pool.query(
                `SELECT st.id, st.topic_id, st.title, st.position, st.is_free, st.is_published, st.updated_at,
    (COALESCE(btrim(st.note_content), '') <> '') AS has_notes,
        (SELECT COUNT(*)::int FROM lesson_videos AS lv WHERE lv.subtopic_id = st.id) AS video_count,
        (SELECT COUNT(*)::int FROM quiz_questions AS qq WHERE qq.subtopic_id = st.id) AS question_count
                 FROM subtopics AS st
                 JOIN topics AS t ON t.id = st.topic_id
                 JOIN modules AS m ON m.id = t.module_id
                 WHERE m.subject_id = $1
                 ORDER BY st.position`,
                [subjectId]
            )
        ]);

        const modules = modulesResult.rows.map((moduleRow) => ({
            ...moduleRow,
            topics: topicsResult.rows
                .filter((topicRow) => topicRow.module_id === moduleRow.id)
                .map((topicRow) => ({
                    ...topicRow,
                    lessons: lessonsResult.rows.filter((lessonRow) => lessonRow.topic_id === topicRow.id)
                }))
        }));

        res.json({ ...subjectResult.rows[0], modules });
    }
    catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// What needs an admin's attention:
// lessons that are empty or ready to publish, sections and topics students can't see, and subjects with nothing in them yet.
// Live lessons never appear, because the publishing rules keep them complete. ?subject=ID limits the list to one subject.
// Each list is in the same order as the content tree: by level, subject, then position.
app.get('/admin/attention', async (req, res) => {
    const hasSubject = req.query.subject !== undefined;
    const subjectId = hasSubject ? parsePositiveInt(req.query.subject) : null;

    if (hasSubject && subjectId === null) {
        return res.status(400).json({ error: 'Invalid subject id.' });
    }

    try {
        // A subject that doesn't exist is a mistake in the address, not "nothing needs attention".
        if (hasSubject) {
            const subjectResult = await pool.query('SELECT 1 FROM subjects WHERE id = $1', [subjectId]);

            if (subjectResult.rowCount === 0) {
                return res.status(404).json({ error: 'Subject not found.' });
            }
        }

        // A null subject means "every subject", so the same four queries serve both cases.
        // The four don't depend on each other, so they run together.
        const [draftsResult, topicsResult, sectionsResult, subjectsResult] = await Promise.all([
            // Every draft, with what the publishing rules look at. "Has notes" means real text, as in the publish route.
            pool.query(
                `SELECT st.id AS lesson_id, st.title AS lesson_title, st.updated_at,
    (COALESCE(btrim(st.note_content), '') <> '') AS has_notes,
        (SELECT COUNT(*)::int FROM lesson_videos AS lv WHERE lv.subtopic_id = st.id) AS video_count,
            t.id AS topic_id, t.title AS topic_title,
                m.id AS module_id, m.title AS module_title,
                    s.id AS subject_id, s.name AS subject_name, l.id AS level_id, l.name AS level_name
                 FROM subtopics AS st
                 JOIN topics AS t ON t.id = st.topic_id
                 JOIN modules AS m ON m.id = t.module_id
                 JOIN subjects AS s ON s.id = m.subject_id
                 JOIN levels AS l ON l.id = s.level_id
                 WHERE NOT st.is_published AND($1:: int IS NULL OR s.id = $1)
                 ORDER BY l.id, s.id, m.position, t.position, st.position`,
                [subjectId]
            ),
            // Topics with no live lesson. A LEFT JOIN keeps topics that have no lessons at all.
            pool.query(
                `SELECT t.id AS topic_id, t.title AS topic_title,
    m.id AS module_id, m.title AS module_title,
        s.id AS subject_id, s.name AS subject_name, l.id AS level_id, l.name AS level_name,
            COUNT(st.id)::int AS lesson_count
                 FROM topics AS t
                 JOIN modules AS m ON m.id = t.module_id
                 JOIN subjects AS s ON s.id = m.subject_id
                 JOIN levels AS l ON l.id = s.level_id
                 LEFT JOIN subtopics AS st ON st.topic_id = t.id
WHERE($1:: int IS NULL OR s.id = $1)
                 GROUP BY t.id, m.id, s.id, l.id
                 HAVING COUNT(st.id) FILTER(WHERE st.is_published) = 0
                 ORDER BY l.id, s.id, m.position, t.position`,
                [subjectId]
            ),
            // Sections with no live lesson anywhere inside. DISTINCT counts each topic once, however many lessons it has.
            pool.query(
                `SELECT m.id AS module_id, m.title AS module_title,
    s.id AS subject_id, s.name AS subject_name, l.id AS level_id, l.name AS level_name,
        COUNT(DISTINCT t.id)::int AS topic_count
                 FROM modules AS m
                 JOIN subjects AS s ON s.id = m.subject_id
                 JOIN levels AS l ON l.id = s.level_id
                 LEFT JOIN topics AS t ON t.module_id = m.id
                 LEFT JOIN subtopics AS st ON st.topic_id = t.id
WHERE($1:: int IS NULL OR s.id = $1)
                 GROUP BY m.id, s.id, l.id
                 HAVING COUNT(st.id) FILTER(WHERE st.is_published) = 0
                 ORDER BY l.id, s.id, m.position`,
                [subjectId]
            ),
            // Subjects with no sections at all. NOT EXISTS asks "is there no section for this subject?" without counting them.
            pool.query(
                `SELECT s.id AS subject_id, s.name AS subject_name, l.id AS level_id, l.name AS level_name
                 FROM subjects AS s
                 JOIN levels AS l ON l.id = s.level_id
                 WHERE NOT EXISTS(SELECT 1 FROM modules AS m WHERE m.subject_id = s.id)
AND($1:: int IS NULL OR s.id = $1)
                 ORDER BY l.id, s.id`,
                [subjectId]
            )
        ]);

        // A draft with neither notes nor a video can't be published yet: findPublishProblems' "MISSING_CONTENT" rule.
        // Every other draft is ready, because a lesson always has a title: the create and edit routes require one.
        const drafts = draftsResult.rows;
        const topics = topicsResult.rows;
        const sections = sectionsResult.rows;

        res.json({
            empty_subjects: subjectsResult.rows,
            empty_lessons: drafts.filter((row) => !row.has_notes && row.video_count === 0),
            ready_drafts: drafts.filter((row) => row.has_notes || row.video_count > 0),
            hidden_topics: topics.filter((row) => row.lesson_count > 0),
            empty_topics: topics.filter((row) => row.lesson_count === 0),
            hidden_sections: sections.filter((row) => row.topic_count > 0),
            empty_sections: sections.filter((row) => row.topic_count === 0)
        });
    }
    catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Adds a section at the end of a subject. Students don't see it until it has something live in it (see the visibility step).
app.post('/admin/subjects/:id/modules', async (req, res) => {
    const subjectId = parsePositiveInt(req.params.id);

    if (subjectId === null) {
        return res.status(400).json({ error: 'Invalid subject id.' });
    }

    const title = cleanTitle(readBody(req).title);

    if (title === null) {
        return res.status(400).json({ error: `A title is required, up to ${TITLE_MAX_LENGTH} characters.` });
    }

    try {
        const result = await pool.query(
            `INSERT INTO modules(title, position, subject_id)
VALUES($1, (SELECT COALESCE(MAX(position), 0) + 1 FROM modules WHERE subject_id = $2), $2)
             RETURNING id, title, position`,
            [title, subjectId]
        );

        res.status(201).json(result.rows[0]);
    }
    catch (err) {
        // 23503 is a foreign key violation: the subject doesn't exist.
        if (err.code === '23503') {
            return res.status(404).json({ error: 'Subject not found.' });
        }

        // 23505 is a unique violation: another section took the same position at the same moment.
        if (err.code === '23505') {
            return res.status(409).json({ error: 'Another section was added at the same moment. Please try again.' });
        }

        console.error(err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Renames a section.
app.patch('/admin/modules/:id', async (req, res) => {
    const moduleId = parsePositiveInt(req.params.id);

    if (moduleId === null) {
        return res.status(400).json({ error: 'Invalid section id.' });
    }

    const title = cleanTitle(readBody(req).title);

    if (title === null) {
        return res.status(400).json({ error: `A title is required, up to ${TITLE_MAX_LENGTH} characters.` });
    }

    try {
        const result = await pool.query(
            'UPDATE modules SET title = $1 WHERE id = $2 RETURNING id, title, position',
            [title, moduleId]
        );

        if (result.rowCount === 0) {
            return res.status(404).json({ error: 'Section not found.' });
        }

        res.json(result.rows[0]);
    }
    catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Moves a section one place up or down in its subject. Sends back the subject's sections in their new order.
app.post('/admin/modules/:id/move', async (req, res) => {
    const moduleId = parsePositiveInt(req.params.id);

    if (moduleId === null) {
        return res.status(400).json({ error: 'Invalid section id.' });
    }

    const direction = readBody(req).direction;

    if (direction !== 'up' && direction !== 'down') {
        return res.status(400).json({ error: 'direction must be "up" or "down".' });
    }

    try {
        const modules = await withTransaction(async (client) => {
            const subjectId = await moveWithinParent(client, 'modules', moduleId, direction);
            const result = await client.query(
                'SELECT id, title, position FROM modules WHERE subject_id = $1 ORDER BY position',
                [subjectId]
            );

            return result.rows;
        });

        res.json(modules);
    }
    catch (err) {
        handleAdminError(res, err);
    }
});

// What deleting a section would remove, so the page can say so before it asks.
app.get('/admin/modules/:id/impact', async (req, res) => {
    const moduleId = parsePositiveInt(req.params.id);

    if (moduleId === null) {
        return res.status(400).json({ error: 'Invalid section id.' });
    }

    try {
        const result = await pool.query(
            `SELECT m.title,
    (SELECT COUNT(*)::int FROM topics WHERE module_id = m.id) AS topic_count,
        COUNT(st.id)::int AS lesson_count,
            (COUNT(st.id) FILTER(WHERE st.is_published))::int AS live_lesson_count,
                (SELECT COUNT(*):: int
                     FROM lesson_videos AS lv
                     JOIN subtopics AS s3 ON s3.id = lv.subtopic_id
                     JOIN topics AS t3 ON t3.id = s3.topic_id
                     WHERE t3.module_id = m.id) AS video_count,
    (SELECT COUNT(*)::int
                     FROM quiz_questions AS qq
                     JOIN subtopics AS s4 ON s4.id = qq.subtopic_id
                     JOIN topics AS t4 ON t4.id = s4.topic_id
                     WHERE t4.module_id = m.id) AS question_count,
    (SELECT COUNT(DISTINCT lp.user_id):: int
                     FROM lesson_progress AS lp
                     JOIN subtopics AS s2 ON s2.id = lp.subtopic_id
                     JOIN topics AS t2 ON t2.id = s2.topic_id
                     WHERE t2.module_id = m.id) AS students_affected
             FROM modules AS m
             LEFT JOIN topics AS t ON t.module_id = m.id
             LEFT JOIN subtopics AS st ON st.topic_id = t.id
             WHERE m.id = $1
             GROUP BY m.id`,
            [moduleId]
        );

        if (result.rowCount === 0) {
            return res.status(404).json({ error: 'Section not found.' });
        }

        res.json(result.rows[0]);
    }
    catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Deletes a section with its topics, lessons, videos and every student's progress in it.
// A section containing a live lesson can't be deleted: unpublish those lessons first.
app.delete('/admin/modules/:id', async (req, res) => {
    const moduleId = parsePositiveInt(req.params.id);

    if (moduleId === null) {
        return res.status(400).json({ error: 'Invalid section id.' });
    }

    try {
        const deleted = await withTransaction(async (client) => {
            const moduleResult = await client.query('SELECT title FROM modules WHERE id = $1 FOR UPDATE', [moduleId]);

            if (moduleResult.rowCount === 0) {
                throw new Refusal(404, { error: 'Section not found.' });
            }

            // Every lesson in the section is locked while we decide, so none can be published in between.
            const lessons = await client.query(
                `SELECT st.id, st.is_published
                 FROM subtopics AS st
                 JOIN topics AS t ON t.id = st.topic_id
                 WHERE t.module_id = $1
                 FOR UPDATE OF st`,
                [moduleId]
            );

            const liveLessons = lessons.rows.filter((lessonRow) => lessonRow.is_published).length;

            if (liveLessons > 0) {
                throw new Refusal(409, {
                    error: `This section has ${liveLessons} live ${liveLessons === 1 ? 'lesson' : 'lessons'}. Unpublish ${liveLessons === 1 ? 'it' : 'them'} first, then delete the section.`,
                    code: 'CONTAINS_LIVE_LESSONS',
                    live_lessons: liveLessons
                });
            }

            // Counted before the delete, so the answer can say what was removed.
            const counts = await client.query(
                `SELECT(SELECT COUNT(*):: int FROM topics WHERE module_id = $1) AS topics,
    (SELECT COUNT(*):: int
                         FROM lesson_videos AS lv
                         JOIN subtopics AS st ON st.id = lv.subtopic_id
                         JOIN topics AS t ON t.id = st.topic_id
                         WHERE t.module_id = $1) AS videos,
    (SELECT COUNT(*)::int
                         FROM quiz_questions AS qq
                         JOIN subtopics AS st ON st.id = qq.subtopic_id
                         JOIN topics AS t ON t.id = st.topic_id
                         WHERE t.module_id = $1) AS questions,
    (SELECT COUNT(DISTINCT lp.user_id):: int
                         FROM lesson_progress AS lp
                         JOIN subtopics AS st ON st.id = lp.subtopic_id
                         JOIN topics AS t ON t.id = st.topic_id
                         WHERE t.module_id = $1) AS students_affected`,
                [moduleId]
            );

            await client.query('DELETE FROM modules WHERE id = $1', [moduleId]);

            return { title: moduleResult.rows[0].title, lessons: lessons.rowCount, ...counts.rows[0] };
        });

        res.json({ message: 'Section deleted.', deleted });
    }
    catch (err) {
        handleAdminError(res, err);
    }
});

// Adds a topic at the end of a section.
app.post('/admin/modules/:id/topics', async (req, res) => {
    const moduleId = parsePositiveInt(req.params.id);

    if (moduleId === null) {
        return res.status(400).json({ error: 'Invalid section id.' });
    }

    const title = cleanTitle(readBody(req).title);

    if (title === null) {
        return res.status(400).json({ error: `A title is required, up to ${TITLE_MAX_LENGTH} characters.` });
    }

    try {
        const result = await pool.query(
            `INSERT INTO topics(title, position, module_id)
VALUES($1, (SELECT COALESCE(MAX(position), 0) + 1 FROM topics WHERE module_id = $2), $2)
             RETURNING id, title, position`,
            [title, moduleId]
        );

        res.status(201).json(result.rows[0]);
    }
    catch (err) {
        // 23503 is a foreign key violation: the section doesn't exist.
        if (err.code === '23503') {
            return res.status(404).json({ error: 'Section not found.' });
        }

        // 23505 is a unique violation: another topic took the same position at the same moment.
        if (err.code === '23505') {
            return res.status(409).json({ error: 'Another topic was added at the same moment. Please try again.' });
        }

        console.error(err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Renames a topic.
app.patch('/admin/topics/:id', async (req, res) => {
    const topicId = parsePositiveInt(req.params.id);

    if (topicId === null) {
        return res.status(400).json({ error: 'Invalid topic id.' });
    }

    const title = cleanTitle(readBody(req).title);

    if (title === null) {
        return res.status(400).json({ error: `A title is required, up to ${TITLE_MAX_LENGTH} characters.` });
    }

    try {
        const result = await pool.query(
            'UPDATE topics SET title = $1 WHERE id = $2 RETURNING id, title, position',
            [title, topicId]
        );

        if (result.rowCount === 0) {
            return res.status(404).json({ error: 'Topic not found.' });
        }

        res.json(result.rows[0]);
    }
    catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Moves a topic one place up or down in its section. Sends back the section's topics in their new order.
app.post('/admin/topics/:id/move', async (req, res) => {
    const topicId = parsePositiveInt(req.params.id);

    if (topicId === null) {
        return res.status(400).json({ error: 'Invalid topic id.' });
    }

    const direction = readBody(req).direction;

    if (direction !== 'up' && direction !== 'down') {
        return res.status(400).json({ error: 'direction must be "up" or "down".' });
    }

    try {
        const topics = await withTransaction(async (client) => {
            const moduleId = await moveWithinParent(client, 'topics', topicId, direction);
            const result = await client.query(
                'SELECT id, title, position FROM topics WHERE module_id = $1 ORDER BY position',
                [moduleId]
            );

            return result.rows;
        });

        res.json(topics);
    }
    catch (err) {
        handleAdminError(res, err);
    }
});

// What deleting a topic would remove, so the page can say so before it asks.
app.get('/admin/topics/:id/impact', async (req, res) => {
    const topicId = parsePositiveInt(req.params.id);

    if (topicId === null) {
        return res.status(400).json({ error: 'Invalid topic id.' });
    }

    try {
        const result = await pool.query(
            `SELECT t.title,
    (SELECT COUNT(*)::int FROM subtopics WHERE topic_id = t.id) AS lesson_count,
        (SELECT COUNT(*)::int FROM subtopics WHERE topic_id = t.id AND is_published) AS live_lesson_count,
            (SELECT COUNT(*):: int
                     FROM lesson_videos AS lv
                     JOIN subtopics AS st ON st.id = lv.subtopic_id
                     WHERE st.topic_id = t.id) AS video_count,
    (SELECT COUNT(*)::int
                     FROM quiz_questions AS qq
                     JOIN subtopics AS st ON st.id = qq.subtopic_id
                     WHERE st.topic_id = t.id) AS question_count,
    (SELECT COUNT(DISTINCT lp.user_id):: int
                     FROM lesson_progress AS lp
                     JOIN subtopics AS st ON st.id = lp.subtopic_id
                     WHERE st.topic_id = t.id) AS students_affected
             FROM topics AS t
             WHERE t.id = $1`,
            [topicId]
        );

        if (result.rowCount === 0) {
            return res.status(404).json({ error: 'Topic not found.' });
        }

        res.json(result.rows[0]);
    }
    catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Deletes a topic with its lessons, videos and every student's progress in it.
// A topic containing a live lesson can't be deleted: unpublish those lessons first.
app.delete('/admin/topics/:id', async (req, res) => {
    const topicId = parsePositiveInt(req.params.id);

    if (topicId === null) {
        return res.status(400).json({ error: 'Invalid topic id.' });
    }

    try {
        const deleted = await withTransaction(async (client) => {
            const topicResult = await client.query('SELECT title FROM topics WHERE id = $1 FOR UPDATE', [topicId]);

            if (topicResult.rowCount === 0) {
                throw new Refusal(404, { error: 'Topic not found.' });
            }

            // Every lesson in the topic is locked while we decide, so none can be published in between.
            const lessons = await client.query(
                'SELECT id, is_published FROM subtopics WHERE topic_id = $1 FOR UPDATE',
                [topicId]
            );

            const liveLessons = lessons.rows.filter((lessonRow) => lessonRow.is_published).length;

            if (liveLessons > 0) {
                throw new Refusal(409, {
                    error: `This topic has ${liveLessons} live ${liveLessons === 1 ? 'lesson' : 'lessons'}. Unpublish ${liveLessons === 1 ? 'it' : 'them'} first, then delete the topic.`,
                    code: 'CONTAINS_LIVE_LESSONS',
                    live_lessons: liveLessons
                });
            }

            // Counted before the delete, so the answer can say what was removed.
            const counts = await client.query(
                `SELECT(SELECT COUNT(*):: int
                         FROM lesson_videos AS lv
                         JOIN subtopics AS st ON st.id = lv.subtopic_id
                         WHERE st.topic_id = $1) AS videos,
    (SELECT COUNT(*)::int
                         FROM quiz_questions AS qq
                         JOIN subtopics AS st ON st.id = qq.subtopic_id
                         WHERE st.topic_id = $1) AS questions,
    (SELECT COUNT(DISTINCT lp.user_id):: int
                         FROM lesson_progress AS lp
                         JOIN subtopics AS st ON st.id = lp.subtopic_id
                         WHERE st.topic_id = $1) AS students_affected`,
                [topicId]
            );

            await client.query('DELETE FROM topics WHERE id = $1', [topicId]);

            return { title: topicResult.rows[0].title, lessons: lessons.rowCount, ...counts.rows[0] };
        });

        res.json({ message: 'Topic deleted.', deleted });
    }
    catch (err) {
        handleAdminError(res, err);
    }
});

// Moves a lesson one place up or down in its topic. Sends back the topic's lessons in their new order.
// Moving only changes the order, so it doesn't change the lesson itself.
app.post('/admin/lessons/:id/move', async (req, res) => {
    const lessonId = parsePositiveInt(req.params.id);

    if (lessonId === null) {
        return res.status(400).json({ error: 'Invalid lesson id.' });
    }

    const direction = readBody(req).direction;

    if (direction !== 'up' && direction !== 'down') {
        return res.status(400).json({ error: 'direction must be "up" or "down".' });
    }

    try {
        const lessons = await withTransaction(async (client) => {
            const topicId = await moveWithinParent(client, 'subtopics', lessonId, direction);

            return loadAdminLessons(client, topicId);
        });

        res.json(lessons);
    }
    catch (err) {
        handleAdminError(res, err);
    }
});

// ---------- Accounts ----------

app.post('/register', async (req, res) => {
    const { email, password } = req.body ?? {};

    if (!email || !password || typeof email !== 'string' || typeof password !== 'string') {
        return res.status(400).json({ error: 'Email and password are required.' });
    }

    if (password.length < PASSWORD_MIN_LENGTH) {
        return res.status(400).json({ error: `Password must be at least ${PASSWORD_MIN_LENGTH} characters.` });
    }

    try {
        const hashedPassword = await bcrypt.hash(password, BCRYPT_ROUNDS);

        await pool.query(
            'INSERT INTO users (email, password) VALUES ($1, $2)',
            [email, hashedPassword]
        );

        res.status(201).json({ message: 'User created successfully.' });
    }
    catch (err) {
        // 23505 is a unique violation: the email is already registered.
        if (err.code === '23505') {
            return res.status(409).json({ error: 'Email already exists.' });
        }

        console.error(err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

app.post('/login', async (req, res) => {
    const { email, password } = req.body ?? {};

    if (!email || !password || typeof email !== 'string' || typeof password !== 'string') {
        return res.status(400).json({ error: 'Email and password are required.' });
    }

    try {
        const result = await pool.query(
            'SELECT id, email, password FROM users WHERE email = $1',
            [email]
        );
        const user = result.rows[0];

        // The same answer for an unknown email and a wrong password, so a visitor can't tell which accounts exist.
        if (!user || !(await bcrypt.compare(password, user.password))) {
            return res.status(401).json({ error: 'Invalid email or password' });
        }

        const token = jwt.sign(
            { userId: user.id, email: user.email },
            process.env.JWT_SECRET,
            { expiresIn: TOKEN_LIFETIME }
        );

        res.status(200).json({ message: 'Login successful', token });
    }
    catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Who the logged-in student is. The page uses it to decide whether to show the Admin link,
// but the real protection is requireAdmin, which runs on the server for every admin route.
app.get('/me', authenticateToken, async (req, res) => {
    try {
        const user = await loadCurrentUser(req.user.userId);

        if (!user) {
            return rejectToken(res, 'INVALID_TOKEN');
        }

        res.json({ email: user.email, role: user.role });
    }
    catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// ---------- Errors outside any route ----------

// A request body that isn't valid JSON is the sender's mistake, so it gets a plain 400 and no stack trace.
// This must come after every route.
app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') {
        return res.status(400).json({ error: 'Invalid JSON.' });
    }

    if (err.type === 'entity.too.large') {
        return res.status(413).json({ error: 'That is too large to save.' });
    }

    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
});

app.listen(PORT, () => {
    console.log(`The server is running on port ${PORT} `);
});

