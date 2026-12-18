import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../src/db/client.js';
import { CrashRepository } from '../src/db/repository.js';

function buildReportText(params: {
  id: string;
  time?: string;
  release?: string;
  user?: string | null;
  device?: string;
  crashed?: 'yes' | 'no';
  trace: string;
}): string {
  return (
    `=== report ${params.id} ===\n` +
    `time: ${params.time ?? '2026-12-01T10:00:00Z'}\n` +
    `release: ${params.release ?? '2.0.0'}\n` +
    (params.user !== null ? `user: ${params.user ?? 'u_gen_1'}\n` : '') +
    `device: ${params.device ?? 'OnePlus 12 (Android 15)'}\n` +
    `crashed: ${params.crashed ?? 'yes'}\n\n` +
    `${params.trace.trim()}\n\n`
  );
}

describe('synthetic generalisation tests (independent packages, symbols, and unseen frameworks)', () => {
  let db: DatabaseSync;
  let repo: CrashRepository;

  beforeEach(() => {
    db = openDatabase(':memory:');
    repo = new CrashRepository(db);
  });

  afterEach(() => {
    db.close();
  });

  it('groups the same issue across renamed application methods and retains persistent identity', async () => {
    const file1 = buildReportText({
      id: 'r_gen_ren_1',
      release: '2.0.0',
      user: 'u_w1',
      trace: `java.lang.IllegalStateException: Ledger entry checksum mismatch
\tat org.stellar.wallet.ledger.VaultLedger.writeEntry(VaultLedger.kt:42)
\tat org.stellar.wallet.tx.TransferDispatcher.submit(TransferDispatcher.kt:118)
\tat android.os.Looper.loop(Looper.java:289)`,
    });

    const file2 = [
      buildReportText({
        id: 'r_gen_ren_2',
        time: '2026-12-08T10:00:00Z',
        release: '2.1.0',
        user: 'u_w2',
        trace: `java.lang.IllegalStateException: Ledger entry checksum mismatch
\tat org.stellar.wallet.ledger.VaultLedger.commitEntry(VaultLedger.kt:55)
\tat org.stellar.wallet.tx.TransferDispatcher.submit(TransferDispatcher.kt:126)
\tat android.os.Looper.loop(Looper.java:289)`,
      }),
      buildReportText({
        id: 'r_gen_ren_3',
        time: '2026-12-08T11:00:00Z',
        release: '2.1.0',
        user: 'u_w3',
        trace: `java.lang.IllegalStateException: Ledger entry checksum mismatch
\tat org.stellar.wallet.ledger.VaultLedger.commitEntry(VaultLedger.kt:55)
\tat org.stellar.wallet.tx.TransferDispatcher.submit(TransferDispatcher.kt:126)
\tat android.os.Looper.loop(Looper.java:289)`,
      }),
    ].join('');

    const s1 = await repo.ingestStream('w1.txt', Readable.from([file1]));
    const s2 = await repo.ingestStream('w2.txt', Readable.from([file2]));

    expect(s1.issuesCreated).toBe(1);
    expect(s2.issuesCreated).toBe(0);

    const issues = repo.listIssues({}).items;
    expect(issues).toHaveLength(1);
    expect(issues[0]!.status).toBe('ongoing');
    expect(issues[0]!.reportCount).toBe(3);
    expect(issues[0]!.releases).toEqual(['2.0.0', '2.1.0']);

    const reports = repo.getIssueReports(issues[0]!.id)!.items;
    const secondReport = reports.find((r) => r.reportId === 'r_gen_ren_2')!;
    const thirdReport = reports.find((r) => r.reportId === 'r_gen_ren_3')!;
    expect(secondReport.matchMethod).toBe('similarity');
    expect(thirdReport.matchMethod).toBe('exact_fp');
  });

  it('groups the same issue across different line numbers, releases, and devices', async () => {
    const content = [
      buildReportText({
        id: 'r_gen_ln_1',
        release: '1.4.0',
        device: 'Google Pixel 9 (Android 15)',
        trace: `java.lang.ArithmeticException: Division by zero in VAT rule
\tat io.veritas.checkout.tax.DutyEvaluator.calculate(DutyEvaluator.kt:31)
\tat io.veritas.checkout.cart.OrderPricer.total(OrderPricer.kt:88)`,
      }),
      buildReportText({
        id: 'r_gen_ln_2',
        release: '1.9.2',
        device: 'Samsung Galaxy A54 (Android 14)',
        trace: `java.lang.ArithmeticException: Division by zero in VAT rule
\tat io.veritas.checkout.tax.DutyEvaluator.calculate(DutyEvaluator.kt:117)
\tat io.veritas.checkout.cart.OrderPricer.total(OrderPricer.kt:104)`,
      }),
    ].join('');

    const res = await repo.ingestStream('lines.txt', Readable.from([content]));
    expect(res.addedCount).toBe(2);
    expect(res.issuesCreated).toBe(1);
  });

  it('groups the same issue across dynamic message values and slightly reworded error messages at the same call site', async () => {
    const content = [
      // Issue 1: dynamic UUID and byte counts
      buildReportText({
        id: 'r_gen_msg_1',
        trace: `java.lang.IllegalArgumentException: Frame buffer 84210 bytes exceeds limit for stream 9f1c2e3a-4b5d-4e6f-8a9b-0c1d2e3f4a5b
\tat net.harbor.media.mux.StreamPacker.flush(StreamPacker.kt:74)
\tat net.harbor.media.mux.ExportPipeline.run(ExportPipeline.kt:41)`,
      }),
      buildReportText({
        id: 'r_gen_msg_2',
        trace: `java.lang.IllegalArgumentException: Frame buffer 129400 bytes exceeds limit for stream 11223344-5566-4777-8888-9999aaaabbbb
\tat net.harbor.media.mux.StreamPacker.flush(StreamPacker.kt:74)
\tat net.harbor.media.mux.ExportPipeline.run(ExportPipeline.kt:41)`,
      }),
      // Issue 2: altered free-form message wording at identical stack frames
      buildReportText({
        id: 'r_gen_msg_3',
        trace: `java.io.IOException: Unable to decode audio packet header from channel north
\tat net.harbor.media.codec.AudioDecoder.decodeFrame(AudioDecoder.kt:63)
\tat net.harbor.media.player.PlaybackEngine.render(PlaybackEngine.kt:212)`,
      }),
      buildReportText({
        id: 'r_gen_msg_4',
        trace: `java.io.IOException: Unable to decode audio packet payload from channel south
\tat net.harbor.media.codec.AudioDecoder.decodeFrame(AudioDecoder.kt:65)
\tat net.harbor.media.player.PlaybackEngine.render(PlaybackEngine.kt:215)`,
      }),
    ].join('');

    const res = await repo.ingestStream('messages.txt', Readable.from([content]));
    expect(res.addedCount).toBe(4);
    expect(res.issuesCreated).toBe(2);

    const issues = repo.listIssues({}).items;
    expect(issues.every((i) => i.reportCount === 2)).toBe(true);
  });

  it('groups wrapped exceptions with differing outer wrappers and unwrapped root causes', async () => {
    const content = [
      buildReportText({
        id: 'r_gen_wrap_1',
        trace: `java.util.concurrent.CompletionException: java.sql.SQLTransientConnectionException: Pool exhausted
\tat java.util.concurrent.CompletableFuture.encodeThrowable(CompletableFuture.java:315)
\tat org.acme.inventory.StockRepo.reserve(StockRepo.kt:64)
Caused by: java.sql.SQLTransientConnectionException: Pool exhausted
\tat com.zaxxer.hikari.pool.HikariPool.getConnection(HikariPool.java:196)
\tat org.acme.inventory.StockRepo.reserve(StockRepo.kt:59)`,
      }),
      buildReportText({
        id: 'r_gen_wrap_2',
        trace: `java.lang.IllegalStateException: Batch reservation aborted
\tat org.acme.inventory.StockRepo.reserve(StockRepo.kt:71)
Caused by: java.sql.SQLTransientConnectionException: Pool exhausted
\tat com.zaxxer.hikari.pool.HikariPool.getConnection(HikariPool.java:201)
\tat org.acme.inventory.StockRepo.reserve(StockRepo.kt:59)`,
      }),
      buildReportText({
        id: 'r_gen_wrap_3',
        trace: `java.sql.SQLTransientConnectionException: Pool exhausted
\tat com.zaxxer.hikari.pool.HikariPool.getConnection(HikariPool.java:205)
\tat org.acme.inventory.StockRepo.reserve(StockRepo.kt:59)`,
      }),
    ].join('');

    const res = await repo.ingestStream('wrapped.txt', Readable.from([content]));
    expect(res.addedCount).toBe(3);
    expect(res.issuesCreated).toBe(1);
    expect(repo.listIssues({}).items[0]!.reportCount).toBe(3);
  });

  it('keeps unrelated issues with the same exception type separated', async () => {
    const content = [
      buildReportText({
        id: 'r_gen_sameexc_1',
        trace: `java.lang.IllegalStateException: Token signature expired
\tat io.veritas.checkout.auth.SessionLocker.unlock(SessionLocker.kt:28)
\tat io.veritas.checkout.flow.CheckoutCoordinator.run(CheckoutCoordinator.kt:40)`,
      }),
      buildReportText({
        id: 'r_gen_sameexc_2',
        trace: `java.lang.IllegalStateException: Voucher already redeemed
\tat io.veritas.checkout.promo.VoucherValidator.redeem(VoucherValidator.kt:91)
\tat io.veritas.checkout.flow.CheckoutCoordinator.run(CheckoutCoordinator.kt:52)`,
      }),
      buildReportText({
        id: 'r_gen_sameexc_3',
        trace: `java.lang.IllegalStateException: Guest cart cannot merge across regions
\tat io.veritas.checkout.cart.CartMerger.merge(CartMerger.kt:73)
\tat io.veritas.checkout.flow.CheckoutCoordinator.run(CheckoutCoordinator.kt:64)`,
      }),
    ].join('');

    const res = await repo.ingestStream('same-exception.txt', Readable.from([content]));
    expect(res.addedCount).toBe(3);
    expect(res.issuesCreated).toBe(3);
  });

  it('keeps unrelated issues separated even when they share generic helper methods', async () => {
    const content = [
      // Pair A: helper matching Base*/get* pattern
      buildReportText({
        id: 'r_gen_hlp_1',
        trace: `java.lang.IllegalStateException: ViewModel accessed before attach
\tat org.stellar.wallet.ui.BasePane.getViewModel(BasePane.kt:19)
\tat org.stellar.wallet.staking.StakingPane.onAttach(StakingPane.kt:44)`,
      }),
      buildReportText({
        id: 'r_gen_hlp_2',
        trace: `java.lang.IllegalStateException: ViewModel accessed before attach
\tat org.stellar.wallet.ui.BasePane.getViewModel(BasePane.kt:19)
\tat org.stellar.wallet.swap.SwapPane.onResume(SwapPane.kt:72)`,
      }),
      // Pair B: generic helper name NOT listed in SHARED_ENTRY_CLASS_RE / SHARED_ENTRY_METHOD_RE
      buildReportText({
        id: 'r_gen_hlp_3',
        trace: `java.lang.IllegalStateException: Precondition state invalid
\tat org.stellar.wallet.core.StateGuard.assertReady(StateGuard.kt:25)
\tat org.stellar.wallet.withdraw.WithdrawController.confirm(WithdrawController.kt:60)`,
      }),
      buildReportText({
        id: 'r_gen_hlp_4',
        trace: `java.lang.IllegalStateException: Precondition state invalid
\tat org.stellar.wallet.core.StateGuard.assertReady(StateGuard.kt:25)
\tat org.stellar.wallet.deposit.DepositController.start(DepositController.kt:38)`,
      }),
    ].join('');

    const res = await repo.ingestStream('helpers.txt', Readable.from([content]));
    expect(res.addedCount).toBe(4);
    expect(res.issuesCreated).toBe(4);
  });

  it('handles previously unseen third-party framework frames cleanly', async () => {
    const content = [
      // Same app bug running inside unseen Jackson + Spring + Micrometer frames across line/version shifts
      buildReportText({
        id: 'r_gen_fw_1',
        release: '3.0.0',
        trace: `com.fasterxml.jackson.databind.exc.MismatchedInputException: Cannot deserialize value of type InvoiceRow
\tat org.acme.ledger.InvoiceParser.fromStream(InvoiceParser.kt:48)
\tat com.fasterxml.jackson.databind.ObjectMapper.readValue(ObjectMapper.java:3610)
\tat io.micrometer.core.instrument.Timer.record(Timer.java:212)
\tat org.springframework.web.servlet.DispatcherServlet.doDispatch(DispatcherServlet.java:1089)`,
      }),
      buildReportText({
        id: 'r_gen_fw_2',
        release: '3.1.0',
        trace: `com.fasterxml.jackson.databind.exc.MismatchedInputException: Cannot deserialize value of type InvoiceRow
\tat org.acme.ledger.InvoiceParser.fromStream(InvoiceParser.kt:53)
\tat com.fasterxml.jackson.databind.ObjectMapper.readValue(ObjectMapper.java:3698)
\tat com.fasterxml.jackson.databind.ObjectMapper._readMapAndClose(ObjectMapper.java:4902)
\tat io.micrometer.core.instrument.Timer.record(Timer.java:220)
\tat org.springframework.web.servlet.DispatcherServlet.doDispatch(DispatcherServlet.java:1094)`,
      }),
      // Different app bug sharing the same unseen third-party framework frames must remain separate
      buildReportText({
        id: 'r_gen_fw_3',
        release: '3.1.0',
        trace: `com.fasterxml.jackson.databind.exc.MismatchedInputException: Cannot deserialize value of type TaxAdjustment
\tat org.acme.ledger.RefundMapper.mapTax(RefundMapper.kt:33)
\tat com.fasterxml.jackson.databind.ObjectMapper.readValue(ObjectMapper.java:3698)
\tat io.micrometer.core.instrument.Timer.record(Timer.java:220)
\tat org.springframework.web.servlet.DispatcherServlet.doDispatch(DispatcherServlet.java:1094)`,
      }),
    ].join('');

    const res = await repo.ingestStream('unseen-frameworks.txt', Readable.from([content]));
    expect(res.addedCount).toBe(3);
    expect(res.issuesCreated).toBe(2);

    const issues = repo.listIssues({}).items;
    const invoiceIssue = issues.find((i) => i.title.includes('InvoiceParser'))!;
    const refundIssue = issues.find((i) => i.title.includes('RefundMapper'))!;
    expect(invoiceIssue).toBeDefined();
    expect(refundIssue).toBeDefined();
    expect(invoiceIssue.id).not.toBe(refundIssue.id);
    expect(invoiceIssue.reportCount).toBe(2);
    expect(refundIssue.reportCount).toBe(1);
  });
});
