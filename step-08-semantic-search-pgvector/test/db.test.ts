import { describe, expect, it, vi } from "vitest";
import { forTenant } from "../src/db";

describe("forTenant", () => {
  // db.invalid cannot be reached, so this message proves nothing was sent.
  it.each(["", undefined])("refuses the company %j before touching the database", async (orgId) => {
    const fn = vi.fn();
    await expect(forTenant({ orgId: orgId as string, tier: "shared", hyperdriveBinding: null }, fn)).rejects.toThrow("forTenant needs a company.");
    expect(fn).not.toHaveBeenCalled();
  });
});
