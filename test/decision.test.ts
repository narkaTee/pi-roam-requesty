import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyRequesty } from "../decision.ts";

const model = {
  type: "classifier" as const,
  id: "decision:openai/gpt-6-luna",
  name: "GPT-6 Luna",
  api: "pi-decision" as const,
  provider: "requesty",
  baseUrl: "https://router.eu.requesty.ai/v1",
  input: ["text" as const, "image" as const],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 8192,
};

const context = {
  state: { review: "Loved it" },
  questions: {
    positive: { type: "bool" as const, instructions: "The review is positive.", criteria: { true: "Positive", false: "Negative" } },
    genre: { type: "choice" as const, instructions: "Genre?", criteria: { fantasy: "Magic", mystery: "Crime" } },
    rating: { type: "score" as const, instructions: "Rating?", criteria: ["bad", "ok", "good"] },
  },
};

function fetchReturning(body: unknown, init: { status?: number; redirected?: boolean } = {}) {
  const seen: { url?: string; init?: RequestInit; body?: unknown } = {};
  const fetch = (async (input: string | URL | Request, requestInit?: RequestInit) => {
    seen.url = String(input);
    seen.init = requestInit;
    seen.body = JSON.parse(String(requestInit?.body));
    const response = new Response(typeof body === "string" ? body : JSON.stringify(body), {
      status: init.status ?? 200,
      headers: { "Content-Type": "application/json" },
    });
    if (init.redirected) Object.defineProperty(response, "redirected", { value: true });
    return response;
  }) as typeof globalThis.fetch;
  return { fetch, seen };
}

const okBody = {
  id: "rqsty-dcsn-1",
  answers: {
    positive: { type: "noul", noul: 0.73 },
    genre: { type: "choice", choice: "fantasy", confidence: 0.9, probabilities: { fantasy: 0.9, mystery: 0.1 } },
    rating: { type: "score", score: 1.5, confidence: 0.6 },
  },
  usage: { input_tokens: 10, output_tokens: 2 },
};

const auth = { Authorization: "Bearer test-key" };

test("posts to the fixed EU decisions endpoint with the stripped model id and bool mapped to noul", async () => {
  const { fetch, seen } = fetchReturning(okBody);
  await classifyRequesty(model, context, { fetch, headers: auth });
  assert.equal(seen.url, "https://router.eu.requesty.ai/v1/decisions");
  assert.equal(seen.init?.redirect, "error");
  assert.equal(new Headers(seen.init?.headers).get("authorization"), "Bearer test-key");
  const body = seen.body as { model: string; state: unknown; questions: Record<string, { type: string; instructions: string }> };
  assert.equal(body.model, "openai/gpt-6-luna");
  assert.equal(body.questions.positive?.type, "noul");
  assert.match(body.questions.positive?.instructions ?? "", /True means: Positive/);
  assert.match(body.questions.positive?.instructions ?? "", /False means: Negative/);
});

test("images are sent inside state as image_url data URLs", async () => {
  const { fetch, seen } = fetchReturning(okBody);
  await classifyRequesty(model, { ...context, images: [{ type: "image", mimeType: "image/png", data: "AAAA" }] }, { fetch, headers: auth });
  const state = (seen.body as { state: unknown[] }).state;
  assert.deepEqual(state[1], { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } });
});

test("maps validated answers and keeps the catalog model id in the result", async () => {
  const { fetch } = fetchReturning(okBody);
  const result = await classifyRequesty(model, context, { fetch, headers: auth });
  assert.equal(result.stopReason, "stop");
  assert.equal(result.model, "decision:openai/gpt-6-luna");
  assert.equal(result.responseId, "rqsty-dcsn-1");
  assert.deepEqual(result.answers.positive, { type: "bool", probability: 0.73 });
  assert.deepEqual(result.answers.genre, { type: "choice", choice: "fantasy", confidence: 0.9, probabilities: { fantasy: 0.9, mystery: 0.1 } });
  assert.deepEqual(result.answers.rating, { type: "score", score: 1.5, confidence: 0.6 });
  assert.equal(result.usage?.input, 10);
  assert.equal(result.usage?.output, 2);
});

test("a refusal fails the whole result without leaking provider text", async () => {
  const { fetch } = fetchReturning({ ...okBody, answers: { ...okBody.answers, positive: { type: "refusal" } } });
  const result = await classifyRequesty(model, context, { fetch, headers: auth });
  assert.equal(result.stopReason, "error");
  assert.deepEqual(result.answers, {});
  assert.match(result.errorMessage ?? "", /refused/);
});

test("rejects out-of-range or unknown values", async () => {
  const bad = { ...okBody, answers: { ...okBody.answers, positive: { type: "noul", noul: 1.5 } } };
  let result = await classifyRequesty(model, context, { ...fetchReturning(bad), headers: auth });
  assert.equal(result.stopReason, "error");
  const unknownChoice = { ...okBody, answers: { ...okBody.answers, genre: { type: "choice", choice: "romance", confidence: 0.5, probabilities: {} } } };
  result = await classifyRequesty(model, context, { ...fetchReturning(unknownChoice), headers: auth });
  assert.equal(result.stopReason, "error");
  const badScore = { ...okBody, answers: { ...okBody.answers, rating: { type: "score", score: 9, confidence: 0.5 } } };
  result = await classifyRequesty(model, context, { ...fetchReturning(badScore), headers: auth });
  assert.equal(result.stopReason, "error");
});

test("redirects and HTTP errors are reported without the response body", async () => {
  let result = await classifyRequesty(model, context, { ...fetchReturning({ error: { message: "secret detail" } }, { status: 401 }), headers: auth });
  assert.equal(result.stopReason, "error");
  assert.equal(result.errorMessage, "Requesty Decisions request failed (HTTP 401).");
  assert.doesNotMatch(result.errorMessage ?? "", /secret/);
  result = await classifyRequesty(model, context, { ...fetchReturning(okBody, { redirected: true }), headers: auth });
  assert.equal(result.stopReason, "error");
});

test("a request without a bearer authorization is refused before fetching", async () => {
  let called = false;
  const fetch = (async () => { called = true; return new Response("{}"); }) as typeof globalThis.fetch;
  const result = await classifyRequesty(model, context, { fetch });
  assert.equal(called, false);
  assert.equal(result.stopReason, "error");
});

test("a non-pi-decision model is rejected", async () => {
  const result = await classifyRequesty({ ...model, api: "openai-decisions" as "pi-decision" }, context, { fetch: fetchReturning(okBody).fetch, headers: auth });
  assert.equal(result.stopReason, "error");
});
