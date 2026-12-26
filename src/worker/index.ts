import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type {
  BackendCapabilities,
  DriveFileItem,
  LibraryItemDTO,
  QuizDepth,
  SourceFileType,
  StudentContext,
  StudyLevel,
  StudyNotesSheet,
  NoteTopic,
} from '../shared/types';
import {
  explainTopicInDetail,
  generateCompactNotes,
  generateGroundedQuiz,
  testGeminiApiKey,
} from './ai';
import { analyzePyqs } from './pyq';
import { downloadGoogleDriveFile, listGoogleDriveTarget } from './drive';
import { RNSIT_SEM3_SEED_ITEMS } from '../shared/rnsitSeed';
import { getVerifiedYouTubeResources } from '../shared/youtubeRecommendations';
import {
  extractQuestionLines,
  logError,
  logInfo,
  sliceTextByModuleScope,
  stripSyllabusBoilerplate,
  tokenizeKeywords,
  type WorkerEnv,
} from './utils';
import {
  fetchYouTubeTranscript,
  matchTopicsInsideVerifiedResources,
  searchYouTubeByKeywords,
  suggestVideosForTopics,
} from './youtube';
import {
  matchEdgeCache,
  purgeTrackedLibraryCache,
  putEdgeCache,
  rateLimitMiddleware,
  TIMEOUT_MS,
  turnstileMiddleware,
} from './resilience';

const app = new Hono<{ Bindings: WorkerEnv }>();

const DEFAULT_ALLOWED_ORIGINS = new Set([
  'https://helpppp.comm-pro.workers.dev',
]);

const ALLOWED_LIBRARY_EXTENSIONS = new Set([
  '.pdf',
  '.docx',
  '.pptx',
  '.ppt',
  '.txt',
  '.md',
]);

const ALLOWED_LIBRARY_MIME_TYPES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.ms-powerpoint',
  'text/plain',
  'text/markdown',
  'application/octet-stream',
]);

function isAllowedOrigin(origin: string | undefined, env: WorkerEnv): string | null {
  if (!origin) return null;
  const normalized = origin.trim().replace(/\/+$/, '');
  if (DEFAULT_ALLOWED_ORIGINS.has(normalized)) return normalized;
  const extra = (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  if (extra.includes(normalized)) return normalized;
  try {
    const u = new URL(normalized);
    if (
      (u.protocol === 'http:' || u.protocol === 'https:') &&
      (u.hostname === 'localhost' || u.hostname === '127.0.0.1')
    ) {
      return normalized;
    }
  } catch {
    return null;
  }
  return null;
}

// Security headers across all Worker responses
app.use('*', async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  c.header(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self' https://challenges.cloudflare.com",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com data:",
      "img-src 'self' data: blob: https:",
      "connect-src 'self' https://challenges.cloudflare.com",
      "frame-src https://challenges.cloudflare.com",
      "worker-src 'self' blob:",
      "object-src 'none'",
      "base-uri 'self'",
      "frame-ancestors 'none'",
    ].join('; '),
  );
  if (c.req.url.startsWith('https://')) {
    c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
});

app.use(
  '/api/*',
  cors({
    origin: (origin, c) => isAllowedOrigin(origin, c.env) ?? '',
    allowHeaders: ['Content-Type', 'x-gemini-api-key', 'x-turnstile-token'],
    allowMethods: ['GET', 'POST', 'OPTIONS'],
  }),
);

function getUserGeminiKey(headerValue: string | undefined): string | undefined {
  const trimmed = headerValue?.trim();
  return trimmed && trimmed.length >= 16 ? trimmed : undefined;
}

/** Tests a user-provided Gemini API key (sent strictly via header, never logged or stored). */
app.post('/api/gemini/test', rateLimitMiddleware('gemini-test', 10, 60_000), async (c) => {
  const key = c.req.header('x-gemini-api-key')?.trim() ?? '';
  const result = await testGeminiApiKey(c.env, key);
  return c.json(result, result.ok ? 200 : 400);
});

app.get('/api/health', (c) => {
  return c.json({ ok: true, app: c.env.APP_NAME || 'helpppp', timestamp: new Date().toISOString() });
});

