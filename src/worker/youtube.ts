import type { NoteTopic, StudentContext, VideoRecommendation } from '../shared/types';
import { logError, segmentTranscriptByTopicShift, tokenizeKeywords, type WorkerEnv } from './utils';
import {
  isCircuitOpen,
  recordCircuitFailure,
  recordCircuitSuccess,
  TIMEOUT_MS,
} from './resilience';

export interface SmartVideoSuggestion {
  title: string;
  channel: string;
  url: string;
  kind: 'playlist' | 'video';
  note: string;
  topicLabel?: string;
  queryUsed?: string;
  isSearchFallback?: boolean;
  fromPlaylist?: boolean;
  timestampRange?: string;
  startSeconds?: number;
}

export interface YouTubeFetchResult {
  ok: boolean;
  videoId: string;
  title: string;
  author?: string;
  transcript?: string;
  reason?: string;
  canonicalUrl: string;
}

export function extractYouTubeVideoId(url: string): string | null {
  const trimmed = url.trim();
  const patterns = [
    /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/shorts\/)([a-zA-Z0-9_-]{11})/,
    /^([a-zA-Z0-9_-]{11})$/,
  ];
  for (const pattern of patterns) {
    const match = trimmed.match(pattern);
    if (match?.[1]) return match[1];
  }
  return null;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(Number(num)))
    .replace(/\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function fetchYouTubeTranscript(rawUrl: string): Promise<YouTubeFetchResult> {
  const videoId = extractYouTubeVideoId(rawUrl);
  if (!videoId) {
    return {
      ok: false,
      videoId: '',
      title: '',
      canonicalUrl: rawUrl,
      reason: 'Please enter a valid YouTube link (e.g., https://www.youtube.com/watch?v=...).',
    };
  }

  const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;
  let title = `YouTube Lecture (${videoId})`;
  let author = '';

  // Step 1: Try oEmbed for clean video title and author (fast & reliable)
  try {
    const oembedRes = await fetch(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`,
      {
        headers: { 'User-Agent': 'helpppp-study-studio/1.0' },
        signal: AbortSignal.timeout(TIMEOUT_MS.youtube),
      },
    );
    if (oembedRes.ok) {
      const meta = (await oembedRes.json()) as { title?: string; author_name?: string };
      if (meta.title) title = meta.title;
      if (meta.author_name) author = meta.author_name;
    }
  } catch (err) {
    logError('youtube_oembed_failed', err, { videoId });
  }

  // Step 2: Attempt to fetch public caption tracks directly from the watch page
  if (isCircuitOpen('youtube-html')) {
    return {
      ok: false,
      videoId,
      title,
      author,
      canonicalUrl,
      reason:
        'YouTube caption lookup is temporarily paused after repeated errors. Paste the transcript below or add GEMINI_API_KEY.',
    };
  }
  try {
    const pageRes = await fetch(canonicalUrl, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: AbortSignal.timeout(TIMEOUT_MS.youtube),
    });

    if (!pageRes.ok) {
      if (pageRes.status === 429 || pageRes.status >= 500) {
        recordCircuitFailure('youtube-html');
      }
      return {
        ok: false,
        videoId,
        title,
        author,
        canonicalUrl,
        reason: `YouTube returned HTTP ${pageRes.status}. Paste the transcript below or add GEMINI_API_KEY for direct video understanding.`,
      };
    }
    recordCircuitSuccess('youtube-html');

    const html = await pageRes.text();
    const captionMatch = html.match(/"captionTracks":(\[[\s\S]*?\])/);
    if (!captionMatch?.[1]) {
      return {
        ok: false,
        videoId,
        title,
        author,
        canonicalUrl,
        reason:
          'No public captions were found for this video. Paste the transcript below (or enable GEMINI_API_KEY to analyze the video directly).',
      };
    }

    const tracks = JSON.parse(captionMatch[1]) as Array<{
      baseUrl?: string;
      languageCode?: string;
      kind?: string;
    }>;

    const preferred =
      tracks.find((t) => t.languageCode === 'en' && !t.kind) ??
      tracks.find((t) => t.languageCode?.startsWith('en')) ??
      tracks[0];

    if (!preferred?.baseUrl) {
      return {
        ok: false,
        videoId,
        title,
        author,
        canonicalUrl,
        reason: 'Could not locate a readable caption track. Please paste the transcript below.',
      };
    }

    const captionRes = await fetch(preferred.baseUrl, {
      signal: AbortSignal.timeout(TIMEOUT_MS.youtube),
    });
    if (!captionRes.ok) {
      return {
        ok: false,
        videoId,
        title,
        author,
        canonicalUrl,
        reason: 'YouTube blocked direct caption download. Please paste the transcript below.',
      };
    }

    const xml = await captionRes.text();
    const entries: Array<{ startSec: number; text: string }> = [];
    const lines: string[] = [];
    const textTagRegex = /<text([^>]*)>([\s\S]*?)<\/text>/g;
    let m: RegExpExecArray | null;
    while ((m = textTagRegex.exec(xml)) !== null) {
      const attrs = m[1] || '';
      const startMatch = attrs.match(/start="([\d.]+)"/);
      const startSec = startMatch ? Math.floor(parseFloat(startMatch[1])) : 0;
      const cleaned = decodeHtmlEntities(m[2]);
      if (cleaned) {
        lines.push(cleaned);
        entries.push({ startSec, text: cleaned });
      }
    }

    const plainTranscript = lines.join(' ').trim();
    if (plainTranscript.length < 30) {
      return {
        ok: false,
        videoId,
        title,
        author,
        canonicalUrl,
        reason: 'Caption track was empty. Please paste the transcript below.',
      };
    }

    // TextTiling-inspired topic-shift segmentation so notes anchor to exact mm:ss → mm:ss spans!
    const segments = segmentTranscriptByTopicShift(entries, 8);
    const segmentedTranscript =
      segments.length >= 2
        ? segments
            .map((seg) => `[${seg.timestampRange}] ${seg.text}`)
            .join('\n\n')
        : plainTranscript;

    return {
      ok: true,
      videoId,
      title,
      author,
      canonicalUrl,
      transcript: segmentedTranscript.slice(0, 60000),
    };
  } catch (err) {
    recordCircuitFailure('youtube-html');
    logError('youtube_transcript_failed', err, { videoId });
    return {
      ok: false,
      videoId,
      title,
      author,
      canonicalUrl,
      reason:
        'Could not fetch captions from YouTube automatically. You can paste the transcript directly below, or configure GEMINI_API_KEY on Cloudflare.',
    };
  }
}

const OTHER_LANG_TERMS = [
  'python',
  'javascript',
  'typescript',
  'react',
  'html',
  'css',
  'php',
  'kotlin',
  'swift',
  'rust',
  'golang',
  'django',
  'flask',
  'excel',
  'sql',
  'dbms',
];

function extractTextFromYtNode(node: unknown): string {
  if (!node || typeof node !== 'object') return '';
  const n = node as { simpleText?: string; runs?: Array<{ text?: string }> };
  if (typeof n.simpleText === 'string') return n.simpleText;
  if (Array.isArray(n.runs)) return n.runs.map((r) => r.text ?? '').join('');
  return '';
}

function parseYtSearchResults(
  html: string,
  expectedKind: 'playlist' | 'video',
): Array<{ id: string; title: string; channel: string; url: string; kind: 'playlist' | 'video'; meta: string }> {
  const match = html.match(/var ytInitialData = (\{[\s\S]*?\});<\/script>/);
  if (!match?.[1]) return [];

  let data: unknown;
  try {
    data = JSON.parse(match[1]);
  } catch {
    return [];
  }

  const results: Array<{
    id: string;
    title: string;
    channel: string;
    url: string;
    kind: 'playlist' | 'video';
    meta: string;
  }> = [];

  const seen = new Set<string>();
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object' || results.length >= 25) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }

    const obj = node as Record<string, unknown>;

    if (expectedKind === 'playlist' && obj.playlistRenderer && typeof obj.playlistRenderer === 'object') {
      const p = obj.playlistRenderer as Record<string, unknown>;
      const id = String(p.playlistId ?? '');
      const title = extractTextFromYtNode(p.title);
      const channel =
        extractTextFromYtNode(p.shortBylineText) || extractTextFromYtNode(p.longBylineText);
      const count = String(p.videoCount ?? '');
      if (id && title && !seen.has(id)) {
        seen.add(id);
        results.push({
          id,
          title,
          channel: channel || 'YouTube',
          url: `https://www.youtube.com/playlist?list=${encodeURIComponent(id)}`,
          kind: 'playlist',
          meta: count ? `${count} videos` : 'Full playlist',
        });
      }
      return;
    }

    // Newer YouTube lockupViewModel playlists
    if (expectedKind === 'playlist' && obj.lockupViewModel && typeof obj.lockupViewModel === 'object') {
      const lv = obj.lockupViewModel as Record<string, unknown>;
      const contentType = String(lv.contentType ?? '');
      const id = String(lv.contentId ?? '');
      if (contentType.includes('PLAYLIST') && id && !seen.has(id)) {
        const metaVm = (lv.metadata as Record<string, unknown> | undefined)?.lockupMetadataViewModel as
          | Record<string, unknown>
          | undefined;
        const title = String((metaVm?.title as Record<string, unknown> | undefined)?.content ?? '');
        const rows = (
          (metaVm?.metadata as Record<string, unknown> | undefined)?.contentMetadataViewModel as
            | Record<string, unknown>
            | undefined
        )?.metadataRows as Array<{ metadataParts?: Array<{ text?: { content?: string } }> }> | undefined;
        const channel = rows?.[0]?.metadataParts?.[0]?.text?.content ?? 'YouTube';
        if (title) {
          seen.add(id);
          results.push({
            id,
            title,
            channel,
            url: `https://www.youtube.com/playlist?list=${encodeURIComponent(id)}`,
            kind: 'playlist',
            meta: 'Full playlist',
          });
        }
      }
    }

    if (expectedKind === 'video' && obj.videoRenderer && typeof obj.videoRenderer === 'object') {
      const v = obj.videoRenderer as Record<string, unknown>;
      const id = String(v.videoId ?? '');
      const title = extractTextFromYtNode(v.title);
      const channel =
        extractTextFromYtNode(v.ownerText) || extractTextFromYtNode(v.shortBylineText);
      const len = extractTextFromYtNode(v.lengthText);
      if (id && title && !seen.has(id)) {
        seen.add(id);
        results.push({
          id,
          title,
          channel: channel || 'YouTube',
          url: `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`,
          kind: 'video',
          meta: len || 'Topic video',
        });
      }
      return;
    }

    for (const val of Object.values(obj)) {
      walk(val);
    }
  };

  walk(data);
  return results;
}

