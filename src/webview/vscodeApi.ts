// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import type { HostToWebviewMessage, WebviewToHostMessage } from '../core/protocol';

interface VsCodeApi {
  postMessage(message: WebviewToHostMessage): void;
  getState(): unknown;
  setState(state: unknown): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

let cachedApi: VsCodeApi | null = null;

export function getVsCodeApi(): VsCodeApi {
  if (!cachedApi) {
    if (typeof acquireVsCodeApi === 'function') {
      cachedApi = acquireVsCodeApi();
    } else {
      cachedApi = {
        postMessage: () => {},
        getState: () => null,
        setState: () => {},
      };
    }
  }
  return cachedApi;
}

export function onHostMessage(handler: (msg: HostToWebviewMessage) => void): () => void {
  const listener = (ev: MessageEvent<HostToWebviewMessage>) => {
    if (ev.data && typeof ev.data.type === 'string') {
      handler(ev.data);
    }
  };
  window.addEventListener('message', listener);
  return () => window.removeEventListener('message', listener);
}
