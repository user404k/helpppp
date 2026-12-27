import { useEffect, useRef, useState } from 'react';
import { Pause, Play, RotateCcw, Timer, X } from 'lucide-react';

interface FocusTimerProps {
  open: boolean;
  onClose: () => void;
}

const PRESETS = [
  { label: '15m Sprint', minutes: 15 },
  { label: '25m Focus', minutes: 25 },
  { label: '50m Deep', minutes: 50 },
  { label: '5m Break', minutes: 5 },
] as const;

function playGentleChime(): void {
  try {
    const AudioCtx =
      window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    [523.25, 659.25].forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, now + idx * 0.22);
      gain.gain.exponentialRampToValueAtTime(0.09, now + idx * 0.22 + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.22 + 0.65);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.22);
      osc.stop(now + idx * 0.22 + 0.7);
    });
  } catch {
    // ignore audio block errors
  }
}

export function FocusTimer({ open, onClose }: FocusTimerProps) {
  const [selectedMinutes, setSelectedMinutes] = useState(25);
  const [secondsLeft, setSecondsLeft] = useState(25 * 60);
  const [running, setRunning] = useState(false);
  const [completed, setCompleted] = useState(false);
  const baseTitleRef = useRef('helpppp. — one-click student studio');

  useEffect(() => {
    baseTitleRef.current = document.title;
  }, []);

  useEffect(() => {
    if (!running) {
      document.title = baseTitleRef.current;
      return;
    }
    const id = window.setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          setRunning(false);
          setCompleted(true);
          playGentleChime();
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [running]);

  useEffect(() => {
    if (!running) return;
    const m = String(Math.floor(secondsLeft / 60)).padStart(2, '0');
    const s = String(secondsLeft % 60).padStart(2, '0');
    document.title = `${m}:${s} · helpppp.`;
  }, [running, secondsLeft]);

  const applyPreset = (minutes: number) => {
    setSelectedMinutes(minutes);
    setSecondsLeft(minutes * 60);
    setRunning(false);
    setCompleted(false);
  };

  const reset = () => {
    setSecondsLeft(selectedMinutes * 60);
    setRunning(false);
    setCompleted(false);
  };

  if (!open && !running) return null;

  const mins = String(Math.floor(secondsLeft / 60)).padStart(2, '0');
  const secs = String(secondsLeft % 60).padStart(2, '0');
  const pct =
    selectedMinutes > 0
      ? Math.round(((selectedMinutes * 60 - secondsLeft) / (selectedMinutes * 60)) * 100)
      : 0;

  return (
    <div className="no-print fixed bottom-20 right-4 z-30 w-64 sm:bottom-5 sm:right-6">
      <div className="studio-card rounded-2xl p-4 shadow-xl animate-studio-in">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-[#96938D]">
            <Timer className="h-3 w-3" />
            {completed ? 'Sprint complete' : running ? 'Focusing' : 'Focus timer'}
          </span>
          <button
            type="button"
            onClick={() => {
              setRunning(false);
              onClose();
            }}
            className="rounded-full p-1 text-[#96938D] transition hover:bg-[#ECEAE3] hover:text-[#141413] dark:hover:bg-[#232320] dark:hover:text-[#F4F3EE]"
            aria-label="Hide focus timer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <p className="font-display mt-2 text-4xl font-bold tabular-nums tracking-[-0.04em] text-[#141413] dark:text-[#F4F3EE]">
          {mins}:{secs}
        </p>

        <div className="mt-2 h-[2px] w-full bg-[#E8E5DE] dark:bg-[#262623]">
          <div
            className="h-full bg-[#141413] transition-all duration-500 dark:bg-[#F4F3EE]"
            style={{ width: `${pct}%` }}
          />
        </div>

        <div className="mt-3 flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              if (secondsLeft === 0) setSecondsLeft(selectedMinutes * 60);
              setCompleted(false);
              setRunning((r) => !r);
            }}
            className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-full bg-[#141413] py-2 text-xs font-medium text-[#FAF9F6] transition hover:opacity-85 dark:bg-[#F4F3EE] dark:text-[#141413]"
          >
            {running ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            {running ? 'Pause' : 'Start'}
          </button>
          <button
            type="button"
            onClick={reset}
            className="flex h-8 w-8 items-center justify-center rounded-full border border-[#D2CEC4] text-[#6B6964] transition hover:border-[#141413] hover:text-[#141413] dark:border-[#3A3934] dark:text-[#A19E97] dark:hover:border-[#F4F3EE] dark:hover:text-[#F4F3EE]"
            aria-label="Reset timer"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="mt-3 grid grid-cols-2 gap-1.5">
          {PRESETS.map((p) => (
            <button
              key={p.label}
              type="button"
              onClick={() => applyPreset(p.minutes)}
              className={`rounded-lg border px-2 py-1 font-mono text-[10px] transition ${
                selectedMinutes === p.minutes
                  ? 'border-[#141413] bg-[#F2EFE9] text-[#141413] dark:border-[#F4F3EE] dark:bg-[#22221F] dark:text-[#F4F3EE]'
                  : 'border-[#E8E5DE] text-[#6B6964] hover:border-[#141413] dark:border-[#262623] dark:text-[#A19E97]'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
