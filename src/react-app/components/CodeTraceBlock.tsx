import { useMemo, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  List,
} from 'lucide-react';
import type { CodeDryRunStep, CodeWalkthrough } from '../../shared/types';

interface CodeTraceBlockProps {
  walkthrough: CodeWalkthrough;
}

const KEYWORD_SET = new Set([
  'public', 'private', 'protected', 'class', 'interface', 'extends', 'implements',
  'static', 'void', 'final', 'new', 'return', 'if', 'else', 'for', 'while', 'do',
  'switch', 'case', 'break', 'continue', 'try', 'catch', 'finally', 'throw', 'throws',
  'this', 'super', 'abstract', 'synchronized', 'import', 'package', 'struct', 'typedef',
  'int', 'long', 'double', 'float', 'char', 'boolean', 'bool', 'String', 'null', 'true', 'false',
  'const', 'let', 'def', 'fn', 'sizeof', 'NULL', 'include',
]);

/** Minimal monochrome editorial syntax highlighter — stays 100% faithful to helpppp's ink palette. */
function highlightLine(line: string): ReactNode[] {
  const commentIdx = line.indexOf('//');
  const codePart = commentIdx >= 0 ? line.slice(0, commentIdx) : line;
  const commentPart = commentIdx >= 0 ? line.slice(commentIdx) : '';

  const nodes: ReactNode[] = [];
  const tokenRegex = /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b\d+\b|\b[A-Za-z_]\w*\b)/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(codePart)) !== null) {
    if (match.index > lastIdx) {
      nodes.push(codePart.slice(lastIdx, match.index));
    }
    const tok = match[0];
    if (tok.startsWith('"') || tok.startsWith("'")) {
      nodes.push(
        <span key={match.index} className="italic text-[#4F4D49] dark:text-[#A19E97]">
          {tok}
        </span>,
      );
    } else if (/^\d+$/.test(tok)) {
      nodes.push(
        <span key={match.index} className="underline decoration-[#D2CEC4] underline-offset-2 dark:decoration-[#3A3934]">
          {tok}
        </span>,
      );
    } else if (KEYWORD_SET.has(tok)) {
      nodes.push(
        <span key={match.index} className="font-semibold text-[#141413] dark:text-[#F4F3EE]">
          {tok}
        </span>,
      );
    } else {
      nodes.push(tok);
    }
    lastIdx = match.index + tok.length;
  }

  if (lastIdx < codePart.length) {
    nodes.push(codePart.slice(lastIdx));
  }
  if (commentPart) {
    nodes.push(
      <span key="comment" className="italic text-[#96938D] dark:text-[#6F6C66]">
        {commentPart}
      </span>,
    );
  }
  return nodes;
}

