import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  ArrowDownUp,
  ChevronLeft,
  ChevronRight,
  FileUp,
  RefreshCw,
  Search,
} from 'lucide-react';
import { api } from '../api/client';
import { EmptyState } from '../components/EmptyState';
import { StatusBadge } from '../components/StatusBadge';
import { IssueListItem, IssueStatus, PaginatedResponse } from '../types/api';
import { formatDateTime, formatNumber } from '../utils/format';

const STATUS_TABS: Array<{ value: IssueStatus | 'all'; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'new', label: 'New' },
  { value: 'ongoing', label: 'Ongoing' },
  { value: 'back', label: 'Back' },
  { value: 'quiet', label: 'Quiet' },
];

export function IssuesPage() {
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [status, setStatus] = useState<IssueStatus | 'all'>('all');
  const [sort, setSort] = useState<'priority' | 'last_seen' | 'first_seen' | 'reports' | 'users'>(
    'priority',
  );
  const [order, setOrder] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<PaginatedResponse<IssueListItem> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 220);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    let active = true;
    const fetchList = async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await api.getIssues({
          search: debouncedSearch,
          status,
          sort,
          order,
          page,
          pageSize: 20,
        });
        if (active) setData(res);
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'Failed to load issues.');
      } finally {
        if (active) setLoading(false);
      }
    };
    void fetchList();
    return () => {
      active = false;
    };
  }, [debouncedSearch, status, sort, order, page]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Issues</h1>
          <p className="mt-1 text-sm text-slate-500">
            Categorised crash groups ordered by current priority and user impact.
          </p>
        </div>
        <Link
          to="/import"
          className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white shadow-sm hover:bg-indigo-700"
        >
          <FileUp className="h-3.5 w-3.5" />
          Import Reports
        </Link>
      </div>

      {/* Filters & Search Bar */}
      <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap gap-1.5">
          {STATUS_TABS.map((tab) => (
            <button
              key={tab.value}
              type="button"
              onClick={() => {
                setStatus(tab.value);
                setPage(1);
              }}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                status === tab.value
                  ? 'bg-slate-900 text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[220px] flex-1 sm:flex-initial">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search ID, title, exception..."
              className="w-full rounded-lg border border-slate-300 bg-white py-1.5 pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
            />
          </div>

          <select
            value={sort}
            onChange={(e) => {
              const nextSort = e.target.value as typeof sort;
              setSort(nextSort);
              setOrder(nextSort === 'first_seen' ? 'asc' : 'desc');
              setPage(1);
            }}
            aria-label="Sort issues by"
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:border-indigo-500 focus:outline-none"
          >
            <option value="priority">Sort: Priority</option>
            <option value="last_seen">Sort: Last Seen</option>
            <option value="first_seen">Sort: First Seen</option>
            <option value="reports">Sort: Cumulative Reports</option>
            <option value="users">Sort: Unique Users</option>
          </select>

          <button
            type="button"
            onClick={() => setOrder((o) => (o === 'desc' ? 'asc' : 'desc'))}
            aria-label="Toggle sort direction"
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <ArrowDownUp className="h-3.5 w-3.5" />
            {order.toUpperCase()}
          </button>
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
          Loading issues...
        </div>
      ) : !data || data.items.length === 0 ? (
        <EmptyState
          icon={Search}
          title="No matching issues found"
          description={
            debouncedSearch || status !== 'all'
              ? 'Try clearing your search query or switching the status filter.'
              : 'Import weekly crash report files to create categorised issues.'
          }
        />
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs font-medium text-slate-500">
                <tr>
                  <th className="px-4 py-3">Issue ID & Title</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Reports</th>
                  <th className="px-4 py-3 text-right">Users</th>
                  <th className="px-4 py-3">Releases</th>
                  <th className="px-4 py-3">First / Last Seen</th>
                  <th className="px-4 py-3 text-right">Priority</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.items.map((iss) => (
                  <tr key={iss.id} className="hover:bg-slate-50/80">
                    <td className="max-w-md px-4 py-3.5">
                      <Link
                        to={`/issues/${iss.id}`}
                        className="group block"
                      >
                        <div className="flex items-center gap-2">
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-slate-700">
                            {iss.id}
                          </span>
                          <span className="truncate font-medium text-slate-900 group-hover:text-indigo-600">
                            {iss.title}
                          </span>
                        </div>
                        <div className="mt-1 truncate font-mono text-[11px] text-slate-500">
                          {iss.rootException}
                          {iss.currentReports > 0 && (
                            <span className="ml-2 font-sans text-indigo-600">
                              · Current file: {formatNumber(iss.currentUniqueUsers)} users /{' '}
                              {formatNumber(iss.currentReports)} reports
                            </span>
                          )}
                        </div>
                      </Link>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3.5">
                      <StatusBadge status={iss.status} />
                    </td>
                    <td className="whitespace-nowrap px-4 py-3.5 text-right font-medium text-slate-900">
                      {formatNumber(iss.reportCount)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3.5 text-right font-medium text-slate-700">
                      {formatNumber(iss.uniqueUserCount)}
                    </td>
                    <td className="px-4 py-3.5">
                      <div className="flex max-w-[160px] flex-wrap gap-1">
                        {iss.releases.map((rel) => (
                          <span
                            key={rel}
                            className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-700"
                          >
                            {rel}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3.5 text-xs text-slate-500">
                      <div>First: {formatDateTime(iss.firstSeen)}</div>
                      <div className="mt-0.5">Last: {formatDateTime(iss.lastSeen)}</div>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3.5 text-right font-mono text-xs font-semibold text-slate-900">
                      {iss.priorityScore.toFixed(1)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600">
            <div>
              Showing page <span className="font-semibold text-slate-900">{data.page}</span> of{' '}
              <span className="font-semibold text-slate-900">{data.totalPages}</span> (
              {formatNumber(data.total)} issues)
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={data.page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                Prev
              </button>
              <button
                type="button"
                disabled={data.page >= data.totalPages}
                onClick={() => setPage((p) => Math.min(data.totalPages, p + 1))}
                className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40"
              >
                Next
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
