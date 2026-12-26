import { useMemo, useState } from 'react';
import {
  ArrowRight,
  Check,
  ChevronRight,
  FileText,
  Folder,
  Loader2,
  Presentation,
  Search,
  X,
} from 'lucide-react';
import type { DriveFileItem, SavedDriveBookmark } from '../../shared/types';
import { listDriveApi } from '../lib/api';
import { loadRecentDrives, removeRecentDrive, saveRecentDrive } from '../lib/storage';

interface GoogleDrivePickerProps {
  mode: 'single' | 'multi';
  busy?: boolean;
  busyLabel?: string;
  onSelectItems: (items: DriveFileItem[]) => Promise<void> | void;
  allowedKinds?: Array<DriveFileItem['kind']>;
}

const KIND_LABELS: Record<DriveFileItem['kind'], string> = {
  folder: 'DIR',
  pdf: 'PDF',
  docx: 'DOCX',
  pptx: 'PPTX',
  ppt: 'PPT',
  gdoc: 'GDOC',
  gslides: 'SLIDES',
  text: 'TXT',
  other: 'FILE',
};

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function GoogleDrivePicker({
  mode,
  busy = false,
  busyLabel = 'Importing…',
  onSelectItems,
  allowedKinds,
}: GoogleDrivePickerProps) {
  const [urlInput, setUrlInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [warning, setWarning] = useState('');
  const [items, setItems] = useState<DriveFileItem[]>([]);
  const [breadcrumbs, setBreadcrumbs] = useState<Array<{ id: string; label: string }>>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [filterQuery, setFilterQuery] = useState('');
  const [recentDrives, setRecentDrives] = useState<SavedDriveBookmark[]>(() => loadRecentDrives());

  const isItemSelectable = (item: DriveFileItem): boolean => {
    if (item.kind === 'folder') return false;
    if (!item.supported) return false;
    if (allowedKinds && !allowedKinds.includes(item.kind)) return false;
    return true;
  };

  const loadTarget = async (params: {
    url?: string;
    folderId?: string;
    folderLabel?: string;
    pushCrumb?: boolean;
    bookmarkUrl?: string;
  }) => {
    setError('');
    setWarning('');
    setLoading(true);
    try {
      const res = await listDriveApi({ url: params.url, folderId: params.folderId });
      setItems(res.items);
      setWarning(res.warning || '');
      setFilterQuery('');
      setSelectedIds(new Set());

      const label = res.title || params.folderLabel || (res.targetType === 'folder' ? 'Drive folder' : 'File');
      if (params.pushCrumb && res.targetType === 'folder') {
        setBreadcrumbs((prev) => [...prev, { id: res.id, label }]);
      } else if (res.targetType === 'folder') {
        setBreadcrumbs([{ id: res.id, label }]);
      } else {
        setBreadcrumbs([]);
      }

      if (params.bookmarkUrl && res.targetType === 'folder') {
        setRecentDrives(
          saveRecentDrive({
            id: res.id,
            url: params.bookmarkUrl,
            label,
          }),
        );
      }

      // If the user pasted a direct single-file URL in single-select mode, show it ready to pick
      if (res.targetType === 'file' && res.items.length === 1 && mode === 'multi') {
        const only = res.items[0];
        if (isItemSelectable(only)) {
          setSelectedIds(new Set([only.id]));
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read that Google Drive link.');
    } finally {
      setLoading(false);
    }
  };

  const handleLoadUrl = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = urlInput.trim();
    if (!trimmed) {
      setError('Paste a public Google Drive folder or file link first.');
      return;
    }
    void loadTarget({ url: trimmed, bookmarkUrl: trimmed });
  };

  const navigateCrumb = async (index: number) => {
    const target = breadcrumbs[index];
    if (!target) return;
    const nextTrail = breadcrumbs.slice(0, index + 1);
    setError('');
    setWarning('');
    setLoading(true);
    try {
      const res = await listDriveApi({ folderId: target.id });
      setItems(res.items);
      setWarning(res.warning || '');
      setBreadcrumbs(nextTrail);
      setSelectedIds(new Set());
      setFilterQuery('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open subfolder.');
    } finally {
      setLoading(false);
    }
  };

  const toggleSelect = (item: DriveFileItem) => {
    if (!isItemSelectable(item)) return;
    if (mode === 'single') {
      void onSelectItems([item]);
      return;
    }
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(item.id)) next.delete(item.id);
      else next.add(item.id);
      return next;
    });
  };

  const filteredItems = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) => item.name.toLowerCase().includes(q));
  }, [items, filterQuery]);

  const selectedItems = useMemo(
    () => items.filter((it) => selectedIds.has(it.id) && isItemSelectable(it)),
    [items, selectedIds],
  );

  const selectableVisible = useMemo(
    () => filteredItems.filter((it) => isItemSelectable(it)),
    [filteredItems],
  );

  const toggleAllVisible = () => {
    const allSelected =
      selectableVisible.length > 0 && selectableVisible.every((it) => selectedIds.has(it.id));
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allSelected) {
        for (const it of selectableVisible) next.delete(it.id);
      } else {
        for (const it of selectableVisible) next.add(it.id);
      }
      return next;
    });
  };

  return (
    <div className="space-y-4">
      <form onSubmit={handleLoadUrl} className="flex flex-col gap-2.5 sm:flex-row">
        <input
          type="url"
          value={urlInput}
          onChange={(e) => setUrlInput(e.target.value)}
          placeholder="Paste a public Google Drive folder or file link…"
          className="min-w-0 flex-1 rounded-xl border border-[#E8E5DE] bg-[#FAF9F6] px-4 py-3 text-base text-[#141413] placeholder:text-[#96938D] focus:border-[#141413] focus:outline-none sm:text-sm dark:border-[#262623] dark:bg-[#111110] dark:text-[#F4F3EE] dark:focus:border-[#F4F3EE]"
        />
        <button
          type="submit"
          disabled={loading || busy}
          className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl border border-[#141413] bg-transparent px-4 py-3 font-mono text-[11px] font-medium uppercase tracking-[0.06em] text-[#141413] transition hover:bg-[#141413] hover:text-[#FAF9F6] disabled:opacity-50 dark:border-[#F4F3EE] dark:text-[#F4F3EE] dark:hover:bg-[#F4F3EE] dark:hover:text-[#141413]"
        >
          {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          Open Drive
        </button>
      </form>

      {/* Saved Recent Drives chips */}
      {recentDrives.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 font-mono text-[10px] uppercase tracking-[0.08em] text-[#96938D]">
            Recent:
          </span>
          {recentDrives.map((d) => (
            <span
              key={d.id}
              className="inline-flex max-w-[210px] items-center gap-1 rounded-full border border-[#E8E5DE] bg-[#FAF9F6] pl-2.5 pr-1.5 py-1 font-mono text-[10px] text-[#141413] dark:border-[#262623] dark:bg-[#111110] dark:text-[#F4F3EE]"
            >
              <button
                type="button"
                onClick={() => {
                  setUrlInput(d.url);
                  void loadTarget({ folderId: d.id, folderLabel: d.label, bookmarkUrl: d.url });
                }}
                className="truncate hover:underline underline-offset-2"
                title={d.label}
              >
                {d.label}
              </button>
              <button
                type="button"
                onClick={() => setRecentDrives(removeRecentDrive(d.id))}
                className="shrink-0 rounded-full p-0.5 text-[#96938D] hover:text-[#141413] dark:hover:text-[#F4F3EE]"
                aria-label={`Remove ${d.label}`}
              >
                <X className="h-2.5 w-2.5" />
              </button>
            </span>
          ))}
        </div>
      )}

      {/* Subtle helper before anything is loaded */}
      {items.length === 0 && !loading && !error && (
        <p className="font-mono text-[11px] leading-relaxed text-[#96938D]">
          Works with any &ldquo;Anyone with the link can view&rdquo; folder or file — PDF, DOCX, PPTX, PPT, Google Docs &amp; Slides. Zero login required.
        </p>
      )}

      {error && (
        <p className="rounded-xl border border-[#E8CFCB] bg-[#FDF6F5] px-3.5 py-2.5 font-mono text-[11px] text-[#9B2C2C] dark:border-[#4A2522] dark:bg-[#221514] dark:text-[#F87171]">
          {error}
        </p>
      )}

      {warning && !error && (
        <p className="font-mono text-[11px] text-[#6B6964] dark:text-[#A19E97]">{warning}</p>
      )}

      {/* Folder contents */}
      {(breadcrumbs.length > 0 || items.length > 0) && (
        <div className="space-y-3 rounded-2xl border border-[#E8E5DE] bg-[#FAF9F6] p-3.5 sm:p-4 dark:border-[#262623] dark:bg-[#111110]">
          {/* Breadcrumbs */}
          {breadcrumbs.length > 0 && (
            <div className="flex flex-wrap items-center gap-1 font-mono text-[11px] text-[#6B6964] dark:text-[#A19E97]">
              {breadcrumbs.map((crumb, idx) => (
                <span key={`${crumb.id}-${idx}`} className="inline-flex items-center gap-1">
                  {idx > 0 && <ChevronRight className="h-3 w-3 text-[#96938D]" />}
                  <button
                    type="button"
                    onClick={() => void navigateCrumb(idx)}
                    className={
                      idx === breadcrumbs.length - 1
                        ? 'font-medium text-[#141413] dark:text-[#F4F3EE]'
                        : 'hover:text-[#141413] hover:underline underline-offset-2 dark:hover:text-[#F4F3EE]'
                    }
                  >
                    {crumb.label}
                  </button>
                </span>
              ))}
            </div>
          )}

          {/* Filter + Select all bar */}
          {items.length > 3 && (
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-0 flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#96938D]" />
                <input
                  type="text"
                  value={filterQuery}
                  onChange={(e) => setFilterQuery(e.target.value)}
                  placeholder="Filter by subject, module, or file name…"
                  className="w-full rounded-lg border border-[#E8E5DE] bg-white py-2 pl-8 pr-3 text-base text-[#141413] placeholder:text-[#96938D] focus:border-[#141413] focus:outline-none sm:text-xs dark:border-[#262623] dark:bg-[#181816] dark:text-[#F4F3EE] dark:focus:border-[#F4F3EE]"
                />
              </div>
              {mode === 'multi' && selectableVisible.length > 1 && (
                <button
                  type="button"
                  onClick={toggleAllVisible}
                  className="shrink-0 rounded-lg border border-[#E8E5DE] bg-white px-2.5 py-2 font-mono text-[10px] uppercase tracking-[0.06em] text-[#6B6964] transition hover:border-[#141413] hover:text-[#141413] dark:border-[#262623] dark:bg-[#181816] dark:text-[#A19E97]"
                >
                  {selectableVisible.every((it) => selectedIds.has(it.id)) ? 'Clear' : 'Select all'}
                </button>
              )}
            </div>
          )}

          {/* List of folders & files */}
          <div className="max-h-72 space-y-1.5 overflow-y-auto pr-0.5">
            {filteredItems.map((item) => {
              const isFolder = item.kind === 'folder';
              const selectable = isItemSelectable(item);
              const checked = selectedIds.has(item.id);
              const isSlide = item.kind === 'pptx' || item.kind === 'ppt' || item.kind === 'gslides';

              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={busy || (!isFolder && !selectable)}
                  onClick={() => {
                    if (isFolder) {
                      void loadTarget({ folderId: item.id, folderLabel: item.name, pushCrumb: true });
                    } else {
                      toggleSelect(item);
                    }
                  }}
                  className={`flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition ${
                    checked
                      ? 'border-[#141413] bg-white dark:border-[#F4F3EE] dark:bg-[#1B1B18]'
                      : 'border-transparent bg-white/75 hover:border-[#D2CEC4] dark:bg-[#181816] dark:hover:border-[#3A3934]'
                  } ${!isFolder && !selectable ? 'cursor-not-allowed opacity-45' : ''}`}
                >
                  {/* Checkbox / Folder icon */}
                  {isFolder ? (
                    <Folder className="h-4 w-4 shrink-0 text-[#6B6964] dark:text-[#A19E97]" />
                  ) : mode === 'multi' ? (
                    <span
                      className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition ${
                        checked
                          ? 'border-[#141413] bg-[#141413] text-[#FAF9F6] dark:border-[#F4F3EE] dark:bg-[#F4F3EE] dark:text-[#141413]'
                          : 'border-[#C9C5BC] bg-transparent dark:border-[#4A4842]'
                      }`}
                    >
                      {checked && <Check className="h-3 w-3 stroke-[3]" />}
                    </span>
                  ) : isSlide ? (
                    <Presentation className="h-4 w-4 shrink-0 text-[#6B6964] dark:text-[#A19E97]" />
                  ) : (
                    <FileText className="h-4 w-4 shrink-0 text-[#6B6964] dark:text-[#A19E97]" />
                  )}

                  <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-[#141413] dark:text-[#F4F3EE]">
                    {item.name}
                  </span>

                  <span className="shrink-0 font-mono text-[10px] uppercase tracking-[0.06em] text-[#96938D]">
                    {item.sizeBytes ? `${formatBytes(item.sizeBytes)} · ` : ''}
                    {KIND_LABELS[item.kind]}
                  </span>
                </button>
              );
            })}
            {filteredItems.length === 0 && (
              <p className="py-4 text-center font-mono text-[11px] text-[#96938D]">
                No matching files in this folder.
              </p>
            )}
          </div>

          {/* Multi-select action button */}
          {mode === 'multi' && selectedItems.length > 0 && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void onSelectItems(selectedItems)}
              className="flex w-full items-center justify-center gap-2 rounded-full bg-[#141413] px-5 py-3 font-display text-sm font-semibold text-[#FAF9F6] transition hover:opacity-88 disabled:opacity-50 dark:bg-[#F4F3EE] dark:text-[#141413]"
            >
              {busy ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {busyLabel}
                </>
              ) : (
                <>
                  Use {selectedItems.length === 1 ? '1 selected file' : `${selectedItems.length} selected files`}
                  <ArrowRight className="h-4 w-4" />
                </>
              )}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
