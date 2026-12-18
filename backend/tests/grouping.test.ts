import { describe, it, expect } from 'vitest';
import { normalizeReport } from '../src/domain/normalizer.js';
import {
  buildFingerprints,
  FingerprintLookup,
  generateIssueTitle,
  matchReportToIssue,
  StoredIssueCandidate,
} from '../src/domain/matcher.js';
import { ParsedReport } from '../src/domain/types.js';

function makeReport(overrides: Partial<ParsedReport> & { stackTrace: string }): ParsedReport {
  const firstLine = overrides.stackTrace.split('\n')[0] ?? '';
  const colonIdx = firstLine.indexOf(':');
  const exc = colonIdx > 0 ? firstLine.slice(0, colonIdx).trim() : firstLine.trim();
  const msg = colonIdx > 0 ? firstLine.slice(colonIdx + 1).trim() : '';
  const caused = [...overrides.stackTrace.matchAll(/^Caused by:\s*([^:\n]+)/gm)];
  const rootExc = caused.length > 0 ? caused[caused.length - 1]![1]!.trim() : exc;

  return {
    reportId: overrides.reportId ?? `r_${Math.random().toString(16).slice(2, 10)}`,
    reportedAt: overrides.reportedAt ?? '2026-11-02T10:00:00.000Z',
    rawTime: overrides.rawTime ?? '2026-11-02T10:00:00Z',
    release: overrides.release ?? '4.1.0',
    userId: overrides.userId === undefined ? 'u_1' : overrides.userId,
    device: overrides.device ?? 'Pixel 8 (Android 15)',
    crashed: overrides.crashed ?? true,
    exceptionType: overrides.exceptionType ?? exc,
    rootExceptionType: overrides.rootExceptionType ?? rootExc,
    errorMessage: overrides.errorMessage ?? msg,
    stackTrace: overrides.stackTrace,
  };
}

class InMemoryGrouper implements FingerprintLookup {
  private seq = 1;
  private fpIndex = new Map<string, Set<string>>();
  private issues = new Map<string, StoredIssueCandidate>();

  findByFingerprint(fpType: string, fingerprint: string): string[] {
    return Array.from(this.fpIndex.get(`${fpType}:${fingerprint}`) ?? []);
  }

  findCandidatesByKeys(
    keys: Array<{ fpType: string; value: string }>,
    priorityIssueIds: string[] = [],
    limit = 25,
  ): StoredIssueCandidate[] {
    const ids = new Set<string>(priorityIssueIds);
    for (const k of keys) {
      for (const id of this.fpIndex.get(`${k.fpType}:${k.value}`) ?? []) {
        ids.add(id);
        if (ids.size >= limit) break;
      }
      if (ids.size >= limit) break;
    }
    return Array.from(ids)
      .map((id) => this.issues.get(id))
      .filter((x): x is StoredIssueCandidate => Boolean(x));
  }

  ingest(report: ParsedReport): { issueId: string; method: string } {
    const sig = normalizeReport(report);
    const fps = buildFingerprints(sig);
    const match = matchReportToIssue(sig, fps, this);
    let issueId = match.issueId;
    if (!issueId) {
      issueId = `ISS-${String(this.seq++).padStart(4, '0')}`;
      const { title, titleQuality } = generateIssueTitle(sig);
      this.issues.set(issueId, { issueId, title, titleQuality, signature: sig });
    }
    if (match.shouldRegisterAlias) {
      this.addFp('exact', fps.exactFp, issueId);
      for (const v of fps.variantFps) this.addFp(v.fpType, v.value, issueId);
      for (const k of fps.indexKeys) this.addFp(k.fpType, k.value, issueId);
    }
    return { issueId, method: match.method };
  }

  private addFp(fpType: string, fp: string, issueId: string): void {
    const key = `${fpType}:${fp}`;
    let set = this.fpIndex.get(key);
    if (!set) {
      set = new Set();
      this.fpIndex.set(key, set);
    }
    set.add(issueId);
  }
}

