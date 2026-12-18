import { describe, it, expect } from 'vitest';
import { Readable } from 'node:stream';
import fs from 'node:fs';
import path from 'node:path';
import { parseReportBlock, parseValidIsoTimestamp, streamParseReports } from '../src/domain/parser.js';

function streamFromText(text: string): Readable {
  return Readable.from([text]);
}

async function collectStream(text: string, opts = {}) {
  const results = [];
  for await (const rec of streamParseReports(streamFromText(text), opts)) {
    results.push(rec);
  }
  return results;
}

describe('parseValidIsoTimestamp', () => {
  it('accepts valid UTC and offset ISO timestamps', () => {
    expect(parseValidIsoTimestamp('2026-11-02T09:23:00Z')).toBe('2026-11-02T09:23:00.000Z');
    expect(parseValidIsoTimestamp('2026-11-02T09:23:00.123+05:30')).toBe('2026-11-02T03:53:00.123Z');
  });

  it('rejects non-ISO or impossible calendar dates', () => {
    expect(parseValidIsoTimestamp('yesterday')).toBeNull();
    expect(parseValidIsoTimestamp('2026-13-45T99:00:00Z')).toBeNull();
    expect(parseValidIsoTimestamp('2026-02-30T10:00:00Z')).toBeNull();
    expect(parseValidIsoTimestamp('2026-11-26T03:11:')).toBeNull();
  });
});

