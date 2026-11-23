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
}
