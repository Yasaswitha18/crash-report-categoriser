import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import AdmZip from 'adm-zip';
import { AppConfig } from '../config.js';
import { CrashRepository, ImportSummary } from '../db/repository.js';
import { parseValidIsoTimestamp } from '../domain/parser.js';

export class ImportValidationError extends Error {
  constructor(
    message: string,
    public readonly statusCode = 400,
  ) {
    super(message);
    this.name = 'ImportValidationError';
  }
}

export interface UploadedFileInput {
  originalName: string;
  tempPath: string;
  size: number;
}

export interface BatchImportResult {
  files: ImportSummary[];
  summary: {
    filesProcessed: number;
    totalAdded: number;
    totalDuplicates: number;
    totalInvalid: number;
    totalIssuesCreated: number;
    totalDurationMs: number;
  };
}

/**
 * Peeks up to the first 100 lines of a report file to find its earliest valid timestamp
 * without loading the file into memory.
 */
async function peekFirstTimestamp(filePath: string): Promise<string | null> {
  const stream = fs.createReadStream(filePath, { encoding: 'utf8', highWaterMark: 16 * 1024 });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  let linesRead = 0;
  try {
    for await (const line of rl) {
      linesRead += 1;
      if (line.startsWith('time:')) {
        const ts = parseValidIsoTimestamp(line.slice('time:'.length));
        if (ts) return ts;
      }
      if (linesRead >= 100) break;
    }
    return null;
  } finally {
    rl.close();
    stream.destroy();
  }
}

function isUnsafeZipPath(entryName: string): boolean {
  const normalized = entryName.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) return true;
  const parts = normalized.split('/');
  return parts.some((p) => p === '..');
}

function safeUnlink(filePath: string): void {
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // Ignore cleanup errors for already-removed temp files
  }
}

export class ImportService {
  private mutexChain: Promise<void> = Promise.resolve();

  constructor(
    private readonly repository: CrashRepository,
    private readonly config: AppConfig,
  ) {}

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.mutexChain.then(task);
    this.mutexChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async importSingleFile(file: UploadedFileInput): Promise<BatchImportResult> {
    const isZip = path.extname(file.originalName).toLowerCase() === '.zip';
    return this.importBatch([file], isZip ? 'chronological' : 'preserve');
  }

  async importBatch(
    files: UploadedFileInput[],
    orderMode: 'preserve' | 'chronological' = 'preserve',
  ): Promise<BatchImportResult> {
    if (files.length === 0) {
      throw new ImportValidationError('At least one .txt or .zip report file is required.', 400);
    }

    return this.enqueue(async () => {
      await fsp.mkdir(this.config.uploadDir, { recursive: true });
      const expandedFiles: Array<{ displayName: string; tempPath: string; ownedTemp: boolean }> = [];

      try {
        for (const f of files) {
          const ext = path.extname(f.originalName).toLowerCase();
          if (ext === '.zip') {
            const inner = await this.extractZipSafely(f.tempPath, f.originalName);
            expandedFiles.push(...inner);
          } else if (ext === '.txt' || ext === '.log' || ext === '') {
            expandedFiles.push({
              displayName: path.basename(f.originalName),
              tempPath: f.tempPath,
              ownedTemp: false,
            });
          } else {
            throw new ImportValidationError(
              `Unsupported file type "${ext}" for "${f.originalName}". Only .txt and .zip files are supported.`,
              400,
            );
          }
        }

        if (expandedFiles.length === 0) {
          throw new ImportValidationError('No .txt crash report files were found in the upload.', 400);
        }

        if (orderMode === 'chronological' && expandedFiles.length > 1) {
          const withTimes = await Promise.all(
            expandedFiles.map(async (item) => ({
              item,
              firstTime: await peekFirstTimestamp(item.tempPath),
            })),
          );
          withTimes.sort((a, b) => {
            if (a.firstTime && b.firstTime && a.firstTime !== b.firstTime) {
              return a.firstTime.localeCompare(b.firstTime);
            }
            return a.item.displayName.localeCompare(b.item.displayName, undefined, {
              numeric: true,
              sensitivity: 'base',
            });
          });
          expandedFiles.splice(
            0,
            expandedFiles.length,
            ...withTimes.map((x) => x.item),
          );
        }

        const results: ImportSummary[] = [];
        for (const item of expandedFiles) {
          console.info(`[import] Processing ${item.displayName}...`);
          const stream = fs.createReadStream(item.tempPath, {
            encoding: 'utf8',
            highWaterMark: 64 * 1024,
          });
          const summary = await this.repository.ingestStream(item.displayName, stream);
          console.info(
            `[import] Completed ${item.displayName} (#${summary.importOrder}): added=${summary.addedCount}, dup=${summary.duplicateCount}, invalid=${summary.invalidCount}, newIssues=${summary.issuesCreated}, duration=${summary.durationMs}ms`,
          );
          results.push(summary);
        }

        return {
          files: results,
          summary: {
            filesProcessed: results.length,
            totalAdded: results.reduce((acc, r) => acc + r.addedCount, 0),
            totalDuplicates: results.reduce((acc, r) => acc + r.duplicateCount, 0),
            totalInvalid: results.reduce((acc, r) => acc + r.invalidCount, 0),
            totalIssuesCreated: results.reduce((acc, r) => acc + r.issuesCreated, 0),
            totalDurationMs: results.reduce((acc, r) => acc + r.durationMs, 0),
          },
        };
      } finally {
        for (const ef of expandedFiles) {
          if (ef.ownedTemp) safeUnlink(ef.tempPath);
        }
        for (const f of files) {
          safeUnlink(f.tempPath);
        }
      }
    });
  }

