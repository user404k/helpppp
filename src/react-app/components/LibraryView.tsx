import { useEffect, useRef, useState } from 'react';
import {
  Search,
  Plus,
  Download,
  ArrowRight,
  Loader2,
  X,
} from 'lucide-react';
import type {
  EducationLevel,
  LibraryItemDTO,
  StudentContext,
  StudyNotesSheet,
} from '../../shared/types';
import { fetchLibraryApi, fetchLibraryItemTextApi, uploadToLibraryApi } from '../lib/api';
import { parsePdfFile } from '../lib/documents';

interface LibraryViewProps {
  studentContext: StudentContext;
  initialFilter?: '' | 'pyq' | 'notes';
  onAttachPyqForComparison: (item: { id: string; name: string; year?: string; text: string }) => void;
  onOpenLibraryNotes: (sheet: StudyNotesSheet) => void;
}

const LEVELS: EducationLevel[] = [
  'School',
  'Diploma',
  'Undergraduate',
  'Degree',
  'Postgraduate',
  'Competitive Exam',
];

export function LibraryView({
  studentContext,
  initialFilter = '',
  onAttachPyqForComparison,
  onOpenLibraryNotes,
}: LibraryViewProps) {
  const fileRef = useRef<HTMLInputElement>(null);

  const [items, setItems] = useState<LibraryItemDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [warning, setWarning] = useState('');
  const [search, setSearch] = useState('');
  const [kindFilter, setKindFilter] = useState<string>(initialFilter);
  const [showUpload, setShowUpload] = useState(false);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const searchIdRef = useRef(0);

  const [kind, setKind] = useState<'pyq' | 'notes'>('pyq');
  const [title, setTitle] = useState('');
  const [level, setLevel] = useState<EducationLevel>(studentContext.level);
  const [institution, setInstitution] = useState(studentContext.institution);
  const [branch, setBranch] = useState(studentContext.branch);
  const [semester, setSemester] = useState(studentContext.semester);
  const [subject, setSubject] = useState(studentContext.subject);
  const [examYear, setExamYear] = useState(String(new Date().getFullYear()));
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [extractedText, setExtractedText] = useState('');
  const [pageCount, setPageCount] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [uploadMsg, setUploadMsg] = useState('');
  const [uploadErr, setUploadErr] = useState('');
  const [loadingMore, setLoadingMore] = useState(false);

  const loadLibrary = async (q = search, k = kindFilter, limit = 20, offset = 0) => {
    const isInitialPage = offset === 0;
    if (isInitialPage) {
      setLoading(true);
    } else {
      setLoadingMore(true);
    }
    setWarning('');
    const reqId = ++searchIdRef.current;
    try {
      const res = await fetchLibraryApi({ q, kind: k, limit, offset });
      if (reqId !== searchIdRef.current) return;
      setItems((prev) => (isInitialPage ? res.items || [] : [...prev, ...(res.items || [])]));
      if (res.warning) setWarning(res.warning);
      setNextOffset(res.hasMore && res.nextOffset !== undefined ? res.nextOffset : null);
    } catch {
      if (reqId === searchIdRef.current) {
        setWarning('Could not reach the community library right now.');
      }
    } finally {
      if (reqId === searchIdRef.current) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  };

  useEffect(() => {
    setKindFilter(initialFilter);
  }, [initialFilter]);

  // Single debounced fetch handles mount, search, and filter changes (zero double call on mount)
  useEffect(() => {
    const delay = search ? 280 : 0;
    const timeout = window.setTimeout(() => {
      void loadLibrary(search, kindFilter, 20, 0);
    }, delay);
    return () => window.clearTimeout(timeout);
  }, [search, kindFilter]);

  const handleFilePick = async (file: File) => {
    setUploadErr('');
    setSelectedFile(file);
    if (!title) setTitle(file.name.replace(/\.pdf$/i, ''));
    try {
      if (file.name.toLowerCase().endsWith('.pdf')) {
        const parsed = await parsePdfFile(file);
        setExtractedText(parsed.text);
        setPageCount(parsed.pageCount);
      } else {
        setExtractedText(await file.text());
        setPageCount(1);
      }
    } catch {
      setUploadErr('Could not auto-extract text. Paste questions below instead.');
    }
  };

  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setUploadErr('');
    setUploadMsg('');
    if (!title.trim() || !subject.trim()) {
      setUploadErr('Title and Subject are required.');
      return;
    }

    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('kind', kind);
      fd.append('title', title.trim());
      fd.append('level', level);
      fd.append('institution', institution.trim());
      fd.append('branch', branch.trim());
      fd.append('semester', semester.trim());
      fd.append('subject', subject.trim());
      fd.append('examYear', examYear.trim());
      fd.append('extractedText', extractedText);
      fd.append('pageCount', String(pageCount));
      if (selectedFile) fd.append('file', selectedFile);

      const res = await uploadToLibraryApi(fd);
      setUploadMsg(
        res.duplicate
          ? 'Exact same file already exists in the Library — skipped saving a duplicate copy.'
          : `Added anonymously · ${res.questionCount} questions indexed.`,
      );
      setTitle('');
      setSelectedFile(null);
      setExtractedText('');
      setPageCount(0);
      await loadLibrary(undefined, undefined, 20, 0);
    } catch (err) {
      setUploadErr(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploading(false);
    }
  };

  const handleUseForComparison = async (item: LibraryItemDTO) => {
    try {
      const full = await fetchLibraryItemTextApi(item.id);
      onAttachPyqForComparison({
        id: full.id,
        name: full.title,
        year: full.exam_year,
        text: full.extracted_text,
      });
    } catch {
      setWarning('Could not load paper text.');
    }
  };

  return (
    <section className="mx-auto max-w-3xl space-y-7 animate-studio-in sm:space-y-10">
      <div className="text-center">
        <p className="font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-[#96938D]">
          04 / Library
        </p>
        <h1 className="font-display mt-3 text-[2.5rem] font-bold leading-[1.02] tracking-[-0.04em] text-[#141413] sm:mt-4 sm:text-5xl sm:leading-[0.98] sm:tracking-[-0.045em] dark:text-[#F4F3EE]">
          Shared papers.
        </h1>
        <p className="mx-auto mt-3 max-w-md text-[15px] leading-relaxed text-[#6B6964] sm:mt-4 dark:text-[#A19E97]">
          Every uploaded PYQ strengthens repeated-question detection for your branch.
        </p>
      </div>

      {/* Minimal Search + Contribute Bar */}
      <div className="studio-card rounded-2xl p-3.5 sm:rounded-3xl sm:p-5">
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:gap-3">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void loadLibrary(search, kindFilter, 20, 0);
            }}
            className="relative flex flex-1 items-center gap-2"
          >
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#96938D]" />
              <input
                type="search"
                enterKeyHint="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search subject, branch…"
                aria-label="Search library papers"
                className="w-full rounded-xl border border-[#E8E5DE] bg-[#FAF9F6] py-2.5 pl-10 pr-9 text-base text-[#141413] placeholder:text-[#96938D] focus:border-[#141413] focus:outline-none sm:text-sm dark:border-[#262623] dark:bg-[#111110] dark:text-[#F4F3EE]"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => {
                    setSearch('');
                    void loadLibrary('', kindFilter, 20, 0);
                  }}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-1 text-[#96938D] transition hover:text-[#141413] dark:hover:text-[#F4F3EE]"
                  aria-label="Clear search"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            <button
              type="submit"
              aria-label="Search"
              className="inline-flex shrink-0 items-center justify-center self-stretch rounded-xl border border-[#D2CEC4] bg-white px-3 text-xs font-medium text-[#141413] transition hover:border-[#141413] sm:px-4 dark:border-[#3A3934] dark:bg-[#181816] dark:text-[#F4F3EE] dark:hover:border-[#F4F3EE]"
            >
              <Search className="h-4 w-4 sm:hidden" />
              <span className="hidden sm:inline">Search</span>
            </button>
          </form>

          <button
            type="button"
            onClick={() => setShowUpload((v) => !v)}
            className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-full bg-[#141413] px-5 py-2.5 text-xs font-medium text-[#FAF9F6] transition hover:opacity-85 dark:bg-[#F4F3EE] dark:text-[#141413]"
          >
            {showUpload ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
            {showUpload ? 'Close' : 'Contribute'}
          </button>
        </div>

        {/* Quiet underline filter row */}
        <div className="no-scrollbar mt-4 flex flex-nowrap items-center gap-5 overflow-x-auto border-t border-[#E8E5DE] pt-3 pb-0.5 font-mono text-[11px] uppercase tracking-[0.08em] sm:flex-wrap sm:overflow-visible sm:pb-0 dark:border-[#262623]">
          {[
            { id: '', label: 'All' },
            { id: 'pyq', label: 'PYQs' },
            { id: 'notes', label: 'Uploaded Notes & PDFs' },
          ].map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => {
                setKindFilter(f.id);
              }}
              className={`shrink-0 whitespace-nowrap border-b pb-0.5 transition ${
                kindFilter === f.id
                  ? 'border-[#141413] text-[#141413] dark:border-[#F4F3EE] dark:text-[#F4F3EE]'
                  : 'border-transparent text-[#96938D] hover:text-[#141413] dark:hover:text-[#F4F3EE]'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        {showUpload && (
          <form
            onSubmit={handleUploadSubmit}
            className="mt-5 space-y-3 border-t border-[#E8E5DE] pt-5 animate-studio-in dark:border-[#262623]"
          >
            <div className="flex items-center gap-4 font-mono text-[11px] uppercase tracking-[0.08em]">
              <button
                type="button"
                onClick={() => setKind('pyq')}
                className={`border-b pb-0.5 ${kind === 'pyq' ? 'border-[#141413] text-[#141413] dark:border-[#F4F3EE] dark:text-[#F4F3EE]' : 'border-transparent text-[#96938D]'}`}
              >
                PYQ Paper
              </button>
              <button
                type="button"
                onClick={() => setKind('notes')}
                className={`border-b pb-0.5 ${kind === 'notes' ? 'border-[#141413] text-[#141413] dark:border-[#F4F3EE] dark:text-[#F4F3EE]' : 'border-transparent text-[#96938D]'}`}
              >
                Notes PDF
              </button>
            </div>

            <div className="grid gap-2.5 sm:grid-cols-3">
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Title (e.g. OS End-Sem 2024)"
                className="rounded-lg border border-[#E8E5DE] bg-[#FAF9F6] px-3 py-2.5 text-base sm:col-span-2 sm:py-2 sm:text-xs dark:border-[#262623] dark:bg-[#111110] dark:text-[#F4F3EE]"
              />
              <input
                type="text"
                value={examYear}
                onChange={(e) => setExamYear(e.target.value)}
                placeholder="Year"
                className="rounded-lg border border-[#E8E5DE] bg-[#FAF9F6] px-3 py-2.5 text-base sm:py-2 sm:text-xs dark:border-[#262623] dark:bg-[#111110] dark:text-[#F4F3EE]"
              />
              <select
                value={level}
                onChange={(e) => setLevel(e.target.value as EducationLevel)}
                className="rounded-lg border border-[#E8E5DE] bg-[#FAF9F6] px-3 py-2.5 text-base sm:py-2 sm:text-xs dark:border-[#262623] dark:bg-[#111110] dark:text-[#F4F3EE]"
              >
                {LEVELS.map((lv) => (
                  <option key={lv} value={lv}>
                    {lv}
                  </option>
                ))}
              </select>
              <input
                type="text"
                value={institution}
                onChange={(e) => setInstitution(e.target.value)}
                placeholder="University / Board"
                className="rounded-lg border border-[#E8E5DE] bg-[#FAF9F6] px-3 py-2.5 text-base sm:py-2 sm:text-xs dark:border-[#262623] dark:bg-[#111110] dark:text-[#F4F3EE]"
              />
              <input
                type="text"
                value={branch}
                onChange={(e) => setBranch(e.target.value)}
                placeholder="Branch"
                className="rounded-lg border border-[#E8E5DE] bg-[#FAF9F6] px-3 py-2.5 text-base sm:py-2 sm:text-xs dark:border-[#262623] dark:bg-[#111110] dark:text-[#F4F3EE]"
              />
              <input
                type="text"
                value={semester}
                onChange={(e) => setSemester(e.target.value)}
                placeholder="Semester"
                className="rounded-lg border border-[#E8E5DE] bg-[#FAF9F6] px-3 py-2.5 text-base sm:py-2 sm:text-xs dark:border-[#262623] dark:bg-[#111110] dark:text-[#F4F3EE]"
              />
              <input
                type="text"
                required
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="Subject"
                className="rounded-lg border border-[#E8E5DE] bg-[#FAF9F6] px-3 py-2.5 text-base sm:col-span-2 sm:py-2 sm:text-xs dark:border-[#262623] dark:bg-[#111110] dark:text-[#F4F3EE]"
              />
            </div>

            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="w-full rounded-xl border border-dashed border-[#D2CEC4] py-3 font-mono text-[11px] text-[#6B6964] transition hover:border-[#141413] hover:text-[#141413] dark:border-[#3A3934] dark:text-[#A19E97]"
            >
              <input
                ref={fileRef}
                type="file"
                accept=".pdf,.txt"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleFilePick(f);
                }}
              />
              {selectedFile ? `${selectedFile.name} (${pageCount} pages)` : '+ attach pdf or txt file'}
            </button>

            <textarea
              rows={3}
              value={extractedText}
              onChange={(e) => setExtractedText(e.target.value)}
              placeholder="Extracted text or pasted questions…"
              className="w-full rounded-xl border border-[#E8E5DE] bg-[#FAF9F6] px-3 py-2.5 text-base sm:py-2 sm:text-xs dark:border-[#262623] dark:bg-[#111110] dark:text-[#F4F3EE]"
            />

            {uploadErr && <p className="font-mono text-[11px] text-[#9B2C2C]">{uploadErr}</p>}
            {uploadMsg && <p className="font-mono text-[11px] text-[#065F46] dark:text-[#A7F3D0]">{uploadMsg}</p>}

            <button
              type="submit"
              disabled={uploading}
              className="inline-flex items-center gap-2 rounded-full bg-[#141413] px-5 py-2.5 text-xs font-medium text-[#FAF9F6] hover:opacity-85 disabled:opacity-50 dark:bg-[#F4F3EE] dark:text-[#141413]"
            >
              {uploading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Publish anonymously
            </button>
          </form>
        )}
      </div>

      {warning && (
        <p className="text-center font-mono text-xs text-[#96938D]">{warning}</p>
      )}

      {/* Clean open-canvas hairline list */}
      {loading ? (
        <div className="divide-y divide-[#E8E5DE] border-t border-b border-[#E8E5DE] dark:divide-[#262623] dark:border-[#262623]">
          {[1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className="flex flex-col justify-between gap-3 py-5 sm:flex-row sm:items-center"
            >
              <div className="min-w-0 flex-1 space-y-2">
                <div className="h-2.5 w-28 animate-pulse rounded bg-[#E8E5DE] dark:bg-[#262623]" />
                <div className="h-4 w-3/4 max-w-sm animate-pulse rounded bg-[#E8E5DE] dark:bg-[#262623]" />
                <div className="h-3 w-44 animate-pulse rounded bg-[#ECEAE3] dark:bg-[#1E1E1B]" />
              </div>
              <div className="h-8 w-24 shrink-0 animate-pulse rounded-full bg-[#ECEAE3] dark:bg-[#1E1E1B]" />
            </div>
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="py-12 text-center">
          <p className="text-sm text-[#6B6964] dark:text-[#A19E97]">
            No papers yet. Hit <strong>Contribute</strong> to index the first one.
          </p>
        </div>
      ) : (
        <div className="divide-y divide-[#E8E5DE] border-t border-b border-[#E8E5DE] dark:divide-[#262623] dark:border-[#262623]">
          {items.map((item) => (
            <div
              key={item.id}
              className="flex flex-col justify-between gap-3 py-5 sm:flex-row sm:items-center"
            >
              <div className="min-w-0">
                <p className="font-mono text-[10px] uppercase tracking-[0.08em] text-[#96938D]">
                  {item.kind}
                  {item.examYear ? ` · ${item.examYear}` : ''}
                  {item.branch ? ` · ${item.branch}` : ''}
                </p>
                <h3 className="font-display mt-1 break-words text-base font-semibold tracking-[-0.015em] text-[#141413] dark:text-[#F4F3EE]">
                  {item.title}
                </h3>
                <p className="break-words text-xs text-[#6B6964] dark:text-[#A19E97]">
                  {item.subject}
                  {item.institution ? ` · ${item.institution}` : ''}
                </p>
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-3">
                {item.hasFile && (
                  <a
                    href={`/api/library/${encodeURIComponent(item.id)}/file`}
                    className="inline-flex items-center gap-1 py-1 font-mono text-[11px] text-[#6B6964] hover:text-[#141413] dark:text-[#A19E97] dark:hover:text-[#F4F3EE]"
                  >
                    <Download className="h-3.5 w-3.5" />
                    PDF
                  </a>
                )}
                {item.kind === 'notes' && item.hasNotes && (
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const full = await fetchLibraryItemTextApi(item.id);
                        if (full.notes) {
                          onOpenLibraryNotes(full.notes);
                        } else {
                          setWarning('No generated study sheet attached to this file yet.');
                        }
                      } catch {
                        setWarning('Could not open notes for this item.');
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded-full bg-[#141413] px-4 py-2 font-mono text-[10.5px] uppercase tracking-[0.06em] text-[#FAF9F6] transition hover:opacity-85 sm:px-3.5 sm:py-1.5 sm:text-[10px] dark:bg-[#F4F3EE] dark:text-[#141413]"
                  >
                    Open Notes
                    <ArrowRight className="h-3 w-3" />
                  </button>
                )}
                {item.kind === 'pyq' && (
                  <button
                    type="button"
                    onClick={() => void handleUseForComparison(item)}
                    className="inline-flex items-center gap-1 rounded-full border border-[#141413] px-4 py-2 font-mono text-[10.5px] uppercase tracking-[0.06em] text-[#141413] transition hover:bg-[#141413] hover:text-[#FAF9F6] sm:px-3.5 sm:py-1.5 sm:text-[10px] dark:border-[#F4F3EE] dark:text-[#F4F3EE] dark:hover:bg-[#F4F3EE] dark:hover:text-[#141413]"
                  >
                    Compare
                    <ArrowRight className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>
          ))}
          {nextOffset !== null && (
            <div className="flex justify-center py-5">
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void loadLibrary(search, kindFilter, 20, nextOffset)}
                className="inline-flex items-center justify-center gap-1.5 rounded-full border border-[#D2CEC4] bg-white px-5 py-2 font-mono text-[11px] font-medium uppercase tracking-[0.06em] text-[#141413] transition hover:border-[#141413] disabled:opacity-50 dark:border-[#3A3934] dark:bg-[#181816] dark:text-[#F4F3EE] dark:hover:border-[#F4F3EE]"
              >
                {loadingMore ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : null}
                <span>{loadingMore ? 'Loading…' : 'Load more'}</span>
                {!loadingMore && <ArrowRight className="h-3.5 w-3.5" />}
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}