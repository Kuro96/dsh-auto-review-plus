import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ReviewProviderFailure, isTemperatureRejection, reviewWithTemperature } from '../src/temperature.js';

const unsupported = "Unsupported parameter: 'temperature' is not supported with this model.";
const defaultOnly = "Unsupported value: 'temperature' does not support 0 with this model. Only the default (1) value is supported.";
const observedDetail = JSON.stringify({ detail: 'Unsupported parameter: temperature' });
const reason = (message = unsupported, code = 'PI_AI_ERROR', status) => ({
  kind: 'error', failure: { message, code, ...(status === undefined ? {} : { status }) },
});
const failure = (...args) => new ReviewProviderFailure(reason(...args));

for (const [label, value] of [
  ['bare Codex parameter rejection', reason()],
  ['Codex stream prefix', reason(`Codex error: ${unsupported}`)],
  ['live Codex unquoted parameter', reason('Codex error: Unsupported parameter: temperature')],
  ['unquoted default-only value', reason('Unsupported value: temperature does not support 0 with this model. Only the default (1) value is supported.')],
  ['default-only value', reason(defaultOnly)],
  ['SDK HTTP 400', reason(`400 ${unsupported}`, 'INVALID_REQUEST')],
  ['HTTP 422', reason(`HTTP 422: ${defaultOnly}`, 'HTTP_422')],
  ['OpenAI prefix', reason(`OpenAI API error (400): ${unsupported}`, 'INVALID_REQUEST')],
  ['SDK JSON', reason(`400 ${JSON.stringify({ error: { message: unsupported, param: 'temperature' } })}`, 'INVALID_REQUEST')],
  ['observed bare JSON detail', reason(observedDetail)],
  ['JSON detail with whitespace', reason('  { "detail" : "Unsupported parameter: temperature" }  '.trim())],
  ['HTTP 400 JSON detail', reason(`400 ${observedDetail}`, 'INVALID_REQUEST')],
  ['HTTP 422 JSON detail', reason(`HTTP 422: ${observedDetail}`, 'HTTP_422')],
  ['Codex-prefixed JSON detail', reason(`Codex error: ${observedDetail}`)],
  ['SDK dual 400 prefix JSON detail', reason(`OpenAI API error (400): 400 ${observedDetail}`, 'INVALID_REQUEST')],
  ['SDK dual 422 prefix JSON detail', reason(`OpenAI API error (422): 422 ${observedDetail}`, 'HTTP_422')],
  ['SDK flattened parameter error', reason(`400: ${JSON.stringify({ message: unsupported, param: 'temperature', type: 'invalid_request_error', code: 'unsupported_parameter' })}`, 'INVALID_REQUEST')],
  ['JSON error with consistent numeric statuses', reason(`400 ${JSON.stringify({ status: 400, error: { message: unsupported, param: 'temperature', statusCode: 400 } })}`, 'INVALID_REQUEST', 400)],
  ['structured status', reason(unsupported, 'INVALID_REQUEST', 400)],
  ['future structured code', reason('explicit rejection', 'UNSUPPORTED_TEMPERATURE')],
  ['future structured code with neutral message', reason('temperature is not supported', 'UNSUPPORTED_TEMPERATURE')],
]) {
  test(`recognizes ${label}`, () => assert.equal(isTemperatureRejection(value), true));
}

