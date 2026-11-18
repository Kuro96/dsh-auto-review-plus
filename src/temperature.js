import { HarnessError } from '@deepseek-ai/dsh-llm';

const CANDIDATE_CODES = new Set([
  'INVALID_REQUEST', 'HTTP_400', 'HTTP_422', 'PI_AI_ERROR', 'UNKNOWN',
  'UNSUPPORTED_TEMPERATURE', 'AUTO_REVIEW_TEMPERATURE_UNSUPPORTED',
]);
const TEMPERATURE_PARAMETER = /^Unsupported parameter:\s*(?:(['"])temperature\1|temperature)(?:\s+is not supported(?: with this model)?)?\.?$/i;
const DEFAULT_ONLY_TEMPERATURE = new RegExp(
  String.raw`^Unsupported value:\s*(?:(['"])temperature\1|temperature)\s+does not support\s+`
    + String.raw`(?:(['"])0(?:\.0+)?\2|0(?:\.0+)?)\s+with this model\.\s+`
    + String.raw`Only the default \((\d+(?:\.\d+)?)\) value is supported\.?$`,
  'i',
);

/** Retain adapter failure facts while preserving the reviewer's existing diagnostic. */
export class ReviewProviderFailure extends HarnessError {
  constructor(reason) {
    const { code, message } = reason.failure;
    super(`auto-review: reviewer ended with ${reason.kind} ${code}: ${message}`, code, { cause: reason.failure });
    this.reason = reason;
  }
}

const STATUS_KEYS = ['status', 'statusCode', 'status_code'];
const ERROR_KEYS = new Set(['message', 'param', 'type', 'code', ...STATUS_KEYS]);
const BODY_KEYS = new Set(['error', ...STATUS_KEYS]);
const REQUEST_ERROR_CODES = new Set([
  'invalid_request', 'invalid_request_error', 'invalid_parameter',
  'unsupported_parameter', 'unsupported_value', 'unsupported_temperature',
  'auto_review_temperature_unsupported', 'http_400', 'http_422',
]);
const TYPED_REJECTION_MESSAGES = new Set([
  '', 'explicit rejection', 'unsupported temperature', 'temperature unsupported',
  'temperature is not supported', 'temperature not supported',
  'unsupported_temperature', 'auto_review_temperature_unsupported',
]);

/** Count JSON object members at each depth after JSON.parse validates the syntax. */
function memberCounts(text) {
  const syntax = text.replace(/"(?:\\.|[^"\\])*"/gs, '');
  const counts = new Map();
  let depth = 0;
  for (const char of syntax) {
    if (char === '{' || char === '[') depth += 1;
    else if (char === '}' || char === ']') depth -= 1;
    else if (char === ':') counts.set(depth, (counts.get(depth) ?? 0) + 1);
  }
  return counts;
}

function requestError(record, requireParameter) {
  if (record === null || typeof record !== 'object' || Array.isArray(record)) return false;
  if (Object.keys(record).some(key => !ERROR_KEYS.has(key))) return false;
  if (!Object.hasOwn(record, 'message') || typeof record.message !== 'string') return false;
  const hasParameter = Object.hasOwn(record, 'param');
  if (requireParameter ? !hasParameter || record.param !== 'temperature' : hasParameter && record.param !== 'temperature') return false;
  for (const key of ['type', 'code']) {
    if (Object.hasOwn(record, key) && record[key] !== null
      && (typeof record[key] !== 'string' || !REQUEST_ERROR_CODES.has(record[key].toLowerCase()))) return false;
  }
  return true;
}

function bodyStatuses(record) {
  const statuses = STATUS_KEYS.filter(key => Object.hasOwn(record, key)).map(key => record[key]);
  for (const key of ['type', 'code']) {
    const status = Object.hasOwn(record, key) && typeof record[key] === 'string' ? /^http_(400|422)$/i.exec(record[key]) : null;
    if (status !== null) statuses.push(Number(status[1]));
  }
  return statuses;
}

/** Extract only direct provider diagnostics with unambiguous SDK wrappers. */
function diagnostic(message) {
  let text = message.trim();
  const statuses = [];
  let hadCodexPrefix = false;
  const stripCodex = () => {
    if (!hadCodexPrefix && /^Codex error:\s*/i.test(text)) {
      text = text.replace(/^Codex error:\s*/i, '');
      hadCodexPrefix = true;
    }
  };
  const prefixOf = value => /^(?:HTTP\s+)?(\d{3})\b\s*:?\s*/i.exec(value)
    ?? /^(?:OpenAI|Mistral) API error\s*\((\d{3})\)\s*:\s*/i.exec(value);
  stripCodex();
  for (let count = 0; count < 2; count += 1) {
    const prefix = prefixOf(text);
    if (prefix === null) break;
    statuses.push(Number(prefix[1]));
    text = text.slice(prefix[0].length);
    stripCodex();
  }
  if (prefixOf(text) !== null) return { statuses, invalid: true, text: '' };
  if (text.startsWith('[') || text.startsWith('"')
    || /^(?:null|true|false|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)$/.test(text)) {
    return { statuses, invalid: true, text: '' };
  }
  if (!text.startsWith('{')) return { statuses, invalid: false, structured: false, text };
  try {
    const body = JSON.parse(text);
    if (body === null || typeof body !== 'object' || Array.isArray(body)) return { statuses, invalid: true, text: '' };
    const counts = memberCounts(text);
    const keys = Object.keys(body);
    if ((counts.get(1) ?? 0) !== keys.length) return { statuses, invalid: true, text: '' };
    if (keys.length === 1 && Object.hasOwn(body, 'detail') && typeof body.detail === 'string') {
      return { statuses, invalid: false, structured: true, text: body.detail };
    }
    if (Object.hasOwn(body, 'error')) {
      if (keys.some(key => !BODY_KEYS.has(key)) || !requestError(body.error, false)
        || (counts.get(2) ?? 0) !== Object.keys(body.error).length) return { statuses, invalid: true, text: '' };
      statuses.push(...bodyStatuses(body), ...bodyStatuses(body.error));
      return { statuses, invalid: false, structured: true, text: body.error.message };
    }
    if (!requestError(body, true)) return { statuses, invalid: true, text: '' };
    statuses.push(...bodyStatuses(body));
    return { statuses, invalid: false, structured: true, text: body.message };
  } catch (_invalidProviderJson) {
    return { statuses, invalid: true, text: '' };
  }
}

/** Recognize explicit temperature rejection using the facts this adapter exposed. */
export function isTemperatureRejection(reason) {
  if (reason?.kind !== 'error' || reason.failure === null || typeof reason.failure !== 'object'
    || !CANDIDATE_CODES.has(reason.failure.code) || typeof reason.failure.message !== 'string') return false;
  const { failure } = reason;
  const { statuses, invalid, structured, text } = diagnostic(failure.message);
  if (invalid) return false;
  if (failure.status !== undefined) statuses.push(failure.status);
  const expected = failure.code === 'HTTP_400' ? 400 : failure.code === 'HTTP_422' ? 422 : undefined;
  if (expected !== undefined) statuses.push(expected);
  if (statuses.some(status => status !== 400 && status !== 422)) return false;
  if (statuses.some(status => status !== statuses[0])) return false;
  const defaultOnly = DEFAULT_ONLY_TEMPERATURE.exec(text);
  const defaultValue = defaultOnly === null ? undefined : Number(defaultOnly[3]);
  if (defaultOnly !== null && (!Number.isFinite(defaultValue) || defaultValue === 0)) return false;
  const directRejection = TEMPERATURE_PARAMETER.test(text) || defaultOnly !== null;
  if (failure.code === 'UNSUPPORTED_TEMPERATURE' || failure.code === 'AUTO_REVIEW_TEMPERATURE_UNSUPPORTED') {
    return directRejection || (!structured && TYPED_REJECTION_MESSAGES.has(text.toLowerCase()));
  }
  return directRejection;
}

/** Waiting callers retain independent cancellation while sharing route discovery. */
async function waitForProbe(probe, signal) {
  signal.throwIfAborted();
  const aborted = Promise.withResolvers();
  const onAbort = () => aborted.reject(signal.reason);
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    await Promise.race([probe, aborted.promise]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

/** Negotiate one Session route; each caller supplies its own frozen review request. */
export async function reviewWithTemperature(states, key, signal, request) {
  let state = states.get(key);
  while (state?.kind === 'probing') {
    await waitForProbe(state.settled, signal);
    state = states.get(key);
  }
  signal.throwIfAborted();
  const requestIfActive = async (withTemperature) => {
    const decision = await request(withTemperature);
    signal.throwIfAborted();
    return decision;
  };
  if (state?.kind === 'unsupported') return requestIfActive(false);

  const probe = state === undefined ? Promise.withResolvers() : undefined;
  const probing = probe === undefined ? undefined : { kind: 'probing', settled: probe.promise };
  if (probing !== undefined) states.set(key, probing);
  try {
    const decision = await requestIfActive(true);
    if (probe !== undefined) states.set(key, { kind: 'supported' });
    return decision;
  } catch (error) {
    if (error instanceof ReviewProviderFailure && !signal.aborted && isTemperatureRejection(error.reason)) {
      states.set(key, { kind: 'unsupported' });
      return requestIfActive(false);
    }
    throw error;
  } finally {
    if (probing !== undefined && states.get(key) === probing) states.delete(key);
    probe?.resolve();
  }
}
