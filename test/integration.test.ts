import assert from "node:assert/strict";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import {
	arr,
	bool,
	BACKGROUND_CONTEXT as context,
	createHost,
	defineFacet,
	type Facet,
	method,
	nul,
	num,
	obj,
	oneOf,
	openStore,
	opt,
	type PiRoamPrincipal,
	Server,
	sqliteBackend,
	str,
} from "@earendil-works/pi-roam/v1";
import { PromptCache, ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { callerKey, openNodeSqliteDatabase } from "@earendil-works/pi-roam/v1/server";
import { ModelDefinitions } from "@earendil-works/pi-roam/v1/server/providers";
import { Secrets } from "@earendil-works/pi-roam/v1/server/secrets";
import { ids, pluginFacet, testPlugin } from "@earendil-works/pi-roam/v1/testing";
import { ModelProviderCode } from "@earendil-works/pi-roam/v1/worker/providers";
import { projectChatModels } from "../catalog.ts";
import { Requesty } from "../contract.ts";
import { requestyPlugin } from "../plugin.ts";
import { Accounts, DecisionRow, ImageRow, Store, serveStore } from "../store.ts";

// The test's Pi package lives under the project. Copy only the plugin out of that
// dependency tree: Pi's build treats its own contracts as host files, not plugin files.
let root: string;
before(async () => {
	root = await mkdtemp(join(tmpdir(), "requesty-plugin-test-"));
	for (const file of [
		"package.json",
		"plugin.json",
		"plugin.ts",
		"contract.ts",
		"catalog.ts",
		"routing.ts",
		"store.ts",
		"refresh.ts",
		"server.ts",
		"worker.ts",
		"decision.ts",
		"image.ts",
		"web.tsx",
		"README.md",
	])
		await cp(new URL(`../${file}`, import.meta.url), join(root, file));
});
after(async () => {
	await rm(root, { recursive: true, force: true });
});

const unusedSecret = () => {
	throw new Error("unexpected vault call");
};
const storeTestVault = {
	name: "test.vault",
	facet: defineFacet((host) => {
		host.serve(Secrets, () => ({
			put: unusedSecret,
			get: unusedSecret,
			replace: unusedSecret,
			remove: unusedSecret,
			keepOnly: async () => null,
			seal: unusedSecret,
			unseal: unusedSecret,
			stageRecoveryKey: unusedSecret,
			unstageRecoveryKey: unusedSecret,
		}));
	}),
};

test("server and worker facets build with Pi's production builder", async () => {
	assert.ok((await pluginFacet(root, "server", context)).facet);
	assert.ok((await pluginFacet(root, "worker", context)).facet);
});

test("store persists chat metadata and refuses stale sign-in refresh", async () => {
	const tested = await testPlugin(root, { kind: "server", stubs: [storeTestVault] }, context);
	try {
		const store = await tested.host.get(Store, {}, context);
		const provider = ids.thing("requesty-test", Requesty);
		await store.select({ provider, token: "first" }, context);
		const models = projectChatModels([{ id: "mistral/test", context_window: 100, max_output_tokens: 10 }]);
		await store.catalog({ provider, token: "first", models, refreshedAt: 123 }, context);
		const account = await store.accounts.get(provider, context);
		assert.deepEqual(account?.models, models);
		await store.select({ provider, token: "second" }, context);
		await assert.rejects(store.catalog({ provider, token: "first", models, refreshedAt: 456 }, context));
		const replaced = await store.accounts.get(provider, context);
		assert.equal(replaced?.token, "second");
		assert.deepEqual(replaced?.models, []);
	} finally {
		await tested.close(context);
	}
});

test("migrates v1 and v2 accounts without losing sign-in, existing catalogs, or preferences", () => {
	const models = projectChatModels([{ id: "mistral/example" }]);
	const old = {
		token: "opaque-token",
		models: models.map((model) => ({
			...model,
			api: "openai-completions",
			baseUrl: "https://router.eu.requesty.ai/v1",
		})),
		refreshedAt: 100,
		promptCache: { retention: "short" as const, warm: false },
	};
	assert.deepEqual(Accounts.migrate(old, 1, context), {
		...old,
		models,
		decisions: [],
		decisionsRefreshedAt: 0,
		images: [],
		imagesRefreshedAt: 0,
	});
	const v2 = {
		...old,
		decisions: [
			{ id: "azure/example", name: "Decision", input: ["text"], cost: { input: 1 }, contextWindow: 128000 },
		],
		decisionsRefreshedAt: 200,
	};
	assert.deepEqual(Accounts.migrate(v2, 2, context), { ...v2, models, images: [], imagesRefreshedAt: 0 });
});

test("reopens a v3 cache without legacy routing fields or loss of account data", async () => {
	const v3Schema = obj({
		token: str(),
		models: arr(
			obj({
				id: str(),
				name: str(),
				reasoning: bool(),
				api: opt(oneOf("openai-completions")),
				baseUrl: opt(str()),
				input: arr(oneOf("text", "image")),
				cost: obj({ input: num(), output: num(), cacheRead: num(), cacheWrite: num() }),
				contextWindow: num(),
				maxTokens: num(),
			}),
		),
		refreshedAt: num(),
		promptCache: PromptCache,
		decisions: arr(DecisionRow),
		decisionsRefreshedAt: num(),
		images: arr(ImageRow),
		imagesRefreshedAt: num(),
	});
	const models = projectChatModels([{ id: "mistral/example@eu" }, { id: "anthropic/example" }]);
	const [mistral, anthropic] = models;
	assert.ok(mistral && anthropic);
	const account = {
		token: "opaque-token",
		models,
		refreshedAt: 100,
		promptCache: { retention: "long" as const, warm: false },
		decisions: [
			{
				id: "classifier/example",
				name: "Classifier",
				input: ["text" as const],
				cost: { input: 1 },
				contextWindow: 100,
			},
		],
		decisionsRefreshedAt: 200,
		images: [{ id: "image/example", name: "Image", cost: { input: 1, output: 2, imageOutput: 3 } }],
		imagesRefreshedAt: 300,
	};
	const oldDocument = requestyPlugin.document("accounts", {
		schema: v3Schema,
		version: 3,
		keyed: true,
		persist: true,
		initial: () => ({
			...account,
			token: "",
			models: [
				{ ...mistral, api: "openai-completions" as const, baseUrl: "https://router.eu.requesty.ai/v1" },
				anthropic,
			],
		}),
		checkpointWhen: () => true,
	});
	const oldStore = requestyPlugin.local("store", {
		version: 4,
		params: {},
		members: { seed: method(obj({ provider: ProviderId }), nul()) },
	});
	const oldFacet = defineFacet((host) => {
		host.serve(oldStore, (_params, self) => {
			const accounts = self.document(oldDocument);
			return {
				seed: async ({ provider }, ctx) => {
					await accounts.change(
						provider,
						(draft) => {
							draft.token = account.token;
						},
						ctx,
					);
					return null;
				},
			};
		});
	});
	const provider = ids.thing("requesty-migration", Requesty);
	const at = join(root, "migration.sqlite");
	const open = async (facet: Facet<PiRoamPrincipal>) => {
		const db = await openStore(sqliteBackend(await openNodeSqliteDatabase(at)), context);
		const host = createHost<PiRoamPrincipal>({
			address: Server(),
			principal: { kind: "server" },
			principalKey: callerKey,
			store: db,
			onError: (error) => assert.fail(error.kind),
		});
		const close = async () => {
			try {
				await host.close(context);
			} finally {
				await db.close(context);
			}
		};
		try {
			assert.deepEqual(
				(await host.load([storeTestVault, { name: requestyPlugin.name, facet }], context)).failed,
				[],
			);
			return { host, close };
		} catch (error) {
			await close();
			throw error;
		}
	};
	const oldHost = await open(oldFacet);
	try {
		await (await oldHost.host.get(oldStore, {}, context)).seed({ provider }, context);
	} finally {
		await oldHost.close();
	}
	const currentHost = await open(defineFacet(serveStore));
	try {
		const store = await currentHost.host.get(Store, {}, context);
		assert.deepEqual(await store.accounts.get(provider, context), account);
	} finally {
		await currentHost.close();
	}
});

test("keeps dual-use chat, image, and classifier definitions distinct and hides legacy decision-only chat rows", async () => {
	const tested = await testPlugin(root, { kind: "server", stubs: [storeTestVault] }, context);
	try {
		const store = await tested.host.get(Store, {}, context);
		const provider = ids.thing("requesty-typed", Requesty);
		const models = projectChatModels([{ id: "azure/gpt-example" }, { id: "mistral/example@eu" }]);
		const row = { name: "Decision example", input: ["text" as const], cost: { input: 0.42 }, contextWindow: 128000 };
		await store.select({ provider, token: "test-token" }, context);
		await store.catalog(
			{
				provider,
				token: "test-token",
				models: [
					...models,
					{ ...models[0]!, id: "azure/gpt-5.5@eu" },
					{ ...models[0]!, id: "azure/decision-1@francecentral" },
					{ ...models[0]!, id: "vertex/gemini-2.5-flash-image@europe-west1" },
				],
				refreshedAt: 100,
			},
			context,
		);
		await store.catalog(
			{
				provider,
				token: "test-token",
				decisions: [
					{ ...row, id: "azure/decision-1@francecentral" },
					{ ...row, id: "azure/gpt-example" },
				],
				refreshedAt: 200,
			},
			context,
		);
		await store.catalog(
			{
				provider,
				token: "test-token",
				images: [{ id: "azure/gpt-example", name: "Image example", cost: { input: 1, output: 0, imageOutput: 2 } }],
				refreshedAt: 300,
			},
			context,
		);
		const account = await store.accounts.get(provider, context);
		assert.equal(account?.refreshedAt, 100);
		assert.equal(account?.decisionsRefreshedAt, 200);
		assert.equal(account?.imagesRefreshedAt, 300);
		const source = tested
			.contributions(ModelDefinitions)
			.flatMap((c) => c.value)
			.find((entry) => entry.kind === Requesty.name);
		assert.ok(source?.typed);
		await tested.root(async (ctx) => {
			const typed = await source.typed!(provider, ctx);
			assert.deepEqual(
				typed.map((model) => [model.type, model.model]),
				[
					["classifier", "decision:azure/decision-1@francecentral"],
					["classifier", "decision:azure/gpt-example"],
					["image", "image:azure/gpt-example"],
				],
			);
			assert.deepEqual(typed.find((model) => model.type === "image")?.input, ["text"]);
			assert.deepEqual(typed.find((model) => model.type === "image")?.output, ["image"]);
			assert.equal(await source.definition(provider, "azure/decision-1@francecentral" as never, ctx), undefined);
			assert.equal(
				await source.definition(provider, "vertex/gemini-2.5-flash-image@europe-west1" as never, ctx),
				undefined,
			);
			assert.equal(await source.definition(provider, "azure/gpt-5.5@eu" as never, ctx), undefined);
			assert.partialDeepStrictEqual(await source.definition(provider, "mistral/example@eu" as never, ctx), {
				api: "openai-completions",
				baseUrl: "https://router.eu.requesty.ai/v1",
			});
			assert.partialDeepStrictEqual(await source.definition(provider, "azure/gpt-example" as never, ctx), {
				api: "anthropic-messages",
				baseUrl: "https://router.eu.requesty.ai",
			});
			assert.equal(
				((await source.definition(provider, "decision:azure/gpt-example" as never, ctx)) as { api: string }).api,
				"pi-decision",
			);
			assert.equal(
				((await source.definition(provider, "image:azure/gpt-example" as never, ctx)) as { api: string }).api,
				"pi-image",
			);
			await store.select({ provider, token: "new-token" }, ctx);
			assert.deepEqual(await source.typed!(provider, ctx), []);
		}, context);
	} finally {
		await tested.close(context);
	}
});

test("worker contributes request code for the Requesty kind", async () => {
	const tested = await testPlugin(root, { kind: "worker", session: ids.session("requesty-test") }, context);
	try {
		const entries = tested.contributions(ModelProviderCode).flatMap((c) => c.value);
		const entry = entries.find((e) => e.kind === Requesty.name);
		assert.ok(entry);
		const provider = await entry.load();
		assert.equal(provider.name, "Requesty");
		assert.deepEqual(provider.chatApis, ["openai-completions", "anthropic-messages"]);
		assert.ok(provider.classifierApis?.includes("pi-decision"));
		assert.ok(provider.imageApis?.includes("pi-image"));
	} finally {
		await tested.close(context);
	}
});

// These two stand-ins exercise the kind's adoption and vault calls without claiming
// to test Pi's real encrypted vault implementation.
test(
	"sign-in replacement switches active refreshes and reload keeps only the selected key",
	{ timeout: 5000 },
	async () => {
		const { constant } = await import("@earendil-works/pi-roam/v1");
		const { thingInterface } = await import("@earendil-works/pi-roam/v1/server");
		const { ModelProvider } = await import("@earendil-works/pi-roam/v1/providers");
		const { CredentialSignIns } = await import("@earendil-works/pi-roam/v1/server/auth");
		const { flowOf } = await import("@earendil-works/pi-roam/v1/auth");
		const { kindServer } = await import("@earendil-works/pi-roam/v1/testing");
		const { requestyPlugin } = await import("../plugin.ts");
		const server = (await import("../server.ts")).default;
		const values = new Map<string, { thing: string; value: Uint8Array }>();
		let serial = 0;
		const stubs = defineFacet((host) => {
			thingInterface(host, ModelProvider, { restrict: true });
			host.serve(CredentialSignIns, () => ({
				attempt: constant(null),
				adopt: async ({ attempt }) => ({
					flow: flowOf(Requesty),
					thing: null,
					credential: { type: "api_key", key: attempt === "attempt-1" ? "key-one" : "key-two" },
				}),
				start: async () => {
					throw new Error("not used");
				},
				answer: async () => null,
				cancel: async () => null,
				hold: async () => {
					throw new Error("not used");
				},
			}));
			host.serve(Secrets, () => ({
				put: async ({ thing, value }) => {
					const token = String(++serial);
					values.set(token, { thing, value: Uint8Array.from(value) });
					return token;
				},
				get: async ({ thing, token }) => {
					const entry = values.get(token);
					if (entry?.thing !== thing) throw new Error("missing secret");
					return Uint8Array.from(entry.value);
				},
				replace: async ({ thing, token, value }) => {
					values.set(token, { thing, value: Uint8Array.from(value) });
					return null;
				},
				remove: async ({ thing, token }) => {
					if (values.get(token)?.thing === thing) values.delete(token);
					return null;
				},
				keepOnly: async ({ thing, tokens }) => {
					for (const [token, entry] of values) {
						if (entry.thing === thing && !tokens?.includes(token)) values.delete(token);
					}
					return null;
				},
				seal: async () => {
					throw new Error("not used");
				},
				unseal: async () => {
					throw new Error("not used");
				},
				stageRecoveryKey: async () => null,
				unstageRecoveryKey: async () => null,
			}));
		});
		const originalFetch = globalThis.fetch;
		const seen = new Set<string>();
		let imageUnavailable = false;
		let blockOldCredential = false;
		const oldFetch = Promise.withResolvers<AbortSignal>();
		globalThis.fetch = async (input, init) => {
			const path = new URL(String(input)).pathname;
			const auth = (init?.headers as Record<string, string>).Authorization;
			seen.add(`${auth} ${path}`);
			if (blockOldCredential && auth === "Bearer key-one") {
				oldFetch.resolve(init!.signal!);
				// The discovery layer must stop waiting even if a fetch implementation ignores abort.
				return new Promise<Response>(() => {});
			}
			if (imageUnavailable && path === "/v1/models/image")
				return new Response("secret-bearing upstream body", { status: 503 });
			const data =
				path === "/v1/models/decision"
					? [{ id: "azure/decision-1@francecentral", api: "decision", pricing: { input: 0.000000042, output: 0 } }]
					: path === "/v1/models/image"
						? [
								{
									id: "openai/image-example",
									api: "image",
									pricing: { input_text: 0.000005, output_image: 0.00004 },
								},
							]
						: [{ id: "mistral/example", context_window: 1000, max_output_tokens: 20 }];
			return new Response(JSON.stringify({ data }), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		};
		let k: Awaited<ReturnType<typeof kindServer<typeof Requesty>>> | undefined;
		try {
			k = await kindServer({ name: requestyPlugin.name, root, server }, Requesty, context, [
				{ name: "test.stubs", facet: stubs },
			]);
			const ann = await k.person("Ann");
			const thing = await k.things.make(
				{
					kind: Requesty.name,
					workspace: k.pi,
					name: "Requesty",
					input: { attempt: "attempt-1" },
					by: { kind: "person", person: ann.person },
				},
				context,
			);
			assert.equal(values.size, 1);
			await k.holding(ann, k.pi, thing, async (ref, ctx) => {
				const updates = await Promise.all([
					ref.setPromptCache!({ retention: "long" }, ctx),
					ref.setPromptCache!({ warm: false }, ctx),
				]);
				const expected = { retention: "long", warm: false };
				assert.ok(
					updates.some(({ retention, warm }) => retention === expected.retention && warm === expected.warm),
				);
				assert.deepEqual(await ref.setPromptCache!({}, ctx), expected);
				await ref.refreshModels!({}, ctx);
				for (const type of ["chat", "decision", "image"]) assert.ok(seen.has(`Bearer key-one /v1/models/${type}`));
				imageUnavailable = true;
				await assert.rejects(ref.refreshModels!({}, ctx), /could not refresh: image/);
				imageUnavailable = false;
				blockOldCredential = true;
				const oldRefresh = ref.refreshModels!({}, ctx);
				// Observe any premature failure even before joining the result below.
				void oldRefresh.catch(() => {});
				const oldSignal = await oldFetch.promise;
				await ref.signInAgain!({ attempt: "attempt-2" as never }, ctx);
				assert.equal(values.size, 1);
				await Promise.all([oldRefresh, ref.refreshModels!({}, ctx)]);
				assert.equal(oldSignal.aborted, true);
				for (const type of ["chat", "decision", "image"]) assert.ok(seen.has(`Bearer key-two /v1/models/${type}`));
			});
			// Simulate a vault write whose sign-in was interrupted before it selected the candidate.
			const [selected] = values.keys();
			assert.ok(selected);
			values.set("unselected", { thing, value: new Uint8Array() });
			values.set("unrelated", { thing: ids.thing("another-provider", Requesty), value: new Uint8Array() });
			await k.reload();
			const session = ids.session("requesty-agent");
			await k.role(k.pi, thing, { kind: "agent", session }, "viewer");
			await k.holding({ kind: "worker", session }, k.pi, thing, async (ref, ctx) => {
				const auth = await ref.authorize!({}, ctx);
				assert.equal(auth.auth.headers?.Authorization, "Bearer key-two");
				assert.equal(auth.auth.baseUrl, undefined);
				assert.deepEqual([...values.keys()], [selected, "unrelated"]);
			});
		} finally {
			await k?.close();
			globalThis.fetch = originalFetch;
		}
	},
);

test("OpenAI-model worker dispatches a streaming request to the model's /v1 endpoint", async () => {
	const { requestyProvider } = await import("../worker.ts");
	const provider = requestyProvider();
	const seen: { url?: string; authorization?: string } = {};
	const fetchMock: typeof fetch = async (input, init) => {
		const request = new Request(input, init);
		seen.url = request.url;
		seen.authorization = request.headers.get("authorization") ?? undefined;
		const chunk = (data: unknown) => `data: ${JSON.stringify(data)}\n\n`;
		const base = { id: "test", object: "chat.completion.chunk", created: 1, model: "mistral/example" };
		const body =
			chunk({
				...base,
				choices: [{ index: 0, delta: { role: "assistant", content: "hello" }, finish_reason: null }],
			}) +
			chunk({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }) +
			"data: [DONE]\n\n";
		return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
	};
	const model = {
		id: "mistral/example",
		name: "Mistral",
		provider: "requesty",
		api: "openai-completions" as const,
		baseUrl: "https://router.eu.requesty.ai/v1",
		reasoning: false,
		input: ["text" as const],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 1000,
		maxTokens: 20,
	};
	const result = await provider
		.streamSimple(
			model,
			{ messages: [{ role: "user", content: "Hi", timestamp: 1 }] } as Parameters<typeof provider.streamSimple>[1],
			{ headers: { Authorization: "Bearer test-key" }, fetch: fetchMock },
		)
		.result();
	assert.equal(seen.url, "https://router.eu.requesty.ai/v1/chat/completions");
	assert.equal(seen.authorization, "Bearer test-key");
	assert.equal(result.stopReason, "stop");
});

test("Anthropic-model worker dispatches a streaming request to the native endpoint", async () => {
	const { requestyProvider } = await import("../worker.ts");
	const provider = requestyProvider();
	const seen: { url?: string; authorization?: string; body?: string } = {};
	const fetchMock: typeof fetch = async (input, init) => {
		const request = new Request(input, init);
		seen.url = request.url;
		seen.authorization = request.headers.get("authorization") ?? undefined;
		seen.body = await request.text();
		const event = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
		const body =
			event("message_start", {
				message: {
					id: "msg_1",
					type: "message",
					role: "assistant",
					model: "anthropic/example",
					content: [],
					stop_reason: null,
					usage: { input_tokens: 1, output_tokens: 1 },
				},
			}) +
			event("content_block_start", { index: 0, content_block: { type: "text", text: "" } }) +
			event("content_block_delta", { index: 0, delta: { type: "text_delta", text: "hello" } }) +
			event("content_block_stop", { index: 0 }) +
			event("message_delta", {
				delta: { stop_reason: "end_turn", stop_sequence: null },
				usage: { output_tokens: 2 },
			}) +
			event("message_stop", {});
		return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
	};
	const model = {
		id: "anthropic/example",
		name: "Claude",
		provider: "requesty",
		api: "anthropic-messages" as const,
		baseUrl: "https://router.eu.requesty.ai",
		reasoning: false,
		input: ["text" as const],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 1000,
		maxTokens: 20,
	};
	const transcript = { messages: [{ role: "user", content: "Hi", timestamp: 1 }] } as Parameters<
		typeof provider.streamSimple
	>[1];
	const result = await provider
		.streamSimple(model, transcript, { headers: { Authorization: "Bearer test-key" }, fetch: fetchMock })
		.result();
	assert.equal(new URL(seen.url!).origin + new URL(seen.url!).pathname, "https://router.eu.requesty.ai/v1/messages");
	assert.equal(seen.authorization, "Bearer test-key");
	assert.equal(result.stopReason, "stop");

	const options = {
		headers: { Authorization: "Bearer test-key" },
		fetch: fetchMock,
		cacheRetention: "short" as const,
	};
	await provider.streamSimple(model, transcript, options).result();
	assert.match(seen.body!, /"cache_control"/);
	for (const region of ["francecentral", "swedencentral"]) {
		const gpt = { ...model, id: `azure/gpt-5.4@${region}` };
		assert.equal((await provider.streamSimple(gpt, transcript, options).result()).stopReason, "stop");
		assert.doesNotMatch(seen.body!, /"cache_control"/);
		assert.equal((await provider.stream(gpt, transcript, options).result()).stopReason, "stop");
		assert.doesNotMatch(seen.body!, /"cache_control"/);
	}
	const kimi = { ...model, id: "lyceum/kimi-k3.1-pro", maxTokens: 262144, contextWindow: 1048576 };
	assert.equal(
		(await provider.streamSimple(kimi, transcript, { ...options, maxTokens: 262144 }).result()).stopReason,
		"stop",
	);
	assert.equal(JSON.parse(seen.body!).max_tokens, 131072);
	assert.equal((await provider.stream(kimi, transcript, options).result()).stopReason, "stop");
	assert.equal(JSON.parse(seen.body!).max_tokens, 131072);
	await provider.stream(kimi, transcript, { ...options, maxTokens: 2048 }).result();
	assert.equal(JSON.parse(seen.body!).max_tokens, 2048);
});
