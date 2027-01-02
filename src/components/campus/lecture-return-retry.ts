// A browser online event is only a hint: try the read once more, never poll.
export function retryReadOnReconnect(
  read: () => Promise<boolean>,
  signal: AbortSignal,
  events: EventTarget = window,
) {
  let running = false, sawOnline = false, retried = false, disposed = false;
  const dispose = () => {
    disposed = true;
    events.removeEventListener("online", online);
    signal.removeEventListener("abort", dispose);
  };
  async function attempt() {
    running = true;
    let done = false;
    try { done = await read(); } catch { /* A failed read may retry once. */ } finally {
      running = false;
      if (done || retried || signal.aborted) dispose();
      else if (sawOnline && !disposed) {
        retried = true;
        void attempt();
      }
    }
  }
  function online() {
    if (disposed || retried || signal.aborted) return;
    sawOnline = true;
    if (!running) {
      retried = true;
      void attempt();
    }
  }
  if (!signal.aborted) {
    events.addEventListener("online", online);
    signal.addEventListener("abort", dispose, { once: true });
    void attempt();
  }
  return dispose;
}
