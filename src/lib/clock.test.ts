import { describe, expect, it } from "vitest";

import { appMonth, appNow, DEMO_NOW } from "./clock";

describe("app clock", () => {
  it("pins demo mode to the end of the demo data, so the demo never opens on an empty month", () => {
    expect(appNow({ LOGBOG_DEMO: "1" } as unknown as NodeJS.ProcessEnv).toISOString()).toBe(new Date(DEMO_NOW).toISOString());
    expect(appMonth({ LOGBOG_DEMO: "1" } as unknown as NodeJS.ProcessEnv)).toBe("2026-10-01");
    expect(appMonth({ LOGBOG_DEMO: "1", LOGBOG_DEMO_NOW: "2026-11-15T09:00:00Z" } as unknown as NodeJS.ProcessEnv)).toBe("2026-11-01");
  });

  it("uses the real time outside demo mode", () => {
    const before = Date.now();
    expect(appNow({} as NodeJS.ProcessEnv).getTime()).toBeGreaterThanOrEqual(before);
  });
});
