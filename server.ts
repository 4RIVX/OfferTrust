import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createApp } from './server/app.ts';
import { loadServerConfig, validateServerConfig } from './server/config.ts';

async function startServer() {
  const config = loadServerConfig();
  validateServerConfig(config);

  const { app, storage, productionRepo } = createApp({ config });

  if (config.isProduction) {
    const [dbHealth, storageHealth] = await Promise.all([
      productionRepo.checkHealth(),
      storage.checkHealth(),
    ]);
    if (!dbHealth.ok) {
      throw new Error(`Startup database verification failed: ${dbHealth.message}`);
    }
    if (!storageHealth.ok) {
      throw new Error(`Startup storage verification failed: ${storageHealth.message}`);
    }
  }

  if (!config.isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    const indexPath = path.join(distDir, 'index.html');
    if (!fs.existsSync(indexPath)) {
      throw new Error('Production frontend build missing (dist/index.html). Run npm run build.');
    }
    app.use(express.static(distDir, { index: false }));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) return next();
      res.sendFile(indexPath);
    });
  }

  app.listen(config.port, '0.0.0.0', () => {
    console.log(
      `OfferTrust server listening on http://0.0.0.0:${config.port} (env=${config.nodeEnv}, db=${productionRepo.driverName}, storage=${storage.driverName})`,
    );
  });
}

startServer().catch((err) => {
  console.error('Failed to start OfferTrust server:', err instanceof Error ? err.message : err);
  process.exit(1);
});
