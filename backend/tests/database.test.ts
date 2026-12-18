import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import AdmZip from 'adm-zip';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { openDatabase } from '../src/db/client.js';
import { CrashRepository } from '../src/db/repository.js';

function makeTmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'crc-test-'));
}

describe('database persistence, rollback, and REST API', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = makeTmpDir();
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('persists issues, reports, and file history across database reopen/restart', async () => {
    const dbPath = path.join(tmpDir, 'persist.db');
    const week1 = `=== report r_p1 ===
time: 2026-11-02T10:00:00Z
release: 1.0.0
user: u_1
device: Pixel 8
crashed: yes

java.lang.NullPointerException: null ref
\tat com.acme.app.Main.run(Main.kt:12)
`;

    let db = openDatabase(dbPath);
    let repo = new CrashRepository(db);
    await repo.ingestStream('week1.txt', Readable.from([week1]));
    const beforeClose = repo.listIssues({});
    expect(beforeClose.items).toHaveLength(1);
    const stableId = beforeClose.items[0]!.id;
    db.close();

    // Reopen DB simulating application restart
    db = openDatabase(dbPath);
    repo = new CrashRepository(db);
    const afterReopen = repo.listIssues({});
    expect(afterReopen.items).toHaveLength(1);
    expect(afterReopen.items[0]!.id).toBe(stableId);
    expect(afterReopen.items[0]!.status).toBe('new');

    // Duplicate from before restart is still caught
    const dupRes = await repo.ingestStream('week1_again.txt', Readable.from([week1]));
    expect(dupRes.duplicateCount).toBe(1);
    expect(dupRes.addedCount).toBe(0);
    expect(repo.listIssues({}).items[0]!.status).toBe('quiet');
    db.close();
  });

  it('rolls back entire import transaction cleanly if an error occurs mid-import', async () => {
    const dbPath = path.join(tmpDir, 'rollback.db');
    const db = openDatabase(dbPath);
    const repo = new CrashRepository(db);

    const week1 = `=== report r_ok ===
time: 2026-11-02T10:00:00Z
release: 1.0.0
user: u_1
device: Pixel 8
crashed: yes

java.lang.IllegalStateException: initial
\tat com.acme.app.A.go(A.kt:5)
`;
    await repo.ingestStream('week1.txt', Readable.from([week1]));

    const week2 = `=== report r_new ===
time: 2026-11-09T10:00:00Z
release: 1.1.0
user: u_2
device: Moto G54
crashed: yes

java.lang.IllegalStateException: new failure
\tat com.acme.app.B.fail(B.kt:20)
`;

    await expect(
      repo.ingestStream('week2.txt', Readable.from([week2]), {
        onAfterRecordsParsed: () => {
          throw new Error('Simulated disk failure before commit');
        },
      }),
    ).rejects.toThrow('Simulated disk failure');

    // State must match week1 exactly with zero partial updates
    expect(repo.listImports('asc')).toHaveLength(1);
    expect(repo.listIssues({}).items).toHaveLength(1);
    expect(repo.listIssues({}).items[0]!.status).toBe('new');
    const processedCheck = db
      .prepare(`SELECT 1 FROM processed_report_ids WHERE report_id = 'r_new'`)
      .get();
    expect(processedCheck).toBeUndefined();
    db.close();
  });

  it('enforces unique report ID constraint at SQLite schema level', async () => {
    const db = openDatabase(':memory:');
    const repo = new CrashRepository(db);
    await repo.ingestStream(
      'w1.txt',
      Readable.from([
        `=== report r_u1 ===\ntime: 2026-11-02T10:00:00Z\nrelease: 1.0\ndevice: Pixel\ncrashed: yes\n\njava.lang.Error: boom\n\tat com.acme.A.b(A.kt:1)\n`,
      ]),
    );
    const fileRow = db.prepare(`SELECT id FROM imported_files LIMIT 1`).get() as { id: string };
    expect(() => {
      db.prepare(
        `INSERT INTO processed_report_ids (report_id, first_processed_at, file_id) VALUES (?, ?, ?)`,
      ).run('r_u1', new Date().toISOString(), fileRow.id);
    }).toThrow();
    db.close();
  });

  it('supports full REST lifecycle, batch chronological upload, safe ZIP import, pagination, and reset', async () => {
    const ctx = createApp({
      dbPath: path.join(tmpDir, 'api.db'),
      uploadDir: path.join(tmpDir, 'uploads'),
    });

    try {
      const health = await request(ctx.app).get('/api/health');
      expect(health.status).toBe(200);
      expect(health.body.ok).toBe(true);

      const w1 = Buffer.from(
        `=== report r_a1 ===
time: 2026-11-02T10:00:00Z
release: 1.0.0
user: u_1
device: Pixel 8
crashed: yes

java.lang.IllegalArgumentException: NaN
\tat com.acme.Chart.draw(Chart.kt:10)
`,
      );
      const w2 = Buffer.from(
        `=== report r_a2 ===
time: 2026-11-09T10:00:00Z
release: 1.1.0
user: u_2
device: Pixel 8
crashed: yes

java.lang.IllegalArgumentException: NaN
\tat com.acme.Chart.draw(Chart.kt:14)

=== report r_b1 ===
time: 2026-11-09T11:00:00Z
release: 1.1.0
device: Moto G54
crashed: no

java.io.IOException: timeout
\tat com.acme.Net.sync(Net.kt:50)
`,
      );

      // Upload out of order with orderMode=chronological
      const batchRes = await request(ctx.app)
        .post('/api/import/batch')
        .field('orderMode', 'chronological')
        .attach('files', w2, 'reports-week2.txt')
        .attach('files', w1, 'reports-week1.txt');

      expect(batchRes.status).toBe(201);
      expect(batchRes.body.data.files).toHaveLength(2);
      expect(batchRes.body.data.files[0].filename).toBe('reports-week1.txt');
      expect(batchRes.body.data.files[1].filename).toBe('reports-week2.txt');

      const dash = await request(ctx.app).get('/api/dashboard');
      expect(dash.status).toBe(200);
      expect(dash.body.data.totals.totalIssues).toBe(2);
      expect(dash.body.data.totals.totalReports).toBe(3);
      expect(dash.body.data.totals.totalAffectedUsers).toBe(2);
      expect(dash.body.data.totals.ongoingIssues).toBe(1);
      expect(dash.body.data.totals.newIssues).toBe(1);

      const issuesRes = await request(ctx.app).get('/api/issues?status=ongoing&page=1&pageSize=10');
      expect(issuesRes.status).toBe(200);
      expect(issuesRes.body.data.items).toHaveLength(1);
      const issueId = issuesRes.body.data.items[0].id as string;

      const detailRes = await request(ctx.app).get(`/api/issues/${issueId}`);
      expect(detailRes.status).toBe(200);
      expect(detailRes.body.data.releases).toEqual(['1.0.0', '1.1.0']);

      const reportsRes = await request(ctx.app).get(`/api/issues/${issueId}/reports?page=1&pageSize=1`);
      expect(reportsRes.status).toBe(200);
      expect(reportsRes.body.data.items).toHaveLength(1);
      expect(reportsRes.body.data.total).toBe(2);
      expect(reportsRes.body.data.totalPages).toBe(2);

      const importsRes = await request(ctx.app).get('/api/imports?order=asc');
      expect(importsRes.status).toBe(200);
      expect(importsRes.body.data.total).toBe(2);
      expect(importsRes.body.data.items[0].importOrder).toBe(1);
      expect(importsRes.body.data.items[1].importOrder).toBe(2);

      // Validation & 404 handling
      const badStatus = await request(ctx.app).get('/api/issues?status=invalid_status');
      expect(badStatus.status).toBe(400);
      const badPage = await request(ctx.app).get('/api/issues?page=0');
      expect(badPage.status).toBe(400);
      const missingIssue = await request(ctx.app).get('/api/issues/ISS-9999');
      expect(missingIssue.status).toBe(404);
      const missingFile = await request(ctx.app).post('/api/import');
      expect(missingFile.status).toBe(400);

      // Reset everything
      const resetRes = await request(ctx.app).post('/api/reset');
      expect(resetRes.status).toBe(200);
      const dashAfterReset = await request(ctx.app).get('/api/dashboard');
      expect(dashAfterReset.body.data.totals.totalIssues).toBe(0);
      expect(dashAfterReset.body.data.totals.totalReports).toBe(0);

      // Safe ZIP upload test (including zip-slip protection)
      const safeZip = new AdmZip();
      safeZip.addFile('week1.txt', w1);
      safeZip.addFile('week2.txt', w2);
      const zipRes = await request(ctx.app)
        .post('/api/import')
        .attach('file', safeZip.toBuffer(), 'weekly-bundle.zip');
      expect(zipRes.status).toBe(201);
      expect(zipRes.body.data.files).toHaveLength(2);

      const evilZip = new AdmZip();
      evilZip.addFile('evil.txt', w1);
      evilZip.getEntries()[0]!.entryName = '../evil.txt';
      const evilRes = await request(ctx.app)
        .post('/api/import')
        .attach('file', evilZip.toBuffer(), 'evil.zip');
      expect(evilRes.status).toBe(400);
    } finally {
      ctx.db.close();
    }
  });
});
