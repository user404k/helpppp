import { useEffect, useId, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Maximize2, X } from 'lucide-react';
import type { MindMapBranch, NoteTopic } from '../../shared/types';

interface TopicDiagramProps {
  topic: NoteTopic;
  topicNumber: number;
}

type DiagramTab = 'diagram' | 'mindmap';

let mermaidLoader: Promise<typeof import('mermaid')['default']> | null = null;
let lastMermaidTheme: 'light' | 'dark' | null = null;

async function getMermaidInstance(isDark: boolean) {
  if (!mermaidLoader) {
    mermaidLoader = import('mermaid').then((m) => m.default);
  }
  const mermaid = await mermaidLoader;
  const targetTheme = isDark ? 'dark' : 'light';
  if (lastMermaidTheme !== targetTheme) {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      suppressErrorRendering: true,
      theme: 'base',
      themeVariables: isDark
        ? {
            background: '#111110',
            primaryColor: '#1E1E1B',
            primaryTextColor: '#F4F3EE',
            primaryBorderColor: '#4A4942',
            secondaryColor: '#181816',
            secondaryTextColor: '#DEDBD3',
            secondaryBorderColor: '#3A3934',
            tertiaryColor: '#141413',
            tertiaryTextColor: '#C7C4BC',
            tertiaryBorderColor: '#3A3934',
            lineColor: '#8E8B84',
            textColor: '#F4F3EE',
            fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, sans-serif',
            fontSize: '12px',
            edgeLabelBackground: '#111110',
          }
        : {
            background: '#FAF9F6',
            primaryColor: '#FFFFFF',
            primaryTextColor: '#141413',
            primaryBorderColor: '#141413',
            secondaryColor: '#F2EFE9',
            secondaryTextColor: '#141413',
            secondaryBorderColor: '#B8B4AA',
            tertiaryColor: '#FAF9F6',
            tertiaryTextColor: '#4F4D49',
            tertiaryBorderColor: '#D2CEC4',
            lineColor: '#6B6964',
            textColor: '#141413',
            fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, sans-serif',
            fontSize: '12px',
            edgeLabelBackground: '#FAF9F6',
          },
      flowchart: {
        curve: 'basis',
        padding: 10,
        nodeSpacing: 28,
        rankSpacing: 32,
      },
    });
    lastMermaidTheme = targetTheme;
  }
  return mermaid;
}

function useIsDarkMode(): boolean {
  const [isDark, setIsDark] = useState(() =>
    typeof document !== 'undefined' ? document.documentElement.classList.contains('dark') : false,
  );

  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    const el = document.documentElement;
    const sync = () => setIsDark(el.classList.contains('dark'));
    sync();
    const obs = new MutationObserver(sync);
    obs.observe(el, { attributes: true, attributeFilter: ['class'] });
    return () => obs.disconnect();
  }, []);

  return isDark;
}

function sanitizeMermaid(raw?: string): string {
  if (!raw) return '';
  let cleaned = raw
    .trim()
    .replace(/^```(?:mermaid)?\s*/i, '')
    .replace(/```\s*$/, '')
    .trim();
  if (!cleaned) return '';
  // Guard against broken HTML scripts/tags even under strict securityLevel
  cleaned = cleaned.replace(/<script[\s\S]*?<\/script>/gi, '');
  if (!/^(?:flowchart|graph|sequenceDiagram|stateDiagram|stateDiagram-v2|classDiagram)\b/i.test(cleaned)) {
    return '';
  }
  return cleaned;
}

