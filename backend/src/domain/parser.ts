import readline from 'node:readline';
import { Readable } from 'node:stream';
import { ParseRecord } from './types.js';

export interface ParserOptions {
  /** Capture `issue_id:` line ONLY for offline labelled-sample evaluation. */
  captureLabelledIssueId?: boolean;
  /** Safety cap per report block to prevent unbounded memory on malformed streams. */
  maxLinesPerReport?: number;
}

const HEADER_REGEX = /^===\s*report\s+([^\s=]+)\s*===$/i;
const REPORT_BOUNDARY_REGEX = /^===\s*(?:report\b.*|.*===|$)/i;
const METADATA_FIELD_REGEX = /^([a-zA-Z_][a-zA-Z0-9_]*):\s*(.*)$/;
const ISO_TIMESTAMP_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))$/;
const STACK_FRAME_REGEX =
  /^\s*(?:at\s+\S+|File\s+"[^"]+",\s+line\s+\d+|#\d+\s+(?:pc|0x)\S*|Caused by:\s+\S+)/;
const HTML_PAYLOAD_REGEX = /^\s*<(?:!doctype|html|head|body|title|h1|p|div)\b/i;

const KNOWN_METADATA_KEYS = new Set([
  'time',
  'release',
  'user',
  'device',
  'crashed',
  'issue_id',
]);

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * Validates strict ISO-8601 date-time with timezone and real calendar bounds.
 * Rejects strings like "yesterday" or "2026-13-45T99:00:00Z".
 */
export function parseValidIsoTimestamp(raw: string): string | null {
  const trimmed = raw.trim();
  const match = ISO_TIMESTAMP_REGEX.exec(trimmed);
  if (!match) {
    return null;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);

  if (month < 1 || month > 12) return null;
  if (day < 1 || day > daysInMonth(year, month)) return null;
  if (hour < 0 || hour > 23) return null;
  if (minute < 0 || minute > 59) return null;
  if (second < 0 || second > 59) return null;

  if (match[9] && match[10] && match[11]) {
    const offHour = Number(match[10]);
    const offMin = Number(match[11]);
    if (offHour > 23 || offMin > 59) return null;
  }

  const parsedMs = Date.parse(trimmed);
  if (Number.isNaN(parsedMs)) {
    return null;
  }
  return new Date(parsedMs).toISOString();
}

function extractExceptionDetails(traceLines: string[]): {
  exceptionType: string;
  rootExceptionType: string;
  errorMessage: string;
} {
  const firstLine = (traceLines[0] ?? '').trim();
  let primaryExc = 'UnknownException';
  const primaryMsgParts: string[] = [];

  if (firstLine) {
    const colonIdx = firstLine.indexOf(':');
    if (colonIdx > 0) {
      const candidateType = firstLine.slice(0, colonIdx).trim();
      if (/^[a-zA-Z_$][\w.$]*$/.test(candidateType)) {
        primaryExc = candidateType;
        const firstMsg = firstLine.slice(colonIdx + 1).trim();
        if (firstMsg) primaryMsgParts.push(firstMsg);
      } else {
        primaryMsgParts.push(firstLine);
      }
    } else if (/^[a-zA-Z_$][\w.$]*$/.test(firstLine)) {
      primaryExc = firstLine;
    } else {
      primaryMsgParts.push(firstLine);
    }
  }

  // Collect continuation lines of the primary message before the first stack frame / Caused by
  for (let i = 1; i < traceLines.length; i++) {
    const line = traceLines[i] ?? '';
    const trimmed = line.trim();
    if (
      STACK_FRAME_REGEX.test(line) ||
      trimmed.startsWith('Suppressed:') ||
      trimmed.startsWith('... ')
    ) {
      break;
    }
    if (trimmed) {
      primaryMsgParts.push(trimmed);
    }
  }

  let rootExc = primaryExc;
  for (const line of traceLines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('Caused by:')) {
      const rest = trimmed.slice('Caused by:'.length).trim();
      const colonIdx = rest.indexOf(':');
      const causeType = (colonIdx > 0 ? rest.slice(0, colonIdx) : rest).trim();
      if (causeType && /^[a-zA-Z_$][\w.$]*$/.test(causeType)) {
        rootExc = causeType;
      }
    }
  }

  return {
    exceptionType: primaryExc,
    rootExceptionType: rootExc,
    errorMessage: primaryMsgParts.join('\n'),
  };
}

/**
 * Parses a single buffered report block into a validated ParseRecord.
 */
