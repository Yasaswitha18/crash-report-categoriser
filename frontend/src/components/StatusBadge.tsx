import { IssueStatus } from '../types/api';

const STATUS_STYLES: Record<IssueStatus, { label: string; classes: string; dot: string }> = {
  new: {
    label: 'NEW',
    classes: 'bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-600/20',
    dot: 'bg-emerald-500',
  },
  ongoing: {
    label: 'ONGOING',
    classes: 'bg-indigo-50 text-indigo-700 ring-1 ring-inset ring-indigo-600/20',
    dot: 'bg-indigo-500',
  },
  back: {
    label: 'BACK',
    classes: 'bg-amber-50 text-amber-800 ring-1 ring-inset ring-amber-600/20',
    dot: 'bg-amber-500',
  },
  quiet: {
    label: 'QUIET',
    classes: 'bg-slate-100 text-slate-600 ring-1 ring-inset ring-slate-500/20',
    dot: 'bg-slate-400',
  },
};

export function StatusBadge({ status }: { status: IssueStatus }) {
  const cfg = STATUS_STYLES[status];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold tracking-wide ${cfg.classes}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${cfg.dot}`} />
      {cfg.label}
    </span>
  );
}
