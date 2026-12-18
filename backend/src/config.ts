import path from 'node:path';

export interface AppConfig {
  port: number;
  dbPath: string;
  uploadDir: string;
  maxUploadBytes: number;
  maxZipUncompressedBytes: number;
  maxZipEntries: number;
  corsOrigin: string;
}

export function loadConfig(): AppConfig {
  const port = Number(process.env.PORT ?? 3001);
  const maxUploadMb = Number(process.env.MAX_UPLOAD_MB ?? 100);
  const maxZipMb = Number(process.env.MAX_ZIP_UNCOMPRESSED_MB ?? 250);
  const maxZipEntries = Number(process.env.MAX_ZIP_ENTRIES ?? 50);

  return {
    port: Number.isFinite(port) && port > 0 ? port : 3001,
    dbPath: path.resolve(process.env.DB_PATH ?? path.join(process.cwd(), 'data', 'crash_categoriser.db')),
    uploadDir: path.resolve(process.env.UPLOAD_DIR ?? path.join(process.cwd(), 'uploads')),
    maxUploadBytes: (Number.isFinite(maxUploadMb) && maxUploadMb > 0 ? maxUploadMb : 100) * 1024 * 1024,
    maxZipUncompressedBytes: (Number.isFinite(maxZipMb) && maxZipMb > 0 ? maxZipMb : 250) * 1024 * 1024,
    maxZipEntries: Number.isFinite(maxZipEntries) && maxZipEntries > 0 ? maxZipEntries : 50,
    corsOrigin: process.env.CORS_ORIGIN ?? '*',
  };
}
