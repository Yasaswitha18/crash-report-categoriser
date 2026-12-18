import { NormalizedReportSignature, ParsedReport, StackFrame } from './types.js';

/**
 * Standard runtime, OS, and widely used library prefixes.
 * Any symbol outside these prefixes is treated as application code,
 * ensuring the classifier generalizes across unseen applications.
 */
const FRAMEWORK_PREFIXES: readonly string[] = [
  'java.',
  'javax.',
  'sun.',
  'com.sun.',
  'jdk.',
  'libcore.',
  'dalvik.',
  'kotlin.',
  'kotlinx.',
  'android.',
  'androidx.',
  'com.android.',
  'com.google.android.',
  'com.google.gson.',
  'com.google.protobuf.',
  'com.google.common.',
  'com.google.firebase.',
  'okhttp3.',
  'okio.',
  'retrofit2.',
  'com.squareup.',
  'org.apache.',
  'org.json.',
  'org.w3c.',
  'org.xml.',
  'org.ietf.',
  'org.jetbrains.',
  'io.reactivex.',
  'io.ktor.',
  'io.grpc.',
  'io.netty.',
  'com.bumptech.',
  'coil.',
  'com.facebook.',
  'org.slf4j.',
  'ch.qos.',
  'org.junit.',
  'junit.',
];

const BOILERPLATE_SYMBOL_PATTERNS: readonly RegExp[] = [
  /^android\.os\.Looper\./,
  /^android\.os\.Handler\./,
  /^android\.app\.ActivityThread\.main$/,
  /^android\.app\.ActivityThread\.handle/,
  /^android\.app\.servertransaction\.TransactionExecutor\./,
  /^android\.app\.servertransaction\.LaunchActivityItem\./,
  /^android\.view\.Choreographer/,
  /^android\.view\.View\.performClick/,
  /^android\.view\.View\.layout$/,
  /^android\.view\.ViewGroup\.layout$/,
  /^android\.view\.View\$PerformClick/,
  /^com\.android\.internal\.os\.RuntimeInit/,
  /^com\.android\.internal\.os\.ZygoteInit/,
  /^java\.lang\.reflect\.Method\.invoke$/,
  /^java\.lang\.Thread\.run$/,
  /^java\.util\.concurrent\.ThreadPoolExecutor/,
  /^java\.util\.concurrent\.FutureTask\./,
  /^kotlin\.coroutines\.jvm\.internal\.BaseContinuationImpl/,
  /^kotlin\.jvm\.internal\.Intrinsics\.throwUninitializedProperty/,
  /^kotlinx\.coroutines\./,
  /^android\.os\.Parcel\.createException/,
  /^android\.os\.Parcel\.readException/,
  /^androidx\.fragment\.app\.Fragment(?:Manager|Store|StateManager)?\./,
  /^androidx\.recyclerview\.widget\.RecyclerView(?:\$Adapter|\$LayoutManager|\$Recycler)?\.(?:onLayout|dispatchLayout|bindViewHolder|onBindViewHolder)/,
  /^androidx\.recyclerview\.widget\.LinearLayoutManager\.(?:onLayoutChildren|fill|layoutChunk)/,
];

const JVM_FRAME_RE = /^\s*at\s+([^\s(]+)\(([^)]*)\)\s*$/;
const PY_FRAME_RE = /^\s*File\s+"([^"]+)",\s+line\s+(\d+),\s+in\s+(\S+)/;
const NATIVE_FRAME_RE = /^\s*#(\d+)\s+(?:pc\s+[0-9a-f]+\s+)?([^\s(]+)(?:\(([^)]*)\))?/i;

export function isFrameworkSymbol(qualifiedSymbol: string): boolean {
  return FRAMEWORK_PREFIXES.some((prefix) => qualifiedSymbol.startsWith(prefix));
}

export function isBoilerplateSymbol(qualifiedSymbol: string): boolean {
  return BOILERPLATE_SYMBOL_PATTERNS.some((re) => re.test(qualifiedSymbol));
}

