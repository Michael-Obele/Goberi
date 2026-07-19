export default defineBackground(() => {
  console.log("Goberi background service worker ready", {
    id: browser.runtime.id,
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
