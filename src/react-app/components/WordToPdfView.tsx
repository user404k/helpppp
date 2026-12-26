import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowUp,
  Download,
  Printer,
  ArrowRight,
  Loader2,
  X,
} from 'lucide-react';
import type { DriveFileItem, SourceDocument, SourceFileType } from '../../shared/types';
import {
  downloadElementAsPdf,
  parseDocxFile,
  parsePresentationFile,
  detectModulesFromText,
} from '../lib/documents';
import { downloadDriveFileApi, tryServerDocxConvert } from '../lib/api';
import { GoogleDrivePicker } from './GoogleDrivePicker';

interface WordToPdfViewProps {
  docxConverterConfigured: boolean;
  onSendToNotes: (doc: SourceDocument) => void;
}

export function WordToPdfView({ docxConverterConfigured, onSendToNotes }: WordToPdfViewProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);

  const [file, setFile] = useState<File | null>(null);
  const [sourceKind, setSourceKind] = useState<'docx' | 'pptx' | 'ppt'>('docx');
  const [slideCount, setSlideCount] = useState<number | null>(null);
  const [fileNotice, setFileNotice] = useState<string>('');
  const [html, setHtml] = useState<string>('');
  const [plainText, setPlainText] = useState<string>('');
  const [isDragging, setIsDragging] = useState(false);
  const [isParsing, setIsParsing] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);
  const [downloadedOnce, setDownloadedOnce] = useState(false);
  const [error, setError] = useState('');
  const [showHowItWorks, setShowHowItWorks] = useState(false);
  const [showDriveModal, setShowDriveModal] = useState(false);
  const [importingDrive, setImportingDrive] = useState(false);
  const [serverMsg, setServerMsg] = useState('');
  const [tryingServer, setTryingServer] = useState(false);

  useEffect(() => {
    if (!showDriveModal) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowDriveModal(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [showDriveModal]);

  const processFile = async (selected: File) => {
    setError('');
    setServerMsg('');
    setFileNotice('');
    setDownloadedOnce(false);
    setSlideCount(null);

    const lower = selected.name.toLowerCase();
    const isDocx =
      lower.endsWith('.docx') ||
      selected.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    const isPptx =
      lower.endsWith('.pptx') ||
      selected.type === 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
    const isPpt =
      (lower.endsWith('.ppt') && !lower.endsWith('.pptx')) ||
      selected.type === 'application/vnd.ms-powerpoint';

    if (!isDocx && !isPptx && !isPpt) {
      setError('Drop a .docx, .pptx, or .ppt file. (Save older .doc files as .docx first.)');
      return;
    }

    setFile(selected);
    setIsParsing(true);
    try {
      if (isDocx) {
        const result = await parseDocxFile(selected);
        setSourceKind('docx');
        setHtml(result.html);
        setPlainText(result.text);
      } else {
        const result = await parsePresentationFile(selected);
        setSourceKind(isPpt && result.isLegacyBinary ? 'ppt' : 'pptx');
        setSlideCount(result.slideCount);
        setHtml(result.html);
        setPlainText(result.text);
        if (result.warnings.length > 0) {
          setFileNotice(result.warnings[0]);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read this file.');
      setFile(null);
      setHtml('');
      setPlainText('');
      setSlideCount(null);
    } finally {
      setIsParsing(false);
    }
  };

  const handleDriveImport = async (items: DriveFileItem[]) => {
    const first = items[0];
    if (!first) return;
    setError('');
    setImportingDrive(true);
    try {
      const downloaded = await downloadDriveFileApi(first);
      setShowDriveModal(false);
      await processFile(downloaded);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not import file from Google Drive.');
    } finally {
      setImportingDrive(false);
    }
  };

  const resetFile = () => {
    setFile(null);
    setSourceKind('docx');
    setSlideCount(null);
    setFileNotice('');
    setHtml('');
    setPlainText('');
    setError('');
    setServerMsg('');
    setDownloadedOnce(false);
    if (inputRef.current) inputRef.current.value = '';
  };

  const handleDownloadPdf = async () => {
    if (!previewRef.current || !file) return;
    setIsDownloading(true);
    setError('');
    try {
      const pdfName = file.name.replace(/\.(docx|pptx|ppt)$/i, '.pdf');
      await downloadElementAsPdf(previewRef.current, pdfName, { compactMarginMm: 12, scale: 2 });
      setDownloadedOnce(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'PDF download failed.');
    } finally {
      setIsDownloading(false);
    }
  };

  const handleServerConvert = async () => {
    if (!file) return;
    setTryingServer(true);
    setServerMsg('');
    try {
      const res = await tryServerDocxConvert(file);
      if (res.ok && res.blob) {
        const url = URL.createObjectURL(res.blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = file.name.replace(/\.(docx|pptx|ppt)$/i, '.pdf');
        a.click();
        URL.revokeObjectURL(url);
        setDownloadedOnce(true);
        setServerMsg('Converted via server converter.');
      } else {
        setServerMsg(res.message || 'Server converter is not configured yet.');
      }
    } finally {
      setTryingServer(false);
    }
  };

  const handleMakeNotes = () => {
    if (!file || !plainText) return;
    const approxPages = slideCount ?? Math.max(1, Math.round(plainText.length / 2600));
    const finalSourceType: SourceFileType = sourceKind;
    onSendToNotes({
      id: crypto.randomUUID(),
      title: file.name.replace(/\.(docx|pptx|ppt)$/i, ''),
      sourceType: finalSourceType,
      text: plainText,
      pageCount: approxPages,
      detectedModules: detectModulesFromText(plainText),
      rawFileName: file.name,
      createdAt: new Date().toISOString(),
    });
  };

  const wordCount = plainText.split(/\s+/).filter(Boolean).length;

  // Initial ultra-minimal one-action hero (iLovePDF meets Apple)
  if (!html || !file) {
    return (
      <section className="mx-auto flex min-h-[50vh] max-w-2xl flex-col items-center justify-center text-center animate-studio-in sm:min-h-[58vh]">
        <p className="font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-[#96938D]">
          01 / Convert
        </p>
        <h1 className="font-display mt-3 text-[2.5rem] font-bold leading-[1.02] tracking-[-0.04em] text-[#141413] sm:mt-4 sm:text-[4.25rem] sm:leading-[0.98] sm:tracking-[-0.045em] dark:text-[#F4F3EE]">
          Word &amp; PPT to PDF.
        </h1>
        <p className="mt-3 max-w-md text-[15px] leading-relaxed text-[#6B6964] sm:mt-4 dark:text-[#A19E97]">
          One click. Instant download. Nothing else.
        </p>

        {/* Giant centered dropzone card */}
        <div
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') inputRef.current?.click();
          }}
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            const dropped = e.dataTransfer.files?.[0];
            if (dropped) void processFile(dropped);
          }}
          onClick={() => inputRef.current?.click()}
          className={`studio-card studio-lift group mt-7 flex w-full cursor-pointer flex-col items-center justify-center rounded-2xl px-5 py-12 transition-all sm:mt-9 sm:rounded-3xl sm:px-8 sm:py-20 ${
            isDragging
              ? 'border-[#141413] bg-[#F4F2EC] dark:border-[#F4F3EE] dark:bg-[#22221F]'
              : 'hover:border-[#D2CEC4] dark:hover:border-[#3A3934]'
          }`}
        >
          <input
            ref={inputRef}
            type="file"
            accept=".docx,.pptx,.ppt,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/vnd.ms-powerpoint"
            className="hidden"
            onChange={(e) => {
              const chosen = e.target.files?.[0];
              if (chosen) void processFile(chosen);
            }}
          />

          <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[#141413] text-[#FAF9F6] transition-transform duration-300 group-hover:-translate-y-1 dark:bg-[#F4F3EE] dark:text-[#141413]">
            {isParsing ? (
              <Loader2 className="h-5 w-5 animate-spin" />
            ) : (
              <ArrowUp className="h-5 w-5 stroke-[2.25]" />
            )}
          </div>

          <p className="font-display mt-6 text-xl font-semibold tracking-[-0.025em] text-[#141413] dark:text-[#F4F3EE]">
            {isParsing ? 'Reading file…' : 'Select a .docx, .pptx, or .ppt file'}
          </p>
          <p className="mt-1.5 font-mono text-[11px] text-[#96938D]">
            or drag &amp; drop it anywhere inside this frame
          </p>
        </div>

        {error && (
          <p className="mt-5 font-mono text-xs text-[#9B2C2C] dark:text-[#F87171]">{error}</p>
        )}

        {/* Quiet secondary links */}
        <div className="mt-8 flex flex-wrap items-center justify-center gap-5 font-mono text-[11px] text-[#96938D]">
          <button
            type="button"
            onClick={() => setShowDriveModal(true)}
            className="underline decoration-[#D2CEC4] underline-offset-4 transition-colors hover:text-[#141413] dark:decoration-[#3A3934] dark:hover:text-[#F4F3EE]"
          >
            from Google Drive
          </button>
          <button
            type="button"
            onClick={() => setShowHowItWorks((v) => !v)}
            className="underline decoration-[#D2CEC4] underline-offset-4 transition-colors hover:text-[#141413] dark:decoration-[#3A3934] dark:hover:text-[#F4F3EE]"
          >
            {showHowItWorks ? 'hide how it works' : 'how does it work?'}
          </button>
        </div>

        {showHowItWorks && (
          <div className="mt-4 max-w-lg rounded-2xl border border-[#E8E5DE] bg-white/70 p-5 text-left text-[13px] leading-relaxed text-[#6B6964] animate-studio-in dark:border-[#262623] dark:bg-[#181816] dark:text-[#A19E97]">
            <code className="font-mono text-[12px] text-[#141413] dark:text-[#F4F3EE]">.docx</code> and{' '}
            <code className="font-mono text-[12px] text-[#141413] dark:text-[#F4F3EE]">.pptx</code> files are zipped XML bundles of headings, slides, tables, and speaker notes. Legacy{' '}
            <code className="font-mono text-[12px] text-[#141413] dark:text-[#F4F3EE]">.ppt</code> text is also extracted directly in your browser — private, instant, zero uploads — then laid out onto crisp A4 paper for download.
            An optional server-side converter hook (<code className="font-mono text-[11px]">DOCX_CONVERTER_URL</code>) is also wired in the Cloudflare backend for pixel-exact Office layouts.
          </div>
        )}

        {showDriveModal && createPortal(
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-[#141413]/30 p-4 backdrop-blur-[2px] dark:bg-black/60"
            onClick={() => setShowDriveModal(false)}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Import from Google Drive"
              className="studio-card pb-safe-lg max-h-[88dvh] w-full max-w-lg overflow-y-auto overscroll-contain rounded-3xl p-5 animate-studio-in sm:p-7"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="mb-5 flex items-start justify-between gap-3">
                <div>
                  <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-[#96938D]">
                    Google Drive · Public link
                  </p>
                  <h2 className="font-display mt-1 text-2xl font-bold tracking-[-0.03em] text-[#141413] dark:text-[#F4F3EE]">
                    Pick a file to convert.
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => setShowDriveModal(false)}
                  className="rounded-full p-1.5 text-[#96938D] transition hover:bg-[#ECEAE3] hover:text-[#141413] dark:hover:bg-[#232320] dark:hover:text-[#F4F3EE]"
                  aria-label="Close"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <GoogleDrivePicker
                mode="single"
                busy={importingDrive}
                busyLabel="Downloading from Drive…"
                allowedKinds={['docx', 'pptx', 'ppt', 'gdoc', 'gslides']}
                onSelectItems={handleDriveImport}
              />
            </div>
          </div>,
          document.body,
        )}
      </section>
    );
  }

  // Loaded document state — crisp editorial action bar + pure A4 preview
  return (
    <div className="space-y-8 animate-studio-in">
      <div className="flex flex-col justify-between gap-6 border-b border-[#E8E5DE] pb-6 sm:flex-row sm:items-end dark:border-[#262623]">
        <div className="min-w-0">
          <button
            type="button"
            onClick={resetFile}
            className="inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.08em] text-[#96938D] transition hover:text-[#141413] dark:hover:text-[#F4F3EE]"
          >
            <X className="h-3 w-3" />
            Choose another file
          </button>
          <h1 className="font-display mt-2 truncate text-2xl font-bold tracking-[-0.03em] text-[#141413] sm:text-3xl dark:text-[#F4F3EE]">
            {file.name.replace(/\.(docx|pptx|ppt)$/i, '')}
          </h1>
          <p className="mt-1 font-mono text-[11px] text-[#6B6964] dark:text-[#A19E97]">
            {slideCount !== null ? `${slideCount} ${slideCount === 1 ? 'slide' : 'slides'} · ` : ''}
            {wordCount.toLocaleString()} words · ready as pdf{downloadedOnce ? ' · downloaded' : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 sm:gap-2.5">
          <button
            type="button"
            onClick={handleDownloadPdf}
            disabled={isDownloading}
            className="inline-flex flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-full bg-[#141413] px-4 py-2.5 text-[13px] font-medium text-[#FAF9F6] transition hover:opacity-85 disabled:opacity-50 sm:flex-initial sm:px-5 dark:bg-[#F4F3EE] dark:text-[#141413]"
          >
            {isDownloading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
            {isDownloading ? 'Saving…' : 'Download PDF'}
          </button>

          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full border border-[#D2CEC4] bg-white px-4 py-2.5 text-[13px] font-medium text-[#141413] transition hover:border-[#141413] dark:border-[#3A3934] dark:bg-[#181816] dark:text-[#F4F3EE] dark:hover:border-[#F4F3EE]"
          >
            <Printer className="h-3.5 w-3.5" />
            Print
          </button>

          <button
            type="button"
            onClick={handleServerConvert}
            disabled={tryingServer}
            className="basis-full pt-1 text-left font-mono text-[11px] text-[#6B6964] underline decoration-[#D2CEC4] underline-offset-4 transition hover:text-[#141413] sm:basis-auto sm:pt-0 dark:text-[#8E8B84] dark:hover:text-[#F4F3EE]"
          >
            {docxConverterConfigured ? 'server hd' : 'complex layout?'}
          </button>
        </div>
      </div>

      {error && <p className="font-mono text-xs text-[#9B2C2C] dark:text-[#F87171]">{error}</p>}
      {fileNotice && (
        <p className="rounded-xl border border-[#E8E5DE] bg-white px-4 py-3 font-mono text-[11px] text-[#6B6964] dark:border-[#262623] dark:bg-[#181816] dark:text-[#A19E97]">
          {fileNotice}
        </p>
      )}
      {serverMsg && (
        <p className="rounded-xl border border-[#E8E5DE] bg-white px-4 py-3 text-xs text-[#6B6964] dark:border-[#262623] dark:bg-[#181816] dark:text-[#A19E97]">
          {serverMsg}
        </p>
      )}

      {/* Calm signature CTA to turn the PDF directly into notes */}
      <button
        type="button"
        onClick={handleMakeNotes}
        className="studio-card studio-lift flex w-full items-center justify-between gap-4 rounded-2xl px-4 py-4 text-left sm:px-6 sm:py-5"
      >
        <div className="min-w-0">
          <p className="font-display text-[15px] font-semibold tracking-[-0.02em] text-[#141413] sm:text-base dark:text-[#F4F3EE]">
            If you want notes from the PDF you just created
          </p>
          <p className="mt-0.5 text-[13px] text-[#6B6964] dark:text-[#A19E97]">
            Turn this into a compact 1-page study sheet, check PYQs, and quiz yourself.
          </p>
        </div>
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#141413] text-[#FAF9F6] dark:bg-[#F4F3EE] dark:text-[#141413]">
          <ArrowRight className="h-4 w-4" />
        </span>
      </button>

      {/* Pure paper preview */}
      <div className="overflow-x-auto rounded-2xl border border-[#E8E5DE] bg-[#F2F0EA] p-2.5 sm:rounded-3xl sm:p-10 dark:border-[#262623] dark:bg-[#0B0B0A]">
        <div
          ref={previewRef}
          className="docx-sheet print-sheet mx-auto max-w-[794px] rounded-xl bg-white p-4 shadow-sm sm:p-14"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      </div>
    </div>
  );
}
