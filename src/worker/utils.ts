export interface WorkerEnv extends Env {
  GEMINI_API_KEY?: string;
  YOUTUBE_API_KEY?: string;
  SERPER_API_KEY?: string;
  BRAVE_SEARCH_API_KEY?: string;
  GOOGLE_DRIVE_API_KEY?: string;
  DOCX_CONVERTER_URL?: string;
  TURNSTILE_SECRET?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_HOSTNAMES?: string;
  ALLOWED_ORIGINS?: string;
  LIBRARY_BUCKET?: R2Bucket;
}

export function logInfo(message: string, extra?: Record<string, unknown>): void {
  console.log(JSON.stringify({ level: 'info', message, ...extra }));
}

export function logError(message: string, error: unknown, extra?: Record<string, unknown>): void {
  console.error(
    JSON.stringify({
      level: 'error',
      message,
      error: error instanceof Error ? error.message : String(error),
      ...extra,
    }),
  );
}

/** Extract the first valid JSON object or array from an LLM string response. */
export function extractJson<T>(raw: string): T | null {
  const cleaned = raw.trim();
  // Try direct parse
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    // Strip markdown code fences if present
  }

  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch?.[1]) {
    try {
      return JSON.parse(fenceMatch[1].trim()) as T;
    } catch {
      // continue to brace scan
    }
  }

  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    try {
      return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1)) as T;
    } catch {
      // ignore
    }
  }
  return null;
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'your', 'about',
  'what', 'when', 'where', 'which', 'while', 'were', 'have', 'has', 'had', 'not',
  'but', 'are', 'was', 'will', 'can', 'could', 'would', 'should', 'using', 'used',
  'based', 'also', 'more', 'most', 'some', 'such', 'than', 'then', 'them', 'they',
  'their', 'there', 'here', 'been', 'being', 'both', 'each', 'only', 'very', 'just',
  'like', 'explain', 'define', 'discuss', 'write', 'short', 'notes', 'describe',
  'give', 'list', 'state', 'brief', 'compare', 'differentiate', 'example', 'marks',
  'question', 'unit', 'module', 'section', 'part', 'paper', 'exam', 'page',
]);

export function tokenizeKeywords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !STOP_WORDS.has(w));
}

export function extractQuestionLines(text: string): string[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 18 && l.length <= 280);

  const questions: string[] = [];
  const seen = new Set<string>();

  for (const line of lines) {
    const looksLikeQuestion =
      line.endsWith('?') ||
      /^(q?\d+[.)]\s*|[a-e][.)]\s*)/i.test(line) ||
      /^(explain|define|derive|compare|differentiate|discuss|describe|what is|why is|how does|state|prove|evaluate|calculate|write short note)/i.test(
        line,
      );

    if (!looksLikeQuestion) continue;

    const normalized = line
      .replace(/^(q?\d+[.)]\s*|[a-e][.)]\s*)/i, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (normalized.length < 15) continue;
    const key = normalized.toLowerCase().slice(0, 80);
    if (seen.has(key)) continue;
    seen.add(key);
    questions.push(normalized);
    if (questions.length >= 80) break;
  }

  return questions;
}

/**
 * Extracts individual complete JSON objects inside `"topics": [ ... ]` when an LLM
 * truncates mid-response due to max_tokens. Prevents silently throwing away all generated topics!
 */
