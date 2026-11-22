import { useState } from "react";
import type { CaptureStatus } from "../../shared/types.ts";
import { sanitizeTabUrlForDisplay } from "../../shared/validators.ts";
import { StatusBadge } from "./StatusBadge.tsx";

interface TabHeaderProps {
  title?: string;
  url?: string;
  faviconUrl?: string;
  status: CaptureStatus;
}

export function TabHeader({ title, url, faviconUrl, status }: TabHeaderProps) {
  const [faviconFailed, setFaviconFailed] = useState(false);
  const host = sanitizeTabUrlForDisplay(url);
  const displayTitle = title && title.trim().length > 0 ? title : host ?? "Tab hiện tại";
  const showFavicon = Boolean(faviconUrl) && !faviconFailed && !faviconUrl?.startsWith("chrome://");
  return <header className="header-section" />;
}