const SCHOOL_BOARD_NOISE_REGEX =
  /\b(icse|isc|cbse|ncert|sslc|puc|state\s*board|board\s*exam|bluej|high\s*school|middle\s*school|for\s*kids|class\s*(?:[6-9]|1[0-2])|grade\s*(?:[6-9]|1[0-2])|(?:[6-9]|1[0-2])(?:th|st|nd|rd)\s*(?:std|class|grade|board)?|std\s*(?:[6-9]|1[0-2])|amplify\s*learning|leaf\s*classes|learn\s*with\s*mansi|prashant\s*kirad|magnet\s*brains)\b/i;

const COLLEGE_NOISE_REGEX =
  /\b(b\.?\s*tech|b\.?\s*e\.?|m\.?\s*tech|gate\s*exam|placement|university|semester\s*\d|engineering|undergraduate|postgraduate|iit\s*jam|csir\s*net|bachelor|masters)\b/i;

function passesGradeFilter(grade: string, title: string, channel: string): number {
  const g = grade.trim().toLowerCase();
  const hay = `${title} ${channel}`.toLowerCase();

  const isHigherEd =
    /undergrad|degree|postgrad|diploma|b\.?\s*tech|b\.?\s*e|college|university|sem\s*\d|competitive|gate/i.test(
      g,
    );

  if (isHigherEd) {
    // Hard-reject Class 6–12, ICSE, CBSE, NCERT, BlueJ, school-board videos!
    if (SCHOOL_BOARD_NOISE_REGEX.test(hay)) {
      return -200;
    }
    // Bonus for college/university/engineering/placement content
    if (COLLEGE_NOISE_REGEX.test(hay)) {
      return 4;
    }
    return 0;
  }

  // School student (e.g. "9th Grade", "10th Grade", "11th / 12th")
  const gradeNums = g.match(/\b([6-9]|1[0-2])\b/g) ?? [];
  if (gradeNums.length > 0) {
    // Hard-reject college-level content for school kids
    if (COLLEGE_NOISE_REGEX.test(hay)) return -200;

    // Hard-reject videos explicitly labelled for a DIFFERENT school grade
    const titleGrades = hay.match(/\b(?:class|grade|std)\s*([6-9]|1[0-2])\b/g) ?? [];
    if (titleGrades.length > 0) {
      const matchesRequested = gradeNums.some((num) =>
        titleGrades.some((tg) => tg.endsWith(num)),
      );
      if (!matchesRequested) return -200;
      return 6; // Strong boost for exact matching class/grade!
    }
  }

  return 0;
}

