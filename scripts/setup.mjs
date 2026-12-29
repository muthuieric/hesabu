import { execSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
const run = (c) => {
  console.log(`\n> ${c}`);
  execSync(c, { stdio: 'inherit' });
};
if (Number(process.versions.node.split('.')[0]) < 22) {
  console.error('Node.js 22 or newer is needed.');
  process.exit(1);
}
if (!existsSync('api/.env')) copyFileSync('api/.env.example', 'api/.env');
const text = readFileSync('api/.env', 'utf8');
if (!/^APP_SECRET=.+/m.test(text)) {
  const line = `APP_SECRET=${randomBytes(32).toString('hex')}`;
  writeFileSync(
    'api/.env',
    /^APP_SECRET=\s*$/m.test(text)
      ? text.replace(/^APP_SECRET=\s*$/m, line)
      : `${text.trimEnd()}\n\n# Protects saved M-Pesa and KRA keys. Keep a copy.\n${line}\n`,
  );
}
// Version 0.8 arranged the web app into folders. Copying it over an older version leaves the old files behind, so they are removed.
for (const f of readdirSync('web/src').filter((f) => /\.(tsx?|css)$/.test(f) && f !== 'main.tsx')) rmSync(`web/src/${f}`);
for (const f of readdirSync('web/src/pages').filter((f) => f.endsWith('.tsx'))) rmSync(`web/src/pages/${f}`);
rmSync('api/dist', { recursive: true, force: true });
run('npm ci --prefix api');
run('npm ci --prefix web');
run('npm run build');
run('npm run migrate');
run('npm run seed');
const port = /^PORT=(\d+)/m.exec(readFileSync('api/.env', 'utf8'))?.[1] ?? '4000';
console.log(`\nReady. Run "npm start" and open http://localhost:${port}`);
