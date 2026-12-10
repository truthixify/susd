import { it, expect } from "vitest";
import { amount, formatCkb, shorten, duration } from "../www/src/format.js";
it("formats 8-decimal assets and shannons without floating-point rounding", () => {
  expect(amount("50000000000")).toBe("500.00");
  expect(amount(1n)).toBe("0.00000001");
  expect(formatCkb(100000000001n)).toBe("1,000.00000001");
  expect(amount(0n)).toBe("0.00");
});
it("keeps short addresses, truncates long ones, and rounds cooldowns up", () => {
  expect(shorten("short")).toBe("short");
  expect(shorten("ckt1abcdefghijklmnopqrstuv")).toBe("ckt1abcd…qrstuv");
  expect(duration(3599.1)).toBe("01:00:00");
  expect(duration(43200)).toBe("12:00:00");
  expect(duration(-1)).toBe("00:00:00");
});
