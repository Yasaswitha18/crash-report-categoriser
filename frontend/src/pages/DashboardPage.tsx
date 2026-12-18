import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  FileUp,
  Layers,
  PauseCircle,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Users,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { api } from '../api/client';
import { EmptyState } from '../components/EmptyState';
import { StatusBadge } from '../components/StatusBadge';
import { DashboardData, IssueStatus } from '../types/api';
import { formatDateTime, formatNumber } from '../utils/format';

const STATUS_COLORS: Record<IssueStatus, string> = {
  new: '#10b981',
  ongoing: '#6366f1',
  back: '#f59e0b',
  quiet: '#94a3b8',
};

export function DashboardPage() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getDashboard();
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load dashboard.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20 text-sm text-slate-500">
        <RefreshCw className="mr-2 h-4 w-4 animate-spin" />
        Loading dashboard metrics...
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
        <div className="flex items-center gap-2 font-medium">
          <AlertCircle className="h-4 w-4" />
          Failed to load dashboard
        </div>
        <p className="mt-1">{error}</p>
        <button
          type="button"
          onClick={() => void load()}
          className="mt-3 rounded-md bg-rose-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-800"
        >
          Retry
        </button>
      </div>
    );
  }

  if (!data || data.totals.totalFilesImported === 0) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Dashboard</h1>
          <p className="mt-1 text-sm text-slate-500">
            Monitor categorized crash issues, weekly lifecycle shifts, and user impact.
          </p>
        </div>
        <EmptyState
          icon={FileUp}
          title="No crash reports imported yet"
          description="Upload one or more weekly .txt crash report files (or a .zip bundle) in chronological order to begin categorising issues."
          action={
            <Link
              to="/import"
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white shadow-sm hover:bg-indigo-700"
            >
              <FileUp className="h-4 w-4" />
              Import Weekly Reports
            </Link>
          }
        />
      </div>
    );
  }

  const { totals, topIssues, recentImports, reportsOverTime, statusDistribution } = data;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Dashboard</h1>
          <p className="mt-1 text-sm text-slate-500">
            Prioritised crash overview across {formatNumber(totals.totalFilesImported)} imported{' '}
            {totals.totalFilesImported === 1 ? 'file' : 'files'}.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
          <Link
            to="/import"
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white shadow-sm hover:bg-indigo-700"
          >
            <FileUp className="h-3.5 w-3.5" />
            Import Reports
          </Link>
        </div>
      </div>

      {/* Primary KPI Strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Total Issues</span>
            <Layers className="h-4 w-4 text-slate-400" />
          </div>
          <div className="mt-2 text-2xl font-semibold text-slate-900">
            {formatNumber(totals.totalIssues)}
          </div>
          <div className="mt-1 text-xs text-slate-500">Distinct root-cause clusters</div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Total Reports Processed</span>
            <CheckCircle2 className="h-4 w-4 text-slate-400" />
          </div>
          <div className="mt-2 text-2xl font-semibold text-slate-900">
            {formatNumber(totals.totalReports)}
          </div>
          <div className="mt-1 text-xs text-slate-500">Deduplicated valid events</div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Total Affected Users</span>
            <Users className="h-4 w-4 text-slate-400" />
          </div>
          <div className="mt-2 text-2xl font-semibold text-slate-900">
            {formatNumber(totals.totalAffectedUsers)}
          </div>
          <div className="mt-1 text-xs text-slate-500">Distinct identified users</div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="text-xs font-medium text-slate-500">Lifecycle Breakdown</div>
          <div className="mt-2 grid grid-cols-2 gap-2 text-xs">
            <div className="flex items-center justify-between rounded bg-emerald-50 px-2 py-1 text-emerald-800">
              <span className="inline-flex items-center gap-1 font-medium">
                <Sparkles className="h-3 w-3" /> New
              </span>
              <span className="font-semibold">{totals.newIssues}</span>
            </div>
            <div className="flex items-center justify-between rounded bg-indigo-50 px-2 py-1 text-indigo-800">
              <span className="inline-flex items-center gap-1 font-medium">
                <RefreshCw className="h-3 w-3" /> Ongoing
              </span>
              <span className="font-semibold">{totals.ongoingIssues}</span>
            </div>
            <div className="flex items-center justify-between rounded bg-amber-50 px-2 py-1 text-amber-800">
              <span className="inline-flex items-center gap-1 font-medium">
                <RotateCcw className="h-3 w-3" /> Back
              </span>
              <span className="font-semibold">{totals.backIssues}</span>
            </div>
            <div className="flex items-center justify-between rounded bg-slate-100 px-2 py-1 text-slate-700">
              <span className="inline-flex items-center gap-1 font-medium">
                <PauseCircle className="h-3 w-3" /> Quiet
              </span>
              <span className="font-semibold">{totals.quietIssues}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Analytics Row */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-2">
          <h2 className="text-sm font-semibold text-slate-900">Reports Processed Over Time</h2>
          <p className="text-xs text-slate-500">
            Valid added, duplicate, and invalid report counts across consecutive imports
          </p>
          <div className="mt-4 h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={reportsOverTime} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis
                  dataKey="filename"
                  tick={{ fontSize: 11, fill: '#64748b' }}
                  interval={0}
                  angle={reportsOverTime.length > 4 ? -15 : 0}
                />
                <YAxis tick={{ fontSize: 11, fill: '#64748b' }} />
                <Tooltip
                  contentStyle={{
                    borderRadius: 8,
                    borderColor: '#e2e8f0',
                    fontSize: 12,
                  }}
                />
                <Bar dataKey="addedCount" name="Added" fill="#4f46e5" radius={[4, 4, 0, 0]} />
                <Bar dataKey="duplicateCount" name="Duplicates" fill="#f59e0b" radius={[4, 4, 0, 0]} />
                <Bar dataKey="invalidCount" name="Invalid" fill="#ef4444" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-sm font-semibold text-slate-900">Issue Distribution by Status</h2>
          <p className="text-xs text-slate-500">Current lifecycle status of all known issues</p>
          <div className="mt-2 h-52 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={statusDistribution.filter((d) => d.count > 0)}
                  dataKey="count"
                  nameKey="status"
                  cx="50%"
                  cy="50%"
                  innerRadius={45}
                  outerRadius={75}
                  paddingAngle={3}
                >
                  {statusDistribution
                    .filter((d) => d.count > 0)
                    .map((entry) => (
                      <Cell key={entry.status} fill={STATUS_COLORS[entry.status]} />
                    ))}
                </Pie>
                <Tooltip formatter={(val: number, name: string) => [val, name.toUpperCase()]} />
              </PieChart>
            </ResponsiveContainer>
          </div>
          <div className="mt-2 grid grid-cols-2 gap-2 text-xs">
            {statusDistribution.map((s) => (
              <div key={s.status} className="flex items-center justify-between text-slate-600">
                <span className="inline-flex items-center gap-1.5 capitalize">
                  <span
                    className="h-2.5 w-2.5 rounded-full"
                    style={{ backgroundColor: STATUS_COLORS[s.status] }}
                  />
                  {s.status}
                </span>
                <span className="font-semibold text-slate-900">{s.count}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Priority Issues & Recent Imports */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white shadow-sm lg:col-span-2">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Top Issues by Priority</h2>
              <p className="text-xs text-slate-500">
                Ranked by current-week user impact, crash severity, and report volume
              </p>
            </div>
            <Link
              to="/issues"
              className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-700"
            >
              View all <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs font-medium text-slate-500">
                <tr>
                  <th className="px-4 py-2.5">Issue</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">Current Users</th>
                  <th className="px-4 py-2.5 text-right">Total Reports</th>
                  <th className="px-4 py-2.5 text-right">Priority</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {topIssues.map((iss) => (
                  <tr key={iss.id} className="hover:bg-slate-50/80">
                    <td className="max-w-xs px-4 py-3">
                      <Link
                        to={`/issues/${iss.id}`}
                        className="block font-medium text-slate-900 hover:text-indigo-600"
                      >
                        <span className="mr-1.5 font-mono text-xs text-slate-500">{iss.id}</span>
                        <span className="line-clamp-1">{iss.title}</span>
                      </Link>
                      <div className="mt-0.5 text-xs text-slate-500">
                        Releases: {iss.releases.join(', ')}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3">
                      <StatusBadge status={iss.status} />
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right font-medium text-slate-700">
                      {formatNumber(iss.currentUniqueUsers)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right text-slate-600">
                      {formatNumber(iss.reportCount)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right font-mono text-xs font-semibold text-slate-900">
                      {iss.priorityScore.toFixed(1)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
            <h2 className="text-sm font-semibold text-slate-900">Recent Imports</h2>
            <Link
              to="/imports"
              className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-700"
            >
              History <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
          <div className="divide-y divide-slate-100">
            {recentImports.map((imp) => (
              <div key={imp.fileId} className="px-5 py-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-sm font-medium text-slate-900">
                    #{imp.importOrder} {imp.filename}
                  </span>
                  <span className="shrink-0 font-mono text-xs text-slate-500">
                    {imp.durationMs}ms
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap gap-3 text-xs text-slate-500">
                  <span className="text-emerald-700">+{formatNumber(imp.addedCount)} added</span>
                  <span>{formatNumber(imp.duplicateCount)} dup</span>
                  <span>{formatNumber(imp.invalidCount)} invalid</span>
                </div>
                <div className="mt-1 text-[11px] text-slate-400">
                  {formatDateTime(imp.importedAt)}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
