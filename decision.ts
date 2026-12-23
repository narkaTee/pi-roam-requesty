import {
  calculateCost, type ClassifierAnswer, type ClassifierContext, type ClassifierModel,
  type ClassifierOptions, type ClassifierQuestion, type ClassifierResult, type Usage,
} from "@earendil-works/pi-roam/v1/worker";

const ENDPOINT = "https://router.eu.requesty.ai/v1/decisions";

/** Only locally defined messages may be reported as errors. */
class DecisionError extends Error {}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function wireQuestion(question: ClassifierQuestion) {
  if (question.type !== "bool") {
    return { type: question.type, instructions: question.instructions, criteria: question.criteria };
  }
  const { instructions, criteria } = question;
  return {
    type: "noul",
    instructions: [instructions, criteria.true && `True means: ${criteria.true}`, criteria.false && `False means: ${criteria.false}`]
      .filter(Boolean).join("\n"),
  };
}

function numberInRange(value: unknown, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > max) {
    throw new DecisionError("Requesty Decisions returned an invalid answer value.");
  }
  return value;
}

function parseAnswer(question: ClassifierQuestion, answer: unknown): ClassifierAnswer {
  if (!record(answer)) throw new DecisionError("Requesty Decisions did not return an answer for every question.");
  if (answer.type === "refusal") throw new DecisionError("Requesty Decisions refused to answer a question.");
  switch (question.type) {
    case "bool":
      if (answer.type === "noul") return { type: "bool", probability: numberInRange(answer.noul, 1) };
      break;
    case "choice": {
      if (answer.type !== "choice") break;
      const { choice, probabilities } = answer;
      if (typeof choice !== "string" || !Object.hasOwn(question.criteria, choice) ||
        !record(probabilities) || !Object.hasOwn(probabilities, choice)) {
        throw new DecisionError("Requesty Decisions returned an invalid choice.");
      }
      return {
        type: "choice",
        choice,
        confidence: numberInRange(answer.confidence, 1),
        probabilities: Object.fromEntries(Object.entries(probabilities).map(([key, value]) => {
          if (!Object.hasOwn(question.criteria, key)) throw new DecisionError("Requesty Decisions returned an invalid choice.");
          return [key, numberInRange(value, 1)];
        })),
      };
    }
    case "score":
      if (answer.type === "score") {
        // The wire score already uses Pi's zero-based, potentially fractional scale.
        return { type: "score", score: numberInRange(answer.score, question.criteria.length - 1), confidence: numberInRange(answer.confidence, 1) };
      }
      break;
  }
  throw new DecisionError("Requesty Decisions returned an unexpected answer type.");
}

function parseUsage(model: ClassifierModel<"pi-decision">, value: unknown): Usage | undefined {
  if (!record(value)) return undefined;
  const { input_tokens: input, output_tokens: output } = value;
  if (typeof input !== "number" || !Number.isSafeInteger(input) || input < 0 ||
    typeof output !== "number" || !Number.isSafeInteger(output) || output < 0 || !Number.isSafeInteger(input + output)) return undefined;
  const usage: Usage = {
    input, output, cacheRead: 0, cacheWrite: 0, totalTokens: input + output,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
  calculateCost(model, usage);
  return usage;
}

/** The model is advertised as `pi-decision`, but speaks Requesty's /decisions protocol. */
export async function classifyRequesty(
  model: ClassifierModel<"pi-decision">,
  context: ClassifierContext,
  options?: ClassifierOptions,
): Promise<ClassifierResult> {
  const result: ClassifierResult = {
    api: model.api, provider: model.provider, model: model.id, answers: {}, stopReason: "stop", timestamp: Date.now(),
  };
  try {
    if (model.api !== "pi-decision") throw new DecisionError("Unsupported Requesty classifier API.");
    const images = context.images ?? [];
    if (images.length && !model.input.includes("image")) {
      throw new DecisionError("This Requesty Decisions model does not accept image input.");
    }
    const state = images.length === 0 ? context.state : [context.state, ...images.map(image => ({
      type: "image_url",
      image_url: { url: `data:${image.mimeType};base64,${image.data}` },
    }))];
    const payload = {
      model: model.id.replace(/^decision:/, ""),
      state,
      questions: Object.fromEntries(Object.entries(context.questions).map(([id, question]) => [id, wireQuestion(question)])),
    };

    const headers = new Headers({ "Content-Type": "application/json" });
    // The provider setting supplies these headers. Arbitrary transport headers (e.g. Host) shouldn't
    // override the destination; neither a model's baseUrl nor a redirect can change it.
    for (const [name, value] of Object.entries(options?.headers ?? {})) {
      const lower = name.toLowerCase();
      if (value !== null && ["authorization", "http-referer", "x-title"].includes(lower)) headers.set(lower, value);
    }
    if (!/^Bearer \S+$/i.test(headers.get("authorization") ?? "")) {
      throw new DecisionError("Requesty Decisions requires a bearer authorization header.");
    }
    const timeout = options?.timeoutMs === undefined ? undefined : AbortSignal.timeout(options.timeoutMs);
    const signal = options?.signal && timeout ? AbortSignal.any([options.signal, timeout]) : options?.signal ?? timeout;
    signal?.throwIfAborted();
    const replacement = await options?.onPayload?.(payload, model);
    signal?.throwIfAborted();
    const response = await (options?.fetch ?? globalThis.fetch)(ENDPOINT, {
      method: "POST", redirect: "error", headers, signal, body: JSON.stringify(replacement ?? payload),
    });
    if (response.redirected || !response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new DecisionError(`Requesty Decisions request failed (HTTP ${response.status}).`);
    }
    await options?.onResponse?.({ status: response.status, headers: Object.fromEntries(response.headers) }, model);
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new DecisionError("Requesty Decisions returned invalid JSON.");
    }
    signal?.throwIfAborted();
    if (!record(body) || !record(body.answers)) throw new DecisionError("Requesty Decisions returned an invalid response.");
    const usage = parseUsage(model, body.usage);
    if (usage) result.usage = usage;
    const answers = body.answers;
    result.answers = Object.fromEntries(Object.entries(context.questions).map(([id, question]) => [
      id, parseAnswer(question, Object.hasOwn(answers, id) ? answers[id] : undefined),
    ]));
    if (typeof body.id === "string" && body.id) result.responseId = body.id;
  } catch (error) {
    const aborted = options?.signal?.aborted;
    result.stopReason = aborted ? "aborted" : "error";
    result.errorMessage = aborted ? "Requesty Decisions request was aborted." : error instanceof DecisionError ? error.message : "Requesty Decisions request failed.";
  }
  return result;
}
