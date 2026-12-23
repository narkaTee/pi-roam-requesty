'use strict';

// Standalone Requesty discovery for Node 18+. No files or credentials are written.
// Sources: https://github.com/narkaTee/agent-magic/blob/main/pi-extensions/requesty-provider/index.ts
// https://docs.requesty.ai/api-reference/endpoint/models-list
// https://github.com/requestyai/pi-requesty/blob/main/requesty.js
// https://github.com/requestyai/cli/blob/main/internal/harnesses/pi.go
// https://github.com/openclaw/openclaw/blob/main/extensions/requesty/provider-models.ts
const DEFAULT_BASE_URL = 'https://router.eu.requesty.ai/v1';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_CONTEXT_WINDOW = 128000;
const DEFAULT_MAX_TOKENS = 4096;

function validRoutingId(id, { allowAtIds = true, allowSpaces = false } = {}) {
  // Never strip the prefix or @region suffix. Requesty also uses literal spaces in some image IDs.
  return typeof id === 'string' && id.length > 0 && id === id.trim() &&
    !/[\x00-\x1f\x7f]/.test(id) && !/\s/.test(allowSpaces ? id.replaceAll(' ', '') : id) &&
    (allowAtIds || !id.includes('@'));
}
function compatibleId(id, options) {
  return validRoutingId(id, options) &&
    !/^azure\/(?:gpt-5\.5|gpt-5\.6-(?:luna|sol|terra))@/.test(id) &&
    id !== 'nebius/glm-5.2' && id !== 'nebius/google/gemma-3-27b-it';
}
function isDecisionOnlyId(id) {
  // /models labels some classifier routes as chat. Don't blacklist the whole
  // decision catalog: some routes can also be used for ordinary chat.
  return /^azure\/decision-1(?:@.+)?$/.test(id) ||
    ['melious/clef', 'melious/clef-flash', 'sference/clef', 'sference/mammoth-1'].includes(id);
}
// Chat rows are kept as listed by /models/chat unless the row explicitly says text chat is unsupported.
function explicitlyNoText(row) {
  return row.supports_output_text === false || row.supports_text === false || row.text_output === false ||
    (Array.isArray(row.output_modalities) && !row.output_modalities.includes('text'));
}
function numberPrice(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 &&
    Number.isFinite(value * 1e6) ? value * 1e6 : 0;
}
function positiveInteger(value, fallback) {
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}
function isBlockedGeminiChatId(id) {
  // These six Vertex EU chat routes advertised a 65,535-token cap. Capping at 32,768
  // cleared that error, but Pi Roam agent requests still got HTTP 400: "This tool is not
  // supported for this model." The upstream error did not identify a tool, and the harness
  // supplies some tools even with an empty allowlist. Hide only the tested chat routes for
  // now; do not filter the separate image catalog or assume tool-free chat is unsupported.
  if (/^vertex\/gemini-2\.5-flash-image@europe-(?:central2|north1|southwest1|west1|west4|west8)$/.test(id)) return true;
  // Gemini 3.1 Flash Image EU returned "invalid argument" in chat but generated a PNG
  // through /v1/images/generations. Keep it in Image tools only.
  return id === 'vertex/gemini-3.1-flash-image@eu';
}
function chatOutputLimit(id, maxTokens) {
  // Requesty advertises 262,144 output tokens, but Lyceum rejects max_tokens above 131,072.
  // A live chat request passed at the reduced limit. This does not change the context window.
  return id === 'lyceum/kimi-k3.1-pro' ? Math.min(maxTokens, 131072) : maxTokens;
}
function modelMetadata(row) {
  return {
    id: row.id,
    name: typeof row.name === 'string' && row.name.trim() ? row.name : row.id,
    input: row.supports_vision === true ? ['text', 'image'] : ['text'],
    contextWindow: positiveInteger(row.context_window, DEFAULT_CONTEXT_WINDOW),
  };
}
function projectModels(rows, options = {}) {
  if (!Array.isArray(rows)) throw new TypeError('Expected model array');
  const seen = new Set();
  const models = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row) ||
        !compatibleId(row.id, options) || isDecisionOnlyId(row.id) || isBlockedGeminiChatId(row.id) || explicitlyNoText(row) ||
        ['embedding', 'image', 'transcription', 'speech', 'video', 'decision'].includes(row.api) || seen.has(row.id)) continue;
    seen.add(row.id);
    // Some responses only include per-token prices in the zero-threshold band.
    const band = Array.isArray(row.pricing) ? row.pricing.find(b => b && b.prompt_tokens_threshold === 0) : undefined;
    const price = field => numberPrice(row[field] ?? band?.[field]);
    const reasoning = row.supports_reasoning === true;
    models.push({
      ...modelMetadata(row),
      reasoning,
      ...(/^(?:mistral\/|bedrock\/kimi-|bedrock\/minimax-|nebius\/)/.test(row.id)
        ? { api: 'openai-completions', baseUrl: options.baseUrl || DEFAULT_BASE_URL } : {}),
      cost: { input: price('input_price'), output: price('output_price'), cacheRead: price('cached_price'), cacheWrite: price('caching_price') },
      maxTokens: chatOutputLimit(row.id, positiveInteger(row.max_output_tokens, DEFAULT_MAX_TOKENS)),
    });
  }
  return models;
}