for (const code of ['AUTH', 'RATE_LIMIT', 'SERVER', 'QUOTA', 'ACCOUNT_QUOTA', 'TRANSPORT', 'TIMEOUT', 'INVALID_CREDENTIAL', 'UNSUPPORTED_OPTION']) {
  test(`preserves ${code} even when its text quotes temperature rejection`, () => {
    assert.equal(isTemperatureRejection(reason(unsupported, code)), false);
  });
}
for (const [label, value] of [
  ['structured authentication', reason(unsupported, 'PI_AI_ERROR', 401)],
  ['structured server failure', reason(unsupported, 'PI_AI_ERROR', 500)],
  ['leading server status', reason(`500 ${unsupported}`)],
  ['SDK server prefix', reason(`OpenAI API error (503): ${unsupported}`)],
  ['range validation', reason("400 temperature exceeds maximum allowed value", 'INVALID_REQUEST')],
  ['another parameter', reason("400 Unsupported parameter: 'top_p'; temperature is 0", 'INVALID_REQUEST')],
  ['extended parameter name', reason("Unsupported parameter: 'temperature_extra' is unsupported")],
  ['extended unquoted parameter name', reason('Codex error: Unsupported parameter: temperature_extra')],
  ['ordinary invalid value', reason("Unsupported value: 'temperature' is outside the allowed range")],
  ['nested upstream diagnostic', reason(`upstream returned an error: ${unsupported}`)],
  ['nested Codex diagnostic', reason(`Codex error: upstream returned an error: ${unsupported}`)],
  ['JSON another parameter', reason(`400 ${JSON.stringify({ error: { message: unsupported, param: 'top_p' } })}`, 'INVALID_REQUEST')],
  ['JSON detail with server status', reason(JSON.stringify({ detail: 'Unsupported parameter: temperature', status: 500 }))],
  ['JSON error with server status', reason(JSON.stringify({ status: 500, error: { message: unsupported } }))],
  ['JSON error with nested authentication status', reason(JSON.stringify({ error: { message: unsupported, status: 401 } }))],
  ['JSON error with authentication code', reason(JSON.stringify({ error: { message: unsupported, code: 'invalid_api_key' } }))],
  ['JSON error with duplicate status', reason('{"error":{"message":"Unsupported parameter: temperature","status":500,"status":400}}')],
  ['JSON error with duplicate top-level status', reason('{"status":500,"status":400,"error":{"message":"Unsupported parameter: temperature"}}')],
  ['JSON error with string server status', reason(JSON.stringify({ error: { message: unsupported, status: '500' } }))],
  ['JSON error with unknown status', reason(JSON.stringify({ error: { message: unsupported, status: null } }))],
  ['JSON error with conflicting allowed statuses', reason(JSON.stringify({ status: 400, error: { message: unsupported, status: 422 } }))],
  ['JSON detail with extra successful status', reason(JSON.stringify({ detail: 'Unsupported parameter: temperature', status: 400 }))],
  ['JSON detail with conflicting error', reason(JSON.stringify({ detail: 'Unsupported parameter: temperature', error: 'authentication failed' }))],
  ['JSON detail with unrelated parameter', reason(JSON.stringify({ detail: 'Unsupported parameter: temperature', param: 'top_p' }))],
  ['JSON detail with authentication suffix', reason(JSON.stringify({ detail: 'Unsupported parameter: temperature, authentication failed' }))],
  ['JSON detail with server failure suffix', reason(JSON.stringify({ detail: 'Unsupported parameter: temperature. Upstream server failure' }))],
  ['JSON detail that claims the parameter is supported', reason(JSON.stringify({ detail: 'Unsupported parameter: temperature is supported on this model' }))],
  ['default-only value that equals the requested zero', reason('Unsupported value: temperature does not support 0 with this model. Only the default (0.00) value is supported.')],
  ['bare diagnostic with authentication suffix', reason('Unsupported parameter: temperature, authentication failed')],
  ['JSON detail with nested object', reason(JSON.stringify({ detail: { message: 'Unsupported parameter: temperature' } }))],
  ['JSON upstream detail nested in envelope', reason(JSON.stringify({ upstream: { detail: 'Unsupported parameter: temperature' } }))],
  ['JSON detail with duplicate keys', reason('{"detail":"authentication failed","detail":"Unsupported parameter: temperature"}')],
  ['flattened JSON with duplicate parameter', reason('{"message":"Unsupported parameter: temperature","param":"top_p","param":"temperature"}')],
  ['flattened JSON with another parameter', reason(JSON.stringify({ message: unsupported, param: 'top_p', type: 'invalid_request_error' }))],
  ['flattened JSON with server type', reason(JSON.stringify({ message: unsupported, param: 'temperature', type: 'server_error' }))],
  ['dual prefix conflicting server status', reason(`OpenAI API error (400): 500 ${observedDetail}`, 'INVALID_REQUEST')],
  ['dual prefix conflicting client statuses', reason(`OpenAI API error (400): 422 ${observedDetail}`, 'INVALID_REQUEST')],
  ['failure code conflicts with prefix status', reason(`422 ${observedDetail}`, 'HTTP_400')],
  ['nested status conflicts with outer status', reason(`400 ${JSON.stringify({ error: { message: unsupported, status: 422 } })}`, 'INVALID_REQUEST')],
  ['nested HTTP code conflicts with prefix', reason(`400 ${JSON.stringify({ error: { message: unsupported, code: 'http_422' } })}`, 'PI_AI_ERROR')],
  ['flattened HTTP type conflicts with prefix', reason(`400 ${JSON.stringify({ message: unsupported, param: 'temperature', type: 'http_422' })}`, 'PI_AI_ERROR')],
  ['explicit unsupported code with success status', reason('HTTP 200: unrelated', 'UNSUPPORTED_TEMPERATURE')],
  ['explicit unsupported code with redirect status', reason('302 redirected', 'UNSUPPORTED_TEMPERATURE')],
  ['explicit unsupported code with malformed low status', reason('HTTP 099: unrelated', 'UNSUPPORTED_TEMPERATURE')],
  ['explicit unsupported code with malformed high status', reason('HTTP 600: server unavailable', 'UNSUPPORTED_TEMPERATURE')],
  ['explicit unsupported code with malformed SDK status', reason('OpenAI API error (600): server unavailable', 'UNSUPPORTED_TEMPERATURE')],
  ['explicit unsupported code with JSON array', reason('[{"status":500,"message":"server failure"}]', 'UNSUPPORTED_TEMPERATURE')],
  ['explicit unsupported code with JSON null', reason('null', 'UNSUPPORTED_TEMPERATURE')],
  ['explicit unsupported code with JSON boolean', reason('true', 'UNSUPPORTED_TEMPERATURE')],
  ['explicit unsupported code with JSON number', reason('-1.5', 'UNSUPPORTED_TEMPERATURE')],
  ['explicit unsupported code with contradictory JSON detail', reason('{"detail":"server unavailable"}', 'UNSUPPORTED_TEMPERATURE')],
  ['explicit unsupported code with authentication message', reason('authentication failed', 'UNSUPPORTED_TEMPERATURE')],
  ['explicit unsupported code with server message', reason('upstream server unavailable', 'UNSUPPORTED_TEMPERATURE')],
  ['explicit unsupported code with underscored authentication', reason('authentication_failed', 'UNSUPPORTED_TEMPERATURE')],
  ['explicit unsupported code with underscored API key', reason('invalid_api_key', 'UNSUPPORTED_TEMPERATURE')],
  ['explicit unsupported code with API key message', reason('invalid api key', 'UNSUPPORTED_TEMPERATURE')],
  ['explicit unsupported code with underscored server error', reason('server_error', 'UNSUPPORTED_TEMPERATURE')],
  ['explicit unsupported code with underscored rate limit', reason('rate_limit_exceeded', 'UNSUPPORTED_TEMPERATURE')],
  ['explicit unsupported code with underscored quota', reason('account_quota_exceeded', 'UNSUPPORTED_TEMPERATURE')],
  ['explicit unsupported code with wrapped JSON auth failure', reason('Error: {"error":{"message":"Unsupported parameter: temperature","code":"invalid_api_key"}}', 'UNSUPPORTED_TEMPERATURE')],
  ['explicit unsupported code with wrapped JSON server failure', reason('400 Error: {"status":500,"detail":"Unsupported parameter: temperature"}', 'UNSUPPORTED_TEMPERATURE')],
  ['explicit unsupported code with unknown status syntax', reason('HTTP status: 500', 'UNSUPPORTED_TEMPERATURE')],
  ['explicit unsupported code with ambiguous free text', reason('unrelated provider failure', 'UNSUPPORTED_TEMPERATURE')],
  ['explicit unsupported code with a contradictory zero default', reason('Unsupported value: temperature does not support 0 with this model. Only the default (0.00) value is supported.', 'UNSUPPORTED_TEMPERATURE')],
  ['JSON status conflicts with explicit unsupported code', reason(JSON.stringify({ status: 500, error: { message: unsupported } }), 'UNSUPPORTED_TEMPERATURE')],
  ['invalid JSON', reason('400 {invalid', 'INVALID_REQUEST')],
  ['JSON without error', reason('400 {}', 'INVALID_REQUEST')],
  ['aborted finish', { ...reason(), kind: 'aborted' }],
]) {
  test(`preserves ${label}`, () => assert.equal(isTemperatureRejection(value), false));
}

