import assert from "node:assert/strict";
import { test } from "node:test";
import {
	fetchChatModels,
	fetchDecisionModels,
	fetchImageModels,
	projectChatModels,
	projectImageModels,
} from "../catalog.ts";
import { resolveChatRoute } from "../routing.ts";

const response = (data: unknown[]) => Response.json({ data });
const row = (id: string) => ({ id, api: "chat" });

test("maps documented pricing/capabilities and zero-band fallback to Pi model format", () => {
	const [m] = projectChatModels([
		{
			id: "vertex/claude",
			name: "Claude",
			api: "chat",
			supports_reasoning: true,
			supports_vision: true,
			context_window: 200000,
			max_output_tokens: 64000,
			input_price: 0.000003,
			output_price: 0.000015,
			cached_price: 0.0000003,
			pricing: [{ prompt_tokens_threshold: 0, caching_price: 0.00000375 }],
		},
	]);
	assert.deepEqual(m, {
		id: "vertex/claude",
		name: "Claude",
		reasoning: true,
		input: ["text", "image"],
		cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
		contextWindow: 200000,
		maxTokens: 64000,
	});
});

test("retains routing ids, deduplicates, skips invalid and non-chat", () => {
	const rows = [
		row("policy/team"),
		row("claude@eu"),
		row("anthropic/claude"),
		row("policy/team"),
		row(""),
		row(" bad "),
		row("bad\nline"),
		{ id: "openai/embed", api: "embedding" },
		null,
		{},
		{ id: "managed" },
		{ id: "future", api: "future-type" },
	];
	assert.deepEqual(
		projectChatModels(rows).map((m) => m.id),
		["policy/team", "claude@eu", "anthropic/claude", "managed", "future"],
	);
});

