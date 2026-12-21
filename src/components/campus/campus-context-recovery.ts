// A transient WebGL context loss (GPU/memory pressure on a phone, e.g.
// opening the map dialog over a still-rendering scene) usually restores
// itself. Falling back to light mode on the first loss event turns that
// blip into a permanent downgrade, so wait a short grace period for
// `webglcontextrestored` and only fall back if it never arrives.
export function createContextRecovery<T>({
  graceMs = 4000,
  onRecovered,
  onExpired,
  schedule = (fn, ms) => setTimeout(fn, ms) as unknown as T,
  cancel = (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
}: {
  graceMs?: number;
  onRecovered: () => void;
  onExpired: () => void;
  schedule?: (fn: () => void, ms: number) => T;
  cancel?: (timer: T) => void;
}) {
  let timer: T | undefined;
  let lost = false;
  return {
    lost() {
      if (lost) return;
      lost = true;
      timer = schedule(() => {
        timer = undefined;
        lost = false;
        onExpired();
      }, graceMs);
    },
    restored() {
      if (!lost) return false;
      lost = false;
      if (timer !== undefined) cancel(timer);
      timer = undefined;
      onRecovered();
      return true;
    },
    dispose() {
      lost = false;
      if (timer !== undefined) cancel(timer);
      timer = undefined;
    },
    pending() {
      return lost;
    },
  };
}