function scoreVideoRelevance(
  title: string,
  channel: string,
  grade: string,
  subject: string,
  topic: string,
  preferApnaCollege: boolean,
): number {
  const titleLower = title.toLowerCase();
  const chanLower = channel.toLowerCase();
  const subjectLower = subject.toLowerCase();
  const topicLower = topic.toLowerCase();
  const allowedHay = `${subjectLower} ${topicLower}`;

  // 1. Hard-reject mismatched grade / school-board videos (e.g. ICSE Class 10 inside Undergraduate Java!)
  const gradeAdjustment = passesGradeFilter(grade, title, channel);
  if (gradeAdjustment <= -100) return -200;

  // 2. Hard-reject unrelated programming/tech subjects (e.g. Python inside OS notes!)
  for (const banned of OTHER_LANG_TERMS) {
    const regex = new RegExp(`\\b${banned}\\b`, 'i');
    if (regex.test(titleLower) && !regex.test(allowedHay)) {
      return -100;
    }
  }

  // 3. Reject Shorts / memes / irrelevant noise
  if (/#shorts\b|reaction|vlog|song|status|meme/i.test(titleLower)) {
    return -50;
  }

  const subjectKeys = Array.from(new Set(tokenizeKeywords(subject)));
  const topicKeys = Array.from(new Set(tokenizeKeywords(topic)));

  let score = gradeAdjustment;
  let subjectHits = 0;
  let topicHits = 0;

  for (const kw of subjectKeys) {
    if (titleLower.includes(kw)) {
      subjectHits++;
      score += 4;
    }
  }
  for (const kw of topicKeys) {
    if (titleLower.includes(kw)) {
      topicHits++;
      score += 5;
    }
  }

  // Also check short subject acronyms (OS, DS, LD, AI, ML)
  const shortAcronyms = subjectLower.match(/\b(os|ds|ld|co|cn|db|ai|ml|oop|dsa)\b/g) ?? [];
  for (const acr of shortAcronyms) {
    if (new RegExp(`\\b${acr}\\b`, 'i').test(titleLower)) {
      subjectHits++;
      score += 3;
    }
  }

  // Must match at least one meaningful keyword from subject or topic
  if (topicKeys.length > 0 && topicHits === 0 && subjectHits === 0) return -1;
  if (topicKeys.length === 0 && subjectHits === 0 && subjectKeys.length > 0) return -1;

  // Prefer trusted student educators — especially Apna College when relevant!
  if (preferApnaCollege && chanLower.includes('apna college')) {
    score += 10;
  } else if (
    /gate smashers|neso academy|jenny's lectures|statquest|khan academy|gajendra purohit|abdul bari|kunal kushwaha|coding with john|telusko|bro code|3blue1brown|crashcourse/i.test(
      chanLower,
    )
  ) {
    score += 4;
  }

  return score;
}

async function runYtSearch(
  query: string,
  kind: 'playlist' | 'video',
): Promise<Array<{ id: string; title: string; channel: string; url: string; kind: 'playlist' | 'video'; meta: string }>> {
  if (isCircuitOpen('youtube-html')) return [];
  const sp = kind === 'playlist' ? '&sp=EgIQAw%3D%3D' : '&sp=EgIQAQ%3D%3D';
  const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}${sp}`;
  try {
    const res = await fetch(searchUrl, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: AbortSignal.timeout(TIMEOUT_MS.youtube),
    });
    if (!res.ok) {
      if (res.status === 429 || res.status >= 500) recordCircuitFailure('youtube-html');
      return [];
    }
    recordCircuitSuccess('youtube-html');
    const html = await res.text();
    return parseYtSearchResults(html, kind);
  } catch (err) {
    recordCircuitFailure('youtube-html');
    logError('youtube_live_search_failed', err, { query, kind });
    return [];
  }
}

/**
 * Searches YouTube live using the 3 core keywords: Grade/Level + Subject + Topic.
 * Strictly filters out off-subject videos (e.g. Python inside OS notes).
 */
export async function searchYouTubeByKeywords(params: {
  grade: string;
  subject: string;
  topics: string[];
}): Promise<SmartVideoSuggestion[]> {
  const grade = params.grade.trim() || 'Undergraduate';
  const subject = params.subject.trim();
  if (!subject) return [];

  const preferApnaCollege = /java|dsa|data struct|oop|c\+\+|algorithm|coding|programming|web|apna/i.test(
    `${subject} ${params.topics.join(' ')}`,
  );

  const suggestions: SmartVideoSuggestion[] = [];
  const usedUrls = new Set<string>();

  // Use YouTube-friendly level hint so college students don't pull ICSE/CBSE school results
  const isHigherEd = /undergrad|degree|postgrad|diploma|b\.?\s*tech|college|university/i.test(grade);
  const ytLevelHint = isHigherEd ? 'engineering college' : grade;

  // 1. Full subject playlist query: "<levelHint> <subject> complete playlist"
  const playlistQuery = `${ytLevelHint} ${subject} full playlist${preferApnaCollege ? ' apna college' : ''}`.trim();
  const playlistHits = await runYtSearch(playlistQuery, 'playlist');
  const rankedPlaylists = playlistHits
    .map((item) => ({
      item,
      score: scoreVideoRelevance(item.title, item.channel, grade, subject, '', preferApnaCollege),
    }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score);

  if (rankedPlaylists[0]) {
    const best = rankedPlaylists[0].item;
    usedUrls.add(best.url);
    suggestions.push({
      title: best.title,
      channel: best.channel,
      url: best.url,
      kind: 'playlist',
      note: `${best.meta} · Matched for ${grade} ${subject}`,
      topicLabel: 'Full Subject Playlist',
      queryUsed: `${grade} · ${subject}`,
    });
  } else {
    // Also retry playlist without "apna college" in case subject isn't on that channel
    const broadPlaylistHits = preferApnaCollege
      ? await runYtSearch(`${ytLevelHint} ${subject} complete playlist`, 'playlist')
      : [];
    const broadBest = broadPlaylistHits
      .map((item) => ({
        item,
        score: scoreVideoRelevance(item.title, item.channel, grade, subject, '', true),
      }))
      .filter((r) => r.score > 0)
      .sort((a, b) => b.score - a.score)[0];

    if (broadBest) {
      usedUrls.add(broadBest.item.url);
      suggestions.push({
        title: broadBest.item.title,
        channel: broadBest.item.channel,
        url: broadBest.item.url,
        kind: 'playlist',
        note: `${broadBest.item.meta} · Matched for ${grade} ${subject}`,
        topicLabel: 'Full Subject Playlist',
        queryUsed: `${grade} · ${subject}`,
      });
    }
  }

  // 2. Per-topic focused videos (up to top 4 extracted topics)
  const cleanTopics = params.topics
    .map((t) => t.replace(/^(module|unit|chapter)\s*[-:#]?\s*\d*\s*[:.)-]?/i, '').trim())
    .filter((t) => t.length >= 4 && !/^(concept|part|topic)\s*\d+$/i.test(t))
    .slice(0, 4);

  const topicSearches = await Promise.all(
    cleanTopics.map(async (topic) => {
      const q = `${ytLevelHint} ${subject} ${topic}${isHigherEd ? ' -icse -cbse -class10 -bluej' : ''}`.trim();
      const hits = await runYtSearch(q, 'video');
      const ranked = hits
        .filter((h) => !usedUrls.has(h.url))
        .map((item) => ({
          item,
          score: scoreVideoRelevance(item.title, item.channel, grade, subject, topic, preferApnaCollege),
        }))
        .filter((r) => r.score >= 3)
        .sort((a, b) => b.score - a.score);
      return { topic, q: `${grade} ${subject} ${topic}`, best: ranked[0]?.item };
    }),
  );

  for (const res of topicSearches) {
    if (res.best && !usedUrls.has(res.best.url)) {
      usedUrls.add(res.best.url);
      suggestions.push({
        title: res.best.title,
        channel: res.best.channel,
        url: res.best.url,
        kind: 'video',
        note: `${res.best.meta} · ${grade} · ${subject}`,
        topicLabel: res.topic,
        queryUsed: `${grade} · ${subject} · ${res.topic}`,
      });
    } else {
      // Honest pre-filtered YouTube search fallback for that exact topic
      suggestions.push({
        title: `Search YouTube: ${grade} ${subject} — ${res.topic}`,
        channel: 'YouTube Search',
        url: `https://www.youtube.com/results?search_query=${encodeURIComponent(`${ytLevelHint} ${subject} ${res.topic}${isHigherEd ? ' -icse -cbse -class10 -bluej' : ''}`)}`,
        kind: 'video',
        note: 'Exact 3-keyword filtered search.',
        topicLabel: res.topic,
        queryUsed: `${grade} · ${subject} · ${res.topic}`,
        isSearchFallback: true,
      });
    }
  }

  return suggestions;
}