test("invalid limits and prices default safely and capability claims are conservative", () => {
	const [m] = projectChatModels([
		{
			id: "x",
			context_window: -1,
			max_output_tokens: 0,
			input_price: -1,
			output_price: Infinity,
			cached_price: "2",
			caching_price: null,
			supports_reasoning: "true",
		},
	]);
	assert.equal(m!.contextWindow, 128000);
	assert.equal(m!.maxTokens, 4096);
	assert.deepEqual(m!.cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
	assert.equal(m!.reasoning, false);
	assert.deepEqual(m!.input, ["text"]);
});

test("chat discovery filters incompatible IDs and leaves routing to the model definition", () => {
	const ids = [
		"azure/gpt-5.5@west",
		"azure/gpt-5.6-luna@eu",
		"azure/gpt-5.6-sol@eu",
		"azure/gpt-5.6-terra@eu",
		"nebius/glm-5.2",
		"nebius/google/gemma-3-27b-it",
		"azure/gpt-5.5",
		"azure/gpt-5.6-luna",
		"mistral/foo",
		"bedrock/kimi-k2",
		"bedrock/minimax-m2",
		"nebius/other",
		"provider/model",
	];
	const result = projectChatModels(ids.map(row));
	assert.deepEqual(
		result.map((m) => m.id),
		ids.slice(6),
	);
	for (const model of result) {
		assert.equal("api" in model, false);
		assert.equal("baseUrl" in model, false);
	}
	for (const { id } of result.slice(2, 6)) {
		assert.deepEqual(resolveChatRoute(id), {
			api: "openai-completions",
			baseUrl: "https://router.eu.requesty.ai/v1",
		});
	}
	for (const { id } of [...result.slice(0, 2), ...result.slice(6)]) {
		assert.deepEqual(resolveChatRoute(id), {
			api: "anthropic-messages",
			baseUrl: "https://router.eu.requesty.ai",
		});
	}
});

test("chat excludes explicit decisions and known decision-only routes without dropping dual-use models", () => {
	const decisionOnly = [
		"azure/decision-1",
		"azure/decision-1@francecentral",
		"azure/decision-1@swedencentral",
		"melious/clef",
		"melious/clef-flash",
		"sference/clef",
		"sference/mammoth-1",
	];
	const kept = ["openai/gpt-6-luna", "azure/gpt-5@eu", "azure/decision-10@eu", "other/clef", "sference/other"];
	const rows = [...decisionOnly.map(row), { id: "new/classifier", api: "decision" }, ...kept.map(row)];
	assert.deepEqual(
		projectChatModels(rows).map((m) => m.id),
		kept,
	);
});

test("chat keeps rows listed by /models/chat unless explicitly text-unsupported", () => {
	const rows = [
		row("p/plain"),
		{ id: "p/no-text", api: "chat", supports_text: false },
		{ id: "p/out-image", api: "chat", output_modalities: ["image"] },
		{ id: "p/output-text-false", api: "chat", supports_output_text: false },
		{ id: "p/text-and-image", api: "chat", output_modalities: ["text", "image"] },
	];
	assert.deepEqual(
		projectChatModels(rows).map((m) => m.id),
		["p/plain", "p/text-and-image"],
	);
});

test("image projection omits imageOutput when absent and ignores invalid per-token prices", () => {
	const [m] = projectImageModels([
		{ id: "p/img", api: "image", pricing: { input_text: -1, output_text: "x", output_image: -5 } },
	]);
	assert.deepEqual(m, { id: "p/img", name: "p/img", cost: { input: 0, output: 0 } });
	assert.equal("imageOutput" in m!, false);
});

test("hides the confirmed failing Gemini Flash Image chat routes, not image discovery", () => {
	const regions = ["central2", "north1", "southwest1", "west1", "west4", "west8"];
	const ids = [
		...regions.map((region) => `vertex/gemini-2.5-flash-image@europe-${region}`),
		"vertex/gemini-3.1-flash-image@eu",
	];
	const keep = [
		"vertex/gemini-2.5-flash-image@europe-west9",
		"vertex/gemini-2.5-flash-image@us-central1",
		"vertex/gemini-2.5-flash@europe-west1",
		"vertex/gemini-3.1-flash-image@us",
	];
	assert.deepEqual(
		projectChatModels([...ids, ...keep].map((id) => ({ id, api: "chat" }))).map((m) => m.id),
		keep,
	);
	assert.deepEqual(
		projectImageModels(ids.map((id) => ({ id, api: "image" }))).map((m) => m.id),
		ids,
	);
});

test("caps only Lyceum Kimi K3.1 Pro output, not its advertised context", () => {
	const rows = [
		{ id: "lyceum/kimi-k3.1-pro", max_output_tokens: 262144, context_window: 1048576 },
		{ id: "tensorx/kimi-k3.1-pro", max_output_tokens: 262144, context_window: 1048576 },
	];
	assert.deepEqual(
		projectChatModels(rows).map((m) => [m.maxTokens, m.contextWindow]),
		[
			[131072, 1048576],
			[262144, 1048576],
		],
	);
	assert.equal(projectChatModels([{ ...rows[0], max_output_tokens: 8192 }])[0]?.maxTokens, 8192);
});

test("decision discovery uses authenticated regional endpoint and projects documented pricing", async () => {
	const id = "azure/decision-1@francecentral";
	const calls: [string, RequestInit | undefined][] = [];
	const models = await fetchDecisionModels({
		apiKey: "test-token",
		fetch: async (url, opts) => {
			calls.push([String(url), opts]);
			return response([
				{ id, api: "decision", object: "model", pricing: { input: 4.2e-8, output: 0 }, geolocation: "eu" },
				{ id, api: "decision", name: "Repeated row" },
				{ id: "openai/gpt-6-luna", api: "decision", pricing: { input: 1e-7 } },
				{
					id: "azure/gpt-5.5@eu",
					api: "decision",
					name: "Custom classifier",
					supports_vision: true,
					context_window: 32000,
					pricing: { input: 0.000003, output: 0.00001 },
				},
				{ id: "missing/metadata", pricing: { input: -1 }, supports_vision: "true", context_window: 0 },
				null,
				[],
				{},
				{ id: "bad id" },
				{ id: "p/chat", api: "chat" },
			]);
		},
	});
	assert.deepEqual(models, [
		{ id, name: id, input: ["text"], contextWindow: 128000, cost: { input: 4.2e-8 * 1e6 } },
		{
			id: "openai/gpt-6-luna",
			name: "openai/gpt-6-luna",
			input: ["text"],
			contextWindow: 128000,
			cost: { input: 1e-7 * 1e6 },
		},
		{
			id: "azure/gpt-5.5@eu",
			name: "Custom classifier",
			input: ["text", "image"],
			contextWindow: 32000,
			cost: { input: 3 },
		},
		{ id: "missing/metadata", name: "missing/metadata", input: ["text"], contextWindow: 128000, cost: { input: 0 } },
	]);
	assert.deepEqual(
		calls.map(([url]) => url),
		["https://router.eu.requesty.ai/v1/models/decision"],
	);
	assert.equal(new Headers(calls[0]?.[1]?.headers).get("authorization"), "Bearer test-token");
	assert.equal(calls[0]?.[1]?.redirect, "error");
});

test("image catalog requests /models/image and projects text and per-token image output prices", async () => {
	const calls: [string, RequestInit | undefined][] = [];
	const models = await fetchImageModels({
		apiKey: "test-token",
		fetch: async (url, opts) => {
			calls.push([String(url), opts]);
			return response([
				{
					id: "azure/openai/gpt-image-2",
					api: "image",
					name: "GPT Image 2",
					pricing: { input_text: 5e-6, input_image: 8e-6, output_text: 1e-5, output_image: 3e-5 },
				},
				{ id: "vertex/gemini-x-image", api: "image", pricing: { input_text: 3e-7, output_text: 2.5e-6 } },
				{ id: "azure/openai/gpt-image-2", api: "image", name: "Repeated" },
				{ id: "p/chat", api: "chat", pricing: { input_text: 1 } },
				{ id: "meta/Muse Image 2.0", api: "image", pricing: { output_per_image: 0.01 } },
				{ id: "p/invalid\twhitespace", api: "image" },
				null,
			]);
		},
	});
	assert.deepEqual(models, [
		{ id: "azure/openai/gpt-image-2", name: "GPT Image 2", cost: { input: 5, output: 10, imageOutput: 30 } },
		{ id: "vertex/gemini-x-image", name: "vertex/gemini-x-image", cost: { input: 0.3, output: 2.5 } },
		{ id: "meta/Muse Image 2.0", name: "meta/Muse Image 2.0", cost: { input: 0, output: 0 } },
	]);
	assert.deepEqual(
		calls.map(([u]) => u),
		["https://router.eu.requesty.ai/v1/models/image"],
	);
	assert.equal(new Headers(calls[0]?.[1]?.headers).get("authorization"), "Bearer test-token");
	assert.equal(calls[0]?.[1]?.redirect, "error");
});

test("chat discovery makes a fresh authenticated request each time", async () => {
	const calls: string[] = [];
	const fetch: typeof globalThis.fetch = async (url, options) => {
		assert.equal(String(url), "https://router.eu.requesty.ai/v1/models/chat");
		assert.equal(options?.redirect, "error");
		const auth = new Headers(options?.headers).get("authorization");
		assert.ok(auth);
		calls.push(auth);
		return response([row(`p/${calls.length}`)]);
	};
	for (const [i, key] of ["first", "second", "first"].entries()) {
		const models = await fetchChatModels({ apiKey: key, fetch });
		assert.equal(models[0]?.id, `p/${i + 1}`);
	}
	assert.deepEqual(calls, ["Bearer first", "Bearer second", "Bearer first"]);
});

test("an empty catalog succeeds, but a malformed response fails", async () => {
	assert.deepEqual(await fetchImageModels({ apiKey: "test", fetch: async () => response([]) }), []);
	await assert.rejects(fetchImageModels({ apiKey: "test", fetch: async () => Response.json({ nope: 1 }) }), {
		message: "Invalid Requesty model response",
	});
});

test("discovery does not expose upstream errors or read unsuccessful response bodies", async () => {
	const failed = new Response("secret-bearing body", { status: 403 });
	await assert.rejects(fetchDecisionModels({ apiKey: "test", fetch: async () => failed }), {
		message: "Requesty discovery HTTP 403",
	});
	assert.equal(failed.bodyUsed, false);
	await assert.rejects(
		fetchChatModels({
			apiKey: "test",
			fetch: async () => {
				throw new Error("secret-bearing exception");
			},
		}),
		{ message: "Requesty discovery failed or returned an invalid response" },
	);
});

test("timeout and caller cancellation bound a fetch that ignores abort", async () => {
	const fetch: typeof globalThis.fetch = () => new Promise(() => {});
	await assert.rejects(fetchChatModels({ apiKey: "test", timeoutMs: 10, fetch }), {
		message: "Requesty discovery timed out",
	});
	const controller = new AbortController();
	const pending = fetchDecisionModels({ apiKey: "test", signal: controller.signal, fetch });
	controller.abort(new Error("do not expose the abort reason"));
	await assert.rejects(pending, { message: "Requesty discovery was cancelled" });
	await assert.rejects(
		fetchImageModels({
			apiKey: "test",
			signal: controller.signal,
			fetch: async () => {
				assert.fail("must not fetch with a cancelled signal");
			},
		}),
		{ message: "Requesty discovery was cancelled" },
	);
});