test('future explicit codes reject contradictory text across known statuses', () => {
  const codes = ['UNSUPPORTED_TEMPERATURE', 'AUTO_REVIEW_TEMPERATURE_UNSUPPORTED'];
  const messages = [
    'invalid_api_key', 'server_error', 'rate_limit_exceeded', 'authentication_failed',
    'unauthorized_request', 'account_quota_exceeded', 'HTTP status: 500',
    'Error: {"error":{"message":"Unsupported parameter: temperature","code":"invalid_api_key"}}',
  ];
  for (const code of codes) for (const status of [undefined, 400, 422]) for (const message of messages) {
    assert.equal(isTemperatureRejection(reason(message, code, status)), false, `${code}/${status}/${message}`);
  }
});

test('uses only direct JSON members even when object prototypes are polluted', () => {
  const keys = ['detail', 'message', 'param'];
  const previous = new Map(keys.map(key => [key, Object.getOwnPropertyDescriptor(Object.prototype, key)]));
  try {
    Object.defineProperty(Object.prototype, 'detail', { value: 'Unsupported parameter: temperature', configurable: true });
    Object.defineProperty(Object.prototype, 'message', { value: 'Unsupported parameter: temperature', configurable: true });
    Object.defineProperty(Object.prototype, 'param', { value: 'temperature', configurable: true });
    assert.equal(isTemperatureRejection(reason('{"status":500}')), false);
    assert.equal(isTemperatureRejection(reason('{"error":"authentication failed"}')), false);
    assert.equal(isTemperatureRejection(reason('{"code":"unsupported_parameter"}')), false);
  } finally {
    for (const [key, descriptor] of previous) {
      if (descriptor === undefined) delete Object.prototype[key];
      else Object.defineProperty(Object.prototype, key, descriptor);
    }
  }
});

