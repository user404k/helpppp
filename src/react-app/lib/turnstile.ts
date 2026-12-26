export type TurnstileAction =
  | 'notes_generate'
  | 'notes_explain'
  | 'quiz_generate'
  | 'library_upload';

interface TurnstileRequest {
  action: TurnstileAction;
  label: string;
  siteKey: string;
  resolve: (token: string) => void;
  reject: (err: Error) => void;
}

type Listener = (req: TurnstileRequest | null) => void;

const DEFAULT_FALLBACK_SITE_KEY = '0x4AAAAAAHDJaIF4nWdgSC_a';
let configuredSiteKey = DEFAULT_FALLBACK_SITE_KEY;
let activeListener: Listener | null = null;
let queue: TurnstileRequest[] = [];
let currentRequest: TurnstileRequest | null = null;

export function setTurnstileSiteKey(siteKey?: string): void {
  const trimmed = siteKey?.trim();
  if (trimmed) configuredSiteKey = trimmed;
}

export function getTurnstileSiteKey(): string {
  return configuredSiteKey;
}

function flushNext(): void {
  if (currentRequest || queue.length === 0 || !activeListener) return;
  currentRequest = queue.shift() ?? null;
  activeListener(currentRequest);
}

export function subscribeTurnstileRequests(listener: Listener): () => void {
  activeListener = listener;
  if (currentRequest) {
    listener(currentRequest);
  } else {
    flushNext();
  }
  return () => {
    if (activeListener === listener) {
      activeListener = null;
    }
  };
}

export function completeTurnstileRequest(token: string): void {
  const req = currentRequest;
  currentRequest = null;
  activeListener?.(null);
  req?.resolve(token);
  flushNext();
}

export function cancelTurnstileRequest(message = 'Security check cancelled.'): void {
  const req = currentRequest;
  currentRequest = null;
  activeListener?.(null);
  req?.reject(new Error(message));
  flushNext();
}

/** Requests a fresh, single-use Turnstile token tagged with the given action. */
export function requestTurnstileToken(action: TurnstileAction, label = 'Quick security check…'): Promise<string> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Security check requires a browser.'));
  }
  return new Promise<string>((resolve, reject) => {
    queue.push({
      action,
      label,
      siteKey: configuredSiteKey,
      resolve,
      reject,
    });
    flushNext();
  });
}

let scriptPromise: Promise<void> | null = null;

export function loadTurnstileScript(): Promise<void> {
  if (typeof window === 'undefined') return Promise.reject(new Error('No window'));
  if ((window as { turnstile?: unknown }).turnstile) return Promise.resolve();
  if (scriptPromise) return scriptPromise;

  scriptPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src^="https://challenges.cloudflare.com/turnstile/v0/api.js"]',
    );
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => {
        scriptPromise = null;
        reject(new Error('Could not load Cloudflare security check.'));
      }, { once: true });
      return;
    }

    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      scriptPromise = null;
      reject(new Error('Could not load Cloudflare security check. Check your connection or ad blocker.'));
    };
    document.head.appendChild(script);
  });

  return scriptPromise;
}
