"use client";

import { useRouter } from "next/navigation";
import { Fragment, type ReactNode } from "react";

/**
 * Starts its children fresh on every new visit to the page (a link click or a push), while
 * keeping them through `router.refresh()` -- e.g. a quick-create that adds a material and
 * returns to the half-filled form. Round-10: a new recipe no longer opens with the rows of the
 * previous one.
 */
export function FreshOnNavigation({ children }: { children: ReactNode }) {
  const { bfcacheId } = useRouter();
  return <Fragment key={bfcacheId}>{children}</Fragment>;
}