export function CodeTraceBlock({ walkthrough }: CodeTraceBlockProps) {
  const [copied, setCopied] = useState(false);
  const [showAllSteps, setShowAllSteps] = useState(false);
  const [showFunctions, setShowFunctions] = useState(true);
  const [showIssues, setShowIssues] = useState(false);
  const [stepIdx, setStepIdx] = useState(0);

  // Normalize trace steps so older saved sheets with only `dryRun: string[]` keep working cleanly
  const steps = useMemo<CodeDryRunStep[]>(() => {
    if (Array.isArray(walkthrough.traceSteps) && walkthrough.traceSteps.length > 0) {
      return walkthrough.traceSteps;
    }
    return (walkthrough.dryRun ?? []).filter(Boolean).map((action) => ({ action }));
  }, [walkthrough.traceSteps, walkthrough.dryRun]);

  const functions = useMemo(
    () => (Array.isArray(walkthrough.functions) ? walkthrough.functions.filter((f) => f && f.name) : []),
    [walkthrough.functions],
  );

  const hasDryRun = steps.length > 0;
  const clampedStep = hasDryRun ? Math.min(stepIdx, steps.length - 1) : 0;
  const currentStep = hasDryRun ? steps[clampedStep] : undefined;
  const activeLine = !showAllSteps && currentStep?.line ? currentStep.line : undefined;
  const codeLines = useMemo(() => walkthrough.code.split('\n'), [walkthrough.code]);

  // Quick lookup: line number → first matching trace step index (for click-to-trace!)
  const lineToStepIndex = useMemo(() => {
    const map = new Map<number, number>();
    steps.forEach((s, idx) => {
      if (typeof s.line === 'number' && !map.has(s.line)) {
        map.set(s.line, idx);
      }
    });
    return map;
  }, [steps]);

  const verification = walkthrough.verification;
  const isDraft = verification?.status === 'ai-draft';
  const hasIssues = Boolean(verification && verification.issues.length > 0);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(walkthrough.code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard unavailable in restricted contexts
    }
  };

  const jumpToLine = (lineNum?: number) => {
    if (!lineNum) return;
    const matchStep = lineToStepIndex.get(lineNum);
    if (matchStep !== undefined) {
      setShowAllSteps(false);
      setStepIdx(matchStep);
    }
  };

  const stateEntries = currentStep?.state ? Object.entries(currentStep.state) : [];

  return (
    <div className="print-break-inside-avoid mt-3.5 overflow-hidden rounded-xl border border-[#E8E5DE] bg-white dark:border-[#262623] dark:bg-[#181816]">
      {/* Header bar with honest verification badge */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E8E5DE] bg-[#FAF9F6] px-3 py-2 dark:border-[#262623] dark:bg-[#111110]">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="rounded bg-[#141413] px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.06em] text-[#FAF9F6] dark:bg-[#F4F3EE] dark:text-[#141413]">
            {walkthrough.language || 'code'}
          </span>
          <span className="truncate font-mono text-[10.5px] font-medium text-[#141413] dark:text-[#F4F3EE]">
            {walkthrough.title}
          </span>
          {verification && (
            <button
              type="button"
              onClick={() => hasIssues && setShowIssues((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[9px] font-medium ${
                isDraft
                  ? 'border border-[#FDE68A] bg-[#FFFBEB] text-[#92400E] dark:border-[#78350F]/60 dark:bg-[#78350F]/25 dark:text-[#FDE68A]'
                  : 'border border-[#E8E5DE] bg-white text-[#4F4D49] dark:border-[#262623] dark:bg-[#181816] dark:text-[#C7C4BC]'
              } ${hasIssues ? 'cursor-pointer hover:opacity-85' : 'cursor-default'}`}
              title={hasIssues ? 'Click to view static syntax check notes' : verification.label}
            >
              {isDraft ? (
                <AlertTriangle className="h-2.5 w-2.5" />
              ) : (
                <CheckCircle2 className="h-2.5 w-2.5" />
              )}
              {verification.label}
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="no-print inline-flex shrink-0 items-center gap-1 rounded-full border border-[#D2CEC4] bg-white px-2.5 py-0.5 font-mono text-[9.5px] text-[#141413] transition hover:border-[#141413] dark:border-[#3A3934] dark:bg-[#181816] dark:text-[#F4F3EE]"
        >
          {copied ? <Check className="h-2.5 w-2.5" /> : <Copy className="h-2.5 w-2.5" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>

      {/* Expandable static-check notes if syntax issues were caught */}
      {showIssues && hasIssues && (
        <ul className="border-b border-[#FDE68A] bg-[#FFFBEB] px-3.5 py-2 font-mono text-[10px] leading-snug text-[#92400E] dark:border-[#78350F]/50 dark:bg-[#78350F]/20 dark:text-[#FDE68A]">
          {verification!.issues.map((iss, i) => (
            <li key={i}>• {iss}</li>
          ))}
        </ul>
      )}

      {/* Code snippet with synced line-by-line dry-run highlight */}
      <pre className="overflow-x-auto py-2.5 font-mono text-[11.5px] leading-[1.6] text-[#33322F] dark:text-[#DEDBD3]">
        <code className="block min-w-full">
          {codeLines.map((line, i) => {
            const lineNum = i + 1;
            const isHighlighted = activeLine === lineNum;
            const clickableStep = lineToStepIndex.get(lineNum);
            return (
              <div
                key={i}
                onClick={clickableStep !== undefined ? () => {
                  setShowAllSteps(false);
                  setStepIdx(clickableStep);
                } : undefined}
                className={`flex transition-colors ${
                  isHighlighted
                    ? 'border-l-2 border-[#141413] bg-[#F2EFE9] pl-2.5 pr-3.5 dark:border-[#F4F3EE] dark:bg-[#262623]'
                    : 'border-l-2 border-transparent pl-2.5 pr-3.5'
                } ${clickableStep !== undefined ? 'cursor-pointer hover:bg-[#FAF9F6] dark:hover:bg-[#1E1E1B]' : ''}`}
                title={clickableStep !== undefined ? `Jump to dry-run step ${clickableStep + 1}` : undefined}
              >
                <span
                  className={`w-6 shrink-0 select-none pr-2.5 text-right text-[10px] ${
                    isHighlighted
                      ? 'font-semibold text-[#141413] dark:text-[#F4F3EE]'
                      : 'text-[#B8B4AA] dark:text-[#57554F]'
                  }`}
                >
                  {lineNum}
                </span>
                <span className="whitespace-pre">{highlightLine(line)}</span>
              </div>
            );
          })}
        </code>
      </pre>

      {/* Big-O Complexity strip */}
      {(walkthrough.timeComplexity || walkthrough.spaceComplexity) && (
        <div className="flex flex-wrap items-center gap-2 border-t border-[#E8E5DE] bg-[#FAF9F6] px-3 py-1.5 font-mono text-[10px] text-[#4F4D49] dark:border-[#262623] dark:bg-[#111110] dark:text-[#C7C4BC]">
          {walkthrough.timeComplexity && (
            <span>
              <strong className="text-[#141413] dark:text-[#F4F3EE]">Time:</strong> {walkthrough.timeComplexity}
            </span>
          )}
          {walkthrough.timeComplexity && walkthrough.spaceComplexity && (
            <span className="text-[#D2CEC4] dark:text-[#3A3934]">·</span>
          )}
          {walkthrough.spaceComplexity && (
            <span>
              <strong className="text-[#141413] dark:text-[#F4F3EE]">Space:</strong> {walkthrough.spaceComplexity}
            </span>
          )}
        </div>
      )}

      {/* Interactive step-by-step memory / stack / pointer dry-run trace + Live State Box */}
      {hasDryRun && (
        <div className="border-t border-[#E8E5DE] px-3 py-2.5 dark:border-[#262623]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-[9.5px] font-semibold uppercase tracking-[0.08em] text-[#6B6964] dark:text-[#A19E97]">
              Dry-run trace ({showAllSteps ? `all ${steps.length}` : `step ${clampedStep + 1}/${steps.length}`}
              {!showAllSteps && activeLine ? ` · line ${activeLine}` : ''})
            </span>
            <div className="no-print flex items-center gap-1">
              {!showAllSteps && (
                <>
                  <button
                    type="button"
                    disabled={clampedStep <= 0}
                    onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
                    className="inline-flex h-6 w-6 items-center justify-center rounded-full border border-[#E8E5DE] text-[#141413] hover:border-[#141413] disabled:opacity-30 dark:border-[#262623] dark:text-[#F4F3EE]"
                    aria-label="Previous trace step"
                  >
                    <ChevronLeft className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    disabled={clampedStep >= steps.length - 1}
                    onClick={() => setStepIdx((i) => Math.min(steps.length - 1, i + 1))}
                    className="inline-flex h-6 w-6 items-center justify-center rounded-full border border-[#E8E5DE] text-[#141413] hover:border-[#141413] disabled:opacity-30 dark:border-[#262623] dark:text-[#F4F3EE]"
                    aria-label="Next trace step"
                  >
                    <ChevronRight className="h-3 w-3" />
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => setShowAllSteps((v) => !v)}
                className="inline-flex items-center gap-1 rounded-full border border-[#E8E5DE] px-2 py-0.5 font-mono text-[9.5px] text-[#6B6964] hover:border-[#141413] hover:text-[#141413] dark:border-[#262623] dark:text-[#A19E97]"
              >
                <List className="h-2.5 w-2.5" />
                {showAllSteps ? 'Stepper' : 'All'}
              </button>
            </div>
          </div>

          {!showAllSteps && currentStep && (
            <div className="no-print mt-2 space-y-1.5">
              <p className="rounded-lg bg-[#FAF9F6] px-2.5 py-1.5 font-mono text-[11px] leading-snug text-[#141413] dark:bg-[#111110] dark:text-[#E8E5DC]">
                <span className="mr-1.5 font-semibold text-[#96938D]">{clampedStep + 1}.</span>
                {currentStep.action}
              </p>

              {/* Live variable / memory / pointer state chips */}
              {(stateEntries.length > 0 || currentStep.output) && (
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  <span className="font-mono text-[9px] font-semibold uppercase tracking-[0.06em] text-[#96938D]">
                    State:
                  </span>
                  {stateEntries.map(([key, val]) => (
                    <span
                      key={key}
                      className="rounded border border-[#E8E5DE] bg-white px-2 py-0.5 font-mono text-[10px] text-[#141413] dark:border-[#262623] dark:bg-[#111110] dark:text-[#F4F3EE]"
                    >
                      <span className="text-[#96938D]">{key}</span> = {val}
                    </span>
                  ))}
                  {currentStep.output && (
                    <span className="rounded bg-[#141413] px-2 py-0.5 font-mono text-[10px] font-medium text-[#FAF9F6] dark:bg-[#F4F3EE] dark:text-[#141413]">
                      out: {currentStep.output}
                    </span>
                  )}
                </div>
              )}
            </div>
          )}

          <ol className={`${showAllSteps ? 'mt-1.5 block' : 'mt-1.5 hidden print:block'} space-y-1`}>
            {steps.map((s, i) => (
              <li
                key={i}
                className="rounded-md bg-[#FAF9F6] px-2.5 py-1 font-mono text-[10.5px] leading-snug text-[#141413] dark:bg-[#111110] dark:text-[#E8E5DC]"
              >
                <span className="mr-1.5 text-[#96938D]">
                  {i + 1}.{s.line ? ` (L${s.line})` : ''}
                </span>
                {s.action}
                {s.state && Object.keys(s.state).length > 0 && (
                  <span className="ml-1.5 text-[9.5px] text-[#6B6964] dark:text-[#A19E97]">
                    [{Object.entries(s.state).map(([k, v]) => `${k}=${v}`).join(', ')}]
                  </span>
                )}
              </li>
            ))}
          </ol>
        </div>
      )}

      {/* Function / Method breakdown table (signature · params · return · job) */}
      {functions.length > 0 && (
        <div className="border-t border-[#E8E5DE] px-3 py-2 dark:border-[#262623]">
          <button
            type="button"
            onClick={() => setShowFunctions((v) => !v)}
            className="no-print flex w-full items-center justify-between py-0.5 text-left"
          >
            <span className="font-mono text-[9.5px] font-semibold uppercase tracking-[0.08em] text-[#6B6964] dark:text-[#A19E97]">
              Functions &amp; methods ({functions.length})
            </span>
            {showFunctions ? (
              <ChevronUp className="h-3 w-3 text-[#96938D]" />
            ) : (
              <ChevronDown className="h-3 w-3 text-[#96938D]" />
            )}
          </button>
          <p className="hidden font-mono text-[9.5px] font-semibold uppercase tracking-[0.08em] text-[#6B6964] print:block">
            Functions &amp; methods ({functions.length})
          </p>

          <div className={`${showFunctions ? 'mt-2 block' : 'mt-2 hidden print:block'} overflow-x-auto`}>
            <table className="w-full border-collapse text-left text-[11px]">
              <thead>
                <tr className="border-b border-[#E8E5DE] font-mono text-[9px] uppercase tracking-[0.06em] text-[#96938D] dark:border-[#262623]">
                  <th className="pb-1.5 pr-2 font-medium">Method</th>
                  <th className="pb-1.5 pr-2 font-medium">Returns</th>
                  <th className="pb-1.5 font-medium">What it does</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E8E5DE]/60 dark:divide-[#262623]/70">
                {functions.map((fn, idx) => (
                  <tr key={`${fn.name}-${idx}`} className="align-top">
                    <td className="py-1.5 pr-2 font-mono text-[10px] font-semibold text-[#141413] dark:text-[#F4F3EE]">
                      {fn.line && lineToStepIndex.has(fn.line) ? (
                        <button
                          type="button"
                          onClick={() => jumpToLine(fn.line)}
                          className="text-left underline decoration-[#D2CEC4] underline-offset-2 hover:decoration-[#141413]"
                          title={`Jump to line ${fn.line} trace`}
                        >
                          {fn.name}({fn.params === 'none' ? '' : fn.params})
                        </button>
                      ) : (
                        <span>{fn.name}({fn.params === 'none' ? '' : fn.params})</span>
                      )}
                      {fn.line && (
                        <span className="ml-1 font-normal text-[#96938D]">L{fn.line}</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap py-1.5 pr-2 font-mono text-[10px] text-[#6B6964] dark:text-[#A19E97]">
                      {fn.returnType}
                    </td>
                    <td className="py-1.5 text-[11px] leading-snug text-[#4F4D49] dark:text-[#C7C4BC]">
                      {fn.purpose}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Common exam / compile bug */}
      {walkthrough.commonBug && (
        <div className="border-t border-[#E8E5DE] bg-[#FAF9F6] px-3 py-2 text-[11.5px] leading-snug text-[#4F4D49] dark:border-[#262623] dark:bg-[#111110] dark:text-[#C7C4BC]">
          <span className="font-mono text-[9.5px] font-semibold uppercase tracking-[0.06em] text-[#9F1239] dark:text-[#FDA4AF]">
            Common bug —
          </span>{' '}
          {walkthrough.commonBug}
        </div>
      )}
    </div>
  );
}