/**
 * Strips numeric compiler-generated lambda/anonymous suffixes while keeping enclosing method context.
 * Example: EditorViewModel$onTextChanged$1.invokeSuspend -> EditorViewModel$onTextChanged.invokeSuspend
 */
export function toStableSymbol(qualifiedSymbol: string): string {
  const lastDot = qualifiedSymbol.lastIndexOf('.');
  if (lastDot < 0) return qualifiedSymbol;
  const fullClass = qualifiedSymbol.slice(0, lastDot);
  const method = qualifiedSymbol.slice(lastDot + 1);

  const normalizedClass = fullClass
    .replace(/\$\$\w*Lambda\d+/gi, '$Lambda')
    .replace(/\$\d+(?=\$|\b)/g, '');
  const normalizedMethod = method.replace(/\$\d+$/g, '');
  return `${normalizedClass}.${normalizedMethod}`;
}

function splitSymbol(qualifiedSymbol: string): {
  packageName: string;
  className: string;
  methodName: string;
} {
  const lastDot = qualifiedSymbol.lastIndexOf('.');
  if (lastDot < 0) {
    return { packageName: '', className: '', methodName: qualifiedSymbol };
  }
  const fullClass = qualifiedSymbol.slice(0, lastDot);
  const methodName = qualifiedSymbol.slice(lastDot + 1);
  const pkgDot = fullClass.lastIndexOf('.');
  if (pkgDot < 0) {
    return { packageName: '', className: fullClass, methodName };
  }
  return {
    packageName: fullClass.slice(0, pkgDot),
    className: fullClass.slice(pkgDot + 1),
    methodName,
  };
}

export function parseStackFrame(
  rawLine: string,
  section: 'primary' | 'cause' | 'suppressed',
): StackFrame | null {
  const jvmMatch = JVM_FRAME_RE.exec(rawLine);
  if (jvmMatch) {
    const qualifiedSymbol = jvmMatch[1] ?? '';
    const location = jvmMatch[2] ?? '';
    let fileName: string | null = null;
    let lineNumber: number | null = null;
    if (location && location !== 'Native Method' && location !== 'Unknown Source') {
      const colonIdx = location.lastIndexOf(':');
      if (colonIdx > 0) {
        fileName = location.slice(0, colonIdx);
        const parsedLine = Number(location.slice(colonIdx + 1));
        if (Number.isFinite(parsedLine)) lineNumber = parsedLine;
      } else {
        fileName = location;
      }
    }
    const { packageName, className, methodName } = splitSymbol(qualifiedSymbol);
    const framework = isFrameworkSymbol(qualifiedSymbol);
    return {
      raw: rawLine.trim(),
      qualifiedSymbol,
      packageName,
      className,
      methodName,
      stableSymbol: toStableSymbol(qualifiedSymbol),
      fileName,
      lineNumber,
      isAppFrame: !framework,
      isBoilerplate: framework && isBoilerplateSymbol(qualifiedSymbol),
      section,
    };
  }

  const pyMatch = PY_FRAME_RE.exec(rawLine);
  if (pyMatch) {
    const filePath = pyMatch[1] ?? '';
    const lineNum = Number(pyMatch[2]);
    const methodName = pyMatch[3] ?? '';
    const baseFile = filePath.split(/[/\\]/).pop() ?? filePath;
    const isStd = filePath.includes('site-packages') || filePath.includes('/usr/lib/');
    const qualifiedSymbol = `${baseFile.replace(/\.py$/i, '')}.${methodName}`;
    return {
      raw: rawLine.trim(),
      qualifiedSymbol,
      packageName: baseFile,
      className: baseFile,
      methodName,
      stableSymbol: qualifiedSymbol,
      fileName: baseFile,
      lineNumber: Number.isFinite(lineNum) ? lineNum : null,
      isAppFrame: !isStd,
      isBoilerplate: isStd,
      section,
    };
  }

  const nativeMatch = NATIVE_FRAME_RE.exec(rawLine);
  if (nativeMatch) {
    const lib = nativeMatch[2] ?? '';
    const sym = nativeMatch[3] || lib;
    const isSystem = lib.startsWith('/system/') || lib.startsWith('/apex/');
    return {
      raw: rawLine.trim(),
      qualifiedSymbol: sym,
      packageName: lib,
      className: lib,
      methodName: sym,
      stableSymbol: sym,
      fileName: lib,
      lineNumber: null,
      isAppFrame: !isSystem,
      isBoilerplate: isSystem,
      section,
    };
  }

  return null;
}

