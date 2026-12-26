# helpppp. — Workspace Guardrails

## 1. Visual Design (Do Not Change)
- Preserve the Warm Studio Paper (`#FAF9F6`), Obsidian dark mode (`#111110`), Pure Monochrome Ink (`#141413`), and `Space Grotesk` + `Inter` + `JetBrains Mono` aesthetic.
- Reserve color strictly for topic tags inside generated study sheets.
- Keep the 4-item text navbar (`Convert · Notes · Quiz · Library`) and progressive-disclosure layout.

## 2. iPad / iOS Safari Compatibility
- Never rely on `for await (const x of readableStream)` in client-side code without a `reader.read()` path or a `ReadableStream.prototype[Symbol.asyncIterator]` polyfill (older iPadOS/iOS Safari throws `TypeError: undefined is not a function (near '...i of e...')` inside `pdfjs-dist` v5's `getTextContent()`).
- In `src/react-app/lib/documents.ts`, keep `readPageTextItems()` using `page.streamTextContent().getReader()` and call `ensureReadableStreamAsyncIterator()` before `pdfjsLib.getDocument(...)`.
- Respect iOS Safari's ~16.7M pixel canvas limit when rasterizing DOM sheets to PDF via `html2canvas`.

## 3. YouTube Video Recommendations (Zero Mismatches)
- Route **every** YouTube recommendation path (`searchYouTubeByKeywords`, `suggestVideosForTopics`, `matchTopicsInsideVerifiedResources`, and any future pipeline) through the single shared `passesGradeFilter()` + `scoreVideoRelevance()` functions in `src/worker/youtube.ts`.
- Never return raw `candidates[0]` without running the strict relevance scorer.
- When changing filtering logic, grep `src/` for all callers so duplicate pipelines cannot drift.
- Never include unverified static YouTube URLs — verify any hardcoded playlist or video ID live via YouTube oEmbed first.
- Higher-ed levels (`Undergraduate`, `Degree`, `Postgraduate`, `Diploma`) must hard-reject school-board results (`Class 6–12`, `ICSE`, `ISC`, `CBSE`, `NCERT`, `SSLC`, `PUC`, `BlueJ`), and school levels must hard-reject mismatched grades and college/GATE/engineering content.

## 4. Notes Quality & Completeness
- Always run `stripSyllabusBoilerplate()` before module slicing and note generation so Topic 1 starts at the first real learning concept (never course codes, credits, CIE/SEE marks, or outcomes).
- Keep `extractSourceOutline()` + coverage audit/repair active so modules/topics are never silently skipped.
- Keep `Key takeaways & formulas` concrete (`formula`, `rule`, `comparison`, `definition`, `takeaway`) using `isVagueCheatText()` filtering — never generic filler.
- Keep quiz feedback and retry loops grounded exclusively in the student's uploaded notes.
- In `Teach me in detail` / `Extend` explanations (`explainTopicInDetail()` in `src/worker/ai.ts` and the slide-over drawer in `NotesSheetDisplay.tsx`), NEVER dump inline arrows (`→`, `->`), bullets (`•`, `·`), or run-on numbers (`1. ... 2. ...`) inside a single sentence/paragraph — sanitize via `cleanInlineArrowsAndBullets()` and render **How to write this in the exam** as a clean vertical numbered checklist (`parseCleanLines()`).
- Preserve structure-aware PDF extraction (2-column reading order, heading font detection, code indentation), hybrid BM25 + TextRank sentence scoring, TextTiling-inspired YouTube transcript segmentation, and the hybrid `Mermaid.js` + SVG mind map fallback (`TopicDiagram.tsx`) + code dry-run trace blocks (`CodeTraceBlock.tsx`).

## 5. Verification Before Claiming Done
- Run `npm run build` after code changes, verify affected `/api/*` endpoints directly, and redeploy with `npx wrangler deploy` when shipping to `https://helpppp.comm-pro.workers.dev`.
