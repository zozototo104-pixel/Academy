import { describe, expect, test } from "bun:test";
import { createContextRecovery } from "../../src/components/campus/campus-context-recovery";

function harness() {
  const scheduled: { fn: () => void; ms: number; cancelled: boolean }[] = [];
  const events: string[] = [];
  const recovery = createContextRecovery({
    graceMs: 4000,
    onRecovered: () => events.push("recovered"),
    onExpired: () => events.push("expired"),
    schedule: (fn, ms) => {
      const entry = { fn, ms, cancelled: false };
      scheduled.push(entry);
      return entry;
    },
    cancel: (entry) => { entry.cancelled = true; },
  });
  return { recovery, scheduled, events };
}

describe("transient WebGL context loss", () => {
  test("restored within the grace period never falls back to light mode", () => {
    const { recovery, scheduled, events } = harness();
    recovery.lost();
    expect(recovery.pending()).toBe(true);
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0].ms).toBe(4000);
    expect(recovery.restored()).toBe(true);
    expect(scheduled[0].cancelled).toBe(true);
    expect(recovery.pending()).toBe(false);
    expect(events).toEqual(["recovered"]);
  });

  test("falls back only when the context does not come back", () => {
    const { recovery, scheduled, events } = harness();
    recovery.lost();
    scheduled[0].fn();
    expect(recovery.pending()).toBe(false);
    expect(events).toEqual(["expired"]);
    expect(recovery.restored()).toBe(false);
  });

  test("repeated loss events arm one timer; dispose cancels it", () => {
    const { recovery, scheduled, events } = harness();
    recovery.lost();
    recovery.lost();
    expect(scheduled).toHaveLength(1);
    recovery.dispose();
    expect(scheduled[0].cancelled).toBe(true);
    expect(recovery.pending()).toBe(false);
    expect(events).toEqual([]);
  });
});
