import { TabMixerItem } from "./components/TabMixerItem.tsx";
import { useTabController, type ControllerTransport } from "./hooks/useTabController.ts";

interface AppProps {
  transport?: ControllerTransport;
}

export function App({ transport }: AppProps) {
  const {
    tabs,
    filteredTabs,
    filterMode,
    setFilterMode,
    managedCount,
    audibleCount,
    isLoading,
    busyTabIds,
    commandError,
    enableTab,
    setVolume,
    setMute,
    setPlayback,
    resetVolume,
    stopCapture,
    resumeAudioContext,
    clearTabError,
    focusTab,
    closeController,
  } = useTabController(transport);

  return (
    <main className="controller-shell">
      <header className="mixer-header">
        <div className="brand-bar">
          <div className="brand-title-wrap">
            <svg className="brand-logo" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <rect x="2" y="2" width="20" height="20" rx="6" fill="#1E293B" stroke="#334155" />
              <path d="M6.5 9.8h2.6l3.4-2.8v10l-3.4-2.8H6.5V9.8Z" fill="#F8FAFC" />
              <path
                d="M15.2 9.2a4 4 0 0 1 0 5.6m2.2-7.8a7 7 0 0 1 0 10"
                stroke="#22C55E"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
            </svg>
            <span className="brand-name">TabSound</span>
          </div>

          <span className="summary-pill" aria-live="polite">
            {managedCount > 0 ? `${managedCount} đang chỉnh` : `${audibleCount} đang phát`}
          </span>
        </div>

        <div className="filter-bar" role="tablist" aria-label="Lọc danh sách tab">
          <button
            type="button"
            role="tab"
            aria-selected={filterMode === "all"}
            className={`filter-btn ${filterMode === "all" ? "filter-btn--active" : ""}`}
            onClick={() => setFilterMode("all")}
          >
            Tất cả tab ({tabs.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={filterMode === "audible"}
            className={`filter-btn ${filterMode === "audible" ? "filter-btn--active" : ""}`}
            onClick={() => setFilterMode("audible")}
          >
            Đang phát &amp; chỉnh ({audibleCount})
          </button>
        </div>
      </header>

      {commandError && (
        <p className="inline-error" role="alert">
          {commandError}
        </p>
      )}

      {isLoading ? (
        <div className="centered-panel" role="status">
          <div className="spinner" aria-hidden="true" />
          <p className="panel-text">Đang tải danh sách tab...</p>
        </div>
      ) : filteredTabs.length === 0 ? (
        <div className="centered-panel">
          <p className="panel-text">
            {filterMode === "audible" && tabs.length > 0
              ? "Hiện chưa có tab nào đang phát âm thanh hoặc được bật TabSound."
              : "Không có tab web hợp lệ nào đang mở (các trang hệ thống chrome://, edge:// và tab ẩn danh không được hỗ trợ)."}
          </p>
          <div className="error-actions">
            {filterMode === "audible" && tabs.length > 0 && (
              <button
                type="button"
                className="action-btn action-btn--primary"
                onClick={() => setFilterMode("all")}
              >
                Xem tất cả tab ({tabs.length})
              </button>
            )}
            <button type="button" className="action-btn action-btn--ghost" onClick={closeController}>
              Close
            </button>
          </div>
        </div>
      ) : (
        <section className="mixer-list" aria-label="Danh sách tab điều chỉnh âm lượng">
          {filteredTabs.map((record) => (
            <TabMixerItem
              key={record.tabId}
              record={record}
              isBusy={busyTabIds.has(record.tabId)}
              onEnable={(id) => {
                void enableTab(id);
              }}
              onVolumeChange={setVolume}
              onToggleMute={(id, nextMuted) => {
                void setMute(id, nextMuted);
              }}
              onTogglePlayback={(id, action) => {
                void setPlayback(id, action);
              }}
              onReset={(id) => {
                void resetVolume(id);
              }}
              onStop={(id) => {
                void stopCapture(id);
              }}
              onResumeAudio={(id) => {
                void resumeAudioContext(id);
              }}
              onClearError={clearTabError}
              onFocusTab={(id, winId) => {
                void focusTab(id, winId);
              }}
            />
          ))}
        </section>
      )}
    </main>
  );
}
