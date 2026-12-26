import type { SavedDriveBookmark, StudentContext, StudyNotesSheet } from '../../shared/types';

const CONTEXT_KEY = 'helpppp_student_context_v1';
const HISTORY_KEY = 'helpppp_notes_history_v1';
const THEME_KEY = 'helpppp_theme_v1';
const GEMINI_KEY_STORAGE = 'helpppp_gemini_key_v1';
const GEMINI_PROMPT_DISMISSED_SESSION_KEY = 'helpppp_gemini_prompt_dismissed_v1';
const NOTES_VIEW_MODE_KEY = 'helpppp_notes_view_mode_v1';
const DONE_TOPICS_KEY = 'helpppp_done_topics_v1';
const RECENT_DRIVES_KEY = 'helpppp_recent_drives_v1';

export function loadRecentDrives(): SavedDriveBookmark[] {
  try {
    const raw = localStorage.getItem(RECENT_DRIVES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SavedDriveBookmark[]) : [];
  } catch {
    return [];
  }
}

export function saveRecentDrive(entry: { id: string; url: string; label: string }): SavedDriveBookmark[] {
  const cleanLabel = entry.label.trim().slice(0, 60) || 'Class Drive';
  const existing = loadRecentDrives().filter((d) => d.id !== entry.id);
  const next: SavedDriveBookmark[] = [
    { id: entry.id, url: entry.url.trim(), label: cleanLabel, savedAt: new Date().toISOString() },
    ...existing,
  ].slice(0, 8);
  try {
    localStorage.setItem(RECENT_DRIVES_KEY, JSON.stringify(next));
  } catch {
    // ignore quota errors
  }
  return next;
}

export function removeRecentDrive(id: string): SavedDriveBookmark[] {
  const next = loadRecentDrives().filter((d) => d.id !== id);
  try {
    localStorage.setItem(RECENT_DRIVES_KEY, JSON.stringify(next));
  } catch {
    // ignore quota errors
  }
  return next;
}

export type NotesViewMode = 'full' | 'topic';

export function loadNotesViewMode(): NotesViewMode {
  try {
    const stored = localStorage.getItem(NOTES_VIEW_MODE_KEY);
    if (stored === 'full' || stored === 'topic') return stored;
  } catch {
    // ignore storage errors
  }
  return 'topic';
}

export function saveNotesViewMode(mode: NotesViewMode): void {
  try {
    localStorage.setItem(NOTES_VIEW_MODE_KEY, mode);
  } catch {
    // ignore quota errors
  }
}

export function loadDoneTopics(sheetId: string): string[] {
  try {
    const raw = localStorage.getItem(DONE_TOPICS_KEY);
    if (!raw) return [];
    const map = JSON.parse(raw) as Record<string, string[]>;
    return Array.isArray(map?.[sheetId]) ? map[sheetId] : [];
  } catch {
    return [];
  }
}

export function saveDoneTopics(sheetId: string, topicIds: string[]): void {
  try {
    const raw = localStorage.getItem(DONE_TOPICS_KEY);
    const map = raw ? (JSON.parse(raw) as Record<string, string[]>) : {};
    map[sheetId] = topicIds;
    // Cap stored sheets to keep localStorage tiny
    const keys = Object.keys(map);
    if (keys.length > 40) {
      for (const oldKey of keys.slice(0, keys.length - 40)) {
        delete map[oldKey];
      }
    }
    localStorage.setItem(DONE_TOPICS_KEY, JSON.stringify(map));
  } catch {
    // ignore quota errors
  }
}

export function loadUserGeminiKey(): string {
  try {
    return (localStorage.getItem(GEMINI_KEY_STORAGE) || '').trim();
  } catch {
    return '';
  }
}

export function saveUserGeminiKey(key: string): void {
  try {
    const trimmed = key.trim();
    if (trimmed) {
      localStorage.setItem(GEMINI_KEY_STORAGE, trimmed);
    } else {
      localStorage.removeItem(GEMINI_KEY_STORAGE);
    }
  } catch {
    // ignore quota errors
  }
}

export function isKeyPromptDismissedForSession(): boolean {
  try {
    return sessionStorage.getItem(GEMINI_PROMPT_DISMISSED_SESSION_KEY) === '1';
  } catch {
    return false;
  }
}

