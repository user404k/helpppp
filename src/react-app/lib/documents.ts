import mammoth from 'mammoth';
import html2canvas from 'html2canvas';
import { jsPDF } from 'jspdf';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

/**
 * Polyfill ReadableStream async iteration for older iPad/iPhone Safari (iPadOS < 17.4).
 * pdfjs-dist v5 calls `for await (const chunk of readableStream)` inside `getTextContent()`,
 * which throws `TypeError: undefined is not a function (near '...i of e...')` on WebKit
 * builds where `ReadableStream.prototype[Symbol.asyncIterator]` is undefined.
 */
function ensureReadableStreamAsyncIterator(): void {
  if (typeof ReadableStream === 'undefined') return;
  const proto = ReadableStream.prototype as ReadableStream<unknown> & {
    [Symbol.asyncIterator]?: () => AsyncGenerator<unknown, void, unknown>;
    values?: () => AsyncGenerator<unknown, void, unknown>;
  };
  if (typeof proto[Symbol.asyncIterator] === 'function') return;

  proto[Symbol.asyncIterator] = async function* (this: ReadableStream<unknown>) {
    const reader = this.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) return;
        yield value;
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // Ignore if stream was already released/errored
      }
    }
  };
}

interface PdfTextToken {
  str?: string;
  transform?: number[];
  hasEOL?: boolean;
  width?: number;
  fontName?: string;
}

interface PdfLine {
  text: string;
  x: number;
  y: number;
  fontSize: number;
  isMono: boolean;
  isBold: boolean;
  isCodeLike: boolean;
}

