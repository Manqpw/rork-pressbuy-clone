import { describe, expect, test } from "bun:test";
import { CHAIN_WINDOW_MS, CHAIN_WINDOW_SEC } from "../src/types/contracts";

describe("contract constants", () => {
  test("the rotation window is exactly 7h 50m", () => {
    expect(CHAIN_WINDOW_MS).toBe(7 * 3_600_000 + 50 * 60_000);
    expect(CHAIN_WINDOW_SEC * 1000).toBe(CHAIN_WINDOW_MS);
  });
});
