import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/db/client.js';
import { CrashRepository } from '../src/db/repository.js';

function writeSyntheticDataset(
  filePath: string,
  count: number,
  distinctIssues: number,
  offset = 0,
): void {
  const fd = fs.openSync(filePath, 'w');
  try {
    const buf: string[] = [];
    for (let i = 0; i < count; i++) {
      const id = offset + i;
      const issueNum = id % distinctIssues;
      const pkg = Math.floor(issueNum / 5);
      const userNum = id % 400;
      const reqId = `${id.toString(16).padStart(8, '0')}-aaaa-4000-8000-000000000001`;
      buf.push(
        `=== report r_perf_${id} ===\n` +
          `time: 2026-11-02T10:00:${String(i % 60).padStart(2, '0')}Z\n` +
          `release: 1.${issueNum % 3}.0\n` +
          `user: u_perf_${userNum}\n` +
          `device: Pixel 8 (Android 15)\n` +
          `crashed: yes\n\n` +
          `java.lang.IllegalStateException: Synthetic failure #${issueNum} req=${reqId}\n` +
          `\tat com.perf.app.pkg${pkg}.Worker${issueNum}.run(Worker${issueNum}.kt:${10 + (id % 5)})\n` +
          `\tat com.perf.app.pkg${pkg}.Dispatcher${pkg}.dispatch(Dispatcher${pkg}.kt:22)\n` +
          `\tat android.os.Looper.loop(Looper.java:289)\n\n`,
      );
      if (buf.length >= 400) {
        fs.writeSync(fd, buf.join(''));
        buf.length = 0;
      }
    }
    if (buf.length > 0) fs.writeSync(fd, buf.join(''));
  } finally {
    fs.closeSync(fd);
  }
}

describe('streaming memory, scaling performance, and SQLite index usage', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crc-perf-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('streams increasing synthetic datasets with bounded memory and sub-quadratic runtime', async () => {
    const dbSmall = openDatabase(path.join(tmpDir, 'small.db'));
    const dbLarge = openDatabase(path.join(tmpDir, 'large.db'));

    try {
      const smallFile = path.join(tmpDir, 'syn_2k.txt');
      const largeFile = path.join(tmpDir, 'syn_12k.txt');
      writeSyntheticDataset(smallFile, 2000, 120, 0);
      writeSyntheticDataset(largeFile, 12000, 120, 10000);

      const repoSmall = new CrashRepository(dbSmall);
      const t1 = performance.now();
      const s1 = await repoSmall.ingestStream(
        'syn_2k.txt',
        fs.createReadStream(smallFile, { encoding: 'utf8', highWaterMark: 64 * 1024 }),
      );
      const d1 = performance.now() - t1;
      expect(s1.addedCount).toBe(2000);
      expect(s1.issuesCreated).toBe(120);

      const heapBefore = process.memoryUsage().heapUsed;
      let peakHeap = heapBefore;
      const sampler = setInterval(() => {
        const cur = process.memoryUsage().heapUsed;
        if (cur > peakHeap) peakHeap = cur;
      }, 15);

      const repoLarge = new CrashRepository(dbLarge);
      const t2 = performance.now();
      const s2 = await repoLarge.ingestStream(
        'syn_12k.txt',
        fs.createReadStream(largeFile, { encoding: 'utf8', highWaterMark: 64 * 1024 }),
      );
      const d2 = performance.now() - t2;
      clearInterval(sampler);

      const endHeap = process.memoryUsage().heapUsed;
      peakHeap = Math.max(peakHeap, endHeap);
      const heapDeltaMb = (peakHeap - heapBefore) / (1024 * 1024);

      expect(s2.addedCount).toBe(12000);
      expect(s2.issuesCreated).toBe(120);
      // Streaming should keep peak heap growth well below 80 MB even for a multi-megabyte 12k report file
      expect(heapDeltaMb).toBeLessThan(80);
      // 6x report count should not exhibit quadratic blowup (must stay comfortably under 12x small duration)
      expect(d2).toBeLessThan(Math.max(d1 * 12, 5000));
    } finally {
      dbSmall.close();
      dbLarge.close();
    }
  });

  it('uses SQLite indexes for candidate retrieval and outperforms full-table scans', async () => {
    const db = openDatabase(path.join(tmpDir, 'indexed.db'));
    try {
      const file = path.join(tmpDir, 'many_issues.txt');
      writeSyntheticDataset(file, 3000, 500, 0);

      const repo = new CrashRepository(db);
      const res = await repo.ingestStream(
        'many_issues.txt',
        fs.createReadStream(file, { encoding: 'utf8', highWaterMark: 64 * 1024 }),
      );
      expect(res.issuesCreated).toBe(500);

      const plan = db
        .prepare(
          `EXPLAIN QUERY PLAN SELECT issue_id FROM issue_fingerprints WHERE fp_type = 'blk_exc_top' AND fingerprint = ?`,
        )
        .all('sample') as Array<{ detail: string }>;
      const planText = plan.map((p) => p.detail).join(' ');
      expect(planText.toUpperCase()).toContain('SEARCH ISSUE_FINGERPRINTS USING');

      const sample = db
        .prepare(`SELECT fp_type, fingerprint FROM issue_fingerprints WHERE fp_type = 'blk_exc_top' LIMIT 1`)
        .get() as { fp_type: string; fingerprint: string };

      const indexedStmt = db.prepare(
        `SELECT issue_id FROM issue_fingerprints WHERE fp_type = ? AND fingerprint = ?`,
      );
      const unindexedStmt = db.prepare(
        `SELECT id, canonical_signature_json FROM issues WHERE canonical_signature_json LIKE '%Worker0%'`,
      );

      const tIdx0 = performance.now();
      for (let i = 0; i < 300; i++) {
        indexedStmt.all(sample.fp_type, sample.fingerprint);
      }
      const tIdx = performance.now() - tIdx0;

      const tScan0 = performance.now();
      for (let i = 0; i < 300; i++) {
        unindexedStmt.all();
      }
      const tScan = performance.now() - tScan0;

      expect(tIdx).toBeLessThan(tScan);

      const dash = repo.getDashboard();
      expect(dash.totals.totalIssues).toBe(500);
      expect(dash.totals.totalReports).toBe(3000);
      const page1 = repo.listIssues({ page: 1, pageSize: 20 });
      expect(page1.items).toHaveLength(20);
      expect(page1.total).toBe(500);
    } finally {
      db.close();
    }
  });
});