const MONO_FONT_REGEX = /mono|courier|consolas|menlo|fira\s*code|jetbrains|source\s*code|inconsolata|lucida\s*console/i;
const CODE_LINE_REGEX =
  /^\s*(?:public|private|protected|class|interface|extends|implements|static|void|int|float|double|char|boolean|String|return|if\s*\(|else\b|for\s*\(|while\s*\(|switch\s*\(|case\b|try\s*\{|catch\s*\(|finally\s*\{|#include|struct\s+\w+|typedef\b|\}\s*(?:else|catch|finally|while)?\s*$|.*[{};]\s*$)/;

/** Read PDF page text content using a universal reader.read() loop safe on all iOS/iPadOS versions. */
async function readPageTextItems(
  page: Awaited<ReturnType<Awaited<ReturnType<typeof pdfjsLib.getDocument>['promise']>['getPage']>>,
): Promise<{ items: PdfTextToken[]; styles: Record<string, { fontFamily?: string }> }> {
  const stream = page.streamTextContent();
  if (stream && typeof stream.getReader === 'function') {
    const reader = stream.getReader();
    const allItems: PdfTextToken[] = [];
    const allStyles: Record<string, { fontFamily?: string }> = {};
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && Array.isArray(value.items)) {
          allItems.push(...(value.items as PdfTextToken[]));
        }
        if (value && value.styles && typeof value.styles === 'object') {
          Object.assign(allStyles, value.styles as Record<string, { fontFamily?: string }>);
        }
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // ignore
      }
    }
    return { items: allItems, styles: allStyles };
  }

  ensureReadableStreamAsyncIterator();
  const content = await page.getTextContent();
  return {
    items: (content.items ?? []) as PdfTextToken[],
    styles: (content.styles ?? {}) as Record<string, { fontFamily?: string }>,
  };
}

function getMedian(values: number[]): number {
  if (values.length === 0) return 10;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function flushPdfLine(
  parts: Array<{ str: string; x: number; w: number; fontSize: number; isMono: boolean; isBold: boolean }>,
  minPageX: number,
): PdfLine | null {
  if (parts.length === 0) return null;
  parts.sort((a, b) => a.x - b.x);
  const first = parts[0];
  let out = '';
  let prevEndX = first.x;
  let monoChars = 0;
  let totalChars = 0;
  let boldChars = 0;
  let maxFont = first.fontSize;

  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const gap = p.x - prevEndX;
    if (i > 0 && gap > Math.max(1.8, p.fontSize * 0.22) && !out.endsWith(' ') && !p.str.startsWith(' ')) {
      out += gap > p.fontSize * 2.2 ? '  ' : ' ';
    }
    out += p.str;
    prevEndX = p.x + Math.max(p.w, p.str.length * p.fontSize * 0.35);
    const len = p.str.trim().length;
    totalChars += len;
    if (p.isMono) monoChars += len;
    if (p.isBold) boldChars += len;
    if (p.fontSize > maxFont) maxFont = p.fontSize;
  }

  const trimmed = out.trim();
  if (!trimmed) return null;

  const isMono = totalChars > 0 && monoChars / totalChars >= 0.55;
  const isBold = totalChars > 0 && boldChars / totalChars >= 0.6;
  const isCodeLike = isMono || CODE_LINE_REGEX.test(trimmed);

  // Preserve visual indentation on code lines (up to 8 spaces)
  const indentSpaces = isCodeLike
    ? Math.min(8, Math.max(0, Math.round((first.x - minPageX) / Math.max(3.8, maxFont * 0.55))))
    : 0;
  const text = `${' '.repeat(indentSpaces)}${isCodeLike ? trimmed : trimmed.replace(/\s{3,}/g, '  ')}`;

  return {
    text,
    x: first.x,
    y: 0,
    fontSize: maxFont,
    isMono,
    isBold,
    isCodeLike,
  };
}

/**
 * Reconstructs clean reading order for a single PDF page:
 * - Detects 2-column layouts and reads Left column top-to-bottom BEFORE Right column
 * - Preserves headings via font-size / bold detection
 * - Preserves monospace/code indentation for Java, C, and Data Structures PDFs
 */
function reconstructPageLines(
  items: PdfTextToken[],
  styles: Record<string, { fontFamily?: string }>,
  pageWidth: number,
): PdfLine[] {
  const positioned: Array<{
    str: string;
    x: number;
    y: number;
    w: number;
    fontSize: number;
    isMono: boolean;
    isBold: boolean;
  }> = [];

  for (const item of items) {
    if (!item || typeof item.str !== 'string' || !item.str.trim()) continue;
    const t = Array.isArray(item.transform) ? item.transform : [10, 0, 0, 10, 0, 0];
    const fontSize = Math.max(
      4,
      Math.hypot(typeof t[0] === 'number' ? t[0] : 0, typeof t[1] === 'number' ? t[1] : 0) ||
        Math.abs(typeof t[3] === 'number' ? t[3] : 10),
    );
    const x = typeof t[4] === 'number' ? t[4] : 0;
    const y = typeof t[5] === 'number' ? t[5] : 0;
    const w = typeof item.width === 'number' ? item.width : 0;
    const rawFont = item.fontName || '';
    const family = styles[rawFont]?.fontFamily || '';
    const fontTag = `${rawFont} ${family}`;
    const isMono = MONO_FONT_REGEX.test(fontTag);
    const isBold = /bold|black|heavy|semibold|demi|medi/i.test(fontTag);
    positioned.push({ str: item.str, x, y, w, fontSize, isMono, isBold });
  }

  if (positioned.length === 0) return [];

  const minPageX = Math.min(...positioned.map((p) => p.x));
  const midX = pageWidth > 0 ? pageWidth * 0.5 : (minPageX + Math.max(...positioned.map((p) => p.x + p.w))) * 0.5;

  // Detect true 2-column pages (skip for wide tables or code pages)
  const leftTokens = positioned.filter((p) => p.x + p.w < midX - 8);
  const rightTokens = positioned.filter((p) => p.x > midX + 8);
  const isTwoColumn =
    leftTokens.length >= 18 &&
    rightTokens.length >= 18 &&
    leftTokens.length + rightTokens.length >= positioned.length * 0.72 &&
    positioned.filter((p) => p.isMono).length < positioned.length * 0.35;

  const groupIntoLines = (
    tokens: typeof positioned,
  ): PdfLine[] => {
    // Sort top-to-bottom (higher Y first in PDF space), then left-to-right
    const sorted = [...tokens].sort((a, b) => (Math.abs(b.y - a.y) > 3.2 ? b.y - a.y : a.x - b.x));
    const lines: PdfLine[] = [];
    let currentY: number | null = null;
    let bucket: typeof positioned = [];
    const baseMinX = tokens.length > 0 ? Math.min(...tokens.map((t) => t.x)) : minPageX;

    for (const tok of sorted) {
      if (currentY !== null && Math.abs(tok.y - currentY) > Math.max(3.2, tok.fontSize * 0.38)) {
        const line = flushPdfLine(bucket, baseMinX);
        if (line) {
          line.y = currentY;
          lines.push(line);
        }
        bucket = [tok];
        currentY = tok.y;
      } else {
        bucket.push(tok);
        if (currentY === null) currentY = tok.y;
      }
    }

    const tail = flushPdfLine(bucket, baseMinX);
    if (tail) {
      tail.y = currentY ?? 0;
      lines.push(tail);
    }
    return lines;
  };

  if (isTwoColumn) {
    // Keep full-width header/title lines above the columns at the top
    const topBanner = positioned.filter(
      (p) => p.x <= midX - 8 && p.x + p.w >= midX + 8,
    );
    const minBannerY = topBanner.length > 0 ? Math.min(...topBanner.map((t) => t.y)) : Infinity;
    const headers = positioned.filter((p) => p.y >= minBannerY - 2);
    const leftBody = leftTokens.filter((p) => p.y < minBannerY - 2);
    const rightBody = rightTokens.filter((p) => p.y < minBannerY - 2);
    return [...groupIntoLines(headers), ...groupIntoLines(leftBody), ...groupIntoLines(rightBody)];
  }

  return groupIntoLines(positioned);
}

export { parsePresentationFile, parsePptxFile, parseLegacyPptFile, type ParsedPresentationResult } from './presentations';

export interface ParsedDocxResult {
  html: string;
  text: string;
  warnings: string[];
}

export interface ParsedPdfResult {
  text: string;
  pageCount: number;
  detectedModules: string[];
}

export function detectModulesFromText(text: string): string[] {
  const regex =
    /(?:^|\n|\s{2,})\s*((?:module|unit|chapter)\s*[-:#]?\s*(?:\d+|IV|VI{0,3}|I{1,3}|IX|X)\b[^\n]{0,60})/gi;
  const seen = new Set<string>();
  const found: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = regex.exec(text)) !== null) {
    const label = m[1].replace(/\s+/g, ' ').trim();
    const key = label.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 18);
    if (seen.has(key)) continue;
    seen.add(key);
    found.push(label);
    if (found.length >= 16) break;
  }
  return found;
}

/** Converts a .docx file into clean semantic HTML + plain text in the browser. */
export async function parseDocxFile(file: File): Promise<ParsedDocxResult> {
  const arrayBuffer = await file.arrayBuffer();
  const [htmlRes, textRes] = await Promise.all([
    mammoth.convertToHtml({ arrayBuffer }),
    mammoth.extractRawText({ arrayBuffer }),
  ]);

  return {
    html: htmlRes.value,
    text: textRes.value.trim(),
    warnings: htmlRes.messages.map((m) => m.message).slice(0, 5),
  };
}

/**
 * Structure-aware PDF extraction:
 * - Safe on older iPad/iPhone Safari (no ReadableStream `for await`)
 * - Reconstructs 2-column reading order cleanly
 * - Inserts clear spacing around font-size / bold headings so outlines & topics are accurate
 * - Preserves indentation and line breaks for Java/C/DS code blocks
 */
export async function parsePdfFile(file: File): Promise<ParsedPdfResult> {
  ensureReadableStreamAsyncIterator();
  const arrayBuffer = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer });
  const pdf = await loadingTask.promise;

  const pageLinesList: PdfLine[][] = [];
  const bodyFontSamples: number[] = [];

  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const viewport = page.getViewport({ scale: 1 });
    const { items, styles } = await readPageTextItems(page);
    const lines = reconstructPageLines(items, styles, viewport.width);
    pageLinesList.push(lines);

    for (const ln of lines) {
      if (ln.text.length >= 25 && !ln.isCodeLike) {
        bodyFontSamples.push(ln.fontSize);
      }
    }
  }

  const medianFont = getMedian(bodyFontSamples);
  const pages: string[] = [];

  for (const lines of pageLinesList) {
    if (lines.length === 0) continue;
    const out: string[] = [];
    let inCodeBlock = false;

    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      const trimmed = ln.text.trim();
      if (!trimmed) continue;

      const isHeading =
        !ln.isCodeLike &&
        trimmed.length <= 105 &&
        (ln.fontSize >= medianFont * 1.18 || (ln.isBold && trimmed.length <= 72 && !/[.!?]$/.test(trimmed)));

      if (ln.isCodeLike) {
        if (!inCodeBlock && out.length > 0 && out[out.length - 1] !== '') {
          out.push('');
        }
        inCodeBlock = true;
        out.push(ln.text);
        continue;
      }

      if (inCodeBlock) {
        out.push('');
        inCodeBlock = false;
      }

      if (isHeading && out.length > 0 && out[out.length - 1] !== '') {
        out.push('');
      }
      out.push(trimmed);
      if (isHeading) {
        out.push('');
      }
    }

    const pageText = out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    if (pageText) {
      pages.push(pageText);
    }
  }

  const fullText = pages.join('\n\n').trim();
  return {
    text: fullText,
    pageCount: pdf.numPages,
    detectedModules: detectModulesFromText(fullText),
  };
}

