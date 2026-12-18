import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../src/db/client.js';
import { CrashRepository } from '../src/db/repository.js';

describe('duplicate detection and validity ordering', () => {
  let db: DatabaseSync;
  let repo: CrashRepository;

  beforeEach(() => {
    db = openDatabase(':memory:');
    repo = new CrashRepository(db);
  });

  afterEach(() => {
    db.close();
  });

  it('detects duplicates inside the same file and across consecutive files', async () => {
    const file1 = `=== report r_1 ===
time: 2026-11-02T01:00:00Z
release: 4.1.0
user: u_1
device: Pixel 8
crashed: yes

java.lang.NullPointerException: missing name
\tat com.example.app.Home.render(Home.kt:12)

=== report r_1 ===
time: 2026-11-02T01:00:00Z
release: 4.1.0
user: u_1
device: Pixel 8
crashed: yes

java.lang.NullPointerException: missing name
\tat com.example.app.Home.render(Home.kt:12)

=== report r_2 ===
time: 2026-11-02T02:00:00Z
release: 4.1.0
user: u_2
device: Moto G54
crashed: yes

java.lang.NullPointerException: missing name
\tat com.example.app.Home.render(Home.kt:18)
`;

    const res1 = await repo.ingestStream('week1.txt', Readable.from([file1]));
    expect(res1.addedCount).toBe(2);
    expect(res1.duplicateCount).toBe(1);
    expect(res1.invalidCount).toBe(0);
    expect(res1.issuesCreated).toBe(1);

    const file2 = `=== report r_2 ===
time: 2026-11-09T02:00:00Z
release: 4.1.0
user: u_2
device: Moto G54
crashed: yes

java.lang.NullPointerException: missing name
\tat com.example.app.Home.render(Home.kt:18)

=== report r_3 ===
time: 2026-11-09T03:00:00Z
release: 4.2.0
user: u_3
device: Pixel 8
crashed: yes

java.lang.NullPointerException: missing name
\tat com.example.app.Home.render(Home.kt:22)
`;
    const res2 = await repo.ingestStream('week2.txt', Readable.from([file2]));
    expect(res2.addedCount).toBe(1);
    expect(res2.duplicateCount).toBe(1);
    expect(res2.invalidCount).toBe(0);

    const issues = repo.listIssues({});
    expect(issues.items).toHaveLength(1);
    expect(issues.items[0]!.reportCount).toBe(3);
    expect(issues.items[0]!.uniqueUserCount).toBe(3);
  });

  it('validates before deduplicating so an earlier truncated report does not block a later valid copy', async () => {
    const content = `=== report r_trunc_first ===
time: 2026-11-02T01:00:00Z
release: 4.1.0
de

=== report r_trunc_first ===
time: 2026-11-02T01:00:00Z
release: 4.1.0
user: u_10
device: Pixel 7
crashed: yes

java.lang.IllegalStateException: broken
\tat com.example.app.Editor.save(Editor.kt:44)

=== report r_valid_first ===
time: 2026-11-02T01:05:00Z
release: 4.1.0
user: u_11
device: Pixel 8
crashed: no

java.lang.IllegalStateException: broken
\tat com.example.app.Editor.save(Editor.kt:44)

=== report r_valid_first ===
time: 2026-11-02T01:05:00Z
release: 4.1.0
user: u_11
de
`;
    const res = await repo.ingestStream('mixed.txt', Readable.from([content]));
    expect(res.addedCount).toBe(2);
    expect(res.invalidCount).toBe(2);
    expect(res.duplicateCount).toBe(0);

    const issues = repo.listIssues({});
    expect(issues.items[0]!.reportCount).toBe(2);
  });
});
