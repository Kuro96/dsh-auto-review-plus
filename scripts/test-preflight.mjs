import { existsSync } from 'node:fs';

for (const file of ['../tests/runtime-hook.mjs', '../tests/temperature.test.mjs', '../fixtures/scripted-model.mjs']) {
  if (!existsSync(new URL(file, import.meta.url))) {
    console.error('Tests require a source checkout with the tests and fixtures directories.');
    process.exitCode = 1;
    break;
  }
}