function projectDecisionModels(rows, options) {
  const seen = new Set();
  const models = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row) ||
        !validRoutingId(row.id, options) || (row.api !== undefined && row.api !== 'decision') || seen.has(row.id)) continue;
    seen.add(row.id);
    // /models/decision uses a per-token price object, not the chat pricing bands.
    models.push({ ...modelMetadata(row), cost: { input: numberPrice(row.pricing?.input) } });
  }
  return models;
}

function projectImageModels(rows, options = {}) {
  if (!Array.isArray(rows)) throw new TypeError('Expected model array');
  const seen = new Set();
  const models = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row) ||
        !validRoutingId(row.id, { ...options, allowSpaces: true }) || (row.api !== undefined && row.api !== 'image') || seen.has(row.id)) continue;
    seen.add(row.id);
    // Per-token prices. pi-ai's cost.imageOutput is USD per million tokens (not per image), so it maps directly.
    const pricing = row.pricing && typeof row.pricing === 'object' && !Array.isArray(row.pricing) ? row.pricing : {};
    const model = {
      id: row.id,
      name: typeof row.name === 'string' && row.name.trim() ? row.name : row.id,
      cost: { input: numberPrice(pricing.input_text), output: numberPrice(pricing.output_text) },
    };
    if (Number.isFinite(pricing.output_image) && pricing.output_image >= 0) {
      model.cost.imageOutput = numberPrice(pricing.output_image);
    }
    models.push(model);
  }
  return models;
}

/**
 * get({force?}) -> {models, source: 'network'|'cache'|'stale', warning?}.
 * Cache is per instance/account, in memory only; returned values are defensive copies.
 * Partial results (when the optional endpoint fails) are not cached.
 * Failed required refreshes return stale data, even past 24h, if available.
 * clear() removes cached data. force bypasses TTL, but joins any in-flight refresh.
 */
