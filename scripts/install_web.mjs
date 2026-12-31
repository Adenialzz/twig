import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const marker = 'web/node_modules/.sspace-dependencies.sha256';
const hash = createHash('sha256');
for (const path of ['web/package.json', 'web/package-lock.json']) {
  hash.update(readFileSync(path));
}
const fingerprint = hash.digest('hex');

if (
  process.argv.includes('--force') ||
  !existsSync(marker) ||
  readFileSync(marker, 'utf8') !== fingerprint
) {
  execFileSync('npm', ['--prefix', 'web', 'ci'], { stdio: 'inherit' });
  writeFileSync(marker, fingerprint);
}
