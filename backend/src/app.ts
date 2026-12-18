import { DatabaseSync } from 'node:sqlite';
import cors from 'cors';
import express, { Express, NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { createApiRouter } from './api/routes.js';
import { HttpError } from './api/validation.js';
import { AppConfig, loadConfig } from './config.js';
import { openDatabase } from './db/client.js';
import { CrashRepository } from './db/repository.js';
import { ImportService, ImportValidationError } from './services/importService.js';

export interface AppContext {
  app: Express;
  db: DatabaseSync;
  repository: CrashRepository;
  importService: ImportService;
  config: AppConfig;
}

export function createApp(customConfig?: Partial<AppConfig>): AppContext {
  const config: AppConfig = { ...loadConfig(), ...customConfig };
  const db = openDatabase(config.dbPath);
  const repository = new CrashRepository(db);
  const importService = new ImportService(repository, config);

  const app = express();
  app.use(
    cors({
      origin: config.corsOrigin === '*' ? true : config.corsOrigin,
    }),
  );
  app.use(express.json({ limit: '1mb' }));

  app.use('/api', createApiRouter(repository, importService, config));

  app.use((_req, res) => {
    res.status(404).json({
      ok: false,
      error: {
        code: 'NOT_FOUND',
        message: 'Endpoint not found.',
      },
    });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.statusCode).json({
        ok: false,
        error: {
          code: err.code,
          message: err.message,
        },
      });
      return;
    }

    if (err instanceof ImportValidationError) {
      res.status(err.statusCode).json({
        ok: false,
        error: {
          code: 'IMPORT_VALIDATION_ERROR',
          message: err.message,
        },
      });
      return;
    }

    if (err instanceof multer.MulterError) {
      const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      res.status(status).json({
        ok: false,
        error: {
          code: err.code,
          message:
            err.code === 'LIMIT_FILE_SIZE'
              ? `Uploaded file exceeds configured maximum size (${Math.round(config.maxUploadBytes / (1024 * 1024))} MB).`
              : err.message,
        },
      });
      return;
    }

    console.error('[error] Unhandled server error:', err);
    res.status(500).json({
      ok: false,
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected internal error occurred while processing your request.',
      },
    });
  });

  return { app, db, repository, importService, config };
}