describe('streamParseReports', () => {
  it('parses a complete valid report with optional user', async () => {
    const raw = `=== report r_166d8905 ===
time: 2026-11-02T09:23:00Z
release: 4.1.0
user: u_93961
device: Pixel 8 (Android 15)
crashed: yes

java.lang.IllegalArgumentException: Cannot round NaN value.
\tat kotlin.math.MathKt__MathJVMKt.roundToInt(MathJVM.kt:1166)
\tat com.driftwood.journal.insights.MoodChart.drawAverage(MoodChart.kt:102)
`;
    const records = await collectStream(raw);
    expect(records).toHaveLength(1);
    const rec = records[0]!;
    expect(rec.valid).toBe(true);
    if (rec.valid) {
      expect(rec.report.reportId).toBe('r_166d8905');
      expect(rec.report.reportedAt).toBe('2026-11-02T09:23:00.000Z');
      expect(rec.report.release).toBe('4.1.0');
      expect(rec.report.userId).toBe('u_93961');
      expect(rec.report.device).toBe('Pixel 8 (Android 15)');
      expect(rec.report.crashed).toBe(true);
      expect(rec.report.exceptionType).toBe('java.lang.IllegalArgumentException');
      expect(rec.report.rootExceptionType).toBe('java.lang.IllegalArgumentException');
      expect(rec.report.errorMessage).toBe('Cannot round NaN value.');
    }
  });

  it('allows missing user ID without marking report invalid', async () => {
    const raw = `=== report r_nouser ===
time: 2026-11-02T09:23:00Z
release: 4.1.0
device: Pixel 8 (Android 15)
crashed: no

java.io.IOException: network timeout
\tat com.example.Net.fetch(Net.kt:15)
`;
    const records = await collectStream(raw);
    expect(records).toHaveLength(1);
    expect(records[0]!.valid).toBe(true);
    if (records[0]!.valid) {
      expect(records[0]!.report.userId).toBeNull();
      expect(records[0]!.report.crashed).toBe(false);
    }
  });

  it('rejects missing or malformed required fields individually', async () => {
    const cases: Array<[string, string]> = [
      [
        'missing report ID',
        `=== report  ===\ntime: 2026-11-02T09:23:00Z\nrelease: 1.0\ndevice: Pixel\ncrashed: yes\n\njava.lang.Error\n\tat A.b(A.java:1)\n`,
      ],
      [
        'missing timestamp',
        `=== report r_1 ===\nrelease: 1.0\ndevice: Pixel\ncrashed: yes\n\njava.lang.Error\n\tat A.b(A.java:1)\n`,
      ],
      [
        'invalid calendar timestamp',
        `=== report r_2 ===\ntime: 2026-13-45T99:00:00Z\nrelease: 1.0\ndevice: Pixel\ncrashed: yes\n\njava.lang.Error\n\tat A.b(A.java:1)\n`,
      ],
      [
        'missing release',
        `=== report r_3 ===\ntime: 2026-11-02T09:23:00Z\ndevice: Pixel\ncrashed: yes\n\njava.lang.Error\n\tat A.b(A.java:1)\n`,
      ],
      [
        'missing device',
        `=== report r_4 ===\ntime: 2026-11-02T09:23:00Z\nrelease: 1.0\ncrashed: yes\n\njava.lang.Error\n\tat A.b(A.java:1)\n`,
      ],
      [
        'missing crashed',
        `=== report r_5 ===\ntime: 2026-11-02T09:23:00Z\nrelease: 1.0\ndevice: Pixel\n\njava.lang.Error\n\tat A.b(A.java:1)\n`,
      ],
      [
        'missing stack trace',
        `=== report r_6 ===\ntime: 2026-11-02T09:23:00Z\nrelease: 1.0\ndevice: Pixel\ncrashed: yes\n\n`,
      ],
      [
        'HTML gateway payload instead of stack trace',
        `=== report r_7 ===\ntime: 2026-11-02T09:23:00Z\nrelease: 1.0\ndevice: Pixel\ncrashed: yes\n\n<html><body><h1>502 Bad Gateway</h1></body></html>\n`,
      ],
      [
        'malformed header',
        `=== r_8 ===\ntime: 2026-11-02T09:23:00Z\nrelease: 1.0\ndevice: Pixel\ncrashed: yes\n\njava.lang.Error\n\tat A.b(A.java:1)\n`,
      ],
    ];

    for (const [label, payload] of cases) {
      const records = await collectStream(payload);
      expect(records, label).toHaveLength(1);
      expect(records[0]!.valid, label).toBe(false);
    }
  });

  it('handles unexpected whitespace, CRLF, multi-line messages, and malformed blocks followed by valid reports', async () => {
    const raw = `

   === report   r_bad ===
time: 2

=== report r_good1 ===
  
time:   2026-11-02T01:00:00Z  
release:   4.2.0
device:   Moto G54 (Android 14)
crashed:   NO
com.example.ApiException: HTTP 500
{"error":"internal","request_id":"abc"}
\tat com.example.Api.call(Api.kt:12)
Caused by: java.net.SocketTimeoutException: timeout
\tat okio.Timeout.throwIfReached(Timeout.kt:50)


=== report r_good2 ===
time: 2026-11-02T02:00:00Z
release: 4.2.0
user: u_2
device: Pixel 7
crashed: yes

java.lang.NullPointerException
\tat com.example.Main.run(Main.kt:9)
`;
    const records = await collectStream(raw.replace(/\n/g, '\r\n'));
    expect(records).toHaveLength(3);
    expect(records[0]!.valid).toBe(false);
    expect(records[1]!.valid).toBe(true);
    expect(records[2]!.valid).toBe(true);
    if (records[1]!.valid) {
      expect(records[1]!.report.exceptionType).toBe('com.example.ApiException');
      expect(records[1]!.report.rootExceptionType).toBe('java.net.SocketTimeoutException');
      expect(records[1]!.report.errorMessage).toContain('HTTP 500');
      expect(records[1]!.report.errorMessage).toContain('request_id');
    }
  });

  it('handles empty files cleanly', async () => {
    expect(await collectStream('')).toEqual([]);
    expect(await collectStream('   \n\n\t\n')).toEqual([]);
  });

  it('captures issue_id only when captureLabelledIssueId is enabled', () => {
    const lines = [
      '=== report r_lbl ===',
      'time: 2026-11-02T00:00:00Z',
      'release: 4.1.0',
      'device: Pixel 8',
      'crashed: yes',
      'issue_id: issue-08',
      '',
      'java.io.FileNotFoundException: /foo/bar',
      '\tat com.example.A.b(A.kt:1)',
    ];
    const prod = parseReportBlock(lines, 1, { captureLabelledIssueId: false });
    const evalMode = parseReportBlock(lines, 1, { captureLabelledIssueId: true });
    expect(prod.valid && prod.report.labelledIssueId).toBeUndefined();
    expect(evalMode.valid && evalMode.report.labelledIssueId).toBe('issue-08');
  });

  it('streams real supplied week 1 file if present without crashing', async () => {
    const sampleDir = process.env.SAMPLE_DATA_DIR;
    const candidates = [
      sampleDir ? path.join(sampleDir, 'reports-week1.txt') : '',
      path.resolve('../sample-data/data/reports-week1.txt'),
      path.resolve('../sample-data/crash-report-categoriser/data/reports-week1.txt'),
      path.resolve('data/reports-week1.txt'),
    ].filter(Boolean);
    const week1Path = candidates.find((p) => fs.existsSync(p));
    if (!week1Path) return;
    let valid = 0;
    let invalid = 0;
    for await (const rec of streamParseReports(fs.createReadStream(week1Path, { encoding: 'utf8' }))) {
      if (rec.valid) valid++;
      else invalid++;
    }
    expect(valid + invalid).toBe(5598);
    expect(invalid).toBe(19);
  });
});
