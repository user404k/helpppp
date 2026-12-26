import JSZip from 'jszip';

export interface ParsedPresentationResult {
  html: string;
  text: string;
  slideCount: number;
  isLegacyBinary: boolean;
  warnings: string[];
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getElementsByLocalName(root: Document | Element, localName: string): Element[] {
  const out: Element[] = [];
  const all = root.getElementsByTagName('*');
  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    if (el.localName === localName) {
      out.push(el);
    }
  }
  return out;
}

function getFirstByLocalName(root: Document | Element, localName: string): Element | null {
  const all = root.getElementsByTagName('*');
  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    if (el.localName === localName) {
      return el;
    }
  }
  return null;
}

function extractParagraphsFromElement(el: Element): Array<{ text: string; level: number }> {
  const paragraphs = getElementsByLocalName(el, 'p');
  const lines: Array<{ text: string; level: number }> = [];

  for (const p of paragraphs) {
    // Skip nested paragraphs inside another shape just in case
    const runs = getElementsByLocalName(p, 't');
    const pieces: string[] = [];
    for (const r of runs) {
      if (r.textContent) pieces.push(r.textContent);
    }
    const text = pieces.join('').replace(/\s+/g, ' ').trim();
    if (!text) continue;

    const pPr = getFirstByLocalName(p, 'pPr');
    const lvlAttr = pPr?.getAttribute('lvl');
    const level = lvlAttr ? Math.min(4, Math.max(0, Number.parseInt(lvlAttr, 10) || 0)) : 0;
    lines.push({ text, level });
  }

  return lines;
}

function getPlaceholderType(sp: Element): string {
  const ph = getFirstByLocalName(sp, 'ph');
  return ph?.getAttribute('type')?.toLowerCase() ?? '';
}

function parseSlideXml(xml: string): {
  title: string;
  body: Array<{ text: string; level: number }>;
  tables: string[][][];
} {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xml, 'application/xml');
  const hasParseError = Boolean(doc.getElementsByTagName('parsererror').length);
  if (hasParseError) {
    return { title: '', body: [], tables: [] };
  }

  let title = '';
  const body: Array<{ text: string; level: number }> = [];
  const tables: string[][][] = [];

  const spTree = getFirstByLocalName(doc, 'spTree');
  const container = spTree ?? doc.documentElement;
  if (!container) return { title, body, tables };

  // Walk shapes and graphic frames in document order
  const processNode = (node: Element) => {
    const ln = node.localName;
    if (ln === 'sp') {
      const phType = getPlaceholderType(node);
      // Skip slide number / footer / date placeholders that clutter revision notes
      if (phType === 'sldnum' || phType === 'dt' || phType === 'ftr') return;

      const paras = extractParagraphsFromElement(node);
      if (paras.length === 0) return;

      if (!title && (phType === 'title' || phType === 'ctrtitle')) {
        title = paras.map((p) => p.text).join(' ').trim();
        return;
      }
      body.push(...paras);
      return;
    }

    if (ln === 'grpSp') {
      for (let i = 0; i < node.children.length; i++) {
        processNode(node.children[i]);
      }
      return;
    }

    if (ln === 'graphicFrame') {
      const tbls = getElementsByLocalName(node, 'tbl');
      for (const tbl of tbls) {
        const rows: string[][] = [];
        for (let r = 0; r < tbl.children.length; r++) {
          const rowEl = tbl.children[r];
          if (rowEl.localName !== 'tr') continue;
          const cells: string[] = [];
          for (let c = 0; c < rowEl.children.length; c++) {
            const cellEl = rowEl.children[c];
            if (cellEl.localName !== 'tc') continue;
            const paras = extractParagraphsFromElement(cellEl);
            cells.push(paras.map((p) => p.text).join(' ').trim());
          }
          if (cells.some((c) => c.length > 0)) {
            rows.push(cells);
          }
        }
        if (rows.length > 0) tables.push(rows);
      }
    }
  };

  for (let i = 0; i < container.children.length; i++) {
    processNode(container.children[i]);
  }

  // Fallback: if no explicit title placeholder, treat first short line as slide title
  if (!title && body.length > 0 && body[0].text.length <= 95 && body[0].level === 0) {
    title = body.shift()!.text;
  }

  return { title, body, tables };
}

