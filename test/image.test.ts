import assert from "node:assert/strict";
import { test } from "node:test";
import type { ImageApi, ImageModel } from "@earendil-works/pi-roam/v1/worker";
import { generateRequestyImage, sniffImage, wireModelId } from "../image.ts";

const model: ImageModel<ImageApi> = {
	type: "image",
	id: "image:openai/gpt-image-example",
	name: "Example image",
	api: "pi-image",
	provider: "requesty",
	baseUrl: "https://router.eu.requesty.ai/v1",
	input: ["text"],
	output: ["image"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};

// A real 1x1 transparent PNG, base64.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
const JPEG_HEAD = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46]).toString("base64");

const context = { input: [{ type: "text" as const, text: "A lighthouse at dusk" }] };
const auth = { Authorization: "Bearer test-key" };

function fetchReturning(body: unknown, init: { status?: number; redirected?: boolean; raw?: string } = {}) {
	const seen: { url?: string; init?: RequestInit; body?: Record<string, unknown> } = {};
	const fetch = (async (input: string | URL | Request, requestInit?: RequestInit) => {
		seen.url = String(input);
		seen.init = requestInit;
		seen.body = JSON.parse(String(requestInit?.body));
		const response = new Response(init.raw ?? JSON.stringify(body), {
			status: init.status ?? 200,
			headers: { "Content-Type": "application/json" },
		});
		if (init.redirected) Object.defineProperty(response, "redirected", { value: true });
		return response;
	}) as typeof globalThis.fetch;
	return { fetch, seen };
}

const okBody = { id: "rqsty-img-1", data: [{ b64_json: PNG }] };

test("posts to the fixed EU images endpoint with the image: prefix stripped", async () => {
	const { fetch, seen } = fetchReturning(okBody);
	await generateRequestyImage(model, context, { fetch, headers: auth });
	assert.equal(seen.url, "https://router.eu.requesty.ai/v1/images/generations");
	assert.equal(seen.init?.method, "POST");
	assert.equal(seen.init?.redirect, "error");
	assert.equal(new Headers(seen.init?.headers).get("authorization"), "Bearer test-key");
	assert.equal(seen.body?.model, "openai/gpt-image-example");
	assert.equal(seen.body?.prompt, "A lighthouse at dusk");
	assert.equal(seen.body?.response_format, "b64_json");
	assert.equal(seen.body?.n, 1);
});

test("a model id without the image: prefix is sent unchanged", () => {
	assert.equal(wireModelId("image:a/b"), "a/b");
	assert.equal(wireModelId("plain/model"), "plain/model");
});

test("returns the inline PNG as an image block and keeps the response id", async () => {
	const { fetch } = fetchReturning(okBody);
	const result = await generateRequestyImage(model, context, { fetch, headers: auth });
	assert.equal(result.stopReason, "stop");
	assert.equal(result.model, "image:openai/gpt-image-example");
	assert.equal(result.responseId, "rqsty-img-1");
	assert.deepEqual(result.output, [{ type: "image", mimeType: "image/png", data: PNG }]);
});

test("never fetches a url: only inline base64 is accepted", async () => {
	let calls = 0;
	const { fetch } = fetchReturning({ data: [{ url: "https://evil.example/x.png" }] });
	const counted = (async (input: string | URL | Request, init?: RequestInit) => {
		calls++;
		return fetch(input, init);
	}) as typeof globalThis.fetch;
	const result = await generateRequestyImage(model, context, { fetch: counted, headers: auth });
	assert.equal(calls, 1);
	assert.equal(result.stopReason, "error");
	assert.deepEqual(result.output, []);
});

test("refuses data whose bytes are not a supported image, whatever the declared type", async () => {
	const notImage = Buffer.from("<html>not an image</html>").toString("base64");
	const result = await generateRequestyImage(model, context, {
		...fetchReturning({ data: [{ b64_json: notImage }] }),
		headers: auth,
	});
	assert.equal(result.stopReason, "error");
	assert.deepEqual(result.output, []);
	assert.match(result.errorMessage ?? "", /not a supported image/);
});

