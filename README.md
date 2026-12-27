# helpppp. — One-Click Student Study Studio

[![helpppp. — One-Click Student Study Studio](./public/og-image.jpg)](https://helpppp.comm-pro.workers.dev)

**[Open Live App → https://helpppp.comm-pro.workers.dev](https://helpppp.comm-pro.workers.dev)**

A fast, zero-ad, zero-login student workspace powered by **React + Vite + Tailwind CSS** on the frontend and **Cloudflare Workers + Hono + D1 + R2 + Workers AI + Turnstile** on the backend.

## Features

1. **One-Click Word → PDF**
   - Drop any `.docx` file for instant, private, in-browser conversion to a clean downloadable PDF (plus a Vector Print option and an optional `DOCX_CONVERTER_URL` server hook for complex Word layouts).
   - Includes a one-click **"If you want notes from this PDF"** button that sends the extracted text straight into Notes Studio.
2. **Compact, High-Density Notes Studio (PDF & YouTube)**
   - Compresses long PDFs (e.g. 30 pages → ~1–2 crisp, colorful revision pages) at medium exam-ready difficulty with Cheat Boxes, definitions/formulas, watch-out traps, and memory hooks.
   - Supports **partial module scope** (e.g., *"Test tomorrow on 2.5 modules"*).
   - Supports **YouTube lectures**: auto-fetches public captions via Cloudflare Worker (and direct video understanding when `GEMINI_API_KEY` is configured), with a clean paste-transcript fallback.
3. **Previous Year Question (PYQ) Comparison & Community Library**
   - Enter your level, university/board, branch, semester, and subject — **helpppp** checks:
     1. Your attached PYQ PDFs,
     2. The growing anonymous community PYQ repository stored in **Cloudflare D1 + R2**, and
     3. Optional online PYQ web search (`SERPER_API_KEY` or `BRAVE_SEARCH_API_KEY`).
   - Highlights **repeated questions across years** and flags high-priority topics right inside your notes.
   - Students can **opt in** to share PDFs/PYQs anonymously to help future classmates from the same branch.
4. **Strictly Note-Grounded Quiz & Mastery Loop**
   - Choose depth: **Quick** (1/topic), **Standard** (2–3/topic), or **Exam-Ready** (3+/topic).
   - Wrong answers teach strictly using the **exact excerpt from your uploaded notes** (no outside internet info) and queue missed questions into a Retry Round until mastered.
5. **Active-Recall Flashcards, Command Palette (`⌘K`), Focus Timer & Exports**
   - Launch instant offline **3D-style Flashcards** (`Space` to flip, `1`/`2`/`3` for Again / Good / Easy with automatic spaced-repetition re-queue) directly from any generated study sheet.
   - Press **`⌘K` / `Ctrl+K`** to jump between tabs, search active sheet topics, toggle dark/light paper, toggle the **Focus Timer** (Pomodoro with gentle Web Audio chime), or export.
   - One-click **Markdown (`.md`)** (Notion / Obsidian / GitHub) and **Anki Flashcards (`.csv`)** exports alongside clean multi-page A4 PDF export.
   - Installable **PWA** (`manifest.webmanifest`) with dark mode toggle and local study history (`localStorage`) — zero accounts required.
6. **Hardened Security by Default**
   - Protected by **Cloudflare Turnstile** (fail-closed server-side Siteverify on AI & upload routes), strict CORS allowlist, Content Security Policy (CSP), HSTS, `DOMPurify` sanitization, upload allowlisting, and per-route rate limiting.

---

## Local Development

```bash
# 1. Install dependencies
npm install

# 2. Generate Cloudflare Worker binding types
npm run cf:types

# 3. Apply the D1 database schema locally
npm run db:migrate:local

# 4. (Optional) Add secrets for local dev
cp .dev.vars.example .dev.vars

# 5. Start the dev server (React + Vite + local Cloudflare Worker)
npm run dev
```

---

## Deploying to Cloudflare

```bash
# 1. Sign in to Cloudflare (via Wrangler)
npx wrangler login

# 2. Create the D1 database and R2 bucket
npx wrangler d1 create helpppp-db
npx wrangler r2 bucket create helpppp-library

# 3. Paste the returned database_id into wrangler.jsonc

# 4. Apply D1 migrations remotely
npm run db:migrate:remote

# 5. (Optional) Set enhancement secrets
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put SERPER_API_KEY
npx wrangler secret put DOCX_CONVERTER_URL

# 6. Build and deploy
npm run deploy
```

> **AI Engine Note:** Cloudflare Workers AI (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`) runs by default with no extra API key. When `GEMINI_API_KEY` is added, **helpppp** automatically upgrades to Gemini (`gemini-4-hydrogen`) for ultra-long PDFs and direct YouTube video understanding. If running completely offline locally, a built-in smart local distiller ensures every workflow still runs cleanly.
