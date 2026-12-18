import { Fragment, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { api } from '../api/client';
import { StackTraceViewer } from '../components/StackTraceViewer';
import { StatusBadge } from '../components/StatusBadge';
import { IssueDetail, PaginatedResponse, ReportListItem } from '../types/api';
import { formatDateTime, formatNumber } from '../utils/format';

export function IssueDetailPage() {
  const { id } = useParams<{ id: string }>();
  const [issue, setIssue] = useState<IssueDetail | null>(null);
  const [loadingIssue, setLoadingIssue] = useState(true);
  const [issueError, setIssueError] = useState<string | null>(null);

  const [reports, setReports] = useState<PaginatedResponse<ReportListItem> | null>(null);
  const [loadingReports, setLoadingReports] = useState(true);
  const [page, setPage] = useState(1);
  const [releaseFilter, setReleaseFilter] = useState('all');
  const [crashedFilter, setCrashedFilter] = useState<'all' | 'yes' | 'no'>('all');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [expandedReportId, setExpandedReportId] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 220);
    return () => clearTimeout(t);
  }, [search]);

  useEffect(() => {
    if (!id) return;
    let active = true;
    const loadIssue = async () => {
      setLoadingIssue(true);
      setIssueError(null);
      try {
        const res = await api.getIssue(id);
        if (active) setIssue(res);
      } catch (err) {
        if (active) setIssueError(err instanceof Error ? err.message : 'Failed to load issue.');
      } finally {
        if (active) setLoadingIssue(false);
      }
    };
    void loadIssue();
    return () => {
      active = false;
    };
  }, [id]);

  useEffect(() => {
    if (!id) return;
    let active = true;
    const loadReports = async () => {
      setLoadingReports(true);
      try {
        const res = await api.getIssueReports(id, {
          page,
          pageSize: 15,
          release: releaseFilter,
          crashed: crashedFilter,
          search: debouncedSearch,
        });
        if (active) setReports(res);
      } catch {
        if (active) setReports(null);
      } finally {
        if (active) setLoadingReports(false);
      }
    };
    void loadReports();
    return () => {
      active = false;
    };
  }, [id, page, releaseFilter, crashedFilter, debouncedSearch]);

  if (loadingIssue) {
    return (
      <div className="flex items-center justify-center py-20 text-sm text-slate-500">
        <RefreshCw className="mr-2 h-4 w-4 animate-spin" />
        Loading issue details...
      </div>
    );
  }

  if (issueError || !issue) {
    return (
      <div className="space-y-4">
        <Link
          to="/issues"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-600 hover:text-indigo-700"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Issues
        </Link>
        <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
          <AlertCircle className="h-4 w-4" />
          <span>{issueError ?? 'Issue not found.'}</span>
        </div>
      </div>
    );
  }

  const caughtCount = issue.reportCount - issue.crashCount;

  return (
    <div className="space-y-6">
      <div>
        <Link
          to="/issues"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-600 hover:text-indigo-700"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Issues
        </Link>

        <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="rounded-md bg-slate-900 px-2 py-0.5 font-mono text-xs font-semibold text-white">
                {issue.id}
              </span>
              <StatusBadge status={issue.status} />
              <span className="rounded-md bg-indigo-50 px-2 py-0.5 font-mono text-xs font-medium text-indigo-700">
                Priority: {issue.priorityScore.toFixed(1)}
              </span>
            </div>
            <h1 className="mt-2 break-words text-xl font-semibold tracking-tight text-slate-900">
              {issue.title}
            </h1>
            <p className="mt-1 font-mono text-xs text-slate-500">
              Primary: {issue.primaryException} · Root Cause: {issue.rootException}
            </p>
          </div>
        </div>
      </div>

      {/* Summary Stats */}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
        <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm">
          <div className="text-xs text-slate-500">Total Reports</div>
          <div className="mt-1 text-xl font-semibold text-slate-900">
            {formatNumber(issue.reportCount)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm">
          <div className="text-xs text-slate-500">Unique Users</div>
          <div className="mt-1 text-xl font-semibold text-slate-900">
            {formatNumber(issue.uniqueUserCount)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm">
          <div className="text-xs text-slate-500">Fatal Crashes</div>
          <div className="mt-1 text-xl font-semibold text-rose-700">
            {formatNumber(issue.crashCount)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm">
          <div className="text-xs text-slate-500">Caught Errors</div>
          <div className="mt-1 text-xl font-semibold text-amber-700">
            {formatNumber(caughtCount)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm">
          <div className="text-xs text-slate-500">First Seen</div>
          <div className="mt-1 text-xs font-medium text-slate-900">
            {formatDateTime(issue.firstSeen)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm">
          <div className="text-xs text-slate-500">Last Seen</div>
          <div className="mt-1 text-xs font-medium text-slate-900">
            {formatDateTime(issue.lastSeen)}
          </div>
        </div>
      </div>

      {/* Releases & Weekly File Presence */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-sm font-semibold text-slate-900">Affected Releases</h2>
          <div className="mt-3 overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-xs">
              <thead className="bg-slate-50 text-left font-medium text-slate-500">
                <tr>
                  <th className="px-3 py-2">Release</th>
                  <th className="px-3 py-2 text-right">Reports</th>
                  <th className="px-3 py-2">First Seen</th>
                  <th className="px-3 py-2">Last Seen</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {issue.releaseDetails.map((r) => (
                  <tr key={r.release}>
                    <td className="px-3 py-2 font-mono font-semibold text-slate-900">
                      {r.release}
                    </td>
                    <td className="px-3 py-2 text-right text-slate-700">
                      {formatNumber(r.reportCount)}
                    </td>
                    <td className="px-3 py-2 text-slate-500">{formatDateTime(r.firstSeen)}</td>
                    <td className="px-3 py-2 text-slate-500">{formatDateTime(r.lastSeen)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-sm font-semibold text-slate-900">Presence Across Imported Files</h2>
          <div className="mt-3 overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-xs">
              <thead className="bg-slate-50 text-left font-medium text-slate-500">
                <tr>
                  <th className="px-3 py-2">File</th>
                  <th className="px-3 py-2 text-right">Reports</th>
                  <th className="px-3 py-2 text-right">Users</th>
                  <th className="px-3 py-2 text-right">Crashes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {issue.filePresenceHistory.map((fp) => (
                  <tr key={fp.fileId}>
                    <td className="px-3 py-2 font-medium text-slate-900">
                      #{fp.importOrder} · {fp.filename}
                    </td>
                    <td className="px-3 py-2 text-right text-slate-700">
                      {formatNumber(fp.reportCount)}
                    </td>
                    <td className="px-3 py-2 text-right text-slate-700">
                      {formatNumber(fp.uniqueUserCount)}
                    </td>
                    <td className="px-3 py-2 text-right text-slate-700">
                      {formatNumber(fp.crashCount)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Example Stack Trace */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900">
            Example Stack Trace{' '}
            <span className="ml-1 font-mono text-xs font-normal text-slate-500">
              (from {issue.exampleReportId})
            </span>
          </h2>
        </div>
        <StackTraceViewer trace={issue.exampleStackTrace} />
      </div>

      {/* Associated Reports Table */}
      <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-col gap-3 border-b border-slate-200 p-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Associated Reports</h2>
            <p className="text-xs text-slate-500">
              Individual crash and caught-error events grouped under {issue.id}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search report ID, device, user..."
                className="rounded-lg border border-slate-300 bg-white py-1.5 pl-8 pr-3 text-xs focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <select
              value={releaseFilter}
              onChange={(e) => {
                setReleaseFilter(e.target.value);
                setPage(1);
              }}
              aria-label="Filter by release"
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700"
            >
              <option value="all">All releases</option>
              {issue.releases.map((rel) => (
                <option key={rel} value={rel}>
                  Release {rel}
                </option>
              ))}
            </select>

            <select
              value={crashedFilter}
              onChange={(e) => {
                setCrashedFilter(e.target.value as 'all' | 'yes' | 'no');
                setPage(1);
              }}
              aria-label="Filter by crash severity"
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700"
            >
              <option value="all">Crashed & Caught</option>
              <option value="yes">Fatal Crashes only</option>
              <option value="no">Caught Errors only</option>
            </select>
          </div>
        </div>

        {loadingReports ? (
          <div className="flex items-center justify-center py-10 text-xs text-slate-500">
            <RefreshCw className="mr-2 h-3.5 w-3.5 animate-spin" />
            Loading reports...
          </div>
        ) : !reports || reports.items.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-500">
            No reports match the current filters.
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-xs">
                <thead className="bg-slate-50 text-left font-medium text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5">Report ID</th>
                    <th className="px-4 py-2.5">Timestamp</th>
                    <th className="px-4 py-2.5">Release</th>
                    <th className="px-4 py-2.5">Device</th>
                    <th className="px-4 py-2.5">User</th>
                    <th className="px-4 py-2.5">Type</th>
                    <th className="px-4 py-2.5">Match</th>
                    <th className="px-4 py-2.5 text-right">Trace</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {reports.items.map((rep) => {
                    const isOpen = expandedReportId === rep.reportId;
                    return (
                      <Fragment key={rep.reportId}>
                        <tr className="hover:bg-slate-50/80">
                          <td className="whitespace-nowrap px-4 py-3 font-mono font-semibold text-slate-900">
                            {rep.reportId}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-slate-600">
                            {formatDateTime(rep.reportedAt)}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3">
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-slate-700">
                              {rep.release}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-slate-700">{rep.device}</td>
                          <td className="whitespace-nowrap px-4 py-3 font-mono text-slate-600">
                            {rep.userId ?? <span className="italic text-slate-400">anonymous</span>}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3">
                            {rep.crashed ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-700">
                                <ShieldAlert className="h-3 w-3" />
                                Crashed
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                                <ShieldCheck className="h-3 w-3" />
                                Caught
                              </span>
                            )}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 font-mono text-[11px] text-slate-500">
                            {rep.matchMethod} ({Math.round(rep.matchConfidence * 100)}%)
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-right">
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedReportId(isOpen ? null : rep.reportId)
                              }
                              className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                            >
                              {isOpen ? (
                                <>
                                  Hide <ChevronUp className="h-3 w-3" />
                                </>
                              ) : (
                                <>
                                  Inspect <ChevronDown className="h-3 w-3" />
                                </>
                              )}
                            </button>
                          </td>
                        </tr>
                        {isOpen && (
                          <tr className="bg-slate-50/60">
                            <td colSpan={8} className="px-4 py-3">
                              <div className="mb-2 text-[11px] text-slate-500">
                                Imported from <span className="font-semibold">{rep.filename}</span>
                              </div>
                              <StackTraceViewer trace={rep.stackTrace} maxPreviewLines={30} />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600">
              <div>
                Page <span className="font-semibold text-slate-900">{reports.page}</span> of{' '}
                <span className="font-semibold text-slate-900">{reports.totalPages}</span> (
                {formatNumber(reports.total)} matching reports)
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={reports.page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  Prev
                </button>
                <button
                  type="button"
                  disabled={reports.page >= reports.totalPages}
                  onClick={() => setPage((p) => Math.min(reports.totalPages, p + 1))}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                >
                  Next
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
