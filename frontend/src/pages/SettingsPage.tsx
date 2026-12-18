import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  Loader2,
  Trash2,
} from 'lucide-react';
import { api } from '../api/client';
import { DashboardData, HealthData } from '../types/api';
import { formatNumber } from '../utils/format';

export function SettingsPage() {
  const [health, setHealth] = useState<HealthData | null>(null);
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadInfo = async () => {
    try {
      const [h, d] = await Promise.all([api.getHealth(), api.getDashboard()]);
      setHealth(h);
      setDashboard(d);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach backend server.');
    }
  };

  useEffect(() => {
    void loadInfo();
  }, []);

  const handleReset = async () => {
    setResetting(true);
    setError(null);
    setStatusMessage(null);
    try {
      const res = await api.resetState();
      setStatusMessage(res.message);
      setConfirmOpen(false);
      await loadInfo();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reset failed.');
    } finally {
      setResetting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Settings</h1>
        <p className="mt-1 text-sm text-slate-500">
          Inspect database status and manage stored categorisation state.
        </p>
      </div>

      {statusMessage && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{statusMessage}</span>
        </div>
      )}

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* System Status */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          <Database className="h-4 w-4 text-indigo-600" />
          Storage & Runtime Status
        </div>
        <div className="mt-4 grid grid-cols-1 gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-lg bg-slate-50 p-3">
            <div className="text-xs text-slate-500">Backend & SQLite</div>
            <div className="mt-1 font-semibold text-emerald-700">
              {health ? `${health.status} (${health.database})` : 'Checking...'}
            </div>
          </div>
          <div className="rounded-lg bg-slate-50 p-3">
            <div className="text-xs text-slate-500">Upload Limit</div>
            <div className="mt-1 font-semibold text-slate-900">
              {health ? `${health.maxUploadMb} MB` : '—'}
            </div>
          </div>
          <div className="rounded-lg bg-slate-50 p-3">
            <div className="text-xs text-slate-500">Stored Issues</div>
            <div className="mt-1 font-semibold text-slate-900">
              {dashboard ? formatNumber(dashboard.totals.totalIssues) : '—'}
            </div>
          </div>
          <div className="rounded-lg bg-slate-50 p-3">
            <div className="text-xs text-slate-500">Stored Reports</div>
            <div className="mt-1 font-semibold text-slate-900">
              {dashboard ? formatNumber(dashboard.totals.totalReports) : '—'}
            </div>
          </div>
        </div>
      </div>

      {/* Reset Application State */}
      <div className="rounded-xl border border-rose-200 bg-white p-5 shadow-sm">
        <h2 className="text-sm font-semibold text-rose-900">Reset Application State</h2>
        <p className="mt-1 text-sm text-slate-600">
          Clearing application state permanently removes all persisted data from SQLite so you can
          import a fresh dataset or re-run a chronological weekly demonstration from scratch.
        </p>
        <ul className="mt-3 list-disc space-y-1 pl-5 text-xs text-slate-600">
          <li>All categorised issues and their generated stable IDs (`ISS-XXXX`)</li>
          <li>All stored crash reports, stack traces, and per-release aggregations</li>
          <li>All learned historical fingerprints and similarity aliases</li>
          <li>All processed report ID duplicate-detection records</li>
          <li>All imported file history and lifecycle presence records</li>
        </ul>

        <div className="mt-5">
          <button
            type="button"
            onClick={() => setConfirmOpen(true)}
            className="inline-flex items-center gap-2 rounded-lg bg-rose-600 px-4 py-2 text-xs font-medium text-white shadow-sm hover:bg-rose-700"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Reset All Data
          </button>
        </div>
      </div>

      {/* Confirmation Modal */}
      {confirmOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="reset-dialog-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
        >
          <div className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl">
            <div className="flex items-center gap-2.5 text-rose-700">
              <AlertTriangle className="h-5 w-5" />
              <h3 id="reset-dialog-title" className="text-base font-semibold text-slate-900">
                Confirm Complete Reset
              </h3>
            </div>
            <p className="mt-2 text-sm text-slate-600">
              This will permanently delete{' '}
              <span className="font-semibold text-slate-900">
                {dashboard ? formatNumber(dashboard.totals.totalIssues) : 0} issues
              </span>{' '}
              and{' '}
              <span className="font-semibold text-slate-900">
                {dashboard ? formatNumber(dashboard.totals.totalReports) : 0} reports
              </span>{' '}
              along with all duplicate-detection IDs, fingerprints, and file import history. This
              action cannot be undone.
            </p>
            <div className="mt-5 flex justify-end gap-2.5">
              <button
                type="button"
                disabled={resetting}
                onClick={() => setConfirmOpen(false)}
                className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={resetting}
                onClick={() => void handleReset()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-rose-700 disabled:opacity-50"
              >
                {resetting ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Resetting...
                  </>
                ) : (
                  'Yes, Delete Everything'
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