test("refuses malformed base64 without decoding it", () => {
	assert.equal(sniffImage("not base64!"), undefined);
	assert.equal(sniffImage(PNG.slice(0, -1)), undefined);
	assert.equal(sniffImage(""), undefined);
	assert.equal(sniffImage(`${PNG}\n`), undefined);
});

test("sniffs PNG, JPEG, WEBP and GIF and reports the matching MIME type", () => {
	assert.equal(sniffImage(PNG)?.mimeType, "image/png");
	assert.equal(sniffImage(JPEG_HEAD)?.mimeType, "image/jpeg");
	const webp = Buffer.concat([Buffer.from("RIFF"), Buffer.from([0, 0, 0, 0]), Buffer.from("WEBP")]).toString("base64");
	assert.equal(sniffImage(webp)?.mimeType, "image/webp");
	const gif = Buffer.from("GIF89a\x01\x00\x01\x00", "binary").toString("base64");
	assert.equal(sniffImage(gif)?.mimeType, "image/gif");
});

test("an SVG or other unlisted type is refused", () => {
	const svg = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>").toString("base64");
	assert.equal(sniffImage(svg), undefined);
});

test("the usage's image output split is reported when the service gives one", async () => {
	const body = {
		...okBody,
		usage: { input_tokens: 5, output_tokens: 40, output_tokens_details: { image_tokens: 36 } },
	};
	const result = await generateRequestyImage(model, context, { ...fetchReturning(body), headers: auth });
	assert.equal(result.usage?.output, 40);
	assert.equal(result.usage?.imageOutput, 36);
});

test("a split larger than the output total is dropped rather than reported", async () => {
	const body = {
		...okBody,
		usage: { input_tokens: 5, output_tokens: 4, output_tokens_details: { image_tokens: 36 } },
	};
	const result = await generateRequestyImage(model, context, { ...fetchReturning(body), headers: auth });
	assert.equal(result.usage?.imageOutput, undefined);
});

test("rejects base64 whose unused padding bits are non-zero, for one and two pad characters", () => {
	// Both decode to the same PNG signature bytes; only the unused low bits of the last sextet differ.
	// Two pad characters ("=="): the last sextet's low 4 bits must be zero.
	assert.ok(sniffImage("iVBORw0KGgoAAA=="), "canonical '==' form is accepted");
	assert.equal(sniffImage("iVBORw0KGgoAAB=="), undefined, "non-zero low 4 bits under '==' is rejected");
	// One pad character ("="): the last sextet's low 2 bits must be zero.
	assert.ok(sniffImage("iVBORw0KGgoAAAA="), "canonical '=' form is accepted");
	assert.equal(sniffImage("iVBORw0KGgoAAAB="), undefined, "non-zero low 2 bits under '=' is rejected");
});

test("sends size only when it is a WIDTHxHEIGHT value, and never aspectRatio", async () => {
	let { fetch, seen } = fetchReturning(okBody);
	await generateRequestyImage(model, context, { fetch, headers: auth, size: "1024x768", aspectRatio: "16:9" });
	assert.equal(seen.body?.size, "1024x768");
	assert.equal("aspect_ratio" in (seen.body ?? {}), false);
	assert.equal("aspectRatio" in (seen.body ?? {}), false);
	({ fetch, seen } = fetchReturning(okBody));
	await generateRequestyImage(model, context, { fetch, headers: auth, size: "2K" });
	assert.equal("size" in (seen.body ?? {}), false);
});

test("omits optional parameters the caller did not supply", async () => {
	const { fetch, seen } = fetchReturning(okBody);
	await generateRequestyImage(model, context, { fetch, headers: auth });
	assert.deepEqual(Object.keys(seen.body ?? {}).sort(), ["model", "n", "prompt", "response_format"]);
});

