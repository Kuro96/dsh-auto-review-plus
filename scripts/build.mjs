import { cpSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = fileURLToPath(new URL('../', import.meta.url));
const source = join(root, 'src');
const output = join(root, 'lib');
mkdirSync(output, { recursive: true });
for (const name of readdirSync(source)) {
  if (!name.endsWith('.js')) continue;
  const path = join(source, name);
  execFileSync(process.execPath, ['--check', path], { stdio: 'inherit' });
  cpSync(path, join(output, name));
}
console.log('Built standalone ESM plugin with external DSH peers.');