describe('grouping engine', () => {
  it('groups identical crashes across different line numbers, releases, and devices', () => {
    const g = new InMemoryGrouper();
    const a = g.ingest(
      makeReport({
        release: '4.1.0',
        device: 'Pixel 8 (Android 15)',
        stackTrace: `java.lang.IllegalArgumentException: Cannot round NaN value.
\tat kotlin.math.MathKt__MathJVMKt.roundToInt(MathJVM.kt:1166)
\tat com.acme.notes.insights.MoodChart.drawAverage(MoodChart.kt:102)
\tat com.acme.notes.insights.MoodChart.onDraw(MoodChart.kt:61)`,
      }),
    );
    const b = g.ingest(
      makeReport({
        release: '4.3.0',
        device: 'Moto G54 (Android 14)',
        stackTrace: `java.lang.IllegalArgumentException: Cannot round NaN value.
\tat kotlin.math.MathKt__MathJVMKt.roundToInt(MathJVM.kt:1204)
\tat com.acme.notes.insights.MoodChart.drawAverage(MoodChart.kt:118)
\tat com.acme.notes.insights.MoodChart.onDraw(MoodChart.kt:75)`,
      }),
    );
    expect(b.issueId).toBe(a.issueId);
    expect(b.method).toBe('exact_fp');
  });

  it('normalizes volatile UUIDs, byte counts, and query params while grouping', () => {
    const g = new InMemoryGrouper();
    const a = g.ingest(
      makeReport({
        stackTrace: `com.acme.notes.net.ApiException: HTTP 500 for GET https://api.acme.dev/v2/entries?since=1730598797&cursor=9d4251
{"error":"internal","request_id":"00965271-d26a-ce0a-77d3-5440fcbfb8ce"}
\tat com.acme.notes.net.ApiException$Companion.from(ApiException.kt:19)
\tat com.acme.notes.net.ApiClient.check(ApiClient.kt:71)
\tat com.acme.notes.net.ApiClient.execute(ApiClient.kt:52)
\tat com.acme.notes.sync.SyncApi.fetchEntries(SyncApi.kt:40)
\tat com.acme.notes.sync.SyncWorker.doWork(SyncWorker.kt:35)`,
      }),
    );
    const b = g.ingest(
      makeReport({
        stackTrace: `com.acme.notes.net.ApiException: HTTP 500 for GET https://api.acme.dev/v2/entries?since=1730891599&cursor=0b5132
{"error":"internal","request_id":"b2e2b2c1-accd-eb39-b8fe-ad4bf536d72a"}
\tat com.acme.notes.net.ApiException$Companion.from(ApiException.kt:19)
\tat com.acme.notes.net.ApiClient.check(ApiClient.kt:71)
\tat com.acme.notes.net.ApiClient.execute(ApiClient.kt:52)
\tat com.acme.notes.sync.SyncApi.fetchEntries(SyncApi.kt:40)
\tat com.acme.notes.sync.SyncWorker.doWork(SyncWorker.kt:35)`,
      }),
    );
    expect(b.issueId).toBe(a.issueId);
  });

  it('groups wrapped and suppressed exceptions with matching root cause', () => {
    const g = new InMemoryGrouper();
    const a = g.ingest(
      makeReport({
        stackTrace: `java.util.zip.ZipException: invalid entry compressed size (expected 9221 but got 9173 bytes)
\tat java.util.zip.ZipInputStream.readEnd(ZipInputStream.java:404)
\tat com.acme.notes.backup.BackupImporter.readEntry(BackupImporter.kt:81)
\tSuppressed: java.io.IOException: write failed: ENOSPC (No space left on device)
\t\tat libcore.io.IoBridge.write(IoBridge.java:651)`,
      }),
    );
    const b = g.ingest(
      makeReport({
        stackTrace: `java.util.zip.ZipException: invalid entry compressed size (expected 28229 but got 27880 bytes)
\tat java.util.zip.ZipInputStream.readEnd(ZipInputStream.java:408)
\tat com.acme.notes.backup.BackupImporter.readEntry(BackupImporter.kt:99)`,
      }),
    );
    expect(b.issueId).toBe(a.issueId);
  });

  it('groups converging tail OOM variants and extracted helper frames', () => {
    const g = new InMemoryGrouper();
    const oom1 = g.ingest(
      makeReport({
        stackTrace: `java.lang.OutOfMemoryError: Failed to allocate a 36725862 byte allocation with 5568190 free bytes and 1MB until OOM
\tat java.util.Arrays.copyOf(Arrays.java:3584)
\tat com.acme.notes.image.ImageLoader.readAll(ImageLoader.kt:172)
\tat com.acme.notes.image.ImageLoader.decode(ImageLoader.kt:96)
\tat com.acme.notes.image.ImageCache.load(ImageCache.kt:52)
\tat com.acme.notes.feed.ThumbnailView.bind(ThumbnailView.kt:40)`,
      }),
    );
    const oom2 = g.ingest(
      makeReport({
        stackTrace: `java.lang.OutOfMemoryError: Failed to allocate a 27194595 byte allocation with 4798107 free bytes and 28MB until OOM
\tat android.graphics.BitmapFactory.nativeDecodeStream(Native Method)
\tat com.acme.notes.image.ImageLoader.decode(ImageLoader.kt:96)
\tat com.acme.notes.image.ImageCache.load(ImageCache.kt:52)
\tat com.acme.notes.feed.ThumbnailView.bind(ThumbnailView.kt:40)`,
      }),
    );
    expect(oom2.issueId).toBe(oom1.issueId);

    const feedOld = g.ingest(
      makeReport({
        release: '4.2.0',
        stackTrace: `java.lang.NullPointerException: Attempt to invoke virtual method 'java.lang.String com.acme.notes.model.Author.getName()' on a null object reference
\tat com.acme.notes.feed.FeedAdapter.bindEntry(FeedAdapter.kt:88)
\tat com.acme.notes.feed.FeedAdapter.onBindViewHolder(FeedAdapter.kt:61)`,
      }),
    );
    const feedNew = g.ingest(
      makeReport({
        release: '4.3.0',
        stackTrace: `java.lang.NullPointerException: Attempt to invoke virtual method 'java.lang.String com.acme.notes.model.Author.getName()' on a null object reference
\tat com.acme.notes.feed.FeedAdapter.bindAuthor(FeedAdapter.kt:109)
\tat com.acme.notes.feed.FeedAdapter.bindEntry(FeedAdapter.kt:93)
\tat com.acme.notes.feed.FeedAdapter.onBindViewHolder(FeedAdapter.kt:66)`,
      }),
    );
    expect(feedNew.issueId).toBe(feedOld.issueId);
  });

  it('groups renamed class/method with lambda index shift and moved package', () => {
    const g = new InMemoryGrouper();
    const oldDraft = g.ingest(
      makeReport({
        release: '4.2.0',
        stackTrace: `java.lang.IllegalStateException: Draft 82a7f037-0dbe-ec14-7182-ea2003a183b4 already committed
\tat com.acme.notes.editor.DraftStore.autosave(DraftStore.kt:40)
\tat com.acme.notes.editor.EditorViewModel$onTextChanged$1.invokeSuspend(EditorViewModel.kt:82)`,
      }),
    );
    const newDraft = g.ingest(
      makeReport({
        release: '4.3.0',
        stackTrace: `java.lang.IllegalStateException: Draft 6450130e-6411-d31a-ae13-feed23e31c9f already committed
\tat com.acme.notes.editor.DraftRepository.persistDraft(DraftRepository.kt:78)
\tat com.acme.notes.editor.EditorViewModel$onTextChanged$2.invokeSuspend(EditorViewModel.kt:96)`,
      }),
    );
    expect(newDraft.issueId).toBe(oldDraft.issueId);

    const movedOld = g.ingest(
      makeReport({
        release: '4.1.0',
        stackTrace: `java.lang.IllegalStateException: Sync token missing
\tat com.acme.notes.legacy.TokenStore.read(TokenStore.kt:14)
\tat com.acme.notes.sync.SyncWorker.doWork(SyncWorker.kt:45)`,
      }),
    );
    const movedNew = g.ingest(
      makeReport({
        release: '4.2.0',
        stackTrace: `java.lang.IllegalStateException: Sync token missing
\tat com.acme.notes.auth.TokenStore.read(TokenStore.kt:21)
\tat com.acme.notes.sync.SyncWorker.doWork(SyncWorker.kt:52)`,
      }),
    );
    expect(movedNew.issueId).toBe(movedOld.issueId);
  });

  it('keeps distinct bugs separate despite shared helpers, similar exceptions, or shared framework stacks', () => {
    const g = new InMemoryGrouper();

    const base1 = g.ingest(
      makeReport({
        stackTrace: `kotlin.UninitializedPropertyAccessException: lateinit property binding has not been initialized
\tat kotlin.jvm.internal.Intrinsics.throwUninitializedPropertyAccessException(Intrinsics.java:128)
\tat com.acme.notes.ui.BaseFragment.getBinding(BaseFragment.kt:22)
\tat com.acme.notes.profile.ProfileFragment.onDestroyView(ProfileFragment.kt:140)`,
      }),
    );
    const base2 = g.ingest(
      makeReport({
        stackTrace: `kotlin.UninitializedPropertyAccessException: lateinit property binding has not been initialized
\tat kotlin.jvm.internal.Intrinsics.throwUninitializedPropertyAccessException(Intrinsics.java:128)
\tat com.acme.notes.ui.BaseFragment.getBinding(BaseFragment.kt:22)
\tat com.acme.notes.search.SearchFragment.onResume(SearchFragment.kt:77)`,
      }),
    );
    expect(base2.issueId).not.toBe(base1.issueId);

    const api401 = g.ingest(
      makeReport({
        stackTrace: `com.acme.notes.net.ApiException: HTTP 401 for GET https://api.acme.dev/v2/me
\tat com.acme.notes.net.ApiException$Companion.from(ApiException.kt:19)
\tat com.acme.notes.net.ApiClient.check(ApiClient.kt:71)
\tat com.acme.notes.net.ApiClient.execute(ApiClient.kt:52)
\tat com.acme.notes.sync.SyncApi.fetchProfile(SyncApi.kt:55)`,
      }),
    );
    const api500 = g.ingest(
      makeReport({
        stackTrace: `com.acme.notes.net.ApiException: HTTP 500 for GET https://api.acme.dev/v2/entries?since=1730&cursor=abc
\tat com.acme.notes.net.ApiException$Companion.from(ApiException.kt:19)
\tat com.acme.notes.net.ApiClient.check(ApiClient.kt:71)
\tat com.acme.notes.net.ApiClient.execute(ApiClient.kt:52)
\tat com.acme.notes.sync.SyncApi.fetchEntries(SyncApi.kt:40)`,
      }),
    );
    expect(api500.issueId).not.toBe(api401.issueId);

    const fw1 = g.ingest(
      makeReport({
        stackTrace: `java.lang.RuntimeException: android.os.TransactionTooLargeException: data parcel size 1605226 bytes
\tat android.app.servertransaction.PendingTransactionActions$StopInfo.run(PendingTransactionActions.java:166)
\tat android.os.Looper.loop(Looper.java:289)
\tat android.app.ActivityThread.main(ActivityThread.java:8162)
Caused by: android.os.TransactionTooLargeException: data parcel size 1605226 bytes
\tat android.os.BinderProxy.transactNative(Native Method)`,
      }),
    );
    const fw2 = g.ingest(
      makeReport({
        stackTrace: `java.lang.IndexOutOfBoundsException: Inconsistency detected. Invalid view holder adapter positionViewHolder{83666be position=51 id=-1} adapter:com.acme.notes.feed.FeedAdapter@0ea8384
\tat androidx.recyclerview.widget.RecyclerView$Recycler.validateViewHolderForOffsetPosition(RecyclerView.java:6159)
\tat android.os.Looper.loop(Looper.java:289)
\tat android.app.ActivityThread.main(ActivityThread.java:8162)`,
      }),
    );
    expect(fw2.issueId).not.toBe(fw1.issueId);

    // Distinct feature fragments calling the same activity navigator must stay separate
    const prof = g.ingest(
      makeReport({
        stackTrace: `java.lang.IllegalStateException: Fragment not attached
\tat com.acme.notes.ui.ProfileFragment.onResume(ProfileFragment.kt:44)
\tat com.acme.notes.ui.MainActivity.open(MainActivity.kt:90)`,
      }),
    );
    const sett = g.ingest(
      makeReport({
        stackTrace: `java.lang.IllegalStateException: Fragment not attached
\tat com.acme.notes.ui.SettingsFragment.onResume(SettingsFragment.kt:52)
\tat com.acme.notes.ui.MainActivity.open(MainActivity.kt:90)`,
      }),
    );
    expect(sett.issueId).not.toBe(prof.issueId);
  });
});
