import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Code2,
  Copy,
  Download,
  ExternalLink,
  GitBranch,
  Lightbulb,
  Loader2,
  Play,
  Printer,
  Search,
  X,
} from 'lucide-react';
import type {
  CheatSheetItem,
  NoteTopic,
  StudyNotesSheet,
  TopicExplanation,
} from '../../shared/types';
import { downloadElementAsPdf } from '../lib/documents';
import { explainTopicApi, safeExternalUrl } from '../lib/api';
import { exportSheetAsAnkiCsv, exportSheetAsMarkdown } from '../lib/exports';
import { TopicDiagram } from './TopicDiagram';
import { CodeTraceBlock } from './CodeTraceBlock';
import {
  loadDoneTopics,
  loadNotesViewMode,
  saveDoneTopics,
  saveNotesViewMode,
  type NotesViewMode,
} from '../lib/storage';

interface NotesSheetDisplayProps {
  sheet: StudyNotesSheet;
  onStartQuiz: (sheet: StudyNotesSheet) => void;
}

const CHEAT_KIND_META: Record<CheatSheetItem['kind'], { badge: string; filter: string }> = {
  formula: { badge: 'FORMULA', filter: 'Formulas' },
  rule: { badge: 'RULE / LAW', filter: 'Rules' },
  comparison: { badge: 'VS', filter: 'Comparisons' },
  definition: { badge: 'DEF', filter: 'Definitions' },
  takeaway: { badge: 'KEY FACT', filter: 'Takeaways' },
};

function deriveFallbackCheatSheet(sheet: StudyNotesSheet): CheatSheetItem[] {
  const items: CheatSheetItem[] = [];
  const seen = new Set<string>();

  const pushUnique = (item: CheatSheetItem) => {
    const key = `${item.label} ${item.expression}`.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 42);
    if (!key || seen.has(key)) return;
    seen.add(key);
    items.push(item);
  };

  for (const raw of sheet.quickFormulaBox) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const colonIdx = trimmed.indexOf(':');
    const label = colonIdx >= 3 && colonIdx <= 44 ? trimmed.slice(0, colonIdx).trim() : 'Key fact';
    const expression = colonIdx >= 3 && colonIdx <= 44 ? trimmed.slice(colonIdx + 1).trim() : trimmed;
    const kind: CheatSheetItem['kind'] = /[=∝∑∫√≤≥≠≈]|O\([^)]+\)/.test(trimmed)
      ? 'formula'
      : /\b(?:vs\.?|versus|difference between)\b/i.test(trimmed)
        ? 'comparison'
        : /\b(?:condition|rule|law|theorem|principle)\b/i.test(trimmed)
          ? 'rule'
          : /\b(?:is defined as|refers to|means)\b/i.test(trimmed)
            ? 'definition'
            : 'takeaway';
    const matchedTopic = sheet.topics.find((t) =>
      trimmed.toLowerCase().includes(t.title.toLowerCase()),
    );
    pushUnique({
      kind,
      label,
      expression,
      topicId: matchedTopic?.id,
      moduleLabel: matchedTopic?.moduleLabel,
    });
  }

  for (const topic of sheet.topics) {
    for (const def of topic.definitionsOrFormulas) {
      if (items.length >= 12) break;
      const trimmed = def.trim();
      if (!trimmed) continue;
      pushUnique({
        kind: /[=∝∑∫√≤≥≠≈]|O\([^)]+\)/.test(trimmed) ? 'formula' : 'definition',
        label: topic.title,
        expression: trimmed,
        note: topic.examTrap ? `Watch out: ${topic.examTrap}` : undefined,
        topicId: topic.id,
        moduleLabel: topic.moduleLabel,
      });
    }
  }

  return items;
}

// Color appears ONLY inside note topic tags (pure monochrome everywhere else!)
const TAG_STYLES: Record<NoteTopic['badgeColor'], string> = {
  indigo: 'bg-[#EEF2FF] text-[#3730A3] dark:bg-[#312E81]/40 dark:text-[#C7D2FE]',
  emerald: 'bg-[#ECFDF5] text-[#065F46] dark:bg-[#064E3B]/40 dark:text-[#A7F3D0]',
  amber: 'bg-[#FFFBEB] text-[#92400E] dark:bg-[#78350F]/40 dark:text-[#FDE68A]',
  rose: 'bg-[#FFF1F2] text-[#9F1239] dark:bg-[#881337]/40 dark:text-[#FECDD3]',
  sky: 'bg-[#F0F9FF] text-[#075985] dark:bg-[#0C4A6E]/40 dark:text-[#BAE6FD]',
  violet: 'bg-[#F5F3FF] text-[#5B21B6] dark:bg-[#4C1D95]/40 dark:text-[#DDD6FE]',
};

/** Sleek hairline progressive-disclosure row (always expanded in Print/PDF exports). */
function DisclosureRow({
  icon,
  title,
  badge,
  isOpen,
  onToggle,
  children,
}: {
  icon: ReactNode;
  title: string;
  badge?: string;
  isOpen: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <div className="border-t border-[#E8E5DE] dark:border-[#262623]">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={isOpen}
        className="no-print flex w-full items-center justify-between gap-3 py-3 text-left transition hover:opacity-80"
      >
        <span className="flex min-w-0 items-center gap-2 font-mono text-[10.5px] font-semibold uppercase tracking-[0.09em] text-[#4F4D49] dark:text-[#C7C4BC]">
          <span className="shrink-0 text-[#96938D]">{icon}</span>
          <span className="truncate">{title}</span>
          {badge && (
            <span className="shrink-0 rounded-full border border-[#E8E5DE] bg-[#FAF9F6] px-2 py-0.5 text-[9px] font-medium normal-case tracking-normal text-[#6B6964] dark:border-[#262623] dark:bg-[#111110] dark:text-[#A19E97]">
              {badge}
            </span>
          )}
        </span>
        {isOpen ? (
          <ChevronUp className="h-3.5 w-3.5 shrink-0 text-[#96938D]" />
        ) : (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#96938D]" />
        )}
      </button>

      {/* Subtle section header shown only in Print/PDF */}
      <p className="hidden pt-3 font-mono text-[10px] font-semibold uppercase tracking-[0.09em] text-[#6B6964] print:block">
        {title}
      </p>

      <div
        data-print-expand="true"
        className={isOpen ? 'pb-3.5 pt-0.5' : 'hidden pb-3.5 pt-0.5 print:block'}
      >
        {children}
      </div>
    </div>
  );
}

interface GroupedTopicItem {
  topic: NoteTopic;
  globalIdx: number;
}

