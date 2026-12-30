import type { NestExpressApplication } from '@nestjs/platform-express';
import { json, raw, type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { env } from '../env';
import { CDN } from './cloudinary';

const SAFE = ['GET', 'HEAD', 'OPTIONS'];
const host = (u: string) => {
  try {
    return new URL(u).host;
  } catch {
    return '';
  }
};

/** Everything that stands between the internet and the app: headers, size limits, and refusing requests that other websites cause. */
export function shield(app: NestExpressApplication) {
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          scriptSrcAttr: ["'none'"],
          styleSrc: ["'self'"],
          styleSrcAttr: ["'unsafe-inline'"],
          imgSrc: ["'self'", 'data:', 'blob:', CDN()],
          fontSrc: ["'self'"],
          connectSrc: ["'self'"],
          workerSrc: ["'self'"],
          manifestSrc: ["'self'"],
          objectSrc: ["'none'"],
          baseUri: ["'none'"],
          formAction: ["'self'"],
          frameAncestors: ["'none'"],
          ...(env.secureCookie ? { upgradeInsecureRequests: [] } : {}),
        },
      },
      frameguard: { action: 'deny' },
      strictTransportSecurity: env.secureCookie,
    }),
  );
  app.use((_: Request, res: Response, next: NextFunction) => {
    res.setHeader('Permissions-Policy', 'camera=(self), geolocation=(), microphone=(), payment=(), usb=()');
    next();
  });
  // Business figures are never written to a browser's disk, which matters on shared computers.
  app.use('/api', (_: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  /** A change must come from Hesabu's own pages. Safaricom's messages have no page behind them, and carry their own secret instead. */
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    if (SAFE.includes(req.method) || req.path.startsWith('/hooks/')) return next();
    const from = req.headers.origin,
      ours = [req.headers.host, host(env.publicUrl), ...(env.production ? [] : ['localhost:5173'])];
    if (req.headers['sec-fetch-site'] === 'cross-site' || (from && !ours.includes(host(from) || 'none')))
      return res.status(403).json({ message: 'This request came from another website, so it was refused.' });
    next();
  });

  // Large messages are only read where they are expected, so a stranger cannot fill the memory.
  app.use(['/api/banking', '/api/import'], json({ limit: '4mb' })); // a 5,000-row bank statement, or a long list of customers
  app.use(['/api/files', '/api/orgs/current/logo'], raw({ type: ['image/*', 'application/pdf'], limit: '5mb' }));
  // Paystack signs the exact bytes it sent, so they are kept beside the parsed message.
  app.use(
    '/api/hooks',
    json({ limit: '100kb', verify: (req: IncomingMessage & { raw?: Buffer }, _: ServerResponse, bytes: Buffer) => void (req.raw = bytes) }),
  );
  app.use('/api', json({ limit: '400kb' }));
}
