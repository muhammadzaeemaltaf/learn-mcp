import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { STALE_MS, userState, WINDOW_MS, WRITE_LIMIT } from "../src/user-state";

const a = { orgId: "org-a", userId: "user-1" };
const b = { orgId: "org-b", userId: "user-1" };
const read = (who: typeof a) => runInDurableObject(userState(who), (_, state) => state.storage.get("mark"));

describe("userState", () => {
  it("never gives the same user ID in two companies the same object", async () => {
    expect(userState(a).id.equals(userState(b).id)).toBe(false);
    await runInDurableObject(userState(a), (_, state) => state.storage.put("mark", "company A"));
    expect(await read(b)).toBeUndefined();
    expect(await read(a)).toBe("company A");
  });
  it("gives two people in one company different objects", () => {
    expect(userState(a).id.equals(userState({ ...a, userId: "user-2" }).id)).toBe(false);
  });
});

// Each test gets its own person, so no draft leaks between tests.
const person = (userId: string) => userState({ orgId: "org-a", userId });

describe("the draft", () => {
  it("takes the total, so a repeated call changes nothing, and 0 removes a product", async () => {
    const state = person("total");
    await state.setItem("c@example.com", "Chair", 30);
    await state.setItem("c@example.com", "Chair", 40);
    await state.setItem("c@example.com", "Chair", 40);
    expect((await state.view())?.items).toEqual([{ product_name: "Chair", quantity: 40 }]);
    await state.setItem("c@example.com", "Chair", 0);
    expect(await state.view()).toBeNull();
  });
  it("is for one customer", async () => {
    const state = person("customer");
    await state.setItem("c@example.com", "Chair", 1);
    expect(await state.setItem("d@example.com", "Chair", 2)).toHaveProperty("problem");
    expect((await state.view())?.items[0].quantity).toBe(1);
  });
  it("lets only one of two simultaneous submits through, and refuses edits meanwhile", async () => {
    const state = person("submit");
    await state.setItem("c@example.com", "Chair", 1);
    const both = await Promise.all([state.beginSubmit(), state.beginSubmit()]);
    expect(both.filter((r) => "ticket" in r)).toHaveLength(1);
    expect(await state.setItem("c@example.com", "Chair", 9)).toHaveProperty("problem");
    expect(await state.clear()).toHaveProperty("problem");
  });
  it("reopens after a refused order, stays locked after an unclear one, and goes after a saved one", async () => {
    const state = person("outcomes");
    await state.setItem("c@example.com", "Chair", 1);
    const submit = async (outcome: "saved" | "not_saved" | "unknown") => {
      const begun = await state.beginSubmit();
      if (!("ticket" in begun)) throw new Error("not begun");
      await state.finishSubmit(begun.ticket, outcome);
    };
    await submit("not_saved");
    expect((await state.view())?.status).toBe("open");
    await submit("unknown");
    expect(await state.beginSubmit()).toHaveProperty("problem");
    expect(await state.setItem("c@example.com", "Chair", 2)).toHaveProperty("problem");
    expect(await state.clear()).toEqual({ cleared: true });
    await state.setItem("c@example.com", "Chair", 1);
    await submit("saved");
    expect(await state.view()).toBeNull();
  });
  it("can be cleared once a submit has gone silent, and its late report touches nothing newer", async () => {
    const state = person("stale");
    await state.setItem("c@example.com", "Chair", 1);
    const begun = await state.beginSubmit();
    if (!("ticket" in begun)) throw new Error("not begun");
    await runInDurableObject(state, (_, s) => {
      s.storage.kv.put("draft", { ...s.storage.kv.get<object>("draft"), markedAt: Date.now() - STALE_MS - 1 });
    });
    expect(await state.clear()).toEqual({ cleared: true });
    await state.setItem("c@example.com", "Table", 1);
    await state.finishSubmit(begun.ticket, "saved");
    expect((await state.view())?.items[0].product_name).toBe("Table");
  });
});

describe("the write limit", () => {
  it("lets exactly 20 of 50 simultaneous calls through", async () => {
    const state = person("burst");
    const results = await Promise.all(Array.from({ length: 50 }, () => state.takeWrite()));
    expect(WRITE_LIMIT).toBe(20);
    expect(results.filter((r) => r.ok)).toHaveLength(20);
    for (const refused of results.filter((r) => !r.ok)) {
      expect(refused.retryAfterSeconds).toBeGreaterThan(0);
      expect(refused.retryAfterSeconds).toBeLessThanOrEqual(60);
    }
  });
  it("lets calls through again once the old ones leave the window", async () => {
    const state = person("window");
    await runInDurableObject(state, (_, s) => {
      s.storage.kv.put("writes", Array.from({ length: WRITE_LIMIT }, () => Date.now() - WINDOW_MS + 5_000));
    });
    expect(await state.takeWrite()).toEqual({ ok: false, retryAfterSeconds: 5 });
    await runInDurableObject(state, (_, s) => {
      s.storage.kv.put("writes", Array.from({ length: WRITE_LIMIT }, () => Date.now() - WINDOW_MS - 1));
    });
    expect(await state.takeWrite()).toEqual({ ok: true });
  });
  it("counts each person apart", async () => {
    const full = person("full");
    await Promise.all(Array.from({ length: WRITE_LIMIT }, () => full.takeWrite()));
    expect((await person("other").takeWrite()).ok).toBe(true);
  });
});
