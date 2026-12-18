import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { NextFunction, Request, Response, Router } from 'express';
import multer from 'multer';
import { AppConfig } from '../config.js';
import { CrashRepository } from '../db/repository.js';
import { ImportService } from '../services/importService.js';
import {
  HttpError,
  parseCrashedFilter,
  parseIssueSort,
  parseIssueStatusFilter,
  parsePositiveInt,
  parseSortOrder,
} from './validation.js';

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void> | void,
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export function createApiRouter(
  repository: CrashRepository,
  importService: ImportService,
  config: AppConfig,
): Router {
  const router = Router();

  fs.mkdirSync(config.uploadDir, { recursive: true });

  const storage = multer.diskStorage({
    destination: (_req, _file, cb) => {
      fs.mkdirSync(config.uploadDir, { recursive: true });
      cb(null, config.uploadDir);
    },
    filename: (_req, file, cb) => {
      const safeBase = path.basename(file.originalname).replace(/[^a-zA-Z0-9._-]/g, '_');
      cb(null, `${Date.now()}_${crypto.randomUUID().slice(0, 8)}_${safeBase}`);
    },
  });

  const upload = multer({
    storage,
    limits: {
      fileSize: config.maxUploadBytes,
      files: 20,
    },
  });

  router.get('/health', (_req, res) => {
    res.json({
      ok: true,
      data: {
        status: 'healthy',
        database: 'connected',
        uptimeSeconds: Math.round(process.uptime()),
        maxUploadMb: Math.round(config.maxUploadBytes / (1024 * 1024)),
      },
    });
  });

  router.post(
    '/import',
    upload.single('file'),
    asyncHandler(async (req, res) => {
      const file = req.file;
      if (!file) {
        throw new HttpError(400, 'No file uploaded. Expected multipart field "file".', 'MISSING_FILE');
      }
      const result = await importService.importSingleFile({
        originalName: file.originalname,
        tempPath: file.path,
        size: file.size,
      });
      res.status(201).json({ ok: true, data: result });
    }),
  );

  router.post(
    '/import/batch',
    upload.array('files', 20),
    asyncHandler(async (req, res) => {
      const uploaded = (req.files as Express.Multer.File[] | undefined) ?? [];
      if (uploaded.length === 0) {
        throw new HttpError(400, 'No files uploaded. Expected multipart field "files".', 'MISSING_FILES');
      }
      const orderMode =
        String(req.body?.orderMode ?? req.query.orderMode ?? 'preserve').toLowerCase() === 'chronological'
          ? 'chronological'
          : 'preserve';

      const result = await importService.importBatch(
        uploaded.map((f) => ({
          originalName: f.originalname,
          tempPath: f.path,
          size: f.size,
        })),
        orderMode,
      );
      res.status(201).json({ ok: true, data: result });
    }),
  );

  router.get(
    '/dashboard',
    asyncHandler((_req, res) => {
      const data = repository.getDashboard();
      res.json({ ok: true, data });
    }),
  );

  router.get(
    '/issues',
    asyncHandler((req, res) => {
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      const status = parseIssueStatusFilter(req.query.status);
      const sort = parseIssueSort(req.query.sort);
      const defaultOrder = sort === 'first_seen' ? 'asc' : 'desc';
      const order = parseSortOrder(req.query.order, defaultOrder);
      const page = parsePositiveInt(req.query.page, 1, 10000, 'page');
      const pageSize = parsePositiveInt(req.query.pageSize, 25, 100, 'pageSize');

      const data = repository.listIssues({ search, status, sort, order, page, pageSize });
      res.json({ ok: true, data });
    }),
  );

  router.get(
    '/issues/:id',
    asyncHandler((req, res) => {
      const id = String(req.params.id ?? '').trim();
      if (!id) {
        throw new HttpError(400, 'Issue ID is required.', 'VALIDATION_ERROR');
      }
      const issue = repository.getIssueById(id);
      if (!issue) {
        throw new HttpError(404, `Issue "${id}" was not found.`, 'NOT_FOUND');
      }
      res.json({ ok: true, data: issue });
    }),
  );

  router.get(
    '/issues/:id/reports',
    asyncHandler((req, res) => {
      const id = String(req.params.id ?? '').trim();
      if (!id) {
        throw new HttpError(400, 'Issue ID is required.', 'VALIDATION_ERROR');
      }
      const page = parsePositiveInt(req.query.page, 1, 100000, 'page');
      const pageSize = parsePositiveInt(req.query.pageSize, 20, 100, 'pageSize');
      const release = typeof req.query.release === 'string' ? req.query.release : undefined;
      const crashed = parseCrashedFilter(req.query.crashed);
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;

      const reports = repository.getIssueReports(id, { page, pageSize, release, crashed, search });
      if (!reports) {
        throw new HttpError(404, `Issue "${id}" was not found.`, 'NOT_FOUND');
      }
      res.json({ ok: true, data: reports });
    }),
  );

  router.get(
    '/imports',
    asyncHandler((req, res) => {
      const order = parseSortOrder(req.query.order, 'desc');
      const items = repository.listImports(order);
      res.json({ ok: true, data: { items, total: items.length } });
    }),
  );

  router.post(
    '/reset',
    asyncHandler((_req, res) => {
      repository.resetAll();
      console.info('[reset] All crash categorisation state, reports, and import history cleared.');
      res.json({
        ok: true,
        data: {
          message: 'All issues, reports, fingerprints, and import history have been cleared.',
        },
      });
    }),
  );

  return router;
}
