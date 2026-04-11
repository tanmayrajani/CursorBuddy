import React from "react";
import ReactDOM from "react-dom/client";
import { ChatPanel } from "../components/ChatPanel";
import type { ChatTransport } from "./chat-transport";
import type { VoiceController } from "./voice-controller";

export interface MountChatPanelOptions {
  container: HTMLElement;
  height?: number | string;
  transport: ChatTransport;
  voiceController?: VoiceController;
  mode?: "panel" | "shortcut-voice";
}

export interface MountedChatPanel {
  destroy(): void;
}

export function mountChatPanel(
  options: MountChatPanelOptions
): MountedChatPanel {
  const reactRoot = ReactDOM.createRoot(options.container);

  reactRoot.render(
    React.createElement(ChatPanel, {
      height: options.height,
      transport: options.transport,
      voiceController: options.voiceController,
      mode: options.mode,
    })
  );

  return {
    destroy() {
      reactRoot.unmount();
    },
  };
}
