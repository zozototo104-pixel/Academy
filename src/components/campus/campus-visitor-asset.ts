// Campus GLBs are same-origin public static assets, never platform records.
type Limits = { idleMs?: number; transferMs?: number; decodeMs?: number; signal?: AbortSignal };

export function loadCampusCharacterAsset<T>(
  base: string,
  model: string,
  attempt: number,
  decode: (binary: ArrayBuffer, folder: string) => Promise<T>,
  discard: (model: T) => void,
  { idleMs = 8000, transferMs = 60000, decodeMs = 30000, signal }: Limits = {},
): Promise<T> {
  if (!/^[a-z0-9-]+$/.test(model)) return Promise.reject(new Error("Invalid campus asset"));
  const url = new URL(`${base}/models/${model}.glb`, window.location.origin);
  if (url.origin !== window.location.origin) return Promise.reject(new Error("Campus asset must be same-origin"));
  const folder = new URL(".", url).href;
  if (attempt) url.searchParams.set("retry", String(attempt));

  return new Promise((resolve, reject) => {
    const controller = new AbortController();
    let ended = false;
    let idle: ReturnType<typeof setTimeout> | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    function cleanup() {
      clearTimeout(idle);
      clearTimeout(deadline);
      signal?.removeEventListener("abort", abort);
    }
    function stop(reason: DOMException) {
      if (ended) return;
      ended = true;
      cleanup();
      controller.abort();
      reject(reason);
    }
    const abort = () => stop(new DOMException("Campus asset was released", "AbortError"));
    const timeout = (phase: string) => stop(new DOMException(`Campus asset ${phase} timed out`, "TimeoutError"));
    const touch = () => {
      clearTimeout(idle);
      if (!ended) idle = setTimeout(() => timeout("download idle"), idleMs);
    };
    if (signal?.aborted) { abort(); return; }
    signal?.addEventListener("abort", abort, { once: true });
    deadline = setTimeout(() => timeout("download total"), transferMs);
    touch();
    void (async () => {
      try {
        const response = await fetch(url, { signal: controller.signal, credentials: "same-origin", redirect: "error" });
        if (!response.ok) throw Object.assign(new Error("Campus asset response was not successful"), { response: { status: response.status } });
        touch();
        let binary: ArrayBuffer;
        const reader = response.body?.getReader();
        if (reader) {
          const chunks: Uint8Array<ArrayBufferLike>[] = [];
          let total = 0;
          try {
            for (;;) {
              const { value, done } = await reader.read();
              if (done || ended) break;
              if (value.byteLength) {
                touch();
                chunks.push(value);
                total += value.byteLength;
                if (total > 8 * 1024 * 1024) throw new Error("Campus model exceeds static asset budget");
              }
            }
          } finally {
            reader.releaseLock();
          }
          if (ended) return;
          const bytes = new Uint8Array(total);
          let offset = 0;
          for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
          binary = bytes.buffer;
        } else {
          // Old browsers without a streamed response still have a total bound.
          clearTimeout(idle);
          binary = await response.arrayBuffer();
        }
        if (ended) return;
        clearTimeout(idle);
        clearTimeout(deadline);
        deadline = setTimeout(() => timeout("decode"), decodeMs);
        const result = await decode(binary, folder);
        if (ended) discard(result);
        else {
          ended = true;
          cleanup();
          resolve(result);
        }
      } catch (error) {
        if (ended) return;
        ended = true;
        cleanup();
        controller.abort();
        reject(error);
      }
    })();
  });
}
