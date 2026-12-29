// Backups on your own computer. They need no server and cost nothing.
//   npm run backup                 one backup now, into the backups folder
//   npm run backup -- --daily      one every day at 13:00 while the computer is on
//   npm run restore -- <file>      puts a backup back
// To keep them away from this computer, set BACKUP_DIR in api/.env to a folder that Google Drive, Dropbox or a USB disk copies.
import { execFileSync, spawnSync } from 'node:child_process';
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync, appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { join, resolve } from 'node:path';

if (!existsSync('api/.env')) {
  console.error('Run "npm run setup" first.');
  process.exit(1);
}
process.loadEnvFile('api/.env');
const [what, ...args] = process.argv.slice(2),
  KEEP = 30,
  MARK = Buffer.from('HESABU1\n'),
  url = new URL(process.env.ADMIN_DATABASE_URL);
const dir = resolve(process.env.BACKUP_DIR || 'backups');
let password = process.env.BACKUP_PASSWORD;
if (!password) {
  password = randomBytes(18).toString('base64url');
  appendFileSync(
    'api/.env',
    `\n# Opens your backups. Write it down somewhere away from this computer, because a backup is useless without it.\nBACKUP_PASSWORD=${password}\n`,
  );
  console.log(`A backup password was made and saved in api/.env:\n\n  ${password}\n\nWrite it down somewhere away from this computer.\n`);
}
/** Uses PostgreSQL's own tools if they are here, and otherwise the ones inside the database container. */
const has =
  spawnSync('pg_dump', ['--version']).status === 0 &&
  Number(/\d+/.exec(execFileSync('pg_dump', ['--version']).toString().split(')')[1])?.[0]) >= 16;
const pg = (tool, more, input) => {
  const at = ['-U', decodeURIComponent(url.username), '-d', url.pathname.slice(1)],
    o = { input, maxBuffer: 4e9, stdio: [input ? 'pipe' : 'ignore', 'pipe', 'inherit'] };
  return has
    ? execFileSync(tool, ['-h', url.hostname, '-p', url.port || '5432', ...at, ...more], {
        ...o,
        env: { ...process.env, PGPASSWORD: decodeURIComponent(url.password) },
      })
    : execFileSync('docker', ['compose', 'exec', '-T', 'db', tool, ...at, ...more], o);
};
const key = (salt) => scryptSync(password, salt, 32, { N: 65536, r: 8, p: 1, maxmem: 128 * 1024 * 1024 });
function lock(plain) {
  const salt = randomBytes(16),
    iv = randomBytes(12),
    c = createCipheriv('aes-256-gcm', key(salt), iv),
    body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([MARK, salt, iv, c.getAuthTag(), body]);
}
function unlock(b) {
  if (!b.subarray(0, 8).equals(MARK)) throw new Error('This is not a Hesabu backup file.');
  const d = createDecipheriv('aes-256-gcm', key(b.subarray(8, 24)), b.subarray(24, 36));
  d.setAuthTag(b.subarray(36, 52));
  try {
    return Buffer.concat([d.update(b.subarray(52)), d.final()]);
  } catch {
    throw new Error('The backup password in api/.env does not open this file, or the file is damaged.');
  }
}

function backup() {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const plain = pg('pg_dump', ['--format=custom']);
  if (plain.subarray(0, 5).toString() !== 'PGDMP') throw new Error('The backup is not complete.');
  const file = join(dir, `hesabu-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}.backup`),
    sealed = lock(plain);
  if (!unlock(sealed).equals(plain)) throw new Error('The backup could not be read back.');
  writeFileSync(`${file}.part`, sealed, { mode: 0o600 });
  renameSync(`${file}.part`, file);
  console.log(`Backup written: ${file} (${(sealed.length / 1024).toFixed(0)} KB)`);
  const old = readdirSync(dir)
    .filter((f) => /^hesabu-.*\.backup$/.test(f))
    .sort()
    .slice(0, -KEEP); // the newest 30 stay
  for (const f of old) unlinkSync(join(dir, f));
}
async function restore(file) {
  if (!file || !existsSync(file)) throw new Error(`Give the file to restore, such as: npm run restore -- ${join(dir, 'hesabu-….backup')}`);
  const plain = unlock(readFileSync(file)),
    ask = createInterface({ input: process.stdin, output: process.stdout });
  const a = await ask.question(
    `This replaces ALL current data with the backup from ${statSync(file).mtime.toLocaleString('en-GB')}. Stop Hesabu first.\nType RESTORE to go on: `,
  );
  ask.close();
  if (a !== 'RESTORE') return console.log('Nothing was changed.');
  backup(); // the current data first, in case you change your mind
  pg('pg_restore', ['--clean', '--if-exists', '--single-transaction', '--exit-on-error'], plain);
  console.log('Restored. Run "npm run setup" if the backup came from an older version, then "npm start".');
}
function daily() {
  const line = `0 13 * * * cd ${JSON.stringify(process.cwd())} && ${JSON.stringify(process.execPath)} scripts/backup.mjs now >> ${JSON.stringify(join(dir, 'backup.log'))} 2>&1 # hesabu`;
  const now = spawnSync('crontab', ['-l']);
  execFileSync('crontab', ['-'], {
    input: `${(now.status === 0 ? now.stdout.toString() : '')
      .split('\n')
      .filter((l) => l && !l.endsWith('# hesabu'))
      .concat(line)
      .join('\n')}\n`,
  });
  console.log(
    'A backup is now made every day at 13:00 while this computer is on. To stop it, run "crontab -e" and remove the line that ends in # hesabu.',
  );
}
try {
  if (what === 'restore') await restore(args[0]);
  else {
    backup();
    if (args.includes('--daily')) daily();
  }
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
