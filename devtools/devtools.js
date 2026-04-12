chrome.devtools.panels.create(
  "CSSProbe",
  chrome.runtime.getURL("icons/icon16.png"),
  chrome.runtime.getURL("panel/panel.html"),
  function(panel) {
    if (!panel) {
      console.error("[CSSProbe] Panel creation failed");
    }
  }
);