export function extractPartialTopicsFromJson<T>(raw: string): T[] {
  const topicsKeyIdx = raw.search(/"topics"\s*:\s*\[/);
  if (topicsKeyIdx === -1) return [];
  const arrayStart = raw.indexOf('[', topicsKeyIdx);
  if (arrayStart === -1) return [];

  const items: T[] = [];
  let inString = false;
  let escape = false;
  let depth = 0;
  let objStart = -1;

  for (let i = arrayStart + 1; i < raw.length; i++) {
    const ch = raw[i];
    if (escape) {
      escape = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escape = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;

    if (ch === '{') {
      if (depth === 0) objStart = i;
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0 && objStart !== -1) {
        const candidate = raw.slice(objStart, i + 1);
        try {
          const parsed = JSON.parse(candidate) as T;
          if (parsed && typeof parsed === 'object') {
            items.push(parsed);
          }
        } catch {
          // Skip malformed object
        }
        objStart = -1;
      }
    } else if (ch === ']' && depth === 0) {
      break;
    }
  }

  return items;
}

const ROMAN_MAP: Record<string, number> = {
  i: 1,
  ii: 2,
  iii: 3,
  iv: 4,
  v: 5,
  vi: 6,
  vii: 7,
  viii: 8,
  ix: 9,
  x: 10,
};

function parseModuleNumber(token: string): number {
  const cleaned = token.trim().toLowerCase();
  const num = parseInt(cleaned, 10);
  if (Number.isFinite(num)) return num;
  return ROMAN_MAP[cleaned] ?? NaN;
}

const MODULE_HEADING_REGEX =
  /(?:^|\n|\s{2,})\s*((?:module|unit|chapter)\s*[-:#]?\s*(\d+|IX|IV|VI{0,3}|I{1,3}|X)\b(?:\s*[:.\-–—]\s*[^\n]{0,100})?)/gi;

const MODULE_WORD_REGEX = /\b(?:module|unit|chapter)\s*[-:#]?\s*(?:\d+|IX|IV|VI{0,3}|I{1,3}|X)\b/i;

/**
 * Strips leading administrative syllabus metadata (Course Code, CIE/SEE Marks,
 * Credits, L:T:P, Course Objectives, Course Outcomes, Pedagogy, etc.) and
 * trailing textbook/assessment boilerplate WITHOUT ever deleting real topic content
 * or flattened pages that happen to begin with metadata labels.
 */
export function stripSyllabusBoilerplate(text: string): string {
  const original = text.replace(/\r/g, '\n').trim();
  if (!original) return '';

  let cleaned = original;

  // 1. If the document has a clear Module 1 / Unit 1 / Chapter 1 heading after
  //    leading syllabus header metadata, start cleanly right at Module 1.
  //    Guard: pick the FIRST Module 1 that actually has substantive content after it
  //    and ensure the prefix truly looks like syllabus header metadata.
  const mod1Regex =
    /(?:^|\n|\s)((?:module|unit|chapter)\s*[-:#]?\s*(?:1|I)\b(?:\s*[:.\-–—]|(?=\s+[A-Z])))/gi;
  let mod1Match: RegExpExecArray | null;
  while ((mod1Match = mod1Regex.exec(cleaned)) !== null) {
    const startIdx = mod1Match.index + (mod1Match[0].startsWith('\n') || mod1Match[0].startsWith(' ') ? 1 : 0);
    const prefix = cleaned.slice(0, startIdx);
    const after = cleaned.slice(startIdx);
    if (prefix.length > 4500) break;
    if (after.length < 80) continue;

    const prefixLooksLikeHeader =
      /(course code|subject code|cie\s*marks|see\s*marks|credits?\s*[:\-]|l\s*:\s*t\s*:\s*p|teaching\s*hours|course objectives|pedagogy|exam hours|total hours|scheme\s*(?:&|and)?\s*syllabus|university|institute of technology)/i.test(
        prefix,
      );
    // Do NOT strip if the prefix already contains a different module (e.g. a Module 2)
    const prefixHasOtherModule = /\b(?:module|unit|chapter)\s*[-:#]?\s*(?:2|II|3|III)\b/i.test(prefix);
    if (prefixLooksLikeHeader && !prefixHasOtherModule) {
      cleaned = after.trim();
      break;
    }
  }

  // 2. Cut off trailing administrative sections (Assessment Details, Textbooks, etc.)
  //    ONLY if they appear near the end (after the last Module/Unit/Chapter heading
  //    and no later Module/Unit/Chapter heading follows them).
  const trailingRegex =
    /\n\s*(?:course outcomes?\s*\(cos?\)|assessment details\s*(?:\(|and|:)|question paper pattern|suggested learning resources|text\s*books?\s*:|reference books?\s*:|web links?\s*and\s*video)/gi;
  let trailingMatch: RegExpExecArray | null;
  let cutAt = -1;
  while ((trailingMatch = trailingRegex.exec(cleaned)) !== null) {
    const idx = trailingMatch.index;
    const after = cleaned.slice(idx);
    const hasLaterModule = MODULE_WORD_REGEX.test(after);
    if (idx > Math.min(300, cleaned.length * 0.4) && !hasLaterModule) {
      cutAt = idx;
      break;
    }
  }
  if (cutAt !== -1) {
    cleaned = cleaned.slice(0, cutAt).trim();
  }

  // 3. Remove individual short metadata lines and targeted inline metadata stamps.
  //    CRITICAL: NEVER delete a line that contains a Module/Unit/Chapter heading
  //    or substantive prose (> 120 chars) — pdfjs sometimes puts headers and content together!
  const shortMetadataLinePattern =
    /^(?:course\s*code|course\s*title|course\s*type|cie\s*marks|see\s*marks|total\s*marks|exam\s*hours|credits?|teaching\s*hours|total\s*hours\s*of\s*pedagogy|l\s*[:/-]\s*t\s*[:/-]\s*p|semester\s*[:\-]|prerequisite|activity\s*based\s*learning|bloom'?s\s*taxonomy|revised\s*bloom'?s|sl\.?\s*no\.?\s*title|teaching[\s-]learning\s*process|practical\s*component|laboratory\s*component|rbt\s*level|hours?\s*[:\-]?\s*\d+\s*$)/i;

  const keptLines = cleaned
    .split('\n')
    .map((line) =>
      line
        // Only strip explicit labeled metadata values — stop cleanly before real headings/prose
        .replace(
          /\b(?:course\s*code|subject\s*code)\s*[:\-]\s*[A-Za-z0-9/.-]+/gi,
          '',
        )
        .replace(
          /\b(?:cie|see|total)\s*marks\s*[:\-]?\s*\d{1,3}(?:\s*\/\s*\d{1,3})?/gi,
          '',
        )
        .replace(
          /\bexam\s*hours\s*[:\-]?\s*\d+(?:\.\d+)?(?:\s*(?:hrs?|hours?))?/gi,
          '',
        )
        .replace(
          /\bcredits?\s*[:\-]\s*\d+(?:\.\d+)?/gi,
          '',
        )
        .replace(
          /\bl\s*:\s*t\s*:\s*p(?:\s*:\s*s)?\s*[:\-]?\s*\d+(?:\s*:\s*\d+){1,3}/gi,
          '',
        )
        .replace(
          /\btotal\s*hours\s*of\s*pedagogy\s*[:\-]?\s*[\d+\s]{1,20}(?:hrs?|hours?)?/gi,
          '',
        )
        // Strip stray bare VTU/RNSIT course codes like "BCS303", "21CS32", "18CS34"
        .replace(/\b(?:b?[a-z]{2,4}\d{3}[a-z]?|\d{2}[a-z]{2,3}\d{2,3})\b/gi, (tok) =>
          /\d/.test(tok) &&
          /^(?:b?cs|b?is|b?ec|b?ee|b?me|b?cv|b?ma|b?ai|21cs|18cs|22cs|23cs)/i.test(tok)
            ? ''
            : tok,
        )
        .replace(/\s{2,}/g, ' ')
        .trim(),
    )
    .filter((line) => {
      if (!line) return false;
      // Never drop a line that contains a Module/Unit/Chapter heading or is long prose
      if (MODULE_WORD_REGEX.test(line) || line.length > 120) return true;
      return !shortMetadataLinePattern.test(line);
    });

  const result = keptLines.join('\n').trim();
  // Safety net: if stripping ever wiped out > 80% of a substantial document, revert to original
  if (original.length > 400 && result.length < original.length * 0.2) {
    return original;
  }
  return result || original;
}

export function isBoilerplateChunk(chunk: string): boolean {
  // Never treat a chunk containing a real Module/Unit/Chapter section as boilerplate
  if (MODULE_WORD_REGEX.test(chunk) && chunk.length > 120) return false;

  const lower = chunk.toLowerCase();
  const hits = [
    'course code',
    'subject code',
    'cie marks',
    'see marks',
    'total marks',
    'exam hours',
    'l:t:p',
    'pedagogy',
    'teaching-learning',
    'course objective',
    'course outcome',
    'bloom',
    'rbt level',
    'assessment detail',
    'question paper pattern',
    'textbooks:',
    'reference books',
    'isbn',
    'publisher',
  ].filter((term) => lower.includes(term)).length;
  return hits >= 3 || (hits >= 2 && chunk.length < 320);
}

/**
 * Slices source text roughly to the requested module scope (e.g. "2.5" modules)
 * when the student has a partial test tomorrow. Supports numeric and Roman headings.
 */
export function sliceTextByModuleScope(text: string, moduleScope: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';

  const normalizedScope = moduleScope.trim().toLowerCase();
  if (!normalizedScope || normalizedScope === 'all' || normalizedScope === 'full') {
    return trimmed;
  }

  // Match "2.5" or "1-2.5" or "first 2.5 modules"
  const numMatch = normalizedScope.match(/(\d+(?:\.\d+)?)\s*(?:-\s*(\d+(?:\.\d+)?))?/);
  if (!numMatch) return trimmed;

  const startVal = numMatch[2] ? parseFloat(numMatch[1]) : 0;
  const endVal = numMatch[2] ? parseFloat(numMatch[2]) : parseFloat(numMatch[1]);
  if (!Number.isFinite(endVal) || endVal <= 0) return trimmed;

  // Detect explicit module/unit headings (numeric or Roman)
  const headingRegex =
    /(?:^|\n|\s{2,})\s*(?:module|unit|chapter)\s*[-:#]?\s*(\d+|IX|IV|VI{0,3}|I{1,3}|X)\b/gi;
  const matches: Array<{ index: number; num: number }> = [];
  let match: RegExpExecArray | null;
  while ((match = headingRegex.exec(trimmed)) !== null) {
    const parsedNum = parseModuleNumber(match[1]);
    if (Number.isFinite(parsedNum)) {
      matches.push({ index: match.index, num: parsedNum });
    }
  }

  if (matches.length >= 2) {
    const uniqueNums = Array.from(new Set(matches.map((m) => m.num))).sort((a, b) => a - b);
    const totalModules = uniqueNums.length;
    const startIdx = startVal > 1 ? Math.max(0, Math.floor(startVal) - 1) : 0;
    const startOffset = matches.find((m) => m.num === uniqueNums[startIdx])?.index ?? 0;

    if (endVal >= totalModules) {
      return trimmed.slice(startOffset);
    }

    const wholeEnd = Math.floor(endVal);
    const fraction = endVal - wholeEnd;
    const targetBoundaryNum = wholeEnd + 1;
    const boundaryMatch = matches.find((m) => m.num >= targetBoundaryNum);

    if (boundaryMatch) {
      const nextBoundaryMatch = matches.find((m) => m.num > boundaryMatch.num);
      const nextPos = nextBoundaryMatch?.index ?? trimmed.length;
      const partialOffset = Math.floor((nextPos - boundaryMatch.index) * fraction);
      return trimmed.slice(startOffset, boundaryMatch.index + partialOffset);
    }
  }

  // Fallback proportional slice assuming ~5 standard syllabus modules
  const assumedTotal = Math.max(5, Math.ceil(endVal));
  const startRatio = startVal > 1 ? Math.min(0.85, (startVal - 1) / assumedTotal) : 0;
  const endRatio = Math.min(1, endVal / assumedTotal);
  const startPos = Math.floor(trimmed.length * startRatio);
  const endPos = Math.max(startPos + 500, Math.floor(trimmed.length * endRatio));
  return trimmed.slice(startPos, Math.min(trimmed.length, endPos));
}

export interface SourceOutlineSection {
  label: string;
  heading: string;
  keywords: string[];
  subtopics: string[];
  chunkText: string;
}

/**
 * Extracts a deterministic outline of Modules / Units / Chapters (or major headings)
 * from the source text so AI generation can NEVER silently skip a module or topic.
 */
export function extractSourceOutline(text: string): SourceOutlineSection[] {
  const cleaned = text.replace(/\r/g, '\n').trim();
  if (!cleaned) return [];

  // 1. Primary: look for explicit Module / Unit / Chapter headings
  const moduleMatches: Array<{ index: number; num: number; rawLabel: string; headerLine: string }> = [];
  const regex = new RegExp(MODULE_HEADING_REGEX.source, 'gi');
  let m: RegExpExecArray | null;
  while ((m = regex.exec(cleaned)) !== null) {
    const fullLine = m[1].replace(/\s+/g, ' ').trim();
    const num = parseModuleNumber(m[2]);
    if (!Number.isFinite(num)) continue;

    // Leading offset to start right at the word Module/Unit/Chapter
    const keywordStart = m[0].search(/(?:module|unit|chapter)/i);
    const startIdx = m.index + (keywordStart > 0 ? keywordStart : 0);

    // Avoid duplicate match for the exact same module right next to it (e.g. TOC? keep later if gap is tiny)
    const prev = moduleMatches[moduleMatches.length - 1];
    if (prev && prev.num === num && startIdx - prev.index < 60) {
      continue;
    }

    const kind = (fullLine.match(/^(module|unit|chapter)/i)?.[1] ?? 'Module');
    const prettyKind = kind.charAt(0).toUpperCase() + kind.slice(1).toLowerCase();
    moduleMatches.push({
      index: startIdx,
      num,
      rawLabel: `${prettyKind} ${num}`,
      headerLine: fullLine,
    });
  }

  // Filter out pure TOC blocks (where consecutive module headings have < 50 chars each)
  const realModuleMatches = moduleMatches.filter((item, idx) => {
    const nextIdx = moduleMatches[idx + 1]?.index ?? cleaned.length;
    return nextIdx - item.index >= 45;
  });

  if (realModuleMatches.length >= 2) {
    // Deduplicate if the same module number appears twice (e.g. TOC then body) by keeping the longest body segment
    const bestByNum = new Map<number, { index: number; num: number; rawLabel: string; headerLine: string; chunk: string }>();
    for (let i = 0; i < realModuleMatches.length; i++) {
      const cur = realModuleMatches[i];
      const nextIdx = realModuleMatches[i + 1]?.index ?? cleaned.length;
      const chunk = cleaned.slice(cur.index, nextIdx).trim();
      const prev = bestByNum.get(cur.num);
      if (!prev || chunk.length > prev.chunk.length) {
        bestByNum.set(cur.num, { ...cur, chunk });
      }
    }

    const ordered = Array.from(bestByNum.values()).sort((a, b) => a.index - b.index);
    return ordered.map((item) => {
      const titlePart = item.headerLine
        .replace(/^(?:module|unit|chapter)\s*[-:#]?\s*(?:\d+|IX|IV|VI{0,3}|I{1,3}|X)\s*[:.\-–—]?\s*/i, '')
        .replace(/\.+$/, '')
        .trim();
      const heading = titlePart && titlePart.length >= 3 ? titlePart : item.rawLabel;
      const subtopics = extractSyllabusSubtopics(item.chunk);
      const keywords = Array.from(new Set(tokenizeKeywords(`${heading} ${subtopics.join(' ')} ${item.chunk.slice(0, 600)}`))).slice(0, 20);
      return {
        label: item.rawLabel,
        heading,
        keywords,
        subtopics,
        chunkText: item.chunk,
      };
    });
  }

  // 2. Secondary: look for numbered top-level headings ("1. Introduction", "2. Process Scheduling")
  const numberedHeadingMatches: Array<{ index: number; label: string; heading: string }> = [];
  const numRegex = /(?:^|\n)\s*(\d{1,2})\.\s+([A-Z][A-Za-z0-9\s,&:/()-]{3,72}?)(?=\n|$)/g;
  let nm: RegExpExecArray | null;
  while ((nm = numRegex.exec(cleaned)) !== null) {
    const num = parseInt(nm[1], 10);
    const title = nm[2].replace(/\s+/g, ' ').trim();
    if (num >= 1 && num <= 20 && title.split(' ').length <= 10 && !/[=;]/.test(title)) {
      numberedHeadingMatches.push({
        index: nm.index + (nm[0].startsWith('\n') ? 1 : 0),
        label: `Section ${num}`,
        heading: title,
      });
    }
  }

  // Require ascending-ish headings that actually partition the document
  if (numberedHeadingMatches.length >= 3) {
    const filtered = numberedHeadingMatches.filter((h, i) => {
      const nextIdx = numberedHeadingMatches[i + 1]?.index ?? cleaned.length;
      return nextIdx - h.index >= 80;
    });
    if (filtered.length >= 3 && filtered.length <= 16) {
      return filtered.map((h, i) => {
        const nextIdx = filtered[i + 1]?.index ?? cleaned.length;
        const chunk = cleaned.slice(h.index, nextIdx).trim();
        return {
          label: h.label,
          heading: h.heading,
          keywords: Array.from(new Set(tokenizeKeywords(`${h.heading} ${chunk.slice(0, 500)}`))).slice(0, 16),
          subtopics: extractSyllabusSubtopics(chunk),
          chunkText: chunk,
        };
      });
    }
  }

  return [];
}

/** Pulls concise semicolon/bullet subtopics inside a syllabus module chunk (up to 10). */
function extractSyllabusSubtopics(chunk: string): string[] {
  const results: string[] = [];
  const seen = new Set<string>();

  const pushTopic = (raw: string) => {
    const cleaned = raw
      .replace(/^(?:module|unit|chapter)\s*[-:#]?\s*(?:\d+|IX|IV|VI{0,3}|I{1,3}|X)\s*[:.\-–—]?\s*/i, '')
      .replace(/^[-•*\d.)]+\s*/, '')
      .replace(/\.+$/, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned.length < 4 || cleaned.length > 72) return;
    if (cleaned.split(/\s+/).length > 10) return;
    if (/^(?:hours?|credits?|text\s*book|reference|note|self[\s-]study|rbt|cos?)/i.test(cleaned)) return;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    results.push(cleaned);
  };

  // Semicolon-separated syllabus lists are super common in university syllabi
  const semiParts = chunk.split(/;\s+/);
  if (semiParts.length >= 3) {
    for (const part of semiParts) {
      // Split trailing period clauses only lightly
      const head = part.split(/\n/)[0] ?? part;
      pushTopic(head);
      if (results.length >= 10) return results;
    }
  }

  // Fallback: bullet / short heading lines
  for (const line of chunk.split('\n')) {
    const trimmed = line.trim();
    if (/^[-•*]\s+/.test(trimmed) || (trimmed.length >= 5 && trimmed.length <= 58 && /^[A-Z]/.test(trimmed) && !/[.?!]$/.test(trimmed))) {
      pushTopic(trimmed);
      if (results.length >= 10) break;
    }
  }

  return results;
}

/**
 * Splits long source text into clean, ordered chunks that stay under `maxChunkChars`
 * without breaking mid-module or mid-sentence.
 */
export function splitTextIntoSections(
  text: string,
  maxChunkChars = 14000,
  maxChunks = 6,
): Array<{ label: string; text: string }> {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.length <= maxChunkChars) {
    return [{ label: 'Full Document', text: trimmed }];
  }

  const outline = extractSourceOutline(trimmed);
  const chunks: Array<{ label: string; text: string }> = [];

  if (outline.length >= 2) {
    let bufferText = '';
    let bufferLabels: string[] = [];

    const flush = () => {
      if (bufferText.trim()) {
        chunks.push({
          label:
            bufferLabels.length === 1
              ? bufferLabels[0]
              : `${bufferLabels[0]}–${bufferLabels[bufferLabels.length - 1]}`,
          text: bufferText.trim(),
        });
        bufferText = '';
        bufferLabels = [];
      }
    };

    for (const sec of outline) {
      if (sec.chunkText.length > maxChunkChars) {
        flush();
        // Sub-split a huge single module cleanly on paragraph/sentence boundaries
        const subChunks = splitPlainText(sec.chunkText, maxChunkChars);
        subChunks.forEach((sc, idx) => {
          chunks.push({
            label: subChunks.length > 1 ? `${sec.label} (part ${idx + 1})` : sec.label,
            text: sc,
          });
        });
        continue;
      }

      if (bufferText && bufferText.length + sec.chunkText.length + 2 > maxChunkChars) {
        flush();
      }
      bufferText = bufferText ? `${bufferText}\n\n${sec.chunkText}` : sec.chunkText;
      bufferLabels.push(sec.label);
    }
    flush();

    if (chunks.length > maxChunks) {
      // Merge excess tail chunks proportionally so we stay within Worker subrequest/latency budgets
      const merged: Array<{ label: string; text: string }> = [];
      const groupSize = Math.ceil(chunks.length / maxChunks);
      for (let i = 0; i < chunks.length; i += groupSize) {
        const slice = chunks.slice(i, i + groupSize);
        merged.push({
          label:
            slice.length === 1
              ? slice[0].label
              : `${slice[0].label}–${slice[slice.length - 1].label}`,
          text: slice.map((s) => s.text).join('\n\n'),
        });
      }
      return merged;
    }

    return chunks;
  }

  return splitPlainText(trimmed, maxChunkChars, maxChunks).map((part, idx, arr) => ({
    label: `Part ${idx + 1} of ${arr.length}`,
    text: part,
  }));
}

function splitPlainText(text: string, maxChunkChars: number, maxChunks = 6): string[] {
  const paragraphs = text.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const parts: string[] = [];
  let buf = '';

  const flush = () => {
    if (buf.trim()) {
      parts.push(buf.trim());
      buf = '';
    }
  };

  for (const para of paragraphs) {
    if (para.length > maxChunkChars) {
      flush();
      // Hard sentence split for giant single-line paragraphs
      const sentences = para.split(/(?<=[.!?])\s+/);
      let sBuf = '';
      for (const s of sentences) {
        if (sBuf && sBuf.length + s.length + 1 > maxChunkChars) {
          parts.push(sBuf.trim());
          sBuf = s;
        } else {
          sBuf = sBuf ? `${sBuf} ${s}` : s;
        }
      }
      if (sBuf.trim()) parts.push(sBuf.trim());
      continue;
    }

    if (buf && buf.length + para.length + 2 > maxChunkChars) {
      flush();
    }
    buf = buf ? `${buf}\n\n${para}` : para;
  }
  flush();

  if (parts.length <= maxChunks) return parts;

  // Evenly compress into maxChunks so NO tail portion is ever dropped
  const targetLen = Math.ceil(text.length / maxChunks);
  const balanced: string[] = [];
  for (let i = 0; i < maxChunks; i++) {
    const start = i * targetLen;
    const end = i === maxChunks - 1 ? text.length : (i + 1) * targetLen;
    const slice = text.slice(start, end).trim();
    if (slice) balanced.push(slice);
  }
  return balanced;
}

export function clamp<T>(arr: T[], max: number): T[] {
  return arr.slice(0, max);
}

const EXAM_SIGNAL_REGEX =
  /[=→∝∑∫√≤≥≠≈×÷]|O\([^)]+\)|\b(?:theorem|lemma|law|rule|formula|equation|algorithm|complexity|time complexity|space complexity|defined as|definition|difference between|advantage|disadvantage|deadlock|semaphore|mutex|paging|scheduling|stack|queue|linked list|binary tree|bst|heap|graph|hash|inheritance|polymorphism|interface|abstract|exception|thread|recursion|pointer|constructor|overloading|overriding|class |public |void |struct |#include)\b/i;

const HEADING_SIGNAL_REGEX = /^(?:module|unit|chapter|section)\s*[-:#]?\s*(?:\d+|IX|IV|VI{0,3}|I{1,3}|X)\b/i;

/**
 * Hybrid BM25 + TextRank sentence selector.
 * Ranks high-centrality sentences + rare exam keywords + formulas/code lines
 * so both LLM prompts and local fallback stay razor-sharp without skipping core concepts.
 */
export function rankSentencesBM25TextRank(
  text: string,
  topK = 14,
  queryTerms?: string[],
): string[] {
  const rawUnits = text
    .split(/(?:\n{2,}|(?<=[.!?])\s+(?=[A-Z0-9"'(])|\n(?=[A-Z0-9#•*\-]))/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 22 && !isBoilerplateChunk(s));

  if (rawUnits.length <= topK) return rawUnits;

  // Tokenize each unit for BM25 + TextRank graph construction
  const unitTokens = rawUnits.map((u) => tokenizeKeywords(u));
  const N = rawUnits.length;
  const avgLen = unitTokens.reduce((sum, t) => sum + t.length, 0) / Math.max(1, N) || 1;

  // Document frequency map for BM25 IDF
  const df = new Map<string, number>();
  for (const toks of unitTokens) {
    for (const unique of new Set(toks)) {
      df.set(unique, (df.get(unique) ?? 0) + 1);
    }
  }

  // Pick salient query terms: explicit hints OR top medium-frequency domain terms
  const targetTerms = new Set<string>(
    queryTerms && queryTerms.length > 0
      ? queryTerms.flatMap((q) => tokenizeKeywords(q))
      : Array.from(df.entries())
          .filter(([, count]) => count >= 2 && count <= Math.max(3, Math.ceil(N * 0.55)))
          .sort((a, b) => b[1] - a[1])
          .slice(0, 18)
          .map(([term]) => term),
  );

  // 1. BM25 score per unit
  const k1 = 1.2;
  const b = 0.75;
  const bm25Scores = unitTokens.map((toks) => {
    if (toks.length === 0 || targetTerms.size === 0) return 0;
    const tf = new Map<string, number>();
    for (const t of toks) tf.set(t, (tf.get(t) ?? 0) + 1);
    let score = 0;
    for (const term of targetTerms) {
      const f = tf.get(term) ?? 0;
      if (f === 0) continue;
      const docFreq = df.get(term) ?? 0;
      const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
      const denom = f + k1 * (1 - b + b * (toks.length / avgLen));
      score += idf * ((f * (k1 + 1)) / denom);
    }
    return score;
  });

  // 2. TextRank similarity graph (capped at 90 units for instant Worker execution)
  const trCount = Math.min(N, 90);
  const trScores = new Array<number>(N).fill(1 / Math.max(1, N));
  const simMatrix: number[][] = Array.from({ length: trCount }, () => new Array<number>(trCount).fill(0));
  const outSums = new Array<number>(trCount).fill(0);

  for (let i = 0; i < trCount; i++) {
    const setA = new Set(unitTokens[i]);
    if (setA.size === 0) continue;
    for (let j = i + 1; j < trCount; j++) {
      const setB = new Set(unitTokens[j]);
      if (setB.size === 0) continue;
      let shared = 0;
      for (const tok of setA) if (setB.has(tok)) shared++;
      if (shared === 0) continue;
      const sim = shared / (Math.log(setA.size + 1) + Math.log(setB.size + 1) + 0.01);
      simMatrix[i][j] = sim;
      simMatrix[j][i] = sim;
      outSums[i] += sim;
      outSums[j] += sim;
    }
  }

  const d = 0.85;
  for (let iter = 0; iter < 10; iter++) {
    const next = new Array<number>(trCount).fill((1 - d) / trCount);
    for (let i = 0; i < trCount; i++) {
      let acc = 0;
      for (let j = 0; j < trCount; j++) {
        if (i !== j && outSums[j] > 0 && simMatrix[j][i] > 0) {
          acc += (simMatrix[j][i] / outSums[j]) * trScores[j];
        }
      }
      next[i] += d * acc;
    }
    for (let i = 0; i < trCount; i++) trScores[i] = next[i];
  }

  const maxBm25 = Math.max(...bm25Scores, 0.0001);
  const maxTr = Math.max(...trScores, 0.0001);

  // 3. Combined score + structural signal boost (headings, formulas, code definitions)
  const scored = rawUnits.map((unit, idx) => {
    const normBm25 = bm25Scores[idx] / maxBm25;
    const normTr = idx < trCount ? trScores[idx] / maxTr : 0.35;
    let boost = 0;
    if (HEADING_SIGNAL_REGEX.test(unit)) boost += 0.7;
    if (EXAM_SIGNAL_REGEX.test(unit)) boost += 0.35;
    if (/[{};]/.test(unit) && /\b(class|void|int|public|struct|return|for|while)\b/.test(unit)) boost += 0.3;
    if (/\b\d+\s*[\])%:]|\b[A-Z]{2,5}\b/.test(unit)) boost += 0.08;
    const positionBoost = idx === 0 ? 0.25 : 0;

    return {
      idx,
      unit,
      score: 0.45 * normBm25 + 0.35 * normTr + boost + positionBoost,
    };
  });

  // Preserve original document order so explanations flow logically!
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, topK)
    .sort((a, b) => a.idx - b.idx)
    .map((s) => s.unit);
}

/**
 * Compresses oversized source material using section-balanced BM25 + TextRank
 * instead of truncating the middle/end blindly.
 */
export function compressSourceForLlm(
  text: string,
  maxChars: number,
  outline?: SourceOutlineSection[],
): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;

  const sections = outline && outline.length >= 2 ? outline : extractSourceOutline(trimmed);
  if (sections.length >= 2) {
    const perSecBudget = Math.max(800, Math.floor(maxChars / sections.length));
    const compressed = sections.map((sec) => {
      if (sec.chunkText.length <= perSecBudget) return sec.chunkText;
      const topSentences = rankSentencesBM25TextRank(sec.chunkText, 12, [
        sec.heading,
        ...sec.subtopics,
      ]);
      const joined = topSentences.join('\n');
      return `${sec.label}: ${sec.heading}\n${joined.slice(0, perSecBudget)}`;
    });
    return compressed.join('\n\n').slice(0, maxChars);
  }

  const ranked = rankSentencesBM25TextRank(trimmed, Math.max(18, Math.floor(maxChars / 180)));
  const out = ranked.join('\n\n');
  return out.length >= maxChars * 0.45 ? out.slice(0, maxChars) : trimmed.slice(0, maxChars);
}

export interface TimestampedSegment {
  timestampRange: string;
  startSeconds: number;
  text: string;
}

function fmtSeconds(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  return hrs > 0
    ? `${hrs}:${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`
    : `${mins}:${String(rem).padStart(2, '0')}`;
}

/**
 * TextTiling-inspired YouTube transcript segmenter:
 * Splits timestamp-tagged caption lines `[mm:ss] text` at natural topic shifts
 * so every generated note card links to its exact `mm:ss → mm:ss` span!
 */
export function segmentTranscriptByTopicShift(
  entries: Array<{ startSec: number; text: string }>,
  targetSegments = 8,
): TimestampedSegment[] {
  if (entries.length === 0) return [];
  if (entries.length <= 4) {
    const start = entries[0].startSec;
    const end = entries[entries.length - 1].startSec + 30;
    return [
      {
        timestampRange: `${fmtSeconds(start)} → ${fmtSeconds(end)}`,
        startSeconds: start,
        text: entries.map((e) => e.text).join(' ').trim(),
      },
    ];
  }

  // Group into ~35-second windows
  const windows: Array<{ startSec: number; endSec: number; text: string; tokens: Set<string> }> = [];
  let bufStart = entries[0].startSec;
  let bufTexts: string[] = [];

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    bufTexts.push(e.text);
    const isLast = i === entries.length - 1;
    const elapsed = e.startSec - bufStart;
    if (isLast || elapsed >= 35) {
      const text = bufTexts.join(' ').replace(/\s+/g, ' ').trim();
      if (text) {
        windows.push({
          startSec: bufStart,
          endSec: isLast ? e.startSec + 15 : entries[i + 1].startSec,
          text,
          tokens: new Set(tokenizeKeywords(text)),
        });
      }
      if (!isLast) {
        bufStart = entries[i + 1].startSec;
        bufTexts = [];
      }
    }
  }

  if (windows.length <= targetSegments) {
    return windows.map((w) => ({
      timestampRange: `${fmtSeconds(w.startSec)} → ${fmtSeconds(w.endSec)}`,
      startSeconds: w.startSec,
      text: w.text,
    }));
  }

  // Compute lexical similarity between adjacent windows to locate topic shifts
  const boundaries: Array<{ idx: number; sim: number }> = [];
  for (let i = 1; i < windows.length; i++) {
    const prev = windows[i - 1].tokens;
    const curr = windows[i].tokens;
    let shared = 0;
    for (const tok of prev) if (curr.has(tok)) shared++;
    const union = prev.size + curr.size - shared;
    const sim = union > 0 ? shared / union : 0;
    boundaries.push({ idx: i, sim });
  }

  // Pick the lowest-similarity boundaries (spaced apart cleanly)
  const chosen = new Set<number>();
  const minGap = Math.max(1, Math.floor(windows.length / (targetSegments * 1.4)));
  for (const cand of [...boundaries].sort((a, b) => a.sim - b.sim)) {
    if (chosen.size >= targetSegments - 1) break;
    const tooClose = Array.from(chosen).some((c) => Math.abs(c - cand.idx) < minGap);
    if (!tooClose) chosen.add(cand.idx);
  }

  const cuts = [0, ...Array.from(chosen).sort((a, b) => a - b), windows.length];
  const segments: TimestampedSegment[] = [];
  for (let i = 0; i < cuts.length - 1; i++) {
    const slice = windows.slice(cuts[i], cuts[i + 1]);
    if (slice.length === 0) continue;
    segments.push({
      timestampRange: `${fmtSeconds(slice[0].startSec)} → ${fmtSeconds(slice[slice.length - 1].endSec)}`,
      startSeconds: slice[0].startSec,
      text: slice.map((s) => s.text).join(' ').trim(),
    });
  }
  return segments;
}