function parseNotesXml(xml: string): string {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xml, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) return '';

  const shapes = getElementsByLocalName(doc, 'sp');
  const lines: string[] = [];
  for (const sp of shapes) {
    const phType = getPlaceholderType(sp);
    if (phType === 'sldimg' || phType === 'sldnum' || phType === 'hdr' || phType === 'ftr' || phType === 'dt') {
      continue;
    }
    const paras = extractParagraphsFromElement(sp);
    for (const p of paras) {
      if (p.text && !/^\d+$/.test(p.text)) {
        lines.push(p.text);
      }
    }
  }
  return lines.join('\n').trim();
}

function renderSlideHtml(slide: {
  number: number;
  title: string;
  body: Array<{ text: string; level: number }>;
  tables: string[][][];
  notes?: string;
}): string {
  const label = `Slide ${String(slide.number).padStart(2, '0')}`;
  const heading = slide.title ? `<h2>${escapeHtml(slide.title)}</h2>` : '';

  const bodyHtml =
    slide.body.length > 0
      ? `<ul>${slide.body
          .map((item) => {
            const cls = item.level > 0 ? ` style="margin-left:${item.level * 1.1}rem"` : '';
            return `<li${cls}>${escapeHtml(item.text)}</li>`;
          })
          .join('')}</ul>`
      : '';

  const tablesHtml = slide.tables
    .map((rows) => {
      const [head, ...rest] = rows;
      if (!head) return '';
      const thead = `<thead><tr>${head.map((cell) => `<th>${escapeHtml(cell)}</th>`).join('')}</tr></thead>`;
      const tbody =
        rest.length > 0
          ? `<tbody>${rest
              .map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`)
              .join('')}</tbody>`
          : '';
      return `<table>${thead}${tbody}</table>`;
    })
    .join('');

  const notesHtml = slide.notes
    ? `<div class="slide-notes"><span class="slide-notes-label">Speaker notes</span><p>${escapeHtml(slide.notes)}</p></div>`
    : '';

  return `<section class="slide-card"><div class="slide-meta">${label}</div>${heading}${bodyHtml}${tablesHtml}${notesHtml}</section>`;
}

function buildSlidesOutput(
  slides: Array<{
    number: number;
    title: string;
    body: Array<{ text: string; level: number }>;
    tables: string[][][];
    notes?: string;
  }>,
  isLegacyBinary: boolean,
  warnings: string[],
): ParsedPresentationResult {
  const html = slides.map(renderSlideHtml).join('\n');
  const textParts: string[] = [];

  for (const s of slides) {
    const lines: string[] = [];
    lines.push(s.title ? `Slide ${s.number}: ${s.title}` : `Slide ${s.number}`);
    for (const b of s.body) {
      lines.push(`${'  '.repeat(b.level)}- ${b.text}`);
    }
    for (const tbl of s.tables) {
      for (const row of tbl) {
        lines.push(row.join(' | '));
      }
    }
    if (s.notes) {
      lines.push(`Speaker notes: ${s.notes}`);
    }
    textParts.push(lines.join('\n'));
  }

  return {
    html,
    text: textParts.join('\n\n').trim(),
    slideCount: slides.length,
    isLegacyBinary,
    warnings,
  };
}

/** Parses a modern .pptx file directly in the browser (titles, bullets, tables, speaker notes). */
export async function parsePptxFile(file: File): Promise<ParsedPresentationResult> {
  const buffer = await file.arrayBuffer();
  const zip = await JSZip.loadAsync(buffer);

  const slideEntries = Object.keys(zip.files)
    .map((path) => {
      const m = path.match(/^ppt\/slides\/slide(\d+)\.xml$/i);
      return m ? { path, num: Number.parseInt(m[1], 10) } : null;
    })
    .filter((entry): entry is { path: string; num: number } => Boolean(entry))
    .sort((a, b) => a.num - b.num);

  if (slideEntries.length === 0) {
    throw new Error('No slides found inside this PowerPoint (.pptx) file.');
  }

  const slides: Array<{
    number: number;
    title: string;
    body: Array<{ text: string; level: number }>;
    tables: string[][][];
    notes?: string;
  }> = [];

  for (const entry of slideEntries) {
    const slideXml = await zip.files[entry.path].async('string');
    const parsed = parseSlideXml(slideXml);

    let notes = '';
    // Match speaker notes via slide relationships if present, fallback to notesSlideN.xml
    const relsPath = `ppt/slides/_rels/slide${entry.num}.xml.rels`;
    let notesPath = '';
    if (zip.files[relsPath]) {
      const relsXml = await zip.files[relsPath].async('string');
      const targetMatch = relsXml.match(/Target="(?:\.\.\/)?notesSlides\/(notesSlide\d+\.xml)"/i);
      if (targetMatch?.[1]) {
        notesPath = `ppt/notesSlides/${targetMatch[1]}`;
      }
    }
    if (!notesPath && zip.files[`ppt/notesSlides/notesSlide${entry.num}.xml`]) {
      notesPath = `ppt/notesSlides/notesSlide${entry.num}.xml`;
    }
    if (notesPath && zip.files[notesPath]) {
      const notesXml = await zip.files[notesPath].async('string');
      notes = parseNotesXml(notesXml);
    }

    if (parsed.title || parsed.body.length > 0 || parsed.tables.length > 0 || notes) {
      slides.push({
        number: slides.length + 1,
        title: parsed.title,
        body: parsed.body,
        tables: parsed.tables,
        notes: notes || undefined,
      });
    }
  }

  if (slides.length === 0) {
    throw new Error('This presentation contains no readable text (slides may be images only).');
  }

  return buildSlidesOutput(slides, false, []);
}

// ---------------------------------------------------------------------------
// Legacy binary .ppt (OLE2 Compound File Binary Format) best-effort extractor
// ---------------------------------------------------------------------------

const PPT_BOILERPLATE_REGEX =
  /^(?:click to edit master|second level|third level|fourth level|fifth level|click to add (?:title|subtitle|text|notes)|header area|footer area|date area|number area|\*+)$/i;

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

function readInt32LE(bytes: Uint8Array, offset: number): number {
  return (
    bytes[offset] |
    (bytes[offset + 1] << 8) |
    (bytes[offset + 2] << 16) |
    (bytes[offset + 3] << 24)
  );
}

/**
 * Extracts a named stream (e.g. "PowerPoint Document") from an OLE2 Compound File Binary (.ppt).
 * Returns null if the buffer is not valid CFBF or the stream cannot be reconstructed.
 */
function extractOleStream(bytes: Uint8Array, targetName: string): Uint8Array | null {
  if (bytes.length < 512) return null;
  // Verify OLE2 magic header D0 CF 11 E0 A1 B1 1A E1
  const magic = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
  for (let i = 0; i < magic.length; i++) {
    if (bytes[i] !== magic[i]) return null;
  }

  const sectorShift = readUint16LE(bytes, 30);
  if (sectorShift !== 9 && sectorShift !== 12) return null;
  const sectorSize = 1 << sectorShift;
  const numFatSectors = readUint32LE(bytes, 44);
  const firstDirSector = readUint32LE(bytes, 48);
  const firstDifatSector = readUint32LE(bytes, 68);
  const numDifatSectors = readUint32LE(bytes, 72);

  const sectorOffset = (secId: number): number => 512 + secId * sectorSize;
  const END_OF_CHAIN = 0xfffffffe;
  const FREE_SECT = 0xffffffff;

  // Build DIFAT -> list of FAT sector IDs
  const fatSectorIds: number[] = [];
  for (let i = 0; i < 109 && fatSectorIds.length < numFatSectors; i++) {
    const sid = readUint32LE(bytes, 76 + i * 4);
    if (sid !== FREE_SECT && sid !== END_OF_CHAIN) fatSectorIds.push(sid);
  }
  let difatSec = firstDifatSector;
  let difatHops = 0;
  while (
    difatSec !== END_OF_CHAIN &&
    difatSec !== FREE_SECT &&
    fatSectorIds.length < numFatSectors &&
    difatHops < numDifatSectors + 4
  ) {
    const off = sectorOffset(difatSec);
    if (off + sectorSize > bytes.length) break;
    const entries = sectorSize / 4 - 1;
    for (let i = 0; i < entries && fatSectorIds.length < numFatSectors; i++) {
      const sid = readUint32LE(bytes, off + i * 4);
      if (sid !== FREE_SECT && sid !== END_OF_CHAIN) fatSectorIds.push(sid);
    }
    difatSec = readUint32LE(bytes, off + entries * 4);
    difatHops++;
  }

  // Build FAT table
  const fat: number[] = [];
  for (const sid of fatSectorIds) {
    const off = sectorOffset(sid);
    if (off + sectorSize > bytes.length) break;
    for (let i = 0; i < sectorSize; i += 4) {
      fat.push(readUint32LE(bytes, off + i));
    }
  }

  const readChain = (startSec: number, expectedSize?: number): Uint8Array => {
    const chunks: Uint8Array[] = [];
    const visited = new Set<number>();
    let sec = startSec;
    let total = 0;
    while (sec !== END_OF_CHAIN && sec !== FREE_SECT && !visited.has(sec)) {
      if (expectedSize !== undefined && total >= expectedSize) break;
      visited.add(sec);
      const off = sectorOffset(sec);
      if (off + sectorSize > bytes.length) break;
      const chunk = bytes.subarray(off, off + sectorSize);
      chunks.push(chunk);
      total += chunk.length;
      if (sec >= fat.length) break;
      sec = fat[sec];
    }
    const finalLen = expectedSize !== undefined ? Math.min(total, expectedSize) : total;
    const out = new Uint8Array(finalLen);
    let pos = 0;
    for (const chunk of chunks) {
      const take = Math.min(chunk.length, finalLen - pos);
      if (take <= 0) break;
      out.set(chunk.subarray(0, take), pos);
      pos += take;
    }
    return out;
  };

  // Read directory stream and locate target stream name
  const dirBytes = readChain(firstDirSector);
  const decoder = new TextDecoder('utf-16le');
  for (let off = 0; off + 128 <= dirBytes.length; off += 128) {
    const nameLen = readUint16LE(dirBytes, off + 64);
    if (nameLen < 2 || nameLen > 64) continue;
    const name = decoder.decode(dirBytes.subarray(off, off + nameLen - 2));
    const objType = dirBytes[off + 66];
    if (objType !== 2) continue; // 2 = stream
    if (name.toLowerCase() === targetName.toLowerCase()) {
      const startSec = readUint32LE(dirBytes, off + 116);
      const streamSize = readInt32LE(dirBytes, off + 120);
      if (streamSize <= 0 || streamSize > 80 * 1024 * 1024) return null;
      return readChain(startSec, streamSize);
    }
  }
  return null;
}

function isReadableText(str: string): boolean {
  const cleaned = str.trim();
  if (cleaned.length < 2) return false;
  let printable = 0;
  for (let i = 0; i < cleaned.length; i++) {
    const c = cleaned.charCodeAt(i);
    if (
      (c >= 32 && c <= 126) ||
      c === 9 ||
      c === 10 ||
      c === 13 ||
      (c >= 0xa0 && c <= 0x024f) ||
      c === 0x2013 ||
      c === 0x2014 ||
      c === 0x2018 ||
      c === 0x2019 ||
      c === 0x201c ||
      c === 0x201d ||
      c === 0x2022 ||
      c === 0x00b7
    ) {
      printable++;
    }
  }
  return printable / cleaned.length >= 0.85 && /[a-zA-Z0-9]/.test(cleaned);
}

function cleanBinaryText(raw: string): string[] {
  return raw
    .replace(/\u000b/g, '\n')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[\u0000-\u0008\u000e-\u001f\ufffd]+/g, ' ').replace(/\s+/g, ' ').trim())
    .filter((line) => line.length >= 2 && isReadableText(line) && !PPT_BOILERPLATE_REGEX.test(line));
}

function extractPptAtomsFromStream(stream: Uint8Array): string[][] {
  const utf16 = new TextDecoder('utf-16le');
  const latin1 = new TextDecoder('windows-1252');
  const slideBuckets: string[][] = [];
  let current: string[] = [];

  const flushBucket = () => {
    if (current.length > 0) {
      slideBuckets.push(current);
      current = [];
    }
  };

  let offset = 0;
  while (offset + 8 <= stream.length) {
    const recVerAndInst = readUint16LE(stream, offset);
    const recVer = recVerAndInst & 0x0f;
    const recType = readUint16LE(stream, offset + 2);
    const recLen = readUint32LE(stream, offset + 4);
    const payloadStart = offset + 8;

    // Container records (recVer === 0x0f): step inside children
    if (recVer === 0x0f) {
      // RT_Slide (0x03EE) starts a new slide container
      if (recType === 0x03ee) {
        flushBucket();
      }
      offset = payloadStart;
      continue;
    }

    if (payloadStart + recLen > stream.length) {
      offset += 1;
      continue;
    }

    if (recType === 0x0fa0 && recLen >= 2 && recLen % 2 === 0 && recLen <= 200_000) {
      // RT_TextCharsAtom (UTF-16LE)
      const lines = cleanBinaryText(utf16.decode(stream.subarray(payloadStart, payloadStart + recLen)));
      current.push(...lines);
    } else if (recType === 0x0fa8 && recLen >= 1 && recLen <= 200_000) {
      // RT_TextBytesAtom (Latin-1 / Windows-1252)
      const lines = cleanBinaryText(latin1.decode(stream.subarray(payloadStart, payloadStart + recLen)));
      current.push(...lines);
    }

    offset = payloadStart + recLen;
  }

  flushBucket();
  return slideBuckets;
}

/**
 * Best-effort browser extractor for legacy binary PowerPoint (.ppt) files.
 * If a .pptx zip happens to be renamed to .ppt, routes directly to parsePptxFile.
 */
export async function parseLegacyPptFile(file: File): Promise<ParsedPresentationResult> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);

  // Guard: some users rename a modern .pptx ZIP file to .ppt
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    return parsePptxFile(file);
  }

  const pptStream = extractOleStream(bytes, 'PowerPoint Document');
  let buckets = pptStream ? extractPptAtomsFromStream(pptStream) : [];

  // Fallback: scan full buffer if stream header differed slightly
  if (buckets.length === 0) {
    const raw = extractPptAtomsFromStream(bytes);
    buckets = raw;
  }

  // Deduplicate exact repeated noise lines across buckets while keeping slide order
  const slides: Array<{
    number: number;
    title: string;
    body: Array<{ text: string; level: number }>;
    tables: string[][][];
  }> = [];

  for (const lines of buckets) {
    const unique: string[] = [];
    const localSeen = new Set<string>();
    for (const line of lines) {
      const key = line.toLowerCase();
      if (localSeen.has(key)) continue;
      localSeen.add(key);
      unique.push(line);
    }
    if (unique.length === 0) continue;

    // Skip tiny leftover font/theme strings
    if (unique.length === 1 && unique[0].length < 8) continue;

    const firstIsTitle = unique[0].length <= 95;
    const title = firstIsTitle ? unique[0] : '';
    const bodyLines = firstIsTitle ? unique.slice(1) : unique;

    slides.push({
      number: slides.length + 1,
      title,
      body: bodyLines.map((text) => ({ text, level: 0 })),
      tables: [],
    });
  }

  if (slides.length === 0) {
    throw new Error(
      'Could not recover text from this legacy .ppt file. Please open it in PowerPoint or Google Slides and save/download as .pptx.',
    );
  }

  return buildSlidesOutput(slides, true, [
    'Recovered text from legacy .ppt binary format. For exact slide visuals and images, save as .pptx or upload to Google Slides.',
  ]);
}

/** Unified parser for both .pptx and legacy .ppt files. */
export async function parsePresentationFile(file: File): Promise<ParsedPresentationResult> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.ppt') && !lower.endsWith('.pptx')) {
    return parseLegacyPptFile(file);
  }
  return parsePptxFile(file);
}
