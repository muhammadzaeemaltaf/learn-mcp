import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DRAFT_TTL_MS, STALE_MS, userState, WINDOW_MS, WRITE_LIMIT } from "../src/user-state";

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

describe("the draft alarm", () => {
  const HOUR = 60 * 60_000;
  // A controlled clock, set a year ahead so that no real alarm comes due by itself during the test.
  const start = Date.now() + 365 * 24 * HOUR;
  const at = (hours: number) => vi.setSystemTime(start + hours * HOUR);
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    at(0);
  });
  afterEach(() => vi.useRealTimers());

  const scheduled = (state: ReturnType<typeof person>) => runInDurableObject(state, (_, s) => s.storage.getAlarm());
  const draftOf = async (userId: string) => {
    const state = person(userId);
    await state.setItem("c@example.com", "Chair", 1);
    return state;
  };

  it("is set 24 hours after the last change: add, clear and submit start", async () => {
    const state = await draftOf("alarm-set");
    expect(await scheduled(state)).toBe(start + DRAFT_TTL_MS);
    at(1);
    await state.beginSubmit();
    expect(await scheduled(state)).toBe(start + HOUR + DRAFT_TTL_MS);
    at(2);
    await state.clear();
    expect(await scheduled(state)).toBe(start + 2 * HOUR + DRAFT_TTL_MS);
  });

  it("keeps a draft last changed 23 hours ago", async () => {
    const state = await draftOf("alarm-23");
    at(23);
    expect(await runDurableObjectAlarm(state)).toBe(true);
    expect(await state.view()).not.toBeNull();
    expect(await scheduled(state)).toBe(start + DRAFT_TTL_MS);
  });

  it("deletes a draft last changed 25 hours ago, and running again is harmless", async () => {
    const state = await draftOf("alarm-25");
    at(25);
    expect(await runDurableObjectAlarm(state)).toBe(true);
    expect(await state.view()).toBeNull();
    await runInDurableObject(state, async (object) => {
      await object.alarm();
      await object.alarm();
    });
    expect(await state.view()).toBeNull();
    expect(await scheduled(state)).toBeNull();
  });

  it("survives the old alarm after a later change", async () => {
    const state = await draftOf("alarm-moved");
    at(23);
    await state.setItem("c@example.com", "Chair", 2);
    at(24); // when the first schedule would have fired
    await runDurableObjectAlarm(state);
    await runDurableObjectAlarm(state);
    expect((await state.view())?.items[0].quantity).toBe(2);
    expect(await scheduled(state)).toBe(start + 23 * HOUR + DRAFT_TTL_MS);
    at(47);
    await runDurableObjectAlarm(state);
    expect(await state.view()).toBeNull();
  });

  it("leaves a submitting draft until the 5 minute lock is stale", async () => {
    const state = await draftOf("alarm-submitting");
    await state.beginSubmit();
    // An old last change with a fresh lock: not reachable today, and the alarm must still respect the lock.
    at(25);
    await runInDurableObject(state, (_, s) => {
      s.storage.kv.put("draft", { ...s.storage.kv.get<object>("draft"), markedAt: Date.now() });
    });
    await runDurableObjectAlarm(state);
    expect((await state.view())?.status).toBe("submitting");
    expect(await scheduled(state)).toBe(Date.now() + STALE_MS);
    vi.setSystemTime(Date.now() + STALE_MS);
    await runDurableObjectAlarm(state);
    expect(await state.view()).toBeNull();
  });
});
