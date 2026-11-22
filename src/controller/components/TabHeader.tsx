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

  return (
    <header className="header-section">
      <div className="brand-bar">
        <div className="brand-title-wrap">
          <svg className="brand-logo" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect x="2" y="2" width="20" height="20" rx="6" fill="#1E293B" stroke="#334155" />
            <path
              d="M6.5 9.8h2.6l3.4-2.8v10l-3.4-2.8H6.5V9.8Z"
              fill="#F8FAFC"
            />
            <path
              d="M15.2 9.2a4 4 0 0 1 0 5.6m2.2-7.8a7 7 0 0 1 0 10"
              stroke="#22C55E"
              strokeWidth="1.8"
              strokeLinecap="round"
            />
          </svg>
          <span className="brand-name">TabSound</span>
        </div>
        <StatusBadge status={status} />
      </div>

      <div className="tab-card">
        <div className="tab-favicon-wrap" aria-hidden="true">
          {showFavicon ? (
            <img
              className="tab-favicon"
              src={faviconUrl}
              alt=""
              onError={() => setFaviconFailed(true)}
            />
          ) : (
            <svg className="tab-favicon-fallback" viewBox="0 0 16 16" fill="none">
              <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="1.4" />
              <path d="M2.8 8h10.4M8 2.5c1.8 1.6 1.8 9.4 0 11M8 2.5c-1.8 1.6-1.8 9.4 0 11" stroke="currentColor" strokeWidth="1.2" />
            </svg>
          )}
        </div>
        <div className="tab-meta">
          <div className="tab-title" title={displayTitle}>
            {displayTitle}
          </div>
          {host && <div className="tab-host">{host}</div>}
        </div>
      </div>
    </header>
  );
}
