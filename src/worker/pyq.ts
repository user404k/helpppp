import type { NoteTopic, PyqMatchResult, RepeatedQuestion, StudentContext } from '../shared/types';
import { RNSIT_SEM3_OFFICIAL_LINKS, RNSIT_SEM3_SEED_ITEMS } from '../shared/rnsitSeed';
import {
  extractQuestionLines,
  logError,
  tokenizeKeywords,
  type WorkerEnv,
} from './utils';
import {
  isCircuitOpen,
  recordCircuitFailure,
  recordCircuitSuccess,
  TIMEOUT_MS,
} from './resilience';

interface LibraryRow {
  id: string;
  title: string;
  exam_year: string;
  extracted_text: string;
  questions_json: string;
  subject: string;
  institution: string;
}

interface CandidateQuestion {
  question: string;
  year: string;
  source: 'community' | 'uploaded-pyq';
  subject: string;
  keywords: Set<string>;
}

/** Expand common student shorthand into matchable subject tokens (e.g. "OS" -> ["os", "operating", "bcs303"]). */
export function getSubjectAliases(subject: string): string[] {
  const s = subject.trim().toLowerCase();
  if (!s) return [];
  const aliases = new Set<string>([s]);

  if (/\bmaths?\b/.test(s) || s.includes('mathematics') || s.includes('bcs301')) {
    aliases.add('bcs301');
    aliases.add('mathematics');
    aliases.add('maths');
  }
  if (/\bld\b/.test(s) || s.includes('ddco') || s.includes('logic design') || s.includes('digital design') || s.includes('bcs302')) {
    aliases.add('bcs302');
    aliases.add('ddco');
    aliases.add('logic design');
    aliases.add('digital design');
  }
  if (/\bos\b/.test(s) || s.includes('operating system') || s.includes('bcs303')) {
    aliases.add('bcs303');
    aliases.add('operating systems');
  }
  if (/\bds\b/.test(s) || s.includes('data struct') || s.includes('bcs304')) {
    aliases.add('bcs304');
    aliases.add('data structures');
  }
  if (s.includes('java') || s.includes('oop') || s.includes('bcs306')) {
    aliases.add('bcs306a');
    aliases.add('java');
    aliases.add('object oriented programming');
  }

  return Array.from(aliases);
}