test('provider failure preserves original code, reason and diagnostic', () => {
  const original = reason(unsupported, 'INVALID_REQUEST', 400);
  const error = new ReviewProviderFailure(original);
  assert.equal(error.reason, original);
  assert.equal(error.code, 'INVALID_REQUEST');
  assert.equal(error.message, `auto-review: reviewer ended with error INVALID_REQUEST: ${unsupported}`);
  assert.equal(error.cause, original.failure);
});

test('retries once and remembers omission for the route', async () => {
  const states = new Map();
  const signal = new AbortController().signal;
  const sent = [];
  const request = async (withTemperature) => {
    sent.push(withTemperature);
    if (withTemperature) throw failure();
    return 'allow';
  };
  assert.equal(await reviewWithTemperature(states, 'route', signal, request), 'allow');
  assert.equal(await reviewWithTemperature(states, 'route', signal, request), 'allow');
  assert.deepEqual(sent, [true, false, false]);
});

test('retries the observed JSON detail once and caches omission', async () => {
  const states = new Map();
  const sent = [];
  const request = async (withTemperature) => {
    sent.push(withTemperature);
    if (withTemperature) throw failure(observedDetail);
    return 'allow';
  };
  const signal = new AbortController().signal;
  assert.equal(await reviewWithTemperature(states, 'route', signal, request), 'allow');
  assert.equal(await reviewWithTemperature(states, 'route', signal, request), 'allow');
  assert.deepEqual(sent, [true, false, false]);
});

