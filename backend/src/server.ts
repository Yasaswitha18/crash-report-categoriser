import { createApp } from './app.js';

const { app, db, config } = createApp();

const server = app.listen(config.port, () => {
  console.info(
    `[server] Crash Report Categoriser API listening on http://localhost:${config.port}`,
  );
  console.info(`[server] SQLite database: ${config.dbPath}`);
});

function shutdown(signal: string): void {
  console.info(`[server] Received ${signal}, shutting down gracefully...`);
  server.close(() => {
    try {
      db.close();
    } catch {
      // Ignore close error
    }
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
