import { ChangeEvent, DragEvent, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  FileText,
  FileUp,
  Loader2,
  Trash2,
} from 'lucide-react';
import { api } from '../api/client';
import { ImportSummary } from '../types/api';
import { formatNumber } from '../utils/format';

interface QueuedFile {
  file: File;
  firstTimestamp: string | null;
}

const ISO_TIME_LINE_RE = /^time:\s*(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))/m;

async function peekFileTimestamp(file: File): Promise<string | null> {
  if (file.name.toLowerCase().endsWith('.zip')) return null;
  try {
    const head = await file.slice(0, 8192).text();
    const m = ISO_TIME_LINE_RE.exec(head);
    if (!m?.[1]) return null;
    const ms = Date.parse(m[1]);
    return Number.isNaN(ms) ? null : new Date(ms).toISOString();
  } catch {
    return null;
  }
}

function compareQueuedChronological(a: QueuedFile, b: QueuedFile): number {
  if (a.firstTimestamp && b.firstTimestamp && a.firstTimestamp !== b.firstTimestamp) {
    return a.firstTimestamp.localeCompare(b.firstTimestamp);
  }
  return a.file.name.localeCompare(b.file.name, undefined, { numeric: true, sensitivity: 'base' });
}

export function ImportPage() {
  const [selectedFiles, setSelectedFiles] = useState<QueuedFile[]>([]);
  const [autoChronological, setAutoChronological] = useState(true);
  const [isDragging, setIsDragging] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [progressText, setProgressText] = useState<string>('');
  const [completedSummaries, setCompletedSummaries] = useState<ImportSummary[]>([]);
  const [error, setError] = useState<string | null>(null);

  const addFiles = async (incoming: FileList | File[]) => {
    const arr = Array.from(incoming);
    if (arr.length === 0) return;

    const withTimes = await Promise.all(
      arr.map(async (f) => ({
        file: f,
        firstTimestamp: await peekFileTimestamp(f),
      })),
    );

    setSelectedFiles((prev) => {
      const merged = [...prev];
      for (const item of withTimes) {
        if (!merged.some((m) => m.file.name === item.file.name && m.file.size === item.file.size)) {
          merged.push(item);
        }
      }
      if (autoChronological) {
        merged.sort(compareQueuedChronological);
      }
      return merged;
    });
    setError(null);
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      void addFiles(e.target.files);
      e.target.value = '';
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (!isImporting && e.dataTransfer.files) {
      void addFiles(e.dataTransfer.files);
    }
  };

  const moveFile = (index: number, delta: -1 | 1) => {
    setAutoChronological(false);
    setSelectedFiles((prev) => {
      const next = [...prev];
      const target = index + delta;
      if (target < 0 || target >= next.length) return prev;
      const tmp = next[index]!;
      next[index] = next[target]!;
      next[target] = tmp;
      return next;
    });
  };

  const removeFile = (index: number) => {
    setSelectedFiles((prev) => prev.filter((_, i) => i !== index));
  };

  const handleToggleAutoSort = (checked: boolean) => {
    setAutoChronological(checked);
    if (checked) {
      setSelectedFiles((prev) => [...prev].sort(compareQueuedChronological));
    }
  };

  const handleImport = async () => {
    if (selectedFiles.length === 0 || isImporting) return;
    setIsImporting(true);
    setError(null);
    setCompletedSummaries([]);

    const ordered = autoChronological
      ? [...selectedFiles].sort(compareQueuedChronological)
      : [...selectedFiles];

    try {
      const allResults: ImportSummary[] = [];
      for (let i = 0; i < ordered.length; i++) {
        const file = ordered[i]!.file;
        setProgressText(`Processing file ${i + 1} of ${ordered.length}: ${file.name}...`);
        const res = await api.importSingleFile(file);
        allResults.push(...res.files);
        setCompletedSummaries([...allResults]);
      }
      setProgressText('');
      setSelectedFiles([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed.');
      setProgressText('');
    } finally {
      setIsImporting(false);
    }
  };

  const totals = completedSummaries.reduce(
    (acc, r) => ({
      added: acc.added + r.addedCount,
      dup: acc.dup + r.duplicateCount,
      invalid: acc.invalid + r.invalidCount,
      issues: acc.issues + r.issuesCreated,
      duration: acc.duration + r.durationMs,
    }),
    { added: 0, dup: 0, invalid: 0, issues: 0, duration: 0 },
  );

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Import Reports</h1>
        <p className="mt-1 text-sm text-slate-500">
          Upload weekly <code className="font-mono text-xs">.txt</code> report files or a{' '}
          <code className="font-mono text-xs">.zip</code> archive. Files are processed strictly
          sequentially in chronological order to compute accurate issue lifecycles.
        </p>
      </div>

      {/* Dropzone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={handleDrop}
        className={`rounded-xl border-2 border-dashed p-8 text-center transition-colors ${
          isDragging
            ? 'border-indigo-500 bg-indigo-50/50'
            : 'border-slate-300 bg-white hover:border-slate-400'
        }`}
      >
        <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-indigo-50 text-indigo-600">
          <FileUp className="h-6 w-6" />
        </div>
        <p className="text-sm font-medium text-slate-900">
          Drag and drop weekly report files here, or browse
        </p>
        <p className="mt-1 text-xs text-slate-500">
          Supports multiple <code className="font-mono">.txt</code> files (e.g. week 1 → week 4)
          or a safe <code className="font-mono">.zip</code> bundle
        </p>
        <label className="mt-4 inline-flex cursor-pointer items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800">
          <FileUp className="h-3.5 w-3.5" />
          Select Files
          <input
            type="file"
            multiple
            disabled={isImporting}
            accept=".txt,.log,.zip"
            onChange={handleFileChange}
            className="hidden"
          />
        </label>
      </div>

      {/* Selected Queue */}
      {selectedFiles.length > 0 && (
        <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Processing Queue ({selectedFiles.length}{' '}
                {selectedFiles.length === 1 ? 'file' : 'files'})
              </h2>
              <p className="text-xs text-slate-500">
                Verify the chronological order before importing
              </p>
            </div>
            <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700">
              <input
                type="checkbox"
                checked={autoChronological}
                onChange={(e) => handleToggleAutoSort(e.target.checked)}
                className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              Auto-sort chronologically (by report timestamp / filename)
            </label>
          </div>

          <ul className="divide-y divide-slate-100">
            {selectedFiles.map((item, idx) => (
              <li
                key={`${item.file.name}-${item.file.size}`}
                className="flex items-center justify-between gap-3 px-5 py-3 text-sm"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-slate-100 font-mono text-xs font-semibold text-slate-700">
                    {idx + 1}
                  </span>
                  <FileText className="h-4 w-4 shrink-0 text-slate-400" />
                  <div className="min-w-0">
                    <div className="truncate font-medium text-slate-900">{item.file.name}</div>
                    <div className="text-xs text-slate-500">
                      {(item.file.size / (1024 * 1024)).toFixed(2)} MB
                      {item.firstTimestamp ? ` · starts ${item.firstTimestamp.slice(0, 10)}` : ''}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={idx === 0 || isImporting}
                    onClick={() => moveFile(idx, -1)}
                    aria-label={`Move ${item.file.name} up`}
                    className="rounded p-1.5 text-slate-500 hover:bg-slate-100 disabled:opacity-30"
                  >
                    <ArrowUp className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === selectedFiles.length - 1 || isImporting}
                    onClick={() => moveFile(idx, 1)}
                    aria-label={`Move ${item.file.name} down`}
                    className="rounded p-1.5 text-slate-500 hover:bg-slate-100 disabled:opacity-30"
                  >
                    <ArrowDown className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    disabled={isImporting}
                    onClick={() => removeFile(idx)}
                    aria-label={`Remove ${item.file.name}`}
                    className="rounded p-1.5 text-rose-500 hover:bg-rose-50 disabled:opacity-30"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </li>
            ))}
          </ul>

          <div className="flex items-center justify-end gap-3 border-t border-slate-200 bg-slate-50 px-5 py-3">
            <button
              type="button"
              disabled={isImporting}
              onClick={() => setSelectedFiles([])}
              className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
            >
              Clear Queue
            </button>
            <button
              type="button"
              disabled={isImporting}
              onClick={() => void handleImport()}
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50"
            >
              {isImporting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Processing...
                </>
              ) : (
                <>
                  <FileUp className="h-4 w-4" />
                  Process Sequentially
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* Live Progress */}
      {isImporting && progressText && (
        <div className="flex items-center gap-3 rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-sm text-indigo-900">
          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-indigo-600" />
          <span className="font-medium">{progressText}</span>
        </div>
      )}

      {/* Error Message */}
      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
          <div className="flex items-center gap-2 font-medium">
            <AlertCircle className="h-4 w-4" />
            Import failed
          </div>
          <p className="mt-1">{error}</p>
        </div>
      )}

      {/* Completed Summaries */}
      {completedSummaries.length > 0 && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-emerald-200 bg-emerald-50 px-5 py-4">
            <div className="flex items-center gap-2.5 text-emerald-900">
              <CheckCircle2 className="h-5 w-5 text-emerald-600" />
              <div>
                <div className="text-sm font-semibold">
                  Processed {completedSummaries.length}{' '}
                  {completedSummaries.length === 1 ? 'file' : 'files'} in {totals.duration} ms
                </div>
                <div className="text-xs text-emerald-800">
                  {formatNumber(totals.added)} added · {formatNumber(totals.dup)} duplicates ·{' '}
                  {formatNumber(totals.invalid)} invalid · {formatNumber(totals.issues)} new issues
                  created
                </div>
              </div>
            </div>
            <Link
              to="/issues"
              className="rounded-lg bg-emerald-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-emerald-800"
            >
              Inspect Issues
            </Link>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {completedSummaries.map((res) => (
              <div
                key={res.fileId}
                className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="font-semibold text-slate-900">
                    #{res.importOrder} · {res.filename}
                  </div>
                  <span className="font-mono text-xs text-slate-500">{res.durationMs} ms</span>
                </div>
                <div className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
                  <div className="rounded-lg bg-emerald-50 p-2.5">
                    <div className="text-emerald-700">Added</div>
                    <div className="mt-0.5 text-base font-semibold text-emerald-900">
                      {formatNumber(res.addedCount)}
                    </div>
                  </div>
                  <div className="rounded-lg bg-amber-50 p-2.5">
                    <div className="text-amber-700">Duplicates</div>
                    <div className="mt-0.5 text-base font-semibold text-amber-900">
                      {formatNumber(res.duplicateCount)}
                    </div>
                  </div>
                  <div className="rounded-lg bg-rose-50 p-2.5">
                    <div className="text-rose-700">Invalid</div>
                    <div className="mt-0.5 text-base font-semibold text-rose-900">
                      {formatNumber(res.invalidCount)}
                    </div>
                  </div>
                  <div className="rounded-lg bg-indigo-50 p-2.5">
                    <div className="text-indigo-700">New Issues</div>
                    <div className="mt-0.5 text-base font-semibold text-indigo-900">
                      {formatNumber(res.issuesCreated)}
                    </div>
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap gap-2 text-[11px] text-slate-600">
                  <span>New: {res.statusBreakdown.new}</span>
                  <span>·</span>
                  <span>Ongoing: {res.statusBreakdown.ongoing}</span>
                  <span>·</span>
                  <span>Back: {res.statusBreakdown.back}</span>
                  <span>·</span>
                  <span>Quiet: {res.statusBreakdown.quiet}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