interface PlaylistVideoItem {
  videoId: string;
  title: string;
  lengthText: string;
}

interface VideoChapterItem {
  title: string;
  startSeconds: number;
  endSeconds: number;
}

// Public read-only catalog cache (no user data) so repeated queries stay fast
const playlistCache = new Map<string, { at: number; items: PlaylistVideoItem[] }>();
const chapterCache = new Map<string, { at: number; chapters: VideoChapterItem[]; totalSeconds: number }>();
const CATALOG_CACHE_TTL_MS = 30 * 60 * 1000;

function extractListId(url: string): string | null {
  const m = url.match(/[?&]list=([a-zA-Z0-9_-]+)/);
  return m?.[1] ?? null;
}

function parseTimestampToSeconds(ts: string): number | null {
  const parts = ts.trim().split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

function formatSecondsToTimestamp(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

async function fetchPlaylistVideos(playlistUrl: string): Promise<{ listId: string; items: PlaylistVideoItem[] }> {
  const listId = extractListId(playlistUrl);
  if (!listId) return { listId: '', items: [] };

  const cached = playlistCache.get(listId);
  if (cached && Date.now() - cached.at < CATALOG_CACHE_TTL_MS) {
    return { listId, items: cached.items };
  }

  if (isCircuitOpen('youtube-html')) return { listId, items: [] };

  try {
    const res = await fetch(`https://www.youtube.com/playlist?list=${encodeURIComponent(listId)}`, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: AbortSignal.timeout(TIMEOUT_MS.youtube),
    });
    if (!res.ok) {
      if (res.status === 429 || res.status >= 500) recordCircuitFailure('youtube-html');
      return { listId, items: [] };
    }
    recordCircuitSuccess('youtube-html');
    const html = await res.text();
    const match = html.match(/var ytInitialData = (\{[\s\S]*?\});<\/script>/);
    if (!match?.[1]) return { listId, items: [] };
    const data = JSON.parse(match[1]) as unknown;

    const items: PlaylistVideoItem[] = [];
    const seen = new Set<string>();
    const walk = (node: unknown) => {
      if (!node || typeof node !== 'object' || items.length >= 200) return;
      if (Array.isArray(node)) {
        for (const el of node) walk(el);
        return;
      }
      const obj = node as Record<string, unknown>;

      // Modern YouTube playlist format (2025/2026+)
      if (obj.lockupViewModel && typeof obj.lockupViewModel === 'object') {
        const lv = obj.lockupViewModel as Record<string, unknown>;
        const contentType = String(lv.contentType ?? '');
        const videoId = String(lv.contentId ?? '');
        if (contentType === 'LOCKUP_CONTENT_TYPE_VIDEO' && videoId && !seen.has(videoId)) {
          const title = String(
            (
              (lv.metadata as Record<string, unknown> | undefined)?.lockupMetadataViewModel as
                | Record<string, unknown>
                | undefined
            )?.title &&
              (
                (
                  (lv.metadata as Record<string, unknown> | undefined)?.lockupMetadataViewModel as
                    | Record<string, unknown>
                    | undefined
                )?.title as Record<string, unknown>
              )?.content,
          ).trim();
          const overlays = (
            (lv.contentImage as Record<string, unknown> | undefined)?.thumbnailViewModel as
              | Record<string, unknown>
              | undefined
          )?.overlays as
            | Array<{
                thumbnailBottomOverlayViewModel?: {
                  badges?: Array<{ thumbnailBadgeViewModel?: { text?: string } }>;
                };
              }>
            | undefined;
          const lengthText =
            overlays?.[0]?.thumbnailBottomOverlayViewModel?.badges?.[0]?.thumbnailBadgeViewModel
              ?.text ?? '';
          if (title && title !== 'undefined') {
            seen.add(videoId);
            items.push({ videoId, title, lengthText });
          }
        }
        return;
      }

      // Legacy YouTube playlist format
      if (obj.playlistVideoRenderer && typeof obj.playlistVideoRenderer === 'object') {
        const pv = obj.playlistVideoRenderer as Record<string, unknown>;
        const videoId = String(pv.videoId ?? '');
        const title = extractTextFromYtNode(pv.title);
        const lengthText = extractTextFromYtNode(pv.lengthText);
        if (videoId && title && !seen.has(videoId)) {
          seen.add(videoId);
          items.push({ videoId, title, lengthText });
        }
        return;
      }
      for (const val of Object.values(obj)) walk(val);
    };
    walk(data);

    if (items.length > 0) {
      playlistCache.set(listId, { at: Date.now(), items });
    }
    return { listId, items };
  } catch (err) {
    recordCircuitFailure('youtube-html');
    logError('fetch_playlist_videos_failed', err, { listId });
    return { listId, items: [] };
  }
}

async function fetchVideoChapters(videoUrl: string): Promise<{
  videoId: string;
  chapters: VideoChapterItem[];
  totalSeconds: number;
}> {
  const videoId = extractYouTubeVideoId(videoUrl) || '';
  if (!videoId) return { videoId: '', chapters: [], totalSeconds: 0 };

  const cached = chapterCache.get(videoId);
  if (cached && Date.now() - cached.at < CATALOG_CACHE_TTL_MS) {
    return { videoId, chapters: cached.chapters, totalSeconds: cached.totalSeconds };
  }

  if (isCircuitOpen('youtube-html')) return { videoId, chapters: [], totalSeconds: 0 };

  try {
    const res = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: AbortSignal.timeout(TIMEOUT_MS.youtube),
    });
    if (!res.ok) {
      if (res.status === 429 || res.status >= 500) recordCircuitFailure('youtube-html');
      return { videoId, chapters: [], totalSeconds: 0 };
    }
    recordCircuitSuccess('youtube-html');
    const html = await res.text();

    const lenMatch = html.match(/"lengthSeconds":"(\d+)"/);
    const totalSeconds = lenMatch?.[1] ? Number(lenMatch[1]) : 0;

    // 1. Parse official chapter markers from ytInitialData
    const rawMarks: Array<{ title: string; startSeconds: number }> = [];
    const seenStart = new Set<number>();

    const initMatch = html.match(/var ytInitialData = (\{[\s\S]*?\});<\/script>/);
    if (initMatch?.[1]) {
      try {
        const initData = JSON.parse(initMatch[1]) as unknown;
        const walk = (node: unknown) => {
          if (!node || typeof node !== 'object') return;
          if (Array.isArray(node)) {
            for (const el of node) walk(el);
            return;
          }
          const obj = node as Record<string, unknown>;
          if (obj.macroMarkersListItemRenderer && typeof obj.macroMarkersListItemRenderer === 'object') {
            const mr = obj.macroMarkersListItemRenderer as Record<string, unknown>;
            const title = extractTextFromYtNode(mr.title);
            const timeText = extractTextFromYtNode(mr.timeDescription);
            const sec = timeText ? parseTimestampToSeconds(timeText) : null;
            if (title && sec !== null && !seenStart.has(sec)) {
              seenStart.add(sec);
              rawMarks.push({ title, startSeconds: sec });
            }
            return;
          }
          for (const val of Object.values(obj)) walk(val);
        };
        walk(initData);
      } catch {
        // fallback to description parsing below
      }
    }

    // 2. Fallback: parse timestamp lines from shortDescription in ytInitialPlayerResponse
    if (rawMarks.length < 2) {
      const descMatch = html.match(/"shortDescription":"((?:\\.|[^"\\])*)"/);
      if (descMatch?.[1]) {
        try {
          const desc = JSON.parse(`"${descMatch[1]}"`) as string;
          for (const line of desc.split(/\r?\n/)) {
            const m = line
              .trim()
              .match(/^(?:\(?((?:\d{1,2}:)?\d{1,2}:\d{2})\)?)\s*[-–—:|.]*\s*(.{3,70})$/);
            if (m?.[1] && m[2]) {
              const sec = parseTimestampToSeconds(m[1]);
              const label = m[2].replace(/^[–—:|\-.\s]+/, '').trim();
              if (sec !== null && label && !seenStart.has(sec)) {
                seenStart.add(sec);
                rawMarks.push({ title: label, startSeconds: sec });
              }
            }
          }
        } catch {
          // ignore
        }
      }
    }

    rawMarks.sort((a, b) => a.startSeconds - b.startSeconds);

    const chapters: VideoChapterItem[] = rawMarks.map((mark, idx) => ({
      title: mark.title,
      startSeconds: mark.startSeconds,
      endSeconds:
        idx < rawMarks.length - 1
          ? rawMarks[idx + 1].startSeconds
          : Math.max(mark.startSeconds + 60, totalSeconds),
    }));

    chapterCache.set(videoId, { at: Date.now(), chapters, totalSeconds });
    return { videoId, chapters, totalSeconds };
  } catch (err) {
    recordCircuitFailure('youtube-html');
    logError('fetch_video_chapters_failed', err, { videoId });
    return { videoId, chapters: [], totalSeconds: 0 };
  }
}

