import { defineFacet, invalid, obj, type Api, type Context, type Model, type PersonId, reportError } from "@earendil-works/pi-roam/v1";
import { flowOf } from "@earendil-works/pi-roam/v1/auth";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { CredentialFlows, saveSignInCredential } from "@earendil-works/pi-roam/v1/server/auth";
import { CheckSchedule, ModelDefinitions, ModelRows, modelRows, modelInfo, modelDefinition, typedModelInfo } from "@earendil-works/pi-roam/v1/server/providers";
import { Secrets, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import { DEFAULT_PROMPT_CACHE, ProviderId, type ModelInfo, type ModelsRefreshedAt } from "@earendil-works/pi-roam/v1/providers";
import type { ModelTypeMap } from "@earendil-works/pi-roam/v1/worker";
import { createCatalog, createDecisionCatalog, createImageCatalog, isDecisionOnlyId, isBlockedGeminiChatId, chatOutputLimit, CACHE_TTL_MS, DEFAULT_BASE_URL, type CatalogModel, type DecisionCatalogModel, type ImageCatalogModel } from "./catalog.js";
import { Requesty, messages } from "./contract.ts";
import { Store, serveStore } from "./store.ts";
import { requestyPlugin } from "./plugin.ts";

const Offered = requestyPlugin.local("offered", { version: 1, params: { provider: ProviderId }, members: { rows: ModelRows } });

const flow = flowOf(Requesty);
function person(by: {kind: string; person?: PersonId}): PersonId {
  if (by.kind !== "person" || !by.person) throw invalid("args", "Requesty sign-in requires a person");
  return by.person;
}
function credential(value: unknown): { type: "api_key"; key: string } {
  if (!value || typeof value !== "object" || !("type" in value) || value.type !== "api_key" || !("key" in value) || typeof value.key !== "string" || !value.key.trim()) throw invalid("args", "Invalid Requesty credential");
  return { type: "api_key", key: value.key };
}
function definition(model: CatalogModel): Model<Api> {
  // Discovery can select the reference extension's OpenAI routes; only fixed Requesty
  // endpoints are used. A model-supplied URL is never trusted with the credential.
  const openai = model.api === "openai-completions";
  return { ...model, maxTokens: chatOutputLimit(model.id, model.maxTokens), provider: "requesty", api: openai ? "openai-completions" : "anthropic-messages", baseUrl: openai ? "https://router.eu.requesty.ai/v1" : "https://router.eu.requesty.ai" } as Model<Api>;
}

const decisionId = (id: string) => `decision:${id}`;
function decisionDefinition(model: DecisionCatalogModel): ModelTypeMap["classifier"] {
  return {
    ...model, id: decisionId(model.id), type: "classifier", api: "pi-decision", provider: "requesty",
    baseUrl: DEFAULT_BASE_URL, cost: { input: model.cost.input, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
}

const imageId = (id: string) => `image:${id}`;
function imageDefinition(model: ImageCatalogModel): ModelTypeMap["image"] {
  return {
    ...model, id: imageId(model.id), type: "image", api: "pi-image", provider: "requesty",
    baseUrl: DEFAULT_BASE_URL, input: ["text"], output: ["image"],
    cost: { ...model.cost, cacheRead: 0, cacheWrite: 0 },
  };
}

export default defineFacet((host, self) => {
  serveStore(host);
  host.serve(Offered, ({ provider }, self) => {
    const account = self.get(Store, {}).accounts.at(provider);
    return { rows: modelRows(self, self.derive([account], ([row]): ModelInfo[] => (row.models as CatalogModel[]).filter(item => !isDecisionOnlyId(item.id) && !isBlockedGeminiChatId(item.id)).map(item => modelInfo(definition(item)))) ) };
  });
  self.contribute(CredentialFlows, [{
    flow, methods: [{ method: "api_key", label: messages.message("apiKey") }], failures: "own",
    run: async interaction => ({ type: "api_key", key: await interaction.prompt({ type: "secret", message: "Requesty API key" }) }),
  }]);
  self.contribute(ModelDefinitions, [{
    kind: Requesty.name,
    definition: async (provider, model, ctx) => {
      const store = await ctx.get(Store, {});
      const account = await store.accounts.get(provider, ctx);
      const chat = account?.models.find(item => item.id === model && !isDecisionOnlyId(item.id) && !isBlockedGeminiChatId(item.id));
      if (chat) return modelDefinition(definition(chat));
      const decision = account?.decisions.find(item => decisionId(item.id) === model);
      if (decision) return modelDefinition(decisionDefinition(decision));
      const image = account?.images.find(item => imageId(item.id) === model);
      return image ? modelDefinition(imageDefinition(image)) : undefined;
    },
    typed: async (provider, ctx) => {
      const store = await ctx.get(Store, {});
      const account = await store.accounts.get(provider, ctx);
      if (!account) return [];
      const chatIds = new Set(account.models.map(item => item.id));
      return [
        ...account.decisions.filter(item => !chatIds.has(decisionId(item.id))).map(item => typedModelInfo(decisionDefinition(item))),
        ...account.images.filter(item => !chatIds.has(imageId(item.id))).map(item => typedModelInfo(imageDefinition(item))),
      ];
    },
  }]);
  thingServer(host, Requesty, {
    policy: { restrict: {} },
    making: async ({ thing, input, by }, ctx) => {
      const saved = await saveSignInCredential({ person: person(by), attempt: input.attempt, flow, thing, binding: "unbound" }, value => ({ value: credential(value), metadata: null }), ctx);
      const store = await ctx.get(Store, {});
      await store.select({ provider: thing as ProviderId, token: saved.token }, ctx);
    },
    deleted: async (thing, ctx) => { await (await ctx.get(Store, {})).remove({ provider: thing as ProviderId }, ctx); },
    implement: ({ thing, caller, self }) => {
      const provider = thing as ProviderId;
      const store = self.get(Store, {});
      const accounts = store.accounts.at(provider);
      const secrets = self.get(Secrets, {});
      const schedule = new CheckSchedule();
      let running: Promise<void> | undefined;
      const refresh = (ctx: Context): Promise<void> => {
        if (running) return running;
        const current = (async () => {
          const account = await store.accounts.get(provider, ctx);
          if (!account?.token) throw invalid("args", "Requesty requires sign-in");
          const [chat, decision, image] = await withSecret(secrets, { thing, token: account.token }, bytes => {
            const key = credential(JSON.parse(new TextDecoder().decode(bytes))).key;
            return Promise.allSettled([
              createCatalog({ apiKey: key }).get({ force: true }),
              createDecisionCatalog({ apiKey: key }).get({ force: true }),
              createImageCatalog({ apiKey: key }).get({ force: true }),
            ]);
          }, ctx);
          const models = chat.status === "fulfilled" && !chat.value.warning ? chat.value.models : undefined;
          const decisions = decision.status === "fulfilled" && !decision.value.warning ? decision.value.models : undefined;
          const images = image.status === "fulfilled" && !image.value.warning ? image.value.models : undefined;
          ctx.abortSignal?.throwIfAborted();
          if (models !== undefined || decisions !== undefined || images !== undefined) {
            await store.catalog({
              provider, token: account.token, refreshedAt: Date.now(),
              ...(models !== undefined ? { models } : {}),
              ...(decisions !== undefined ? { decisions } : {}),
              ...(images !== undefined ? { images } : {}),
            }, ctx);
          }
          const failed = [models === undefined && "chat", decisions === undefined && "decision", images === undefined && "image"].filter(Boolean);
          if (failed.length) {
            throw new Error(`Requesty could not refresh: ${failed.join(", ")}; previous entries for those catalogs were kept`);
          }
        })();
        running = current;
        void current.finally(() => { if (running === current) running = undefined; }).catch(() => {});
        return current;
      };
      const due = (account: { token: string; refreshedAt: number; decisionsRefreshedAt: number; imagesRefreshedAt: number } | undefined) => {
        const refreshedAt = account ? Math.min(account.refreshedAt, account.decisionsRefreshedAt, account.imagesRefreshedAt) : 0;
        schedule.dueAt(!account?.token ? Number.POSITIVE_INFINITY : refreshedAt ? refreshedAt + CACHE_TTL_MS : 0);
      };
      self.on(accounts, ({ value }) => due(value));
      self.onLive(async ctx => {
        due(await store.accounts.get(provider, ctx));
        await schedule.run(async context => {
          try { await refresh(context); due(await store.accounts.get(provider, context)); }
          catch (_error) {
            // Do not log a provider response, credential, or URL. Keep the previous list and retry later.
            reportError("Requesty model refresh failed; will retry", "Requesty catalog unavailable", context);
            schedule.dueIn(15 * 60 * 1000);
          }
        }, ctx);
      });
      const rows = self.get(Offered, { provider }).rows;
      return {
        info: self.derive([accounts], ([account]) => ({ providerType: "requesty" as never, providerName: "Requesty", method: "api_key" as const, status: account.token ? "signedIn" as const : "signInAgain" as const, catalog: { kind: "listed" as const } })),
        models: self.list("models", rows).value,
        modelsRefreshedAt: self.derive([accounts], ([account]): ModelsRefreshedAt => account.refreshedAt ? { kind: "refreshed", at: account.refreshedAt as never } : { kind: "never" }),
        promptCache: self.derive([accounts], ([account]) => account.promptCache),
        authorize: async (_args, ctx) => {
          const account = await store.accounts.get(provider, ctx);
          if (!account?.token) throw invalid("args", "Requesty requires sign-in");
          return withSecret(secrets, { thing, token: account.token }, bytes => {
            const key = credential(JSON.parse(new TextDecoder().decode(bytes))).key;
            return { auth: { headers: { Authorization: `Bearer ${key}`, "HTTP-Referer": "https://pi.dev", "X-Title": "Pi Roam" } }, source: "Requesty API key" };
          }, ctx);
        },
        signInAgain: async ({ attempt }, ctx) => {
          const saved = await saveSignInCredential({ person: person(caller), attempt, flow, thing, binding: "unbound" }, value => ({ value: credential(value), metadata: null }), ctx);
          const previous = await store.select({ provider, token: saved.token }, ctx);
          if (previous) await (await ctx.get(Secrets, {})).remove({ thing, token: previous }, ctx);
          return null;
        },
        refreshModels: async (_args, ctx) => { await refresh(ctx); due(await store.accounts.get(provider, ctx)); return null; },
        setPromptCache: async (change, ctx) => {
          const account = await store.accounts.get(provider, ctx);
          return store.cache({ provider, promptCache: { ...(account?.promptCache ?? DEFAULT_PROMPT_CACHE), ...change } }, ctx);
        },
      };
    },
  });
});
