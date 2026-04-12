// Relay messages between DevTools panel and content script
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "cssProbe-panel") return;

  let tabId = null;

  port.onMessage.addListener((msg) => {
    if (msg.type === "INIT") {
      tabId = msg.tabId;
      return;
    }
    if (tabId !== null) {
      chrome.tabs.sendMessage(tabId, msg).catch(() => {});
    }
  });

  port.onDisconnect.addListener(() => {
    if (tabId !== null) {
      chrome.tabs.sendMessage(tabId, { type: "INSPECT_CANCEL" }).catch(() => {});
    }
  });
});

// Forward content script messages to the panel port
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (!sender.tab) return;
  // panel listens via chrome.runtime.onMessage — no relay needed
});
