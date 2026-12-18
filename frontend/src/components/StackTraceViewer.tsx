import { useState } from 'react';
import { Check, Copy } from 'lucide-react';

const FRAMEWORK_PREFIXES = [
  'java.',
  'javax.',
  'sun.',
  'jdk.',
  'libcore.',
  'dalvik.',
  'kotlin.',
  'kotlinx.',
  'android.',
  'androidx.',
  'com.android.',
  'com.google.',
  'okhttp3.',
  'okio.',
  'retrofit2.',
  'com.squareup.',
  'org.apache.',
  'org.json.',
];

function classifyTraceLine(line: string): 'header' | 'cause' | 'app' | 'framework' | 'meta' {
  const trimmed = line.trim();
  if (trimmed.startsWith('Caused by:') || trimmed.startsWith('Suppressed:')) return 'cause';
  if (trimmed.startsWith('at ')) {
    const sym = trimmed.slice(3).split('(')[0] ?? '';
    const isFw = FRAMEWORK_PREFIXES.some((p) => sym.startsWith(p));
    return isFw ? 'framework' : 'app';
  }
  if (trimmed.startsWith('... ')) return 'meta';
  return 'header';
}

export function StackTraceViewer({
  trace,
  maxPreviewLines = 40,
}: {
  trace: string;
  maxPreviewLines?: number;
}) {
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const lines = trace.split(/\r?\n/);
  const shouldTruncate = !expanded && lines.length > maxPreviewLines;
  const visibleLines = shouldTruncate ? lines.slice(0, maxPreviewLines) : lines;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(trace);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard may be unavailable in restricted contexts
    }
  };

  return (
    <div className="overflow-hidden rounded-lg border border-slate-800 bg-slate-950 text-slate-100">
      <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900/70 px-3 py-2 text-xs text-slate-400">
        <div className="flex items-center gap-3">
          <span>{lines.length} lines</span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-amber-400" />
            App frames
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-slate-500" />
            Runtime / framework
          </span>
        </div>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1.5 rounded px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-white"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <div className="overflow-x-auto p-3 font-mono text-xs leading-5">
        {visibleLines.map((line, idx) => {
          const kind = classifyTraceLine(line);
          let colorClass = 'text-slate-300';
          if (kind === 'header') colorClass = 'text-rose-300 font-semibold';
          else if (kind === 'cause') colorClass = 'text-orange-300 font-semibold pt-1';
          else if (kind === 'app') colorClass = 'text-amber-200 font-medium bg-amber-500/10 rounded px-1 -mx-1';
          else if (kind === 'framework') colorClass = 'text-slate-400';
          else if (kind === 'meta') colorClass = 'text-slate-500 italic';

          return (
            <div key={idx} className={`whitespace-pre ${colorClass}`}>
              {line || ' '}
            </div>
          );
        })}
      </div>
      {lines.length > maxPreviewLines && (
        <div className="border-t border-slate-800 bg-slate-900/50 px-3 py-2">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="text-xs font-medium text-indigo-400 hover:text-indigo-300"
          >
            {expanded
              ? 'Collapse stack trace'
              : `Show all ${lines.length} lines (${lines.length - maxPreviewLines} hidden)`}
          </button>
        </div>
      )}
    </div>
  );
}
