import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import compression from 'compression';
import { existsSync } from 'node:fs';
import { join, sep } from 'node:path';
import { AppModule } from './app.module';
import { shield } from './common/shield';

export async function createApp(quiet = false) {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
    ...(quiet ? { logger: false as const } : {}),
  });
  app.setGlobalPrefix('api');
  app.disable('x-powered-by');
  app.set('etag', false); // for /api only; static files keep theirs
  app.use(compression());
  // Set TRUST_PROXY=1 when running behind one reverse proxy, so rate limits see the real visitor.
  if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY));
  shield(app);
  // Once the web app is built, the API serves it too, so there is a single thing to deploy.
  const web = join(__dirname, '../../web/dist');
  if (existsSync(join(web, 'index.html'))) {
    // Files in /assets get a new name when they change, so browsers may keep them for a year. Everything else is checked each time.
    app.useStaticAssets(web, {
      index: false,
      setHeaders: (res: Response, path: string) => {
        res.setHeader('Cache-Control', path.includes(`${sep}assets${sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    });
    app.use((req: Request, res: Response, next: NextFunction) =>
      ['GET', 'HEAD'].includes(req.method) && !req.path.startsWith('/api')
        ? /^\/assets\//.test(req.path)
          ? res.status(404).end()
          : res.setHeader('Cache-Control', 'no-cache').sendFile(join(web, 'index.html'))
        : next(),
    );
  }
  app.enableShutdownHooks();
  return app;
}
