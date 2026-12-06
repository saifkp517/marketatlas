import { getLiveStats } from "@/lib/queries";

export const dynamic = "force-dynamic";

const EVERY_MS = 2000;

// Server-Sent Events: pushes fresh stats every 2s until the browser disconnects.
export async function GET(req: Request) {
  const enc = new TextEncoder();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stream = new ReadableStream({
    async start(ctrl) {
      const tick = async () => {
        try {
          ctrl.enqueue(enc.encode(`data: ${JSON.stringify(await getLiveStats())}\n\n`));
        } catch (e) {
          ctrl.enqueue(enc.encode(`event: error\ndata: ${JSON.stringify((e as Error).message)}\n\n`));
        }
        if (!req.signal.aborted) timer = setTimeout(tick, EVERY_MS);
      };
      req.signal.addEventListener("abort", () => {
        clearTimeout(timer);
        try { ctrl.close(); } catch {}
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