function createDiscovery(options, requiredPath, project, includeManaged = false) {
  const { apiKey, fetch: fetchImpl = globalThis.fetch, now = Date.now,
    ttlMs = CACHE_TTL_MS, timeoutMs = 10000, allowAtIds = true, signal } = options;
  if (typeof apiKey !== 'string' || !apiKey.trim()) throw new TypeError('apiKey is required');
  if (typeof fetchImpl !== 'function' || typeof now !== 'function') throw new TypeError('fetch and now must be functions');
  if (!Number.isFinite(ttlMs) || ttlMs < 0 || !Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new TypeError('Invalid cache TTL or timeout');
  const url = new URL(options.baseUrl || DEFAULT_BASE_URL);
  if (url.username || url.password || url.search || url.hash ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
    throw new TypeError('baseUrl must be HTTPS without credentials, query or fragment');
  }
  const base = url.toString().replace(/\/+$/, '');
  let cache, inFlight, generation = 0;
  const copy = value => JSON.parse(JSON.stringify(value));
  async function request(path) {
    signal?.throwIfAborted();
    const controller = new AbortController();
    const requestSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      // Race also bounds a custom fetch implementation that ignores abort.
      let rejectAbort;
      const aborted = new Promise((_, reject) => { rejectAbort = () => reject(requestSignal.reason); requestSignal.addEventListener('abort', rejectAbort, { once: true }); });
      try {
        const payload = await Promise.race([(async () => {
          const response = await fetchImpl(base + path, { headers: { Authorization: `Bearer ${apiKey}` }, signal: requestSignal, redirect: 'error' });
          if (!response.ok) throw new Error(`Requesty discovery HTTP ${response.status}`);
          const body = await response.json();
          if (!body || !Array.isArray(body.data)) throw new Error('Invalid Requesty model response');
          return body.data;
        })(), aborted]);
        requestSignal.throwIfAborted();
        return payload;
      } finally { requestSignal.removeEventListener('abort', rejectAbort); }
    } catch (err) {
      // Never expose network exception text, URLs, response bodies, or headers: they may contain secrets.
      if (signal?.aborted) throw new Error('Requesty discovery was cancelled');
      if (controller.signal.aborted) throw new Error('Requesty discovery timed out');
      if (/^Requesty discovery HTTP \d+$/.test(err?.message || '')) throw err;
      throw new Error('Requesty discovery failed or returned an invalid response');
    } finally { clearTimeout(timer); }
  }
  async function refresh() {
    const startedGeneration = generation;
    const [plain, managed] = await Promise.allSettled([request(requiredPath), includeManaged ? request('/models/managed') : Promise.resolve([])]);
    if (plain.status === 'rejected') {
      if (cache) return { models: cache.models, source: 'stale', warning: 'Model refresh failed; using stale catalog' };
      throw plain.reason;
    }
    const models = project([...plain.value, ...(managed.status === 'fulfilled' ? managed.value : [])], { allowAtIds, baseUrl: base });
    if (managed.status === 'fulfilled' && generation === startedGeneration) cache = { models, timestamp: now() };
    return { models, source: 'network', ...(managed.status === 'rejected' ? { warning: 'Managed model discovery failed; result is incomplete and not cached' } : {}) };
  }
  return {
    async get({ force = false } = {}) {
      if (signal?.aborted) throw new Error('Requesty discovery was cancelled');
      const age = cache ? now() - cache.timestamp : -1;
      if (!force && cache && age >= 0 && age < ttlMs) return copy({ models: cache.models, source: 'cache' });
      if (!inFlight) {
        const current = refresh();
        inFlight = current;
        current.finally(() => { if (inFlight === current) inFlight = undefined; }).catch(() => {});
      }
      return copy(await inFlight);
    },
    clear() { cache = undefined; inFlight = undefined; generation++; },
  };
}
// /models/chat is the explicit chat list (identical to the /models alias); /models/managed is optional and chat-only.
function createCatalog(options = {}) {
  return createDiscovery(options, '/models/chat', projectModels, options.includeManaged);
}

// https://docs.requesty.ai/api-reference/endpoint/models-image-list
function createImageCatalog(options = {}) {
  return createDiscovery(options, '/models/image', projectImageModels);
}

// https://docs.requesty.ai/api-reference/endpoint/models-decision-list
function createDecisionCatalog(options = {}) {
  return createDiscovery(options, '/models/decision', projectDecisionModels);
}

export { DEFAULT_BASE_URL, CACHE_TTL_MS, compatibleId, isDecisionOnlyId, isBlockedGeminiChatId, chatOutputLimit, projectModels, projectImageModels, createCatalog, createImageCatalog, createDecisionCatalog };
