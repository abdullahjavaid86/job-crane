import { describe, expect, it } from "vitest";
import { pickPort } from "../electron/port.ts";

describe("pickPort", () => {
  it("uses 4310 when it is free", async () => {
    expect(await pickPort(4310, async () => true)).toBe(4310);
  });
  it("uses the next free port when 4310 is taken", async () => {
    const taken = new Set([4310, 4311]);
    expect(await pickPort(4310, async (p) => !taken.has(p))).toBe(4312);
  });
  it("asks the system for any free port when the nearby ones are all taken", async () => {
    const asked: number[] = [];
    const port = await pickPort(4310, async (p) => {
      asked.push(p);
      return false;
    });
    expect(asked).toHaveLength(20);
    expect(port).toBeGreaterThan(0);
    expect(asked).not.toContain(port);
  });
});
