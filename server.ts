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
    const assetsDir = `${path.resolve(distDir, 'assets')}${path.sep}`;
    app.use(
      express.static(distDir, {
        index: false,
        setHeaders: (res, filePath) => {
          if (filePath.startsWith(assetsDir)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      }),
    );
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) return next();
      res.sendFile(indexPath);
    });
  }

  app.listen(config.port, '0.0.0.0', () => {
    console.log(
      `OfferTrust server listening on http://0.0.0.0:${config.port} (env=${config.nodeEnv}, db=${productionRepo.driverName}, storage=${storage.driverName})`,
    );

    if (config.isProduction) {
      Promise.all([
        productionRepo.checkHealth(),
        storage.checkHealth(),
      ])
        .then(([dbHealth, storageHealth]) => {
          if (!dbHealth.ok) {
            console.warn(`[STARTUP ADVISORY] Database health check: ${dbHealth.message}`);
          } else {
            console.log(`[STARTUP OK] Database connection verified (${dbHealth.driver}).`);
          }
          if (!storageHealth.ok) {
            console.warn(`[STARTUP ADVISORY] Storage health check: ${storageHealth.message}`);
          } else {
            console.log(`[STARTUP OK] Storage connection verified (${storageHealth.driver}).`);
          }
        })
        .catch((err) => {
          console.warn(`[STARTUP ADVISORY] Health check error:`, err);
        });
    }
  });
}

startServer().catch((err) => {
  console.error('Failed to start OfferTrust server:', err instanceof Error ? err.message : err);
  process.exit(1);
});