export function parseReportBlock(
  lines: string[],
  startLineNumber: number,
  options: ParserOptions = {},
): ParseRecord {
  const reasons: string[] = [];
  const headerLine = (lines[0] ?? '').trim();
  const headerMatch = HEADER_REGEX.exec(headerLine);
  const reportId = headerMatch?.[1]?.trim() || null;

  if (!reportId) {
    reasons.push('invalid_or_missing_header');
  }

  const fields = new Map<string, string>();
  const traceLines: string[] = [];
  let inTrace = false;
  let seenAnyField = false;

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();

    if (!inTrace) {
      if (trimmed === '') {
        if (seenAnyField) {
          inTrace = true;
        }
        continue;
      }

      const fieldMatch = METADATA_FIELD_REGEX.exec(line);
      if (fieldMatch && !line.startsWith(' ') && !line.startsWith('\t')) {
        const key = (fieldMatch[1] ?? '').toLowerCase();
        const val = (fieldMatch[2] ?? '').trim();
        if (KNOWN_METADATA_KEYS.has(key)) {
          seenAnyField = true;
          if (!fields.has(key)) {
            fields.set(key, val);
          }
          continue;
        }
      }

      inTrace = true;
      traceLines.push(line);
    } else {
      if (trimmed !== '' || traceLines.length > 0) {
        traceLines.push(line);
      }
    }
  }

  while (traceLines.length > 0 && (traceLines[traceLines.length - 1] ?? '').trim() === '') {
    traceLines.pop();
  }

  const rawTime = fields.get('time') ?? '';
  const reportedAt = rawTime ? parseValidIsoTimestamp(rawTime) : null;
  if (!rawTime) {
    reasons.push('missing_time');
  } else if (!reportedAt) {
    reasons.push('invalid_time');
  }

  const release = fields.get('release') ?? '';
  if (!release) {
    reasons.push('missing_release');
  }

  const device = fields.get('device') ?? '';
  if (!device) {
    reasons.push('missing_device');
  }

  const rawCrashed = (fields.get('crashed') ?? '').toLowerCase();
  let crashed: boolean | null = null;
  if (!rawCrashed) {
    reasons.push('missing_crashed');
  } else if (rawCrashed === 'yes') {
    crashed = true;
  } else if (rawCrashed === 'no') {
    crashed = false;
  } else {
    reasons.push('invalid_crashed');
  }

  if (traceLines.length === 0) {
    reasons.push('missing_stack_trace');
  } else {
    const firstTrace = traceLines[0] ?? '';
    if (HTML_PAYLOAD_REGEX.test(firstTrace)) {
      reasons.push('invalid_stack_trace_html');
    } else {
      const hasFrame = traceLines.some((l) => /^\s*(?:at\s+\S+|File\s+"[^"]+",\s+line\s+\d+|#\d+\s+(?:pc|0x)\S*)/.test(l));
      if (!hasFrame) {
        reasons.push('invalid_stack_trace_no_frames');
      }
    }
  }

  if (reasons.length > 0 || !reportId || !reportedAt || crashed === null) {
    return {
      valid: false,
      lineNumber: startLineNumber,
      reportId,
      reasons,
    };
  }

  const stackTrace = traceLines.join('\n');
  const { exceptionType, rootExceptionType, errorMessage } = extractExceptionDetails(traceLines);
  const userRaw = fields.get('user');
  const userId = userRaw && userRaw.length > 0 ? userRaw : null;

  const report = {
    reportId,
    reportedAt,
    rawTime,
    release,
    userId,
    device,
    crashed,
    exceptionType,
    rootExceptionType,
    errorMessage,
    stackTrace,
    ...(options.captureLabelledIssueId && fields.get('issue_id')
      ? { labelledIssueId: fields.get('issue_id') }
      : {}),
  };

  return {
    valid: true,
    lineNumber: startLineNumber,
    report,
  };
}

/**
 * Streams and parses crash reports incrementally from any UTF-8 Readable stream.
 * Holds only a single report block in memory at any moment.
 */
export async function* streamParseReports(
  stream: Readable,
  options: ParserOptions = {},
): AsyncGenerator<ParseRecord, void, unknown> {
  const maxLinesPerReport = options.maxLinesPerReport ?? 5000;
  const rl = readline.createInterface({
    input: stream,
    crlfDelay: Infinity,
  });

  let currentLines: string[] = [];
  let currentStartLine = 1;
  let lineNumber = 0;
  let preambleLines: string[] = [];
  let preambleStart = 1;

  try {
    for await (const rawLine of rl) {
      lineNumber += 1;
      const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;

      if (REPORT_BOUNDARY_REGEX.test(line.trimStart())) {
        if (currentLines.length > 0) {
          yield parseReportBlock(currentLines, currentStartLine, options);
          currentLines = [];
        } else if (preambleLines.length > 0) {
          yield parseReportBlock(preambleLines, preambleStart, options);
          preambleLines = [];
        }
        currentStartLine = lineNumber;
        currentLines = [line];
      } else if (currentLines.length > 0) {
        if (currentLines.length < maxLinesPerReport) {
          currentLines.push(line);
        }
      } else if (line.trim() !== '') {
        if (preambleLines.length === 0) {
          preambleStart = lineNumber;
        }
        if (preambleLines.length < maxLinesPerReport) {
          preambleLines.push(line);
        }
      }
    }

    if (currentLines.length > 0) {
      yield parseReportBlock(currentLines, currentStartLine, options);
    } else if (preambleLines.length > 0) {
      yield parseReportBlock(preambleLines, preambleStart, options);
    }
  } finally {
    rl.close();
  }
}
