import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Download, RotateCcw, Shuffle } from 'lucide-react';
import type { StudyNotesSheet } from '../../shared/types';
import { exportSheetAsAnkiCsv } from '../lib/exports';

interface FlashcardItem {
  id: string;
  tag: string;
  front: string;
  sublabel: string;
  summary: string;
  bullets: string[];
  hook?: string;
  trap?: string;
}

interface FlashcardsModeProps {
  sheet: StudyNotesSheet;
  onExit: () => void;
}

function buildDeck(sheet: StudyNotesSheet): FlashcardItem[] {
  const cards: FlashcardItem[] = [];
  for (const topic of sheet.topics) {
    cards.push({
      id: `topic-${topic.id}`,
      tag: topic.moduleLabel,
      front: topic.title,
      sublabel: topic.pyqPriority === 'high' ? 'High PYQ priority · recall key points' : 'Recall core idea, rules & traps',
      summary: topic.summary,
      bullets: [...topic.definitionsOrFormulas.slice(0, 2), ...topic.keyPoints.slice(0, 3)],
      hook: topic.memoryHook,
      trap: topic.examTrap,
    });
  }

  for (const [idx, item] of (sheet.cheatSheet ?? []).entries()) {
    if (item.kind === 'formula' || item.kind === 'definition' || item.kind === 'rule') {
      cards.push({
        id: `cheat-${idx}`,
        tag: item.kind.toUpperCase(),
        front: item.label,
        sublabel: `Recall the ${item.kind}`,
        summary: item.expression,
        bullets: item.note ? [item.note] : [],
      });
    }
  }
  return cards;
}