function shorten(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  const cut = clean.slice(0, maxLen - 1);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > maxLen * 0.55 ? cut.slice(0, lastSpace) : cut).trim()}…`;
}

function deriveMindMapBranches(topic: NoteTopic): MindMapBranch[] {
  if (topic.mindMapBranches && topic.mindMapBranches.length >= 2) {
    return topic.mindMapBranches.slice(0, 4).map((b) => ({
      label: shorten(b.label, 24),
      children: (b.children || []).filter(Boolean).slice(0, 3).map((c) => shorten(c, 34)),
    }));
  }

  const branches: MindMapBranch[] = [];
  if (topic.flowSteps && topic.flowSteps.length > 0) {
    branches.push({
      label: 'How it works',
      children: topic.flowSteps.slice(0, 3).map((s) => shorten(s, 32)),
    });
  }
  if (topic.keyPoints.length > 0) {
    branches.push({
      label: 'Core ideas',
      children: topic.keyPoints.slice(0, 3).map((p) => shorten(p, 34)),
    });
  }
  if (topic.definitionsOrFormulas.length > 0) {
    branches.push({
      label: 'Rules / formulas',
      children: topic.definitionsOrFormulas.slice(0, 2).map((d) => shorten(d, 34)),
    });
  }
  if (topic.examTrap || topic.examScoreTip) {
    branches.push({
      label: 'Exam focus',
      children: [topic.examScoreTip, topic.examTrap]
        .filter((x): x is string => Boolean(x))
        .slice(0, 2)
        .map((s) => shorten(s, 34)),
    });
  }

  if (branches.length === 0) {
    return [
      { label: 'Core idea', children: [shorten(topic.summary || topic.title, 34)] },
      { label: 'Remember', children: [shorten(topic.memoryHook || 'Key exam rule', 32)] },
    ];
  }
  return branches.slice(0, 4);
}

/** Crisp custom SVG branching mind map — zero dependencies, prints sharply everywhere, never fails to parse. */
function MindMapSvg({
  title,
  branches,
  isDark,
}: {
  title: string;
  branches: MindMapBranch[];
  isDark: boolean;
}) {
  const ink = isDark ? '#F4F3EE' : '#141413';
  const muted = isDark ? '#C7C4BC' : '#4F4D49';
  const line = isDark ? '#4A4942' : '#B8B4AA';
  const cardBg = isDark ? '#181816' : '#FFFFFF';
  const rootBg = isDark ? '#F4F3EE' : '#141413';
  const rootInk = isDark ? '#141413' : '#FAF9F6';

  const count = Math.max(1, branches.length);
  const rowHeights = branches.map((b) => Math.max(1, b.children.length) * 26 + 18);
  const totalHeight = Math.max(146, rowHeights.reduce((a, b) => a + b, 0) + 18);
  const centerY = totalHeight / 2;
  const width = 620;
  const rootX = 14;
  const rootW = 148;
  const rootH = 44;
  const branchX = 210;
  const branchW = 136;
  const branchH = 26;
  const leafX = 392;
  const leafW = 214;

  let cursorY = 12;

  return (
    <svg
      viewBox={`0 0 ${width} ${totalHeight}`}
      width="100%"
      height="auto"
      role="img"
      aria-label={`Mind map for ${title}`}
      className="block max-w-full"
    >
      {/* Root topic node */}
      <rect
        x={rootX}
        y={centerY - rootH / 2}
        width={rootW}
        height={rootH}
        rx={10}
        fill={rootBg}
      />
      <text
        x={rootX + rootW / 2}
        y={centerY + 4}
        textAnchor="middle"
        fill={rootInk}
        fontSize="11.5"
        fontWeight="600"
        fontFamily="Space Grotesk, Inter, sans-serif"
      >
        {shorten(title, 20)}
      </text>

      {branches.map((branch, bIdx) => {
        const blockH = rowHeights[bIdx];
        const bCenterY = cursorY + blockH / 2;
        const leafCount = Math.max(1, branch.children.length);
        const startLeafY = bCenterY - ((leafCount - 1) * 26) / 2;

        const pathRootToBranch = `M ${rootX + rootW} ${centerY} C ${rootX + rootW + 26} ${centerY}, ${branchX - 24} ${bCenterY}, ${branchX} ${bCenterY}`;

        const node = (
          <g key={`${branch.label}-${bIdx}`}>
            <path d={pathRootToBranch} fill="none" stroke={line} strokeWidth="1.25" />

            {/* Branch label node */}
            <rect
              x={branchX}
              y={bCenterY - branchH / 2}
              width={branchW}
              height={branchH}
              rx={7}
              fill={cardBg}
              stroke={ink}
              strokeWidth="1"
            />
            <text
              x={branchX + branchW / 2}
              y={bCenterY + 3.5}
              textAnchor="middle"
              fill={ink}
              fontSize="10.2"
              fontWeight="600"
              fontFamily="JetBrains Mono, monospace"
            >
              {shorten(branch.label, 19)}
            </text>

            {/* Leaf detail nodes */}
            {branch.children.map((leaf, lIdx) => {
              const ly = startLeafY + lIdx * 26;
              const leafPath = `M ${branchX + branchW} ${bCenterY} C ${branchX + branchW + 22} ${bCenterY}, ${leafX - 22} ${ly}, ${leafX} ${ly}`;
              return (
                <g key={`${bIdx}-${lIdx}`}>
                  <path d={leafPath} fill="none" stroke={line} strokeWidth="1" strokeDasharray={lIdx % 2 === 1 ? '3 2' : undefined} />
                  <circle cx={leafX} cy={ly} r={2.2} fill={ink} />
                  <rect
                    x={leafX + 6}
                    y={ly - 10}
                    width={leafW - 6}
                    height={20}
                    rx={5}
                    fill={cardBg}
                    stroke={line}
                    strokeWidth="0.75"
                  />
                  <text
                    x={leafX + 14}
                    y={ly + 3.5}
                    fill={muted}
                    fontSize="9.8"
                    fontFamily="Inter, sans-serif"
                  >
                    {shorten(leaf, 35)}
                  </text>
                </g>
              );
            })}
          </g>
        );

        cursorY += blockH + (count > 1 ? 0 : 0);
        return node;
      })}
    </svg>
  );
}

/**
 * Hybrid per-topic visual block:
 * - Tries Mermaid.js flowchart/state/sequence diagram first (monochrome themed)
 * - Seamlessly falls back to a crisp custom SVG branching mind map if Mermaid fails
 * - Toggle pills let students switch between Diagram & Mind map, plus Zoom modal for dense flows
 */
export function TopicDiagram({ topic, topicNumber }: TopicDiagramProps) {
  const isDark = useIsDarkMode();
  const rawId = useId();
  const safeDomId = useMemo(
    () => `helpppp-mmd-${topicNumber}-${rawId.replace(/[^a-zA-Z0-9]/g, '')}`,
    [topicNumber, rawId],
  );

  const mermaidSource = useMemo(() => sanitizeMermaid(topic.diagramMermaid), [topic.diagramMermaid]);
  const branches = useMemo(() => deriveMindMapBranches(topic), [topic]);

  const [activeTab, setActiveTab] = useState<DiagramTab>(mermaidSource ? 'diagram' : 'mindmap');
  const [renderedSvg, setRenderedSvg] = useState<string>('');
  const [mermaidFailed, setMermaidFailed] = useState<boolean>(!mermaidSource);
  const [zoomed, setZoomed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (!mermaidSource) {
      setMermaidFailed(true);
      setRenderedSvg('');
      setActiveTab('mindmap');
      return;
    }

    setMermaidFailed(false);
    (async () => {
      try {
        const mermaid = await getMermaidInstance(isDark);
        const renderId = `${safeDomId}-${isDark ? 'd' : 'l'}`;
        const { svg } = await mermaid.render(renderId, mermaidSource);
        if (!cancelled && svg && svg.includes('<svg')) {
          setRenderedSvg(svg);
          setMermaidFailed(false);
        } else if (!cancelled) {
          setMermaidFailed(true);
          setActiveTab('mindmap');
        }
      } catch {
        // Fallback seamlessly to custom SVG mind map on ANY parse/render error
        if (!cancelled) {
          setMermaidFailed(true);
          setRenderedSvg('');
          setActiveTab('mindmap');
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [mermaidSource, isDark, safeDomId]);

  useEffect(() => {
    if (!zoomed) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setZoomed(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [zoomed]);

  const showMermaid = activeTab === 'diagram' && !mermaidFailed && Boolean(renderedSvg);

  return (
    <>
      <div className="print-break-inside-avoid mt-3.5 rounded-xl border border-[#E8E5DE] bg-[#FAF9F6] p-3 sm:mt-3 dark:border-[#262623] dark:bg-[#111110]">
        <div className="mb-2 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {!mermaidFailed && (
              <>
                <button
                  type="button"
                  onClick={() => setActiveTab('diagram')}
                  className={`no-print rounded-full px-2.5 py-0.5 font-mono text-[9.5px] font-medium transition ${
                    activeTab === 'diagram'
                      ? 'bg-[#141413] text-[#FAF9F6] dark:bg-[#F4F3EE] dark:text-[#141413]'
                      : 'border border-[#E8E5DE] bg-white text-[#6B6964] hover:border-[#141413] dark:border-[#262623] dark:bg-[#181816] dark:text-[#A19E97]'
                  }`}
                >
                  Diagram
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('mindmap')}
                  className={`no-print rounded-full px-2.5 py-0.5 font-mono text-[9.5px] font-medium transition ${
                    activeTab === 'mindmap'
                      ? 'bg-[#141413] text-[#FAF9F6] dark:bg-[#F4F3EE] dark:text-[#141413]'
                      : 'border border-[#E8E5DE] bg-white text-[#6B6964] hover:border-[#141413] dark:border-[#262623] dark:bg-[#181816] dark:text-[#A19E97]'
                  }`}
                >
                  Mind map
                </button>
              </>
            )}
            <span className={`${mermaidFailed ? 'inline' : 'hidden print:inline'} font-mono text-[9.5px] font-semibold uppercase tracking-[0.08em] text-[#6B6964] dark:text-[#A19E97]`}>
              Visual map
            </span>
          </div>

          <button
            type="button"
            onClick={() => setZoomed(true)}
            className="no-print inline-flex items-center gap-1 rounded-full border border-transparent px-2 py-0.5 font-mono text-[9.5px] text-[#6B6964] transition hover:border-[#D2CEC4] hover:text-[#141413] dark:text-[#A19E97] dark:hover:border-[#3A3934] dark:hover:text-[#F4F3EE]"
            title="Expand diagram"
            aria-label={`Expand visual map for ${topic.title}`}
          >
            <Maximize2 className="h-2.5 w-2.5" />
            Expand
          </button>
        </div>

        <div className="overflow-x-auto">
          {showMermaid ? (
            <div
              className="topic-mermaid-wrap flex min-w-0 justify-center [&_svg]:h-auto [&_svg]:max-w-full"
              dangerouslySetInnerHTML={{ __html: renderedSvg }}
            />
          ) : (
            <MindMapSvg title={topic.title} branches={branches} isDark={isDark} />
          )}
        </div>
      </div>

      {zoomed &&
        createPortal(
          <div
            className="no-print fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
            onClick={() => setZoomed(false)}
          >
            <div
              className="max-h-[90vh] w-full max-w-4xl overflow-auto rounded-2xl border border-[#E8E5DE] bg-[#FAF9F6] p-5 shadow-2xl sm:p-6 dark:border-[#262623] dark:bg-[#111110]"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="mb-4 flex items-start justify-between gap-4 border-b border-[#E8E5DE] pb-3 dark:border-[#262623]">
                <div>
                  <p className="font-mono text-[10px] uppercase tracking-[0.1em] text-[#96938D]">
                    {String(topicNumber).padStart(2, '0')} · {topic.moduleLabel} · {showMermaid ? 'Flow diagram' : 'Mind map'}
                  </p>
                  <h4 className="font-display mt-0.5 text-lg font-semibold text-[#141413] dark:text-[#F4F3EE]">
                    {topic.title}
                  </h4>
                </div>
                <button
                  type="button"
                  onClick={() => setZoomed(false)}
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[#D2CEC4] text-[#141413] hover:bg-[#141413] hover:text-[#FAF9F6] dark:border-[#3A3934] dark:text-[#F4F3EE] dark:hover:bg-[#F4F3EE] dark:hover:text-[#141413]"
                  aria-label="Close diagram preview"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              {showMermaid ? (
                <div
                  className="flex justify-center [&_svg]:h-auto [&_svg]:max-h-[70vh] [&_svg]:w-full [&_svg]:max-w-full"
                  dangerouslySetInnerHTML={{ __html: renderedSvg }}
                />
              ) : (
                <MindMapSvg title={topic.title} branches={branches} isDark={isDark} />
              )}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
