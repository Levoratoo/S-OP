import { describe, expect, it } from "vitest";
import { mesAlvoAbs, normalizeMesAlvoToIso, parsePrevistoColumnHeader } from "@shared/mes-alvo";

describe("mes-alvo import previsto", () => {
  it("normaliza mm/aa e mmm/aa", () => {
    expect(normalizeMesAlvoToIso("1/25")).toBe("2025-01");
    expect(normalizeMesAlvoToIso("12/26")).toBe("2026-12");
    expect(normalizeMesAlvoToIso("jan/25")).toBe("2025-01");
  });

  it("parse coluna P mm/aa", () => {
    expect(parsePrevistoColumnHeader("P 12/26")).toBe("2026-12");
    expect(parsePrevistoColumnHeader("P 08/27")).toBe("2027-08");
    expect(parsePrevistoColumnHeader("P x R")).toBeNull();
  });

  it("mesAlvoAbs", () => {
    expect(mesAlvoAbs("2026-12")).toBe(2026 * 12 + 11);
  });
});