import { initBackgroundDownload } from "../lib/audio-manager";

export default defineBackground(() => {
  console.log("Goberi background service worker ready", {
    id: browser.runtime.id,
  });

  // Kick off TTS model download immediately so it's cached by the time
  // the user opens the popup — no waiting for first play.
  initBackgroundDownload().catch((err) => {
    console.warn("Background model download failed, will load on demand:", err);
  });

  // Context menu: "Read aloud" for selected text
  browser.contextMenus.create({
    id: "goberi-read-selection",
    title: "Read Aloud with Goberi",
    contexts: ["selection"],
  });

  browser.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId === "goberi-read-selection" && tab?.id) {
      browser.tabs.sendMessage(tab.id, {
        type: "goberi:read-selection",
        text: info.selectionText,
      });
    }
  });
});
