import React from "react";
import ReactDOM from "react-dom/client";
import { ChatPanel } from "../components/ChatPanel";
import type { ChatTransport } from "./chat-transport";

export interface MountChatPanelOptions {
  container: HTMLElement;
  height?: number | string;
  transport: ChatTransport;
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
    })
  );

  return {
    destroy() {
      reactRoot.unmount();
    },
  };
}
