import { randomUUID } from 'node:crypto';
import {
  closeSync, fsyncSync, lstatSync, openSync, readFileSync,
  renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { isAbsolute } from 'node:path';
import { runtimeImport } from './runtime-import.mjs';
const { default: z } = await runtimeImport('@deepseek-ai/schemastery');
const { setApprovalPolicy } = await runtimeImport('@deepseek-ai/dsh-user-approval');

export const name = 'auto-review-plus-handoff';
export const inject = ['permissionPresets', 'sessions', 'approval'];
export const Config = z.object({ journalPath: z.string().required() });

const PHASES = new Set(['pending', 'complete', 'failed']);
const STATUSES = new Set(['pending', 'restoring', 'restored', 'skipped']);
const FACTS = new Set(['permission/preset', 'sandbox/mode', 'approval/policy']);
const FAILURES = new Set(['journal-write-failed', 'permission-restore-failed', 'permission-capture-failed']);

function readJournal(path) {
  let stat;
  try {
    stat = lstatSync(path);
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
  if (!stat.isFile()) throw new Error('handoff journal must be a regular file');
  let journal;
  try {
    journal = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new Error('handoff journal must contain valid JSON');
  }
  const keys = ['version', 'phase', 'sawWithdrawal', 'targets', 'failure'];
  if (journal === null || typeof journal !== 'object' || Array.isArray(journal)
    || Object.keys(journal).some((key) => !keys.includes(key))
    || journal.version !== 1 || !PHASES.has(journal.phase)
    || typeof journal.sawWithdrawal !== 'boolean' || !Array.isArray(journal.targets)
    || (journal.failure !== undefined && !FAILURES.has(journal.failure))) {
    throw new Error('handoff journal has invalid state');
  }
  const ids = new Set();
  for (const target of journal.targets) {
    if (target === null || typeof target !== 'object' || Array.isArray(target)
      || Object.keys(target).some((key) => !['sessionId', 'approval', 'status'].includes(key))
      || typeof target.sessionId !== 'string' || target.sessionId.length === 0
      || ids.has(target.sessionId) || !['ask', 'never'].includes(target.approval)
      || !STATUSES.has(target.status)) {
      throw new Error('handoff journal has invalid target permissions');
    }
    ids.add(target.sessionId);
  }
  return journal;
}

function writeJournal(path, journal) {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  let descriptor;
  try {
    descriptor = openSync(temporary, 'wx', 0o600);
    writeFileSync(descriptor, `${JSON.stringify(journal, null, 2)}\n`);
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    renameSync(temporary, path);
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
    try {
      unlinkSync(temporary);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
}

/** Keep captured Auto Sessions paused until replacement registration restores their approval policies. */
export function apply(ctx, config) {
  const path = config.journalPath;
  if (!isAbsolute(path)) throw new Error('handoff journalPath must be absolute');
  const loaded = readJournal(path);
  const journal = loaded ?? { version: 1, phase: 'pending', sawWithdrawal: false, targets: [] };
  const targets = new Map(journal.targets.map((target) => [target.sessionId, target]));
  let restoring;
  let closing = false;

  const persist = () => writeJournal(path, journal);
  const failed = (code) => {
    journal.phase = 'failed';
    journal.failure = code;
    try {
      persist();
    } catch {
      ctx.logger.error('Auto permission handoff journal could not be written; captured Sessions remain paused.');
    }
    ctx.logger.error(`Auto permission handoff failed (${code}); captured Sessions remain paused.`);
  };
  const approvalOf = (session) => ctx.approval.overrideOf(session) ?? ctx.approval.config.policy ?? 'ask';
  const capture = (session, updateApproval = false, write = true) => {
    if (journal.phase !== 'pending' || journal.sawWithdrawal) return;
    if (ctx.permissionPresets.current(session) !== 'auto') return;
    const approval = approvalOf(session);
    const target = targets.get(session.id);
    if (target !== undefined) {
      if (!updateApproval || target.approval === approval) return;
      target.approval = approval;
    } else {
      const target = { sessionId: session.id, approval, status: 'pending' };
      targets.set(session.id, target);
      journal.targets.push(target);
    }
    if (write) persist();
  };
  const captureSafely = (session, updateApproval = false) => {
    try {
      capture(session, updateApproval);
    } catch {
      failed('permission-capture-failed');
    }
  };

  const restore = () => {
    if (restoring !== undefined) return restoring;
    restoring = (async () => {
      for (const target of journal.targets) {
        if (closing || journal.phase !== 'pending') return;
        if (target.status === 'restored' || target.status === 'skipped') continue;
        const session = ctx.sessions.get(target.sessionId);
        if (session === undefined) {
          target.status = 'skipped';
          persist();
          continue;
        }
        const current = ctx.permissionPresets.current(session);
        const interrupted = target.status === 'restoring' && current === 'auto';
        if (current !== 'danger-full-access' && !interrupted) {
          target.status = 'skipped';
          persist();
          continue;
        }
        target.status = 'restoring';
        persist();
        if (current === 'danger-full-access') ctx.permissionPresets.set(session, 'auto');
        if (ctx.approval.overrideOf(session) !== target.approval) {
          setApprovalPolicy(session, target.approval);
        }
        await ctx.parallel(session, 'session/flush', session);
        target.status = 'restored';
        persist();
      }
      if (closing || journal.phase !== 'pending') return;
      journal.phase = 'complete';
      persist();
    })().catch(() => {
      failed('permission-restore-failed');
    });
    return restoring;
  };
  const catalogChanged = () => {
    if (closing || journal.phase !== 'pending') return;
    try {
      if (!ctx.permissionPresets.names.includes('auto')) {
        if (!journal.sawWithdrawal) {
          journal.sawWithdrawal = true;
          persist();
        }
        return;
      }
      if (journal.sawWithdrawal) return restore();
    } catch {
      failed('journal-write-failed');
    }
  };

  ctx.effect(function* () {
    yield ctx.on('tools/pre-execute', (exec, next) => {
      if (journal.phase !== 'complete' && targets.has(exec.agent?.session.id)) return { kind: 'cancel' };
      return next();
    }, { prepend: true });
    yield ctx.on('session/created', (session) => captureSafely(session));
    yield ctx.on('session/event', (session, event) => {
      if (FACTS.has(event.type)) captureSafely(session, event.type === 'approval/policy');
    });
    yield ctx.on('permission-presets/catalog-changed', catalogChanged);
    yield async () => {
      closing = true;
      await restoring;
    };
  }, 'Auto permission handoff lifecycle');

  if (journal.phase === 'pending' && !journal.sawWithdrawal) {
    try {
      for (const session of ctx.sessions.list()) capture(session, false, false);
      persist();
    } catch {
      failed('permission-capture-failed');
    }
  }
  catalogChanged();
}
