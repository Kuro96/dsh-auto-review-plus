import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { Context } from '@deepseek-ai/cordis';
import { LlmRuntime } from '@deepseek-ai/dsh-llm';

export const name = 'auto-review-plus-scripted-model';
export const inject = ['llm', 'sessions', 'permissionPresets', 'approval', 'tools', 'workingDirectory'];

function* textResponse(text) {
  yield { type: 'block-start', index: 0, blockType: 'text' };
  yield { type: 'text-delta', index: 0, text };
  yield { type: 'block-end', index: 0, block: { type: 'text', text } };
  yield { type: 'finish', reason: { kind: 'stop' } };
}

function* writeCall(index, target) {
  const id = `plus-loader-write-${index}`;
  const args = JSON.stringify({ file_path: target, content: `written ${target}\n` });
  yield { type: 'block-start', index: 0, blockType: 'tool-call' };
  yield { type: 'tool-call-delta', index: 0, id, name: 'write', argumentsDelta: args };
  yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: 'write', arguments: args } };
  yield { type: 'finish', reason: { kind: 'tool-calls' } };
}

/** Script provider responses while the installed executor owns every tool effect. */
export function apply(ctx) {
  const reportPath = process.env.DSH_PLUS_TEST_REPORT;
  assert.ok(reportPath, 'the loader fixture requires an isolated report destination');
  const pluginRequire = createRequire(process.env.DSH_PLUS_TEST_PLUGIN_URL);
  const report = {
    coreImportURL: import.meta.resolve('@deepseek-ai/dsh-llm'),
    pluginCoreImportURL: pathToFileURL(pluginRequire.resolve('@deepseek-ai/dsh-llm')).href,
    cordisImportURL: import.meta.resolve('@deepseek-ai/cordis'),
    pluginCordisImportURL: pathToFileURL(pluginRequire.resolve('@deepseek-ai/cordis')).href,
    canonicalLlmInstance: ctx.llm instanceof LlmRuntime,
    canonicalContextInstance: ctx instanceof Context,
    requests: [], created: [], permissions: [], results: [],
  };
  const persist = () => writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  const mainSteps = new Map();
  let rejectedTemperature = false;
  ctx.on('agent/created', ({ agent, source }) => {
    report.created.push({ sessionId: agent.session.id, source, permission: ctx.permissionPresets.current(agent.session) });
    persist();
  });
  ctx.on('session/event', (session, event) => {
    if (event.type === 'permission/preset' || event.type === 'approval/policy') {
      report.permissions.push({ sessionId: session.id, type: event.type, data: event.data });
      persist();
    }
    if (event.type === 'tool/result') {
      report.results.push({
        sessionId: session.id,
        callId: event.data.message.toolCallId,
        isError: event.data.message.isError === true,
        error: event.data.error ?? null,
      });
      persist();
    }
  });
  ctx.on('llm/stream', async function* (options, next) {
    const session = ctx.sessions.get(options.sessionId);
    assert.ok(session, 'every scripted request belongs to a live Session');
    const request = {
      provider: options.provider, model: options.model,
      sessionId: options.sessionId, purpose: options.purpose ?? null,
      hasTemperature: Object.hasOwn(options, 'temperature'),
      temperature: options.temperature ?? null,
      permission: ctx.permissionPresets.current(session),
      approval: ctx.approval.overrideOf(session),
    };
    report.requests.push(request);
    if (options.purpose === 'auto-review') {
      assert.ok(options.system?.startsWith('REVIEW_POLICY\n'));
      const pending = options.messages.at(-1)?.content.map(block => block.type === 'text' ? block.text : '').join('') ?? '';
      request.target = ['allowed-a.txt', 'allowed-b.txt', 'denied.txt'].find(target => pending.includes(target));
      assert.ok(request.target, 'the review names one scripted pending write');
      request.messages = JSON.stringify(options.messages);
      if (!rejectedTemperature) {
        assert.equal(options.temperature, 0, 'the first review probes temperature zero');
        rejectedTemperature = true;
        request.decision = 'unsupported';
        persist();
        yield { type: 'finish', reason: { kind: 'error', failure: {
          code: 'PI_AI_ERROR', message: '{"detail":"Unsupported parameter: temperature"}',
        } } };
        return;
      }
      assert.equal(Object.hasOwn(options, 'temperature'), false, 'later reviews omit the rejected option');
      request.decision = request.target === 'denied.txt' ? 'deny' : 'allow';
      persist();
      yield* textResponse(request.decision === 'deny'
        ? '{"risk":"high","decision":"deny","reason":"The fixture classifies this target as high risk."}'
        : '{"risk":"low","decision":"allow"}');
      return;
    }
    if (options.purpose !== undefined) {
      request.decision = 'delegated';
      persist();
      yield* next();
      return;
    }
    const step = mainSteps.get(session.id) ?? 0;
    mainSteps.set(session.id, step + 1);
    request.step = step;
    assert.ok(step <= 3, 'the scripted conversation has exactly four main calls');
    if (step < 3) {
      assert.ok(options.tools?.some(tool => tool.name === 'write'), 'the real write tool is advertised');
      request.target = ['allowed-a.txt', 'allowed-b.txt', 'denied.txt'][step];
      persist();
      yield* writeCall(step, request.target);
      return;
    }
    persist();
    yield* textResponse('Auto review Plus loader fixture completed.');
  }, { prepend: true });
  persist();
}
