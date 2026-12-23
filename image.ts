import type {
	AssistantImages,
	ImageApi,
	ImageContent,
	ImageModel,
	ImagesContext,
	ImagesOptions,
	ImagesOutputContent,
	Usage,
} from "@earendil-works/pi-roam/v1/worker";
import { calculateCost } from "@earendil-works/pi-roam/v1/worker";

/**
 * Requesty's EU image endpoint (OpenAI-compatible `POST /v1/images/generations`). Fixed, like the decisions endpoint:
 * neither a model's baseUrl nor a redirect can move the credential elsewhere.
 */
const ENDPOINT = "https://router.eu.requesty.ai/v1/images/generations";

/** The prefix Pi Roam's catalog adds to image model ids; the wire id is what follows it. */
const ID_PREFIX = "image:";

/** Image types accepted back, with the magic bytes each must start with. Anything else is refused. */
const SIGNATURES: readonly { mimeType: string; matches: (bytes: Uint8Array) => boolean }[] = [
	{
		mimeType: "image/png",
		matches: (b) => b.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v),
	},
	{ mimeType: "image/jpeg", matches: (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
	{
		mimeType: "image/webp",
		matches: (b) => b.length >= 12 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WEBP",
	},
	{
		mimeType: "image/gif",
		matches: (b) => b.length >= 6 && (ascii(b, 0, 6) === "GIF87a" || ascii(b, 0, 6) === "GIF89a"),
	},
];

/** Only locally defined messages may be reported as errors; anything else becomes a generic message. */
class ImageError extends Error {}

function ascii(bytes: Uint8Array, start: number, end: number): string {
	let text = "";
	for (let i = start; i < end && i < bytes.length; i++) text += String.fromCharCode(bytes[i] ?? 0);
	return text;
}

function record(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The wire model id: Pi Roam's `image:` prefix removed. Other ids pass through unchanged. */
export function wireModelId(id: string): string {
	return id.startsWith(ID_PREFIX) ? id.slice(ID_PREFIX.length) : id;
}

/**
 * Validates inline base64 image data and returns its MIME type from the leading bytes. The string is returned
 * as received: it is decoded once to check, and the check requires the text to be canonical base64 (so
 * no stray padding bits, whitespace or URL-safe characters). `undefined` when it is not a supported image.
 */
export function sniffImage(data: string): { mimeType: string; data: string } | undefined {
	if (data.length === 0 || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) return undefined;
	const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
	if (padding > 0) {
		const sextet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".indexOf(data.at(-1 - padding)!);
		if ((sextet & (padding === 2 ? 15 : 3)) !== 0) return undefined;
	}
	const bytes = Buffer.from(data, "base64");
	const type = SIGNATURES.find((signature) => signature.matches(bytes));
	return type ? { mimeType: type.mimeType, data } : undefined;
}

/**
 * The size sent to Requesty. Only `WIDTHxHEIGHT` (e.g. `1024x768`) is sent: that is the form the OpenAI-style
 * `size` field takes. Named sizes (`2K`) and aspect ratios (`16:9`) are not sent: Requesty's endpoint has no
 * aspect-ratio field, and whether a given model honours either is not documented here. Dropping them means the
 * provider's default applies, so callers should not assume the requested value was used.
 */
function wireSize(size: string | undefined): string | undefined {
	const trimmed = size?.trim();
	return trimmed && /^[1-9]\d{1,4}x[1-9]\d{1,4}$/.test(trimmed) ? trimmed : undefined;
}

/** The prompt: text blocks joined in order. Requesty's images endpoint takes text only, so image inputs are refused. */
function promptOf(context: ImagesContext): string {
	if (context.input.some((item) => item.type !== "text")) {
		throw new ImageError("Requesty image generation accepts text prompts only.");
	}
	const prompt = context.input
		.map((item) => (item.type === "text" ? item.text : ""))
		.join("\n\n")
		.trim();
	if (!prompt) throw new ImageError("Requesty image generation requires a text prompt.");
	return prompt;
}

/**
 * Maps the usage the endpoint reports. Image output tokens are reported as `imageOutput` when the service
 * gives a split (a subset of `output`, per pi's `Usage` contract); otherwise the field stays absent.
 */
function parseUsage(model: ImageModel<ImageApi>, value: unknown): Usage | undefined {
	if (!record(value)) return undefined;
	const { input_tokens: input, output_tokens: output } = value;
	if (
		typeof input !== "number" ||
		!Number.isSafeInteger(input) ||
		input < 0 ||
		typeof output !== "number" ||
		!Number.isSafeInteger(output) ||
		output < 0 ||
		!Number.isSafeInteger(input + output)
	)
		return undefined;
	const details = record(value.output_tokens_details) ? value.output_tokens_details : undefined;
	const imageOutput = details?.image_tokens;
	const usage: Usage = {
		input,
		output,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: input + output,
		...(typeof imageOutput === "number" &&
		Number.isSafeInteger(imageOutput) &&
		imageOutput >= 0 &&
		imageOutput <= output
			? { imageOutput }
			: {}),
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
	calculateCost(model as unknown as Parameters<typeof calculateCost>[0], usage);
	return usage;
}

/**
 * Parses the response's images. Only inline base64 (`b64_json`) is accepted: a `url` is never fetched, so the
 * worker makes no second request to an address the response names.
 */
function parseImages(body: unknown): ImagesOutputContent[] {
	if (!record(body) || !Array.isArray(body.data) || body.data.length === 0) {
		throw new ImageError("Requesty image generation returned no images.");
	}
	return body.data.map((item) => {
		if (!record(item) || typeof item.b64_json !== "string") {
			throw new ImageError("Requesty image generation returned an image without inline data.");
		}
		const image = sniffImage(item.b64_json);
		if (!image) throw new ImageError("Requesty image generation returned data that is not a supported image.");
		const block: ImageContent = { type: "image", data: image.data, mimeType: image.mimeType };
		return block;
	});
}

/**
 * Text-to-image generation through Requesty's EU `POST /v1/images/generations`, for `pi-image` models.
 * Takes pi's `ImagesOptions` directly: `fetch`, `headers`, `timeoutMs`, `signal`, `onPayload` and `onResponse`
 * are honoured as the shared contract defines them. Never rejects: failures come back as an error result without
 * the provider's response body or the key.
 */
export async function generateRequestyImage(
	model: ImageModel<ImageApi>,
	context: ImagesContext,
	options?: ImagesOptions,
): Promise<AssistantImages> {
	const result: AssistantImages = {
		api: model.api,
		provider: model.provider,
		model: model.id,
		output: [],
		stopReason: "stop",
		timestamp: Date.now(),
	};
	try {
		if (model.api !== "pi-image") throw new ImageError("Unsupported Requesty image API.");
		const prompt = promptOf(context);

		const headers = new Headers({ "Content-Type": "application/json" });
		// Same allowlist as decision.ts: auth and attribution headers only. Transport headers (Host, etc.) cannot
		// override the destination.
		for (const [name, value] of Object.entries(options?.headers ?? {})) {
			const lower = name.toLowerCase();
			if (value !== null && value !== undefined && ["authorization", "http-referer", "x-title"].includes(lower)) {
				headers.set(lower, value);
			}
		}
		if (!/^Bearer \S+$/i.test(headers.get("authorization") ?? "")) {
			throw new ImageError("Requesty image generation requires a bearer authorization header.");
		}

		const size = wireSize(options?.size);
		const payload = {
			model: wireModelId(model.id),
			prompt,
			n: 1,
			response_format: "b64_json",
			...(size ? { size } : {}),
		};
		const timeout = options?.timeoutMs === undefined ? undefined : AbortSignal.timeout(options.timeoutMs);
		const signal =
			options?.signal && timeout ? AbortSignal.any([options.signal, timeout]) : (options?.signal ?? timeout);
		signal?.throwIfAborted();
		const replacement = await options?.onPayload?.(payload, model);
		signal?.throwIfAborted();
		const response = await (options?.fetch ?? globalThis.fetch)(ENDPOINT, {
			method: "POST",
			redirect: "error",
			headers,
			signal,
			body: JSON.stringify(replacement ?? payload),
		});
		if (response.redirected || !response.ok) {
			await response.body?.cancel().catch(() => undefined);
			throw new ImageError(`Requesty image generation request failed (HTTP ${response.status}).`);
		}
		await options?.onResponse?.({ status: response.status, headers: Object.fromEntries(response.headers) }, model);
		let body: unknown;
		try {
			body = await response.json();
		} catch {
			throw new ImageError("Requesty image generation returned invalid JSON.");
		}
		signal?.throwIfAborted();
		if (record(body) && typeof body.id === "string" && body.id) result.responseId = body.id;
		const usage = parseUsage(model, record(body) ? body.usage : undefined);
		if (usage) result.usage = usage;
		result.output = parseImages(body);
	} catch (error) {
		const aborted = options?.signal?.aborted;
		result.output = [];
		result.stopReason = aborted ? "aborted" : "error";
		result.errorMessage = aborted
			? "Requesty image generation request was aborted."
			: error instanceof ImageError
				? error.message
				: "Requesty image generation request failed.";
	}
	return result;
}
