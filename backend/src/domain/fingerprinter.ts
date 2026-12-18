import crypto from 'node:crypto';
import { CandidateFingerprints, NormalizedReportSignature, StackFrame } from './types.js';

function sha256(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex').slice(0, 32);
}

function frameKey(f: StackFrame): string {
  return `${f.stableSymbol}:${f.fileName ?? ''}`;
}

/**
 * Generates deterministic multi-tier fingerprints and indexed candidate lookup keys
 * from a normalized report signature.
 */
export function buildFingerprints(sig: NormalizedReportSignature): CandidateFingerprints {
  const topApp = sig.appFrames[0];
  const appSymbols = sig.appFrames.slice(0, 6).map(frameKey);
  const meaningfulSymbols = sig.meaningfulFrames.slice(0, 6).map(frameKey);
  const embedded = [...sig.embeddedAppSymbols].sort();

  const stackBasis =
    appSymbols.length > 0
      ? `APP:${appSymbols.join('>')}`
      : `FW:${meaningfulSymbols.join('>')}|EMB:${embedded.join(',')}`;

  // Tier 1: Strict structural fingerprint
  const exactFp = sha256(
    [
      sig.primaryException,
      sig.rootException,
      sig.messageShape,
      stackBasis,
    ].join('||'),
  );

  const variantFps: CandidateFingerprints['variantFps'] = [];

  // Tier 2a: Tail-converging stack fingerprint (catches OOM/helper leaf differences sharing >=3 trailing app frames)
  if (sig.appFrames.length >= 3 && topApp) {
    const tailFrames = sig.appFrames.slice(-3).map((f) => f.stableSymbol);
    const topClass = `${topApp.packageName}.${topApp.className.split('$')[0] ?? topApp.className}`;
    if (!sig.isSharedEntryHelper) {
      variantFps.push({
        fpType: 'tail',
        value: sha256([sig.rootException, sig.messageShape, topClass, tailFrames.join('>')].join('||')),
      });
    }
  }

  // Tier 2b: Same-class / DAO sibling + immediate caller (e.g., EntryDao_Impl.(insert|update) -> EntryRepository.save)
  if (sig.appFrames.length >= 2 && topApp && !sig.isSharedEntryHelper) {
    const topClass = `${topApp.packageName}.${topApp.className.split('$')[0] ?? topApp.className}`;
    const immediateCaller = sig.appFrames[1]!.stableSymbol;
    if (sig.exceptionFamily === 'SQLITE_BUSY' || sig.exceptionFamily === 'CONCURRENT_MOD' || sig.exceptionFamily === 'OOM') {
      variantFps.push({
        fpType: 'variant',
        value: sha256([sig.rootException, sig.messageShape, topClass, immediateCaller].join('||')),
      });
    }
  }

  // Tier 2c: Contention / concurrency leaf site (e.g. ConcurrentModificationException at EntryCache.prune)
  if (
    topApp &&
    !sig.isSharedEntryHelper &&
    (sig.exceptionFamily === 'CONCURRENT_MOD' || sig.exceptionFamily === 'SQLITE_BUSY')
  ) {
    variantFps.push({
      fpType: 'variant',
      value: sha256([sig.rootException, sig.messageShape, topApp.stableSymbol].join('||')),
    });
  }

  // Tier 2d: Unwrapped root-cause fingerprint when outer wrapper differs
  if (sig.exceptionChain.length > 1 && appSymbols.length > 0) {
    variantFps.push({
      fpType: 'unwrapped',
      value: sha256([sig.rootException, sig.normalizedRootMessage, appSymbols.join('>')].join('||')),
    });
  }

  // Indexed blocking keys for bounded O(log N) candidate retrieval in Tier 3
  const indexKeys: CandidateFingerprints['indexKeys'] = [];

  if (topApp) {
    const topBaseClass = `${topApp.packageName}.${topApp.className.split('$')[0] ?? topApp.className}`;
    const topOuterShort = `${topApp.className.split('$')[0] ?? topApp.className}.${topApp.methodName}`;
    indexKeys.push({
      fpType: 'blk_exc_top',
      value: sha256(`${sig.exceptionFamily}|${topApp.stableSymbol}`),
    });
    if (sig.appFrames.length >= 2) {
      const top2 = sig.appFrames.slice(0, 2).map((f) => f.stableSymbol).join('>');
      indexKeys.push({
        fpType: 'blk_app2',
        value: sha256(`${sig.exceptionFamily}|${top2}`),
      });
    }
    indexKeys.push({
      fpType: 'blk_exc_cls',
      value: sha256(`${sig.exceptionFamily}|${topBaseClass}`),
    });
    indexKeys.push({
      fpType: 'blk_cls_method',
      value: sha256(`${sig.exceptionFamily}|${topOuterShort}`),
    });
  }

  if (sig.messageShape.length >= 12) {
    indexKeys.push({
      fpType: 'blk_msg',
      value: sha256(`${sig.exceptionFamily}|${sig.messageShape}`),
    });
  }

  if (sig.appFrames.length >= 2) {
    const caller = sig.appFrames[sig.appFrames.length - 1]!;
    indexKeys.push({
      fpType: 'blk_caller',
      value: sha256(`${sig.exceptionFamily}|${caller.stableSymbol}`),
    });
    const caller2 = sig.appFrames[1]!;
    if (caller2.stableSymbol !== caller.stableSymbol) {
      indexKeys.push({
        fpType: 'blk_caller',
        value: sha256(`${sig.exceptionFamily}|${caller2.stableSymbol}`),
      });
    }
  }

  if (topApp && topApp.packageName) {
    indexKeys.push({
      fpType: 'blk_pkg_exc',
      value: sha256(`${sig.exceptionFamily}|${topApp.packageName}`),
    });
  }

  if (!sig.hasAppFrames && sig.meaningfulFrames.length > 0) {
    indexKeys.push({
      fpType: 'blk_fw',
      value: sha256(`${sig.exceptionFamily}|${sig.meaningfulFrames[0]!.stableSymbol}`),
    });
  }

  return {
    exactFp,
    variantFps,
    indexKeys,
  };
}