function groupTopicsByModule(
  topics: NoteTopic[],
  query: string,
): Array<{ moduleLabel: string; items: GroupedTopicItem[] }> {
  const q = query.trim().toLowerCase();
  const map = new Map<string, GroupedTopicItem[]>();

  topics.forEach((topic, globalIdx) => {
    if (q) {
      const hay = `${topic.moduleLabel} ${topic.title} ${topic.summary} ${topic.keyPoints.join(' ')} ${topic.definitionsOrFormulas.join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return;
    }
    const label = (topic.moduleLabel || 'Topics').trim();
    const list = map.get(label);
    if (list) {
      list.push({ topic, globalIdx });
    } else {
      map.set(label, [{ topic, globalIdx }]);
    }
  });

  return Array.from(map.entries()).map(([moduleLabel, items]) => ({ moduleLabel, items }));
}

function parseCleanLines(raw: string): string[] {
  return raw
    .replace(/\s*(?:->|=>|→)\s*/g, '\n')
    .replace(/\s*[•·]\s+/g, '\n')
    .replace(/\s+(?=\d+[.)]\s+[A-Z])/g, '\n')
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:[-*•·→]+|\d+[.)]|step\s*\d+[:.\-–—]?)\s*/i, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

export function NotesSheetDisplay({ sheet, onStartQuiz }: NotesSheetDisplayProps) {
  const sheetRef = useRef<HTMLDivElement>(null);
  const [downloading, setDownloading] = useState(false);
  const [cheatFilter, setCheatFilter] = useState<'all' | CheatSheetItem['kind']>('all');
  const [copiedCheat, setCopiedCheat] = useState(false);
  const [topicSearch, setTopicSearch] = useState('');
  const [mobileIndexOpen, setMobileIndexOpen] = useState(false);
  // Tracks explicit user toggles for collapsible sections keyed by `${topicId}:${section}`
  const [sectionOverrides, setSectionOverrides] = useState<Record<string, boolean>>({});
  const [showFullFormulas, setShowFullFormulas] = useState(false);

  // Slide-over Teaching Drawer ("Teach me in detail" / "Extend")
  const [selectedTopicIndex, setSelectedTopicIndex] = useState<number | null>(null);
  const [explanations, setExplanations] = useState<Record<string, TopicExplanation>>({});
  const [explainLoading, setExplainLoading] = useState(false);
  const [explainError, setExplainError] = useState('');
  const [doubtInput, setDoubtInput] = useState('');

  // Reading mode: defaults to Topic-by-topic on laptop & mobile (remembers preference)
  const [viewMode, setViewMode] = useState<NotesViewMode>(() => loadNotesViewMode());
  const [activeTopicIdx, setActiveTopicIdx] = useState(0);
  const [doneTopicIds, setDoneTopicIds] = useState<string[]>(() => loadDoneTopics(sheet.id));

  // Reset per-sheet state cleanly when opening a different study sheet
  useEffect(() => {
    setActiveTopicIdx(0);
    setDoneTopicIds(loadDoneTopics(sheet.id));
    setTopicSearch('');
    setMobileIndexOpen(false);
    setSectionOverrides({});
    setShowFullFormulas(false);
  }, [sheet.id]);

  // Clamp index safely if topic list changes
  useEffect(() => {
    if (sheet.topics.length > 0 && activeTopicIdx >= sheet.topics.length) {
      setActiveTopicIdx(sheet.topics.length - 1);
    }
  }, [sheet.topics.length, activeTopicIdx]);

  const cheatItems = useMemo<CheatSheetItem[]>(
    () =>
      sheet.cheatSheet && sheet.cheatSheet.length > 0
        ? sheet.cheatSheet
        : deriveFallbackCheatSheet(sheet),
    [sheet],
  );

  const availableCheatKinds = useMemo<CheatSheetItem['kind'][]>(() => {
    const present = new Set(cheatItems.map((it) => it.kind));
    return (['formula', 'rule', 'comparison', 'definition', 'takeaway'] as const).filter((k) =>
      present.has(k),
    );
  }, [cheatItems]);

  const visibleCheatItems = useMemo(
    () => (cheatFilter === 'all' ? cheatItems : cheatItems.filter((it) => it.kind === cheatFilter)),
    [cheatItems, cheatFilter],
  );

  const groupedSidebarTopics = useMemo(
    () => groupTopicsByModule(sheet.topics, topicSearch),
    [sheet.topics, topicSearch],
  );

  const totalMatchingTopics = useMemo(
    () => groupedSidebarTopics.reduce((sum, g) => sum + g.items.length, 0),
    [groupedSidebarTopics],
  );

  const isSectionOpen = (topicId: string, section: 'diagram' | 'code' | 'tips'): boolean => {
    const key = `${topicId}:${section}`;
    if (key in sectionOverrides) return sectionOverrides[key];
    // Clean default: open in focused Topic-by-topic mode, sleekly collapsed in Full module mode!
    return viewMode === 'topic';
  };

  const toggleSection = (topicId: string, section: 'diagram' | 'code' | 'tips') => {
    const key = `${topicId}:${section}`;
    const current = isSectionOpen(topicId, section);
    setSectionOverrides((prev) => ({ ...prev, [key]: !current }));
  };

  const handleSetViewMode = (mode: NotesViewMode) => {
    setViewMode(mode);
    saveNotesViewMode(mode);
    // Reset manual section overrides so the chosen mode immediately shows its cleanest layout
    setSectionOverrides({});
  };

  const toggleTopicDone = (topicId: string) => {
    setDoneTopicIds((prev) => {
      const next = prev.includes(topicId)
        ? prev.filter((id) => id !== topicId)
        : [...prev, topicId];
      saveDoneTopics(sheet.id, next);
      return next;
    });
  };

  const handleCopyCheatSheet = async () => {
    const lines = visibleCheatItems.map(
      (it) =>
        `[${CHEAT_KIND_META[it.kind].badge}] ${it.label}: ${it.expression}${it.note ? ` (${it.note})` : ''}`,
    );
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopiedCheat(true);
      window.setTimeout(() => setCopiedCheat(false), 1800);
    } catch {
      // Clipboard API may be unavailable in restricted contexts
    }
  };

  const selectedTopic =
    selectedTopicIndex !== null ? sheet.topics[selectedTopicIndex] ?? null : null;
  const activeExplanation = selectedTopic ? explanations[selectedTopic.id] ?? null : null;

  useEffect(() => {
    if (!selectedTopic) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedTopicIndex(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [selectedTopic]);

  // Keyboard Left/Right navigation in Topic by topic mode (desktop)
  useEffect(() => {
    if (viewMode !== 'topic' || selectedTopicIndex !== null || sheet.topics.length <= 1) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'ArrowRight') {
        setActiveTopicIdx((idx) => Math.min(sheet.topics.length - 1, idx + 1));
      } else if (e.key === 'ArrowLeft') {
        setActiveTopicIdx((idx) => Math.max(0, idx - 1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [viewMode, selectedTopicIndex, sheet.topics.length]);

  const requestExplanation = async (
    topic: NoteTopic,
    mode: 'detail' | 'extend',
    userQuestion?: string,
  ) => {
    setExplainError('');
    setExplainLoading(true);
    try {
      const prev = explanations[topic.id];
      const res = await explainTopicApi({
        topic,
        subject: sheet.subject || sheet.title,
        grade: sheet.level || 'Undergraduate',
        studyLevel: sheet.studyLevel,
        sourceText: sheet.sourceText,
        mode,
        previousExplanation: prev ? `${prev.simpleIntro}\n${prev.stepByStep.join('\n')}` : undefined,
        userQuestion: userQuestion?.trim() || undefined,
      });
      setExplanations((current) => ({ ...current, [topic.id]: res }));
      if (userQuestion) setDoubtInput('');
    } catch (err) {
      setExplainError(err instanceof Error ? err.message : 'Could not load deeper explanation.');
    } finally {
      setExplainLoading(false);
    }
  };

  const openTopicDrawer = (index: number) => {
    const topic = sheet.topics[index];
    if (!topic) return;
    setSelectedTopicIndex(index);
    setExplainError('');
    setDoubtInput('');
    if (!explanations[topic.id]) {
      void requestExplanation(topic, 'detail');
    }
  };

  const handleDownloadPdf = async () => {
    if (!sheetRef.current) return;
    setDownloading(true);
    try {
      await downloadElementAsPdf(sheetRef.current, `${sheet.title}-helpppp-notes`, {
        compactMarginMm: 8,
        scale: 2,
      });
    } finally {
      setDownloading(false);
    }
  };

  const scrollToAnchor = (id: string) => {
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const jumpToTopic = (idx: number) => {
    const topic = sheet.topics[idx];
    if (!topic) return;
    setActiveTopicIdx(idx);
    setMobileIndexOpen(false);
    if (viewMode === 'topic') {
      scrollToAnchor('topic-reader-top');
    } else {
      window.setTimeout(() => scrollToAnchor(topic.id), 10);
    }
  };

  const jumpToSection = (sectionId: string) => {
    setMobileIndexOpen(false);
    if (sectionId === 'sheet-cheat-section') {
      setShowFullFormulas(true);
    }
    if (viewMode === 'topic' && sectionId !== 'sheet-cheat-section') {
      // Switch smoothly to full module if jumping to consolidated PYQs/Videos list
      handleSetViewMode('full');
      window.setTimeout(() => scrollToAnchor(sectionId), 30);
      return;
    }
    window.setTimeout(() => scrollToAnchor(sectionId), 10);
  };

  const isTopicMode = viewMode === 'topic' && sheet.topics.length > 0;
  const currentReaderTopic = sheet.topics[activeTopicIdx] ?? sheet.topics[0];
  const isCurrentDone = currentReaderTopic ? doneTopicIds.includes(currentReaderTopic.id) : false;
  const doneCount = sheet.topics.filter((t) => doneTopicIds.includes(t.id)).length;
  const readerProgressPct =
    sheet.topics.length > 0
      ? Math.round(
          ((doneCount > 0 ? doneCount : activeTopicIdx + 1) / sheet.topics.length) * 100,
        )
      : 0;

  const topicsWithPyqs = sheet.topics.filter((t) => (t.matchedPyqs?.length ?? 0) > 0);
  const topicsWithVideos = sheet.topics.filter((t) => (t.youtubeSuggestions?.length ?? 0) > 0);

  /** Shared searchable, module-grouped topic index (used in desktop sticky sidebar & mobile drawer). */
  const renderTopicIndexList = () => (
    <div className="space-y-3">
      {/* Instant search box */}
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#96938D]" />
        <input
          type="text"
          value={topicSearch}
          onChange={(e) => setTopicSearch(e.target.value)}
          placeholder="Find topic or formula…"
          className="w-full rounded-xl border border-[#E8E5DE] bg-white py-2 pl-8 pr-7 text-[12px] text-[#141413] placeholder:text-[#96938D] focus:border-[#141413] focus:outline-none dark:border-[#262623] dark:bg-[#181816] dark:text-[#F4F3EE] dark:focus:border-[#F4F3EE]"
        />
        {topicSearch && (
          <button
            type="button"
            onClick={() => setTopicSearch('')}
            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#96938D] hover:text-[#141413] dark:hover:text-[#F4F3EE]"
            aria-label="Clear topic search"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {/* Module-grouped titled topics */}
      {groupedSidebarTopics.length === 0 ? (
        <p className="py-4 text-center font-mono text-[10.5px] text-[#96938D]">
          No topics match “{topicSearch}”
        </p>
      ) : (
        <nav
          aria-label="Topics index"
          className="max-h-[54vh] space-y-3.5 overflow-y-auto pr-1 lg:max-h-[calc(100vh-300px)]"
        >
          {groupedSidebarTopics.map((group) => (
            <div key={group.moduleLabel}>
              <p className="mb-1.5 px-2 font-mono text-[9.5px] font-semibold uppercase tracking-[0.11em] text-[#96938D]">
                {group.moduleLabel}
              </p>
              <ul className="space-y-0.5">
                {group.items.map(({ topic, globalIdx }) => {
                  const isActive = globalIdx === activeTopicIdx;
                  const isDone = doneTopicIds.includes(topic.id);
                  return (
                    <li key={topic.id}>
                      <button
                        type="button"
                        onClick={() => jumpToTopic(globalIdx)}
                        className={`group flex w-full items-start gap-2 rounded-lg border-l-2 px-2 py-2 text-left transition ${
                          isActive
                            ? 'border-[#141413] bg-[#F2EFE9] text-[#141413] dark:border-[#F4F3EE] dark:bg-[#1E1E1B] dark:text-[#F4F3EE]'
                            : 'border-transparent text-[#4F4D49] hover:bg-[#F5F3EE] hover:text-[#141413] dark:text-[#A19E97] dark:hover:bg-[#1A1A18] dark:hover:text-[#F4F3EE]'
                        }`}
                      >
                        <span
                          className={`mt-0.5 shrink-0 font-mono text-[10px] ${
                            isActive ? 'font-semibold text-[#141413] dark:text-[#F4F3EE]' : 'text-[#96938D]'
                          }`}
                        >
                          {String(globalIdx + 1).padStart(2, '0')}
                        </span>
                        <span className="min-w-0 flex-1 text-[12.5px] font-medium leading-snug">
                          <span className="line-clamp-2">{topic.title}</span>
                          {(topic.pyqPriority === 'high' || topic.codeExample?.code) && (
                            <span className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-[9px] uppercase tracking-[0.06em] text-[#96938D]">
                              {topic.pyqPriority === 'high' && (
                                <span className="text-[#9F1239] dark:text-[#FDA4AF]">PYQ</span>
                              )}
                              {topic.codeExample?.code && <span>Code</span>}
                            </span>
                          )}
                        </span>
                        {isDone && (
                          <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#065F46] dark:text-[#6EE7B7]" />
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>
      )}

      {/* Quick section links */}
      {(cheatItems.length > 0 ||
        (sheet.pyqAnalysis.searched && topicsWithPyqs.length > 0) ||
        topicsWithVideos.length > 0) && (
        <div className="flex flex-wrap gap-1.5 border-t border-[#E8E5DE] pt-3 dark:border-[#262623]">
          {cheatItems.length > 0 && (
            <button
              type="button"
              onClick={() => jumpToSection('sheet-cheat-section')}
              className="rounded-full border border-[#E8E5DE] bg-white px-2.5 py-1 font-mono text-[9.5px] font-medium text-[#4F4D49] transition hover:border-[#141413] hover:text-[#141413] dark:border-[#262623] dark:bg-[#181816] dark:text-[#C7C4BC]"
            >
              Formulas ({cheatItems.length})
            </button>
          )}
          {sheet.pyqAnalysis.searched && topicsWithPyqs.length > 0 && (
            <button
              type="button"
              onClick={() => jumpToSection('sheet-pyq-section')}
              className="rounded-full border border-[#E8E5DE] bg-white px-2.5 py-1 font-mono text-[9.5px] font-medium text-[#4F4D49] transition hover:border-[#141413] hover:text-[#141413] dark:border-[#262623] dark:bg-[#181816] dark:text-[#C7C4BC]"
            >
              PYQs
            </button>
          )}
          {topicsWithVideos.length > 0 && (
            <button
              type="button"
              onClick={() => jumpToSection('sheet-video-section')}
              className="rounded-full border border-[#E8E5DE] bg-white px-2.5 py-1 font-mono text-[9.5px] font-medium text-[#4F4D49] transition hover:border-[#141413] hover:text-[#141413] dark:border-[#262623] dark:bg-[#181816] dark:text-[#C7C4BC]"
            >
              Videos
            </button>
          )}
        </div>
      )}
    </div>
  );

  return (
    <div className="space-y-5">
      {/* Quiet monochrome top toolbar */}
      <div className="no-print flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <p className="font-mono text-[11px] text-[#96938D]">
          {sheet.targetPagesHint} · {sheet.topics.length} topics
          {sheet.coverageAudit && sheet.coverageAudit.totalSections >= 2
            ? ` · ${sheet.coverageAudit.coveredCount}/${sheet.coverageAudit.totalSections} sections covered`
            : ''}
        </p>

        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
          <button
            type="button"
            onClick={handleDownloadPdf}
            disabled={downloading}
            className="inline-flex items-center justify-center gap-1.5 rounded-full border border-[#D2CEC4] bg-white px-4 py-2 text-xs font-medium text-[#141413] transition hover:border-[#141413] disabled:opacity-50 dark:border-[#3A3934] dark:bg-[#181816] dark:text-[#F4F3EE]"
          >
            {downloading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
            Download PDF
          </button>
          <button
            type="button"
            onClick={() => exportSheetAsMarkdown(sheet)}
            className="inline-flex items-center justify-center gap-1.5 rounded-full border border-[#D2CEC4] bg-white px-3.5 py-2 text-xs font-medium text-[#141413] transition hover:border-[#141413] dark:border-[#3A3934] dark:bg-[#181816] dark:text-[#F4F3EE]"
            title="Export as Notion / Obsidian Markdown"
          >
            .md
          </button>
          <button
            type="button"
            onClick={() => exportSheetAsAnkiCsv(sheet)}
            className="inline-flex items-center justify-center gap-1.5 rounded-full border border-[#D2CEC4] bg-white px-3.5 py-2 text-xs font-medium text-[#141413] transition hover:border-[#141413] dark:border-[#3A3934] dark:bg-[#181816] dark:text-[#F4F3EE]"
            title="Export Anki / Quizlet Flashcards CSV"
          >
            Anki CSV
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center justify-center gap-1.5 rounded-full border border-[#D2CEC4] bg-white px-4 py-2 text-xs font-medium text-[#141413] transition hover:border-[#141413] dark:border-[#3A3934] dark:bg-[#181816] dark:text-[#F4F3EE]"
          >
            <Printer className="h-3.5 w-3.5" />
            Print
          </button>
          <button
            type="button"
            onClick={() => onStartQuiz(sheet)}
            className="col-span-2 inline-flex items-center justify-center gap-1.5 rounded-full bg-[#141413] px-4 py-2 text-xs font-medium text-[#FAF9F6] transition hover:opacity-85 sm:col-span-1 dark:bg-[#F4F3EE] dark:text-[#141413]"
          >
            Start Quiz
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Quiet warning banner if a personal Gemini key failed and fell back */}
      {sheet.engineWarning && (
        <div className="no-print rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-4 py-2.5 font-mono text-[11px] text-[#92400E] dark:border-[#78350F]/60 dark:bg-[#78350F]/20 dark:text-[#FDE68A]">
          {sheet.engineWarning}
        </div>
      )}

      {/* Main Layout: Sticky Left Topic Index Sidebar (Laptop) + Wide Airy 1-Column Reading Pane */}
      <div className="lg:grid lg:grid-cols-[268px_minmax(0,1fr)] lg:items-start lg:gap-7">
        {/* Desktop Sticky Left Topic Index Sidebar */}
        {sheet.topics.length >= 1 && (
          <aside
            aria-label="Study sheet navigation"
            className="no-print hidden lg:sticky lg:top-20 lg:block"
          >
            <div className="rounded-2xl border border-[#E8E5DE] bg-[#FAF9F6]/90 p-4 dark:border-[#262623] dark:bg-[#141413]">
              {/* Prominent Reading Mode Switcher on Laptop */}
              {sheet.topics.length >= 2 && (
                <div
                  className="mb-3.5 grid grid-cols-2 rounded-full border border-[#E8E5DE] bg-white p-1 dark:border-[#262623] dark:bg-[#181816]"
                  role="tablist"
                  aria-label="Notes reading mode"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={viewMode === 'topic'}
                    onClick={() => handleSetViewMode('topic')}
                    className={`rounded-full px-2 py-1.5 font-mono text-[10px] font-medium transition ${
                      viewMode === 'topic'
                        ? 'bg-[#141413] text-[#FAF9F6] dark:bg-[#F4F3EE] dark:text-[#141413]'
                        : 'text-[#6B6964] hover:text-[#141413] dark:text-[#A19E97] dark:hover:text-[#F4F3EE]'
                    }`}
                  >
                    Topic wise
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={viewMode === 'full'}
                    onClick={() => handleSetViewMode('full')}
                    className={`rounded-full px-2 py-1.5 font-mono text-[10px] font-medium transition ${
                      viewMode === 'full'
                        ? 'bg-[#141413] text-[#FAF9F6] dark:bg-[#F4F3EE] dark:text-[#141413]'
                        : 'text-[#6B6964] hover:text-[#141413] dark:text-[#A19E97] dark:hover:text-[#F4F3EE]'
                    }`}
                  >
                    Full notes
                  </button>
                </div>
              )}

              {/* Progress bar */}
              <div className="mb-3">
                <div className="mb-1.5 flex items-center justify-between font-mono text-[10px] text-[#6B6964] dark:text-[#A19E97]">
                  <span className="uppercase tracking-[0.08em]">
                    {topicSearch ? `${totalMatchingTopics}/${sheet.topics.length} shown` : 'Topics'}
                  </span>
                  <span>
                    {doneCount}/{sheet.topics.length} done
                  </span>
                </div>
                <div className="h-[2px] w-full overflow-hidden rounded-full bg-[#E8E5DE] dark:bg-[#262623]">
                  <div
                    className="h-full bg-[#141413] transition-all duration-300 dark:bg-[#F4F3EE]"
                    style={{ width: `${readerProgressPct}%` }}
                  />
                </div>
              </div>

              {renderTopicIndexList()}
            </div>
          </aside>
        )}

        {/* Right Wide Airy Single-Column Study Sheet */}
        <div className="min-w-0 space-y-5">
          {/* Mobile / Tablet compact Mode Switcher + Searchable Topic Picker */}
          {sheet.topics.length >= 1 && (
            <div className="no-print space-y-2.5 lg:hidden">
              {sheet.topics.length >= 2 && (
                <div
                  className="inline-flex rounded-full border border-[#E8E5DE] bg-white p-1 dark:border-[#262623] dark:bg-[#181816]"
                  role="tablist"
                  aria-label="Notes reading mode"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={viewMode === 'topic'}
                    onClick={() => handleSetViewMode('topic')}
                    className={`rounded-full px-3.5 py-1.5 font-mono text-[11px] font-medium transition ${
                      viewMode === 'topic'
                        ? 'bg-[#141413] text-[#FAF9F6] dark:bg-[#F4F3EE] dark:text-[#141413]'
                        : 'text-[#6B6964] dark:text-[#A19E97]'
                    }`}
                  >
                    Topic wise
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={viewMode === 'full'}
                    onClick={() => handleSetViewMode('full')}
                    className={`rounded-full px-3.5 py-1.5 font-mono text-[11px] font-medium transition ${
                      viewMode === 'full'
                        ? 'bg-[#141413] text-[#FAF9F6] dark:bg-[#F4F3EE] dark:text-[#141413]'
                        : 'text-[#6B6964] dark:text-[#A19E97]'
                    }`}
                  >
                    Full notes
                  </button>
                </div>
              )}

              <div className="rounded-2xl border border-[#E8E5DE] bg-[#FAF9F6] dark:border-[#262623] dark:bg-[#141413]">
                <button
                  type="button"
                  onClick={() => setMobileIndexOpen((v) => !v)}
                  className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left"
                >
                  <span className="min-w-0 truncate font-mono text-[11px] text-[#141413] dark:text-[#F4F3EE]">
                    <span className="mr-1.5 text-[#96938D]">
                      {String(activeTopicIdx + 1).padStart(2, '0')}/{String(sheet.topics.length).padStart(2, '0')}
                    </span>
                    <span className="font-semibold">
                      {currentReaderTopic?.title || 'Browse topics'}
                    </span>
                  </span>
                  <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[10px] uppercase tracking-[0.06em] text-[#6B6964] dark:text-[#A19E97]">
                    Topics
                    {mobileIndexOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                  </span>
                </button>
                {mobileIndexOpen && (
                  <div className="border-t border-[#E8E5DE] p-3.5 dark:border-[#262623]">
                    {renderTopicIndexList()}
                  </div>
                )}
              </div>
            </div>
          )}

          <article
            ref={sheetRef}
            className="studio-card print-sheet overflow-x-clip rounded-2xl p-5 sm:rounded-3xl sm:p-10"
          >
            {/* Clean Editorial Sheet Header */}
            <header className="border-b border-[#E8E5DE] pb-5 sm:pb-6 dark:border-[#262623]">
              <p className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-[#96938D]">
                helpppp study sheet
                {sheet.level ? ` · ${sheet.level}` : ''}
                {sheet.branch ? ` · ${sheet.branch}` : ''}
                {sheet.semester ? ` · ${sheet.semester}` : ''}
                {sheet.moduleScope && sheet.moduleScope !== 'all' ? ` · mod ${sheet.moduleScope}` : ''}
                {sheet.studyLevel === 'zero'
                  ? ' · from 0'
                  : sheet.studyLevel === 'cram'
                    ? ' · last-night cram'
                    : sheet.studyLevel === 'basics'
                      ? ' · know basics'
                      : ''}
              </p>
              <h2 className="font-display mt-2.5 break-words text-[1.6rem] font-bold leading-tight tracking-[-0.03em] text-[#141413] sm:mt-3 sm:text-[2rem] dark:text-[#F4F3EE]">
                {sheet.title}
              </h2>
              <p className="mt-2 max-w-[68ch] break-words text-[14.5px] leading-[1.62] text-[#6B6964] dark:text-[#A19E97]">
                {sheet.oneLineOverview}
              </p>
            </header>

            {/* Key Takeaways & Formulas — clean collapsible strip in Topic mode, open in Full mode */}
            {cheatItems.length > 0 && (
              <section
                id="sheet-cheat-section"
                data-full-only="true"
                className="print-break-inside-avoid mt-5 scroll-mt-20 rounded-2xl border border-[#E8E5DE] bg-[#FAF9F6] p-4 sm:scroll-mt-24 dark:border-[#262623] dark:bg-[#111110]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setShowFullFormulas((v) => !v)}
                    className={`flex min-w-0 items-center gap-2 text-left ${!isTopicMode ? 'cursor-default' : 'cursor-pointer'}`}
                  >
                    <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-[#141413] dark:text-[#F4F3EE]">
                      Key takeaways &amp; formulas
                    </p>
                    <span className="font-mono text-[10px] text-[#96938D]">
                      {visibleCheatItems.length}
                    </span>
                    {isTopicMode && (
                      <span className="no-print text-[#96938D]">
                        {showFullFormulas ? (
                          <ChevronUp className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5" />
                        )}
                      </span>
                    )}
                  </button>

                  {(!isTopicMode || showFullFormulas) && (
                    <div className="no-print flex flex-wrap items-center gap-1.5">
                      {availableCheatKinds.length > 1 && (
                        <>
                          <button
                            type="button"
                            onClick={() => setCheatFilter('all')}
                            className={`rounded-full px-2.5 py-0.5 font-mono text-[9.5px] transition ${
                              cheatFilter === 'all'
                                ? 'bg-[#141413] text-[#FAF9F6] dark:bg-[#F4F3EE] dark:text-[#141413]'
                                : 'border border-[#E8E5DE] bg-white text-[#6B6964] hover:border-[#141413] dark:border-[#262623] dark:bg-[#181816] dark:text-[#A19E97]'
                            }`}
                          >
                            All
                          </button>
                          {availableCheatKinds.map((kind) => (
                            <button
                              key={kind}
                              type="button"
                              onClick={() => setCheatFilter(kind)}
                              className={`rounded-full px-2.5 py-0.5 font-mono text-[9.5px] transition ${
                                cheatFilter === kind
                                  ? 'bg-[#141413] text-[#FAF9F6] dark:bg-[#F4F3EE] dark:text-[#141413]'
                                  : 'border border-[#E8E5DE] bg-white text-[#6B6964] hover:border-[#141413] dark:border-[#262623] dark:bg-[#181816] dark:text-[#A19E97]'
                              }`}
                            >
                              {CHEAT_KIND_META[kind].filter}
                            </button>
                          ))}
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleCopyCheatSheet()}
                        className="inline-flex items-center gap-1 rounded-full border border-[#D2CEC4] bg-white px-2.5 py-0.5 font-mono text-[9.5px] text-[#141413] transition hover:border-[#141413] dark:border-[#3A3934] dark:bg-[#181816] dark:text-[#F4F3EE]"
                      >
                        {copiedCheat ? <Check className="h-2.5 w-2.5" /> : <Copy className="h-2.5 w-2.5" />}
                        {copiedCheat ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                  )}
                </div>

                <div
                  data-print-expand="true"
                  className={`${
                    isTopicMode && !showFullFormulas ? 'hidden print:grid' : 'mt-3.5 grid'
                  } gap-2.5 sm:grid-cols-2`}
                >
                  {visibleCheatItems.map((item, idx) => {
                    const topicIndex = item.topicId
                      ? sheet.topics.findIndex((t) => t.id === item.topicId)
                      : -1;
                    const matchedTopic = topicIndex >= 0 ? sheet.topics[topicIndex] : undefined;
                    const isMono = item.kind === 'formula' || item.kind === 'rule';

                    return (
                      <div
                        key={`${item.kind}-${idx}-${item.label}`}
                        className="flex min-w-0 flex-col rounded-xl border border-[#E8E5DE] bg-white p-3 dark:border-[#262623] dark:bg-[#181816]"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono text-[9px] font-semibold uppercase tracking-[0.1em] text-[#6B6964] dark:text-[#A19E97]">
                            {CHEAT_KIND_META[item.kind].badge}
                          </span>
                          {matchedTopic && (
                            <button
                              type="button"
                              onClick={() => jumpToTopic(topicIndex)}
                              className={`no-print inline-flex rounded-full px-2 py-0.5 font-mono text-[9px] font-medium transition hover:opacity-80 ${TAG_STYLES[matchedTopic.badgeColor]}`}
                            >
                              {String(topicIndex + 1).padStart(2, '0')} · {matchedTopic.moduleLabel}
                            </button>
                          )}
                        </div>
                        <p className="mt-1.5 break-words text-[12.5px] font-semibold leading-snug text-[#141413] dark:text-[#F4F3EE]">
                          {item.label}
                        </p>
                        <p
                          className={`mt-1 break-words leading-snug text-[#141413] dark:text-[#E8E5DC] ${
                            isMono
                              ? 'overflow-x-auto rounded-md bg-[#FAF9F6] px-2.5 py-1.5 font-mono text-[11px] dark:bg-[#111110]'
                              : 'text-[12px]'
                          }`}
                        >
                          {item.expression}
                        </p>
                        {item.note && (
                          <p className="mt-1 break-words text-[11px] leading-snug text-[#6B6964] dark:text-[#A19E97]">
                            {item.note}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {/* Focused Topic-mode top status row */}
            {isTopicMode && currentReaderTopic && (
              <div
                id="topic-reader-top"
                className="no-print mt-6 flex scroll-mt-20 flex-wrap items-center justify-between gap-2 pb-1 sm:scroll-mt-24"
              >
                <span className="font-mono text-[10.5px] font-medium uppercase tracking-[0.1em] text-[#96938D]">
                  Topic {String(activeTopicIdx + 1).padStart(2, '0')} of {String(sheet.topics.length).padStart(2, '0')}
                  <span className="ml-2 hidden text-[9.5px] normal-case tracking-normal sm:inline">
                    (use ← / → keys)
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => toggleTopicDone(currentReaderTopic.id)}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 font-mono text-[10.5px] font-medium transition ${
                    isCurrentDone
                      ? 'bg-[#ECFDF5] text-[#065F46] dark:bg-[#064E3B]/50 dark:text-[#A7F3D0]'
                      : 'border border-[#D2CEC4] bg-white text-[#6B6964] hover:border-[#141413] hover:text-[#141413] dark:border-[#3A3934] dark:bg-[#181816] dark:text-[#A19E97]'
                  }`}
                >
                  <Check className="h-3 w-3" />
                  {isCurrentDone ? 'Done' : 'Mark done'}
                </button>
              </div>
            )}

            {/* Airy Single-Column Topic Reading Stream (clean handbook hierarchy!) */}
            <section
              data-topic-grid="true"
              className="mt-5 flex flex-col divide-y divide-[#E8E5DE] sm:mt-6 dark:divide-[#262623]"
            >
              {sheet.topics.map((topic, idx) => {
                const isHiddenInTopicMode = isTopicMode && idx !== activeTopicIdx;
                const hasExamTips = Boolean(topic.examTrap || topic.examScoreTip || topic.memoryHook);
                const codeBadge = topic.codeExample?.verification?.label;

                return (
                  <div
                    key={topic.id}
                    id={topic.id}
                    data-topic-card="true"
                    className={`${isHiddenInTopicMode ? 'hidden print:flex ' : 'flex '}print-break-inside-avoid min-w-0 scroll-mt-24 flex-col py-7 first:pt-2 last:pb-2`}
                  >
                    {/* Top metadata + quiet actions */}
                    <div className="flex flex-wrap items-center justify-between gap-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-[11px] font-semibold text-[#141413] dark:text-[#F4F3EE]">
                          {String(idx + 1).padStart(2, '0')}
                        </span>
                        <span
                          className={`inline-flex rounded-full px-2.5 py-0.5 font-mono text-[10px] font-medium ${TAG_STYLES[topic.badgeColor]}`}
                        >
                          {topic.moduleLabel}
                        </span>
                        {topic.pyqPriority === 'high' && (
                          <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-[#9F1239] dark:text-[#FDA4AF]">
                            repeated pyq
                          </span>
                        )}
                        {topic.timestampRange && (
                          <span className="rounded-full border border-[#E8E5DE] bg-[#FAF9F6] px-2 py-0.5 font-mono text-[9.5px] text-[#6B6964] dark:border-[#262623] dark:bg-[#111110] dark:text-[#A19E97]">
                            {topic.timestampRange}
                          </span>
                        )}
                      </div>

                      <div className="no-print flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openTopicDrawer(idx)}
                          className="rounded-full border border-[#D2CEC4] px-3 py-1 font-mono text-[10px] font-medium text-[#141413] transition hover:bg-[#141413] hover:text-[#FAF9F6] dark:border-[#3A3934] dark:text-[#F4F3EE] dark:hover:bg-[#F4F3EE] dark:hover:text-[#141413]"
                        >
                          Teach me
                        </button>
                        {!isTopicMode && (
                          <button
                            type="button"
                            onClick={() => toggleTopicDone(topic.id)}
                            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 font-mono text-[10px] transition ${
                              doneTopicIds.includes(topic.id)
                                ? 'bg-[#ECFDF5] text-[#065F46] dark:bg-[#064E3B]/50 dark:text-[#A7F3D0]'
                                : 'border border-[#E8E5DE] text-[#6B6964] hover:border-[#141413] hover:text-[#141413] dark:border-[#262623] dark:text-[#A19E97]'
                            }`}
                          >
                            <Check className="h-2.5 w-2.5" />
                            {doneTopicIds.includes(topic.id) ? 'Done' : 'Mark'}
                          </button>
                        )}
                        {(topic.matchedPyqs?.length ?? 0) > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              scrollToAnchor(isTopicMode ? 'topic-inline-pyqs' : `pyq-${topic.id}`)
                            }
                            className="rounded-full border border-[#E8E5DE] px-2.5 py-1 font-mono text-[10px] text-[#6B6964] transition hover:border-[#141413] hover:text-[#141413] dark:border-[#262623] dark:text-[#A19E97]"
                          >
                            {topic.matchedPyqs!.length} PYQ{topic.matchedPyqs!.length === 1 ? '' : 's'}
                          </button>
                        )}
                        {(topic.youtubeSuggestions?.length ?? 0) > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              scrollToAnchor(isTopicMode ? 'topic-inline-videos' : `vid-${topic.id}`)
                            }
                            className="inline-flex items-center gap-1 rounded-full border border-[#E8E5DE] px-2.5 py-1 font-mono text-[10px] text-[#6B6964] transition hover:border-[#141413] hover:text-[#141413] dark:border-[#262623] dark:text-[#A19E97]"
                          >
                            <Play className="h-2.5 w-2.5 fill-current" />
                            Video
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Topic title */}
                    <h3 className="font-display mt-3.5 break-words text-[1.4rem] font-bold leading-snug tracking-[-0.025em] text-[#141413] sm:text-[1.55rem] dark:text-[#F4F3EE]">
                      {idx + 1}. {topic.title}
                    </h3>

                    {/* Summary prose (comfortable reading width!) */}
                    <p className="mt-2.5 max-w-[70ch] break-words text-[15px] leading-[1.68] text-[#33322F] dark:text-[#DEDBD3]">
                      {topic.summary}
                    </p>

                    {/* Everyday analogy callout */}
                    {topic.analogy && (
                      <p className="mt-4 max-w-[70ch] break-words rounded-xl border-l-2 border-[#141413] bg-[#FAF9F6] px-4 py-3 text-[13.5px] leading-[1.6] text-[#4F4D49] dark:border-[#F4F3EE] dark:bg-[#111110] dark:text-[#D5D2CA]">
                        <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.07em] text-[#141413] dark:text-[#F4F3EE]">
                          In simple words —
                        </span>{' '}
                        {topic.analogy}
                      </p>
                    )}

                    {/* Clean horizontal flow strip */}
                    {topic.flowSteps && topic.flowSteps.length > 0 && (
                      <div className="mt-4 flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-[#6B6964] dark:text-[#A19E97]">
                        {topic.flowSteps.map((step, i) => (
                          <span key={i} className="inline-flex items-center gap-1.5">
                            <span className="rounded-lg border border-[#E8E5DE] bg-white px-2.5 py-1 text-[#141413] dark:border-[#262623] dark:bg-[#181816] dark:text-[#F4F3EE]">
                              {step}
                            </span>
                            {i < topic.flowSteps!.length - 1 && (
                              <span className="text-[#96938D]">→</span>
                            )}
                          </span>
                        ))}
                      </div>
                    )}

                    {/* Key points */}
                    {topic.keyPoints.length > 0 && (
                      <ul className="mt-4 max-w-[70ch] space-y-2 text-[14.5px] leading-[1.62] text-[#33322F] dark:text-[#DEDBD3]">
                        {topic.keyPoints.map((pt, i) => (
                          <li key={i} className="flex min-w-0 gap-3">
                            <span className="mt-[0.58rem] h-1.5 w-1.5 shrink-0 rounded-full bg-[#96938D]" />
                            <span className="min-w-0 break-words">{pt}</span>
                          </li>
                        ))}
                      </ul>
                    )}

                    {/* Exact exam-ready definitions & formulas */}
                    {topic.definitionsOrFormulas.length > 0 && (
                      <div className="mt-4 space-y-2">
                        {topic.definitionsOrFormulas.map((def, i) => (
                          <div
                            key={i}
                            className="overflow-x-auto break-words rounded-xl border border-[#E8E5DE] bg-[#FAF9F6] px-4 py-2.5 font-mono text-[12px] leading-[1.58] text-[#141413] dark:border-[#262623] dark:bg-[#111110] dark:text-[#E8E5DC]"
                          >
                            {def}
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Sleek Hairline Progressive-Disclosure Sections */}
                    <div className="mt-5">
                      <DisclosureRow
                        icon={<GitBranch className="h-3.5 w-3.5" />}
                        title="Visual map & flow diagram"
                        badge="Diagram · Mind map"
                        isOpen={isSectionOpen(topic.id, 'diagram')}
                        onToggle={() => toggleSection(topic.id, 'diagram')}
                      >
                        <TopicDiagram topic={topic} topicNumber={idx + 1} />
                      </DisclosureRow>

                      {topic.codeExample && topic.codeExample.code && (
                        <DisclosureRow
                          icon={<Code2 className="h-3.5 w-3.5" />}
                          title={`Code walkthrough — ${topic.codeExample.title}`}
                          badge={codeBadge}
                          isOpen={isSectionOpen(topic.id, 'code')}
                          onToggle={() => toggleSection(topic.id, 'code')}
                        >
                          <CodeTraceBlock walkthrough={topic.codeExample} />
                        </DisclosureRow>
                      )}

                      {hasExamTips && (
                        <DisclosureRow
                          icon={<Lightbulb className="h-3.5 w-3.5" />}
                          title="Exam tips, traps & memory hook"
                          isOpen={isSectionOpen(topic.id, 'tips')}
                          onToggle={() => toggleSection(topic.id, 'tips')}
                        >
                          <div className="space-y-2.5 rounded-xl bg-[#FAF9F6] p-4 text-[13.5px] leading-[1.6] text-[#4F4D49] dark:bg-[#111110] dark:text-[#C7C4BC]">
                            {topic.examScoreTip && (
                              <p>
                                <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-[#141413] dark:text-[#F4F3EE]">
                                  Full marks —
                                </span>{' '}
                                {topic.examScoreTip}
                              </p>
                            )}
                            {topic.examTrap && (
                              <p>
                                <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-[#9F1239] dark:text-[#FDA4AF]">
                                  Watch out —
                                </span>{' '}
                                {topic.examTrap}
                              </p>
                            )}
                            {topic.memoryHook && (
                              <p>
                                <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-[#141413] dark:text-[#F4F3EE]">
                                  Remember —
                                </span>{' '}
                                {topic.memoryHook}
                              </p>
                            )}
                          </div>
                        </DisclosureRow>
                      )}
                    </div>
                  </div>
                );
              })}
            </section>

            {/* Active topic inline PYQs, videos & Previous/Next pager (Topic-wise mode) */}
            {isTopicMode && currentReaderTopic && (
              <div className="no-print mt-6 space-y-6">
                {(currentReaderTopic.matchedPyqs?.length ?? 0) > 0 && (
                  <div
                    id="topic-inline-pyqs"
                    className="scroll-mt-24 border-t border-[#E8E5DE] pt-5 dark:border-[#262623]"
                  >
                    <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-[#6B6964] dark:text-[#A19E97]">
                      PYQs for this topic ({currentReaderTopic.matchedPyqs!.length})
                    </p>
                    <ul className="mt-3 space-y-2.5">
                      {currentReaderTopic.matchedPyqs!.map((rq, idx) => (
                        <li key={idx} className="border-l-2 border-[#E8E5DE] pl-3 dark:border-[#262623]">
                          <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] uppercase tracking-[0.06em]">
                            <span className="font-semibold text-[#141413] dark:text-[#F4F3EE]">
                              {rq.frequency >= 2 ? `Repeated ${rq.frequency}×` : 'Library Match'}
                            </span>
                            <span className="text-[#96938D]">{rq.years.join(' / ')}</span>
                          </div>
                          <p className="mt-1 break-words text-[13.5px] leading-relaxed text-[#141413] dark:text-[#F4F3EE]">
                            {rq.question}
                          </p>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {(currentReaderTopic.youtubeSuggestions?.length ?? 0) > 0 && (
                  <div
                    id="topic-inline-videos"
                    className="scroll-mt-24 border-t border-[#E8E5DE] pt-5 dark:border-[#262623]"
                  >
                    <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-[#6B6964] dark:text-[#A19E97]">
                      Video lecture for this topic
                    </p>
                    <div className="mt-3 space-y-2.5">
                      {currentReaderTopic.youtubeSuggestions!.map((vid, idx) => (
                        <a
                          key={idx}
                          href={safeExternalUrl(vid.url)}
                          target="_blank"
                          rel="noreferrer"
                          className="flex items-start justify-between gap-3 rounded-xl border border-[#E8E5DE] bg-[#FAF9F6] p-3.5 transition hover:border-[#141413] dark:border-[#262623] dark:bg-[#111110] dark:hover:border-[#F4F3EE]"
                        >
                          <div className="min-w-0">
                            <p className="font-mono text-[10px] uppercase tracking-[0.06em] text-[#96938D]">
                              {vid.isSearchFallback ? 'YouTube search' : vid.channel || 'Video'}
                            </p>
                            <p className="mt-0.5 break-words font-display text-[14px] font-semibold leading-snug text-[#141413] dark:text-[#F4F3EE]">
                              {vid.title}
                            </p>
                            {vid.alsoCovers.length > 0 && (
                              <p className="mt-1 break-words text-[12px] text-[#92400E] dark:text-[#FDE68A]">
                                Also covers: {vid.alsoCovers.join(' · ')}
                              </p>
                            )}
                          </div>
                          <ExternalLink className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#96938D]" />
                        </a>
                      ))}
                    </div>
                  </div>
                )}

                {/* Previous / Next topic footer controls */}
                <div className="flex items-center justify-between gap-3 border-t border-[#E8E5DE] pt-5 dark:border-[#262623]">
                  <button
                    type="button"
                    disabled={activeTopicIdx <= 0}
                    onClick={() => jumpToTopic(Math.max(0, activeTopicIdx - 1))}
                    className="inline-flex min-h-[42px] items-center gap-1.5 rounded-full border border-[#D2CEC4] bg-white px-4 py-2 text-xs font-medium text-[#141413] transition hover:border-[#141413] disabled:opacity-35 dark:border-[#3A3934] dark:bg-[#181816] dark:text-[#F4F3EE]"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">
                      {activeTopicIdx > 0 ? sheet.topics[activeTopicIdx - 1].title.slice(0, 22) : 'Previous'}
                    </span>
                    <span className="sm:hidden">Previous</span>
                  </button>

                  {activeTopicIdx < sheet.topics.length - 1 ? (
                    <button
                      type="button"
                      onClick={() => jumpToTopic(activeTopicIdx + 1)}
                      className="inline-flex min-h-[42px] max-w-[60%] items-center gap-1.5 rounded-full bg-[#141413] px-5 py-2 text-xs font-medium text-[#FAF9F6] transition hover:opacity-85 dark:bg-[#F4F3EE] dark:text-[#141413]"
                    >
                      <span className="hidden truncate sm:inline">
                        Next: {sheet.topics[activeTopicIdx + 1].title.slice(0, 24)}
                      </span>
                      <span className="sm:hidden">Next topic</span>
                      <ArrowRight className="h-3.5 w-3.5 shrink-0" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onStartQuiz(sheet)}
                      className="inline-flex min-h-[42px] items-center gap-1.5 rounded-full bg-[#141413] px-5 py-2 text-xs font-medium text-[#FAF9F6] transition hover:opacity-85 dark:bg-[#F4F3EE] dark:text-[#141413]"
                    >
                      Start Quiz
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Repeated PYQ Analysis — strictly grouped by topic from our library */}
            {sheet.pyqAnalysis.searched && (
              <section
                id="sheet-pyq-section"
                data-full-only="true"
                className={`${isTopicMode ? 'hidden print:block ' : ''}print-break-inside-avoid mt-9 scroll-mt-24 border-t border-[#141413] pt-6 dark:border-[#F4F3EE]`}
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="font-display text-lg font-semibold tracking-[-0.02em] text-[#141413] dark:text-[#F4F3EE]">
                    Previous year questions by topic
                  </h3>
                  <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-[#96938D]">
                    {sheet.pyqAnalysis.foundCount} paper{sheet.pyqAnalysis.foundCount === 1 ? '' : 's'} checked
                  </span>
                </div>

                <p className="mt-1.5 break-words text-[13px] leading-relaxed text-[#6B6964] dark:text-[#A19E97]">
                  {sheet.pyqAnalysis.note}
                </p>

                {topicsWithPyqs.length > 0 ? (
                  <div className="mt-4 divide-y divide-[#E8E5DE] dark:divide-[#262623]">
                    {topicsWithPyqs.map((topic) => (
                      <div key={topic.id} id={`pyq-${topic.id}`} className="scroll-mt-24 py-4">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`inline-flex rounded-full px-2.5 py-0.5 font-mono text-[10px] font-medium ${TAG_STYLES[topic.badgeColor]}`}
                          >
                            {topic.moduleLabel}
                          </span>
                          <h4 className="font-display break-words text-sm font-semibold tracking-[-0.015em] text-[#141413] dark:text-[#F4F3EE]">
                            {topic.title}
                          </h4>
                        </div>
                        <ul className="mt-2.5 space-y-2.5">
                          {topic.matchedPyqs!.map((rq, idx) => (
                            <li key={idx} className="border-l-2 border-[#E8E5DE] pl-3 dark:border-[#262623]">
                              <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] uppercase tracking-[0.06em]">
                                <span className="font-semibold text-[#141413] dark:text-[#F4F3EE]">
                                  {rq.frequency >= 2 ? `Repeated ${rq.frequency}×` : 'Library Match'}
                                </span>
                                <span className="text-[#96938D]">{rq.years.join(' / ')}</span>
                              </div>
                              <p className="mt-0.5 break-words text-[13px] leading-relaxed text-[#141413] dark:text-[#F4F3EE]">
                                {rq.question}
                              </p>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  </div>
                ) : (
                  sheet.pyqAnalysis.repeatedQuestions.length > 0 && (
                    <div className="mt-4 space-y-3">
                      {sheet.pyqAnalysis.repeatedQuestions.slice(0, 6).map((rq, idx) => (
                        <div key={idx} className="border-l-2 border-[#E8E5DE] pl-3 dark:border-[#262623]">
                          <p className="font-mono text-[10px] uppercase tracking-[0.06em] text-[#96938D]">
                            {rq.frequency >= 2 ? `Repeated ${rq.frequency}×` : 'Match'} · {rq.years.join(' / ')}
                          </p>
                          <p className="mt-0.5 text-[13px] text-[#141413] dark:text-[#F4F3EE]">{rq.question}</p>
                        </div>
                      ))}
                    </div>
                  )
                )}

                {sheet.pyqAnalysis.repeatedQuestions.length === 0 && sheet.pyqAnalysis.webLinks.length > 0 && (
                  <div className="mt-4 grid gap-2 sm:grid-cols-2">
                    {sheet.pyqAnalysis.webLinks.map((link, idx) => (
                      <a
                        key={idx}
                        href={safeExternalUrl(link.url)}
                        target="_blank"
                        rel="noreferrer"
                        className="flex min-w-0 items-center justify-between gap-2 rounded-xl border border-[#E8E5DE] px-3.5 py-2.5 text-xs transition hover:border-[#141413] dark:border-[#262623] dark:hover:border-[#F4F3EE]"
                      >
                        <span className="truncate font-medium text-[#141413] dark:text-[#F4F3EE]">
                          {link.title}
                        </span>
                        <ExternalLink className="h-3 w-3 shrink-0 text-[#96938D]" />
                      </a>
                    ))}
                  </div>
                )}
              </section>
            )}

            {/* Recommended YouTube Lectures */}
            {topicsWithVideos.length > 0 && (
              <section
                id="sheet-video-section"
                className={`${isTopicMode ? 'hidden ' : ''}no-print mt-9 scroll-mt-24 border-t border-[#E8E5DE] pt-6 dark:border-[#262623]`}
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="font-display text-lg font-semibold tracking-[-0.02em] text-[#141413] dark:text-[#F4F3EE]">
                    Recommended YouTube lectures
                  </h3>
                  <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-[#96938D]">
                    extra topics flagged
                  </span>
                </div>

                <div className="mt-4 divide-y divide-[#E8E5DE] dark:divide-[#262623]">
                  {topicsWithVideos.map((topic) =>
                    topic.youtubeSuggestions!.map((vid, idx) => (
                      <div
                        key={`${topic.id}-${idx}`}
                        id={idx === 0 ? `vid-${topic.id}` : undefined}
                        className="flex scroll-mt-24 flex-col justify-between gap-3 py-4 sm:flex-row sm:items-start"
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`inline-flex rounded-full px-2 py-0.5 font-mono text-[10px] font-medium ${TAG_STYLES[topic.badgeColor]}`}
                            >
                              {topic.moduleLabel}
                            </span>
                            <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-[#96938D]">
                              {vid.isSearchFallback ? 'YouTube search' : vid.channel || 'Video'}
                            </span>
                          </div>

                          <a
                            href={safeExternalUrl(vid.url)}
                            target="_blank"
                            rel="noreferrer"
                            className="group inline-flex max-w-full items-center gap-1.5 font-display text-[15px] font-semibold leading-snug tracking-[-0.015em] text-[#141413] transition hover:underline dark:text-[#F4F3EE]"
                          >
                            <span className="line-clamp-1 min-w-0 break-words">{vid.title}</span>
                            <ExternalLink className="h-3.5 w-3.5 shrink-0 text-[#96938D] transition group-hover:text-[#141413] dark:group-hover:text-[#F4F3EE]" />
                          </a>

                          <p className="break-words text-[12px] leading-snug text-[#6B6964] dark:text-[#A19E97]">
                            <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-[#141413] dark:text-[#F4F3EE]">
                              Covers —
                            </span>{' '}
                            {vid.matchesTopic}
                          </p>

                          {vid.alsoCovers.length > 0 ? (
                            <p className="break-words text-[12px] leading-snug text-[#6B6964] dark:text-[#A19E97]">
                              <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-[#92400E] dark:text-[#FDE68A]">
                                Also covers —
                              </span>{' '}
                              {vid.alsoCovers.join(' · ')}
                            </p>
                          ) : (
                            <p className="break-words font-mono text-[10.5px] text-[#96938D]">
                              {vid.matchNote}
                            </p>
                          )}
                        </div>

                        <a
                          href={safeExternalUrl(vid.url)}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex shrink-0 items-center gap-1.5 self-start rounded-full border border-[#D2CEC4] bg-white px-3.5 py-1.5 font-mono text-[10px] uppercase tracking-[0.06em] text-[#141413] transition hover:border-[#141413] dark:border-[#3A3934] dark:bg-[#181816] dark:text-[#F4F3EE] dark:hover:border-[#F4F3EE]"
                        >
                          <Play className="h-2.5 w-2.5 fill-current" />
                          {vid.isSearchFallback ? 'Open search' : 'Watch'}
                        </a>
                      </div>
                    )),
                  )}
                </div>
              </section>
            )}

            {/* Verified Subject-Matched YouTube Playlists & One-Shot Videos */}
            {sheet.recommendedVideos && sheet.recommendedVideos.length > 0 && (
              <section
                data-full-only="true"
                className={`${isTopicMode ? 'hidden print:block ' : ''}print-break-inside-avoid mt-9 border-t border-[#E8E5DE] pt-6 dark:border-[#262623]`}
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="font-display text-lg font-semibold tracking-[-0.02em] text-[#141413] dark:text-[#F4F3EE]">
                    Verified YouTube playlists &amp; videos
                  </h3>
                  <span className="break-words font-mono text-[10px] uppercase tracking-[0.08em] text-[#96938D]">
                    Strictly matched to {sheet.subject || sheet.title}
                  </span>
                </div>

                <div className="mt-4 divide-y divide-[#E8E5DE] dark:divide-[#262623]">
                  {sheet.recommendedVideos.map((vid, idx) => (
                    <a
                      key={idx}
                      href={safeExternalUrl(vid.url)}
                      target="_blank"
                      rel="noreferrer"
                      className="group flex items-start justify-between gap-4 py-3.5 transition hover:opacity-80"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] uppercase tracking-[0.08em] text-[#96938D]">
                          <span className="break-words">
                            {vid.kind === 'playlist'
                              ? 'Full Playlist'
                              : vid.fromPlaylist
                                ? 'From Playlist'
                                : 'Topic Video'}{' '}
                            · {vid.channel}
                            {vid.topicLabel ? ` · ${vid.topicLabel}` : ''}
                          </span>
                          {vid.timestampRange && (
                            <span className="rounded-full bg-[#141413] px-2 py-0.5 text-[9.5px] font-semibold tracking-[0.04em] text-[#FAF9F6] dark:bg-[#F4F3EE] dark:text-[#141413]">
                              Watch {vid.timestampRange}
                            </span>
                          )}
                        </div>
                        <p className="mt-1 break-words text-[13.5px] font-semibold leading-snug text-[#141413] group-hover:underline group-hover:underline-offset-4 dark:text-[#F4F3EE]">
                          {vid.title}
                        </p>
                        <p className="mt-0.5 break-words text-[12px] leading-snug text-[#6B6964] dark:text-[#A19E97]">
                          {vid.note}
                          {vid.queryUsed ? ` (${vid.queryUsed})` : ''}
                        </p>
                      </div>
                      <ExternalLink className="mt-1 h-3.5 w-3.5 shrink-0 text-[#96938D]" />
                    </a>
                  ))}
                </div>
              </section>
            )}
          </article>

          {/* Bottom Quiz Invite */}
          <button
            type="button"
            onClick={() => onStartQuiz(sheet)}
            className="no-print studio-card studio-lift flex w-full items-center justify-between gap-4 rounded-2xl px-5 py-4 text-left sm:px-6 sm:py-5"
          >
            <div className="min-w-0">
              <p className="font-display text-[15px] font-semibold tracking-[-0.02em] text-[#141413] sm:text-base dark:text-[#F4F3EE]">
                Quiz yourself strictly from these notes
              </p>
              <p className="mt-0.5 text-[13px] text-[#6B6964] dark:text-[#A19E97]">
                Wrong answers quote your own PDF verbatim — zero outside info.
              </p>
            </div>
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#141413] text-[#FAF9F6] dark:bg-[#F4F3EE] dark:text-[#141413]">
              <ArrowRight className="h-4 w-4" />
            </span>
          </button>
        </div>
      </div>

      {/* Slide-Over Teaching Drawer (Bottom sheet on mobile, right drawer on desktop) */}
      {selectedTopic &&
        selectedTopicIndex !== null &&
        createPortal(
          <div
            className="no-print fixed inset-0 z-50 flex items-end justify-center bg-[#141413]/30 backdrop-blur-[2px] sm:items-stretch sm:justify-end sm:bg-[#141413]/25 dark:bg-black/60 sm:dark:bg-black/55"
            onClick={() => setSelectedTopicIndex(null)}
          >
            <aside
              role="dialog"
              aria-modal="true"
              aria-label={selectedTopic.title}
              className="pb-safe-lg flex max-h-[92dvh] w-full flex-col rounded-t-3xl border-t border-[#E8E5DE] bg-[#FAF9F6] px-5 pt-3 shadow-2xl sm:h-[100dvh] sm:max-h-[100dvh] sm:max-w-lg sm:rounded-none sm:border-l sm:border-t-0 sm:p-7 dark:border-[#262623] dark:bg-[#141413]"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="mx-auto mb-3 h-1 w-10 shrink-0 rounded-full bg-[#D2CEC4] sm:hidden dark:bg-[#3A3934]" />

              <div className="flex shrink-0 items-start justify-between gap-3 border-b border-[#E8E5DE] pb-3.5 sm:gap-4 sm:pb-4 dark:border-[#262623]">
                <div className="min-w-0">
                  <p className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-[#96938D]">
                    Topic {String(selectedTopicIndex + 1).padStart(2, '0')} of{' '}
                    {String(sheet.topics.length).padStart(2, '0')} · {selectedTopic.moduleLabel}
                  </p>
                  <h2 className="font-display mt-1 break-words text-[1.18rem] font-bold leading-snug tracking-[-0.025em] text-[#141413] sm:mt-1.5 sm:text-xl dark:text-[#F4F3EE]">
                    {selectedTopic.title}
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedTopicIndex(null)}
                  className="shrink-0 rounded-full p-2 text-[#6B6964] transition hover:bg-[#ECEAE3] hover:text-[#141413] dark:hover:bg-[#232320] dark:hover:text-[#F4F3EE]"
                  aria-label="Close teaching drawer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="no-scrollbar mt-3.5 flex shrink-0 flex-nowrap items-center gap-2 overflow-x-auto pb-0.5 sm:mt-4 sm:flex-wrap sm:overflow-visible sm:pb-0">
                <button
                  type="button"
                  disabled={explainLoading}
                  onClick={() => void requestExplanation(selectedTopic, 'detail')}
                  className={`shrink-0 whitespace-nowrap rounded-full px-3.5 py-2 font-mono text-[11px] transition disabled:opacity-50 sm:py-1.5 ${
                    activeExplanation?.mode !== 'extend'
                      ? 'bg-[#141413] text-[#FAF9F6] dark:bg-[#F4F3EE] dark:text-[#141413]'
                      : 'border border-[#E8E5DE] bg-white text-[#6B6964] hover:border-[#141413] dark:border-[#262623] dark:bg-[#181816] dark:text-[#A19E97]'
                  }`}
                >
                  <span className="sm:hidden">Teach in detail</span>
                  <span className="hidden sm:inline">Teach me in detail</span>
                </button>
                <button
                  type="button"
                  disabled={explainLoading}
                  onClick={() => void requestExplanation(selectedTopic, 'extend')}
                  className={`shrink-0 whitespace-nowrap rounded-full px-3.5 py-2 font-mono text-[11px] transition disabled:opacity-50 sm:py-1.5 ${
                    activeExplanation?.mode === 'extend'
                      ? 'bg-[#141413] text-[#FAF9F6] dark:bg-[#F4F3EE] dark:text-[#141413]'
                      : 'border border-[#E8E5DE] bg-white text-[#6B6964] hover:border-[#141413] dark:border-[#262623] dark:bg-[#181816] dark:text-[#A19E97]'
                  }`}
                >
                  <span className="sm:hidden">Simpler &amp; deeper</span>
                  <span className="hidden sm:inline">Extend (simpler &amp; deeper)</span>
                </button>
              </div>

              <div className="mt-4 min-w-0 flex-1 space-y-5 overflow-x-hidden overflow-y-auto overscroll-contain pr-2.5 sm:mt-5 sm:pr-2">
                {explainLoading ? (
                  <div className="flex flex-col items-center justify-center py-14 text-center text-[#96938D] sm:py-16">
                    <Loader2 className="h-5 w-5 animate-spin text-[#141413] dark:text-[#F4F3EE]" />
                    <p className="mt-3 font-mono text-[11px]">Breaking this topic down clearly…</p>
                  </div>
                ) : explainError ? (
                  <p className="font-mono text-xs text-[#9B2C2C] dark:text-[#F87171]">{explainError}</p>
                ) : activeExplanation ? (
                  <div className="animate-studio-in space-y-5">
                    <div>
                      <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-[#96938D]">
                        In plain English
                      </p>
                      <p className="mt-1.5 break-words text-[15px] leading-[1.62] text-[#141413] sm:text-[14px] sm:leading-relaxed dark:text-[#F4F3EE]">
                        {activeExplanation.simpleIntro}
                      </p>
                    </div>

                    <div className="rounded-2xl border border-[#E8E5DE] bg-white p-4 dark:border-[#262623] dark:bg-[#181816]">
                      <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-[#96938D]">
                        Think of it like…
                      </p>
                      <p className="mt-1.5 break-words text-[14.5px] leading-[1.6] text-[#4F4D49] sm:text-[13px] sm:leading-relaxed dark:text-[#D5D2CA]">
                        {activeExplanation.newAnalogy}
                      </p>
                    </div>

                    <div>
                      <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-[#96938D]">
                        Step by step
                      </p>
                      <ol className="mt-2 space-y-2.5 sm:space-y-2">
                        {activeExplanation.stepByStep.map((step, i) => (
                          <li
                            key={i}
                            className="flex min-w-0 gap-3 text-[14.5px] leading-[1.6] text-[#33322F] sm:text-[13px] sm:leading-relaxed dark:text-[#DEDBD3]"
                          >
                            <span className="mt-0.5 shrink-0 font-mono text-[10.5px] font-semibold text-[#96938D]">
                              {String(i + 1).padStart(2, '0')}
                            </span>
                            <span className="min-w-0 break-words">{step}</span>
                          </li>
                        ))}
                      </ol>
                    </div>

                    <div className="rounded-2xl bg-[#F2F0EA] p-4 dark:bg-[#1C1C1A]">
                      <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-[#6B6964] dark:text-[#A19E97]">
                        Worked example
                      </p>
                      <p className="mt-1.5 overflow-x-auto whitespace-pre-wrap break-words font-mono text-[13px] leading-[1.6] text-[#141413] sm:text-[12px] sm:leading-relaxed dark:text-[#F4F3EE]">
                        {activeExplanation.workedExample}
                      </p>
                    </div>

                    <div className="space-y-4 border-t border-[#E8E5DE] pt-4 text-[14px] leading-[1.6] sm:text-[13px] dark:border-[#262623]">
                      <div>
                        <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-[#96938D]">
                          Common mix-up
                        </p>
                        <p className="mt-1 break-words text-[#4F4D49] dark:text-[#C7C4BC]">
                          {activeExplanation.commonConfusion.replace(/\s*(?:->|=>|→)\s*/g, ', ')}
                        </p>
                      </div>

                      <div>
                        <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-[#96938D]">
                          How to write this in the exam
                        </p>
                        {(() => {
                          const lines = parseCleanLines(activeExplanation.examReadyAnswer);
                          if (lines.length <= 1) {
                            return (
                              <p className="mt-1 break-words text-[#141413] dark:text-[#F4F3EE]">
                                {lines[0] || activeExplanation.examReadyAnswer}
                              </p>
                            );
                          }
                          return (
                            <ol className="mt-2 space-y-2 rounded-xl border border-[#E8E5DE] bg-white p-3.5 dark:border-[#262623] dark:bg-[#181816]">
                              {lines.map((line, idx) => (
                                <li
                                  key={idx}
                                  className="flex min-w-0 items-start gap-2.5 text-[13.5px] leading-snug text-[#141413] sm:text-[12.5px] dark:text-[#F4F3EE]"
                                >
                                  <span className="mt-0.5 shrink-0 font-mono text-[10px] font-semibold text-[#96938D]">
                                    {String(idx + 1).padStart(2, '0')}
                                  </span>
                                  <span className="min-w-0 break-words">{line}</span>
                                </li>
                              ))}
                            </ol>
                          );
                        })()}
                      </div>
                    </div>

                    <p className="font-mono text-[10px] uppercase tracking-[0.08em] text-[#96938D]">
                      Explained via{' '}
                      {activeExplanation.engineUsed === 'gemini'
                        ? 'Gemini'
                        : activeExplanation.engineUsed === 'workers-ai'
                          ? 'Cloudflare Workers AI'
                          : 'Smart Local Tutor'}
                    </p>
                  </div>
                ) : null}
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!selectedTopic) return;
                  void requestExplanation(selectedTopic, 'extend', doubtInput);
                }}
                className="mt-3.5 flex shrink-0 items-center gap-2 border-t border-[#E8E5DE] pt-3.5 sm:mt-4 sm:pt-4 dark:border-[#262623]"
              >
                <input
                  type="text"
                  value={doubtInput}
                  onChange={(e) => setDoubtInput(e.target.value)}
                  placeholder="Ask a specific doubt…"
                  className="min-w-0 flex-1 rounded-full border border-[#E8E5DE] bg-white px-4 py-2.5 text-base text-[#141413] placeholder:text-[#96938D] focus:border-[#141413] focus:outline-none sm:text-xs dark:border-[#262623] dark:bg-[#181816] dark:text-[#F4F3EE] dark:focus:border-[#F4F3EE]"
                />
                <button
                  type="submit"
                  disabled={explainLoading}
                  className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#141413] text-[#FAF9F6] transition hover:opacity-85 disabled:opacity-50 sm:h-9 sm:w-9 dark:bg-[#F4F3EE] dark:text-[#141413]"
                  aria-label="Send doubt"
                >
                  <ArrowRight className="h-4 w-4" />
                </button>
              </form>
            </aside>
          </div>,
          document.body,
        )}
    </div>
  );
}