function scoreTopicTextMatch(topic: string, candidateTitle: string, subject: string): number {
  const subjectWords = new Set(tokenizeKeywords(subject));
  // Strip subject words from topic matching so "Java" never falsely matches "Install Java"
  const rawTopicKeys = Array.from(new Set(tokenizeKeywords(topic)));
  const specificTopicKeys = rawTopicKeys.filter((kw) => !subjectWords.has(kw));
  const keysToMatch = specificTopicKeys.length > 0 ? specificTopicKeys : rawTopicKeys;

  const cLower = candidateTitle.toLowerCase();
  if (keysToMatch.length === 0) return 0;

  let score = 0;
  let hits = 0;
  for (const kw of keysToMatch) {
    const stem = kw.length >= 7 ? kw.slice(0, kw.length - 2) : kw;
    if (cLower.includes(kw)) {
      hits++;
      score += 6;
    } else if (kw.length >= 7 && cLower.includes(stem)) {
      hits++;
      score += 4;
    }
  }

  // Must match at least one specific topic word!
  if (hits === 0) return 0;

  // Prefer concise lecture titles over syllabus/intro videos
  if (/\bsyllabus\b|\binstall\b|\bsetup\b/i.test(cLower) && !/\bsyllabus\b|\binstall\b/i.test(topic)) {
    score -= 4;
  }

  // Bonus for matching multiple specific words
  if (hits >= 2) score += 5;

  return score;
}

