"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

// Shows a fixed-width sheet scaled down to the space available, so on a phone it
// looks exactly like the printed page instead of being squeezed or cut off.
export default function FitToScreen({ width, children }: { width: number; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setZoom(Math.min(1, el.clientWidth / width)));
    observer.observe(el);
    return () => observer.disconnect();
  }, [width]);

  return (
    <div ref={ref} className="overflow-hidden">
      <div style={{ minWidth: width, zoom }}>{children}</div>
    </div>
  );
}
