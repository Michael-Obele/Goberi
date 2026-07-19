export default defineContentScript({
  matches: ["<all_urls>"],
  main() {
    console.log("Goberi content script ready");

    // Listen for messages from popup or background
    browser.runtime.onMessage.addListener((message) => {
      switch (message.type) {
        case "goberi:extract-content": {
          // Extract page content — Readability.js will be integrated in Phase 2.
          // For now, return basic page metadata.
          return Promise.resolve({ title: document.title, url: location.href });
        }
        case "goberi:read-selection": {
          // Forward selected text to popup
          return Promise.resolve({ text: message.text });
        }
        default:
          return Promise.resolve(null);
      }
    });
  },
});
