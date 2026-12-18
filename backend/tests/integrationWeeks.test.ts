import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { openDatabase } from '../src/db/client.js';
import { CrashRepository } from '../src/db/repository.js';

function resolveRealSampleDir(): string | null {
  const candidates = [
    process.env.SAMPLE_DATA_DIR,
    path.resolve('data'),
    path.resolve('../sample-data/data'),
    path.resolve('../sample-data/crash-report-categoriser/data'),
  ].filter((c): c is string => Boolean(c));

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'reports-week1.txt'))) {
      return dir;
    }
  }
  return null;
}

describe('multi-week sequential integration tests', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crc-weeks-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('processes 4 sequential weeks with duplicates, malformed blocks, missing users, refactoring, and lifecycle transitions', async () => {
    const dbPath = path.join(tmpDir, 'weeks.db');
    const db = openDatabase(dbPath);
    const repo = new CrashRepository(db);

    try {
      // Week 1:
      // - Issue A (ThemeManager): appears W1 -> quiet W2 -> back W3 -> ongoing W4
      // - Issue B (ReminderToggle): appears W1 -> ongoing W2 -> quiet W3 -> quiet W4
      // - Issue C (FeedAdapter): appears W1 -> W2 -> W3 (refactored helper inserted) -> W4
      // - Issue D (NoisyOneUser): 4 reports from 1 user in W1 (no user on 2 of them)
      // - Plus 1 duplicate, 1 truncated-before-valid ID, and 1 HTML invalid payload
      const week1 = `=== report r_w1_bad_first ===
time: 2026-11-02T01:00:00Z
release: 4.1.0
de

=== report r_w1_bad_first ===
time: 2026-11-02T01:00:00Z
release: 4.1.0
user: u_1
device: Pixel 8
crashed: yes

java.lang.NullPointerException: Parameter specified as non-null is null: theme
\tat com.app.ui.ThemeManager.apply(ThemeManager.kt:42)
\tat com.app.ui.MainActivity.onCreate(MainActivity.kt:21)

=== report r_w1_html ===
time: 2026-11-02T01:05:00Z
release: 4.1.0
device: Pixel 8
crashed: yes

<html><body>502 Bad Gateway</body></html>

=== report r_w1_b1 ===
time: 2026-11-02T02:00:00Z
release: 4.1.0
user: u_2
device: Moto G54
crashed: yes

java.lang.SecurityException: Exact alarm permission denied
\tat com.app.alarm.ReminderScheduler.schedule(ReminderScheduler.kt:30)
\tat com.app.settings.ReminderSettingsFragment.onToggle(ReminderSettingsFragment.kt:88)

=== report r_w1_b1 ===
time: 2026-11-02T02:00:00Z
release: 4.1.0
user: u_2
device: Moto G54
crashed: yes

java.lang.SecurityException: Exact alarm permission denied
\tat com.app.alarm.ReminderScheduler.schedule(ReminderScheduler.kt:30)
\tat com.app.settings.ReminderSettingsFragment.onToggle(ReminderSettingsFragment.kt:88)

=== report r_w1_c1 ===
time: 2026-11-03T03:00:00Z
release: 4.2.0
user: u_3
device: Pixel 7
crashed: yes

java.lang.NullPointerException: Attempt to invoke virtual method 'java.lang.String com.app.model.Author.getName()' on a null object reference
\tat com.app.feed.FeedAdapter.bindEntry(FeedAdapter.kt:88)
\tat com.app.feed.FeedAdapter.onBindViewHolder(FeedAdapter.kt:61)

=== report r_w1_d1 ===
time: 2026-11-04T04:00:00Z
release: 4.2.0
device: Pixel 7
crashed: no

java.lang.IllegalArgumentException: width must be > 0
\tat com.app.widget.MoodWidget.render(MoodWidget.kt:12)

=== report r_w1_d2 ===
time: 2026-11-04T04:05:00Z
release: 4.2.0
user: u_4
device: Pixel 7
crashed: no

java.lang.IllegalArgumentException: width must be > 0
\tat com.app.widget.MoodWidget.render(MoodWidget.kt:12)
`;

      const s1 = await repo.ingestStream('reports-week1.txt', Readable.from([week1]));
      expect(s1.addedCount).toBe(5);
      expect(s1.duplicateCount).toBe(1);
      expect(s1.invalidCount).toBe(2);
      expect(s1.issuesCreated).toBe(4);
      expect(s1.statusBreakdown).toEqual({ new: 4, ongoing: 0, back: 0, quiet: 0 });

      const issuesAfterW1 = repo.listIssues({ pageSize: 50 }).items;
      const themeId = issuesAfterW1.find((i) => i.title.includes('ThemeManager'))!.id;
      const reminderId = issuesAfterW1.find((i) => i.title.includes('ReminderSettingsFragment'))!.id;
      const feedId = issuesAfterW1.find((i) => i.title.includes('FeedAdapter'))!.id;
      const widgetId = issuesAfterW1.find((i) => i.title.includes('MoodWidget'))!.id;

      // Widget had 2 reports (1 without user, 1 with u_4) -> reportCount=2, uniqueUserCount=1
      const widgetDetailW1 = repo.getIssueById(widgetId)!;
      expect(widgetDetailW1.reportCount).toBe(2);
      expect(widgetDetailW1.uniqueUserCount).toBe(1);
      expect(widgetDetailW1.crashCount).toBe(0);

      // Week 2: Reminder(B), Feed(C), plus new Issue E(PdfExporter), plus duplicate from Week 1 (r_w1_b1), Theme(A) absent
      const week2 = `=== report r_w1_b1 ===
time: 2026-11-02T02:00:00Z
release: 4.1.0
user: u_2
device: Moto G54
crashed: yes

java.lang.SecurityException: Exact alarm permission denied
\tat com.app.alarm.ReminderScheduler.schedule(ReminderScheduler.kt:30)
\tat com.app.settings.ReminderSettingsFragment.onToggle(ReminderSettingsFragment.kt:88)

=== report r_w2_b2 ===
time: 2026-11-09T09:00:00Z
release: 4.2.0
user: u_5
device: Galaxy S24
crashed: yes

java.lang.SecurityException: Exact alarm permission denied
\tat com.app.alarm.ReminderScheduler.schedule(ReminderScheduler.kt:31)
\tat com.app.settings.ReminderSettingsFragment.onToggle(ReminderSettingsFragment.kt:90)

=== report r_w2_c2 ===
time: 2026-11-10T10:00:00Z
release: 4.2.0
user: u_6
device: Pixel 8
crashed: yes

java.lang.NullPointerException: Attempt to invoke virtual method 'java.lang.String com.app.model.Author.getName()' on a null object reference
\tat com.app.feed.FeedAdapter.bindEntry(FeedAdapter.kt:89)
\tat com.app.feed.FeedAdapter.onBindViewHolder(FeedAdapter.kt:62)

=== report r_w2_e1 ===
time: 2026-11-11T11:00:00Z
release: 4.3.0
user: u_7
device: Pixel 8
crashed: yes

android.content.res.Resources$NotFoundException: Font resource ID 0x7f090012 could not be retrieved.
\tat com.app.export.PdfExporter.loadFonts(PdfExporter.kt:55)

=== report r_w2_bad_date ===
time: 2026-13-45T99:00:00Z
release: 4.3.0
device: Pixel 8
crashed: yes

java.lang.Error: bad
\tat com.app.X.y(X.kt:1)
`;

      const s2 = await repo.ingestStream('reports-week2.txt', Readable.from([week2]));
      expect(s2.addedCount).toBe(3);
      expect(s2.duplicateCount).toBe(1);
      expect(s2.invalidCount).toBe(1);
      expect(s2.issuesCreated).toBe(1);
      // After Week 2: E=new(1), B & C=ongoing(2), A & D=quiet(2)
      expect(s2.statusBreakdown).toEqual({ new: 1, ongoing: 2, back: 0, quiet: 2 });
      expect(repo.getIssueById(themeId)!.status).toBe('quiet');
      expect(repo.getIssueById(reminderId)!.status).toBe('ongoing');
      expect(repo.getIssueById(feedId)!.status).toBe('ongoing');

      // Week 3: Theme(A) returns -> back! Feed(C) refactored with bindAuthor inserted -> ongoing with SAME ID!
      // E continues -> ongoing. B & D absent -> quiet.
      const week3 = `=== report r_w3_a2 ===
time: 2026-11-16T08:00:00Z
release: 4.3.0
user: u_8
device: Pixel 8
crashed: yes

java.lang.NullPointerException: Parameter specified as non-null is null: theme
\tat com.app.ui.ThemeManager.apply(ThemeManager.kt:48)
\tat com.app.ui.MainActivity.onCreate(MainActivity.kt:25)

=== report r_w3_c3 ===
time: 2026-11-17T09:00:00Z
release: 4.3.0
user: u_9
device: OnePlus 12
crashed: yes

java.lang.NullPointerException: Attempt to invoke virtual method 'java.lang.String com.app.model.Author.getName()' on a null object reference
\tat com.app.feed.FeedAdapter.bindAuthor(FeedAdapter.kt:109)
\tat com.app.feed.FeedAdapter.bindEntry(FeedAdapter.kt:93)
\tat com.app.feed.FeedAdapter.onBindViewHolder(FeedAdapter.kt:66)

=== report r_w3_e2 ===
time: 2026-11-18T10:00:00Z
release: 4.3.0
user: u_10
device: Pixel 9
crashed: yes

android.content.res.Resources$NotFoundException: Font resource ID 0x7f0900aa could not be retrieved.
\tat com.app.export.PdfExporter.loadFonts(PdfExporter.kt:55)
`;

      const s3 = await repo.ingestStream('reports-week3.txt', Readable.from([week3]));
      expect(s3.addedCount).toBe(3);
      expect(s3.issuesCreated).toBe(0);
      expect(s3.statusBreakdown).toEqual({ new: 0, ongoing: 2, back: 1, quiet: 2 });
      expect(repo.getIssueById(themeId)!.status).toBe('back');
      expect(repo.getIssueById(feedId)!.status).toBe('ongoing');
      expect(repo.getIssueById(feedId)!.reportCount).toBe(3);
      expect(repo.getIssueById(feedId)!.releases).toEqual(['4.2.0', '4.3.0']);
      expect(repo.getIssueById(reminderId)!.status).toBe('quiet');

      // Week 4: Theme(A) continues -> ongoing! Feed(C) continues with new refactored trace -> exact_fp alias!
      // Widget(D) returns after 2 quiet weeks -> back! Reminder(B) & Pdf(E) absent -> quiet!
      const week4 = `=== report r_w4_a3 ===
time: 2026-11-23T08:00:00Z
release: 4.4.0
user: u_11
device: Pixel 9
crashed: yes

java.lang.NullPointerException: Parameter specified as non-null is null: theme
\tat com.app.ui.ThemeManager.apply(ThemeManager.kt:52)
\tat com.app.ui.MainActivity.onCreate(MainActivity.kt:28)

=== report r_w4_c4 ===
time: 2026-11-24T09:00:00Z
release: 4.4.0
user: u_12
device: Pixel 9
crashed: yes

java.lang.NullPointerException: Attempt to invoke virtual method 'java.lang.String com.app.model.Author.getName()' on a null object reference
\tat com.app.feed.FeedAdapter.bindAuthor(FeedAdapter.kt:112)
\tat com.app.feed.FeedAdapter.bindEntry(FeedAdapter.kt:95)
\tat com.app.feed.FeedAdapter.onBindViewHolder(FeedAdapter.kt:67)

=== report r_w4_d3 ===
time: 2026-11-25T10:00:00Z
release: 4.4.0
user: u_13
device: Pixel 7
crashed: no

java.lang.IllegalArgumentException: width must be > 0
\tat com.app.widget.MoodWidget.render(MoodWidget.kt:18)
`;

      const s4 = await repo.ingestStream('reports-week4.txt', Readable.from([week4]));
      expect(s4.addedCount).toBe(3);
      expect(s4.issuesCreated).toBe(0);
      expect(s4.statusBreakdown).toEqual({ new: 0, ongoing: 2, back: 1, quiet: 2 });

      expect(repo.getIssueById(themeId)!.status).toBe('ongoing');
      expect(repo.getIssueById(feedId)!.status).toBe('ongoing');
      expect(repo.getIssueById(feedId)!.reportCount).toBe(4);
      expect(repo.getIssueById(widgetId)!.status).toBe('back');
      expect(repo.getIssueById(reminderId)!.status).toBe('quiet');

      // Active issues strictly outrank quiet issues
      const ordered = repo.listIssues({ sort: 'priority', order: 'desc' }).items;
      expect(ordered[0]!.status).not.toBe('quiet');
      expect(ordered[ordered.length - 1]!.status).toBe('quiet');
    } finally {
      db.close();
    }
  });

  it('processes real supplied weeks 1 to 4 sequentially when dataset directory is available', async () => {
    const dataDir = resolveRealSampleDir();
    if (!dataDir) return;

    const dbPath = path.join(tmpDir, 'real_4weeks.db');
    const db = openDatabase(dbPath);
    const repo = new CrashRepository(db);

    try {
      const files = [
        'reports-week1.txt',
        'reports-week2.txt',
        'reports-week3.txt',
        'reports-week4.txt',
      ];
      const summaries = [];
      for (const f of files) {
        const full = path.join(dataDir, f);
        const s = await repo.ingestStream(f, fs.createReadStream(full, { encoding: 'utf8' }));
        summaries.push(s);
      }

      expect(summaries[0]!.addedCount).toBe(5525);
      expect(summaries[0]!.duplicateCount).toBe(54);
      expect(summaries[0]!.invalidCount).toBe(19);

      expect(summaries[1]!.addedCount).toBe(6275);
      expect(summaries[1]!.duplicateCount).toBe(71);
      expect(summaries[1]!.invalidCount).toBe(19);

      expect(summaries[2]!.addedCount).toBe(6272);
      expect(summaries[2]!.duplicateCount).toBe(52);
      expect(summaries[2]!.invalidCount).toBe(19);

      expect(summaries[3]!.addedCount).toBe(6338);
      expect(summaries[3]!.duplicateCount).toBe(76);
      expect(summaries[3]!.invalidCount).toBe(19);

      const dash = repo.getDashboard();
      expect(dash.totals.totalFilesImported).toBe(4);
      expect(dash.totals.totalReports).toBe(5525 + 6275 + 6272 + 6338);
      expect(dash.totals.totalIssues).toBe(40);

      // Verify specific multi-week behaviours:
      // 1) ThemeManager.apply returned in week 3 (back) and continued in week 4 (ongoing)
      const allIssues = repo.listIssues({ pageSize: 100 }).items;
      const themeIssue = allIssues.find((i) => i.title.includes('ThemeManager.apply'));
      expect(themeIssue).toBeDefined();
      expect(themeIssue!.status).toBe('ongoing');
      expect(repo.getIssueById(themeIssue!.id)!.filePresenceHistory.map((h) => h.importOrder)).toEqual([1, 3, 4]);

      // 2) ReminderSettingsFragment went quiet after week 2
      const remIssue = allIssues.find((i) => i.title.includes('ReminderSettingsFragment'));
      expect(remIssue).toBeDefined();
      expect(remIssue!.status).toBe('quiet');

      // 3) FeedAdapter.bindEntry stayed unified across 4.2 -> 4.3 refactor
      const feedIssue = allIssues.find((i) => i.title.includes('FeedAdapter.bindEntry'));
      expect(feedIssue).toBeDefined();
      expect(feedIssue!.releases).toEqual(['4.1.0', '4.2.0', '4.3.0', '4.4.0']);
      expect(feedIssue!.status).toBe('ongoing');
    } finally {
      db.close();
    }
  });
});