/**
 * Normalizes dynamic values in exception messages while preserving structural semantics
 * (e.g., HTTP status codes, URL path roots, JSON property keys, error codes).
 */
export function normalizeErrorMessage(rawMessage: string): string {
  if (!rawMessage) return '';

  let msg = rawMessage.trim();

  // Strip embedded JSON request_id values while keeping error shape
  msg = msg.replace(/"request_id"\s*:\s*"[^"]+"/gi, '"request_id":"<UUID>"');

  // UUIDs
  msg = msg.replace(
    /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
    '<UUID>',
  );

  // ISO timestamps & slash dates
  msg = msg.replace(
    /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?/g,
    '<TS>',
  );
  msg = msg.replace(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, '<DATE>');

  // URL query parameter values (preserve parameter names & URL paths)
  msg = msg.replace(/([?&][a-zA-Z0-9_]+)=([^&\s]+)/g, '$1=<VAL>');

  // File paths with UUID or variable attachment names
  msg = msg.replace(/(\/files\/[^/\s]+\/)[^\s:]+/g, '$1<FILE>');

  // Hex addresses, ViewHolder hashes, resource IDs, object hashes
  msg = msg.replace(/#?0x[0-9a-f]+/gi, '<HEX>');
  msg = msg.replace(/@[0-9a-f]{5,}\b/gi, '@<HEX>');
  msg = msg.replace(/ViewHolder\{[0-9a-f]+\s+/gi, 'ViewHolder{<HEX> ');
  msg = msg.replace(/RecyclerView\{[0-9a-f]+\s+/gi, 'RecyclerView{<HEX> ');
  msg = msg.replace(/\b\d+,\d+-\d+,\d+\b/g, '<BOUNDS>');

  // JSON path array indices: $.entries[37].mood -> $.entries[*].mood
  msg = msg.replace(/\[\d+\]/g, '[*]');

  // Variable sizes, counts, offsets, PIDs, UIDs
  msg = msg.replace(/\b(PID|UID|id|position|oldPos|pLpos|begin|end|length|index)\s*[:=]?\s*-?\d+\b/g, (m, k: string) => {
    // Keep "at index 0" vs "at index 19" distinct for parse failures!
    if (k === 'index' && !m.includes('=')) {
      return m;
    }
    return m.replace(/-?\d+$/, '<N>');
  });
  msg = msg.replace(/\bexpected\s+\d+\s+but\s+got\s+\d+/gi, 'expected <N> but got <N>');
  msg = msg.replace(/\b\d+\s*(?:free\s+)?(?:bytes?|KB|MB|GB)\b/gi, '<N> bytes');
  msg = msg.replace(/\b(?:target\s+footprint|growth\s+limit|footprint)\s+\d+/gi, (m) =>
    m.replace(/\d+$/, '<N>'),
  );
  msg = msg.replace(/\bfor\s+\d+\s+entries\b/gi, 'for <N> entries');
  msg = msg.replace(/:\d+:\s*Caller\b/g, ':<N>: Caller');

  // Locale codes (pt_BR, en_GB, etc.) & dynamic prompt-pack slugs
  msg = msg.replace(/\blocale\s+[a-z]{2}_[A-Z]{2}\b/g, 'locale <LOCALE>');
  msg = msg.replace(/\bprompt pack\s+\S+\s+for\b/gi, 'prompt pack <PACK> for');

  // Numeric string inputs like For input string: "39,99"
  msg = msg.replace(/For input string:\s*"[-+]?\d+(?:[.,]\d+)?"/gi, 'For input string: "<NUM>"');

  // Compose LazyColumn duplicate key: Key "tag-reading" was already used
  msg = msg.replace(/\bKey\s+"[^"]+"\s+was already used\b/gi, 'Key "<KEY>" was already used');

  // Android view flags & resource strings normalization
  msg = msg.replace(/\s+/g, ' ').trim();
  return msg;
}

/**
 * Extracts explicit app package/class hints embedded in exception messages
 * (useful when the stack trace itself only traverses framework classes).
 */
export function extractEmbeddedAppSymbols(rawMessage: string): string[] {
  const symbols = new Set<string>();
  const adapterRe = /(?:adapter|context|method)\s*[: ]\s*([a-z_][\w.]*\.[A-Z][\w$]*)/g;
  let m: RegExpExecArray | null;
  while ((m = adapterRe.exec(rawMessage)) !== null) {
    const sym = m[1];
    if (sym && !isFrameworkSymbol(sym)) {
      symbols.add(sym);
    }
  }
  const compRe = /ComponentInfo\{[^/}]+\/([a-z_][\w.]*\.[A-Z][\w$]*)\}/g;
  while ((m = compRe.exec(rawMessage)) !== null) {
    const sym = m[1];
    if (sym && !isFrameworkSymbol(sym)) {
      symbols.add(sym);
    }
  }
  return Array.from(symbols);
}

/**
 * Maps known semantically equivalent exceptions (e.g., Kotlin requireNotNull vs NPE)
 * to a family label for fallback candidate matching without collapsing unrelated errors.
 */
export function classifyExceptionFamily(exceptionType: string, message: string): string {
  const lowerType = exceptionType.toLowerCase();
  const lowerMsg = message.toLowerCase();

  if (
    lowerType.endsWith('nullpointerexception') ||
    lowerType.endsWith('uninitializedpropertyaccessexception') ||
    (lowerType.endsWith('illegalargumentexception') && lowerMsg.includes('required value was null'))
  ) {
    return 'NULL_DEREF';
  }
  if (lowerType.endsWith('outofmemoryerror')) return 'OOM';
  if (lowerType.endsWith('stackoverflowerror')) return 'STACK_OVERFLOW';
  if (lowerType.includes('sockettimeout') || lowerType.includes('socketexception')) return 'NET_TIMEOUT';
  if (lowerType.includes('indexoutofboundsexception')) return 'INDEX_OOB';
  if (lowerType.includes('datetimeparseexception') || lowerType.includes('datetimeexception')) return 'DATETIME';
  if (lowerType.includes('sqlitedatabaselocked')) return 'SQLITE_BUSY';
  if (lowerType.includes('securityexception')) return 'SECURITY';
  if (lowerType.includes('concurrentmodificationexception')) return 'CONCURRENT_MOD';
  if (lowerType.includes('numberformatexception')) return 'NUMBER_FORMAT';
  if (lowerType.includes('filenotfoundexception')) return 'FILE_NOT_FOUND';
  return exceptionType;
}

const SHARED_ENTRY_METHOD_RE = /^(?:get[A-Z]|is[A-Z]|check$|from$|execute$|parse(?:Instant)?$|schedule$)/;
const SHARED_ENTRY_CLASS_RE = /^(?:Base[A-Z]|ApiClient|ApiException|Dates|DateUtils)/;

/**
 * Extracts normalized structural signals from a validated crash report.
 */
export function normalizeReport(report: ParsedReport): NormalizedReportSignature {
  const lines = report.stackTrace.split(/\r?\n/);

  const exceptionChain: string[] = [report.exceptionType];
  let primaryMessageLines: string[] = [];
  let rootMessage = report.errorMessage;
  const causeBlocks: StackFrame[][] = [];
  let currentCauseFrames: StackFrame[] = [];
  const primaryFrames: StackFrame[] = [];
  let currentSection: 'primary' | 'cause' | 'suppressed' = 'primary';

  let seenFirstFrame = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (trimmed.startsWith('Caused by:')) {
      if (currentSection === 'cause' && currentCauseFrames.length > 0) {
        causeBlocks.push(currentCauseFrames);
        currentCauseFrames = [];
      }
      currentSection = 'cause';
      seenFirstFrame = true;
      const rest = trimmed.slice('Caused by:'.length).trim();
      const colonIdx = rest.indexOf(':');
      const exc = (colonIdx > 0 ? rest.slice(0, colonIdx) : rest).trim();
      const msg = colonIdx > 0 ? rest.slice(colonIdx + 1).trim() : '';
      if (exc) exceptionChain.push(exc);
      rootMessage = msg;
      continue;
    }

    if (trimmed.startsWith('Suppressed:')) {
      if (currentSection === 'cause' && currentCauseFrames.length > 0) {
        causeBlocks.push(currentCauseFrames);
        currentCauseFrames = [];
      }
      currentSection = 'suppressed';
      seenFirstFrame = true;
      continue;
    }

    const frame = parseStackFrame(line, currentSection);
    if (frame) {
      seenFirstFrame = true;
      if (currentSection === 'primary') {
        primaryFrames.push(frame);
      } else if (currentSection === 'cause') {
        currentCauseFrames.push(frame);
      }
      continue;
    }

    if (!seenFirstFrame && i === 0) {
      const colonIdx = trimmed.indexOf(':');
      if (colonIdx > 0) {
        primaryMessageLines.push(trimmed.slice(colonIdx + 1).trim());
      }
    } else if (!seenFirstFrame && currentSection === 'primary') {
      primaryMessageLines.push(trimmed);
    }
  }
  if (currentSection === 'cause' && currentCauseFrames.length > 0) {
    causeBlocks.push(currentCauseFrames);
  }

  const normalizedPrimaryMessage = normalizeErrorMessage(
    primaryMessageLines.join(' ') || report.errorMessage,
  );
  const normalizedRootMessage = normalizeErrorMessage(rootMessage);

  // Order deepest Caused-by block first (preserving top-down frames inside each block),
  // followed by shallower causes and primary frames.
  const rawOrdered: StackFrame[] = [];
  for (let c = causeBlocks.length - 1; c >= 0; c--) {
    const blk = causeBlocks[c];
    if (blk) rawOrdered.push(...blk);
  }
  rawOrdered.push(...primaryFrames);

  const dedupedFrames: StackFrame[] = [];
  for (const frame of rawOrdered) {
    const prev = dedupedFrames[dedupedFrames.length - 1];
    const prev2 = dedupedFrames[dedupedFrames.length - 2];
    if (prev && prev.stableSymbol === frame.stableSymbol) continue;
    // Collapse 2-cycle mutual recursion (e.g., visit -> flatten -> visit -> flatten)
    if (prev2 && prev2.stableSymbol === frame.stableSymbol && dedupedFrames.length >= 4) {
      const prev3 = dedupedFrames[dedupedFrames.length - 3];
      if (prev3 && prev && prev3.stableSymbol === prev.stableSymbol) continue;
    }
    dedupedFrames.push(frame);
  }

  const appFrames = dedupedFrames.filter((f) => f.isAppFrame);
  const meaningfulFrames = dedupedFrames.filter((f) => !f.isBoilerplate);
  const embeddedAppSymbols = extractEmbeddedAppSymbols(report.errorMessage);

  const rootException = exceptionChain[exceptionChain.length - 1] ?? report.exceptionType;
  const effectiveMsg = normalizedRootMessage || normalizedPrimaryMessage;
  const messageShape = effectiveMsg.slice(0, 160);

  const topApp = appFrames[0];
  const isSharedEntryHelper = Boolean(
    topApp &&
      (SHARED_ENTRY_METHOD_RE.test(topApp.methodName) ||
        SHARED_ENTRY_CLASS_RE.test(topApp.className.split('$')[0] ?? '')),
  );

  return {
    primaryException: report.exceptionType,
    rootException,
    exceptionChain,
    exceptionFamily: classifyExceptionFamily(rootException, effectiveMsg),
    normalizedPrimaryMessage,
    normalizedRootMessage,
    messageShape,
    appFrames,
    meaningfulFrames,
    embeddedAppSymbols,
    hasAppFrames: appFrames.length > 0,
    isSharedEntryHelper,
  };
}