/**
 * Generates a crisp multi-page A4 downloadable PDF directly from a DOM element.
 * Ensures light, clean colors for printing regardless of dark mode.
 */
export async function downloadElementAsPdf(
  element: HTMLElement,
  fileName: string,
  options?: { compactMarginMm?: number; scale?: number },
): Promise<void> {
  const margin = options?.compactMarginMm ?? 10;
  const requestedScale = options?.scale ?? 2;
  const captureWidth = Math.max(element.scrollWidth, 820);
  const captureHeight = Math.max(element.scrollHeight, 600);
  // Prevent hitting iOS Safari's ~16.7M pixel canvas limit on tall study sheets
  const maxSafePixels = 14_000_000;
  const scale = Math.min(
    requestedScale,
    Math.max(0.5, Math.sqrt(maxSafePixels / (captureWidth * captureHeight))),
  );

  // Assign a temporary marker so onclone can find the exact target element reliably
  const markerId = `pdf-export-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  element.setAttribute('data-pdf-export-id', markerId);

  let canvas: HTMLCanvasElement;
  try {
    canvas = await html2canvas(element, {
      scale,
      useCORS: true,
      backgroundColor: '#ffffff',
      logging: false,
      windowWidth: captureWidth,
      onclone: (clonedDoc) => {
        // Always export crisp dark-ink-on-white-paper PDFs even when dark mode is active
        clonedDoc.documentElement.classList.remove('dark');
        clonedDoc.body.style.backgroundColor = '#ffffff';
        clonedDoc.body.style.color = '#141413';

        const clonedEl = clonedDoc.querySelector<HTMLElement>(`[data-pdf-export-id="${markerId}"]`);
        if (clonedEl) {
          clonedEl.style.backgroundColor = '#ffffff';
          clonedEl.style.color = '#141413';
          clonedEl.style.boxShadow = 'none';
          clonedEl.style.border = 'none';
          if (clonedEl.offsetWidth < captureWidth) {
            clonedEl.style.width = `${captureWidth}px`;
            clonedEl.style.maxWidth = 'none';
          }
          clonedEl.querySelectorAll<HTMLElement>('.no-print').forEach((node) => {
            node.style.display = 'none';
          });
          // Always export the full module in a clean, airy 1-column handbook layout
          clonedEl.querySelectorAll<HTMLElement>('[data-topic-grid="true"]').forEach((grid) => {
            grid.style.display = 'flex';
            grid.style.flexDirection = 'column';
          });
          clonedEl.querySelectorAll<HTMLElement>('[data-topic-card="true"]').forEach((card) => {
            card.classList.remove('hidden');
            card.style.display = 'flex';
          });
          clonedEl.querySelectorAll<HTMLElement>('[data-full-only="true"]').forEach((sec) => {
            sec.classList.remove('hidden');
            sec.style.display = '';
          });
          // Expand progressive-disclosure sections (diagrams, code, exam tips) for Print/PDF
          clonedEl.querySelectorAll<HTMLElement>('[data-print-expand="true"]').forEach((sec) => {
            sec.classList.remove('hidden');
            sec.style.display = 'block';
          });
          // Ensure scrollable mobile tables expand fully inside exported PDF
          clonedEl.querySelectorAll<HTMLElement>('table').forEach((tbl) => {
            tbl.style.display = 'table';
            tbl.style.overflow = 'visible';
          });
          // Expand all code dry-run trace lists & function tables inside exported PDF
          clonedEl.querySelectorAll<HTMLElement>('ol.hidden, div.hidden').forEach((node) => {
            if (node.classList.contains('print:block')) {
              node.classList.remove('hidden');
              node.style.display = 'block';
            }
          });
        }
      },
    });
  } finally {
    element.removeAttribute('data-pdf-export-id');
  }

  const pdf = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const printableWidth = pageWidth - margin * 2;
  const printableHeight = pageHeight - margin * 2;

  const imgWidth = printableWidth;
  const imgHeight = (canvas.height * imgWidth) / canvas.width;

  const imgData = canvas.toDataURL('image/jpeg', 0.94);

  let heightLeft = imgHeight;
  let position = margin;

  pdf.addImage(imgData, 'JPEG', margin, position, imgWidth, imgHeight, undefined, 'FAST');
  heightLeft -= printableHeight;

  while (heightLeft > 2) {
    position = margin - (imgHeight - heightLeft);
    pdf.addPage();
    pdf.addImage(imgData, 'JPEG', margin, position, imgWidth, imgHeight, undefined, 'FAST');
    heightLeft -= printableHeight;
  }

  const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/\.pdf$/i, '');
  pdf.save(`${safeName || 'helpppp-document'}.pdf`);
}
