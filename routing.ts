const REQUESTY_ORIGIN = "https://router.eu.requesty.ai";
export const REQUESTY_V1 = `${REQUESTY_ORIGIN}/v1`;

const OPENAI_ROUTE = { api: "openai-completions", baseUrl: REQUESTY_V1 } as const;
const ANTHROPIC_ROUTE = { api: "anthropic-messages", baseUrl: REQUESTY_ORIGIN } as const;

/** Bind the credential to a fixed EU endpoint. Only the legacy API flag, never a stored URL, can affect routing. */
export function resolveChatRoute(id: string, legacyApi?: "openai-completions") {
	return legacyApi === "openai-completions" || /^(?:mistral\/|bedrock\/kimi-|bedrock\/minimax-|nebius\/)/.test(id)
		? OPENAI_ROUTE
		: ANTHROPIC_ROUTE;
}

export function validRoutingId(id: unknown, allowSpaces = false): id is string {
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

function isDecisionOnlyId(id: string) {
	// /models labels some classifier routes as chat. Keep routes that can do both.
	return (
		/^azure\/decision-1(?:@.+)?$/.test(id) ||
		["melious/clef", "melious/clef-flash", "sference/clef", "sference/mammoth-1"].includes(id)
	);
}

function isBlockedGeminiChatId(id: string) {
	// These Vertex EU routes still failed Pi Roam agent requests after lowering the output cap.
	// Hide them only from chat, not from the separate image catalog.
	return (
		/^vertex\/gemini-2\.5-flash-image@europe-(?:central2|north1|southwest1|west1|west4|west8)$/.test(id) ||
		id === "vertex/gemini-3.1-flash-image@eu"
	);
}

export function isChatModelId(id: unknown): id is string {
	return (
		validRoutingId(id) &&
		!/^azure\/(?:gpt-5\.5|gpt-5\.6-(?:luna|sol|terra))@/.test(id) &&
		id !== "nebius/glm-5.2" &&
		id !== "nebius/google/gemma-3-27b-it" &&
		!isDecisionOnlyId(id) &&
		!isBlockedGeminiChatId(id)
	);
}

export function chatOutputLimit(id: string, maxTokens: number) {
	// Requesty advertises 262,144 output tokens, but Lyceum rejects max_tokens above 131,072.
	return id === "lyceum/kimi-k3.1-pro" ? Math.min(maxTokens, 131072) : maxTokens;
}
