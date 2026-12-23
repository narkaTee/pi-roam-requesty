export type CatalogModel = {
	id: string;
	name: string;
	reasoning: boolean;
	api?: "openai-completions";
	baseUrl?: string;
	input: ("text" | "image")[];
	cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
	contextWindow: number;
	maxTokens: number;
};
export type DecisionCatalogModel = {
	id: string;
	name: string;
	input: ("text" | "image")[];
	cost: { input: number };
	contextWindow: number;
};
export type ImageCatalogModel = {
	id: string;
	name: string;
	/** USD per million tokens. imageOutput is omitted when Requesty reports no output_image price. */
	cost: { input: number; output: number; imageOutput?: number };
};

export const DEFAULT_BASE_URL = "https://router.eu.requesty.ai/v1";
const DEFAULT_CONTEXT_WINDOW = 128000;
const DEFAULT_MAX_TOKENS = 4096;

function record(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validRoutingId(id: unknown, allowSpaces = false): id is string {
	// Never strip the prefix or @region suffix. Requesty also uses literal spaces in some image IDs.
	return (
		typeof id === "string" &&
		id.length > 0 &&
		id === id.trim() &&
		// biome-ignore lint/suspicious/noControlCharactersInRegex: routing IDs must reject ASCII control characters.
		!/[\x00-\x1f\x7f]/.test(id) &&
		!/\s/.test(allowSpaces ? id.replaceAll(" ", "") : id)
	);
}
function compatibleId(id: unknown): id is string {
	return (
		validRoutingId(id) &&
		!/^azure\/(?:gpt-5\.5|gpt-5\.6-(?:luna|sol|terra))@/.test(id) &&
		id !== "nebius/glm-5.2" &&
		id !== "nebius/google/gemma-3-27b-it"
	);
}
export function isDecisionOnlyId(id: string) {
	// /models labels some classifier routes as chat. Don't blacklist the whole
	// decision catalog: some routes can also be used for ordinary chat.
	return (
		/^azure\/decision-1(?:@.+)?$/.test(id) ||
		["melious/clef", "melious/clef-flash", "sference/clef", "sference/mammoth-1"].includes(id)
	);
}
// Chat rows are kept as listed by /models/chat unless the row explicitly says text chat is unsupported.
function explicitlyNoText(row: Record<string, unknown>) {
	return (
		row.supports_output_text === false ||
		row.supports_text === false ||
		row.text_output === false ||
		(Array.isArray(row.output_modalities) && !row.output_modalities.includes("text"))
	);
}
function numberPrice(value: unknown) {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 && Number.isFinite(value * 1e6)
		? value * 1e6
		: 0;
}
function positiveInteger(value: unknown, fallback: number) {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : fallback;
}
export function isBlockedGeminiChatId(id: string) {
	// These six Vertex EU chat routes advertised a 65,535-token cap. Capping at 32,768
	// cleared that error, but Pi Roam agent requests still got HTTP 400: "This tool is not
	// supported for this model." The upstream error did not identify a tool, and the harness
	// supplies some tools even with an empty allowlist. Hide only the tested chat routes for
	// now; do not filter the separate image catalog or assume tool-free chat is unsupported.
	if (/^vertex\/gemini-2\.5-flash-image@europe-(?:central2|north1|southwest1|west1|west4|west8)$/.test(id))
		return true;
	// Gemini 3.1 Flash Image EU returned "invalid argument" in chat but generated a PNG
	// through /v1/images/generations. Keep it in Image tools only.
	return id === "vertex/gemini-3.1-flash-image@eu";
}
export function chatOutputLimit(id: string, maxTokens: number) {
	// Requesty advertises 262,144 output tokens, but Lyceum rejects max_tokens above 131,072.
	// A live chat request passed at the reduced limit. This does not change the context window.
	return id === "lyceum/kimi-k3.1-pro" ? Math.min(maxTokens, 131072) : maxTokens;
}
function modelMetadata(row: Record<string, unknown>, id: string): Omit<DecisionCatalogModel, "cost"> {
	return {
		id,
		name: typeof row.name === "string" && row.name.trim() ? row.name : id,
		input: row.supports_vision === true ? ["text", "image"] : ["text"],
		contextWindow: positiveInteger(row.context_window, DEFAULT_CONTEXT_WINDOW),
	};
}
export function projectChatModels(rows: unknown[]): CatalogModel[] {
	if (!Array.isArray(rows)) throw new TypeError("Expected model array");
	const seen = new Set<string>();
	const models: CatalogModel[] = [];
	for (const row of rows) {
		if (!record(row)) continue;
		const { id } = row;
		if (
			!compatibleId(id) ||
			isDecisionOnlyId(id) ||
			isBlockedGeminiChatId(id) ||
			explicitlyNoText(row) ||
			(typeof row.api === "string" &&
				["embedding", "image", "transcription", "speech", "video", "decision"].includes(row.api)) ||
			seen.has(id)
		)
			continue;
		seen.add(id);
		// Some responses only include per-token prices in the zero-threshold band.
		const band = Array.isArray(row.pricing)
			? row.pricing.find(
					(band: unknown): band is Record<string, unknown> => record(band) && band.prompt_tokens_threshold === 0,
				)
			: undefined;
		const price = (field: string) => numberPrice(row[field] ?? band?.[field]);
		const reasoning = row.supports_reasoning === true;
		models.push({
			...modelMetadata(row, id),
			reasoning,
			...(/^(?:mistral\/|bedrock\/kimi-|bedrock\/minimax-|nebius\/)/.test(id)
				? { api: "openai-completions", baseUrl: DEFAULT_BASE_URL }
				: {}),
			cost: {
				input: price("input_price"),
				output: price("output_price"),
				cacheRead: price("cached_price"),
				cacheWrite: price("caching_price"),
			},
			maxTokens: chatOutputLimit(id, positiveInteger(row.max_output_tokens, DEFAULT_MAX_TOKENS)),
		});
	}
	return models;
}

function projectDecisionModels(rows: unknown[]): DecisionCatalogModel[] {
	const seen = new Set<string>();
	const models: DecisionCatalogModel[] = [];
	for (const row of rows) {
		if (!record(row)) continue;
		const { id } = row;
		if (!validRoutingId(id) || (row.api !== undefined && row.api !== "decision") || seen.has(id)) continue;
		seen.add(id);
		// /models/decision uses a per-token price object, not the chat pricing bands.
		models.push({
			...modelMetadata(row, id),
			cost: { input: numberPrice(record(row.pricing) ? row.pricing.input : undefined) },
		});
	}
	return models;
}

export function projectImageModels(rows: unknown[]): ImageCatalogModel[] {
	if (!Array.isArray(rows)) throw new TypeError("Expected model array");
	const seen = new Set<string>();
	const models: ImageCatalogModel[] = [];
	for (const row of rows) {
		if (!record(row)) continue;
		const { id } = row;
		if (!validRoutingId(id, true) || (row.api !== undefined && row.api !== "image") || seen.has(id)) continue;
		seen.add(id);
		// Per-token prices. pi-ai's cost.imageOutput is USD per million tokens (not per image), so it maps directly.
		const pricing = record(row.pricing) ? row.pricing : {};
		const model: ImageCatalogModel = {
			id,
			name: typeof row.name === "string" && row.name.trim() ? row.name : id,
			cost: { input: numberPrice(pricing.input_text), output: numberPrice(pricing.output_text) },
		};
		if (
			typeof pricing.output_image === "number" &&
			Number.isFinite(pricing.output_image) &&
			pricing.output_image >= 0
		) {
			model.cost.imageOutput = numberPrice(pricing.output_image);
		}
		models.push(model);
	}
	return models;
}

type DiscoveryOptions = {
	apiKey: string;
	signal?: AbortSignal;
	fetch?: typeof fetch;
	timeoutMs?: number;
};

class DiscoveryError extends Error {}

/** Fetch once. Catalog freshness, retries, and persistence belong to the provider. */
async function fetchRows(kind: "chat" | "decision" | "image", options: DiscoveryOptions): Promise<unknown[]> {
	const { apiKey, signal, fetch: fetchImpl = globalThis.fetch, timeoutMs = 10_000 } = options;
	if (!apiKey.trim()) throw new TypeError("Requesty discovery requires an API key");
	if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new TypeError("Invalid Requesty discovery timeout");
	if (signal?.aborted) throw new DiscoveryError("Requesty discovery was cancelled");

	const controller = new AbortController();
	const requestSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	// Also bound a fetch implementation that doesn't respond to abort.
	const { promise: aborted, reject } = Promise.withResolvers<never>();
	const onAbort = () => reject(requestSignal.reason);
	requestSignal.addEventListener("abort", onAbort, { once: true });
	try {
		const rows = await Promise.race([
			(async () => {
				const response = await fetchImpl(`${DEFAULT_BASE_URL}/models/${kind}`, {
					headers: { Authorization: `Bearer ${apiKey}` },
					signal: requestSignal,
					redirect: "error",
				});
				if (!response.ok) throw new DiscoveryError(`Requesty discovery HTTP ${response.status}`);
				const body: unknown = await response.json();
				if (!record(body) || !Array.isArray(body.data)) throw new DiscoveryError("Invalid Requesty model response");
				return body.data as unknown[];
			})(),
			aborted,
		]);
		requestSignal.throwIfAborted();
		return rows;
	} catch (error) {
		// Never expose upstream exception text, URLs, response bodies, or headers.
		if (signal?.aborted) throw new DiscoveryError("Requesty discovery was cancelled");
		if (controller.signal.aborted) throw new DiscoveryError("Requesty discovery timed out");
		if (error instanceof DiscoveryError) throw error;
		throw new DiscoveryError("Requesty discovery failed or returned an invalid response");
	} finally {
		requestSignal.removeEventListener("abort", onAbort);
		clearTimeout(timer);
	}
}

export async function fetchChatModels(options: DiscoveryOptions): Promise<CatalogModel[]> {
	return projectChatModels(await fetchRows("chat", options));
}

export async function fetchDecisionModels(options: DiscoveryOptions): Promise<DecisionCatalogModel[]> {
	return projectDecisionModels(await fetchRows("decision", options));
}

export async function fetchImageModels(options: DiscoveryOptions): Promise<ImageCatalogModel[]> {
	return projectImageModels(await fetchRows("image", options));
}
