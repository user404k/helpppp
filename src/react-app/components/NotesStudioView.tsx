import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowUp,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Loader2,
  X,
  Plus,
  RotateCw,
} from 'lucide-react';
import type {
  DriveFileItem,
  EducationLevel,
  SourceDocument,
  SourceFileType,
  StudentContext,
  StudyLevel,
  StudyNotesSheet,
} from '../../shared/types';
import {
  detectModulesFromText,
  parseDocxFile,
  parsePdfFile,
  parsePresentationFile,
} from '../lib/documents';
import {
  downloadDriveFileApi,
  fetchYouTubeTranscriptApi,
  generateNotesApi,
  uploadToLibraryApi,
} from '../lib/api';
import { NotesSheetDisplay } from './NotesSheetDisplay';
import { GoogleDrivePicker } from './GoogleDrivePicker';

interface NotesStudioViewProps {
  studentContext: StudentContext;
  onUpdateContext: (ctx: StudentContext) => void;
  incomingDoc: SourceDocument | null;
  attachedLibraryPyqs: Array<{ id: string; name: string; year?: string; text: string }>;
  onRemoveLibraryPyq: (id: string) => void;
  activeSheet: StudyNotesSheet | null;
  onSheetGenerated: (sheet: StudyNotesSheet | null) => void;
  onStartQuiz: (sheet: StudyNotesSheet) => void;
  geminiConfigured: boolean;
  hasUserGeminiKey: boolean;
  onOpenKeyDrawer: () => void;
}

const LEVELS: EducationLevel[] = [
  'School',
  'Diploma',
  'Undergraduate',
  'Degree',
  'Postgraduate',
  'Competitive Exam',
];

