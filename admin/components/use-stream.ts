"use client";

import { useEffect, useState } from "react";

/** Keeps `initial` fresh from an SSE endpoint; EventSource reconnects by itself. */
export function useStream<T>(url: string, initial: T) {
  const [data, setData] = useState(initial);
  const [online, setOnline] = useState(true);
  const [prev, setPrev] = useState({ url, initial });
  // new filters (a new URL) bring new server data: start from it
  if (prev.url !== url || prev.initial !== initial) {
    setPrev({ url, initial });
    setData(initial);
  }
  useEffect(() => {
    const es = new EventSource(url);
    es.onmessage = (e) => {
      setData(JSON.parse(e.data));
      setOnline(true);
    };
    es.onerror = () => setOnline(false);
    return () => es.close();
  }, [url]);
  return { data, online };
}
