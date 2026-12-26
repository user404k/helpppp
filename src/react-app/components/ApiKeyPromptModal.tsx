import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ExternalLink, KeyRound, Loader2, X } from 'lucide-react';
import { testGeminiKeyApi } from '../lib/api';

interface ApiKeyPromptModalProps {
  open: boolean;
  onDeny: () => void;
  onSaveKey: (key: string) => void;
}

export function ApiKeyPromptModal({ open, onDeny, onSaveKey }: ApiKeyPromptModalProps) {
  const [step, setStep] = useState<'ask' | 'connect'>('ask');
  const [keyDraft, setKeyDraft] = useState('');
  const [showKeyText, setShowKeyText] = useState(false);
  const [testingKey, setTestingKey] = useState(false);
  const [keyStatus, setKeyStatus] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    setStep('ask');
    setKeyDraft('');
    setShowKeyText(false);
    setTestingKey(false);
    setKeyStatus(null);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onDeny();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onDeny]);

  if (!open || typeof document === 'undefined') return null;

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

  const handleSubmit = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = keyDraft.trim();
    if (!trimmed) {
      setKeyStatus({ ok: false, text: 'Paste your Gemini API key first, or click Not now.' });
      return;
    }
    onSaveKey(trimmed);
  };

  return createPortal(
    <div
      className="no-print fixed inset-0 z-50 flex items-center justify-center bg-[#141413]/35 p-4 backdrop-blur-[2px] dark:bg-black/65"
      onClick={onDeny}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="api-key-prompt-title"
        className="studio-card pb-safe-lg max-h-[88dvh] w-full max-w-md overflow-y-auto overscroll-contain rounded-3xl p-6 shadow-2xl animate-studio-in sm:p-7"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top row */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#141413] text-[#FAF9F6] dark:bg-[#F4F3EE] dark:text-[#141413]">
              <KeyRound className="h-4 w-4" />
            </span>
            <p className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-[#96938D]">
              {step === 'ask' ? 'Optional · Connect API' : 'Gemini API Key'}
            </p>
          </div>
          <button
            type="button"
            onClick={onDeny}
            className="rounded-full p-1.5 text-[#96938D] transition hover:bg-[#ECEAE3] hover:text-[#141413] dark:hover:bg-[#232320] dark:hover:text-[#F4F3EE]"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {step === 'ask' ? (
          <div className="mt-5 space-y-5">
            <div>
              <h2
                id="api-key-prompt-title"
                className="font-display text-2xl font-bold leading-[1.1] tracking-[-0.03em] text-[#141413] dark:text-[#F4F3EE]"
              >
                Connect your Gemini API key?
              </h2>
              <p className="mt-2.5 text-[13.5px] leading-relaxed text-[#6B6964] dark:text-[#A19E97]">
                Use your own free key for sharper notes, bigger PDFs, smarter quizzes, and direct YouTube video support. Stored only in your browser — never on our servers.
              </p>
            </div>

            <div className="flex flex-col-reverse gap-2.5 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={onDeny}
                className="rounded-full border border-[#D2CEC4] bg-white px-5 py-2.5 text-[13px] font-medium text-[#141413] transition hover:border-[#141413] dark:border-[#3A3934] dark:bg-[#181816] dark:text-[#F4F3EE] dark:hover:border-[#F4F3EE]"
              >
                Deny
              </button>
              <button
                type="button"
                onClick={() => setStep('connect')}
                className="rounded-full bg-[#141413] px-6 py-2.5 text-[13px] font-medium text-[#FAF9F6] transition hover:opacity-85 dark:bg-[#F4F3EE] dark:text-[#141413]"
              >
                Accept
              </button>
            </div>

            <p className="border-t border-[#E8E5DE] pt-3.5 font-mono text-[10px] leading-relaxed text-[#96938D] dark:border-[#262623]">
              If you deny, helpppp. keeps working normally and won&apos;t ask again during this session.
            </p>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            <div>
              <h2
                id="api-key-prompt-title"
                className="font-display text-xl font-bold tracking-[-0.025em] text-[#141413] dark:text-[#F4F3EE]"
              >
                Paste your API key
              </h2>
              <p className="mt-1.5 text-[13px] leading-relaxed text-[#6B6964] dark:text-[#A19E97]">
                Grab a free key below, test it if you like, and save it to connect.
              </p>
            </div>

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
              <label
                htmlFor="api-key-prompt-input"
                className="block font-mono text-[10px] uppercase tracking-[0.08em] text-[#96938D]"
              >
                API key
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="api-key-prompt-input"
                  type={showKeyText ? 'text' : 'password'}
                  value={keyDraft}
                  onChange={(e) => {
                    setKeyDraft(e.target.value);
                    if (keyStatus) setKeyStatus(null);
                  }}
                  placeholder="AIza..."
                  autoComplete="off"
                  autoFocus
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

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="submit"
                className="rounded-full bg-[#141413] px-5 py-2.5 text-xs font-medium text-[#FAF9F6] transition hover:opacity-85 dark:bg-[#F4F3EE] dark:text-[#141413]"
              >
                Save &amp; connect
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
              <button
                type="button"
                onClick={onDeny}
                className="px-2.5 py-2.5 font-mono text-[11px] text-[#96938D] underline underline-offset-4 transition hover:text-[#141413] dark:hover:text-[#F4F3EE]"
              >
                Not now
              </button>
            </div>

            <div className="flex items-center justify-between gap-3 border-t border-[#E8E5DE] pt-3.5 dark:border-[#262623]">
              <button
                type="button"
                onClick={() => setStep('ask')}
                className="inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.06em] text-[#96938D] transition hover:text-[#141413] dark:hover:text-[#F4F3EE]"
              >
                <ArrowLeft className="h-3 w-3" />
                Back
              </button>
              <p className="text-right font-mono text-[10px] leading-snug text-[#96938D]">
                Never stored in D1, R2, or logs.
              </p>
            </div>
          </form>
        )}
      </div>
    </div>,
    document.body,
  );
}