app.get('/api/capabilities', async (c) => {
  const cacheKeyUrl = new URL(c.req.url).toString();
  const cached = await matchEdgeCache(cacheKeyUrl);
  if (cached) {
    const hitHeaders = new Headers(cached.headers);
    hitHeaders.set('X-Edge-Cache', 'HIT');
    return new Response(cached.body, { status: cached.status, headers: hitHeaders });
  }

  let libraryCount = 0;
  let pyqCount = 0;
  let notesCount = 0;

  try {
    const stats = await c.env.DB.prepare(
      `SELECT
        COUNT(*) as total,
        SUM(CASE WHEN kind = 'pyq' THEN 1 ELSE 0 END) as pyqs,
        SUM(CASE WHEN kind = 'notes' THEN 1 ELSE 0 END) as notes
       FROM library_items`,
    ).first<{ total: number; pyqs: number | null; notes: number | null }>();
    libraryCount = Number(stats?.total ?? 0);
    pyqCount = Number(stats?.pyqs ?? 0);
    notesCount = Number(stats?.notes ?? 0);
  } catch {
    // D1 migrations may not be applied yet locally
  }

  const payload: BackendCapabilities = {
    appName: c.env.APP_NAME || 'helpppp',
    workersAiConfigured: Boolean(c.env.AI),
    geminiConfigured: Boolean(c.env.GEMINI_API_KEY),
    webSearchConfigured: Boolean(c.env.SERPER_API_KEY || c.env.BRAVE_SEARCH_API_KEY),
    docxConverterConfigured: Boolean(c.env.DOCX_CONVERTER_URL),
    turnstileSiteKey: c.env.TURNSTILE_SITE_KEY || undefined,
    libraryCount,
    pyqCount,
    notesCount,
  };

  const response = c.json(payload, 200, {
    'Cache-Control': 'public, max-age=60',
    'X-Edge-Cache': 'MISS',
  });
  c.executionCtx.waitUntil(putEdgeCache(cacheKeyUrl, response.clone(), 60));
  return response;
});

/** YouTube transcript extraction endpoint (with graceful fallback guidance). */
app.post('/api/youtube/transcript', rateLimitMiddleware('youtube-transcript', 20, 60_000), async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { url?: string };
  const url = String(body.url ?? '').trim();
  if (!url) {
    return c.json({ ok: false, reason: 'Please paste a YouTube video link.' }, 400);
  }

  const result = await fetchYouTubeTranscript(url);
  logInfo('youtube_transcript_request', { ok: result.ok, videoId: result.videoId });
  return c.json({
    ...result,
    geminiFallbackAvailable: Boolean(c.env.GEMINI_API_KEY),
  });
});

/** Standalone PYQ lookup endpoint. */
app.post('/api/pyq/search', rateLimitMiddleware('pyq-search', 20, 60_000), async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    context?: StudentContext;
    notesText?: string;
    topicHints?: string[];
    uploadedPyqs?: Array<{ name: string; year?: string; text: string }>;
  };

  const context: StudentContext = body.context ?? {
    level: 'Undergraduate',
    institution: '',
    branch: '',
    semester: '',
    subject: '',
  };

  const pyqAnalysis = await analyzePyqs(
    c.env,
    context,
    body.notesText ?? '',
    body.uploadedPyqs ?? [],
    body.topicHints ?? [],
  );

  return c.json(pyqAnalysis);
});

