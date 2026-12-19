import "server-only";

/** Server-Sent Events: pushes `load()` every `everyMs` until the browser disconnects. */
export function sse<T>(req: Request, load: () => Promise<T>, everyMs: number) {
  const enc = new TextEncoder();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stream = new ReadableStream({
    async start(ctrl) {
      const tick = async () => {
        try {
          ctrl.enqueue(enc.encode(`data: ${JSON.stringify(await load())}\n\n`));
        } catch (e) {
          ctrl.enqueue(enc.encode(`event: error\ndata: ${JSON.stringify((e as Error).message)}\n\n`));
        }
        if (!req.signal.aborted) timer = setTimeout(tick, everyMs);
      };
      req.signal.addEventListener("abort", () => {
        clearTimeout(timer);
        try {
          ctrl.close();
        } catch {}
      });
      await tick();
    },
    cancel() {
      clearTimeout(timer);
    },
  });
  return new Response(stream, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", connection: "keep-alive" },
  });
}
