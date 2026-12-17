// The scene may read one public static asset, never platform records.
export function loadCampusCharacterAsset<T>(
  base: string,
  model: string,
  attempt: number,
  decode: (binary: ArrayBuffer, folder: string) => Promise<T>,
  discard: (model: T) => void,
): Promise<T> {
  if (!/^[a-z0-9-]+$/.test(model)) return Promise.reject(new Error("Invalid campus asset"));
  const url = new URL(`${base}/models/${model}.glb`, window.location.origin);
  if (url.origin !== window.location.origin) return Promise.reject(new Error("Campus asset must be same-origin"));
  const folder = new URL(".", url).href;
  if (attempt) url.searchParams.set("retry", String(attempt));

  return new Promise((resolve, reject) => {
    const controller = new AbortController();
    let expired = false;
    const deadline = setTimeout(() => {
      expired = true;
      controller.abort();
      reject(new DOMException("Campus character request timed out", "TimeoutError"));
    }, 8000);
    void (async () => {
      try {
        const response = await fetch(url, { signal: controller.signal, credentials: "omit", redirect: "error" });
        if (!response.ok) throw { response: { status: response.status } };
        const binary = await response.arrayBuffer();
        if (expired) return;
        const model = await decode(binary, folder);
        if (expired) discard(model);
        else resolve(model);
      } catch (error) {
        if (!expired) reject(error);
      } finally {
        clearTimeout(deadline);
      }
    })();
  });
}
