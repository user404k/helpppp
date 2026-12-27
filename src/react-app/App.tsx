import { useEffect, useMemo, useState } from 'react';
import {
  Moon,
  Sun,
  Trash2,
  X,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Loader2,
  FileText,
  NotebookPen,
  BrainCircuit,
  FolderOpen,
  Bookmark,
  KeyRound,
} from 'lucide-react';
import type {
  BackendCapabilities,
  SourceDocument,
  StudentContext,
  StudyNotesSheet,
} from '../shared/types';
import { fetchCapabilities, testGeminiKeyApi } from './lib/api';
import {
  deleteNotesFromHistory,
  dismissKeyPromptForSession,
  groupNotesBySubject,
  isKeyPromptDismissedForSession,
  loadDarkMode,
  loadNotesHistory,
  loadStudentContext,
  loadUserGeminiKey,
  saveDarkMode,
  saveNotesToHistory,
  saveStudentContext,
  saveUserGeminiKey,
} from './lib/storage';
import { ApiKeyPromptModal } from './components/ApiKeyPromptModal';
import { TurnstileHost } from './components/TurnstileHost';
import { CommandPalette } from './components/CommandPalette';
import { FocusTimer } from './components/FocusTimer';
import { exportSheetAsAnkiCsv, exportSheetAsMarkdown } from './lib/exports';
import { WordToPdfView } from './components/WordToPdfView';
import { NotesStudioView } from './components/NotesStudioView';
import { QuizView } from './components/QuizView';
import { LibraryView } from './components/LibraryView';

type TabId = 'word-to-pdf' | 'notes' | 'quiz' | 'library';

