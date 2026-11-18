import { readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.env.DSH_TEST_RUNTIME
  ?? resolve(dirname(realpathSync(process.argv[1])), '..');
const manifest = join(root, 'package.json');
if (JSON.parse(readFileSync(manifest, 'utf8')).name !== '@deepseek-ai/dsh') {
  throw new Error('installation helpers require the DSH launcher or DSH_TEST_RUNTIME');
}
const installedRequire = createRequire(manifest);

/** Resolve private installation helpers against the already running host's public package entries. */
export function runtimeImport(specifier) {
  return import(runtimeResolve(specifier));
}

export function runtimeResolve(specifier) {
  return pathToFileURL(installedRequire.resolve(specifier)).href;
}
