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

    </main>
  );
}
