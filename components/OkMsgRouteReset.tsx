"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { usePredca } from "@/lib/hooks/usePredca";

/** A success line belongs to the view that produced it. The next route drops it. */
export function OkMsgRouteReset() {
  const pathname = usePathname();
  const { clearOkMsg } = usePredca();
  useEffect(() => {
    clearOkMsg();
  }, [pathname, clearOkMsg]);
  return null;
}