export function NotesStudioView({
  studentContext,
  onUpdateContext,
  incomingDoc,
  attachedLibraryPyqs,
  onRemoveLibraryPyq,
  activeSheet,
  onSheetGenerated,
  onStartQuiz,
  geminiConfigured,
  hasUserGeminiKey,
  onOpenKeyDrawer,
}: NotesStudioViewProps) {
  const pdfInputRef = useRef<HTMLInputElement>(null);
  const pyqInputRef = useRef<HTMLInputElement>(null);

  const [mode, setMode] = useState<'pdf' | 'youtube' | 'drive'>('pdf');
  const [sourceDoc, setSourceDoc] = useState<SourceDocument | null>(incomingDoc);
  const [rawPdfFile, setRawPdfFile] = useState<File | null>(null);
  const [importingDrive, setImportingDrive] = useState(false);
  const [sourceNotice, setSourceNotice] = useState('');

  const [youtubeUrl, setYoutubeUrl] = useState('');
  const [youtubeStatus, setYoutubeStatus] = useState('');
  const [youtubeTranscript, setYoutubeTranscript] = useState('');
  const [youtubeTitle, setYoutubeTitle] = useState('');
  const [fetchingYt, setFetchingYt] = useState(false);

  // Progressive disclosure drawer for exam details & PYQ boost
  const [showDetails, setShowDetails] = useState(false);
  const [studyLevel, setStudyLevel] = useState<StudyLevel>('basics');
  const [moduleScope, setModuleScope] = useState('all');
  const [customModules, setCustomModules] = useState('2.5');
  const [comparePyq, setComparePyq] = useState(true);
  const [shareToCommunity, setShareToCommunity] = useState(false);

  const [localPyqs, setLocalPyqs] = useState<Array<{ name: string; year?: string; text: string; file?: File }>>([]);
  const [parsingPdf, setParsingPdf] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState('');
  const [shareSuccess, setShareSuccess] = useState('');
  // Post-upload quick popup asking ONLY Grade/Level + Subject (topics are auto-extracted from the PDF)
  const [showQuickPrompt, setShowQuickPrompt] = useState(false);
  const [promptGrade, setPromptGrade] = useState(studentContext.grade || studentContext.level);
  const [promptLevel, setPromptLevel] = useState<EducationLevel>(studentContext.level);
  const [promptSubject, setPromptSubject] = useState(studentContext.subject);

  useEffect(() => {
    if (!showQuickPrompt) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowQuickPrompt(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [showQuickPrompt]);

  useEffect(() => {
    if (incomingDoc) {
      setSourceDoc(incomingDoc);
      setMode(incomingDoc.sourceType === 'youtube' ? 'youtube' : 'pdf');
      if (!studentContext.subject && incomingDoc.title) {
        onUpdateContext({ ...studentContext, subject: incomingDoc.title });
      }
    }
  }, [incomingDoc]);

  const hasSource =
    mode === 'youtube'
      ? Boolean(youtubeUrl.trim() || youtubeTranscript.trim())
      : Boolean(sourceDoc?.text);

  const parseUploadedFile = async (
    file: File,
  ): Promise<{
    sourceType: SourceFileType;
    text: string;
    pageCount?: number;
    detectedModules: string[];
    notice?: string;
    isRawPdf: boolean;
  }> => {
    const lower = file.name.toLowerCase();
    const isPdf = lower.endsWith('.pdf') || file.type === 'application/pdf';
    const isPptx =
      lower.endsWith('.pptx') ||
      file.type === 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
    const isPpt =
      (lower.endsWith('.ppt') && !lower.endsWith('.pptx')) ||
      file.type === 'application/vnd.ms-powerpoint';
    const isDocx =
      lower.endsWith('.docx') ||
      file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    const isText = lower.endsWith('.txt') || lower.endsWith('.md') || file.type === 'text/plain';

    if (isPdf) {
      const parsed = await parsePdfFile(file);
      if (parsed.text.trim().length < 20) {
        throw new Error('This PDF has no selectable text (it looks scanned). Try an OCR’d PDF.');
      }
      return {
        sourceType: 'pdf',
        text: parsed.text,
        pageCount: parsed.pageCount,
        detectedModules: parsed.detectedModules,
        isRawPdf: true,
      };
    }

    if (isPptx || isPpt) {
      const parsed = await parsePresentationFile(file);
      if (parsed.text.trim().length < 15) {
        throw new Error('This presentation contains no readable text.');
      }
      return {
        sourceType: isPpt && parsed.isLegacyBinary ? 'ppt' : 'pptx',
        text: parsed.text,
        pageCount: parsed.slideCount,
        detectedModules: detectModulesFromText(parsed.text),
        notice: parsed.warnings[0],
        isRawPdf: false,
      };
    }

    if (isDocx) {
      const parsed = await parseDocxFile(file);
      if (parsed.text.trim().length < 20) {
        throw new Error('This Word document has no readable text.');
      }
      return {
        sourceType: 'docx',
        text: parsed.text,
        pageCount: Math.max(1, Math.round(parsed.text.length / 2600)),
        detectedModules: detectModulesFromText(parsed.text),
        isRawPdf: false,
      };
    }

    if (isText) {
      const text = (await file.text()).trim();
      if (text.length < 20) {
        throw new Error('This text file is empty or too short.');
      }
      return {
        sourceType: 'docx',
        text,
        pageCount: Math.max(1, Math.round(text.length / 2600)),
        detectedModules: detectModulesFromText(text),
        isRawPdf: false,
      };
    }

    throw new Error('Drop a PDF, PPTX, PPT, or DOCX file.');
  };

  const handlePdfUpload = async (file: File) => {
    setError('');
    setShareSuccess('');
    setSourceNotice('');
    setParsingPdf(true);
    try {
      const parsed = await parseUploadedFile(file);
      setRawPdfFile(parsed.isRawPdf ? file : null);
      if (parsed.notice) setSourceNotice(parsed.notice);

      const title = file.name.replace(/\.(pdf|pptx|ppt|docx|txt|md)$/i, '');
      setSourceDoc({
        id: crypto.randomUUID(),
        title,
        sourceType: parsed.sourceType,
        text: parsed.text,
        pageCount: parsed.pageCount,
        detectedModules: parsed.detectedModules,
        rawFileName: file.name,
        createdAt: new Date().toISOString(),
      });
      const guessedSubject = studentContext.subject || title;
      setPromptGrade(studentContext.grade || studentContext.level);
      setPromptLevel(studentContext.level);
      setPromptSubject(guessedSubject);
      if (!studentContext.subject) {
        onUpdateContext({ ...studentContext, subject: title });
      }
      setShowQuickPrompt(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read this file.');
    } finally {
      setParsingPdf(false);
    }
  };

  const handleDriveSelect = async (items: DriveFileItem[]) => {
    if (items.length === 0) return;
    setError('');
    setShareSuccess('');
    setSourceNotice('');
    setImportingDrive(true);

    try {
      const sections: string[] = [];
      const warnings: string[] = [];
      let totalPages = 0;
      let primaryType: SourceFileType = 'pdf';
      let singleRawPdf: File | null = null;
      const titles: string[] = [];

      for (const item of items) {
        const downloaded = await downloadDriveFileApi(item);
        const parsed = await parseUploadedFile(downloaded);
        const cleanTitle = downloaded.name.replace(/\.(pdf|pptx|ppt|docx|txt|md)$/i, '');
        titles.push(cleanTitle);
        totalPages += parsed.pageCount ?? 1;
        if (items.length === 1) {
          primaryType = parsed.sourceType;
          singleRawPdf = parsed.isRawPdf ? downloaded : null;
        }
        if (parsed.notice) warnings.push(parsed.notice);
        sections.push(
          items.length === 1 ? parsed.text : `=== ${cleanTitle} ===\n\n${parsed.text}`,
        );
      }

      const combinedText = sections.join('\n\n').trim();
      const combinedTitle =
        titles.length === 1
          ? titles[0]
          : `${titles[0]} + ${titles.length - 1} more`;

      setRawPdfFile(singleRawPdf);
      if (warnings.length > 0) setSourceNotice(warnings[0]);

      setSourceDoc({
        id: crypto.randomUUID(),
        title: combinedTitle,
        sourceType: items.length === 1 ? primaryType : 'pdf',
        text: combinedText,
        pageCount: totalPages,
        detectedModules: detectModulesFromText(combinedText),
        rawFileName: items.length === 1 ? items[0].name : `${items.length} Drive files`,
        createdAt: new Date().toISOString(),
      });

      const guessedSubject = studentContext.subject || titles[0] || combinedTitle;
      setPromptGrade(studentContext.grade || studentContext.level);
      setPromptLevel(studentContext.level);
      setPromptSubject(guessedSubject);
      if (!studentContext.subject && titles[0]) {
        onUpdateContext({ ...studentContext, subject: titles[0] });
      }
      setShowQuickPrompt(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not import files from Google Drive.');
    } finally {
      setImportingDrive(false);
    }
  };

  const handlePyqUpload = async (files: FileList | null) => {
    if (!files) return;
    setError('');
    const next: Array<{ name: string; year?: string; text: string; file?: File }> = [];
    for (const file of Array.from(files).slice(0, 5)) {
      if (file.name.toLowerCase().endsWith('.pdf')) {
        try {
          const parsed = await parsePdfFile(file);
          const year = file.name.match(/(20\d{2})/)?.[1];
          next.push({ name: file.name, year, text: parsed.text, file });
        } catch {
          setError(`Could not read "${file.name}".`);
        }
      } else {
        const text = await file.text();
        const year = file.name.match(/(20\d{2})/)?.[1];
        next.push({ name: file.name, year, text, file });
      }
    }
    setLocalPyqs((prev) => [...prev, ...next]);
  };

  const handleFetchYoutube = async () => {
    if (!youtubeUrl.trim()) {
      setError('Paste a YouTube link first.');
      return;
    }
    setError('');
    setYoutubeStatus('');
    setFetchingYt(true);
    try {
      const res = await fetchYouTubeTranscriptApi(youtubeUrl);
      if (res.title) setYoutubeTitle(res.title);
      if (res.ok && res.transcript) {
        setYoutubeTranscript(res.transcript);
        setYoutubeStatus(`Captions loaded · ${res.transcript.split(/\s+/).length.toLocaleString()} words.`);
        if (!studentContext.subject && res.title) {
          onUpdateContext({ ...studentContext, subject: res.title });
        }
      } else {
        setYoutubeStatus(res.reason || 'No captions available — paste the transcript below.');
      }
    } catch {
      setYoutubeStatus('Could not reach YouTube right now. You can paste the transcript below.');
    } finally {
      setFetchingYt(false);
    }
  };

  const handleGenerate = async (overrideCtx?: StudentContext, overrideDoc?: SourceDocument) => {
    setError('');
    setShareSuccess('');
    const ctxToUse = overrideCtx ?? studentContext;
    const docToUse = overrideDoc ?? sourceDoc;
    const effectiveScope = moduleScope === 'custom' ? customModules.trim() || '2.5' : moduleScope;

    let title = '';
    let text = '';
    let sourceType: SourceFileType = 'pdf';
    let pageCount: number | undefined;
    let ytUrl: string | undefined;

    if (mode === 'youtube') {
      if (!youtubeTranscript.trim() && !geminiConfigured) {
        setError('Fetch captions first or paste the transcript below.');
        return;
      }
      sourceType = 'youtube';
      ytUrl = youtubeUrl.trim();
      title = youtubeTitle || ctxToUse.subject || 'YouTube Lecture Notes';
      text = youtubeTranscript.trim();
    } else {
      if (!docToUse?.text) {
        setError(mode === 'drive' ? 'Select at least one file from Google Drive first.' : 'Upload a PDF, PPTX, or PPT first.');
        return;
      }
      sourceType = docToUse.sourceType;
      title = docToUse.title;
      text = docToUse.text;
      pageCount = docToUse.pageCount;
    }

    const combinedPyqs = [
      ...localPyqs.map((p) => ({ name: p.name, year: p.year, text: p.text })),
      ...attachedLibraryPyqs.map((p) => ({ name: p.name, year: p.year, text: p.text })),
    ];

    setGenerating(true);
    try {
      const sheet = await generateNotesApi({
        title,
        sourceType,
        text,
        pageCount,
        youtubeUrl: ytUrl,
        moduleScope: effectiveScope,
        studyLevel,
        context: ctxToUse,
        comparePyq,
        uploadedPyqs: combinedPyqs,
      });
      onSheetGenerated(sheet);

      // Only share uploaded PDFs/PYQs to the public Library when the student explicitly opted in
      const statusParts: string[] = [];
      if (shareToCommunity) {
        if (rawPdfFile && docToUse) {
          const fd = new FormData();
          fd.append('kind', 'notes');
          fd.append('title', docToUse.title);
          fd.append('level', ctxToUse.grade || ctxToUse.level);
          fd.append('institution', ctxToUse.institution);
          fd.append('branch', ctxToUse.branch);
          fd.append('semester', ctxToUse.semester);
          fd.append('subject', ctxToUse.subject || docToUse.title);
          fd.append('extractedText', docToUse.text.slice(0, 60000));
          fd.append('notesJson', JSON.stringify(sheet).slice(0, 120000));
          fd.append('pageCount', String(docToUse.pageCount || 0));
          fd.append('file', rawPdfFile);
          const up = await uploadToLibraryApi(fd).catch(() => null);
          if (up?.duplicate) {
            statusParts.push('Exact PDF already in Library — skipped saving a duplicate copy.');
          } else if (up?.ok) {
            statusParts.push('Saved anonymously to Library → Uploaded Notes & PDFs.');
          }
        }
        for (const pyq of localPyqs) {
          const fd = new FormData();
          fd.append('kind', 'pyq');
          fd.append('title', pyq.name.replace(/\.pdf$/i, ''));
          fd.append('level', ctxToUse.grade || ctxToUse.level);
          fd.append('institution', ctxToUse.institution);
          fd.append('branch', ctxToUse.branch);
          fd.append('semester', ctxToUse.semester);
          fd.append('subject', ctxToUse.subject || title);
          fd.append('examYear', pyq.year || '');
          fd.append('extractedText', pyq.text.slice(0, 60000));
          if (pyq.file) fd.append('file', pyq.file);
          const up = await uploadToLibraryApi(fd).catch(() => null);
          if (up?.duplicate) {
            statusParts.push(`${pyq.name} already in Library (no duplicate saved).`);
          } else if (up?.ok) {
            statusParts.push(`${pyq.name} added to Library → PYQs.`);
          }
        }
      }
      if (statusParts.length > 0) {
        setShareSuccess(statusParts.join(' · '));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong generating notes.');
    } finally {
      setGenerating(false);
    }
  };

  // If a sheet is already generated, show it with a quiet button to start a new one or refresh
  if (activeSheet) {
    const handleRefreshSheet = async () => {
      if (generating) return;
      const refreshDoc: SourceDocument =
        sourceDoc?.text
          ? sourceDoc
          : {
              id: activeSheet.id,
              title: activeSheet.title,
              sourceType: activeSheet.sourceType,
              text: activeSheet.sourceText,
              pageCount: activeSheet.sourcePageCount,
              createdAt: activeSheet.createdAt,
            };
      const refreshCtx: StudentContext = {
        ...studentContext,
        level: studentContext.level,
        grade: studentContext.grade || activeSheet.level,
        subject: activeSheet.subject || studentContext.subject,
        branch: activeSheet.branch || studentContext.branch,
        semester: activeSheet.semester || studentContext.semester,
      };
      await handleGenerate(refreshCtx, refreshDoc);
    };

    return (
      <div className="space-y-8 animate-studio-in">
        <div className="no-print flex flex-wrap items-center justify-between gap-2.5 sm:gap-3">
          <div className="flex flex-wrap items-center gap-4 sm:gap-5">
            <button
              type="button"
              onClick={() => {
                setSourceDoc(null);
                setRawPdfFile(null);
                onSheetGenerated(null);
              }}
              className="py-1.5 font-mono text-[11px] uppercase tracking-[0.08em] text-[#96938D] transition hover:text-[#141413] dark:hover:text-[#F4F3EE]"
            >
              ← New study sheet
            </button>
            <button
              type="button"
              onClick={() => void handleRefreshSheet()}
              disabled={generating}
              className="inline-flex items-center gap-1.5 py-1.5 font-mono text-[11px] uppercase tracking-[0.08em] text-[#6B6964] transition hover:text-[#141413] disabled:opacity-50 dark:text-[#A19E97] dark:hover:text-[#F4F3EE]"
              title="Regenerate this study sheet fresh from the same source"
            >
              <RotateCw className={`h-3 w-3 ${generating ? 'animate-spin' : ''}`} />
              {generating ? 'Refreshing…' : 'Refresh'}
            </button>
          </div>
          {shareSuccess && (
            <span className="break-words font-mono text-[11px] text-[#6B6964]">{shareSuccess}</span>
          )}
        </div>
          {error && (
          <p className="no-print font-mono text-xs text-[#9B2C2C] dark:text-[#F87171]">{error}</p>
        )}
        <NotesSheetDisplay sheet={activeSheet} onStartQuiz={onStartQuiz} />
      </div>
    );
  }

  // Ultra-minimal centered One-Action Notes Studio with progressive disclosure
  return (
    <section className="mx-auto flex min-h-[54vh] max-w-2xl flex-col items-center justify-center animate-studio-in sm:min-h-[62vh]">
      <div className="text-center">
        <p className="font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-[#96938D]">
          02 / Notes
        </p>
        <h1 className="font-display mt-3 text-[2.45rem] font-bold leading-[1.02] tracking-[-0.04em] text-[#141413] sm:mt-4 sm:text-[4rem] sm:leading-[0.98] sm:tracking-[-0.045em] dark:text-[#F4F3EE]">
          Study less,<br className="hidden sm:inline" /> recall more.
        </h1>
        <p className="mx-auto mt-3 max-w-md text-[15px] leading-relaxed text-[#6B6964] sm:mt-4 dark:text-[#A19E97]">
          Compress 30 pages into one crisp revision sheet.
        </p>

        {/* Quiet 3-item text switch */}
        <div className="mt-6 inline-flex items-center gap-5 font-mono text-[11px] uppercase tracking-[0.08em] sm:mt-7 sm:gap-6">
          <button
            type="button"
            onClick={() => setMode('pdf')}
            className={`border-b pb-1 transition ${
              mode === 'pdf'
                ? 'border-[#141413] text-[#141413] dark:border-[#F4F3EE] dark:text-[#F4F3EE]'
                : 'border-transparent text-[#96938D] hover:text-[#141413] dark:hover:text-[#F4F3EE]'
            }`}
          >
            PDF / PPT
          </button>
          <button
            type="button"
            onClick={() => setMode('youtube')}
            className={`border-b pb-1 transition ${
              mode === 'youtube'
                ? 'border-[#141413] text-[#141413] dark:border-[#F4F3EE] dark:text-[#F4F3EE]'
                : 'border-transparent text-[#96938D] hover:text-[#141413] dark:hover:text-[#F4F3EE]'
            }`}
          >
            YouTube
          </button>
          <button
            type="button"
            onClick={() => setMode('drive')}
            className={`border-b pb-1 transition ${
              mode === 'drive'
                ? 'border-[#141413] text-[#141413] dark:border-[#F4F3EE] dark:text-[#F4F3EE]'
                : 'border-transparent text-[#96938D] hover:text-[#141413] dark:hover:text-[#F4F3EE]'
            }`}
          >
            Drive
          </button>
        </div>
      </div>

      {/* Giant centered single action card */}
      <div className="studio-card mt-6 w-full rounded-2xl p-4 sm:mt-7 sm:rounded-3xl sm:p-10">
        {mode === 'pdf' ? (
          <div
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') pdfInputRef.current?.click();
            }}
            onClick={() => pdfInputRef.current?.click()}
            className="group flex cursor-pointer flex-col items-center justify-center rounded-2xl border border-dashed border-[#D2CEC4] px-4 py-9 text-center transition hover:border-[#141413] sm:px-6 sm:py-12 dark:border-[#3A3934] dark:hover:border-[#F4F3EE]"
          >
            <input
              ref={pdfInputRef}
              type="file"
              accept=".pdf,.pptx,.ppt,.docx,application/pdf,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) void handlePdfUpload(f);
              }}
            />
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#141413] text-[#FAF9F6] transition-transform duration-300 group-hover:-translate-y-1 dark:bg-[#F4F3EE] dark:text-[#141413]">
              {parsingPdf ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : (
                <ArrowUp className="h-5 w-5 stroke-[2.25]" />
              )}
            </div>
            <p className="font-display mt-5 max-w-full break-words text-lg font-semibold tracking-[-0.02em] text-[#141413] dark:text-[#F4F3EE]">
              {parsingPdf
                ? 'Reading file…'
                : sourceDoc
                  ? sourceDoc.title
                  : 'Drop your PDF, PPTX, or PPT here'}
            </p>
            <p className="mt-1 font-mono text-[11px] text-[#96938D]">
              {sourceDoc
                ? `${sourceDoc.pageCount ?? '?'} ${
                    sourceDoc.sourceType === 'pptx' || sourceDoc.sourceType === 'ppt'
                      ? sourceDoc.pageCount === 1 ? 'slide' : 'slides'
                      : sourceDoc.pageCount === 1 ? 'page' : 'pages'
                  } · ${sourceDoc.text.split(/\s+/).filter(Boolean).length.toLocaleString()} words ready`
                : 'processed privately in your browser'}
            </p>
          </div>
        ) : mode === 'drive' ? (
          <div className="space-y-3">
            <GoogleDrivePicker
              mode="multi"
              busy={importingDrive}
              busyLabel="Downloading & reading notes…"
              onSelectItems={handleDriveSelect}
            />
            {sourceDoc && (
              <div className="rounded-xl border border-[#E8E5DE] bg-[#FAF9F6] px-3.5 py-2.5 font-mono text-[11px] text-[#141413] dark:border-[#262623] dark:bg-[#111110] dark:text-[#F4F3EE]">
                Ready: <span className="font-medium">{sourceDoc.title}</span> ·{' '}
                {sourceDoc.pageCount ?? '?'} {sourceDoc.sourceType === 'pptx' || sourceDoc.sourceType === 'ppt' ? 'slides' : 'pages'} ·{' '}
                {sourceDoc.text.split(/\s+/).filter(Boolean).length.toLocaleString()} words
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-col gap-2.5 sm:flex-row">
              <input
                type="url"
                value={youtubeUrl}
                onChange={(e) => setYoutubeUrl(e.target.value)}
                placeholder="Paste a YouTube lecture URL…"
                className="min-w-0 flex-1 rounded-xl border border-[#E8E5DE] bg-[#FAF9F6] px-4 py-3 text-base text-[#141413] placeholder:text-[#96938D] focus:border-[#141413] focus:outline-none sm:text-sm dark:border-[#262623] dark:bg-[#111110] dark:text-[#F4F3EE] dark:focus:border-[#F4F3EE]"
              />
              <button
                type="button"
                onClick={handleFetchYoutube}
                disabled={fetchingYt}
                className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl border border-[#141413] bg-transparent px-4 py-3 font-mono text-[11px] font-medium uppercase tracking-[0.06em] text-[#141413] transition hover:bg-[#141413] hover:text-[#FAF9F6] disabled:opacity-50 dark:border-[#F4F3EE] dark:text-[#F4F3EE] dark:hover:bg-[#F4F3EE] dark:hover:text-[#141413]"
              >
                {fetchingYt && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Fetch Captions
              </button>
            </div>

            {youtubeStatus && (
              <p className="font-mono text-[11px] text-[#6B6964] dark:text-[#A19E97]">
                {youtubeStatus}
              </p>
            )}

            {(youtubeStatus || youtubeTranscript || hasSource) && (
              <textarea
                rows={4}
                value={youtubeTranscript}
                onChange={(e) => setYoutubeTranscript(e.target.value)}
                placeholder={
                  geminiConfigured
                    ? 'Optional transcript (Gemini can analyze the public video directly)…'
                    : 'Transcript appears here — or paste it manually if captions are disabled.'
                }
                className="w-full rounded-xl border border-[#E8E5DE] bg-[#FAF9F6] px-4 py-3 text-base leading-relaxed text-[#141413] placeholder:text-[#96938D] focus:border-[#141413] focus:outline-none sm:text-xs dark:border-[#262623] dark:bg-[#111110] dark:text-[#F4F3EE] dark:focus:border-[#F4F3EE]"
              />
            )}
          </div>
        )}

        {/* Progressive Disclosure: revealed once the student provides a file or link */}
        {(hasSource || attachedLibraryPyqs.length > 0) && (
          <div className="mt-6 space-y-5 border-t border-[#E8E5DE] pt-6 animate-studio-in dark:border-[#262623]">
            {/* Expandable Exam details & PYQ boost drawer */}
            <button
              type="button"
              onClick={() => setShowDetails((v) => !v)}
              className="flex w-full items-center justify-between text-left"
            >
              <div>
                <p className="font-display text-sm font-semibold tracking-[-0.015em] text-[#141413] dark:text-[#F4F3EE]">
                  Exam details &amp; PYQ boost
                </p>
                <p className="font-mono text-[10px] text-[#96938D]">
                  {studyLevel === 'zero'
                    ? 'from 0'
                    : studyLevel === 'cram'
                      ? 'last-night cram'
                      : 'know the basics'}
                  {studentContext.branch ? ` · ${studentContext.branch}` : ''}
                  {moduleScope !== 'all' ? ` · mod ${moduleScope === 'custom' ? customModules : moduleScope}` : ' · all modules'}
                  {localPyqs.length + attachedLibraryPyqs.length > 0
                    ? ` · ${localPyqs.length + attachedLibraryPyqs.length} pyq attached`
                    : ''}
                </p>
              </div>
              {showDetails ? (
                <ChevronUp className="h-4 w-4 text-[#96938D]" />
              ) : (
                <ChevronDown className="h-4 w-4 text-[#96938D]" />
              )}
            </button>

            {showDetails && (
              <div className="space-y-4 rounded-2xl bg-[#FAF9F6] p-4 animate-studio-in dark:bg-[#111110]">
                {/* How much have you studied? */}
                <div>
                  <p className="mb-2 font-mono text-[10px] uppercase tracking-[0.08em] text-[#96938D]">
                    How much have you studied?
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {(
                      [
                        { id: 'zero', label: 'Starting from 0' },
                        { id: 'basics', label: 'Know the basics' },
                        { id: 'cram', label: 'Last-night cram' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setStudyLevel(opt.id)}
                        className={`rounded-full px-3 py-1.5 font-mono text-[11px] transition sm:py-1 ${
                          studyLevel === opt.id
                            ? 'bg-[#141413] text-[#FAF9F6] dark:bg-[#F4F3EE] dark:text-[#141413]'
                            : 'border border-[#E8E5DE] bg-white text-[#6B6964] hover:border-[#141413] dark:border-[#262623] dark:bg-[#181816] dark:text-[#A19E97]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Scope pills */}
                <div>
                  <p className="mb-2 font-mono text-[10px] uppercase tracking-[0.08em] text-[#96938D]">
                    Syllabus scope
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {[
                      { id: 'all', label: 'All' },
                      { id: '1', label: 'Mod 1' },
                      { id: '2', label: 'Mod 1–2' },
                      { id: '2.5', label: '2.5 Mods' },
                      { id: '3', label: 'Mod 1–3' },
                      { id: 'custom', label: 'Custom' },
                    ].map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setModuleScope(opt.id)}
                        className={`rounded-full px-3 py-1.5 font-mono text-[11px] transition sm:py-1 ${
                          moduleScope === opt.id
                            ? 'bg-[#141413] text-[#FAF9F6] dark:bg-[#F4F3EE] dark:text-[#141413]'
                            : 'border border-[#E8E5DE] bg-white text-[#6B6964] hover:border-[#141413] dark:border-[#262623] dark:bg-[#181816] dark:text-[#A19E97]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  {moduleScope === 'custom' && (
                    <input
                      type="text"
                      value={customModules}
                      onChange={(e) => setCustomModules(e.target.value)}
                      placeholder="e.g. 2.5 or 1-3.5"
                      className="mt-2.5 w-36 rounded-lg border border-[#E8E5DE] bg-white px-3 py-2 font-mono text-base sm:py-1.5 sm:text-xs dark:border-[#262623] dark:bg-[#181816] dark:text-[#F4F3EE]"
                    />
                  )}
                </div>

                {/* Student details grid */}
                <div className="grid gap-2.5 sm:grid-cols-2">
                  <select
                    value={studentContext.level}
                    onChange={(e) =>
                      onUpdateContext({ ...studentContext, level: e.target.value as EducationLevel })
                    }
                    className="rounded-lg border border-[#E8E5DE] bg-white px-3 py-2.5 text-base text-[#141413] focus:border-[#141413] focus:outline-none sm:py-2 sm:text-xs dark:border-[#262623] dark:bg-[#181816] dark:text-[#F4F3EE]"
                  >
                    {LEVELS.map((lv) => (
                      <option key={lv} value={lv}>
                        {lv}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={studentContext.semester}
                    onChange={(e) => onUpdateContext({ ...studentContext, semester: e.target.value })}
                    placeholder="Semester / Class"
                    className="rounded-lg border border-[#E8E5DE] bg-white px-3 py-2.5 text-base text-[#141413] placeholder:text-[#96938D] focus:border-[#141413] focus:outline-none sm:py-2 sm:text-xs dark:border-[#262623] dark:bg-[#181816] dark:text-[#F4F3EE]"
                  />
                  <input
                    type="text"
                    value={studentContext.institution}
                    onChange={(e) => onUpdateContext({ ...studentContext, institution: e.target.value })}
                    placeholder="University / Board"
                    className="rounded-lg border border-[#E8E5DE] bg-white px-3 py-2.5 text-base text-[#141413] placeholder:text-[#96938D] focus:border-[#141413] focus:outline-none sm:col-span-2 sm:py-2 sm:text-xs dark:border-[#262623] dark:bg-[#181816] dark:text-[#F4F3EE]"
                  />
                  <input
                    type="text"
                    value={studentContext.branch}
                    onChange={(e) => onUpdateContext({ ...studentContext, branch: e.target.value })}
                    placeholder="Branch / Department"
                    className="rounded-lg border border-[#E8E5DE] bg-white px-3 py-2.5 text-base text-[#141413] placeholder:text-[#96938D] focus:border-[#141413] focus:outline-none sm:py-2 sm:text-xs dark:border-[#262623] dark:bg-[#181816] dark:text-[#F4F3EE]"
                  />
                  <input
                    type="text"
                    value={studentContext.subject}
                    onChange={(e) => onUpdateContext({ ...studentContext, subject: e.target.value })}
                    placeholder="Subject"
                    className="rounded-lg border border-[#E8E5DE] bg-white px-3 py-2.5 text-base text-[#141413] placeholder:text-[#96938D] focus:border-[#141413] focus:outline-none sm:py-2 sm:text-xs dark:border-[#262623] dark:bg-[#181816] dark:text-[#F4F3EE]"
                  />
                </div>

                {/* PYQ & Sharing toggles */}
                <div className="space-y-2 border-t border-[#E8E5DE] pt-3 dark:border-[#262623]">
                  <label className="flex cursor-pointer items-center gap-2.5 text-xs text-[#141413] dark:text-[#F4F3EE]">
                    <input
                      type="checkbox"
                      checked={comparePyq}
                      onChange={(e) => setComparePyq(e.target.checked)}
                      className="h-3.5 w-3.5 accent-[#141413] dark:accent-[#F4F3EE]"
                    />
                    Compare against Previous Year Question Papers
                  </label>

                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    <input
                      ref={pyqInputRef}
                      type="file"
                      multiple
                      accept=".pdf,.txt"
                      className="hidden"
                      onChange={(e) => void handlePyqUpload(e.target.files)}
                    />
                    <button
                      type="button"
                      onClick={() => pyqInputRef.current?.click()}
                      className="inline-flex items-center gap-1 rounded-full border border-dashed border-[#D2CEC4] px-3 py-1 font-mono text-[10px] text-[#6B6964] transition hover:border-[#141413] hover:text-[#141413] dark:border-[#3A3934] dark:text-[#A19E97]"
                    >
                      <Plus className="h-3 w-3" />
                      Attach PYQ PDF
                    </button>

                    {localPyqs.map((p, idx) => (
                      <span
                        key={`l-${idx}`}
                        className="inline-flex max-w-full items-center gap-1 rounded-full bg-white px-2.5 py-1 font-mono text-[10px] text-[#141413] ring-1 ring-[#E8E5DE] dark:bg-[#181816] dark:text-[#F4F3EE] dark:ring-[#262623]"
                      >
                        <span className="truncate">{p.name}</span>
                        <button
                          type="button"
                          className="shrink-0"
                          onClick={() => setLocalPyqs((prev) => prev.filter((_, i) => i !== idx))}
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ))}

                    {attachedLibraryPyqs.map((p) => (
                      <span
                        key={p.id}
                        className="inline-flex max-w-full items-center gap-1 rounded-full bg-[#141413] px-2.5 py-1 font-mono text-[10px] text-[#FAF9F6] dark:bg-[#F4F3EE] dark:text-[#141413]"
                      >
                        <span className="truncate">{p.name}</span>
                        <button type="button" className="shrink-0" onClick={() => onRemoveLibraryPyq(p.id)}>
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                  </div>

                  <label className="flex cursor-pointer items-center gap-2.5 pt-1 text-xs text-[#6B6964] dark:text-[#A19E97]">
                    <input
                      type="checkbox"
                      checked={shareToCommunity}
                      onChange={(e) => setShareToCommunity(e.target.checked)}
                      className="h-3.5 w-3.5 accent-[#141413] dark:accent-[#F4F3EE]"
                    />
                    Anonymously share to the community PYQ library (optional)
                  </label>

                  <div className="flex items-center justify-between border-t border-[#E8E5DE] pt-3 font-mono text-[10px] text-[#96938D] dark:border-[#262623]">
                    <span>
                      {hasUserGeminiKey
                        ? 'Using your personal Gemini key'
                        : geminiConfigured
                          ? 'Default Gemini active'
                          : 'Optional: add free Gemini key for better notes & quizzes'}
                    </span>
                    <button
                      type="button"
                      onClick={onOpenKeyDrawer}
                      className="text-[#141413] underline underline-offset-4 transition hover:opacity-70 dark:text-[#F4F3EE]"
                    >
                      {hasUserGeminiKey ? 'Manage' : 'Add key'}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Commanding monochrome primary button */}
            <button
              type="button"
              onClick={() => void handleGenerate()}
              disabled={generating}
              className="flex w-full items-center justify-center gap-2 rounded-full bg-[#141413] px-6 py-4 font-display text-[15px] font-semibold tracking-[-0.015em] text-[#FAF9F6] transition hover:opacity-88 disabled:opacity-50 dark:bg-[#F4F3EE] dark:text-[#141413]"
            >
              {generating ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Distilling notes…
                </>
              ) : (
                <>
                  Generate Notes
                  <ArrowRight className="h-4 w-4" />
                </>
              )}
            </button>
          </div>
        )}
      </div>

      {sourceNotice && (
        <p className="mt-4 text-center font-mono text-[11px] text-[#6B6964] dark:text-[#A19E97]">
          {sourceNotice}
        </p>
      )}
      {error && (
        <p className="mt-5 text-center font-mono text-xs text-[#9B2C2C] dark:text-[#F87171]">
          {error}
        </p>
      )}

      {/* Minimal Post-Upload Modal: asks ONLY Grade/Level + Subject (topics are auto-extracted) */}
      {showQuickPrompt && sourceDoc && createPortal(
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#141413]/30 p-4 backdrop-blur-[2px] dark:bg-black/60"
          onClick={() => setShowQuickPrompt(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Tailor your notes and videos"
            className="studio-card pb-safe-lg max-h-[90dvh] w-full max-w-md overflow-y-auto overscroll-contain rounded-3xl p-5 animate-studio-in sm:p-7"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-[#96938D]">
                  Quick check · 2 seconds
                </p>
                <h2 className="font-display mt-1.5 text-2xl font-bold tracking-[-0.03em] text-[#141413] dark:text-[#F4F3EE]">
                  Tailor your notes &amp; videos.
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setShowQuickPrompt(false)}
                className="rounded-full p-1.5 text-[#96938D] transition hover:bg-[#ECEAE3] hover:text-[#141413] dark:hover:bg-[#232320] dark:hover:text-[#F4F3EE]"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-6 space-y-5">
              <div>
                <p className="mb-2 font-mono text-[10px] uppercase tracking-[0.08em] text-[#96938D]">
                  Which grade or level?
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      { label: '9th Grade', level: 'School' as EducationLevel },
                      { label: '10th Grade', level: 'School' as EducationLevel },
                      { label: '11th / 12th', level: 'School' as EducationLevel },
                      { label: 'Diploma', level: 'Diploma' as EducationLevel },
                      { label: 'Undergraduate', level: 'Undergraduate' as EducationLevel },
                      { label: 'Degree', level: 'Degree' as EducationLevel },
                      { label: 'Postgraduate', level: 'Postgraduate' as EducationLevel },
                      { label: 'Competitive Exam', level: 'Competitive Exam' as EducationLevel },
                    ]
                  ).map((opt) => {
                    const active = promptGrade === opt.label;
                    return (
                      <button
                        key={opt.label}
                        type="button"
                        onClick={() => {
                          setPromptGrade(opt.label);
                          setPromptLevel(opt.level);
                        }}
                        className={`rounded-full px-3 py-1.5 font-mono text-[11px] transition ${
                          active
                            ? 'bg-[#141413] text-[#FAF9F6] dark:bg-[#F4F3EE] dark:text-[#141413]'
                            : 'border border-[#E8E5DE] bg-[#FAF9F6] text-[#6B6964] hover:border-[#141413] dark:border-[#262623] dark:bg-[#111110] dark:text-[#A19E97]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="mb-1.5 block font-mono text-[10px] uppercase tracking-[0.08em] text-[#96938D]">
                  Which subject is this?
                </label>
                <input
                  type="text"
                  value={promptSubject}
                  onChange={(e) => setPromptSubject(e.target.value)}
                  placeholder="e.g. Operating Systems, Science, Maths"
                  className="w-full rounded-xl border border-[#E8E5DE] bg-[#FAF9F6] px-3.5 py-2.5 text-base text-[#141413] placeholder:text-[#96938D] focus:border-[#141413] focus:outline-none sm:text-sm dark:border-[#262623] dark:bg-[#111110] dark:text-[#F4F3EE] dark:focus:border-[#F4F3EE]"
                />
                <p className="mt-2 font-mono text-[10px] text-[#96938D]">
                  Topics are extracted automatically from your notes — no need to type them.
                </p>
              </div>
            </div>

            <div className="mt-6 flex flex-col gap-2">
              <button
                type="button"
                onClick={() => {
                  const nextCtx: StudentContext = {
                    ...studentContext,
                    level: promptLevel,
                    grade: promptGrade,
                    subject: promptSubject.trim() || sourceDoc.title,
                  };
                  onUpdateContext(nextCtx);
                  setShowQuickPrompt(false);
                  void handleGenerate(nextCtx, sourceDoc);
                }}
                className="flex w-full items-center justify-center gap-2 rounded-full bg-[#141413] px-5 py-3.5 font-display text-sm font-semibold text-[#FAF9F6] transition hover:opacity-88 dark:bg-[#F4F3EE] dark:text-[#141413]"
              >
                Generate Notes
                <ArrowRight className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  const nextCtx: StudentContext = {
                    ...studentContext,
                    level: promptLevel,
                    grade: promptGrade,
                    subject: promptSubject.trim() || sourceDoc.title,
                  };
                  onUpdateContext(nextCtx);
                  setShowDetails(true);
                  setShowQuickPrompt(false);
                }}
                className="py-1.5 font-mono text-[11px] text-[#6B6964] underline decoration-[#D2CEC4] underline-offset-4 transition hover:text-[#141413] dark:text-[#8E8B84] dark:hover:text-[#F4F3EE]"
              >
                More options (module scope, study level, PYQ)
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </section>
  );
}
