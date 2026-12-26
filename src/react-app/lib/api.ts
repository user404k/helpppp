import type {
  BackendCapabilities,
  DriveFileItem,
  DriveListResponse,
  LibraryItemDTO,
  NoteTopic,
  QuizDepth,
  QuizSessionData,
  SourceFileType,
  StudentContext,
  StudyLevel,
  StudyNotesSheet,
  TopicExplanation,
} from '../../shared/types';
import { loadUserGeminiKey } from './storage';
import { requestTurnstileToken, setTurnstileSiteKey } from './turnstile';

/** Allows only http/https URLs in rendered external links. */
export function safeExternalUrl(raw?: string): string {
  if (!raw) return '#';
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return '#';
  } catch {
    return '#';
  }
}

function buildJsonHeaders(extraGeminiKey?: string, turnstileToken?: string): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const key = (extraGeminiKey ?? loadUserGeminiKey()).trim();
  if (key) {
    headers['x-gemini-api-key'] = key;
  }
  if (turnstileToken) {
    headers['x-turnstile-token'] = turnstileToken;
  }
  return headers;
}

export async function testGeminiKeyApi(apiKey: string): Promise<{
  ok: boolean;
  model?: string;
  message: string;
}> {
  const res = await fetch('/api/gemini/test', {
    method: 'POST',
    headers: buildJsonHeaders(apiKey),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    model?: string;
    message?: string;
  };
  return {
    ok: Boolean(data.ok),
    model: data.model,
    message: data.message || (res.ok ? 'Key works.' : 'Key test failed.'),
  };
}

export async function fetchCapabilities(): Promise<BackendCapabilities | null> {
  try {
    const res = await fetch('/api/capabilities');
    if (!res.ok) return null;
    const data = (await res.json()) as BackendCapabilities;
    if (data.turnstileSiteKey) {
      setTurnstileSiteKey(data.turnstileSiteKey);
    }
    return data;
  } catch {
    return null;
  }
}

export async function fetchYouTubeTranscriptApi(url: string): Promise<{
  ok: boolean;
  videoId?: string;
  title?: string;
  author?: string;
  transcript?: string;
  reason?: string;
  canonicalUrl?: string;
  geminiFallbackAvailable?: boolean;
}> {
  const res = await fetch('/api/youtube/transcript', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
  });
  return res.json();
}

export async function generateNotesApi(payload: {
  title: string;
  sourceType: SourceFileType;
  text: string;
  pageCount?: number;
  youtubeUrl?: string;
  moduleScope: string;
  studyLevel: StudyLevel;
  context: StudentContext;
  comparePyq: boolean;
  uploadedPyqs: Array<{ name: string; year?: string; text: string }>;
}): Promise<StudyNotesSheet> {
  const turnstileToken = await requestTurnstileToken('notes_generate', 'Verify to generate notes');
  const res = await fetch('/api/notes/generate', {
    method: 'POST',
    headers: buildJsonHeaders(undefined, turnstileToken),
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || 'Failed to generate notes.');
  }
  return data as StudyNotesSheet;
}

export async function generateQuizApi(payload: {
  notesId: string;
  title: string;
  topics: NoteTopic[];
  sourceText: string;
  depth: QuizDepth;
  moduleScope: string;
}): Promise<QuizSessionData> {
  const turnstileToken = await requestTurnstileToken('quiz_generate', 'Verify to build quiz');
  const res = await fetch('/api/quiz/generate', {
    method: 'POST',
    headers: buildJsonHeaders(undefined, turnstileToken),
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || 'Failed to generate quiz.');
  }
  return data as QuizSessionData;
}

export async function explainTopicApi(payload: {
  topic: NoteTopic;
  subject: string;
  grade: string;
  studyLevel?: StudyLevel;
  sourceText: string;
  mode: 'detail' | 'extend';
  previousExplanation?: string;
  userQuestion?: string;
}): Promise<TopicExplanation> {
  const turnstileToken = await requestTurnstileToken('notes_explain', 'Verify to explain topic');
  const res = await fetch('/api/notes/explain', {
    method: 'POST',
    headers: buildJsonHeaders(undefined, turnstileToken),
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || 'Could not expand this topic.');
  }
  return data as TopicExplanation;
}

export async function fetchLibraryApi(params: {
  q?: string;
  kind?: string;
  level?: string;
  limit?: number;
  offset?: number;
}): Promise<{ items: LibraryItemDTO[]; hasMore?: boolean; nextOffset?: number | null; warning?: string }> {
  const qs = new URLSearchParams();
  if (params.q) qs.set('q', params.q);
  if (params.kind) qs.set('kind', params.kind);
  if (params.level) qs.set('level', params.level);
  if (params.limit !== undefined) qs.set('limit', String(params.limit));
  if (params.offset !== undefined) qs.set('offset', String(params.offset));
  const res = await fetch(`/api/library?${qs.toString()}`);
  return res.json();
}

export async function fetchLibraryItemTextApi(id: string): Promise<{
  id: string;
  kind?: string;
  title: string;
  exam_year: string;
  subject?: string;
  extracted_text: string;
  notes?: StudyNotesSheet | null;
  file_name: string;
}> {
  const res = await fetch(`/api/library/${encodeURIComponent(id)}`);
  if (!res.ok) throw new Error('Could not fetch paper.');
  return res.json();
}

export async function uploadToLibraryApi(formData: FormData): Promise<{
  ok: boolean;
  duplicate?: boolean;
  message?: string;
  id: string;
  questionCount: number;
  topics: string[];
  hasFile: boolean;
}> {
  const turnstileToken = await requestTurnstileToken('library_upload', 'Verify to share to Library');
  const res = await fetch('/api/library', {
    method: 'POST',
    headers: { 'x-turnstile-token': turnstileToken },
    body: formData,
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || 'Upload failed.');
  }
  return data;
}

export async function tryServerDocxConvert(file: File): Promise<{
  ok: boolean;
  blob?: Blob;
  message?: string;
}> {
  const fd = new FormData();
  fd.append('file', file);
  const res = await fetch('/api/convert/docx', { method: 'POST', body: fd });
  if (res.ok) {
    return { ok: true, blob: await res.blob() };
  }
  const data = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
  return {
    ok: false,
    message: data.message || data.error || 'Server converter not configured yet.',
  };
}

export async function listDriveApi(input: {
  url?: string;
  folderId?: string;
}): Promise<DriveListResponse> {
  const res = await fetch('/api/drive/list', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = (await res.json().catch(() => ({}))) as DriveListResponse & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || data.warning || 'Could not load that Google Drive link.');
  }
  return data;
}

export async function downloadDriveFileApi(item: DriveFileItem): Promise<File> {
  const res = await fetch('/api/drive/download', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: item.id,
      name: item.name,
      mimeType: item.mimeType,
      kind: item.kind,
    }),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || `Could not download "${item.name}" from Google Drive.`);
  }
  const headerName = res.headers.get('x-drive-filename');
  const contentType = res.headers.get('content-type') || item.mimeType || 'application/octet-stream';
  const blob = await res.blob();
  const safeName = headerName ? decodeURIComponent(headerName) : item.name;
  return new File([blob], safeName, { type: contentType });
}
