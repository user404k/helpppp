import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  ExternalLink,
  Loader2,
  Play,
  RotateCcw,
  Sparkles,
  X,
} from 'lucide-react';
import type { NoteTopic, TopicExplanation } from '../../shared/types';
import { safeExternalUrl } from '../lib/api';

interface TopicMasteryLadderProps {
  topic: NoteTopic;
  topicIndex: number;
  allTopics: NoteTopic[];
  badgeClassName: string;
  isDone: boolean;
  onMarkDone: () => void;
  onOpenFullTeachDrawer: () => void;
  explanation: TopicExplanation | null;
  explainLoading: boolean;
  explainError: string;
  onRequestExplain: (mode: 'detail' | 'extend', question?: string) => void;
  isLastTopic: boolean;
  onNextOrQuiz: () => void;
}

const LAYERS = [
  { id: 'layer-1', num: '01', label: 'Big idea' },
  { id: 'layer-2', num: '02', label: 'How it works' },
  { id: 'layer-3', num: '03', label: 'Formulas' },
  { id: 'layer-4', num: '04', label: 'Exam & PYQs' },
  { id: 'layer-5', num: '05', label: 'Quick check' },
] as const;

interface QuickCheckQuestion {
  prompt: string;
  options: string[];
  correctIndex: number;
  explanation: string;
  noteQuote: string;
}

function buildInstantQuickCheck(
  topic: NoteTopic,
  topicIndex: number,
  allTopics: NoteTopic[],
): QuickCheckQuestion {
  const siblings = allTopics.filter((t) => t.id !== topic.id);
  const correctRaw =
    topic.keyPoints[0] ||
    topic.definitionsOrFormulas[0] ||
    topic.summary ||
    topic.title;
  const correctText = correctRaw.replace(/\s+/g, ' ').trim().slice(0, 145);

  const fallbackDistractors = [
    'It ignores the main condition or rule stated in your notes and reverses the effect.',
    'It only applies when no inputs, states, or parameters are defined.',
    'It is treated strictly as an optional footnote unrelated to this topic.',
  ];

  const siblingCandidates = siblings
    .map((s) => (s.keyPoints[0] || s.summary || '').replace(/\s+/g, ' ').trim().slice(0, 145))
    .filter((txt) => txt.length >= 18 && txt.toLowerCase() !== correctText.toLowerCase());

  const distractors: string[] = [];
  for (const cand of [...siblingCandidates, ...fallbackDistractors]) {
    if (distractors.length >= 3) break;
    if (
      cand.toLowerCase() !== correctText.toLowerCase() &&
      !distractors.some((d) => d.toLowerCase() === cand.toLowerCase())
    ) {
      distractors.push(cand);
    }
  }

  const shift = (topicIndex + 1) % 4;
  const rawOptions = [correctText, ...distractors.slice(0, 3)];
  const rotated = rawOptions.map((_, idx) => rawOptions[(idx - shift + 4) % 4]);

  return {
    prompt: `Quick check: based strictly on your notes, which statement accurately describes "${topic.title}"?`,
    options: rotated,
    correctIndex: shift,
    explanation: correctText,
    noteQuote: (topic.sourceExcerpt || topic.summary || correctText).slice(0, 280),
  };
}