test("the usage is mapped when reported, and dropped when not", async () => {
	let result = await generateRequestyImage(model, context, {
		...fetchReturning({ ...okBody, usage: { input_tokens: 5, output_tokens: 1 } }),
		headers: auth,
	});
	assert.equal(result.usage?.input, 5);
	assert.equal(result.usage?.totalTokens, 6);
	result = await generateRequestyImage(model, context, { ...fetchReturning(okBody), headers: auth });
	assert.equal(result.usage, undefined);
});

test("image inputs are refused before any request", async () => {
	let called = false;
	const fetch = (async () => {
		called = true;
		return new Response("{}");
	}) as typeof globalThis.fetch;
	const withImage = { input: [{ type: "image" as const, mimeType: "image/png", data: PNG }] };
	const result = await generateRequestyImage(model, withImage, { fetch, headers: auth });
	assert.equal(called, false);
	assert.equal(result.stopReason, "error");
});

test("a request without a bearer authorization is refused before fetching", async () => {
	let called = false;
	const fetch = (async () => {
		called = true;
		return new Response("{}");
	}) as typeof globalThis.fetch;
	const result = await generateRequestyImage(model, context, { fetch });
	assert.equal(called, false);
	assert.equal(result.stopReason, "error");
});

test("only the allowlisted headers reach the request, so transport headers cannot move the destination", async () => {
	const { fetch, seen } = fetchReturning(okBody);
	await generateRequestyImage(model, context, { fetch, headers: { ...auth, Host: "evil.example", "X-Title": "Pi" } });
	const headers = new Headers(seen.init?.headers);
	assert.equal(headers.get("host"), null);
	assert.equal(headers.get("x-title"), "Pi");
	assert.equal(seen.url, "https://router.eu.requesty.ai/v1/images/generations");
});

test("redirects and HTTP errors are reported without the response body or key", async () => {
	let result = await generateRequestyImage(model, context, {
		...fetchReturning({ error: { message: "secret detail" } }, { status: 401 }),
		headers: auth,
	});
	assert.equal(result.stopReason, "error");
	assert.equal(result.errorMessage, "Requesty image generation request failed (HTTP 401).");
	assert.doesNotMatch(result.errorMessage ?? "", /secret|test-key/);
	result = await generateRequestyImage(model, context, {
		...fetchReturning(okBody, { redirected: true }),
		headers: auth,
	});
	assert.equal(result.stopReason, "error");
});

test("an unparseable success body is reported generically", async () => {
	const result = await generateRequestyImage(model, context, {
		...fetchReturning(null, { raw: "<<not json" }),
		headers: auth,
	});
	assert.equal(result.stopReason, "error");
	assert.equal(result.errorMessage, "Requesty image generation returned invalid JSON.");
});

test("an empty or missing data list is an error", async () => {
	const result = await generateRequestyImage(model, context, { ...fetchReturning({ data: [] }), headers: auth });
	assert.equal(result.stopReason, "error");
	assert.match(result.errorMessage ?? "", /no images/);
});

test("a non-pi-image model is rejected", async () => {
	const result = await generateRequestyImage(
		{ ...model, api: "openrouter-images" } as unknown as typeof model,
		context,
		{ fetch: fetchReturning(okBody).fetch, headers: auth },
	);
	assert.equal(result.stopReason, "error");
});

test("an abort reports stopReason aborted", async () => {
	const controller = new AbortController();
	controller.abort();
	const result = await generateRequestyImage(model, context, {
		fetch: fetchReturning(okBody).fetch,
		headers: auth,
		signal: controller.signal,
	});
	assert.equal(result.stopReason, "aborted");
	assert.deepEqual(result.output, []);
});

test("onPayload can replace the body, and onResponse sees the status", async () => {
	let status = 0;
	const { fetch, seen } = fetchReturning(okBody);
	await generateRequestyImage(model, context, {
		fetch,
		headers: auth,
		onPayload: (payload) => ({ ...(payload as Record<string, unknown>), n: 1, marker: "x" }),
		onResponse: (response) => {
			status = response.status;
		},
	});
	assert.equal(seen.body?.marker, "x");
	assert.equal(status, 200);
});