test('supported routes retain zero and can later learn a rejection', async () => {
  const states = new Map();
  const signal = new AbortController().signal;
  const sent = [];
  let reject = false;
  const request = async (withTemperature) => {
    sent.push(withTemperature);
    if (reject && withTemperature) throw failure();
    return 'allow';
  };
  await reviewWithTemperature(states, 'route', signal, request);
  await reviewWithTemperature(states, 'route', signal, request);
  reject = true;
  await reviewWithTemperature(states, 'route', signal, request);
  assert.deepEqual(sent, [true, true, true, false]);
});

test('keeps route and Session maps independent', async () => {
  const signal = new AbortController().signal;
  const states = new Map();
  await reviewWithTemperature(states, '["provider","one"]', signal, async (withTemperature) => {
    if (withTemperature) throw failure();
    return true;
  });
  for (const [map, route] of [[states, '["provider","two"]'], [states, '["other","one"]'], [new Map(), '["provider","one"]']]) {
    await reviewWithTemperature(map, route, signal, async (withTemperature) => assert.equal(withTemperature, true));
  }
  await reviewWithTemperature(states, '["provider","one"]', signal, async (withTemperature) => assert.equal(withTemperature, false));
});

test('a failed compatibility retry ends after two attempts and retains the learned omission', async () => {
  const states = new Map();
  const signal = new AbortController().signal;
  const sent = [];
  const retryError = failure('provider failed again', 'SERVER');
  await assert.rejects(reviewWithTemperature(states, 'route', signal, async (withTemperature) => {
    sent.push(withTemperature);
    throw withTemperature ? failure() : retryError;
  }), error => error === retryError);
  assert.deepEqual(sent, [true, false]);
  await reviewWithTemperature(states, 'route', signal, async (withTemperature) => assert.equal(withTemperature, false));
});

test('ordinary and consumer failures keep their original behavior', async () => {
  const states = new Map();
  const signal = new AbortController().signal;
  for (const error of [failure(unsupported, 'AUTH'), new Error('middleware failed')]) {
    let attempts = 0;
    await assert.rejects(reviewWithTemperature(states, 'route', signal, async () => {
      attempts += 1;
      throw error;
    }), observed => observed === error);
    assert.equal(attempts, 1);
    assert.equal(states.has('route'), false);
  }
  await reviewWithTemperature(states, 'route', signal, async () => 'allow');
  await assert.rejects(reviewWithTemperature(states, 'route', signal, async () => { throw failure(unsupported, 'AUTH'); }));
  assert.equal(states.get('route').kind, 'supported');
});

function observeWaiting(t, signal) {
  const ready = Promise.withResolvers();
  const add = signal.addEventListener.bind(signal);
  t.mock.method(signal, 'addEventListener', (...args) => {
    add(...args);
    ready.resolve();
  });
  return ready.promise;
}

for (const rejected of [false, true]) {
  test(`shares the initial probe and retains separate decisions, rejection=${rejected}`, async (t) => {
    const states = new Map();
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const firstSignal = new AbortController().signal;
    const secondSignal = new AbortController().signal;
    const firstSent = [];
    const secondSent = [];
    const first = reviewWithTemperature(states, 'route', firstSignal, async (withTemperature) => {
      firstSent.push(withTemperature);
      if (firstSent.length === 1) {
        entered.resolve();
        await release.promise;
        if (rejected) throw failure();
      }
      return 'first decision';
    });
    await entered.promise;
    const waiting = observeWaiting(t, secondSignal);
    const second = reviewWithTemperature(states, 'route', secondSignal, async (withTemperature) => {
      secondSent.push(withTemperature);
      return 'second decision';
    });
    t.after(async () => { release.resolve(); await Promise.allSettled([first, second]); });
    await waiting;
    assert.deepEqual(secondSent, []);
    release.resolve();
    assert.deepEqual(await Promise.all([first, second]), ['first decision', 'second decision']);
    assert.deepEqual(firstSent, rejected ? [true, false] : [true]);
    assert.deepEqual(secondSent, [!rejected]);
  });
}

