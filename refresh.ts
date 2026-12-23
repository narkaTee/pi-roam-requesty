import { awaitWithContext, BACKGROUND_CONTEXT, invalid, reportError, withAbortSignal, type Context } from "@earendil-works/pi-roam/v1";
import { CheckSchedule } from "@earendil-works/pi-roam/v1/server/providers";
import {
  CACHE_TTL_MS, createCatalog, createDecisionCatalog, createImageCatalog,
  type CatalogModel, type DecisionCatalogModel, type ImageCatalogModel,
} from "./catalog.js";

const RETRY_MS = 15 * 60 * 1000;

type Catalogs = {
  models?: CatalogModel[];
  decisions?: DecisionCatalogModel[];
  images?: ImageCatalogModel[];
};
type Account = { token: string; refreshedAt: number; decisionsRefreshedAt: number; imagesRefreshedAt: number };
type Outcome = "saved" | "superseded" | { failed: string };
type Source = {
  read: (ctx: Context) => Promise<Account | undefined>;
  fetch: (token: string, ctx: Context) => Promise<Catalogs>;
  save: (token: string, catalogs: Catalogs, ctx: Context) => Promise<void>;
};

function modelsOf<T>(result: PromiseSettledResult<{ models: T[]; warning?: string }>): T[] | undefined {
  return result.status === "fulfilled" && !result.value.warning ? result.value.models : undefined;
}

export async function fetchCatalogs(apiKey: string, signal?: AbortSignal): Promise<Catalogs> {
  const options = signal ? { apiKey, signal } : { apiKey };
  const [chat, decision, image] = await Promise.allSettled([
    createCatalog(options).get({ force: true }),
    createDecisionCatalog(options).get({ force: true }),
    createImageCatalog(options).get({ force: true }),
  ]);
  const models = modelsOf(chat);
  const decisions = modelsOf(decision);
  const images = modelsOf(image);
  return {
    ...(models === undefined ? {} : { models }),
    ...(decisions === undefined ? {} : { decisions }),
    ...(images === undefined ? {} : { images }),
  };
}

/** One coordinator per held provider, shared by scheduled and manual refresh. */
export class CatalogRefresh {
  readonly #schedule = new CheckSchedule();
  #lifetime = BACKGROUND_CONTEXT;
  #running?: { token: string; stop: AbortController; work: Promise<Outcome> };
  #retry?: { token: string; at: number };

  readonly #source: Source;

  constructor(source: Source) {
    this.#source = source;
  }

  endsWith(signal: AbortSignal): void {
    this.#lifetime = withAbortSignal(signal, BACKGROUND_CONTEXT);
  }

  follow(account: Account | undefined): void {
    const running = this.#running;
    if (running && running.token !== account?.token) running.stop.abort();
    this.#due(account);
  }

  #due(account: Account | undefined): void {
    if (!account?.token) {
      this.#schedule.dueAt(Infinity);
      return;
    }
    if (this.#retry?.token === account.token) {
      this.#schedule.dueAt(this.#retry.at);
      return;
    }
    const at = Math.min(account.refreshedAt, account.decisionsRefreshedAt, account.imagesRefreshedAt);
    this.#schedule.dueAt(at ? at + CACHE_TTL_MS : 0);
  }

  async run(ctx: Context): Promise<void> {
    this.#due(await this.#source.read(ctx));
    await this.#schedule.run(async (waiter) => {
      try {
        await this.refresh(waiter, false);
      } catch {
        waiter.abortSignal?.throwIfAborted();
        // Never report upstream data or secret values.
        reportError("Requesty model refresh failed; will retry", "Requesty catalog unavailable", waiter);
      }
    }, ctx);
  }

  async refresh(waiter: Context, manual = true): Promise<null> {
    // Only the wait belongs to the caller. The operation itself ends with the provider.
    waiter.abortSignal?.throwIfAborted();
    return awaitWithContext(this.#refresh(manual), waiter);
  }

  async #refresh(manual: boolean): Promise<null> {
    for (;;) {
      this.#lifetime.abortSignal?.throwIfAborted();
      const account = await this.#source.read(this.#lifetime);
      if (!account?.token) {
        this.#due(account);
        if (manual) throw invalid("args", "Requesty requires sign-in");
        return null;
      }
      const running = this.#running ?? this.#start(account.token);
      const outcome = await running.work;
      if (running.token !== account.token || outcome === "superseded") continue;
      if (outcome !== "saved") throw new Error(outcome.failed);
      return null;
    }
  }

  #start(token: string) {
    const stop = new AbortController();
    const ctx = withAbortSignal(stop.signal, this.#lifetime);
    const work = this.#fetch(token, ctx).finally(() => {
      if (this.#running?.work === work) this.#running = undefined;
    });
    return this.#running = { token, stop, work };
  }

  async #fetch(token: string, ctx: Context): Promise<Outcome> {
    let failure: string | undefined;
    try {
      const catalogs = await this.#source.fetch(token, ctx);
      ctx.abortSignal?.throwIfAborted();
      if (catalogs.models || catalogs.decisions || catalogs.images) await this.#source.save(token, catalogs, ctx);
      const missing = [!catalogs.models && "chat", !catalogs.decisions && "decision", !catalogs.images && "image"].filter(Boolean);
      if (missing.length) failure = `Requesty could not refresh: ${missing.join(", ")}; previous entries for those catalogs were kept`;
    } catch {
      failure = "Requesty could not refresh its model catalogs";
    }

    // The store fences the write by token. Recheck even if all fetches failed and there was no write.
    this.#lifetime.abortSignal?.throwIfAborted();
    const account = await this.#source.read(this.#lifetime);
    if (ctx.abortSignal?.aborted || account?.token !== token) {
      this.#due(account);
      return "superseded";
    }
    this.#retry = failure ? { token, at: Date.now() + RETRY_MS } : undefined;
    this.#due(account);
    return failure ? { failed: failure } : "saved";
  }
}
