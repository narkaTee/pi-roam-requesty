import { type Api, defineFacet, type Provider } from "@earendil-works/pi-roam/v1";
import {
	anthropicMessagesApi,
	type ClassifierModel,
	googleGenerativeAIApi,
	mistralConversationsApi,
	openAICompletionsApi,
	openAIResponsesApi,
	type ProviderStreams,
} from "@earendil-works/pi-roam/v1/worker";
import { thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { ModelProviderCode } from "@earendil-works/pi-roam/v1/worker/providers";
import { chatOutputLimit } from "./catalog.ts";
import { Requesty } from "./contract.ts";
import { classifyRequesty } from "./decision.ts";
import { generateRequestyImage } from "./image.ts";

const factories: Record<string, () => ProviderStreams> = {
	"openai-completions": openAICompletionsApi,
	"openai-responses": openAIResponsesApi,
	"anthropic-messages": anthropicMessagesApi,
	"google-generative-ai": googleGenerativeAIApi,
	"mistral-conversations": mistralConversationsApi,
};

function chatOptions<O extends { cacheRetention?: "none" | "short" | "long"; maxTokens?: number }>(
	model: { id: string; api: Api; maxTokens: number },
	options: O | undefined,
) {
	// Enforce the same cap on cached definitions and explicit caller limits.
	const requested = options?.maxTokens ?? model.maxTokens;
	const capped = chatOutputLimit(model.id, requested);
	if (capped < requested) return { ...options, maxTokens: capped };
	// Requesty lists Azure GPT-5.4 as cache-capable, but live tests in France Central
	// and Sweden Central returned HTTP 400: "prompt_cache_breakpoint is not supported on this model".
	// Suppress explicit Anthropic `cache_control` markers for this model only. This does not
	// disable provider-side automatic caching.
	if (model.api === "anthropic-messages" && /^azure\/gpt-5\.4(?:@[^@]+)?$/.test(model.id)) {
		return { ...options, cacheRetention: "none" as const };
	}
	return options;
}

/** Route by each definition's API, rather than forcing all models through one wire format. */
export function requestyProvider(): Provider {
	const streams = new Map<Api, ProviderStreams>();
	function streamFor(api: Api): ProviderStreams {
		const factory = factories[api];
		if (!factory) throw new Error(`Requesty does not support model API ${api}`);
		let stream = streams.get(api);
		if (!stream) {
			stream = factory();
			streams.set(api, stream);
		}
		return stream;
	}
	return {
		id: "requesty",
		name: "Requesty",
		auth: { apiKey: { name: "API key", resolve: async () => undefined } },
		chatApis: [
			"openai-completions",
			"openai-responses",
			"anthropic-messages",
			"google-generative-ai",
			"mistral-conversations",
		],
		classifierApis: ["pi-decision"],
		imageApis: ["pi-image"],
		getModels: () => [],
		stream: (model, context, options) => streamFor(model.api).stream(model, context, chatOptions(model, options)),
		streamSimple: (model, context, options) =>
			streamFor(model.api).streamSimple(model, context, chatOptions(model, options)),
		generateImages: (model, context, options) => {
			if (model.api !== "pi-image") throw new Error(`Requesty does not support image API ${model.api}`);
			return generateRequestyImage(model, context, options);
		},
		classify: (model, context, options) => {
			if (model.api !== "pi-decision") throw new Error(`Requesty does not support classifier API ${model.api}`);
			return classifyRequesty(model as ClassifierModel<"pi-decision">, context, options);
		},
	};
}

export default defineFacet((_host, self) => {
	thingHarness(self, Requesty);
	self.contribute(ModelProviderCode, [{ kind: Requesty.name, load: async () => requestyProvider() }]);
});