  private async extractZipSafely(
    zipPath: string,
    zipName: string,
  ): Promise<Array<{ displayName: string; tempPath: string; ownedTemp: boolean }>> {
    let zip: AdmZip;
    try {
      zip = new AdmZip(zipPath);
    } catch {
      throw new ImportValidationError(`Invalid or corrupted ZIP archive "${zipName}".`, 400);
    }

    const entries = zip.getEntries();
    if (entries.length > this.config.maxZipEntries) {
      throw new ImportValidationError(
        `ZIP archive "${zipName}" exceeds maximum entry limit (${this.config.maxZipEntries}).`,
        400,
      );
    }

    let totalUncompressed = 0;
    const candidateEntries = entries.filter((entry) => {
      if (entry.isDirectory) return false;
      const name = entry.entryName.replace(/\\/g, '/');
      if (isUnsafeZipPath(name)) {
        throw new ImportValidationError(
          `Unsafe path detected inside ZIP archive "${zipName}": ${entry.entryName}`,
          400,
        );
      }
      const base = path.posix.basename(name);
      if (name.startsWith('__MACOSX/') || base.startsWith('._')) return false;
      if (path.posix.extname(base).toLowerCase() !== '.txt') return false;
      totalUncompressed += entry.header.size;
      if (totalUncompressed > this.config.maxZipUncompressedBytes) {
        throw new ImportValidationError(
          `ZIP archive "${zipName}" exceeds maximum uncompressed size limit.`,
          400,
        );
      }
      return true;
    });

    // Natural filename order (e.g. reports-week1.txt .. reports-week4.txt)
    candidateEntries.sort((a, b) =>
      path.posix
        .basename(a.entryName)
        .localeCompare(path.posix.basename(b.entryName), undefined, {
          numeric: true,
          sensitivity: 'base',
        }),
    );

    const extracted: Array<{ displayName: string; tempPath: string; ownedTemp: boolean }> = [];
    let actualBytes = 0;

    try {
      for (const entry of candidateEntries) {
        const data = entry.getData();
        actualBytes += data.byteLength;
        if (actualBytes > this.config.maxZipUncompressedBytes) {
          throw new ImportValidationError(
            `ZIP archive "${zipName}" exceeds uncompressed size limit while extracting.`,
            400,
          );
        }
        const base = path.posix.basename(entry.entryName.replace(/\\/g, '/'));
        const tempPath = path.join(
          this.config.uploadDir,
          `zip_${crypto.randomUUID().slice(0, 12)}_${base.replace(/[^a-zA-Z0-9._-]/g, '_')}`,
        );
        await fsp.writeFile(tempPath, data);
        extracted.push({
          displayName: base,
          tempPath,
          ownedTemp: true,
        });
      }
      return extracted;
    } catch (error) {
      for (const item of extracted) safeUnlink(item.tempPath);
      throw error;
    }
  }
}