export function TopicMasteryLadder({
  topic,
  topicIndex,
  allTopics,
  badgeClassName,
  isDone,
  onMarkDone,
  onOpenFullTeachDrawer,
  explanation,
  explainLoading,
  explainError,
  onRequestExplain,
  isLastTopic,
  onNextOrQuiz,
}: TopicMasteryLadderProps) {
  const [activeLayer, setActiveLayer] = useState(0);
  const [selectedOption, setSelectedOption] = useState<number | null>(null);
  const [showSimpler, setShowSimpler] = useState(false);
  const [inlineDoubt, setInlineDoubt] = useState('');
  const layerRefs = useRef<Array<HTMLDivElement | null>>([]);

  // Reset per-topic interactive check when user switches topic
  useEffect(() => {
    setActiveLayer(0);
    setSelectedOption(null);
    setShowSimpler(false);
    setInlineDoubt('');
  }, [topic.id]);

  // Track which vertical layer the student has scrolled to
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const nodes = layerRefs.current.filter((n): n is HTMLDivElement => Boolean(n));
    if (nodes.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]) {
          const idx = Number(visible[0].target.getAttribute('data-layer-index'));
          if (Number.isFinite(idx)) {
            setActiveLayer(idx);
          }
        }
      },
      { rootMargin: '-20% 0px -55% 0px', threshold: 0.05 },
    );

    for (const node of nodes) observer.observe(node);
    return () => observer.disconnect();
  }, [topic.id]);

  const quickCheck = useMemo(
    () => buildInstantQuickCheck(topic, topicIndex, allTopics),
    [topic, topicIndex, allTopics],
  );

  const isAnswered = selectedOption !== null;
  const isCorrect = selectedOption === quickCheck.correctIndex;

  const handleSelectOption = (idx: number) => {
    setSelectedOption(idx);
    if (idx === quickCheck.correctIndex && !isDone) {
      onMarkDone();
    }
  };

  const scrollToLayer = (idx: number) => {
    const el = layerRefs.current[idx];
    if (el) {
      setActiveLayer(idx);
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const handleSimplerClick = () => {
    setShowSimpler(true);
    if (!explanation && !explainLoading) {
      onRequestExplain('detail');
    }
  };

  const handleAskDoubt = (e: React.FormEvent) => {
    e.preventDefault();
    const q = inlineDoubt.trim();
    if (!q || explainLoading) return;
    setShowSimpler(true);
    onRequestExplain('extend', q);
    setInlineDoubt('');
  };

  const fillPct = Math.round(((isCorrect ? 5 : activeLayer + 1) / LAYERS.length) * 100);

  return (
    <div className="no-print mt-5 md:grid md:grid-cols-[136px_minmax(0,1fr)] md:gap-8">
      {/* Desktop Sticky Vertical Progress Rail */}
      <aside className="hidden md:block">
        <div className="sticky top-24 space-y-1">
          <p className="mb-3 font-mono text-[9.5px] font-semibold uppercase tracking-[0.12em] text-[#96938D]">
            Mastery path
          </p>
          <div className="relative pl-5">
            {/* Hairline vertical spine + live fill */}
            <div className="absolute bottom-2 left-[5px] top-2 w-[1.5px] bg-[#E8E5DE] dark:bg-[#262623]">
              <div
                className="w-full bg-[#141413] transition-all duration-300 dark:bg-[#F4F3EE]"
                style={{ height: `${fillPct}%` }}
              />
            </div>

            <div className="space-y-3.5">
              {LAYERS.map((layer, idx) => {
                const passed = idx < activeLayer || (idx === 4 && isCorrect);
                const current = idx === activeLayer && !(idx === 4 && isCorrect);
                return (
                  <button
                    key={layer.id}
                    type="button"
                    onClick={() => scrollToLayer(idx)}
                    className="group relative flex w-full items-center gap-2 text-left"
                  >
                    <span
                      className={`absolute -left-5 flex h-[11px] w-[11px] items-center justify-center rounded-full border transition ${
                        passed
                          ? 'border-[#141413] bg-[#141413] dark:border-[#F4F3EE] dark:bg-[#F4F3EE]'
                          : current
                            ? 'border-[#141413] bg-white ring-2 ring-[#141413]/15 dark:border-[#F4F3EE] dark:bg-[#181816] dark:ring-[#F4F3EE]/20'
                            : 'border-[#D2CEC4] bg-[#FAF9F6] group-hover:border-[#141413] dark:border-[#3A3934] dark:bg-[#111110]'
                      }`}
                    />
                    <span
                      className={`font-mono text-[10.5px] transition ${
                        passed || current
                          ? 'font-semibold text-[#141413] dark:text-[#F4F3EE]'
                          : 'text-[#96938D] group-hover:text-[#141413] dark:group-hover:text-[#F4F3EE]'
                      }`}
                    >
                      {layer.num} {layer.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </aside>

      {/* Mobile Compact 5-Step Strip */}
      <div className="no-scrollbar mb-4 flex flex-nowrap items-center gap-1.5 overflow-x-auto pb-1 md:hidden">
        {LAYERS.map((layer, idx) => {
          const passed = idx < activeLayer || (idx === 4 && isCorrect);
          const current = idx === activeLayer;
          return (
            <button
              key={layer.id}
              type="button"
              onClick={() => scrollToLayer(idx)}
              className={`shrink-0 whitespace-nowrap rounded-full px-2.5 py-1 font-mono text-[10px] font-medium transition ${
                current
                  ? 'bg-[#141413] text-[#FAF9F6] dark:bg-[#F4F3EE] dark:text-[#141413]'
                  : passed
                    ? 'border border-[#D2CEC4] bg-[#FAF9F6] text-[#141413] dark:border-[#3A3934] dark:bg-[#181816] dark:text-[#F4F3EE]'
                    : 'border border-[#E8E5DE] bg-white text-[#96938D] dark:border-[#262623] dark:bg-[#181816]'
              }`}
            >
              {layer.num} {layer.label}
            </button>
          );
        })}
      </div>

      {/* Main 5-Layer Vertical Ladder Content */}
      <div className="min-w-0 space-y-6">
        {/* Layer 01: Big Idea & Real-Life Analogy */}
        <section
          ref={(el) => {
            layerRefs.current[0] = el as HTMLDivElement | null;
          }}
          data-layer-index={0}
          className="scroll-mt-20 space-y-3 sm:scroll-mt-24"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-[#96938D]">
                01 / Big idea
              </span>
              <span className={`inline-flex rounded-full px-2.5 py-0.5 font-mono text-[10px] font-medium ${badgeClassName}`}>
                {topic.moduleLabel}
              </span>
              {topic.pyqPriority === 'high' && (
                <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-[#9F1239] dark:text-[#FDA4AF]">
                  repeated pyq
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={onOpenFullTeachDrawer}
              className="rounded-full border border-[#D2CEC4] px-3 py-1 font-mono text-[10.5px] font-medium text-[#141413] transition hover:bg-[#141413] hover:text-[#FAF9F6] dark:border-[#3A3934] dark:text-[#F4F3EE] dark:hover:bg-[#F4F3EE] dark:hover:text-[#141413]"
            >
              Full tutor
            </button>
          </div>

          <h3 className="font-display break-words text-[1.45rem] font-bold leading-tight tracking-[-0.025em] text-[#141413] sm:text-[1.7rem] dark:text-[#F4F3EE]">
            {topicIndex + 1}. {topic.title}
          </h3>

          <p className="break-words text-[15.5px] leading-[1.65] text-[#33322F] sm:text-[15px] dark:text-[#DEDBD3]">
            {topic.summary}
          </p>

          {topic.analogy && (
            <div className="rounded-2xl border border-[#E8E5DE] bg-[#FAF9F6] p-4 dark:border-[#262623] dark:bg-[#111110]">
              <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-[#141413] dark:text-[#F4F3EE]">
                In simple words
              </p>
              <p className="mt-1.5 break-words text-[14.5px] leading-[1.6] text-[#4F4D49] dark:text-[#D5D2CA]">
                {topic.analogy}
              </p>
            </div>
          )}
        </section>

        {/* Layer 02: How It Works (Vertical Step Flow + Key Points) */}
        <section
          ref={(el) => {
            layerRefs.current[1] = el as HTMLDivElement | null;
          }}
          data-layer-index={1}
          className="scroll-mt-20 space-y-3 border-t border-[#E8E5DE] pt-5 sm:scroll-mt-24 dark:border-[#262623]"
        >
          <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-[#96938D]">
            02 / How it works
          </p>

          {topic.flowSteps && topic.flowSteps.length > 0 && (
            <div className="flex flex-col items-stretch gap-1 font-mono text-[11.5px] text-[#6B6964] dark:text-[#A19E97]">
              {topic.flowSteps.map((step, i) => (
                <div key={i} className="flex flex-col items-center gap-1">
                  <div className="flex w-full items-center gap-3 rounded-xl border border-[#E8E5DE] bg-white px-3.5 py-2.5 text-left text-[#141413] dark:border-[#262623] dark:bg-[#181816] dark:text-[#F4F3EE]">
                    <span className="shrink-0 text-[10px] text-[#96938D]">
                      {String(i + 1).padStart(2, '0')}
                    </span>
                    <span className="break-words">{step}</span>
                  </div>
                  {i < topic.flowSteps!.length - 1 && (
                    <span className="text-[11px] leading-none text-[#96938D]">↓</span>
                  )}
                </div>
              ))}
            </div>
          )}

          {topic.keyPoints.length > 0 && (
            <ul className="space-y-2.5 pt-1 text-[14.5px] leading-[1.6] text-[#33322F] dark:text-[#DEDBD3]">
              {topic.keyPoints.map((pt, i) => (
                <li key={i} className="flex min-w-0 gap-3">
                  <span className="mt-2.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#141413] dark:bg-[#F4F3EE]" />
                  <span className="min-w-0 break-words">{pt}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Layer 03: Formulas, Exact Definitions & Full-Marks Template */}
        <section
          ref={(el) => {
            layerRefs.current[2] = el as HTMLDivElement | null;
          }}
          data-layer-index={2}
          className="scroll-mt-20 space-y-3 border-t border-[#E8E5DE] pt-5 sm:scroll-mt-24 dark:border-[#262623]"
        >
          <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-[#96938D]">
            03 / Formulas &amp; exact wording
          </p>

          {topic.definitionsOrFormulas.length > 0 ? (
            <div className="space-y-2">
              {topic.definitionsOrFormulas.map((def, i) => (
                <div
                  key={i}
                  className="overflow-x-auto break-words rounded-xl bg-[#FAF9F6] px-4 py-3 font-mono text-[12.5px] leading-[1.55] text-[#141413] dark:bg-[#111110] dark:text-[#E8E5DC]"
                >
                  {def}
                </div>
              ))}
            </div>
          ) : (
            <p className="text-[13.5px] leading-relaxed text-[#6B6964] dark:text-[#A19E97]">
              No standalone formula required here — focus on explaining the core mechanism in clean numbered points.
            </p>
          )}

          {topic.examScoreTip && (
            <p className="border-l-2 border-[#141413] pl-3.5 text-[13.5px] leading-relaxed text-[#33322F] dark:border-[#F4F3EE] dark:text-[#DEDBD3]">
              <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-[#141413] dark:text-[#F4F3EE]">
                Full marks —
              </span>{' '}
              {topic.examScoreTip}
            </p>
          )}

          {topic.memoryHook && (
            <p className="text-[13px] text-[#6B6964] dark:text-[#A19E97]">
              <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-[#141413] dark:text-[#F4F3EE]">
                Memory hook —
              </span>{' '}
              {topic.memoryHook}
            </p>
          )}
        </section>

        {/* Layer 04: Watch Out, PYQs & Video Lecture */}
        <section
          ref={(el) => {
            layerRefs.current[3] = el as HTMLDivElement | null;
          }}
          data-layer-index={3}
          className="scroll-mt-20 space-y-4 border-t border-[#E8E5DE] pt-5 sm:scroll-mt-24 dark:border-[#262623]"
        >
          <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-[#96938D]">
            04 / Exam traps &amp; PYQs
          </p>

          {topic.examTrap && (
            <div className="rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-4 py-3 text-[13.5px] leading-relaxed text-[#92400E] dark:border-[#78350F]/60 dark:bg-[#78350F]/20 dark:text-[#FDE68A]">
              <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.06em]">
                Watch out —
              </span>{' '}
              {topic.examTrap}
            </div>
          )}

          {(topic.matchedPyqs?.length ?? 0) > 0 ? (
            <ul className="space-y-2.5">
              {topic.matchedPyqs!.map((rq, idx) => (
                <li key={idx} className="border-l-2 border-[#E8E5DE] pl-3.5 dark:border-[#262623]">
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] uppercase tracking-[0.06em]">
                    <span className="font-semibold text-[#141413] dark:text-[#F4F3EE]">
                      {rq.frequency >= 2 ? `Repeated ${rq.frequency}×` : 'Library Match'}
                    </span>
                    <span className="text-[#96938D]">{rq.years.join(' / ')}</span>
                  </div>
                  <p className="mt-1 break-words text-[14px] leading-relaxed text-[#141413] dark:text-[#F4F3EE]">
                    {rq.question}
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[13px] text-[#6B6964] dark:text-[#A19E97]">
              No direct PYQ matched for this topic yet — still worth knowing the core steps above.
            </p>
          )}

          {(topic.youtubeSuggestions?.length ?? 0) > 0 && (
            <div className="space-y-2 pt-1">
              {topic.youtubeSuggestions!.map((vid, idx) => (
                <a
                  key={idx}
                  href={safeExternalUrl(vid.url)}
                  target="_blank"
                  rel="noreferrer"
                  className="flex items-start justify-between gap-3 rounded-xl border border-[#E8E5DE] bg-[#FAF9F6] p-3.5 transition hover:border-[#141413] dark:border-[#262623] dark:bg-[#111110] dark:hover:border-[#F4F3EE]"
                >
                  <div className="min-w-0">
                    <p className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.06em] text-[#96938D]">
                      <Play className="h-2.5 w-2.5 fill-current" />
                      {vid.isSearchFallback ? 'YouTube search' : vid.channel || 'Video'}
                    </p>
                    <p className="mt-1 break-words font-display text-[14px] font-semibold leading-snug text-[#141413] dark:text-[#F4F3EE]">
                      {vid.title}
                    </p>
                    {vid.alsoCovers.length > 0 && (
                      <p className="mt-1 break-words text-[12px] text-[#92400E] dark:text-[#FDE68A]">
                        Also covers: {vid.alsoCovers.join(' · ')}
                      </p>
                    )}
                  </div>
                  <ExternalLink className="mt-1 h-3.5 w-3.5 shrink-0 text-[#96938D]" />
                </a>
              ))}
            </div>
          )}
        </section>

        {/* Layer 05: Instant 1-Question Quick Check + "Still confused?" Inline Tutor */}
        <section
          ref={(el) => {
            layerRefs.current[4] = el as HTMLDivElement | null;
          }}
          data-layer-index={4}
          className="scroll-mt-20 space-y-4 border-t border-[#141413] pt-5 sm:scroll-mt-24 dark:border-[#F4F3EE]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-[#141413] dark:text-[#F4F3EE]">
              05 / Did you get it?
            </p>
            {isCorrect && (
              <span className="inline-flex items-center gap-1 font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-[#065F46] dark:text-[#A7F3D0]">
                <Check className="h-3 w-3" />
                Topic mastered
              </span>
            )}
          </div>

          <p className="font-display text-[16px] font-semibold leading-snug tracking-[-0.015em] text-[#141413] dark:text-[#F4F3EE]">
            {quickCheck.prompt}
          </p>

          <div className="space-y-2">
            {quickCheck.options.map((opt, idx) => {
              const chosen = selectedOption === idx;
              const isAnswer = idx === quickCheck.correctIndex;
              let cls =
                'border-[#E8E5DE] bg-[#FAF9F6] text-[#141413] hover:border-[#141413] dark:border-[#262623] dark:bg-[#111110] dark:text-[#F4F3EE] dark:hover:border-[#F4F3EE]';

              if (isAnswered) {
                if (isAnswer) {
                  cls =
                    'border-[#065F46] bg-[#ECFDF5] text-[#065F46] dark:border-[#34D399] dark:bg-[#064E3B]/40 dark:text-[#A7F3D0]';
                } else if (chosen) {
                  cls =
                    'border-[#9F1239] bg-[#FFF1F2] text-[#9F1239] dark:border-[#FB7185] dark:bg-[#881337]/40 dark:text-[#FECDD3]';
                } else {
                  cls = 'border-[#E8E5DE] bg-transparent text-[#96938D] opacity-60 dark:border-[#262623]';
                }
              }

              return (
                <button
                  key={idx}
                  type="button"
                  disabled={isAnswered && isCorrect}
                  onClick={() => handleSelectOption(idx)}
                  className={`flex w-full items-start gap-3 rounded-xl border px-3.5 py-3 text-left text-[13.5px] leading-snug transition ${cls}`}
                >
                  <span className="mt-0.5 font-mono text-[10.5px] opacity-60">
                    {String.fromCharCode(65 + idx)}
                  </span>
                  <span className="min-w-0 flex-1 break-words">{opt}</span>
                  {isAnswered && isAnswer && <Check className="mt-0.5 h-4 w-4 shrink-0" />}
                  {isAnswered && chosen && !isAnswer && <X className="mt-0.5 h-4 w-4 shrink-0" />}
                </button>
              );
            })}
          </div>

          {isAnswered && (
            <div className="space-y-3 rounded-xl border border-[#E8E5DE] bg-[#FAF9F6] p-4 animate-studio-in dark:border-[#262623] dark:bg-[#111110]">
              <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-[#6B6964] dark:text-[#A19E97]">
                {isCorrect ? 'Nailed it — marked done automatically' : 'Check this exact line from your notes'}
              </p>
              <blockquote className="border-l-2 border-[#141413] pl-3.5 text-[13px] italic leading-relaxed text-[#4F4D49] dark:border-[#F4F3EE] dark:text-[#D5D2CA]">
                &ldquo;{quickCheck.noteQuote}&rdquo;
              </blockquote>
              <div className="flex flex-wrap gap-2">
                {!isCorrect && (
                  <button
                    type="button"
                    onClick={() => setSelectedOption(null)}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[#D2CEC4] bg-white px-3.5 py-1.5 font-mono text-[11px] font-medium text-[#141413] hover:border-[#141413] dark:border-[#3A3934] dark:bg-[#181816] dark:text-[#F4F3EE]"
                  >
                    <RotateCcw className="h-3 w-3" />
                    Try again
                  </button>
                )}
                {isCorrect && (
                  <button
                    type="button"
                    onClick={onNextOrQuiz}
                    className="inline-flex items-center gap-1.5 rounded-full bg-[#141413] px-4 py-1.5 font-mono text-[11px] font-medium text-[#FAF9F6] transition hover:opacity-85 dark:bg-[#F4F3EE] dark:text-[#141413]"
                  >
                    {isLastTopic ? 'Start Quiz' : 'Next topic'}
                    <ArrowRight className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Inline "Still confused? Explain simpler" bar (reuses /api/notes/explain) */}
          <div className="space-y-3 rounded-2xl border border-dashed border-[#D2CEC4] bg-white p-4 dark:border-[#3A3934] dark:bg-[#181816]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="inline-flex items-center gap-1.5 font-display text-sm font-semibold tracking-[-0.015em] text-[#141413] dark:text-[#F4F3EE]">
                <Sparkles className="h-3.5 w-3.5" />
                Still confused?
              </p>
              <button
                type="button"
                onClick={handleSimplerClick}
                disabled={explainLoading}
                className="inline-flex items-center gap-1.5 rounded-full bg-[#141413] px-3.5 py-1.5 font-mono text-[10.5px] font-medium text-[#FAF9F6] transition hover:opacity-85 disabled:opacity-50 dark:bg-[#F4F3EE] dark:text-[#141413]"
              >
                {explainLoading && <Loader2 className="h-3 w-3 animate-spin" />}
                {explanation ? 'Show simpler breakdown' : 'Explain simpler'}
              </button>
            </div>

            {showSimpler && explainError && (
              <p className="font-mono text-[11px] text-[#9B2C2C] dark:text-[#F87171]">
                {explainError}
              </p>
            )}

            {showSimpler && explainLoading && !explanation && (
              <p className="font-mono text-[11px] text-[#96938D]">
                Writing a simpler explanation with an example…
              </p>
            )}

            {showSimpler && explanation && (
              <div className="space-y-3 border-t border-[#E8E5DE] pt-3 text-[13.5px] leading-relaxed text-[#33322F] dark:border-[#262623] dark:text-[#DEDBD3]">
                <p className="break-words">{explanation.simpleIntro}</p>
                {explanation.newAnalogy && (
                  <p className="rounded-xl bg-[#FAF9F6] px-3.5 py-2.5 text-[13px] dark:bg-[#111110]">
                    <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-[#141413] dark:text-[#F4F3EE]">
                      Even simpler —
                    </span>{' '}
                    {explanation.newAnalogy}
                  </p>
                )}
                {explanation.stepByStep.length > 0 && (
                  <ol className="list-decimal space-y-1 pl-5 text-[13px]">
                    {explanation.stepByStep.map((s, i) => (
                      <li key={i} className="break-words">
                        {s}
                      </li>
                    ))}
                  </ol>
                )}
                {explanation.workedExample && (
                  <p className="border-l-2 border-[#141413] pl-3 text-[13px] dark:border-[#F4F3EE]">
                    <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-[#141413] dark:text-[#F4F3EE]">
                      Example —
                    </span>{' '}
                    {explanation.workedExample}
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => onRequestExplain('extend')}
                  disabled={explainLoading}
                  className="font-mono text-[10.5px] text-[#141413] underline underline-offset-4 transition hover:opacity-70 disabled:opacity-50 dark:text-[#F4F3EE]"
                >
                  {explainLoading ? 'Going deeper…' : 'Go even deeper →'}
                </button>
              </div>
            )}

            <form onSubmit={handleAskDoubt} className="flex gap-2">
              <input
                type="text"
                value={inlineDoubt}
                onChange={(e) => setInlineDoubt(e.target.value)}
                placeholder="Ask a specific doubt…"
                className="min-w-0 flex-1 rounded-xl border border-[#E8E5DE] bg-[#FAF9F6] px-3.5 py-2 text-base text-[#141413] placeholder:text-[#96938D] focus:border-[#141413] focus:outline-none sm:text-xs dark:border-[#262623] dark:bg-[#111110] dark:text-[#F4F3EE] dark:focus:border-[#F4F3EE]"
              />
              <button
                type="submit"
                disabled={!inlineDoubt.trim() || explainLoading}
                className="shrink-0 rounded-xl border border-[#141413] px-3.5 py-2 font-mono text-[11px] font-medium text-[#141413] transition hover:bg-[#141413] hover:text-[#FAF9F6] disabled:opacity-40 dark:border-[#F4F3EE] dark:text-[#F4F3EE] dark:hover:bg-[#F4F3EE] dark:hover:text-[#141413]"
              >
                Ask
              </button>
            </form>
          </div>
        </section>
      </div>
    </div>
  );
}
