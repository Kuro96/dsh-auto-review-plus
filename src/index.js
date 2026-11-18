import z from '@deepseek-ai/schemastery';
import { installReviewer } from './reviewer.js';
import { installNewSessionDefault } from './defaults.js';

export const name = 'auto-review-plus';
export const inject = ['approval', 'llm', 'permissionPresets', 'sessions', 'tools', 'workingDirectory'];
export const Config = z.object({
  defaultForNewSessions: z.boolean().default(true).description(
    'Select Auto review for newly created top-level sessions. Existing and inherited permissions remain in effect.',
  ).volatile(),
});

/** Mount the independent Auto reviewer and its configurable new-session default. */
export function apply(ctx, config) {
  if (ctx.permissionPresets.names.includes('auto')) {
    throw new Error('Auto review is already provided by another plugin; disable that reviewer before enabling Auto review Plus.');
  }
  installReviewer(ctx);
  installNewSessionDefault(ctx, () => config.defaultForNewSessions.get());
}
