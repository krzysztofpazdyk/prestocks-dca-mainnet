"use client";

import { useEffect } from "react";
import { withBasePath } from "@/lib/base-path";

/** Old Polish path. Client redirect keeps the public basePath. */
export default function HistoriaRedirect() {
  useEffect(() => {
    window.location.replace(withBasePath("/history"));
  }, []);
  return null;
}