function subjectMatches(candidateSubject: string, targetAliases: string[]): boolean {
  if (targetAliases.length === 0) return true;
  const hay = candidateSubject.toLowerCase();
  return targetAliases.some((alias) => {
    if (alias.length <= 3) {
      return new RegExp(`\\b${alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(hay);
    }
    return hay.includes(alias);
  });
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const item of a) {
    if (b.has(item)) intersection++;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function topicOverlapScore(questionKeywords: Set<string>, topicKeywords: Set<string>): number {
  if (questionKeywords.size === 0 || topicKeywords.size === 0) return 0;
  let hits = 0;
  for (const kw of questionKeywords) {
    if (topicKeywords.has(kw)) hits++;
  }
  // Combine recall against question keywords and Jaccard for crisp topic precision
  const recall = hits / questionKeywords.size;
  const jacc = jaccardSimilarity(questionKeywords, topicKeywords);
  return hits >= 2 ? Math.max(recall * 0.7 + jacc * 0.3, recall) : jacc;
}

function findBestTopicLabel(
  questionKeywords: Set<string>,
  topicHints: string[],
  topicCorpusMap?: Map<string, Set<string>>,
): { label: string; score: number } {
  let best = '';
  let bestScore = 0;
  for (const topic of topicHints) {
    const tKeys =
      topicCorpusMap?.get(topic) ?? new Set(tokenizeKeywords(topic));
    const score = topicOverlapScore(questionKeywords, tKeys);
    if (score > bestScore) {
      bestScore = score;
      best = topic;
    }
  }
  return { label: best, score: bestScore };
}

async function searchWebForPyqs(
  env: WorkerEnv,
  context: StudentContext,
): Promise<Array<{ title: string; url: string; snippet: string }>> {
  if (!env.SERPER_API_KEY && !env.BRAVE_SEARCH_API_KEY) return [];
  if (isCircuitOpen('web-search')) return [];

  const queryParts = [
    context.institution,
    context.level,
    context.branch,
    context.semester,
    context.subject,
    'previous year question paper pdf',
  ].filter(Boolean);
  const query = queryParts.join(' ');

  if (env.SERPER_API_KEY) {
    try {
      const res = await fetch('https://google.serper.dev/search', {
        method: 'POST',
        headers: {
          'X-API-KEY': env.SERPER_API_KEY,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ q: query, num: 6 }),
        signal: AbortSignal.timeout(TIMEOUT_MS.webSearch),
      });
      if (res.ok) {
        recordCircuitSuccess('web-search');
        const data = (await res.json()) as {
          organic?: Array<{ title?: string; link?: string; snippet?: string }>;
        };
        return (data.organic ?? [])
          .filter((item) => item.link && item.title)
          .slice(0, 6)
          .map((item) => ({
            title: item.title ?? 'PYQ Link',
            url: item.link ?? '',
            snippet: item.snippet ?? '',
          }));
      }
      if (res.status === 429 || res.status >= 500) {
        recordCircuitFailure('web-search');
      }
    } catch (err) {
      recordCircuitFailure('web-search');
      logError('serper_search_failed', err, { query });
    }
  }

  if (env.BRAVE_SEARCH_API_KEY) {
    if (isCircuitOpen('web-search')) return [];
    try {
      const res = await fetch(
        `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=6`,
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
        return (data.web?.results ?? []).slice(0, 6).map((item) => ({
          title: item.title ?? 'PYQ Link',
          url: item.url ?? '',
          snippet: item.description ?? '',
        }));
      }
      if (res.status === 429 || res.status >= 500) {
        recordCircuitFailure('web-search');
      }
    } catch (err) {
      recordCircuitFailure('web-search');
      logError('brave_search_failed', err, { query });
    }
  }

  return [];
}

export async function analyzePyqs(
  env: WorkerEnv,
  context: StudentContext,
  notesText: string,
  uploadedPyqTexts: Array<{ name: string; year?: string; text: string }>,
  topicHints: string[],
  structuredTopics?: NoteTopic[],
): Promise<PyqMatchResult> {
  const sourcesUsed = new Set<'community' | 'uploaded-pyq' | 'web-search'>();
  const candidates: CandidateQuestion[] = [];
  const noteKeywords = new Set(tokenizeKeywords(notesText));

  // Build strict subject alias matcher (falls back to title keywords only if subject is blank)
  const targetSubjectAliases = getSubjectAliases(context.subject);
  const topicCorpusMap = new Map<string, Set<string>>();
  const effectiveTopicHints =
    structuredTopics && structuredTopics.length > 0
      ? structuredTopics.map((t) => t.title)
      : topicHints;

  if (structuredTopics && structuredTopics.length > 0) {
    for (const t of structuredTopics) {
      const corpus = [
        t.title,
        t.title, // slightly weight title keywords
        t.summary,
        ...t.keyPoints,
        ...t.definitionsOrFormulas,
      ].join(' ');
      topicCorpusMap.set(t.title, new Set(tokenizeKeywords(corpus)));
    }
  }

  // 1. Student-uploaded PYQ PDFs (highest accuracy)
  for (const pyq of uploadedPyqTexts) {
    if (!pyq.text.trim()) continue;
    sourcesUsed.add('uploaded-pyq');
    const yearMatch = (pyq.year || pyq.name).match(/(20\d{2})/);
    const year = yearMatch?.[1] ?? 'Uploaded';
    const qs = extractQuestionLines(pyq.text);
    for (const q of qs) {
      candidates.push({
        question: q,
        year,
        source: 'uploaded-pyq',
        subject: context.subject || 'Uploaded',
        keywords: new Set(tokenizeKeywords(q)),
      });
    }
  }

  // 2. Community PYQ library stored in Cloudflare D1 (strictly filtered by subject when provided!)
  let communityPapersFound = 0;
  try {
    const queryRes = await env.DB.prepare(
      `SELECT id, title, exam_year, extracted_text, questions_json, subject, institution
       FROM library_items
       WHERE kind = 'pyq'
       ORDER BY created_at DESC
       LIMIT 80`,
    ).all<LibraryRow>();

    const allRows = queryRes.results ?? [];
    const instLower = context.institution.trim().toLowerCase();
    const semLower = context.semester.trim().toLowerCase();

    const filteredRows = allRows
      .filter((row) => {
        if (targetSubjectAliases.length > 0) {
          return subjectMatches(`${row.subject} ${row.title}`, targetSubjectAliases);
        }
        return true;
      })
      .sort((a, b) => {
        const aScore =
          (instLower && a.institution.toLowerCase().includes(instLower) ? 2 : 0) +
          (semLower && a.title.toLowerCase().includes(semLower) ? 1 : 0);
        const bScore =
          (instLower && b.institution.toLowerCase().includes(instLower) ? 2 : 0) +
          (semLower && b.title.toLowerCase().includes(semLower) ? 1 : 0);
        return bScore - aScore;
      })
      .slice(0, 15);

    communityPapersFound = filteredRows.length;
    if (filteredRows.length > 0) {
      sourcesUsed.add('community');
    }

    for (const row of filteredRows) {
      let parsedQs: string[] = [];
      try {
        const raw = JSON.parse(row.questions_json || '[]');
        if (Array.isArray(raw)) parsedQs = raw.map(String);
      } catch {
        parsedQs = [];
      }
      if (parsedQs.length === 0) {
        parsedQs = extractQuestionLines(row.extracted_text);
      }
      const year = row.exam_year || row.title.match(/(20\d{2})/)?.[1] || 'Archive';
      for (const q of parsedQs) {
        candidates.push({
          question: q,
          year,
          source: 'community',
          subject: row.subject,
          keywords: new Set(tokenizeKeywords(q)),
        });
      }
    }
  } catch (err) {
    // Graceful fallback if D1 migrations haven't been run locally yet
    logError('d1_pyq_lookup_failed', err, { subject: context.subject });
  }

  // Fallback to bundled RNSIT/VTU 3rd Sem reference banks strictly matching the subject!
  if (communityPapersFound === 0) {
    const matchedSeeds = RNSIT_SEM3_SEED_ITEMS.filter((item) => {
      if (targetSubjectAliases.length > 0) {
        return subjectMatches(`${item.subject} ${item.title}`, targetSubjectAliases);
      }
      // If subject is blank, match against aliases inferred from the notes text/title
      const hay = notesText.slice(0, 600).toLowerCase();
      const inferred = getSubjectAliases(hay);
      return inferred.length > 1 && subjectMatches(`${item.subject} ${item.title}`, inferred);
    });

    if (matchedSeeds.length > 0) {
      communityPapersFound = matchedSeeds.length;
      sourcesUsed.add('community');
      for (const seed of matchedSeeds) {
        for (const q of seed.questions) {
          candidates.push({
            question: q,
            year: seed.examYear,
            source: 'community',
            subject: seed.subject,
            keywords: new Set(tokenizeKeywords(q)),
          });
        }
      }
    }
  }

  // 3. Cluster repeated / similar questions & strictly match against student notes + exact topics
  const clusters: Array<{
    canonical: string;
    years: Set<string>;
    count: number;
    source: 'community' | 'uploaded-pyq';
    keywords: Set<string>;
    relevanceScore: number;
    bestTopic: string;
    bestTopicScore: number;
  }> = [];

  for (const cand of candidates) {
    // Measure overlap with student's current PDF/notes
    let overlap = 0;
    for (const kw of cand.keywords) {
      if (noteKeywords.has(kw)) overlap++;
    }
    const relevance = cand.keywords.size > 0 ? overlap / cand.keywords.size : 0;

    // Match against individual topic cards when provided
    const topicMatch =
      effectiveTopicHints.length > 0
        ? findBestTopicLabel(cand.keywords, effectiveTopicHints, topicCorpusMap)
        : { label: '', score: 0 };

    // Strict filter: require solid keyword match against the topic (or overall notes if pre-scan)
    if (cand.source === 'community') {
      if (structuredTopics && structuredTopics.length > 0) {
        if (topicMatch.score < 0.22 || !topicMatch.label) continue;
      } else if (relevance < 0.22) {
        continue;
      }
    } else if (structuredTopics && structuredTopics.length > 0 && topicMatch.score < 0.14) {
      // Uploaded PYQs keep higher recall, still skipping completely unrelated lines
      if (relevance < 0.12) continue;
    }

    const matchedCluster = clusters.find(
      (c) => jaccardSimilarity(c.keywords, cand.keywords) >= 0.42,
    );

    if (matchedCluster) {
      matchedCluster.years.add(cand.year);
      matchedCluster.count += 1;
      matchedCluster.relevanceScore = Math.max(matchedCluster.relevanceScore, relevance);
      if (topicMatch.score > matchedCluster.bestTopicScore) {
        matchedCluster.bestTopic = topicMatch.label;
        matchedCluster.bestTopicScore = topicMatch.score;
      }
      if (cand.source === 'uploaded-pyq') matchedCluster.source = 'uploaded-pyq';
    } else {
      clusters.push({
        canonical: cand.question,
        years: new Set([cand.year]),
        count: 1,
        source: cand.source,
        keywords: cand.keywords,
        relevanceScore: relevance,
        bestTopic: topicMatch.label,
        bestTopicScore: topicMatch.score,
      });
    }
  }

  clusters.sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    if (b.bestTopicScore !== a.bestTopicScore) return b.bestTopicScore - a.bestTopicScore;
    return b.relevanceScore - a.relevanceScore;
  });

  const repeatedQuestions: RepeatedQuestion[] = clusters.slice(0, 18).map((c) => {
    const years = Array.from(c.years).sort();
    const relatedTopic = c.bestTopic || 'Matched from Library';
    return {
      question: c.canonical,
      years,
      frequency: c.count,
      relatedTopic,
      source: c.source,
      examTip:
        c.count >= 2
          ? `Repeated ${c.count}× across papers — high-probability exam question. Practice writing a crisp structured answer.`
          : 'Directly matches this topic from our PYQ library.',
    };
  });

  const priorityTopics = Array.from(
    new Set(
      repeatedQuestions
        .map((rq) => rq.relatedTopic)
        .filter((t) => t && t !== 'Matched from Library' && t !== 'Core Syllabus Topic'),
    ),
  ).slice(0, 6);

  const foundCount = uploadedPyqTexts.length + communityPapersFound;

  // 4. Web search / official links — ONLY when zero matching library/uploaded PYQs exist!
  const webLinks: Array<{ title: string; url: string; snippet: string }> = [];
  if (repeatedQuestions.length === 0) {
    const searchedLinks = await searchWebForPyqs(env, context);
    webLinks.push(...searchedLinks);

    const ctxHay = `${context.institution} ${context.semester} ${context.subject}`.toLowerCase();
    const isRnsitOrVtuSem3 =
      ctxHay.includes('rnsit') ||
      ctxHay.includes('vtu') ||
      /bcs30[12346]/.test(ctxHay);

    if (isRnsitOrVtuSem3) {
      const existingUrls = new Set(webLinks.map((l) => l.url));
      for (const refLink of RNSIT_SEM3_OFFICIAL_LINKS) {
        if (existingUrls.has(refLink.url)) continue;
        const matchesSubj =
          !context.subject.trim() ||
          refLink.subjects.some((s) => ctxHay.includes(s));
        if (matchesSubj) {
          webLinks.push({
            title: refLink.title,
            url: refLink.url,
            snippet: refLink.snippet,
          });
        }
      }
    }

    if (webLinks.length > 0) {
      sourcesUsed.add('web-search');
    }
  }

  let note = '';
  if (foundCount > 0 && repeatedQuestions.length > 0) {
    const subjectLabel = context.subject ? ` for ${context.subject}` : '';
    note = `Matched ${repeatedQuestions.length} PYQ${repeatedQuestions.length === 1 ? '' : 's'} strictly${subjectLabel} across ${foundCount} library/uploaded paper${foundCount === 1 ? '' : 's'}.`;
  } else if (foundCount > 0) {
    note = `Checked ${foundCount} paper${foundCount === 1 ? '' : 's'} in the library for ${context.subject || 'this subject'}, and no exact questions matched these specific topics yet.`;
  } else if (webLinks.length > 0) {
    note = `No matching library papers found yet for ${context.subject || 'your subject'} — check the official links below or upload a PYQ PDF.`;
  } else {
    note =
      'No previous year papers matched this subject yet. Upload a PYQ PDF in Library to unlock strict topic-by-topic matching.';
  }

  return {
    searched: true,
    foundCount,
    sourcesUsed: Array.from(sourcesUsed),
    webLinks,
    repeatedQuestions,
    priorityTopics,
    note,
  };
}
