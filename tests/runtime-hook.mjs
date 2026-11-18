import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';

function installedRuntime() {
  if (process.env.DSH_TEST_RUNTIME) {
    const path = resolve(process.env.DSH_TEST_RUNTIME);
    return path.endsWith('package.json') ? path : join(path, 'package.json');
  }
  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    const executable = join(directory, 'dsh');
    if (!existsSync(executable)) continue;
    const manifest = resolve(dirname(realpathSync(executable)), '..', 'package.json');
    if (existsSync(manifest) && JSON.parse(readFileSync(manifest, 'utf8')).name === '@deepseek-ai/dsh') return manifest;
  }
  throw new Error('Set DSH_TEST_RUNTIME to the installed @deepseek-ai/dsh directory before running plugin tests.');
}

const manifest = installedRuntime();
process.env.DSH_TEST_RUNTIME = dirname(manifest);
const runtimeURL = pathToFileURL(manifest).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('@deepseek-ai/')) {
      return nextResolve(specifier, { ...context, parentURL: runtimeURL });
    }
    return nextResolve(specifier, context);
  },
});
