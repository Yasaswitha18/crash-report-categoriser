import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, FileUp, History, RefreshCw } from 'lucide-react';
import { api } from '../api/client';
import { EmptyState } from '../components/EmptyState';
import { ImportSummary } from '../types/api';
import { formatDateTime, formatNumber, formatShortDate } from '../utils/format';

export function ImportsHistoryPage() {
  const [items, setItems] = useState<ImportSummary[]>([]);
  const [order, setOrder] = useState<'asc' | 'desc'>('desc');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await api.getImports(order);
        if (active) setItems(res.items);
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'Failed to load import history.');
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [order]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Import History</h1>
          <p className="mt-1 text-sm text-slate-500">
            Sequential audit log of processed crash report files and deduplication metrics.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={order}
            onChange={(e) => setOrder(e.target.value as 'asc' | 'desc')}
            aria-label="Import history order"
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700"
          >
            <option value="desc">Newest first</option>
            <option value="asc">Chronological import order</option>
          </select>
          <Link
            to="/import"
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white shadow-sm hover:bg-indigo-700"
          >
            <FileUp className="h-3.5 w-3.5" />
            Import File
          </Link>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
          <AlertCircle className="h-4 w-4" />
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center rounded-xl border border-slate-200 bg-white py-16 text-sm text-slate-500">
          <RefreshCw className="mr-2 h-4 w-4 animate-spin" />
          Loading import history...
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          icon={History}
          title="No files imported yet"
          description="Once weekly report files are processed, each import's chronological order, added counts, duplicates, and invalid records appear here."
          action={
            <Link
              to="/import"
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-700"
            >
              <FileUp className="h-3.5 w-3.5" />
              Import Weekly Files
            </Link>
          }
        />
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs font-medium text-slate-500">
                <tr>
                  <th className="px-4 py-3">Order</th>
                  <th className="px-4 py-3">Filename</th>
                  <th className="px-4 py-3">Processed At</th>
                  <th className="px-4 py-3">Report Span</th>
                  <th className="px-4 py-3 text-right">Added</th>
                  <th className="px-4 py-3 text-right">Duplicates</th>
                  <th className="px-4 py-3 text-right">Invalid</th>
                  <th className="px-4 py-3 text-right">Issues Created</th>
                  <th className="px-4 py-3 text-right">Duration</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((imp) => (
                  <tr key={imp.fileId} className="hover:bg-slate-50/80">
                    <td className="whitespace-nowrap px-4 py-3 font-mono text-xs font-semibold text-slate-700">
                      #{imp.importOrder}
                    </td>
                    <td className="px-4 py-3 font-medium text-slate-900">{imp.filename}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-500">
                      {formatDateTime(imp.importedAt)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-500">
                      {imp.minReportTime
                        ? `${formatShortDate(imp.minReportTime)} → ${formatShortDate(imp.maxReportTime)}`
                        : '—'}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right font-semibold text-emerald-700">
                      {formatNumber(imp.addedCount)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right font-medium text-amber-700">
                      {formatNumber(imp.duplicateCount)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right font-medium text-rose-700">
                      {formatNumber(imp.invalidCount)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right font-medium text-indigo-700">
                      {formatNumber(imp.issuesCreated)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right font-mono text-xs text-slate-500">
                      {imp.durationMs} ms
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