export function dismissKeyPromptForSession(): void {
  try {
    sessionStorage.setItem(GEMINI_PROMPT_DISMISSED_SESSION_KEY, '1');
  } catch {
    // ignore storage errors
  }
}

export const DEFAULT_STUDENT_CONTEXT: StudentContext = {
  level: 'Undergraduate',
  institution: '',
  branch: '',
  semester: '',
  subject: '',
};

export function loadStudentContext(): StudentContext {
  try {
    const raw = localStorage.getItem(CONTEXT_KEY);
    if (!raw) return DEFAULT_STUDENT_CONTEXT;
    return { ...DEFAULT_STUDENT_CONTEXT, ...(JSON.parse(raw) as Partial<StudentContext>) };
  } catch {
    return DEFAULT_STUDENT_CONTEXT;
  }
}

export function saveStudentContext(ctx: StudentContext): void {
  try {
    localStorage.setItem(CONTEXT_KEY, JSON.stringify(ctx));
  } catch {
    // ignore quota errors
  }
}

export function loadNotesHistory(): StudyNotesSheet[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveNotesToHistory(sheet: StudyNotesSheet): StudyNotesSheet[] {
  const existing = loadNotesHistory().filter((s) => s.id !== sheet.id);
  // Keep lightweight copy (trim sourceText) to stay well within localStorage quota
  const compact: StudyNotesSheet = {
    ...sheet,
    sourceText: sheet.sourceText.slice(0, 8000),
  };
  const updated = [compact, ...existing].slice(0, 20);
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(updated));
  } catch {
    // If full, store only the newest 5
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(updated.slice(0, 5)));
    } catch {
      // ignore
    }
  }
  return updated;
}

/** Smartly normalizes RNSIT / VTU 3rd sem aliases and general subject names into clean group labels. */
export function resolveSubjectGroup(sheet: StudyNotesSheet): string {
  const raw = (sheet.subject || '').trim();
  const hay = `${raw} ${sheet.title || ''}`.toLowerCase();

  if (hay.includes('bcs301') || /\bmaths?\b/.test(hay) || hay.includes('mathematics for computer')) {
    return 'Maths (BCS301)';
  }
  if (
    hay.includes('bcs302') ||
    hay.includes('ddco') ||
    hay.includes('logic design') ||
    hay.includes('digital design') ||
    /\bld\b/.test(raw.toLowerCase())
  ) {
    return 'Logic Design (BCS302)';
  }
  if (
    hay.includes('bcs303') ||
    hay.includes('operating system') ||
    /\bos\b/.test(raw.toLowerCase())
  ) {
    return 'Operating Systems (BCS303)';
  }
  if (
    hay.includes('bcs304') ||
    hay.includes('data struct') ||
    /\bds\b/.test(raw.toLowerCase())
  ) {
    return 'Data Structures (BCS304)';
  }
  if (
    hay.includes('bcs306') ||
    hay.includes('java') ||
    hay.includes('object oriented programming')
  ) {
    return 'Java (BCS306A)';
  }

  if (raw && raw.toLowerCase() !== (sheet.title || '').trim().toLowerCase()) {
    return raw;
  }
  if (raw) {
    return raw;
  }
  return 'General';
}

export function groupNotesBySubject(
  sheets: StudyNotesSheet[],
): Array<{ subject: string; items: StudyNotesSheet[] }> {
  const map = new Map<string, StudyNotesSheet[]>();
  for (const sheet of sheets) {
    const label = resolveSubjectGroup(sheet);
    const list = map.get(label);
    if (list) {
      list.push(sheet);
    } else {
      map.set(label, [sheet]);
    }
  }
  return Array.from(map.entries()).map(([subject, items]) => ({ subject, items }));
}

export function deleteNotesFromHistory(id: string): StudyNotesSheet[] {
  const updated = loadNotesHistory().filter((s) => s.id !== id);
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(updated));
  } catch {
    // ignore
  }
  return updated;
}

export function loadDarkMode(): boolean {
  try {
    const stored = localStorage.getItem(THEME_KEY);
    if (stored === 'dark') return true;
    if (stored === 'light') return false;
    return false; // Default crisp light Notion/Linear feel
  } catch {
    return false;
  }
}

export function saveDarkMode(isDark: boolean): void {
  try {
    localStorage.setItem(THEME_KEY, isDark ? 'dark' : 'light');
  } catch {
    // ignore
  }
}
