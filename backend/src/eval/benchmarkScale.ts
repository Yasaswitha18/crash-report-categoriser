import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../db/client.js';
import { CrashRepository } from '../db/repository.js';

function generateSyntheticReportFile(
  filePath: string,
  count: number,
  distinctIssues: number,
  offset: number,
): void {
  const fd = fs.openSync(filePath, 'w');
  try {
    const chunks: string[] = [];
    for (let i = 0; i < count; i++) {
      const id = offset + i;
      const issueNum = id % distinctIssues;
      const pkgNum = Math.floor(issueNum / 5);
      const userNum = id % 800;
      const lineShift = 20 + (id % 7);
      const reqId = `${id.toString(16).padStart(8, '0')}-1111-4000-8000-000000000001`;
      const day = String(1 + (i % 28)).padStart(2, '0');
      const sec = String(i % 60).padStart(2, '0');
      const min = String(Math.floor(i / 60) % 60).padStart(2, '0');
      const hr = String(Math.floor(i / 3600) % 24).padStart(2, '0');

      chunks.push(
        `=== report r_syn_${id} ===\n` +
          `time: 2026-11-${day}T${hr}:${min}:${sec}Z\n` +
          `release: 5.${issueNum % 4}.0\n` +
          `user: u_syn_${userNum}\n` +
          `device: Pixel ${6 + (id % 3)} (Android ${13 + (id % 3)})\n` +
          `crashed: ${issueNum % 5 === 0 ? 'no' : 'yes'}\n\n` +
          `java.lang.IllegalStateException: Failure in module ${pkgNum} op ${issueNum} req=${reqId}\n` +
          `\tat com.synthetic.app.mod${pkgNum}.Service${issueNum}.execute(Service${issueNum}.kt:${lineShift})\n` +
          `\tat com.synthetic.app.mod${pkgNum}.Controller${pkgNum}.handle(Controller${pkgNum}.kt:45)\n` +
          `\tat android.os.Looper.loop(Looper.java:289)\n\n`,
      );

      if (chunks.length >= 500) {
        fs.writeSync(fd, chunks.join(''));
        chunks.length = 0;
      }
    }
    if (chunks.length > 0) {
      fs.writeSync(fd, chunks.join(''));
    }
  } finally {
    fs.closeSync(fd);
  }
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crc-bench-'));
  try {
    const sizes = [1000, 5000, 20000, 50000];
    const distinctIssues = 400;

    console.log('=== STREAMING INGESTION SCALE BENCHMARK ===');
    console.log('Reports | File MB | Duration ms | Reports/sec | Heap Delta MB | RSS MB');
    console.log('--------+---------+-------------+-------------+---------------+-------');

    let globalOffset = 0;
    for (const n of sizes) {
      const dbPath = path.join(tmpDir, `bench_${n}.db`);
      const txtPath = path.join(tmpDir, `syn_${n}.txt`);
      generateSyntheticReportFile(txtPath, n, distinctIssues, globalOffset);
      globalOffset += n;

      const fileBytes = fs.statSync(txtPath).size;
      const fileMb = fileBytes / (1024 * 1024);

      if (global.gc) global.gc();
      const memBefore = process.memoryUsage();
      let peakHeap = memBefore.heapUsed;
      let peakRss = memBefore.rss;
      const sampler = setInterval(() => {
        const m = process.memoryUsage();
        if (m.heapUsed > peakHeap) peakHeap = m.heapUsed;
        if (m.rss > peakRss) peakRss = m.rss;
      }, 25);

      const db = openDatabase(dbPath);
      const repo = new CrashRepository(db);
      const t0 = performance.now();
      try {
        const summary = await repo.ingestStream(
          `syn_${n}.txt`,
          fs.createReadStream(txtPath, { encoding: 'utf8', highWaterMark: 64 * 1024 }),
        );
        const elapsed = performance.now() - t0;
        clearInterval(sampler);
        const mEnd = process.memoryUsage();
        peakHeap = Math.max(peakHeap, mEnd.heapUsed);
        peakRss = Math.max(peakRss, mEnd.rss);

        const rps = Math.round((summary.addedCount / elapsed) * 1000);
        const heapDeltaMb = (peakHeap - memBefore.heapUsed) / (1024 * 1024);
        const rssMb = peakRss / (1024 * 1024);

        console.log(
          `${String(n).padStart(7)} | ${fileMb.toFixed(2).padStart(7)} | ${elapsed.toFixed(0).padStart(11)} | ${String(rps).padStart(11)} | ${heapDeltaMb.toFixed(2).padStart(13)} | ${rssMb.toFixed(1).padStart(6)}`,
        );

        if (n === 20000) {
          console.log('\n=== INDEXED CANDIDATE LOOKUP VS FULL-TABLE SCAN (at 20,000 reports / 400 issues) ===');
          const planIndexed = db
            .prepare(
              `EXPLAIN QUERY PLAN SELECT issue_id FROM issue_fingerprints WHERE fp_type = 'blk_exc_top' AND fingerprint = 'deadbeef'`,
            )
            .all() as Array<{ detail: string }>;
          console.log(`Query plan (indexed): ${planIndexed.map((r) => r.detail).join(' | ')}`);

          const sampleFp = db
            .prepare(`SELECT fp_type, fingerprint FROM issue_fingerprints WHERE fp_type = 'blk_exc_top' LIMIT 1`)
            .get() as { fp_type: string; fingerprint: string };

          const stmtIdx = db.prepare(
            `SELECT issue_id FROM issue_fingerprints WHERE fp_type = ? AND fingerprint = ?`,
          );
          const stmtFullScan = db.prepare(
            `SELECT id, canonical_signature_json FROM issues WHERE canonical_signature_json LIKE '%Service0%'`,
          );

          const idxStart = performance.now();
          for (let k = 0; k < 500; k++) {
            stmtIdx.all(sampleFp.fp_type, sampleFp.fingerprint);
          }
          const idxMs = performance.now() - idxStart;

          const scanStart = performance.now();
          for (let k = 0; k < 500; k++) {
            stmtFullScan.all();
          }
          const scanMs = performance.now() - scanStart;

          console.log(`500 indexed candidate lookups:  ${idxMs.toFixed(2)} ms (${(idxMs / 500).toFixed(4)} ms/query)`);
          console.log(`500 unindexed issue table scans: ${scanMs.toFixed(2)} ms (${(scanMs / 500).toFixed(4)} ms/query)`);
          console.log(`Speedup factor: ${(scanMs / Math.max(0.01, idxMs)).toFixed(1)}x`);

          const dashStart = performance.now();
          repo.getDashboard();
          const listStart = performance.now();
          repo.listIssues({ page: 1, pageSize: 25, sort: 'priority', order: 'desc' });
          const endQ = performance.now();
          console.log(
            `Dashboard query: ${(listStart - dashStart).toFixed(2)} ms | Paginated listIssues: ${(endQ - listStart).toFixed(2)} ms\n`,
          );
        }
      } finally {
        clearInterval(sampler);
        db.close();
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
