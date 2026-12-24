import {
	arr,
	bool,
	type FacetHost,
	keyed,
	method,
	nul,
	num,
	obj,
	oneOf,
	opt,
	type PiRoamPrincipal,
	type Static,
	str,
} from "@earendil-works/pi-roam/v1";
import { DEFAULT_PROMPT_CACHE, PromptCache, PromptCacheChange, ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { Secrets } from "@earendil-works/pi-roam/v1/server/secrets";
import { requestyPlugin } from "./plugin.ts";

/** Only the opaque vault token is stored here, never the key. */
export const CatalogRow = obj({
	id: str(),
	name: str(),
	reasoning: bool(),
	input: arr(oneOf("text", "image")),
	cost: obj({ input: num(), output: num(), cacheRead: num(), cacheWrite: num() }),
	contextWindow: num(),
	maxTokens: num(),
});
export const DecisionRow = obj({
	id: str(),
	name: str(),
	input: arr(oneOf("text", "image")),
	cost: obj({ input: num() }),
	contextWindow: num(),
});
export const ImageRow = obj({
	id: str(),
	name: str(),
	cost: obj({ input: num(), output: num(), imageOutput: opt(num()) }),
});
const accountFields = { token: str(), models: arr(CatalogRow), refreshedAt: num(), promptCache: PromptCache };
const decisionFields = { decisions: arr(DecisionRow), decisionsRefreshedAt: num() };
export const Account = obj({ ...accountFields, ...decisionFields, images: arr(ImageRow), imagesRefreshedAt: num() });
type LegacyAccount = Omit<Static<typeof Account>, "models"> & {
	models: (Static<typeof CatalogRow> & { api?: string; baseUrl?: string })[];
};
export const Accounts = requestyPlugin.document("accounts", {
	schema: Account,
	version: 4,
	keyed: true,
	persist: true,
	initial: () => ({
		token: "",
		models: [],
		refreshedAt: 0,
		promptCache: DEFAULT_PROMPT_CACHE,
		decisions: [],
		decisionsRefreshedAt: 0,
		images: [],
		imagesRefreshedAt: 0,
	}),
	migrate: (old, from) => {
		if (from !== 1 && from !== 2 && from !== 3) throw new Error("Unsupported Requesty account version");
		const account = old as unknown as LegacyAccount;
		return {
			...account,
			models: account.models.map(({ api: _api, baseUrl: _baseUrl, ...model }) => model),
			...(from === 1 ? { decisions: [], decisionsRefreshedAt: 0 } : {}),
			...(from < 3 ? { images: [], imagesRefreshedAt: 0 } : {}),
		};
	},
	checkpointWhen: () => true,
});
export const Store = requestyPlugin.local("store", {
	version: 5,
	params: {},
	members: {
		accounts: keyed(Account),
		select: method(obj({ provider: ProviderId, token: str() }), str()),
		catalog: method(
			obj({
				provider: ProviderId,
				token: str(),
				models: opt(arr(CatalogRow)),
				decisions: opt(arr(DecisionRow)),
				images: opt(arr(ImageRow)),
				refreshedAt: num(),
			}),
			nul(),
		),
		cache: method(obj({ provider: ProviderId, change: PromptCacheChange }), PromptCache),
		remove: method(obj({ provider: ProviderId }), nul()),
	},
});
export function serveStore(host: FacetHost<PiRoamPrincipal>) {
	host.serve(Store, (_params, self) => {
		const accounts = self.document(Accounts);
		const secrets = self.get(Secrets, {});
		self.open(
			async (ctx) => {
				// An interrupted sign-in may have committed. Keep only the token the store actually selected.
				for await (const key of accounts.keys(ctx)) {
					const account = await accounts.get(key, ctx);
					if (!account) continue;
					await secrets.keepOnly(
						{ thing: key as ProviderId, ...(account.token ? { tokens: [account.token] } : {}) },
						ctx,
					);
				}
			},
			() => {},
		);
		return {
			accounts,
			select: async ({ provider, token }, ctx) => {
				let previous = "";
				await accounts.change(
					provider,
					(draft) => {
						previous = draft.token;
						draft.token = token;
						draft.models = [];
						draft.refreshedAt = 0;
						draft.decisions = [];
						draft.decisionsRefreshedAt = 0;
						draft.images = [];
						draft.imagesRefreshedAt = 0;
					},
					ctx,
				);
				return previous;
			},
			catalog: async ({ provider, token, models, decisions, images, refreshedAt }, ctx) => {
				await accounts.change(
					provider,
					(draft) => {
						if (draft.token !== token) throw new Error("Requesty sign-in changed while refreshing models");
						if (models !== undefined) {
							draft.models = models;
							draft.refreshedAt = refreshedAt;
						}
						if (decisions !== undefined) {
							draft.decisions = decisions;
							draft.decisionsRefreshedAt = refreshedAt;
						}
						if (images !== undefined) {
							draft.images = images;
							draft.imagesRefreshedAt = refreshedAt;
						}
					},
					ctx,
				);
				return null;
			},
			cache: async ({ provider, change }, ctx) => {
				let committed!: PromptCache;
				await accounts.change(
					provider,
					(draft) => {
						committed = {
							retention: change.retention ?? draft.promptCache.retention,
							warm: change.warm ?? draft.promptCache.warm,
						};
						draft.promptCache = committed;
					},
					ctx,
				);
				return committed;
			},
			remove: async ({ provider }, ctx) => {
				await accounts.retire(provider, ctx);
				return null;
			},
		};
	});
}