export default function App() {
  const [activeTab, setActiveTab] = useState<TabId>('word-to-pdf');
  const [isDark, setIsDark] = useState<boolean>(() => loadDarkMode());
  const [capabilities, setCapabilities] = useState<BackendCapabilities | null>(null);

  const [studentContext, setStudentContext] = useState<StudentContext>(() => loadStudentContext());
  const [incomingDoc, setIncomingDoc] = useState<SourceDocument | null>(null);
  const [activeSheet, setActiveSheet] = useState<StudyNotesSheet | null>(null);
  const [history, setHistory] = useState<StudyNotesSheet[]>(() => loadNotesHistory());
  const [showHistory, setShowHistory] = useState(false);
  const [libraryFilter, setLibraryFilter] = useState<'' | 'pyq' | 'notes'>('');
  const [showKeyDrawer, setShowKeyDrawer] = useState(false);
  const [userGeminiKey, setUserGeminiKey] = useState<string>(() => loadUserGeminiKey());
  const [showKeyPrompt, setShowKeyPrompt] = useState<boolean>(
    () => !loadUserGeminiKey() && !isKeyPromptDismissedForSession(),
  );
  const [keyDraft, setKeyDraft] = useState<string>(() => loadUserGeminiKey());
  const [showKeyText, setShowKeyText] = useState(false);
  const [testingKey, setTestingKey] = useState(false);
  const [keyStatus, setKeyStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [collapsedSubjects, setCollapsedSubjects] = useState<Record<string, boolean>>({});
  const [showPalette, setShowPalette] = useState(false);
  const [showTimer, setShowTimer] = useState(false);

  const openKeyDrawer = () => {
    setKeyDraft(userGeminiKey);
    setKeyStatus(null);
    setShowKeyDrawer(true);
  };

  const handleSaveKey = () => {
    const trimmed = keyDraft.trim();
    saveUserGeminiKey(trimmed);
    setUserGeminiKey(trimmed);
    setKeyStatus(
      trimmed
        ? { ok: true, text: 'Saved locally in your browser. Notes & quizzes will use your Gemini key.' }
        : { ok: true, text: 'Cleared. Back to the default Cloudflare backend.' },
    );
  };

  const handleTestKey = async () => {
    const trimmed = keyDraft.trim();
    if (!trimmed) {
      setKeyStatus({ ok: false, text: 'Paste a Gemini API key first.' });
      return;
    }
    setTestingKey(true);
    setKeyStatus(null);
    try {
      const res = await testGeminiKeyApi(trimmed);
      setKeyStatus({ ok: res.ok, text: res.message });
    } catch {
      setKeyStatus({ ok: false, text: 'Could not reach the backend to test this key.' });
    } finally {
      setTestingKey(false);
    }
  };

  const handleClearKey = () => {
    saveUserGeminiKey('');
    setUserGeminiKey('');
    setKeyDraft('');
    setKeyStatus({ ok: true, text: 'Key removed from this browser.' });
  };

  const handleDismissKeyPrompt = () => {
    dismissKeyPromptForSession();
    setShowKeyPrompt(false);
  };

  const handleConnectKeyFromPrompt = (key: string) => {
    saveUserGeminiKey(key);
    setUserGeminiKey(key);
    setKeyDraft(key);
    dismissKeyPromptForSession();
    setShowKeyPrompt(false);
  };

  const groupedHistory = useMemo(() => groupNotesBySubject(history), [history]);

  const toggleSubjectGroup = (subject: string) => {
    setCollapsedSubjects((prev) => ({ ...prev, [subject]: !prev[subject] }));
  };

  const [attachedLibraryPyqs, setAttachedLibraryPyqs] = useState<
    Array<{ id: string; name: string; year?: string; text: string }>
  >([]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
    saveDarkMode(isDark);
    const themeColor = isDark ? '#111110' : '#FAF9F6';
    let dynamicMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"][data-dynamic="true"]');
    if (!dynamicMeta) {
      dynamicMeta = document.createElement('meta');
      dynamicMeta.setAttribute('name', 'theme-color');
      dynamicMeta.setAttribute('data-dynamic', 'true');
      document.head.appendChild(dynamicMeta);
    }
    dynamicMeta.setAttribute('content', themeColor);
    document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"][media]').forEach((m) => {
      m.setAttribute('content', themeColor);
    });
  }, [isDark]);

  useEffect(() => {
    void fetchCapabilities().then((caps) => {
      if (caps) setCapabilities(caps);
    });
  }, []);

  useEffect(() => {
    const onGlobalKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setShowPalette((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onGlobalKeyDown);
    return () => window.removeEventListener('keydown', onGlobalKeyDown);
  }, []);

  useEffect(() => {
    if (!showHistory && !showKeyDrawer) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowHistory(false);
        setShowKeyDrawer(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [showHistory, showKeyDrawer]);

  const handleSelectTab = (tab: TabId) => {
    setActiveTab(tab);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleUpdateContext = (ctx: StudentContext) => {
    setStudentContext(ctx);
    saveStudentContext(ctx);
  };

  const handleSendToNotes = (doc: SourceDocument) => {
    setIncomingDoc(doc);
    setActiveSheet(null);
    setActiveTab('notes');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSheetGenerated = (sheet: StudyNotesSheet | null) => {
    setActiveSheet(sheet);
    if (sheet) {
      setHistory(saveNotesToHistory(sheet));
    }
  };

  const handleStartQuiz = (sheet: StudyNotesSheet) => {
    setActiveSheet(sheet);
    setActiveTab('quiz');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleAttachLibraryPyq = (item: { id: string; name: string; year?: string; text: string }) => {
    setAttachedLibraryPyqs((prev) =>
      prev.some((p) => p.id === item.id) ? prev : [...prev, item],
    );
    setActiveTab('notes');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleDeleteHistory = (id: string) => {
    setHistory(deleteNotesFromHistory(id));
  };

  const navItems: Array<{ id: TabId; label: string; icon: typeof FileText }> = [
    { id: 'word-to-pdf', label: 'Convert', icon: FileText },
    { id: 'notes', label: 'Notes', icon: NotebookPen },
    { id: 'quiz', label: 'Quiz', icon: BrainCircuit },
    { id: 'library', label: 'Library', icon: FolderOpen },
  ];

  return (
    <div className="studio-canvas flex min-h-[100dvh] flex-col overflow-x-clip bg-[#FAF9F6] text-[#141413] dark:bg-[#111110] dark:text-[#F4F3EE]">
      {/* Minimal Architectural Header */}
      <header className="no-print sticky top-0 z-30 border-b border-[#E8E5DE]/80 bg-[#FAF9F6]/92 backdrop-blur-md dark:border-[#262623]/90 dark:bg-[#111110]/92">
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between px-4 sm:h-16 sm:px-8">
          {/* Wordmark */}
          <button
            type="button"
            onClick={() => handleSelectTab('word-to-pdf')}
            className="shrink-0 font-display text-lg font-bold tracking-[-0.04em] text-[#141413] transition-opacity hover:opacity-70 dark:text-[#F4F3EE]"
          >
            helpppp<span className="text-[#96938D]">.</span>
          </button>

          {/* Desktop 4-item text navigation (preserved verbatim on sm+) */}
          <nav className="hidden items-center gap-6 sm:flex sm:gap-9" aria-label="Primary">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleSelectTab(item.id)}
                  className={`relative py-1 text-[13px] font-medium tracking-[-0.01em] transition-colors ${
                    active
                      ? 'text-[#141413] dark:text-[#F4F3EE]'
                      : 'text-[#6B6964] hover:text-[#141413] dark:text-[#8E8B84] dark:hover:text-[#F4F3EE]'
                  }`}
                >
                  {item.label}
                  {active && (
                    <span className="absolute -bottom-[19px] left-0 right-0 h-[1.5px] bg-[#141413] dark:bg-[#F4F3EE]" />
                  )}
                </button>
              );
            })}
          </nav>

          {/* Right controls: compact icon pills on mobile, text links on desktop */}
          <div className="flex items-center gap-1.5 sm:gap-4">
            <button
              type="button"
              onClick={openKeyDrawer}
              className="inline-flex h-9 items-center gap-1.5 rounded-full px-2.5 text-[#6B6964] transition-colors hover:bg-[#ECEAE3] hover:text-[#141413] sm:h-auto sm:rounded-none sm:px-0 sm:font-mono sm:text-[11px] sm:font-medium sm:uppercase sm:tracking-[0.06em] sm:hover:bg-transparent dark:text-[#8E8B84] dark:hover:bg-[#232320] dark:hover:text-[#F4F3EE] dark:sm:hover:bg-transparent"
              title="Optional: use your own free Gemini API key"
              aria-label="Gemini API key"
            >
              <span className="relative inline-flex items-center sm:hidden">
                <KeyRound className="h-[16px] w-[16px]" />
                {userGeminiKey && (
                  <span className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-[#141413] ring-1 ring-[#FAF9F6] dark:bg-[#F4F3EE] dark:ring-[#111110]" />
                )}
              </span>
              {userGeminiKey && (
                <span className="hidden h-1.5 w-1.5 rounded-full bg-[#141413] sm:inline-block dark:bg-[#F4F3EE]" />
              )}
              <span className="hidden sm:inline">Key</span>
            </button>
            <button
              type="button"
              onClick={() => setShowHistory(true)}
              className="inline-flex h-9 items-center gap-1 rounded-full px-2.5 font-mono text-[11px] font-medium text-[#6B6964] transition-colors hover:bg-[#ECEAE3] hover:text-[#141413] sm:h-auto sm:rounded-none sm:px-0 sm:uppercase sm:tracking-[0.06em] sm:hover:bg-transparent dark:text-[#8E8B84] dark:hover:bg-[#232320] dark:hover:text-[#F4F3EE] dark:sm:hover:bg-transparent"
              aria-label={`Saved sheets (${history.length})`}
            >
              <Bookmark className="h-[16px] w-[16px] sm:hidden" />
              <span className="sm:hidden">{history.length > 0 ? history.length : ''}</span>
              <span className="hidden sm:inline">
                Saved{history.length > 0 ? ` (${history.length})` : ''}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setIsDark((d) => !d)}
              className="flex h-9 w-9 items-center justify-center rounded-full text-[#6B6964] transition-colors hover:bg-[#ECEAE3] hover:text-[#141413] sm:h-8 sm:w-8 dark:text-[#8E8B84] dark:hover:bg-[#232320] dark:hover:text-[#F4F3EE]"
              aria-label="Toggle theme"
              title="Toggle light/dark paper"
            >
              {isDark ? <Sun className="h-[16px] w-[16px] sm:h-[15px] sm:w-[15px]" /> : <Moon className="h-[16px] w-[16px] sm:h-[15px] sm:w-[15px]" />}
            </button>
          </div>
        </div>
      </header>

      {/* Main Open Canvas (widens cleanly for notes sidebar + reading pane on laptop) */}
      <main
        className={`mx-auto w-full flex-1 px-3.5 py-5 sm:px-8 sm:py-10 ${
          activeTab === 'notes' && activeSheet ? 'max-w-6xl' : 'max-w-5xl'
        }`}
      >
        {activeTab === 'word-to-pdf' && (
          <WordToPdfView
            docxConverterConfigured={Boolean(capabilities?.docxConverterConfigured)}
            onSendToNotes={handleSendToNotes}
          />
        )}

        {activeTab === 'notes' && (
          <NotesStudioView
            studentContext={studentContext}
            onUpdateContext={handleUpdateContext}
            incomingDoc={incomingDoc}
            attachedLibraryPyqs={attachedLibraryPyqs}
            onRemoveLibraryPyq={(id) =>
              setAttachedLibraryPyqs((prev) => prev.filter((p) => p.id !== id))
            }
            activeSheet={activeSheet}
            onSheetGenerated={handleSheetGenerated}
            onStartQuiz={handleStartQuiz}
            geminiConfigured={Boolean(capabilities?.geminiConfigured || userGeminiKey)}
            hasUserGeminiKey={Boolean(userGeminiKey)}
            onOpenKeyDrawer={openKeyDrawer}
          />
        )}

        {activeTab === 'quiz' && (
          <QuizView sheet={activeSheet} onGoToNotes={() => handleSelectTab('notes')} />
        )}

        {activeTab === 'library' && (
          <LibraryView
            studentContext={studentContext}
            initialFilter={libraryFilter}
            onAttachPyqForComparison={handleAttachLibraryPyq}
            onOpenLibraryNotes={(sheet) => {
              setActiveSheet(sheet);
              setActiveTab('notes');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          />
        )}
      </main>

      {/* Whisper-quiet Footer */}
      <footer className="no-print pb-24 pt-5 sm:py-5">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-center gap-3 px-4 font-mono text-[11px] text-[#96938D] sm:justify-between sm:px-8 dark:text-[#6F6C66]">
          <span>free · no ads · no login · cloudflare backend</span>
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => setShowTimer((t) => !t)}
              className="transition hover:text-[#141413] dark:hover:text-[#F4F3EE]"
            >
              {showTimer ? 'hide timer' : 'focus timer'}
            </button>
            <button
              type="button"
              onClick={() => setShowPalette(true)}
              className="hidden items-center gap-1 rounded-md border border-[#E8E5DE] px-1.5 py-0.5 text-[10px] transition hover:border-[#141413] hover:text-[#141413] sm:inline-flex dark:border-[#262623] dark:hover:border-[#F4F3EE] dark:hover:text-[#F4F3EE]"
              title="Open Quick Command Palette"
            >
              ⌘K
            </button>
            <span className="hidden sm:inline">
              {userGeminiKey
                ? 'your gemini key active'
                : capabilities?.workersAiConfigured
                  ? 'workers ai active'
                  : capabilities?.geminiConfigured
                    ? 'gemini active'
                    : 'helpppp studio'}
            </span>
          </div>
        </div>
      </footer>

      {/* Mobile Bottom Tab Navigation (Android & iOS ergonomic thumb reach) */}
      <nav
        className="no-print pb-safe fixed inset-x-0 bottom-0 z-30 border-t border-[#E8E5DE] bg-[#FAF9F6]/95 backdrop-blur-md sm:hidden dark:border-[#262623] dark:bg-[#111110]/95"
        aria-label="Mobile navigation"
      >
        <div className="grid grid-cols-4">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelectTab(item.id)}
                className={`relative flex min-h-[56px] flex-col items-center justify-center gap-1 py-2 text-[11px] font-medium transition-colors ${
                  active
                    ? 'text-[#141413] dark:text-[#F4F3EE]'
                    : 'text-[#6B6964] active:text-[#141413] dark:text-[#8E8B84] dark:active:text-[#F4F3EE]'
                }`}
                aria-current={active ? 'page' : undefined}
              >
                {active && (
                  <span className="absolute top-0 left-4 right-4 h-[2px] rounded-full bg-[#141413] dark:bg-[#F4F3EE]" />
                )}
                <Icon className={`h-[18px] w-[18px] ${active ? 'stroke-[2.25]' : 'stroke-[1.75]'}`} />
                <span className="leading-none">{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Saved History Slide-Over */}
      {showHistory && (
        <div
          className="no-print fixed inset-0 z-40 flex justify-end bg-[#141413]/25 backdrop-blur-[2px] dark:bg-black/50"
          onClick={() => setShowHistory(false)}
        >
          <aside
            role="dialog"
            aria-modal="true"
            aria-label="Saved sheets"
            className="pb-safe-lg flex h-[100dvh] w-full max-w-sm flex-col border-l border-[#E8E5DE] bg-[#FAF9F6] p-5 shadow-2xl sm:p-6 dark:border-[#262623] dark:bg-[#141413]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[#E8E5DE] pb-4 dark:border-[#262623]">
              <div>
                <h2 className="font-display text-lg font-semibold tracking-[-0.02em]">
                  Saved sheets
                </h2>
                <p className="font-mono text-[10px] uppercase tracking-[0.06em] text-[#96938D]">
                  Only visible to you in this browser
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowHistory(false)}
                className="rounded-full p-2 text-[#6B6964] transition hover:bg-[#ECEAE3] hover:text-[#141413] dark:hover:bg-[#232320] dark:hover:text-[#F4F3EE]"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Quiet notice pointing users to the shared Library section */}
            <div className="mt-4 rounded-xl border border-[#E8E5DE] bg-white px-3.5 py-2.5 text-[11.5px] leading-snug text-[#6B6964] dark:border-[#262623] dark:bg-[#181816] dark:text-[#A19E97]">
              These sheets stay private to this device. You can also find all shared PDFs &amp; notes anytime in{' '}
              <button
                type="button"
                onClick={() => {
                  setLibraryFilter('notes');
                  setActiveTab('library');
                  setShowHistory(false);
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                className="font-semibold text-[#141413] underline underline-offset-2 dark:text-[#F4F3EE]"
              >
                Library → Uploaded Notes &amp; PDFs
              </button>
              .
            </div>

            <div className="mt-5 min-w-0 flex-1 space-y-5 overflow-x-hidden overflow-y-auto overscroll-contain pr-2">
              {groupedHistory.length === 0 ? (
                <p className="py-16 text-center text-sm text-[#96938D]">
                  Nothing saved yet. Generate a study sheet and it lands here automatically.
                </p>
              ) : (
                groupedHistory.map((group) => {
                  const isCollapsed = Boolean(collapsedSubjects[group.subject]);
                  return (
                    <section key={group.subject} className="space-y-1">
                      <button
                        type="button"
                        onClick={() => toggleSubjectGroup(group.subject)}
                        className="flex w-full items-center justify-between border-b border-[#E8E5DE] pb-1.5 text-left transition hover:border-[#141413] dark:border-[#262623] dark:hover:border-[#F4F3EE]"
                        aria-expanded={!isCollapsed}
                      >
                        <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-[#6B6964] dark:text-[#A19E97]">
                          {group.subject}{' '}
                          <span className="text-[#96938D]">({group.items.length})</span>
                        </span>
                        {isCollapsed ? (
                          <ChevronRight className="h-3.5 w-3.5 text-[#96938D]" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5 text-[#96938D]" />
                        )}
                      </button>

                      {!isCollapsed && (
                        <div className="space-y-1 pt-1">
                          {group.items.map((item) => (
                            <div
                              key={item.id}
                              className="group flex items-start justify-between gap-3 rounded-xl border border-transparent p-2.5 transition hover:border-[#E8E5DE] hover:bg-white dark:hover:border-[#262623] dark:hover:bg-[#1C1C1A]"
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  setActiveSheet(item);
                                  setActiveTab('notes');
                                  setShowHistory(false);
                                  window.scrollTo({ top: 0, behavior: 'smooth' });
                                }}
                                className="min-w-0 flex-1 text-left"
                              >
                                <p className="flex items-center gap-1 font-display text-sm font-semibold tracking-[-0.01em] text-[#141413] dark:text-[#F4F3EE]">
                                  <span className="truncate">{item.title}</span>
                                  <ArrowUpRight className="h-3.5 w-3.5 shrink-0 opacity-0 transition group-hover:opacity-60" />
                                </p>
                                <p className="mt-0.5 font-mono text-[10px] text-[#96938D]">
                                  {item.topics.length} topics · {item.moduleScope === 'all' ? 'full' : `mod ${item.moduleScope}`}
                                  {item.studyLevel === 'zero'
                                    ? ' · from 0'
                                    : item.studyLevel === 'cram'
                                      ? ' · cram'
                                      : ''}
                                </p>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteHistory(item.id)}
                                className="rounded-lg p-2 text-[#96938D] opacity-75 transition hover:bg-[#ECEAE3] hover:text-[#141413] sm:p-1.5 sm:opacity-0 sm:group-hover:opacity-100 dark:hover:bg-[#2A2A27] dark:hover:text-[#F4F3EE]"
                                title="Remove"
                                aria-label={`Remove ${item.title}`}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </section>
                  );
                })
              )}
            </div>
          </aside>
        </div>
      )}

      {/* Optional Gemini API Key (BYOK) Slide-Over */}
      {showKeyDrawer && (
        <div
          className="no-print fixed inset-0 z-40 flex justify-end bg-[#141413]/25 backdrop-blur-[2px] dark:bg-black/50"
          onClick={() => setShowKeyDrawer(false)}
        >
          <aside
            role="dialog"
            aria-modal="true"
            aria-label="Gemini API key"
            className="pb-safe-lg flex h-[100dvh] w-full max-w-sm flex-col border-l border-[#E8E5DE] bg-[#FAF9F6] p-5 shadow-2xl sm:p-6 dark:border-[#262623] dark:bg-[#141413]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[#E8E5DE] pb-4 dark:border-[#262623]">
              <div>
                <h2 className="font-display text-lg font-semibold tracking-[-0.02em]">
                  Gemini API key
                </h2>
                <p className="font-mono text-[10px] uppercase tracking-[0.06em] text-[#96938D]">
                  Optional · stored only in your browser
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowKeyDrawer(false)}
                className="rounded-full p-2 text-[#6B6964] transition hover:bg-[#ECEAE3] hover:text-[#141413] dark:hover:bg-[#232320] dark:hover:text-[#F4F3EE]"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-5 min-w-0 flex-1 space-y-4 overflow-x-hidden overflow-y-auto overscroll-contain pr-2">
              <p className="text-[13px] leading-relaxed text-[#6B6964] dark:text-[#A19E97]">
                Paste your own free key for sharper notes, bigger PDFs, smarter quizzes, and direct YouTube video support. If left blank, helpppp. keeps working automatically.
              </p>

              <a
                href="https://aistudio.google.com/apikey"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 font-mono text-[11px] text-[#141413] underline decoration-[#D2CEC4] underline-offset-4 transition hover:decoration-[#141413] dark:text-[#F4F3EE] dark:decoration-[#3A3934]"
              >
                Get a free key at Google AI Studio
                <ExternalLink className="h-3 w-3" />
              </a>

              <div className="space-y-2">
                <label className="block font-mono text-[10px] uppercase tracking-[0.08em] text-[#96938D]">
                  API key
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type={showKeyText ? 'text' : 'password'}
                    value={keyDraft}
                    onChange={(e) => setKeyDraft(e.target.value)}
                    placeholder="AIza..."
                    autoComplete="off"
                    className="min-w-0 flex-1 rounded-xl border border-[#E8E5DE] bg-white px-3.5 py-2.5 font-mono text-base text-[#141413] placeholder:text-[#96938D] focus:border-[#141413] focus:outline-none sm:text-xs dark:border-[#262623] dark:bg-[#181816] dark:text-[#F4F3EE] dark:focus:border-[#F4F3EE]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowKeyText((v) => !v)}
                    className="self-stretch rounded-xl border border-[#E8E5DE] bg-white px-3.5 py-2.5 font-mono text-[10px] uppercase tracking-[0.06em] text-[#6B6964] transition hover:border-[#141413] hover:text-[#141413] dark:border-[#262623] dark:bg-[#181816] dark:text-[#A19E97]"
                  >
                    {showKeyText ? 'Hide' : 'Show'}
                  </button>
                </div>
              </div>

              {keyStatus && (
                <p
                  className={`rounded-xl px-3.5 py-2.5 font-mono text-[11px] leading-relaxed ${
                    keyStatus.ok
                      ? 'bg-[#ECFDF5] text-[#065F46] dark:bg-[#064E3B]/40 dark:text-[#A7F3D0]'
                      : 'bg-[#FFF1F2] text-[#9F1239] dark:bg-[#881337]/40 dark:text-[#FECDD3]'
                  }`}
                >
                  {keyStatus.text}
                </p>
              )}

              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleSaveKey}
                  className="rounded-full bg-[#141413] px-5 py-2.5 text-xs font-medium text-[#FAF9F6] transition hover:opacity-85 dark:bg-[#F4F3EE] dark:text-[#141413]"
                >
                  Save key
                </button>
                <button
                  type="button"
                  onClick={() => void handleTestKey()}
                  disabled={testingKey}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#D2CEC4] bg-white px-4 py-2.5 text-xs font-medium text-[#141413] transition hover:border-[#141413] disabled:opacity-50 dark:border-[#3A3934] dark:bg-[#181816] dark:text-[#F4F3EE]"
                >
                  {testingKey && <Loader2 className="h-3 w-3 animate-spin" />}
                  Test key
                </button>
                {(userGeminiKey || keyDraft) && (
                  <button
                    type="button"
                    onClick={handleClearKey}
                    className="px-3 py-2.5 font-mono text-[11px] text-[#96938D] underline underline-offset-4 transition hover:text-[#141413] dark:hover:text-[#F4F3EE]"
                  >
                    Clear key
                  </button>
                )}
              </div>
            </div>

            <p className="mt-auto border-t border-[#E8E5DE] pt-4 font-mono text-[10px] leading-relaxed text-[#96938D] dark:border-[#262623]">
              Never saved in D1, R2, or logs. Sent per request only via HTTPS header when you generate notes or quizzes. If your key fails, helpppp. auto-falls back gracefully.
            </p>
          </aside>
        </div>
      )}

      {/* Centered API Key Prompt (Accept / Deny) */}
      <ApiKeyPromptModal
        open={showKeyPrompt && !showHistory && !showKeyDrawer && !showPalette && !userGeminiKey}
        onDeny={handleDismissKeyPrompt}
        onSaveKey={handleConnectKeyFromPrompt}
      />

      {/* Quick Command Palette (⌘K / Ctrl+K) */}
      <CommandPalette
        open={showPalette}
        onClose={() => setShowPalette(false)}
        isDark={isDark}
        activeSheet={activeSheet}
        onNavigate={handleSelectTab}
        onToggleTheme={() => setIsDark((d) => !d)}
        onOpenSaved={() => setShowHistory(true)}
        onOpenKeyDrawer={openKeyDrawer}
        onToggleTimer={() => setShowTimer((t) => !t)}
        onExportMarkdown={() => {
          if (activeSheet) exportSheetAsMarkdown(activeSheet);
        }}
        onExportAnki={() => {
          if (activeSheet) exportSheetAsAnkiCsv(activeSheet);
        }}
        onJumpToTopic={(topicId) => {
          setActiveTab('notes');
          window.setTimeout(() => {
            document.getElementById(topicId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }, 80);
        }}
      />

      {/* Minimal Floating Exam Focus Timer */}
      <FocusTimer open={showTimer} onClose={() => setShowTimer(false)} />

      {/* On-demand Cloudflare Turnstile bot verification */}
      <TurnstileHost />
    </div>
  );
}