export function FlashcardsMode({ sheet, onExit }: FlashcardsModeProps) {
  const baseDeck = useMemo(() => buildDeck(sheet), [sheet]);
  const [queue, setQueue] = useState<FlashcardItem[]>(() => baseDeck);
  const [masteredIds, setMasteredIds] = useState<string[]>([]);
  const [flipped, setFlipped] = useState(false);
  const [totalRatings, setTotalRatings] = useState(0);
  const [exportedCount, setExportedCount] = useState<number | null>(null);

  const current = queue[0];
  const isDone = queue.length === 0;
  const masteryPct =
    baseDeck.length > 0 ? Math.round((masteredIds.length / baseDeck.length) * 100) : 100;

  const rateCard = useCallback(
    (rating: 'again' | 'good' | 'easy') => {
      if (!current) return;
      setTotalRatings((n) => n + 1);
      setFlipped(false);

      setQueue((prev) => {
        const [, ...rest] = prev;
        if (rating === 'again') {
          // Re-insert 2 cards later so the student actively recalls it again shortly
          const insertAt = Math.min(2, rest.length);
          const next = [...rest];
          next.splice(insertAt, 0, current);
          return next;
        }
        if (rating === 'good') {
          // One more quick confirmation only if deck has >= 4 cards? Keep snappy: mark mastered on Good or Easy!
          return rest;
        }
        return rest;
      });

      if (rating !== 'again') {
        setMasteredIds((prev) => (prev.includes(current.id) ? prev : [...prev, current.id]));
      }
    },
    [current],
  );

  const shuffleDeck = () => {
    const copy = [...queue];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    setQueue(copy);
    setFlipped(false);
  };

  const restartDeck = () => {
    setQueue(baseDeck);
    setMasteredIds([]);
    setFlipped(false);
    setTotalRatings(0);
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.code === 'Space' && current) {
        e.preventDefault();
        setFlipped((f) => !f);
      } else if (flipped && current) {
        if (e.key === '1') rateCard('again');
        if (e.key === '2') rateCard('good');
        if (e.key === '3') rateCard('easy');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [current, flipped, rateCard]);

  if (baseDeck.length === 0) {
    return (
      <section className="mx-auto max-w-xl py-16 text-center">
        <p className="font-mono text-xs text-[#96938D]">No cards available for this sheet yet.</p>
        <button
          type="button"
          onClick={onExit}
          className="mt-5 rounded-full bg-[#141413] px-5 py-2.5 text-xs font-medium text-[#FAF9F6] dark:bg-[#F4F3EE] dark:text-[#141413]"
        >
          Back
        </button>
      </section>
    );
  }

  return (
    <section className="mx-auto max-w-2xl space-y-6 animate-studio-in">
      {/* Minimal top bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onExit}
          className="inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.08em] text-[#6B6964] transition hover:text-[#141413] dark:text-[#A19E97] dark:hover:text-[#F4F3EE]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Quiz
        </button>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={shuffleDeck}
            disabled={isDone}
            className="inline-flex items-center gap-1.5 rounded-full border border-[#D2CEC4] bg-white px-3.5 py-1.5 font-mono text-[10.5px] text-[#141413] transition hover:border-[#141413] disabled:opacity-40 dark:border-[#3A3934] dark:bg-[#181816] dark:text-[#F4F3EE]"
          >
            <Shuffle className="h-3 w-3" />
            Shuffle
          </button>
          <button
            type="button"
            onClick={() => setExportedCount(exportSheetAsAnkiCsv(sheet))}
            className="inline-flex items-center gap-1.5 rounded-full border border-[#D2CEC4] bg-white px-3.5 py-1.5 font-mono text-[10.5px] text-[#141413] transition hover:border-[#141413] dark:border-[#3A3934] dark:bg-[#181816] dark:text-[#F4F3EE]"
          >
            <Download className="h-3 w-3" />
            {exportedCount !== null ? `Exported ${exportedCount}` : 'Anki CSV'}
          </button>
        </div>
      </div>

      {/* Mastery progress hairline */}
      <div className="space-y-2">
        <div className="flex items-center justify-between font-mono text-[11px] uppercase tracking-[0.08em] text-[#96938D]">
          <span>
            {masteredIds.length} / {baseDeck.length} mastered
          </span>
          <span>{queue.length} left</span>
        </div>
        <div className="h-[2px] w-full bg-[#E8E5DE] dark:bg-[#262623]">
          <div
            className="h-full bg-[#141413] transition-all duration-300 dark:bg-[#F4F3EE]"
            style={{ width: `${masteryPct}%` }}
          />
        </div>
      </div>

      {isDone ? (
        <div className="studio-card rounded-3xl p-8 text-center sm:p-12">
          <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-[#96938D]">
            Deck cleared
          </p>
          <p className="font-display mt-3 text-5xl font-bold tracking-[-0.04em] text-[#141413] dark:text-[#F4F3EE]">
            100%
          </p>
          <p className="mt-2 text-[14px] text-[#6B6964] dark:text-[#A19E97]">
            Mastered {baseDeck.length} cards in {totalRatings} reviews.
          </p>
          <div className="mt-7 flex flex-wrap justify-center gap-2.5">
            <button
              type="button"
              onClick={restartDeck}
              className="inline-flex items-center gap-2 rounded-full bg-[#141413] px-5 py-2.5 text-xs font-medium text-[#FAF9F6] transition hover:opacity-85 dark:bg-[#F4F3EE] dark:text-[#141413]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Review again
            </button>
            <button
              type="button"
              onClick={onExit}
              className="rounded-full border border-[#D2CEC4] px-5 py-2.5 text-xs font-medium text-[#141413] transition hover:border-[#141413] dark:border-[#3A3934] dark:text-[#F4F3EE]"
            >
              Try AI Quiz
            </button>
          </div>
        </div>
      ) : (
        current && (
          <div className="space-y-4">
            {/* Tactile flip card */}
            <button
              type="button"
              onClick={() => setFlipped((f) => !f)}
              className="studio-card studio-lift flex min-h-[290px] w-full flex-col justify-between rounded-3xl p-6 text-left sm:min-h-[340px] sm:p-10"
              aria-label={flipped ? 'Show front of flashcard' : 'Reveal answer'}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-[#96938D]">
                  {current.tag}
                </span>
                <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-[#96938D]">
                  {flipped ? 'Answer' : 'Prompt'}
                </span>
              </div>

              {!flipped ? (
                <div className="my-auto py-8 text-center">
                  <h2 className="font-display text-2xl font-bold leading-tight tracking-[-0.03em] text-[#141413] sm:text-3xl dark:text-[#F4F3EE]">
                    {current.front}
                  </h2>
                  <p className="mt-3 font-mono text-[11px] text-[#96938D]">
                    {current.sublabel}
                  </p>
                </div>
              ) : (
                <div className="my-auto space-y-4 py-4">
                  <p className="font-display text-lg font-semibold leading-snug tracking-[-0.02em] text-[#141413] sm:text-xl dark:text-[#F4F3EE]">
                    {current.front}
                  </p>
                  <p className="text-[14px] leading-relaxed text-[#4F4D49] dark:text-[#C7C4BC]">
                    {current.summary}
                  </p>
                  {current.bullets.length > 0 && (
                    <ul className="space-y-1.5 border-t border-[#E8E5DE] pt-3 text-[13px] leading-relaxed text-[#141413] dark:border-[#262623] dark:text-[#F4F3EE]">
                      {current.bullets.map((b, i) => (
                        <li key={i} className="flex items-start gap-2">
                          <span className="mt-2 h-1 w-1 shrink-0 rounded-full bg-[#141413] dark:bg-[#F4F3EE]" />
                          <span>{b}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {current.hook && (
                    <p className="font-mono text-[11px] text-[#6B6964] dark:text-[#A19E97]">
                      Hook: {current.hook}
                    </p>
                  )}
                  {current.trap && (
                    <p className="font-mono text-[11px] text-[#9F1239] dark:text-[#FECDD3]">
                      Trap: {current.trap}
                    </p>
                  )}
                </div>
              )}

              <p className="text-center font-mono text-[10px] text-[#96938D]">
                {flipped ? 'Rate how well you knew it' : 'Tap card or press Space to flip'}
              </p>
            </button>

            {/* Confidence controls */}
            {flipped ? (
              <div className="grid grid-cols-3 gap-2.5">
                <button
                  type="button"
                  onClick={() => rateCard('again')}
                  className="rounded-2xl border border-[#E8E5DE] bg-white px-3 py-3 text-center transition hover:border-[#9F1239] hover:text-[#9F1239] dark:border-[#262623] dark:bg-[#181816] dark:hover:border-[#FB7185] dark:hover:text-[#FECDD3]"
                >
                  <span className="font-display block text-sm font-semibold">Again</span>
                  <span className="font-mono text-[10px] opacity-60">Re-queue · 1</span>
                </button>
                <button
                  type="button"
                  onClick={() => rateCard('good')}
                  className="rounded-2xl border border-[#141413] bg-[#141413] px-3 py-3 text-center text-[#FAF9F6] transition hover:opacity-88 dark:border-[#F4F3EE] dark:bg-[#F4F3EE] dark:text-[#141413]"
                >
                  <span className="font-display block text-sm font-semibold">Good</span>
                  <span className="font-mono text-[10px] opacity-75">Got it · 2</span>
                </button>
                <button
                  type="button"
                  onClick={() => rateCard('easy')}
                  className="rounded-2xl border border-[#E8E5DE] bg-white px-3 py-3 text-center transition hover:border-[#065F46] hover:text-[#065F46] dark:border-[#262623] dark:bg-[#181816] dark:hover:border-[#34D399] dark:hover:text-[#A7F3D0]"
                >
                  <span className="font-display block text-sm font-semibold">Easy</span>
                  <span className="font-mono text-[10px] opacity-60">Instant · 3</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setFlipped(true)}
                className="w-full rounded-full bg-[#141413] py-3.5 font-display text-sm font-semibold text-[#FAF9F6] transition hover:opacity-88 dark:bg-[#F4F3EE] dark:text-[#141413]"
              >
                Show answer
              </button>
            )}
          </div>
        )
      )}
    </section>
  );
}
