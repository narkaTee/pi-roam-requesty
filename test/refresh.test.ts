import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { CatalogRefresh } from "../refresh.ts";

const account = { token: "first", refreshedAt: 0, decisionsRefreshedAt: 0, imagesRefreshedAt: 0 };
const complete = { models: [], decisions: [], images: [] };

test("cancelling the initiating caller does not cancel another refresh waiter", { timeout: 2000 }, async () => {
  const started = Promise.withResolvers<AbortSignal>();
  const response = Promise.withResolvers<typeof complete>();
  let fetches = 0;
  let saves = 0;
  const refresh = new CatalogRefresh({
    read: async () => account,
    fetch: (_token, ctx) => {
      fetches++;
      started.resolve(ctx.abortSignal!);
      return response.promise;
    },
    save: async () => { saves++; },
  });
  const caller = new AbortController();
  const first = refresh.refresh(withAbortSignal(caller.signal, BACKGROUND_CONTEXT));
  const signal = await started.promise;
  const second = refresh.refresh(BACKGROUND_CONTEXT);
  caller.abort();
  await assert.rejects(first, { name: "AbortError" });
  assert.equal(signal.aborted, false);
  response.resolve(complete);
  await second;
  assert.equal(fetches, 1);
  assert.equal(saves, 1);
});

test("background refresh immediately switches to a replacement credential", { timeout: 2000 }, async () => {
  const oldStarted = Promise.withResolvers<AbortSignal>();
  const saved = Promise.withResolvers<string>();
  let selected = { ...account };
  const provider = new AbortController();
  const refresh = new CatalogRefresh({
    read: async () => selected,
    fetch: (token, ctx) => {
      if (token !== account.token) return Promise.resolve(complete);
      const signal = ctx.abortSignal!;
      oldStarted.resolve(signal);
      return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    },
    save: async (token) => {
      const now = Date.now();
      selected = { token, refreshedAt: now, decisionsRefreshedAt: now, imagesRefreshedAt: now };
      saved.resolve(token);
    },
  });
  refresh.endsWith(provider.signal);
  const running = refresh.run(withAbortSignal(provider.signal, BACKGROUND_CONTEXT));
  void running.catch(() => {});
  try {
    const oldSignal = await oldStarted.promise;
    selected = { ...account, token: "replacement" };
    refresh.follow(selected);
    assert.equal(oldSignal.aborted, true);
    assert.equal(await saved.promise, "replacement");
  } finally {
    provider.abort();
    await assert.rejects(running, { name: "AbortError" });
  }
});

test("ending the provider aborts its fetch and prevents a catalog write", { timeout: 2000 }, async () => {
  const started = Promise.withResolvers<AbortSignal>();
  const response = Promise.withResolvers<typeof complete>();
  let saves = 0;
  const refresh = new CatalogRefresh({
    read: async () => account,
    fetch: (_token, ctx) => {
      started.resolve(ctx.abortSignal!);
      return response.promise;
    },
    save: async () => { saves++; },
  });
  const provider = new AbortController();
  refresh.endsWith(provider.signal);
  const result = refresh.refresh(BACKGROUND_CONTEXT);
  const signal = await started.promise;
  provider.abort();
  assert.equal(signal.aborted, true);
  response.resolve(complete);
  await assert.rejects(result, { name: "AbortError" });
  assert.equal(saves, 0);
});
