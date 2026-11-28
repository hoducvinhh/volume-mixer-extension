import { ErrorPanel } from "./components/ErrorPanel.tsx";
import { MuteButton } from "./components/MuteButton.tsx";
import { TabHeader } from "./components/TabHeader.tsx";
import { VolumePresets } from "./components/VolumePresets.tsx";
import { VolumeSlider } from "./components/VolumeSlider.tsx";
import { useTabController, type ControllerTransport } from "./hooks/useTabController.ts";

interface AppProps {
  transport?: ControllerTransport;
}

export function App({ transport }: AppProps) {
  const {
    state,
    isLoading,
    isBusy,
    commandError,
    setVolume,
    setMute,
    resetVolume,
    stopCapture,
    retryCapture,
    resumeAudioContext,
    closeController,
  } = useTabController(transport);

  if (isLoading) {
    return (
      <main className="controller-shell">
        <div className="centered-panel" role="status">
          <div className="spinner" aria-hidden="true" />
          <p className="panel-text">Đang tải trạng thái tab...</p>
        </div>
      </main>
    );
  }

  if (!state) {
    return (
      <main className="controller-shell">
        <TabHeader status="NOT_ENABLED" />
        <section className="centered-panel">
          <p className="panel-text">
            Chưa có tab nào được chọn. Hãy bấm icon TabSound trên tab bạn muốn điều chỉnh âm lượng.
          </p>
          <button type="button" className="action-btn action-btn--ghost" onClick={closeController}>
            Close
          </button>
        </section>
      </main>
    );
  }

  return (
    <main className="controller-shell">
      <TabHeader
        title={state.title}
        url={state.url}
        faviconUrl={state.faviconUrl}
        status={state.status}
      />

      {state.status === "STARTING" && (
        <section className="centered-panel" role="status" aria-live="polite">
          <div className="spinner" aria-hidden="true" />
          <p className="panel-text">Đang khởi tạo điều khiển âm thanh cho tab này...</p>
        </section>
      )}

      {(state.status === "ACTIVE" || state.status === "MUTED") && (
        <div className="controls-body">
          <VolumeSlider
            volume={state.volume}
            isMuted={state.isMuted}
            disabled={isBusy}
            onChange={setVolume}
          />

          <VolumePresets
            currentVolume={state.isMuted ? 0 : state.volume}
            disabled={isBusy}
            onSelectPreset={setVolume}
          />

          {state.hasAudioTrack === false && (
            <p className="subtle-notice" role="status">
              Chưa phát hiện luồng âm thanh đang phát trên tab này.
            </p>
          )}

          {commandError && (
            <p className="inline-error" role="alert">
              {commandError}
            </p>
          )}

          <div className="actions-row">
            <MuteButton
              isMuted={state.isMuted}
              volume={state.volume}
              lastNonZeroVolume={state.lastNonZeroVolume}
              disabled={isBusy}
              onToggleMute={(nextMuted) => {
                void setMute(nextMuted);
              }}
            />
            <button
              type="button"
              className="action-btn"
              disabled={isBusy}
              onClick={() => {
                void resetVolume();
              }}
            >
              Reset 100%
            </button>
          </div>

          <button
            type="button"
            className="action-btn action-btn--stop"
            disabled={isBusy}
            onClick={() => {
              void stopCapture();
            }}
          >
            Stop control
          </button>
        </div>
      )}

      {(state.status === "ERROR" || state.status === "UNSUPPORTED") && (
        <ErrorPanel
          status={state.status}
          errorCode={state.errorCode}
          errorMessage={state.errorMessage}
          isBusy={isBusy}
          onRetry={() => {
            void retryCapture();
          }}
          onResumeAudio={() => {
            void resumeAudioContext();
          }}
          onClose={closeController}
        />
      )}

      {state.status === "NOT_ENABLED" && (
        <section className="centered-panel">
          <p className="panel-text">
            Đã tắt điều khiển âm thanh cho tab này. Bạn có thể bật lại ngay hoặc đóng popup.
          </p>
          <div className="error-actions">
            <button
              type="button"
              className="action-btn action-btn--primary"
              disabled={isBusy}
              onClick={() => {
                void retryCapture();
              }}
            >
              Bật lại
            </button>
            <button type="button" className="action-btn action-btn--ghost" onClick={closeController}>
              Close
            </button>
          </div>
        </section>
      )}
    </main>
  );
}
