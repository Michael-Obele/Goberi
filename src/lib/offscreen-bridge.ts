// Bidirectional port bridge. Used by the SW when it's in router
// mode: one port is connected to the popup (name "goberi:tts"),
// the other to the offscreen host (name "goberi:tts-host").
//
// All messages are forwarded verbatim. Disposing the bridge
// removes the listeners (the ports themselves stay alive — the
// popup or host decides when to close them).

// WXT exposes the cross-browser `browser` global, but its Port type
// isn't always available in ambient declarations. Use the structural
// shape we actually need.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Port = any;

export interface BridgePorts {
  /** Port to the popup. May be `null` if the popup hasn't connected yet. */
  popup: Port | null;
  /** Port to the host. May be `null` if the host isn't ready yet. */
  host: Port | null;
}

export type Dispose = () => void;

/**
 * Bridge two ports. Returns a `dispose` function that removes
 * the listeners. Either port may be set later via the returned
 * setters — useful when the popup connects before the offscreen
 * doc has finished spinning up.
 */
export function bridgePorts(initial: BridgePorts): {
  setPopup: (p: Port | null) => void;
  setHost: (p: Port | null) => void;
  dispose: Dispose;
} {
  let popup: Port | null = initial.popup;
  let host: Port | null = initial.host;
  let disposed = false;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function safeSend(p: Port | null, msg: any) {
    if (!p) return;
    try {
      p.postMessage(msg);
    } catch {
      // Port closed mid-send. The onDisconnect listener on the
      // receiving end will clean up.
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function popupListener(msg: any) {
    safeSend(host, msg);
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function hostListener(msg: any) {
    safeSend(popup, msg);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function attachPopup(p: Port) {
    popup?.onMessage.removeListener(popupListener);
    popup = p;
    popup.onMessage.addListener(popupListener);
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function attachHost(p: Port) {
    host?.onMessage.removeListener(hostListener);
    host = p;
    host.onMessage.addListener(hostListener);
  }

  if (popup) attachPopup(popup);
  if (host) attachHost(host);

  return {
    setPopup(p) {
      if (disposed) return;
      attachPopup(p);
    },
    setHost(p) {
      if (disposed) return;
      attachHost(p);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      popup?.onMessage.removeListener(popupListener);
      host?.onMessage.removeListener(hostListener);
    },
  };
}
