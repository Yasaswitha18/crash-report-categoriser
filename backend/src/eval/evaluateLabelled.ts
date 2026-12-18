import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { openDatabase } from '../db/client.js';
import { CrashRepository } from '../db/repository.js';
import { streamParseReports } from '../domain/parser.js';
import { ParsedReport } from '../domain/types.js';

interface EvalReport {
  report: ParsedReport;
  trueIssueId: string;
}

interface PairwiseMetrics {
  tp: number;
  fp: number;
  fn: number;
  precision: number;
  recall: number;
  f1: number;
  falseMerges: Array<{ trueA: string; trueB: string; predIssue: string; count: number; sampleA: string; sampleB: string }>;
  falseSplits: Array<{ trueIssue: string; predClusters: Array<{ predIssue: string; count: number; sample: string }> }>;
  clusterPurity: number;
  clusterCompleteness: number;
  exactClusters: number;
  totalTrueClusters: number;
  totalPredictedClusters: number;
}

async function runGroupingEvaluation(records: EvalReport[]): Promise<PairwiseMetrics> {
  const db = openDatabase(':memory:');
  const repo = new CrashRepository(db);

  // Feed sanitized blocks WITHOUT issue_id into production ingestion pipeline
  const sanitizedStream = Readable.from(
    records.map(
      ({ report }) =>
        `=== report ${report.reportId} ===\n` +
        `time: ${report.rawTime}\n` +
        `release: ${report.release}\n` +
        (report.userId ? `user: ${report.userId}\n` : '') +
        `device: ${report.device}\n` +
        `crashed: ${report.crashed ? 'yes' : 'no'}\n\n` +
        `${report.stackTrace}\n\n`,
    ),
  );

  await repo.ingestStream('eval-input.txt', sanitizedStream);

  const reportRows = db
    .prepare(`SELECT report_id, issue_id, stack_trace, match_method FROM reports`)
    .all() as Array<{ report_id: string; issue_id: string; stack_trace: string; match_method: string }>;

  const predByReport = new Map<string, { issueId: string; trace: string; method: string }>();
  for (const r of reportRows) {
    predByReport.set(r.report_id, { issueId: r.issue_id, trace: r.stack_trace, method: r.match_method });
  }
  db.close();

  const items = records.map((rec) => ({
    reportId: rec.report.reportId,
    trueId: rec.trueIssueId,
    predId: predByReport.get(rec.report.reportId)!.issueId,
    firstLine: rec.report.stackTrace.split('\n')[0] ?? '',
    topLines: rec.report.stackTrace.split('\n').slice(0, 6).join(' | '),
  }));

  // Pairwise confusion counts
  let tp = 0;
  let fp = 0;
  let fn = 0;

  const mergePairs = new Map<string, { trueA: string; trueB: string; predIssue: string; count: number; sampleA: string; sampleB: string }>();

  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i]!;
      const b = items[j]!;
      const sameTrue = a.trueId === b.trueId;
      const samePred = a.predId === b.predId;

      if (sameTrue && samePred) {
        tp++;
      } else if (!sameTrue && samePred) {
        fp++;
        const [t1, t2] = a.trueId < b.trueId ? [a.trueId, b.trueId] : [b.trueId, a.trueId];
        const key = `${a.predId}:${t1}:${t2}`;
        const existing = mergePairs.get(key);
        if (existing) {
          existing.count++;
        } else {
          mergePairs.set(key, {
            trueA: t1,
            trueB: t2,
            predIssue: a.predId,
            count: 1,
            sampleA: a.topLines,
            sampleB: b.topLines,
          });
        }
      } else if (sameTrue && !samePred) {
        fn++;
      }
    }
  }

  const precision = tp + fp > 0 ? tp / (tp + fp) : 1;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 1;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;

  // Cluster-level metrics
  const byTrue = new Map<string, typeof items>();
  const byPred = new Map<string, typeof items>();
  for (const item of items) {
    const tArr = byTrue.get(item.trueId) ?? [];
    tArr.push(item);
    byTrue.set(item.trueId, tArr);

    const pArr = byPred.get(item.predId) ?? [];
    pArr.push(item);
    byPred.set(item.predId, pArr);
  }

  let puritySum = 0;
  for (const group of byPred.values()) {
    const counts = new Map<string, number>();
    for (const x of group) counts.set(x.trueId, (counts.get(x.trueId) ?? 0) + 1);
    puritySum += Math.max(...counts.values());
  }

  let completenessSum = 0;
  let exactClusters = 0;
  const falseSplits: PairwiseMetrics['falseSplits'] = [];

  for (const [trueId, group] of byTrue.entries()) {
    const counts = new Map<string, { count: number; sample: string }>();
    for (const x of group) {
      const cur = counts.get(x.predId);
      if (cur) cur.count++;
      else counts.set(x.predId, { count: 1, sample: x.topLines });
    }
    const maxCount = Math.max(...Array.from(counts.values()).map((v) => v.count));
    completenessSum += maxCount;

    if (counts.size > 1) {
      falseSplits.push({
        trueIssue: trueId,
        predClusters: Array.from(counts.entries()).map(([predIssue, v]) => ({
          predIssue,
          count: v.count,
          sample: v.sample,
        })),
      });
    } else {
      const onlyPredId = Array.from(counts.keys())[0]!;
      if ((byPred.get(onlyPredId)?.length ?? 0) === group.length) {
        exactClusters++;
      }
    }
  }

  return {
    tp,
    fp,
    fn,
    precision,
    recall,
    f1,
    falseMerges: Array.from(mergePairs.values()),
    falseSplits,
    clusterPurity: puritySum / items.length,
    clusterCompleteness: completenessSum / items.length,
    exactClusters,
    totalTrueClusters: byTrue.size,
    totalPredictedClusters: byPred.size,
  };
}