/** Main one-click compact notes generator (PDF / DOCX / YouTube + PYQ comparison). */
app.post(
  '/api/notes/generate',
  rateLimitMiddleware('notes-generate', 12, 60_000),
  turnstileMiddleware('notes_generate'),
  async (c) => {
  try {
    const body = (await c.req.json()) as {
      title?: string;
      sourceType?: SourceFileType;
      text?: string;
      pageCount?: number;
      youtubeUrl?: string;
      moduleScope?: string;
      studyLevel?: StudyLevel;
      context?: StudentContext;
      comparePyq?: boolean;
      uploadedPyqs?: Array<{ name: string; year?: string; text: string }>;
    };

    const title = String(body.title ?? 'Study Material').trim() || 'Study Material';
    const sourceType = body.sourceType ?? 'pdf';
    const rawText = String(body.text ?? '').trim();
    const youtubeUrl = body.youtubeUrl ? String(body.youtubeUrl).trim() : undefined;
    const moduleScope = String(body.moduleScope ?? 'all').trim();
    const studyLevel: StudyLevel =
      body.studyLevel === 'zero' || body.studyLevel === 'cram' ? body.studyLevel : 'basics';
    const context: StudentContext = body.context ?? {
      level: 'Undergraduate',
      institution: '',
      branch: '',
      semester: '',
      subject: title,
    };

    const userGeminiKey = getUserGeminiKey(c.req.header('x-gemini-api-key'));

    if (!rawText && !(sourceType === 'youtube' && youtubeUrl && (c.env.GEMINI_API_KEY || userGeminiKey))) {
      return c.json(
        { error: 'Please provide document text, a PDF, or a YouTube link with captions/transcript.' },
        400,
      );
    }

    const cleanedText = rawText ? stripSyllabusBoilerplate(rawText) : '';
    const scopedText = cleanedText ? sliceTextByModuleScope(cleanedText, moduleScope) : '';

    // Pre-match PYQs if enabled so we can tag high-priority topics inside the notes
    const prePyq =
      body.comparePyq !== false
        ? await analyzePyqs(c.env, context, scopedText || title, body.uploadedPyqs ?? [], [])
        : {
            searched: false,
            foundCount: 0,
            sourcesUsed: [] as Array<'community' | 'uploaded-pyq' | 'web-search'>,
            webLinks: [],
            repeatedQuestions: [],
            priorityTopics: [],
            note: 'PYQ comparison was skipped for this sheet.',
          };

    const generated = await generateCompactNotes(c.env, {
      title,
      text: scopedText || rawText,
      context,
      moduleScope,
      studyLevel,
      pageCount: body.pageCount,
      youtubeUrl,
      pyqPriorityHints: prePyq.priorityTopics,
      userGeminiKey,
    });

    // Re-run strict subject + topic matching onto repeated questions using the full generated topics
    const topicTitles = generated.topics.map((t) => t.title);
    const pyqAnalysis =
      body.comparePyq !== false
        ? await analyzePyqs(
            c.env,
            context,
            scopedText || rawText,
            body.uploadedPyqs ?? [],
            topicTitles,
            generated.topics,
          )
        : prePyq;

    // Fetch hybrid YouTube video suggestions (+ extra topics covered) for each topic card
    const videoMap = await suggestVideosForTopics(c.env, context, generated.topics);

    // Attach strict topic-scoped PYQs + YouTube suggestions + priority flags to each topic card
    const prioritySet = new Set(pyqAnalysis.priorityTopics.map((p) => p.toLowerCase()));
    const topicsWithPriority: NoteTopic[] = generated.topics.map((t) => {
      const lowerTitle = t.title.toLowerCase();
      const matched = pyqAnalysis.repeatedQuestions.filter(
        (rq) => rq.relatedTopic.toLowerCase() === lowerTitle,
      );
      const maxFreq = matched.reduce((acc, m) => Math.max(acc, m.frequency), 0);
      return {
        ...t,
        pyqPriority: maxFreq >= 2 || prioritySet.has(lowerTitle) ? 'high' : matched.length === 1 ? 'medium' : 'normal',
        matchedPyqs: matched,
        youtubeSuggestions: videoMap.get(t.id) ?? [],
      };
    });

    const pages = body.pageCount ?? 0;
    const targetPagesHint =
      pages >= 20
        ? `Compressed ${pages} pages → ~${topicsWithPriority.length > 12 ? '2–3' : '1–2'} complete revision pages`
        : topicsWithPriority.length <= 6
          ? 'Fits cleanly on 1 single page'
          : topicsWithPriority.length <= 12
            ? 'Compact 1–2 page revision sheet'
            : 'Complete 2–3 page zero-skip revision sheet';

    // Priority 1: Pick exact topic videos DIRECTLY from verified playlists (&list=)
    // Priority 2: Match real chapter timestamps inside verified long one-shot videos (&t=Xs)
    // Priority 3: Strictly grade+subject filtered live search fallback (zero ICSE/Python leaks!)
    const effectiveGrade = (context.grade || context.level || 'Undergraduate').trim();
    const effectiveSubject = (context.subject || title).trim();
    const verifiedResources = getVerifiedYouTubeResources(effectiveSubject, title);
    const combinedVideos =
      verifiedResources.length > 0
        ? await matchTopicsInsideVerifiedResources({
            grade: effectiveGrade,
            subject: effectiveSubject,
            topics: topicTitles,
            verifiedResources,
          })
        : (
            await searchYouTubeByKeywords({
              grade: effectiveGrade,
              subject: effectiveSubject,
              topics: topicTitles,
            })
          ).slice(0, 6);

    const sheetId = crypto.randomUUID();
    const sheet: StudyNotesSheet = {
      id: sheetId,
      title,
      subject: context.subject || title,
      level: context.grade || context.level,
      branch: context.branch,
      semester: context.semester,
      moduleScope: moduleScope || 'all',
      studyLevel,
      sourceType,
      sourcePageCount: body.pageCount,
      oneLineOverview: generated.oneLineOverview,
      quickFormulaBox: generated.quickFormulaBox,
      cheatSheet: generated.cheatSheet,
      coverageAudit: generated.coverageAudit,
      topics: topicsWithPriority,
      pyqAnalysis,
      recommendedVideos: combinedVideos,
      engineUsed: generated.engineUsed,
      engineWarning: generated.engineWarning,
      targetPagesHint,
      createdAt: new Date().toISOString(),
      sourceText: (scopedText || rawText).slice(0, 35000),
    };

    // Map pptx/ppt into 'docx' strictly for the legacy D1 CHECK constraint in study_generations
    const dbSourceType: 'pdf' | 'youtube' | 'docx' =
      sourceType === 'pdf' || sourceType === 'youtube' ? sourceType : 'docx';

    // Record anonymous generation stats in D1 (non-blocking)
    c.executionCtx.waitUntil(
      c.env.DB.prepare(
        `INSERT INTO study_generations (id, source_type, subject, level, branch, module_scope, engine_used, pyq_matches_count)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          sheetId,
          dbSourceType,
          sheet.subject.slice(0, 120),
          sheet.level.slice(0, 60),
          sheet.branch.slice(0, 120),
          sheet.moduleScope.slice(0, 60),
          sheet.engineUsed,
          pyqAnalysis.repeatedQuestions.length,
        )
        .run()
        .catch(() => {}),
    );

    logInfo('notes_generated', {
      id: sheetId,
      sourceType,
      topics: topicsWithPriority.length,
      engineUsed: sheet.engineUsed,
      pyqMatches: pyqAnalysis.repeatedQuestions.length,
    });

    return c.json(sheet);
  } catch (err) {
    logError('notes_generate_failed', err);
    return c.json({ error: 'Could not generate notes right now. Please try again.' }, 500);
  }
});

/** Deep-dive / Extend explainer for any single numbered topic card. */
app.post(
  '/api/notes/explain',
  rateLimitMiddleware('notes-explain', 30, 60_000),
  turnstileMiddleware('notes_explain'),
  async (c) => {
  try {
    const body = (await c.req.json()) as {
      topic?: NoteTopic;
      subject?: string;
      grade?: string;
      studyLevel?: StudyLevel;
      sourceText?: string;
      mode?: 'detail' | 'extend';
      previousExplanation?: string;
      userQuestion?: string;
    };

    if (!body.topic?.title) {
      return c.json({ error: 'Topic is required.' }, 400);
    }

    const userGeminiKey = getUserGeminiKey(c.req.header('x-gemini-api-key'));
    const mode = body.mode === 'extend' ? 'extend' : 'detail';

    const explanation = await explainTopicInDetail(c.env, {
      topic: body.topic,
      subject: String(body.subject ?? body.topic.title),
      grade: String(body.grade ?? 'Undergraduate'),
      studyLevel:
        body.studyLevel === 'zero' || body.studyLevel === 'cram' ? body.studyLevel : 'basics',
      sourceText: String(body.sourceText ?? ''),
      mode,
      previousExplanation: body.previousExplanation,
      userQuestion: body.userQuestion?.trim(),
      userGeminiKey,
    });

    logInfo('topic_explained', {
      topic: body.topic.title,
      mode,
      engineUsed: explanation.engineUsed,
    });

    return c.json(explanation);
  } catch (err) {
    logError('topic_explain_failed', err);
    return c.json({ error: 'Could not generate a detailed explanation right now.' }, 500);
  }
});

/** Grounded quiz generator (strictly from the student's uploaded notes). */
app.post(
  '/api/quiz/generate',
  rateLimitMiddleware('quiz-generate', 15, 60_000),
  turnstileMiddleware('quiz_generate'),
  async (c) => {
  try {
    const body = (await c.req.json()) as {
      notesId?: string;
      title?: string;
      topics?: NoteTopic[];
      sourceText?: string;
      depth?: QuizDepth;
      moduleScope?: string;
    };

    const topics = Array.isArray(body.topics) ? body.topics : [];
    if (topics.length === 0) {
      return c.json({ error: 'Generate study notes first before starting a quiz.' }, 400);
    }

    const depth: QuizDepth =
      body.depth === 'quick' || body.depth === 'exam-ready' ? body.depth : 'standard';

    const userGeminiKey = getUserGeminiKey(c.req.header('x-gemini-api-key'));

    const generated = await generateGroundedQuiz(c.env, {
      title: body.title || 'Study Notes',
      topics,
      sourceText: body.sourceText || '',
      depth,
      moduleScope: body.moduleScope || 'all',
      userGeminiKey,
    });

    return c.json({
      id: crypto.randomUUID(),
      notesId: body.notesId || '',
      title: body.title || 'Study Quiz',
      depth,
      moduleScope: body.moduleScope || 'all',
      questions: generated.questions,
      engineUsed: generated.engineUsed,
      engineWarning: generated.engineWarning,
      createdAt: new Date().toISOString(),
    });
  } catch (err) {
    logError('quiz_generate_failed', err);
    return c.json({ error: 'Could not build the quiz right now. Please try again.' }, 500);
  }
});

/** List community-shared PYQs and notes stored in D1 with edge caching & pagination. */
app.get('/api/library', rateLimitMiddleware('library-list', 60, 60_000), async (c) => {
  const q = (c.req.query('q') ?? '').trim();
  const kind = (c.req.query('kind') ?? '').trim();
  const level = (c.req.query('level') ?? '').trim();
  const rawLimit = Number.parseInt(c.req.query('limit') ?? '20', 10);
  const rawOffset = Number.parseInt(c.req.query('offset') ?? '0', 10);
  const limit = Number.isFinite(rawLimit) ? Math.min(80, Math.max(1, rawLimit)) : 20;
  const offset = Number.isFinite(rawOffset) ? Math.max(0, rawOffset) : 0;

  const cacheKeyUrl = new URL(c.req.url).toString();
  const cached = await matchEdgeCache(cacheKeyUrl);
  if (cached) {
    const hitHeaders = new Headers(cached.headers);
    hitHeaders.set('X-Edge-Cache', 'HIT');
    return new Response(cached.body, { status: cached.status, headers: hitHeaders });
  }

  try {
    const clauses: string[] = [];
    const binds: Array<string | number> = [];

    if (kind === 'pyq' || kind === 'notes') {
      clauses.push('kind = ?');
      binds.push(kind);
    }
    if (level) {
      clauses.push('lower(level) = lower(?)');
      binds.push(level);
    }
    if (q) {
      const like = `%${q}%`;
      clauses.push(
        '(lower(title) LIKE lower(?) OR lower(subject) LIKE lower(?) OR lower(branch) LIKE lower(?) OR lower(institution) LIKE lower(?))',
      );
      binds.push(like, like, like, like);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    // Fetch limit + 1 rows in one D1 query to compute hasMore / nextOffset without an extra COUNT query
    const res = await c.env.DB.prepare(
      `SELECT id, kind, title, level, institution, branch, semester, subject, exam_year,
              questions_json, topics_json, r2_key, notes_json, source_kind, file_name, file_size, page_count, created_at
       FROM library_items
       ${where}
       ORDER BY created_at DESC
       LIMIT ? OFFSET ?`,
    )
      .bind(...binds, limit + 1, offset)
      .all<Record<string, unknown>>();

    const rows = res.results ?? [];
    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const nextOffset = hasMore ? offset + limit : null;

    const items: LibraryItemDTO[] = pageRows.map((row) => {
      let topics: string[] = [];
      let questionCount = 0;
      try {
        const t = JSON.parse(String(row.topics_json ?? '[]'));
        if (Array.isArray(t)) topics = t.slice(0, 6).map(String);
      } catch {
        topics = [];
      }
      try {
        const qs = JSON.parse(String(row.questions_json ?? '[]'));
        if (Array.isArray(qs)) questionCount = qs.length;
      } catch {
        questionCount = 0;
      }

      const rawNotes = String(row.notes_json ?? '').trim();
      return {
        id: String(row.id),
        kind: row.kind === 'notes' ? 'notes' : 'pyq',
        title: String(row.title),
        level: String(row.level),
        institution: String(row.institution),
        branch: String(row.branch),
        semester: String(row.semester),
        subject: String(row.subject),
        examYear: String(row.exam_year ?? ''),
        topics,
        questionCount,
        hasFile: Boolean(row.r2_key),
        hasNotes: rawNotes.length > 10,
        sourceKind: row.source_kind === 'seed' || String(row.id).startsWith('seed-') ? 'seed' : 'upload',
        fileName: String(row.file_name ?? ''),
        fileSize: Number(row.file_size ?? 0),
        pageCount: Number(row.page_count ?? 0),
        createdAt: String(row.created_at),
      };
    });

    if (
      items.length === 0 &&
      offset === 0 &&
      (!kind || kind === 'pyq') &&
      (!level || level.toLowerCase() === 'undergraduate')
    ) {
      const qLower = q.toLowerCase();
      const allSeedMatches = RNSIT_SEM3_SEED_ITEMS.filter((item) => {
        if (!qLower) return true;
        return `${item.title} ${item.subject} ${item.branch} ${item.institution} ${item.topics.join(' ')}`
          .toLowerCase()
          .includes(qLower);
      }).map<LibraryItemDTO>((item) => ({
        id: item.id,
        kind: item.kind,
        title: item.title,
        level: item.level,
        institution: item.institution,
        branch: item.branch,
        semester: item.semester,
        subject: item.subject,
        examYear: item.examYear,
        topics: item.topics,
        questionCount: item.questions.length,
        hasFile: false,
        fileName: '',
        fileSize: 0,
        pageCount: 0,
        createdAt: new Date().toISOString(),
      }));
      const seedPage = allSeedMatches.slice(offset, offset + limit);
      const seedHasMore = offset + limit < allSeedMatches.length;
      const seedResponse = c.json(
        {
          items: seedPage,
          hasMore: seedHasMore,
          nextOffset: seedHasMore ? offset + limit : null,
        },
        200,
        {
          'Cache-Control': 'public, max-age=30',
          'X-Edge-Cache': 'MISS',
        },
      );
      c.executionCtx.waitUntil(putEdgeCache(cacheKeyUrl, seedResponse.clone(), 30, { trackAsLibrary: true }));
      return seedResponse;
    }

    // Handle offset > 0 cleanly against seed fallback when D1 table itself has zero matching rows
    if (
      items.length === 0 &&
      offset > 0 &&
      (!kind || kind === 'pyq') &&
      (!level || level.toLowerCase() === 'undergraduate')
    ) {
      const totalCheck = await c.env.DB.prepare(
        `SELECT COUNT(*) as total FROM library_items ${where}`,
      )
        .bind(...binds)
        .first<{ total: number }>()
        .catch(() => null);
      if (Number(totalCheck?.total ?? 0) === 0) {
        const qLower = q.toLowerCase();
        const allSeedMatches = RNSIT_SEM3_SEED_ITEMS.filter((item) => {
          if (!qLower) return true;
          return `${item.title} ${item.subject} ${item.branch} ${item.institution} ${item.topics.join(' ')}`
            .toLowerCase()
            .includes(qLower);
        }).map<LibraryItemDTO>((item) => ({
          id: item.id,
          kind: item.kind,
          title: item.title,
          level: item.level,
          institution: item.institution,
          branch: item.branch,
          semester: item.semester,
          subject: item.subject,
          examYear: item.examYear,
          topics: item.topics,
          questionCount: item.questions.length,
          hasFile: false,
          fileName: '',
          fileSize: 0,
          pageCount: 0,
          createdAt: new Date().toISOString(),
        }));
        const seedPage = allSeedMatches.slice(offset, offset + limit);
        const seedHasMore = offset + limit < allSeedMatches.length;
        return c.json({
          items: seedPage,
          hasMore: seedHasMore,
          nextOffset: seedHasMore ? offset + limit : null,
        });
      }
    }

    const response = c.json(
      { items, hasMore, nextOffset },
      200,
      {
        'Cache-Control': 'public, max-age=30',
        'X-Edge-Cache': 'MISS',
      },
    );
    c.executionCtx.waitUntil(putEdgeCache(cacheKeyUrl, response.clone(), 30, { trackAsLibrary: true }));
    return response;
  } catch (err) {
    logError('library_list_failed', err);
    return c.json({
      items: [],
      hasMore: false,
      nextOffset: null,
      warning: 'Community library database is not initialized yet. Run npm run db:migrate:local.',
    });
  }
});

/** Fetch extracted text of a single library item so students can compare directly. */
app.get('/api/library/:id', async (c) => {
  const id = c.req.param('id');
  try {
    const row = await c.env.DB.prepare(
      `SELECT id, kind, title, exam_year, subject, extracted_text, notes_json, file_name
       FROM library_items WHERE id = ?`,
    )
      .bind(id)
      .first<{
        id: string;
        kind: string;
        title: string;
        exam_year: string;
        subject: string;
        extracted_text: string;
        notes_json: string | null;
        file_name: string;
      }>();

    if (!row) {
      const seed = RNSIT_SEM3_SEED_ITEMS.find((item) => item.id === id);
      if (seed) {
        return c.json({
          id: seed.id,
          kind: seed.kind,
          title: seed.title,
          exam_year: seed.examYear,
          subject: seed.subject,
          extracted_text: seed.extractedText,
          notes: null,
          file_name: '',
        });
      }
      return c.json({ error: 'Item not found' }, 404);
    }

    let notes: StudyNotesSheet | null = null;
    if (row.notes_json) {
      try {
        notes = JSON.parse(row.notes_json) as StudyNotesSheet;
      } catch {
        notes = null;
      }
    }

    return c.json({
      id: row.id,
      kind: row.kind,
      title: row.title,
      exam_year: row.exam_year,
      subject: row.subject,
      extracted_text: row.extracted_text,
      notes,
      file_name: row.file_name,
    });
  } catch (err) {
    logError('library_item_get_failed', err);
    return c.json({ error: 'Could not load library item.' }, 500);
  }
});

/** Stream original file from Cloudflare R2. */
app.get('/api/library/:id/file', async (c) => {
  const id = c.req.param('id');
  try {
    const row = await c.env.DB.prepare(
      `SELECT r2_key, file_name FROM library_items WHERE id = ?`,
    )
      .bind(id)
      .first<{ r2_key: string | null; file_name: string }>();

    if (!row?.r2_key) return c.json({ error: 'File not found' }, 404);

    if (!c.env.LIBRARY_BUCKET) {
      return c.json({ error: 'Raw PDF storage (R2) is not enabled yet. Notes and text are still available in the Library!' }, 503);
    }
    const object = await c.env.LIBRARY_BUCKET.get(row.r2_key);
    if (!object) return c.json({ error: 'Object missing in R2' }, 404);

    const headers = new Headers();
    object.writeHttpMetadata(headers);
    headers.set('etag', object.httpEtag);
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('Content-Security-Policy', 'sandbox');
    headers.set(
      'Content-Disposition',
      `attachment; filename="${(row.file_name || 'document.pdf').replace(/[^a-zA-Z0-9._-]/g, '_')}"`,
    );
    return new Response(object.body, { headers });
  } catch (err) {
    logError('r2_download_failed', err, { id });
    return c.json({ error: 'Could not download file.' }, 500);
  }
});

/** Compute exact hex SHA-256 hash of binary bytes (or UTF-8 text) for rock-solid deduplication. */
async function sha256Hex(bytes: ArrayBuffer | ArrayBufferView): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  const view = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < view.length; i++) {
    hex += view[i].toString(16).padStart(2, '0');
  }
  return hex;
}

/** Upload a community PYQ paper or notes item into Cloudflare R2 + index in D1 (deduplicated by SHA-256). */
app.post(
  '/api/library',
  rateLimitMiddleware('library-upload', 15, 60_000),
  turnstileMiddleware('library_upload'),
  async (c) => {
  try {
    const formData = await c.req.formData();
    const kind = formData.get('kind') === 'notes' ? 'notes' : 'pyq';
    const title = String(formData.get('title') ?? '').trim();
    const level = String(formData.get('level') ?? 'Undergraduate').trim();
    const institution = String(formData.get('institution') ?? '').trim();
    const branch = String(formData.get('branch') ?? '').trim();
    const semester = String(formData.get('semester') ?? '').trim();
    const subject = String(formData.get('subject') ?? '').trim();
    const examYear = String(formData.get('examYear') ?? '').trim();
    const extractedText = String(formData.get('extractedText') ?? '').trim();
    const notesJson = String(formData.get('notesJson') ?? '').trim();
    const pageCount = Number(formData.get('pageCount') ?? 0) || 0;
    const maybeFile = formData.get('file');

    if (!title || !subject) {
      return c.json({ error: 'Title and Subject are required.' }, 400);
    }

    let fileBytes: ArrayBuffer | null = null;
    let fileType = 'application/octet-stream';
    let fileName = '';
    let fileSize = 0;

    if (maybeFile && typeof maybeFile !== 'string') {
      const file = maybeFile as File;
      if (file.size > 20 * 1024 * 1024) {
        return c.json({ error: 'File must be under 20 MB.' }, 400);
      }
      const sanitizedName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
      const dotIdx = sanitizedName.lastIndexOf('.');
      const ext = dotIdx >= 0 ? sanitizedName.slice(dotIdx).toLowerCase() : '';
      const normalizedMime = (file.type || 'application/octet-stream').toLowerCase().split(';')[0].trim();
      if (!ALLOWED_LIBRARY_EXTENSIONS.has(ext) || !ALLOWED_LIBRARY_MIME_TYPES.has(normalizedMime)) {
        return c.json({ error: 'Only .pdf, .docx, .pptx, .ppt, .txt, and .md files are allowed.' }, 400);
      }
      fileName = sanitizedName;
      fileSize = file.size;
      fileType = normalizedMime;
      fileBytes = await file.arrayBuffer();
    }

    // Exact byte-for-byte SHA-256 fingerprint (zero false positives!)
    const hashInput = fileBytes
      ? fileBytes
      : new TextEncoder().encode(`${kind}|${extractedText.trim()}`);
    const contentHash = await sha256Hex(hashInput);

    // Check if this EXACT file already exists in D1
    const existing = await c.env.DB.prepare(
      `SELECT id, title, r2_key, notes_json, questions_json, topics_json
       FROM library_items
       WHERE content_hash = ?
       LIMIT 1`,
    )
      .bind(contentHash)
      .first<{
        id: string;
        title: string;
        r2_key: string | null;
        notes_json: string | null;
        questions_json: string | null;
        topics_json: string | null;
      }>();

    if (existing) {
      logInfo('library_upload_duplicate_skipped', { existingId: existing.id, contentHash });
      return c.json({
        ok: true,
        duplicate: true,
        id: existing.id,
        contentHash,
        questionCount: (() => {
          try {
            const arr = JSON.parse(existing.questions_json || '[]');
            return Array.isArray(arr) ? arr.length : 0;
          } catch {
            return 0;
          }
        })(),
        topics: (() => {
          try {
            const arr = JSON.parse(existing.topics_json || '[]');
            return Array.isArray(arr) ? arr : [];
          } catch {
            return [];
          }
        })(),
        hasFile: Boolean(existing.r2_key),
        message: 'Exact same file already exists in the Library — skipped saving a duplicate copy.',
      });
    }

    const id = crypto.randomUUID();
    let r2Key: string | null = null;

    if (fileBytes && fileName && c.env.LIBRARY_BUCKET) {
      r2Key = `${kind}/${contentHash.slice(0, 24)}/${fileName}`;
      await c.env.LIBRARY_BUCKET.put(r2Key, fileBytes, {
        httpMetadata: { contentType: fileType },
        customMetadata: { level, branch, subject, examYear, contentHash },
      });
    }

    const questions = kind === 'pyq' ? extractQuestionLines(extractedText) : [];
    const kwCounts = new Map<string, number>();
    for (const kw of tokenizeKeywords(extractedText)) {
      kwCounts.set(kw, (kwCounts.get(kw) ?? 0) + 1);
    }
    const topics = Array.from(kwCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([w]) => w.charAt(0).toUpperCase() + w.slice(1));

    await c.env.DB.prepare(
      `INSERT INTO library_items
        (id, kind, title, level, institution, branch, semester, subject, exam_year,
         extracted_text, questions_json, topics_json, r2_key, file_name, file_size, page_count,
         content_hash, notes_json, source_kind)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'upload')`,
    )
      .bind(
        id,
        kind,
        title.slice(0, 180),
        level.slice(0, 60),
        institution.slice(0, 140),
        branch.slice(0, 120),
        semester.slice(0, 60),
        subject.slice(0, 120),
        examYear.slice(0, 16),
        extractedText.slice(0, 80000),
        JSON.stringify(questions),
        JSON.stringify(topics),
        r2Key,
        fileName,
        fileSize,
        pageCount,
        contentHash,
        notesJson.slice(0, 120000),
      )
      .run();

    c.executionCtx.waitUntil(purgeTrackedLibraryCache());

    logInfo('library_item_uploaded', {
      id,
      kind,
      subject,
      contentHash,
      questionsCount: questions.length,
      hasFile: Boolean(r2Key),
      hasNotes: Boolean(notesJson),
    });

    return c.json({
      ok: true,
      duplicate: false,
      id,
      contentHash,
      questionCount: questions.length,
      topics,
      hasFile: Boolean(r2Key),
    });
  } catch (err) {
    logError('library_upload_failed', err);
    return c.json({ error: 'Failed to save to community library. Ensure D1 migrations are applied.' }, 500);
  }
});

/** Lists files in a public Google Drive folder (or probes a single shared file URL). */
app.post('/api/drive/list', rateLimitMiddleware('drive-list', 20, 60_000), async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as {
      url?: string;
      folderId?: string;
    };
    const result = await listGoogleDriveTarget(c.env, body.url, body.folderId);
    return c.json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Could not load that Google Drive link.';
    logError('drive_list_failed', err);
    return c.json({ ok: false, error: msg }, 400);
  }
});

/** Downloads a public Google Drive file or auto-exports Google Docs (.docx) / Slides (.pptx). */
app.post('/api/drive/download', rateLimitMiddleware('drive-download', 15, 60_000), async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as {
      id?: string;
      name?: string;
      mimeType?: string;
      kind?: DriveFileItem['kind'];
    };
    if (!body.id) {
      return c.json({ error: 'Drive file ID is required.' }, 400);
    }
    const downloaded = await downloadGoogleDriveFile(c.env, {
      id: body.id,
      name: body.name,
      mimeType: body.mimeType,
      kind: body.kind,
    });
    return new Response(downloaded.bytes, {
      headers: {
        'Content-Type': downloaded.contentType,
        'x-drive-filename': encodeURIComponent(downloaded.fileName),
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Could not download file from Google Drive.';
    logError('drive_download_failed', err);
    const status = /private|sharing/i.test(msg) ? 403 : 400;
    return c.json({ error: msg }, status);
  }
});

/**
 * Optional server-side DOCX/PPT -> PDF hook for complex Office layouts.
 * In default mode, helpppp converts .docx -> PDF instantaneously in-browser (free & private).
 */
app.post('/api/convert/docx', rateLimitMiddleware('convert-docx', 10, 60_000), async (c) => {
  if (!c.env.DOCX_CONVERTER_URL) {
    return c.json(
      {
        configured: false,
        message:
          'Server-side converter hook is ready! Set the DOCX_CONVERTER_URL secret on Cloudflare to enable LibreOffice high-fidelity conversion. Instant in-browser conversion is already active with zero setup.',
      },
      501,
    );
  }

  try {
    const formData = await c.req.formData();
    const res = await fetch(c.env.DOCX_CONVERTER_URL, {
      method: 'POST',
      body: formData,
      signal: AbortSignal.timeout(TIMEOUT_MS.docxConverter),
    });
    if (!res.ok) {
      return c.json({ error: `External converter returned HTTP ${res.status}` }, 502);
    }
    return new Response(res.body, {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'attachment; filename="converted.pdf"',
      },
    });
  } catch (err) {
    logError('server_docx_convert_failed', err);
    return c.json({ error: 'Server converter unreachable. Use instant in-browser conversion instead.' }, 502);
  }
});

export default app;
