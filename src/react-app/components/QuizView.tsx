import { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Layers,
  RotateCcw,
  Loader2,
  Check,
  X,
} from 'lucide-react';
import type { QuizDepth, QuizQuestion, QuizSessionData, StudyNotesSheet } from '../../shared/types';
import { generateQuizApi } from '../lib/api';
import { FlashcardsMode } from './FlashcardsMode';

interface QuizViewProps {
  sheet: StudyNotesSheet | null;
  onGoToNotes: () => void;
}

export function QuizView({ sheet, onGoToNotes }: QuizViewProps) {
  const [depth, setDepth] = useState<QuizDepth>('standard');
  const [flashcardsOpen, setFlashcardsOpen] = useState(false);
  const [session, setSession] = useState<QuizSessionData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const [queue, setQueue] = useState<QuizQuestion[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [selectedOption, setSelectedOption] = useState<number | null>(null);
  const [shortInput, setShortInput] = useState('');
  const [revealed, setRevealed] = useState(false);
  const [wasCorrect, setWasCorrect] = useState<boolean | null>(null);
  const [missedIds, setMissedIds] = useState<string[]>([]);
  const [correctCount, setCorrectCount] = useState(0);
  const [attemptCount, setAttemptCount] = useState(0);
  const [isRetryRound, setIsRetryRound] = useState(false);
  const [finished, setFinished] = useState(false);
  const revealRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (revealed && revealRef.current) {
      revealRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [revealed]);

  const activeQuestion = queue[currentIndex];
  const handleSubmitMcqRef = useRef<(idx: number) => void>(() => {});
  const handleNextRef = useRef<(overrideCorrect?: boolean) => void>(() => {});

  useEffect(() => {
    if (!sheet || !session || finished || flashcardsOpen || !activeQuestion) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (activeQuestion.type === 'mcq' && !revealed) {
        const lower = e.key.toLowerCase();
        const letterIdx = ['a', 'b', 'c', 'd'].indexOf(lower);
        const numIdx = ['1', '2', '3', '4'].indexOf(lower);
        const pick = letterIdx >= 0 ? letterIdx : numIdx;
        if (pick >= 0 && pick < activeQuestion.options.length) {
          e.preventDefault();
          handleSubmitMcqRef.current(pick);
        }
      } else if (activeQuestion.type === 'mcq' && revealed && e.key === 'Enter') {
        e.preventDefault();
        handleNextRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [sheet, session, finished, flashcardsOpen, activeQuestion, revealed]);

  const startQuiz = async (chosenDepth: QuizDepth = depth) => {
    if (!sheet) return;
    setError('');
    setLoading(true);
    try {
      const data = await generateQuizApi({
        notesId: sheet.id,
        title: sheet.title,
        topics: sheet.topics,
        sourceText: sheet.sourceText,
        depth: chosenDepth,
        moduleScope: sheet.moduleScope,
      });
      setSession(data);
      setQueue(data.questions);
      setCurrentIndex(0);
      setSelectedOption(null);
      setShortInput('');
      setRevealed(false);
      setWasCorrect(null);
      setMissedIds([]);
      setCorrectCount(0);
      setAttemptCount(0);
      setIsRetryRound(false);
      setFinished(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not build quiz.');
    } finally {
      setLoading(false);
    }
  };

  if (!sheet) {
    return (
      <section className="mx-auto flex min-h-[52vh] max-w-xl flex-col items-center justify-center text-center animate-studio-in sm:min-h-[62vh]">
        <p className="font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-[#96938D]">
          03 / Quiz
        </p>
        <h1 className="font-display mt-3 text-[2.4rem] font-bold leading-[1.02] tracking-[-0.04em] text-[#141413] sm:mt-4 sm:text-5xl sm:leading-[0.98] sm:tracking-[-0.045em] dark:text-[#F4F3EE]">
          Test only what<br />you studied.
        </h1>
        <p className="mt-4 max-w-sm text-[15px] leading-relaxed text-[#6B6964] dark:text-[#A19E97]">
          Generate a study sheet first — every quiz question comes strictly from your notes.
        </p>
        <button
          type="button"
          onClick={onGoToNotes}
          className="mt-9 inline-flex items-center gap-2 rounded-full bg-[#141413] px-6 py-3.5 font-display text-sm font-semibold text-[#FAF9F6] transition hover:opacity-85 dark:bg-[#F4F3EE] dark:text-[#141413]"
        >
          Open Notes
          <ArrowRight className="h-4 w-4" />
        </button>
      </section>
    );
  }

  const currentQuestion = activeQuestion;

  if (flashcardsOpen && sheet) {
    return <FlashcardsMode sheet={sheet} onExit={() => setFlashcardsOpen(false)} />;
  }

  const handleSubmitMcq = (optionIdx: number) => {
    if (revealed || !currentQuestion) return;
    setSelectedOption(optionIdx);
    const correct = optionIdx === currentQuestion.correctIndex;
    setWasCorrect(correct);
    setRevealed(true);
    setAttemptCount((n) => n + 1);
    if (correct) {
      setCorrectCount((n) => n + 1);
    } else {
      setMissedIds((prev) =>
        prev.includes(currentQuestion.id) ? prev : [...prev, currentQuestion.id],
      );
    }
  };

  const handleSelfGradeShort = (gotIt: boolean) => {
    if (!currentQuestion) return;
    setWasCorrect(gotIt);
    setAttemptCount((n) => n + 1);
    if (gotIt) {
      setCorrectCount((n) => n + 1);
    } else {
      setMissedIds((prev) =>
        prev.includes(currentQuestion.id) ? prev : [...prev, currentQuestion.id],
      );
    }
    handleNext(gotIt);
  };

  const handleNext = (overrideCorrect?: boolean) => {
    const isLast = currentIndex >= queue.length - 1;
    if (!isLast) {
      setCurrentIndex((i) => i + 1);
      setSelectedOption(null);
      setShortInput('');
      setRevealed(false);
      setWasCorrect(null);
      return;
    }

    const updatedMissed =
      overrideCorrect === false && currentQuestion && !missedIds.includes(currentQuestion.id)
        ? [...missedIds, currentQuestion.id]
        : missedIds;

    if (!isRetryRound && updatedMissed.length > 0 && session) {
      const retryQuestions = session.questions.filter((q) => updatedMissed.includes(q.id));
      setQueue(retryQuestions);
      setCurrentIndex(0);
      setSelectedOption(null);
      setShortInput('');
      setRevealed(false);
      setWasCorrect(null);
      setMissedIds([]);
      setIsRetryRound(true);
      return;
    }

    setFinished(true);
  };

  handleSubmitMcqRef.current = handleSubmitMcq;
  handleNextRef.current = handleNext;

  // Pre-quiz minimal setup screen
  if (!session) {
    return (
      <section className="mx-auto flex min-h-[52vh] max-w-xl flex-col items-center justify-center text-center animate-studio-in sm:min-h-[62vh]">
        <p className="font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-[#96938D]">
          03 / Quiz · {sheet.topics.length} topics
        </p>
        <h1 className="font-display mt-3 break-words text-[2rem] font-bold leading-tight tracking-[-0.035em] text-[#141413] sm:mt-4 sm:text-5xl sm:tracking-[-0.04em] dark:text-[#F4F3EE]">
          {sheet.title}
        </h1>
        <p className="mt-3 text-[15px] text-[#6B6964] dark:text-[#A19E97]">
          Pick how deep you want to go.
        </p>

        <div className="studio-card mt-7 w-full rounded-2xl p-4 sm:mt-8 sm:rounded-3xl sm:p-8">
          <div className="grid grid-cols-3 gap-2 sm:gap-2.5">
            {(
              [
                { id: 'quick', label: 'Quick', hint: '1 / topic' },
                { id: 'standard', label: 'Standard', hint: '2–3 / topic' },
                { id: 'exam-ready', label: 'Exam', hint: '3+ / topic' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setDepth(opt.id)}
                className={`rounded-2xl border px-2 py-3.5 text-center transition sm:px-3 sm:py-4 ${
                  depth === opt.id
                    ? 'border-[#141413] bg-[#141413] text-[#FAF9F6] dark:border-[#F4F3EE] dark:bg-[#F4F3EE] dark:text-[#141413]'
                    : 'border-[#E8E5DE] bg-[#FAF9F6] text-[#141413] hover:border-[#141413] dark:border-[#262623] dark:bg-[#111110] dark:text-[#F4F3EE]'
                }`}
              >
                <span className="font-display block text-sm font-semibold">{opt.label}</span>
                <span className="mt-0.5 block font-mono text-[10px] opacity-70">{opt.hint}</span>
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => void startQuiz(depth)}
            disabled={loading}
            className="mt-6 flex w-full items-center justify-center gap-2 rounded-full bg-[#141413] px-6 py-4 font-display text-[15px] font-semibold text-[#FAF9F6] transition hover:opacity-88 disabled:opacity-50 dark:bg-[#F4F3EE] dark:text-[#141413]"
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Start Quiz'}
            {!loading && <ArrowRight className="h-4 w-4" />}
          </button>

          <button
            type="button"
            onClick={() => setFlashcardsOpen(true)}
            className="mt-3 flex w-full items-center justify-center gap-2 rounded-full border border-[#D2CEC4] bg-white px-6 py-3 font-display text-[13.5px] font-semibold text-[#141413] transition hover:border-[#141413] dark:border-[#3A3934] dark:bg-[#181816] dark:text-[#F4F3EE] dark:hover:border-[#F4F3EE]"
          >
            <Layers className="h-4 w-4" />
            Flashcards (instant · {sheet.topics.length} topics)
          </button>
        </div>

        {error && <p className="mt-4 font-mono text-xs text-[#9B2C2C]">{error}</p>}
      </section>
    );
  }

  // Finished mastery screen
  if (finished) {
    const accuracy = attemptCount > 0 ? Math.round((correctCount / attemptCount) * 100) : 100;
    return (
      <section className="mx-auto flex min-h-[60vh] max-w-xl flex-col items-center justify-center text-center animate-studio-in">
        <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-[#96938D]">
          Session complete
        </p>
        <p className="font-display mt-3 text-6xl font-bold tracking-[-0.05em] text-[#141413] sm:text-7xl dark:text-[#F4F3EE]">
          {accuracy}%
        </p>
        <p className="mt-2 text-[15px] text-[#6B6964] dark:text-[#A19E97]">
          {correctCount} of {attemptCount} checks across all {sheet.topics.length} topics
          {isRetryRound ? ' · missed topics cleared.' : '.'}
        </p>

        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <button
            type="button"
            onClick={() => void startQuiz(depth)}
            className="inline-flex items-center gap-2 rounded-full bg-[#141413] px-6 py-3 text-sm font-medium text-[#FAF9F6] transition hover:opacity-85 dark:bg-[#F4F3EE] dark:text-[#141413]"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Practice again
          </button>
          <button
            type="button"
            onClick={onGoToNotes}
            className="inline-flex items-center gap-2 rounded-full border border-[#D2CEC4] bg-white px-6 py-3 text-sm font-medium text-[#141413] transition hover:border-[#141413] dark:border-[#3A3934] dark:bg-[#181816] dark:text-[#F4F3EE]"
          >
            Back to notes
          </button>
        </div>
      </section>
    );
  }

  const progressPct =
    queue.length > 0 ? Math.round(((currentIndex + (revealed ? 1 : 0)) / queue.length) * 100) : 0;

  // Distraction-free single question card
  return (
    <section className="mx-auto max-w-2xl space-y-6 animate-studio-in">
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-3 font-mono text-[11px] uppercase tracking-[0.08em] text-[#96938D]">
          <span className="shrink-0">
            {isRetryRound ? 'retry · ' : ''}
            {String(currentIndex + 1).padStart(2, '0')} / {String(queue.length).padStart(2, '0')}
          </span>
          <span className="min-w-0 truncate text-right">{currentQuestion?.topicTitle}</span>
        </div>
        <div className="h-[2px] w-full bg-[#E8E5DE] dark:bg-[#262623]">
          <div
            className="h-full bg-[#141413] transition-all duration-300 dark:bg-[#F4F3EE]"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      </div>

      {session.engineWarning && (
        <div className="rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-4 py-2.5 font-mono text-[11px] text-[#92400E] dark:border-[#78350F]/60 dark:bg-[#78350F]/20 dark:text-[#FDE68A]">
          {session.engineWarning}
        </div>
      )}

      {currentQuestion && (
        <div className="studio-card rounded-2xl p-5 sm:rounded-3xl sm:p-10">
          <h2 className="font-display break-words text-[1.28rem] font-semibold leading-snug tracking-[-0.025em] text-[#141413] sm:text-2xl dark:text-[#F4F3EE]">
            {currentQuestion.question}
          </h2>

          {currentQuestion.type === 'mcq' ? (
            <div className="mt-7 space-y-2.5">
              {currentQuestion.options.map((opt, idx) => {
                const isSelected = selectedOption === idx;
                const isCorrectOpt = idx === currentQuestion.correctIndex;
                let cls =
                  'border-[#E8E5DE] bg-[#FAF9F6] text-[#141413] hover:border-[#141413] dark:border-[#262623] dark:bg-[#111110] dark:text-[#F4F3EE] dark:hover:border-[#F4F3EE]';

                if (revealed) {
                  if (isCorrectOpt) {
                    cls =
                      'border-[#065F46] bg-[#ECFDF5] text-[#065F46] dark:border-[#34D399] dark:bg-[#064E3B]/40 dark:text-[#A7F3D0]';
                  } else if (isSelected && !isCorrectOpt) {
                    cls =
                      'border-[#9F1239] bg-[#FFF1F2] text-[#9F1239] dark:border-[#FB7185] dark:bg-[#881337]/40 dark:text-[#FECDD3]';
                  } else {
                    cls =
                      'border-[#E8E5DE] bg-transparent text-[#96938D] opacity-60 dark:border-[#262623]';
                  }
                }

                return (
                  <button
                    key={idx}
                    type="button"
                    disabled={revealed}
                    onClick={() => handleSubmitMcq(idx)}
                    className={`flex w-full items-start gap-3 rounded-2xl border px-3.5 py-3.5 text-left text-[14.5px] leading-snug transition sm:gap-4 sm:px-4 sm:text-[14px] ${cls}`}
                  >
                    <span className="mt-0.5 shrink-0 font-mono text-[11px] opacity-60">
                      {String.fromCharCode(65 + idx)}
                    </span>
                    <span className="min-w-0 flex-1 break-words">{opt}</span>
                    {revealed && isCorrectOpt && <Check className="h-4 w-4 shrink-0" />}
                    {revealed && isSelected && !isCorrectOpt && <X className="h-4 w-4 shrink-0" />}
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="mt-6 space-y-4">
              <textarea
                rows={4}
                disabled={revealed}
                value={shortInput}
                onChange={(e) => setShortInput(e.target.value)}
                placeholder="Write a brief answer from your notes…"
                className="w-full rounded-2xl border border-[#E8E5DE] bg-[#FAF9F6] p-4 text-base text-[#141413] placeholder:text-[#96938D] focus:border-[#141413] focus:outline-none sm:text-sm dark:border-[#262623] dark:bg-[#111110] dark:text-[#F4F3EE]"
              />
              {!revealed && (
                <button
                  type="button"
                  onClick={() => setRevealed(true)}
                  className="rounded-full bg-[#141413] px-5 py-2.5 text-xs font-medium text-[#FAF9F6] transition hover:opacity-85 dark:bg-[#F4F3EE] dark:text-[#141413]"
                >
                  Check against my notes
                </button>
              )}
            </div>
          )}

          {revealed && (
            <div ref={revealRef} className="mt-7 space-y-4 scroll-mb-24 border-t border-[#E8E5DE] pt-6 animate-studio-in dark:border-[#262623]">
              <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-[#6B6964] dark:text-[#A19E97]">
                {currentQuestion.type === 'mcq' && !wasCorrect
                  ? 'Learn directly from your notes'
                  : 'From your uploaded notes'}
              </p>

              <p className="break-words text-[14.5px] leading-relaxed text-[#141413] sm:text-[13.5px] dark:text-[#F4F3EE]">
                {currentQuestion.modelAnswer}
              </p>

              <blockquote className="break-words border-l-2 border-[#141413] pl-4 text-[14px] italic leading-relaxed text-[#6B6964] sm:text-[13px] dark:border-[#F4F3EE] dark:text-[#A19E97]">
                &ldquo;{currentQuestion.noteExcerpt}&rdquo;
              </blockquote>

              <div className="pt-2 flex flex-wrap gap-2.5">
                {currentQuestion.type === 'short' ? (
                  <>
                    <button
                      type="button"
                      onClick={() => handleSelfGradeShort(true)}
                      className="rounded-full bg-[#141413] px-5 py-2.5 text-xs font-medium text-[#FAF9F6] hover:opacity-85 dark:bg-[#F4F3EE] dark:text-[#141413]"
                    >
                      Got it
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSelfGradeShort(false)}
                      className="rounded-full border border-[#D2CEC4] px-5 py-2.5 text-xs font-medium text-[#141413] hover:border-[#141413] dark:border-[#3A3934] dark:text-[#F4F3EE]"
                    >
                      Retry later
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => handleNext()}
                    className="inline-flex items-center gap-2 rounded-full bg-[#141413] px-5 py-2.5 text-xs font-medium text-[#FAF9F6] transition hover:opacity-85 dark:bg-[#F4F3EE] dark:text-[#141413]"
                  >
                    {currentIndex >= queue.length - 1
                      ? missedIds.length > 0 && !isRetryRound
                        ? `Retry ${missedIds.length} missed`
                        : 'Finish'
                      : 'Next question'}
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