function resolveLabelledPath(): string | null {
  const candidates = [
    process.env.LABELLED_PATH,
    process.argv[2],
    process.env.SAMPLE_DATA_DIR ? path.join(process.env.SAMPLE_DATA_DIR, 'labelled-sample.txt') : undefined,
    path.resolve('data/labelled-sample.txt'),
    path.resolve('../data/labelled-sample.txt'),
    path.resolve('../sample-data/data/labelled-sample.txt'),
    path.resolve('../sample-data/crash-report-categoriser/data/labelled-sample.txt'),
  ].filter((c): c is string => Boolean(c));

  for (const candidate of candidates) {
    const resolved = path.resolve(candidate);
    if (fs.existsSync(resolved)) {
      return resolved;
    }
  }
  return null;
}

async function main() {
  const resolved = resolveLabelledPath();
  if (!resolved) {
    console.error('Labelled dataset (labelled-sample.txt) not found.');
    console.error('Pass the path as the first CLI argument (`npm run eval -- <path>`) or set LABELLED_PATH / SAMPLE_DATA_DIR.');
    process.exit(1);
  }

  const records: EvalReport[] = [];
  for await (const rec of streamParseReports(fs.createReadStream(resolved, { encoding: 'utf8' }), {
    captureLabelledIssueId: true,
  })) {
    if (rec.valid && rec.report.labelledIssueId) {
      records.push({ report: rec.report, trueIssueId: rec.report.labelledIssueId });
    }
  }

  console.log(`Loaded ${records.length} labelled reports from ${resolved}`);

  const fullMetrics = await runGroupingEvaluation(records);
  console.log('\n=== FULL LABELLED SAMPLE EVALUATION (500 reports) ===');
  console.log(`True clusters:      ${fullMetrics.totalTrueClusters}`);
  console.log(`Predicted clusters: ${fullMetrics.totalPredictedClusters}`);
  console.log(`Exact 1-to-1 match: ${fullMetrics.exactClusters}/${fullMetrics.totalTrueClusters}`);
  console.log(`Pairwise TP=${fullMetrics.tp}, FP=${fullMetrics.fp}, FN=${fullMetrics.fn}`);
  console.log(`Pairwise Precision: ${(fullMetrics.precision * 100).toFixed(2)}%`);
  console.log(`Pairwise Recall:    ${(fullMetrics.recall * 100).toFixed(2)}%`);
  console.log(`Pairwise F1:        ${(fullMetrics.f1 * 100).toFixed(2)}%`);
  console.log(`Cluster Purity:     ${(fullMetrics.clusterPurity * 100).toFixed(2)}%`);
  console.log(`Cluster Complete.:  ${(fullMetrics.clusterCompleteness * 100).toFixed(2)}%`);

  if (fullMetrics.falseMerges.length > 0) {
    console.log('\n--- FALSE MERGES ---');
    for (const fm of fullMetrics.falseMerges) {
      console.log(`  [${fm.predIssue}] merged ${fm.trueA} & ${fm.trueB} (${fm.count} pairs)`);
      console.log(`    A: ${fm.sampleA}`);
      console.log(`    B: ${fm.sampleB}`);
    }
  } else {
    console.log('\n--- FALSE MERGES: NONE ---');
  }

  if (fullMetrics.falseSplits.length > 0) {
    console.log('\n--- FALSE SPLITS ---');
    for (const fsItem of fullMetrics.falseSplits) {
      console.log(`  [${fsItem.trueIssue}] split into ${fsItem.predClusters.length} clusters:`);
      for (const c of fsItem.predClusters) {
        console.log(`    -> ${c.predIssue} (${c.count}x): ${c.sample}`);
      }
    }
  } else {
    console.log('\n--- FALSE SPLITS: NONE ---');
  }

  // Subset consistency evaluations (first 250 vs second 250 of labelled-sample.txt; not independent holdout validation)
  const firstHalf = records.slice(0, Math.floor(records.length / 2));
  const secondHalf = records.slice(Math.floor(records.length / 2));
  const m1 = await runGroupingEvaluation(firstHalf);
  const m2 = await runGroupingEvaluation(secondHalf);
  console.log('\n=== SUBSET EVALUATION (Subset A: first 250 | Subset B: second 250) ===');
  console.log(
    `Subset A: Precision=${(m1.precision * 100).toFixed(2)}%, Recall=${(m1.recall * 100).toFixed(2)}%, F1=${(m1.f1 * 100).toFixed(2)}% (${m1.totalPredictedClusters}/${m1.totalTrueClusters} clusters)`,
  );
  console.log(
    `Subset B: Precision=${(m2.precision * 100).toFixed(2)}%, Recall=${(m2.recall * 100).toFixed(2)}%, F1=${(m2.f1 * 100).toFixed(2)}% (${m2.totalPredictedClusters}/${m2.totalTrueClusters} clusters)`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