/**
 * Picks exact topic videos DIRECTLY from the verified playlists first (preserving &list=),
 * then checks verified long one-shot videos for REAL start→end chapter timestamps (&t=Xs),
 * and only falls back to strictly filtered live YouTube search if neither matched!
 */
export async function matchTopicsInsideVerifiedResources(params: {
  grade: string;
  subject: string;
  topics: string[];
  verifiedResources: SmartVideoSuggestion[];
}): Promise<SmartVideoSuggestion[]> {
  const { grade, subject, verifiedResources } = params;
  const cleanTopics = params.topics
    .map((t) => t.replace(/^(module|unit|chapter)\s*[-:#]?\s*\d*\s*[:.)-]?/i, '').trim())
    .filter((t) => t.length >= 4 && !/^(concept|part|topic)\s*\d+$/i.test(t))
    .slice(0, 5);

  const verifiedPlaylists = verifiedResources.filter((r) => r.kind === 'playlist');
  const verifiedLongVideos = verifiedResources.filter((r) => r.kind === 'video');

  // Fetch playlist videos & video chapters in parallel
  const [loadedPlaylists, loadedVideos] = await Promise.all([
    Promise.all(
      verifiedPlaylists.map(async (pl) => ({
        meta: pl,
        ...(await fetchPlaylistVideos(pl.url)),
      })),
    ),
    Promise.all(
      verifiedLongVideos.map(async (vid) => ({
        meta: vid,
        ...(await fetchVideoChapters(vid.url)),
      })),
    ),
  ]);

  const out: SmartVideoSuggestion[] = [];
  const usedUrls = new Set<string>();

  // Always show the verified full playlist(s) at the top
  for (const pl of verifiedPlaylists) {
    usedUrls.add(pl.url);
    out.push({
      ...pl,
      topicLabel: 'Full Subject Playlist',
    });
  }

  const unmatchedTopics: string[] = [];

  for (const topic of cleanTopics) {
    // 1. Try matching a specific video DIRECTLY inside the verified playlist(s)!
    let bestPlaylistHit: {
      score: number;
      video: PlaylistVideoItem;
      playlistMeta: SmartVideoSuggestion;
      listId: string;
    } | null = null;

    for (const pl of loadedPlaylists) {
      for (const item of pl.items) {
        const s = scoreTopicTextMatch(topic, item.title, subject);
        if (s >= 4 && (!bestPlaylistHit || s > bestPlaylistHit.score)) {
          bestPlaylistHit = { score: s, video: item, playlistMeta: pl.meta, listId: pl.listId };
        }
      }
    }

    if (bestPlaylistHit) {
      const watchUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(bestPlaylistHit.video.videoId)}&list=${encodeURIComponent(bestPlaylistHit.listId)}`;
      if (!usedUrls.has(watchUrl)) {
        usedUrls.add(watchUrl);
        out.push({
          title: bestPlaylistHit.video.title,
          channel: bestPlaylistHit.playlistMeta.channel,
          url: watchUrl,
          kind: 'video',
          note: `${bestPlaylistHit.video.lengthText ? `${bestPlaylistHit.video.lengthText} · ` : ''}Direct lecture inside ${bestPlaylistHit.playlistMeta.channel}'s verified playlist.`,
          topicLabel: topic,
          fromPlaylist: true,
        });
        continue;
      }
    }

    // 2. Try matching a REAL chapter timestamp range inside a verified long one-shot video!
    let bestChapterHit: {
      score: number;
      chapter: VideoChapterItem;
      videoMeta: SmartVideoSuggestion;
      videoId: string;
    } | null = null;

    for (const lv of loadedVideos) {
      for (const ch of lv.chapters) {
        const s = scoreTopicTextMatch(topic, ch.title, subject);
        if (s >= 4 && (!bestChapterHit || s > bestChapterHit.score)) {
          bestChapterHit = { score: s, chapter: ch, videoMeta: lv.meta, videoId: lv.videoId };
        }
      }
    }

    if (bestChapterHit) {
      const startTs = formatSecondsToTimestamp(bestChapterHit.chapter.startSeconds);
      const endTs = formatSecondsToTimestamp(bestChapterHit.chapter.endSeconds);
      const watchUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(bestChapterHit.videoId)}&t=${bestChapterHit.chapter.startSeconds}s`;
      if (!usedUrls.has(watchUrl)) {
        usedUrls.add(watchUrl);
        out.push({
          title: `${bestChapterHit.chapter.title} (${bestChapterHit.videoMeta.title})`,
          channel: bestChapterHit.videoMeta.channel,
          url: watchUrl,
          kind: 'video',
          note: `Inside ${bestChapterHit.videoMeta.channel}'s one-shot video — jumps straight to ${startTs}.`,
          topicLabel: topic,
          startSeconds: bestChapterHit.chapter.startSeconds,
          timestampRange: `${startTs} → ${endTs}`,
        });
        continue;
      }
    }

    unmatchedTopics.push(topic);
  }

  // 3. Only for topics NOT found in any verified playlist or chapter list, fall back to strict live search
  if (unmatchedTopics.length > 0 && out.length < 7) {
    const fallbackMatches = await searchYouTubeByKeywords({
      grade,
      subject,
      topics: unmatchedTopics.slice(0, 7 - out.length),
    });
    for (const fb of fallbackMatches) {
      if (fb.kind === 'video' && !usedUrls.has(fb.url)) {
        usedUrls.add(fb.url);
        out.push(fb);
      }
    }
  }

  return out.slice(0, 7);
}

interface RawVideoCandidate {
  videoId: string;
  title: string;
  channel: string;
  description: string;
  url: string;
}

/** Extract chapter headings from a YouTube description (e.g. "00:00 Intro", "04:15 Deadlock Prevention"). */
function extractChaptersFromDescription(description: string): string[] {
  const lines = description.split(/\r?\n| \| /);
  const chapters: string[] = [];
  const seen = new Set<string>();

  for (const line of lines) {
    const m = line.trim().match(/^(?:\d{1,2}:)?\d{1,2}:\d{2}\s*[-–—:]?\s*(.{3,55})$/);
    if (!m?.[1]) continue;
    const label = m[1].replace(/[[\]()]+/g, '').trim();
    const low = label.toLowerCase();
    if (!label || /^(intro|outro|conclusion|subscribe|thanks|welcome|start|end|recap|summary|qa|q&a)$/.test(low)) {
      continue;
    }
    if (seen.has(low)) continue;
    seen.add(low);
    chapters.push(label);
    if (chapters.length >= 10) break;
  }
  return chapters;
}