test('cancels a waiter independently while the owner remains in flight', async (t) => {
  const states = new Map();
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const first = reviewWithTemperature(states, 'route', new AbortController().signal, async () => {
    entered.resolve();
    await release.promise;
    return 'owner';
  });
  await entered.promise;
  const controller = new AbortController();
  const waiting = observeWaiting(t, controller.signal);
  let dispatched = false;
  const second = reviewWithTemperature(states, 'route', controller.signal, async () => { dispatched = true; });
  t.after(async () => { release.resolve(); await Promise.allSettled([first, second]); });
  await waiting;
  const cancelled = new Error('waiter cancelled');
  controller.abort(cancelled);
  await assert.rejects(second, error => error === cancelled);
  assert.equal(dispatched, false);
  release.resolve();
  assert.equal(await first, 'owner');
});

for (const cancelled of [false, true]) {
  test(`releases waiters after owner failure, cancelled=${cancelled}`, async (t) => {
    const states = new Map();
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const owner = new AbortController();
    const follower = new AbortController();
    const original = failure(unsupported, cancelled ? 'PI_AI_ERROR' : 'AUTH');
    const first = reviewWithTemperature(states, 'route', owner.signal, async () => {
      entered.resolve();
      await release.promise;
      throw original;
    });
    const ownerRejected = assert.rejects(first, error => error === original);
    await entered.promise;
    const waiting = observeWaiting(t, follower.signal);
    const second = reviewWithTemperature(states, 'route', follower.signal, async (withTemperature) => {
      assert.equal(withTemperature, true);
      return 'follower';
    });
    t.after(async () => { release.resolve(); await Promise.allSettled([ownerRejected, second]); });
    await waiting;
    if (cancelled) owner.abort(new Error('owner cancelled'));
    release.resolve();
    await ownerRejected;
    assert.equal(await second, 'follower');
  });
}

for (const mode of ['probe', 'cached-omission', 'retry-omission']) {
  test(`retains cancellation when the adapter resolves after abort, mode=${mode}`, async () => {
    const states = new Map();
    if (mode === 'cached-omission') states.set('route', { kind: 'unsupported' });
    const controller = new AbortController();
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const sent = [];
    const cancellation = new Error('cancelled while provider ignored abort');
    const operation = reviewWithTemperature(states, 'route', controller.signal, async (withTemperature) => {
      sent.push(withTemperature);
      if (mode === 'retry-omission' && withTemperature) throw failure(observedDetail);
      entered.resolve();
      await release.promise;
      return 'allow';
    });
    const rejected = assert.rejects(operation, error => error === cancellation);
    await entered.promise;
    controller.abort(cancellation);
    release.resolve();
    await rejected;
    assert.deepEqual(sent, mode === 'probe' ? [true] : mode === 'retry-omission' ? [true, false] : [false]);
    if (mode === 'probe') assert.equal(states.has('route'), false);
  });
}

test('clears the probe after a provider returns a non-string diagnostic', async () => {
  const states = new Map();
  const signal = new AbortController().signal;
  const original = new ReviewProviderFailure({ kind: 'error', failure: { code: 'PI_AI_ERROR', message: null } });
  await assert.rejects(reviewWithTemperature(states, 'route', signal, async () => { throw original; }), error => error === original);
  assert.equal(states.has('route'), false);
  assert.equal(await reviewWithTemperature(states, 'route', signal, async () => 'recovered'), 'recovered');
});

test('clears the probe if classification itself throws', async () => {
  const states = new Map();
  const signal = new AbortController().signal;
  const original = failure();
  const malformed = new Error('unreadable provider diagnostic');
  Object.defineProperty(original.reason.failure, 'message', { get() { throw malformed; } });
  await assert.rejects(reviewWithTemperature(states, 'route', signal, async () => { throw original; }), error => error === malformed);
  assert.equal(states.has('route'), false);
  assert.equal(await reviewWithTemperature(states, 'route', signal, async () => 'recovered'), 'recovered');
});

test('honors a pre-aborted request without dispatch', async () => {
  const controller = new AbortController();
  controller.abort(new Error('already cancelled'));
  let dispatched = false;
  await assert.rejects(reviewWithTemperature(new Map(), 'route', controller.signal, async () => { dispatched = true; }));
  assert.equal(dispatched, false);
});
