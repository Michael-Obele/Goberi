/** Extract readable text from the current page. */
function extractPageText(): string {
  // Try <article> first
  const article = document.querySelector("article");
  if (article) return cleanText(article.textContent ?? "");

  // Try <main>
  const main = document.querySelector("main");
  if (main) return cleanText(main.textContent ?? "");

  // Fallback: clone body, strip noise elements
  const clone = document.body?.cloneNode(true) as HTMLElement;
  if (!clone) return "";
  clone
    .querySelectorAll(
      "script, style, nav, footer, header, aside, .sidebar, .menu, .ad, .advertisement",
    )
    .forEach((el) => el.remove());
  return cleanText(clone.textContent ?? "");
}

function cleanText(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

export default defineContentScript({
  matches: ["<all_urls>"],
  main() {
    console.log("Goberi content script ready");

    // Listen for messages from popup or background
    browser.runtime.onMessage.addListener((message) => {
      switch (message.type) {
        case "goberi:extract-content": {
          const text = extractPageText();
          return Promise.resolve({ title: document.title, url: location.href, text });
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
