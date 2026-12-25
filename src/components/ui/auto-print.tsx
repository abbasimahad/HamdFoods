"use client";

import { useEffect } from "react";

/** Opens the browser's print dialog once the page has drawn, when `enabled`. */
export function AutoPrint({ enabled }: { enabled: boolean }) {
  useEffect(() => {
    if (!enabled) return;
    const timer = window.setTimeout(() => window.print(), 300);
    return () => window.clearTimeout(timer);
  }, [enabled]);
  return null;
}