/** Detect extra syllabus topics covered inside a video's title/description/chapters. */
function detectAlsoCovers(
  video: RawVideoCandidate,
  targetTopic: NoteTopic,
  allTopics: NoteTopic[],
): string[] {
  const hay = `${video.title}\n${video.description}`.toLowerCase();
  const targetKeywords = new Set(tokenizeKeywords(targetTopic.title));
  const alsoCovers: string[] = [];
  const seen = new Set<string>();

  // 1. Check if the video also touches OTHER topics from the student's own notes
  for (const sibling of allTopics) {
    if (sibling.id === targetTopic.id) continue;
    const sibKeywords = tokenizeKeywords(sibling.title);
    if (sibKeywords.length === 0) continue;
    const distinctHits = sibKeywords.filter(
      (kw) => !targetKeywords.has(kw) && hay.includes(kw),
    );
    if (distinctHits.length >= 1 && (sibKeywords.length === 1 || distinctHits.length / sibKeywords.length >= 0.45)) {
      const label = sibling.title.trim();
      const key = label.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        alsoCovers.push(label);
      }
    }
  }

  // 2. Check chapter headings in the video description for extra topics not matching target title
  const chapters = extractChaptersFromDescription(video.description);
  for (const ch of chapters) {
    const chKeys = tokenizeKeywords(ch);
    const overlapsTarget = chKeys.some((kw) => targetKeywords.has(kw));
    if (overlapsTarget) continue;
    const low = ch.toLowerCase();
    if (seen.has(low)) continue;
    // Skip if already represented by a sibling topic
    const dupSibling = alsoCovers.some((a) =>
      chKeys.some((kw) => a.toLowerCase().includes(kw)),
    );
    if (dupSibling) continue;
    seen.add(low);
    alsoCovers.push(ch);
    if (alsoCovers.length >= 4) break;
  }

  return alsoCovers.slice(0, 4);
}

async function searchYouTubeViaApi(env: WorkerEnv, query: string): Promise<RawVideoCandidate[]> {
  if (!env.YOUTUBE_API_KEY) return [];
  try {
    const url =
      `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&maxResults=3` +
      `&relevanceLanguage=en&q=${encodeURIComponent(query)}&key=${encodeURIComponent(env.YOUTUBE_API_KEY)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS.youtube) });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      items?: Array<{
        id?: { videoId?: string };
        snippet?: { title?: string; channelTitle?: string; description?: string };
      }>;
    };
    return (data.items ?? [])
      .filter((it) => it.id?.videoId && it.snippet?.title)
      .map((it) => {
        const videoId = it.id!.videoId!;
        return {
          videoId,
          title: decodeHtmlEntities(it.snippet!.title || ''),
          channel: decodeHtmlEntities(it.snippet!.channelTitle || ''),
          description: decodeHtmlEntities(it.snippet!.description || ''),
          url: `https://www.youtube.com/watch?v=${videoId}`,
        };
      });
  } catch (err) {
    logError('youtube_data_api_failed', err, { query });
    return [];
  }
}

async function searchYouTubeViaWebSearch(env: WorkerEnv, query: string): Promise<RawVideoCandidate[]> {
  if (!env.SERPER_API_KEY && !env.BRAVE_SEARCH_API_KEY) return [];
  if (isCircuitOpen('web-search')) return [];

  const fullQuery = `site:youtube.com/watch ${query}`;

  if (env.SERPER_API_KEY) {
    try {
      const res = await fetch('https://google.serper.dev/search', {
        method: 'POST',
        headers: {
          'X-API-KEY': env.SERPER_API_KEY,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ q: fullQuery, num: 4 }),
        signal: AbortSignal.timeout(TIMEOUT_MS.webSearch),
      });
      if (res.ok) {
        recordCircuitSuccess('web-search');
        const data = (await res.json()) as {
          organic?: Array<{ title?: string; link?: string; snippet?: string }>;
        };
        const out: RawVideoCandidate[] = [];
        for (const item of data.organic ?? []) {
          const vid = item.link ? extractYouTubeVideoId(item.link) : null;
          if (!vid) continue;
          out.push({
            videoId: vid,
            title: (item.title || '').replace(/\s*-\s*YouTube$/i, '').trim(),
            channel: '',
            description: item.snippet || '',
            url: `https://www.youtube.com/watch?v=${vid}`,
          });
        }
        if (out.length > 0) return out;
      } else if (res.status === 429 || res.status >= 500) {
        recordCircuitFailure('web-search');
      }
    } catch (err) {
      recordCircuitFailure('web-search');
      logError('serper_youtube_search_failed', err, { query });
    }
  }

  if (env.BRAVE_SEARCH_API_KEY) {
    if (isCircuitOpen('web-search')) return [];
    try {
      const res = await fetch(
        `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(fullQuery)}&count=4`,
        {
          headers: {
            Accept: 'application/json',
            'X-Subscription-Token': env.BRAVE_SEARCH_API_KEY,
          },
          signal: AbortSignal.timeout(TIMEOUT_MS.webSearch),
        },
      );
      if (res.ok) {
        recordCircuitSuccess('web-search');
        const data = (await res.json()) as {
          web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
        };
        const out: RawVideoCandidate[] = [];
        for (const item of data.web?.results ?? []) {
          const vid = item.url ? extractYouTubeVideoId(item.url) : null;
          if (!vid) continue;
          out.push({
            videoId: vid,
            title: (item.title || '').replace(/\s*-\s*YouTube$/i, '').trim(),
            channel: '',
            description: item.description || '',
            url: `https://www.youtube.com/watch?v=${vid}`,
          });
        }
        if (out.length > 0) return out;
      } else if (res.status === 429 || res.status >= 500) {
        recordCircuitFailure('web-search');
      }
    } catch (err) {
      recordCircuitFailure('web-search');
      logError('brave_youtube_search_failed', err, { query });
    }
  }

  return [];
}

