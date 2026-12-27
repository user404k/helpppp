import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Bookmark,
  BrainCircuit,
  Download,
  FileText,
  FolderOpen,
  KeyRound,
  Moon,
  NotebookPen,
  Search,
  Sun,
  Timer,
  X,
} from 'lucide-react';
import type { StudyNotesSheet } from '../../shared/types';

export interface PaletteAction {
  id: string;
  group: string;
  label: string;
  hint?: string;
  icon: typeof Search;
  onSelect: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  isDark: boolean;
  activeSheet: StudyNotesSheet | null;
  onNavigate: (tab: 'word-to-pdf' | 'notes' | 'quiz' | 'library') => void;
  onToggleTheme: () => void;
  onOpenSaved: () => void;
  onOpenKeyDrawer: () => void;
  onToggleTimer: () => void;
  onExportMarkdown: () => void;
  onExportAnki: () => void;
  onJumpToTopic: (topicId: string) => void;
}

export function CommandPalette({
  open,
  onClose,
  isDark,
  activeSheet,
  onNavigate,
  onToggleTheme,
  onOpenSaved,
  onOpenKeyDrawer,
  onToggleTimer,
  onExportMarkdown,
  onExportAnki,
  onJumpToTopic,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const actions = useMemo<PaletteAction[]>(() => {
    const list: PaletteAction[] = [
      { id: 'nav-convert', group: 'Navigate', label: 'Convert Word & PPT to PDF', hint: '01', icon: FileText, onSelect: () => onNavigate('word-to-pdf') },
      { id: 'nav-notes', group: 'Navigate', label: 'Open Notes Studio', hint: '02', icon: NotebookPen, onSelect: () => onNavigate('notes') },
      { id: 'nav-quiz', group: 'Navigate', label: 'Open Quiz & Flashcards', hint: '03', icon: BrainCircuit, onSelect: () => onNavigate('quiz') },
      { id: 'nav-library', group: 'Navigate', label: 'Open Community Library', hint: '04', icon: FolderOpen, onSelect: () => onNavigate('library') },
      { id: 'tool-timer', group: 'Study Tools', label: 'Toggle Focus Timer (Pomodoro)', hint: '25m', icon: Timer, onSelect: onToggleTimer },
      { id: 'tool-saved', group: 'Study Tools', label: 'Open Saved sheets', icon: Bookmark, onSelect: onOpenSaved },
      { id: 'tool-key', group: 'Study Tools', label: 'Gemini API key settings', icon: KeyRound, onSelect: onOpenKeyDrawer },
      {
        id: 'tool-theme',
        group: 'Study Tools',
        label: isDark ? 'Switch to Warm Studio Paper (light)' : 'Switch to Obsidian paper (dark)',
        icon: isDark ? Sun : Moon,
        onSelect: onToggleTheme,
      },
    ];

    if (activeSheet) {
      list.push(
        {
          id: 'export-md',
          group: 'Export Active Sheet',
          label: 'Export notes as Markdown (.md)',
          hint: 'Notion / Obsidian',
          icon: Download,
          onSelect: onExportMarkdown,
        },
        {
          id: 'export-anki',
          group: 'Export Active Sheet',
          label: 'Export Anki Flashcards (.csv)',
          hint: 'Anki / Quizlet',
          icon: Download,
          onSelect: onExportAnki,
        },
      );
      activeSheet.topics.forEach((t, idx) => {
        list.push({
          id: `topic-${t.id}`,
          group: 'Active Sheet Topics',
          label: `${String(idx + 1).padStart(2, '0')} · ${t.title}`,
          hint: t.moduleLabel,
          icon: NotebookPen,
          onSelect: () => onJumpToTopic(t.id),
        });
      });
    }
    return list;
  }, [
    activeSheet,
    isDark,
    onExportAnki,
    onExportMarkdown,
    onJumpToTopic,
    onNavigate,
    onOpenKeyDrawer,
    onOpenSaved,
    onToggleTheme,
    onToggleTimer,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions;
    return actions.filter((a) => `${a.label} ${a.group} ${a.hint ?? ''}`.toLowerCase().includes(q));
  }, [actions, query]);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIndex(0);
    window.setTimeout(() => inputRef.current?.focus(), 10);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((i) => Math.min(filtered.length - 1, i + 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((i) => Math.max(0, i - 1));
      } else if (e.key === 'Enter' && filtered[activeIndex]) {
        e.preventDefault();
        filtered[activeIndex].onSelect();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, filtered, activeIndex, onClose]);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="no-print fixed inset-0 z-[55] flex items-start justify-center bg-[#141413]/30 p-4 pt-[12vh] backdrop-blur-[2px] dark:bg-black/60"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        className="studio-card flex max-h-[68dvh] w-full max-w-lg flex-col overflow-hidden rounded-2xl shadow-2xl animate-studio-in"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 border-b border-[#E8E5DE] px-4 py-3.5 dark:border-[#262623]">
          <Search className="h-4 w-4 shrink-0 text-[#96938D]" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            placeholder="Jump to a tool, topic, or export…"
            className="min-w-0 flex-1 bg-transparent text-sm text-[#141413] placeholder:text-[#96938D] focus:outline-none dark:text-[#F4F3EE]"
          />
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-[#96938D] transition hover:text-[#141413] dark:hover:text-[#F4F3EE]"
            aria-label="Close command palette"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <p className="py-10 text-center font-mono text-xs text-[#96938D]">
              No matching commands or topics.
            </p>
          ) : (
            filtered.map((item, idx) => {
              const Icon = item.icon;
              const active = idx === activeIndex;
              const showGroup = idx === 0 || filtered[idx - 1].group !== item.group;
              return (
                <div key={item.id}>
                  {showGroup && (
                    <p className="px-3 pb-1 pt-2.5 font-mono text-[9.5px] font-semibold uppercase tracking-[0.12em] text-[#96938D]">
                      {item.group}
                    </p>
                  )}
                  <button
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => {
                      item.onSelect();
                      onClose();
                    }}
                    className={`flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left text-[13px] transition ${
                      active
                        ? 'bg-[#F2EFE9] text-[#141413] dark:bg-[#22221F] dark:text-[#F4F3EE]'
                        : 'text-[#4F4D49] hover:bg-[#F5F3EE] dark:text-[#A19E97]'
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <Icon className="h-3.5 w-3.5 shrink-0 opacity-70" />
                      <span className="truncate font-medium">{item.label}</span>
                    </span>
                    {item.hint && (
                      <span className="shrink-0 font-mono text-[10px] text-[#96938D]">
                        {item.hint}
                      </span>
                    )}
                  </button>
                </div>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[#E8E5DE] px-4 py-2 font-mono text-[10px] text-[#96938D] dark:border-[#262623]">
          <span>↑↓ navigate · ↵ select · esc close</span>
          <span>⌘K</span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
