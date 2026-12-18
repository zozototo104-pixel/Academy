import { expect, test } from "bun:test";
import { loadCampusCharacterAsset } from "../../src/components/campus/campus-visitor-asset";

type SimulatedAssetFetch = (url: URL, options: RequestInit) => Promise<Response>;

async function withFetch<T>(fn: SimulatedAssetFetch, body: () => Promise<T>) {
  const old = globalThis.fetch;
  const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { location: { origin: "https://campus.example" } } });
  globalThis.fetch = fn as unknown as typeof fetch;
  try { return await body(); }
  finally {
    globalThis.fetch = old;
    if (windowDescriptor) Object.defineProperty(globalThis, "window", windowDescriptor);
    else Reflect.deleteProperty(globalThis, "window");
  }
}
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test("a progressing protected same-origin transfer and slow decode do not trigger a retry", async () => {
  let calls = 0;
  const f = (async (url: URL, request: RequestInit) => {
    calls++;
    expect(url.href).toBe("https://campus.example/campus/models/man-suit.glb");
    expect(request.credentials).toBe("same-origin");
    expect(request.redirect).toBe("error");
    return new Response(new ReadableStream<Uint8Array>({
      async start(controller) {
        for (const value of [1, 2, 3]) { await wait(35); controller.enqueue(Uint8Array.of(value)); }
        controller.close();
      },
    }));
  });
  const bytes = await withFetch(f, () =>
    loadCampusCharacterAsset("/campus", "man-suit", 0, async binary => {
      await wait(85);
      return [...new Uint8Array(binary)];
    }, () => {}, { idleMs: 65, transferMs: 650, decodeMs: 300 }));
  expect(bytes).toEqual([1, 2, 3]);
  expect(calls).toBe(1);
});

test("no-response idle is bounded and an aborted scene ignores late decode", async () => {
  let requestSignal: AbortSignal | null | undefined;
  const stalled = ((_url: URL, request: RequestInit) => {
    requestSignal = request.signal;
    return new Promise<Response>(() => {});
  });
  await withFetch(stalled, async () => {
    await expect(loadCampusCharacterAsset("/campus", "man-suit", 0, async () => [], () => {},
      { idleMs: 20, transferMs: 150 })).rejects.toHaveProperty("name", "TimeoutError");
  });
  expect(requestSignal?.aborted).toBe(true);

  const abort = new AbortController();
  const released: number[] = [];
  const ready: SimulatedAssetFetch = async () => new Response(Uint8Array.of(1));
  await withFetch(ready, async () => {
    let started!: () => void;
    let finishDecode!: () => void;
    const startedDecode = new Promise<void>(resolve => { started = resolve; });
    const waitingToDecode = new Promise<void>(resolve => { finishDecode = resolve; });
    const model = loadCampusCharacterAsset("/campus", "man-suit", 0, async () => {
      started();
      await waitingToDecode;
      return 21;
    }, value => released.push(value), { idleMs: 200, signal: abort.signal });
    const outcome = model.then(() => null, error => error as DOMException);
    await startedDecode;
    abort.abort();
    expect((await outcome)?.name).toBe("AbortError");
    finishDecode();
    await wait(0);
  });
  expect(released).toEqual([21]);
});