/** Best-effort public YouTube search HTML parse (returns empty array gracefully if blocked). */
async function searchYouTubePublicHtml(query: string): Promise<RawVideoCandidate[]> {
  if (isCircuitOpen('youtube-html')) return [];
  try {
    const res = await fetch(
      `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`,
      {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
          'Accept-Language': 'en-US,en;q=0.9',
        },
        signal: AbortSignal.timeout(TIMEOUT_MS.youtube),
      },
    );
    if (!res.ok) {
      if (res.status === 429 || res.status >= 500) recordCircuitFailure('youtube-html');
      return [];
    }
    recordCircuitSuccess('youtube-html');

    const html = await res.text();
    const marker = 'var ytInitialData = ';
    const startIdx = html.indexOf(marker);
    if (startIdx === -1) return [];
    const endIdx = html.indexOf(';</script>', startIdx);
    if (endIdx === -1) return [];

    const jsonStr = html.slice(startIdx + marker.length, endIdx);
    const parsed = JSON.parse(jsonStr) as Record<string, unknown>;

    const out: RawVideoCandidate[] = [];
    const seen = new Set<string>();

    // Walk nested ytInitialData cleanly looking for videoRenderer objects
    const walk = (node: unknown, depth: number) => {
      if (depth > 18 || out.length >= 15 || !node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        for (const item of node) walk(item, depth + 1);
        return;
      }
      const obj = node as Record<string, unknown>;
      if (obj.videoRenderer && typeof obj.videoRenderer === 'object') {
        const vr = obj.videoRenderer as {
          videoId?: string;
          title?: { runs?: Array<{ text?: string }> };
          ownerText?: { runs?: Array<{ text?: string }> };
          detailedMetadataSnippets?: Array<{ snippetText?: { runs?: Array<{ text?: string }> } }>;
          expandableMetadata?: {
            expandableMetadataRenderer?: {
              expandedContent?: {
                horizontalCardListRenderer?: {
                  cards?: Array<{
                    macroMarkersListItemRenderer?: {
                      title?: { simpleText?: string };
                    };
                  }>;
                };
              };
            };
          };
        };
        const vid = vr.videoId;
        const title = vr.title?.runs?.map((r) => r.text ?? '').join('').trim() ?? '';
        if (vid && title && !seen.has(vid)) {
          seen.add(vid);
          const channel = vr.ownerText?.runs?.map((r) => r.text ?? '').join('').trim() ?? '';
          const snippet =
            vr.detailedMetadataSnippets?.[0]?.snippetText?.runs
              ?.map((r) => r.text ?? '')
              .join('')
              .trim() ?? '';
          const chapters =
            vr.expandableMetadata?.expandableMetadataRenderer?.expandedContent?.horizontalCardListRenderer?.cards
              ?.map((c) => c.macroMarkersListItemRenderer?.title?.simpleText ?? '')
              .filter(Boolean)
              .map((c, idx) => `0${idx}:00 ${c}`)
              .join('\n') ?? '';

          out.push({
            videoId: vid,
            title,
            channel,
            description: [snippet, chapters].filter(Boolean).join('\n'),
            url: `https://www.youtube.com/watch?v=${vid}`,
          });
        }
        return;
      }
      for (const val of Object.values(obj)) {
        if (out.length >= 15) break;
        walk(val, depth + 1);
      }
    };

    walk(parsed, 0);
    return out;
  } catch (err) {
    recordCircuitFailure('youtube-html');
    logError('youtube_public_search_failed', err, { query });
    return [];
  }
}

/**
 * Enrich up to 6 note topics with best-matching YouTube video recommendations.
 * Checks YouTube Data API → Serper/Brave → public search HTML → honest search-link fallback.
 * Flags any extra topics found inside each video's title/description/chapters.
 */
export async function suggestVideosForTopics(
  env: WorkerEnv,
  context: StudentContext,
  topics: NoteTopic[],
): Promise<Map<string, VideoRecommendation[]>> {
  const result = new Map<string, VideoRecommendation[]>();
  const targets = topics.slice(0, 6);
  const grade = (context.grade || context.level || 'Undergraduate').trim();
  const isHigherEd = /undergrad|degree|postgrad|diploma|b\.?\s*tech|college|university/i.test(grade);
  const levelHint = isHigherEd ? 'engineering college' : grade;
  const subjectHint = (context.subject || context.branch || '').trim();
  const preferApnaCollege = /java|dsa|data struct|oop|c\+\+|algorithm|coding|programming/i.test(
    subjectHint,
  );

  await Promise.all(
    targets.map(async (topic) => {
      const cleanTopicTitle = topic.title
        .replace(/^(module|unit|chapter)\s*[-:#]?\s*\d*\s*[:.)-]?/i, '')
        .trim();
      const baseQuery = `${levelHint} ${subjectHint} ${cleanTopicTitle}${isHigherEd ? ' -icse -cbse -class10 -bluej' : ''}`
        .replace(/\s+/g, ' ')
        .trim();

      let candidates = await searchYouTubeViaApi(env, baseQuery);
      if (candidates.length === 0) {
        candidates = await searchYouTubeViaWebSearch(env, baseQuery);
      }
      if (candidates.length === 0) {
        candidates = await searchYouTubePublicHtml(baseQuery);
      }

      // Strictly filter EVERY candidate with the EXACT same shared grade + subject + topic scorer!
      const ranked = candidates
        .map((cand) => ({
          cand,
          score: scoreVideoRelevance(
            cand.title,
            cand.channel,
            grade,
            subjectHint,
            cleanTopicTitle,
            preferApnaCollege,
          ),
        }))
        .filter((r) => r.score >= 3)
        .sort((a, b) => b.score - a.score);

      if (ranked.length > 0) {
        const best = ranked[0].cand;
        const alsoCovers = detectAlsoCovers(best, topic, topics);
        const matchNote =
          alsoCovers.length > 0
            ? `Covers ${topic.title} — also touches ${alsoCovers.slice(0, 3).join(', ')}.`
            : `Focused ${grade} explanation matching ${topic.title}.`;

        result.set(topic.id, [
          {
            title: best.title,
            channel: best.channel || undefined,
            url: best.url,
            isSearchFallback: false,
            matchesTopic: topic.title,
            alsoCovers,
            matchNote,
          },
        ]);
        return;
      }

      // Honest targeted YouTube search link fallback — never show a mismatched/ICSE/wrong-subject video!
      const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(baseQuery)}`;
      result.set(topic.id, [
        {
          title: `Search YouTube: ${grade} ${subjectHint} — ${cleanTopicTitle}`,
          url: searchUrl,
          isSearchFallback: true,
          matchesTopic: topic.title,
          alsoCovers: [],
          matchNote: `Pre-filtered search for ${grade} (${subjectHint}) — school-board videos excluded.`,
        },
      ]);
    }),
  );

  return result;
}
