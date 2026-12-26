import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Loader2, ShieldCheck, X } from 'lucide-react';
import {
  cancelTurnstileRequest,
  completeTurnstileRequest,
  loadTurnstileScript,
  subscribeTurnstileRequests,
  type TurnstileAction,
} from '../lib/turnstile';

interface TurnstileGlobal {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      action: TurnstileAction;
      theme?: 'light' | 'dark' | 'auto';
      size?: 'normal' | 'compact' | 'flexible';
      callback?: (token: string) => void;
      'error-callback'?: (code?: string) => void;
      'expired-callback'?: () => void;
    },
  ) => string;
  remove: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileGlobal;
  }
}

interface PendingReq {
  action: TurnstileAction;
  label: string;
  siteKey: string;
}

export function TurnstileHost() {
  const [req, setReq] = useState<PendingReq | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [errorMsg, setErrorMsg] = useState('');
  const mountRef = useRef<HTMLDivElement>(null);
  const widgetIdRef = useRef<string | null>(null);

  useEffect(() => {
    return subscribeTurnstileRequests((next) => {
      if (!next) {
        setReq(null);
        setStatus('loading');
        setErrorMsg('');
        return;
      }
      setReq({ action: next.action, label: next.label, siteKey: next.siteKey });
      setStatus('loading');
      setErrorMsg('');
    });
  }, []);

  useEffect(() => {
    if (!req) return;
    let cancelled = false;

    const cleanupWidget = () => {
      if (widgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.remove(widgetIdRef.current);
        } catch {
          // ignore
        }
        widgetIdRef.current = null;
      }
    };

    const run = async () => {
      try {
        await loadTurnstileScript();
        if (cancelled || !mountRef.current || !window.turnstile) return;
        cleanupWidget();
        mountRef.current.innerHTML = '';
        const isDark = document.documentElement.classList.contains('dark');
        setStatus('ready');
        widgetIdRef.current = window.turnstile.render(mountRef.current, {
          sitekey: req.siteKey,
          action: req.action,
          theme: isDark ? 'dark' : 'light',
          size: 'normal',
          callback: (token: string) => {
            if (cancelled) return;
            cleanupWidget();
            completeTurnstileRequest(token);
          },
          'error-callback': () => {
            if (cancelled) return;
            setStatus('error');
            setErrorMsg('Verification failed. Disable strict blockers for challenges.cloudflare.com and retry.');
          },
          'expired-callback': () => {
            if (cancelled) return;
            setStatus('error');
            setErrorMsg('Verification expired. Please cancel and try again.');
          },
        });
      } catch (err) {
        if (cancelled) return;
        setStatus('error');
        setErrorMsg(err instanceof Error ? err.message : 'Could not load security check.');
      }
    };

    void run();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        cleanupWidget();
        cancelTurnstileRequest();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      cancelled = true;
      window.removeEventListener('keydown', onKeyDown);
      cleanupWidget();
    };
  }, [req]);

  if (!req || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="no-print fixed inset-0 z-[60] flex items-center justify-center bg-[#141413]/35 p-4 backdrop-blur-[2px] dark:bg-black/65"
      onClick={() => cancelTurnstileRequest()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Security verification"
        className="studio-card w-full max-w-sm rounded-3xl p-5 shadow-2xl animate-studio-in sm:p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#141413] text-[#FAF9F6] dark:bg-[#F4F3EE] dark:text-[#141413]">
              <ShieldCheck className="h-4 w-4" />
            </span>
            <div>
              <p className="font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-[#96938D]">
                Bot Protection
              </p>
              <p className="font-display text-sm font-semibold text-[#141413] dark:text-[#F4F3EE]">
                {req.label}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => cancelTurnstileRequest()}
            className="rounded-full p-1.5 text-[#96938D] transition hover:bg-[#ECEAE3] hover:text-[#141413] dark:hover:bg-[#232320] dark:hover:text-[#F4F3EE]"
            aria-label="Cancel verification"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 flex min-h-[72px] flex-col items-center justify-center rounded-2xl border border-[#E8E5DE] bg-[#FAF9F6] px-3 py-4 dark:border-[#262623] dark:bg-[#111110]">
          {status === 'loading' && (
            <div className="flex items-center gap-2 font-mono text-[11px] text-[#6B6964] dark:text-[#A19E97]">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Loading Cloudflare check…
            </div>
          )}
          <div ref={mountRef} className={status === 'loading' ? 'hidden' : 'flex justify-center'} />
          {status === 'error' && (
            <p className="mt-2 text-center font-mono text-[11px] text-[#9F1239] dark:text-[#FECDD3]">
              {errorMsg}
            </p>
          )}
        </div>

        <p className="mt-3 text-center font-mono text-[10px] text-[#96938D]">
          Protected by Cloudflare Turnstile · zero login required
        </p>
      </div>
    </div>,
    document.body,
  );
}
