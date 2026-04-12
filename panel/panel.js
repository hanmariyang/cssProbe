/**
 * CSSProbe — Side Panel
 *
 * Manages:
 * - "Inspect" button → tells content script to start picker
 * - Receives ELEMENT_INSPECTED message → renders CSS layers, token check, Tailwind tab
 * - Token file upload → stores in chrome.storage.local → used for comparisons
 */

// ── State ────────────────────────────────────────────────────────────────────

let currentData = null;
let tokens      = {};
let inspecting  = false;
let tabId       = null;

// Get the active tab when the side panel opens
chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
  if (tabs[0]) {
    tabId = tabs[0].id;
    updateTabIndicator(tabs[0]);
  }
});

// Update tabId if the user switches tabs while side panel is open
chrome.tabs.onActivated.addListener((info) => {
  tabId = info.tabId;
  chrome.tabs.get(tabId, (tab) => updateTabIndicator(tab));
  // Clear results when switching tabs
  if (currentData) {
    currentData = null;
    document.getElementById("results").classList.add("hidden");
    document.getElementById("empty-state").classList.remove("hidden");
  }
  if (inspecting) {
    inspecting = false;
    document.getElementById("btn-inspect").classList.remove("active");
    document.getElementById("btn-inspect").innerHTML = '<span class="btn-icon">⊕</span> Inspect';
  }
});

function updateTabIndicator(tab) {
  const el = document.getElementById("tab-indicator");
  if (!el || !tab) return;
  const url = tab.url || "";
  const short = url.replace(/^https?:\/\//, "").replace(/\/.*$/, "") || "—";
  el.textContent = short;
  el.title = url;
}

// ── Token file helpers ────────────────────────────────────────────────────────

function flattenTokens(obj, prefix = "") {
  const out = {};
  for (const [key, val] of Object.entries(obj)) {
    const name = prefix ? `${prefix}-${key}` : key;
    if (val && typeof val === "object" && "value" in val) {
      const v = String(val.value).trim().toLowerCase();
      if (!out[v]) out[v] = [];
      out[v].push({ name, value: val.value });
    } else if (typeof val === "string") {
      const v = val.trim().toLowerCase();
      if (!out[v]) out[v] = [];
      out[v].push({ name, value: val });
    } else if (val && typeof val === "object") {
      const nested = flattenTokens(val, name);
      for (const [nv, nentries] of Object.entries(nested)) {
        if (!out[nv]) out[nv] = [];
        out[nv].push(...nentries);
      }
    }
  }
  return out;
}

function normalizeColor(v) {
  if (!v) return "";
  return v.trim().toLowerCase().replace(/\s+/g, " ");
}

function lookupToken(value) {
  if (!value) return null;
  return tokens[normalizeColor(value)] || null;
}

// ── Communication with content script ────────────────────────────────────────

async function ensureContentScript() {
  if (!tabId) return;
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content/content.js"],
    });
  } catch {
    // Already injected or restricted page
  }
}

async function sendToContent(msg) {
  if (!tabId) {
    showStatus("⚠ No active tab found.", "warn");
    return;
  }
  await ensureContentScript();
  chrome.tabs.sendMessage(tabId, msg).catch(() => {
    showStatus("⚠ Cannot access this page. Navigate to an http/https URL first.", "warn");
    inspecting = false;
    document.getElementById("btn-inspect").classList.remove("active");
    document.getElementById("btn-inspect").innerHTML = '<span class="btn-icon">⊕</span> Inspect';
  });
}

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg.type === "ELEMENT_INSPECTED") {
    inspecting = false;
    document.getElementById("btn-inspect").classList.remove("active");
    document.getElementById("btn-inspect").innerHTML = '<span class="btn-icon">⊕</span> Inspect';
    clearStatus();
    renderResults(msg.data);
  }
  if (msg.type === "INSPECT_CANCELLED") {
    inspecting = false;
    document.getElementById("btn-inspect").classList.remove("active");
    document.getElementById("btn-inspect").innerHTML = '<span class="btn-icon">⊕</span> Inspect';
    clearStatus();
  }
});

function showStatus(text, type = "info") {
  let bar = document.getElementById("status-bar");
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "status-bar";
    bar.style.cssText = "padding:4px 10px;font-size:11px;border-bottom:1px solid var(--border);";
    const ref = document.querySelector(".tabs") || document.querySelector(".results");
    if (ref) ref.insertAdjacentElement("beforebegin", bar);
  }
  bar.style.color = type === "warn" ? "var(--warn)" : "var(--text-sub)";
  bar.textContent = text;
}

function clearStatus() {
  const bar = document.getElementById("status-bar");
  if (bar) bar.remove();
}

// ── UI: Inspect button ────────────────────────────────────────────────────────

document.getElementById("btn-inspect").addEventListener("click", async () => {
  if (inspecting) {
    inspecting = false;
    document.getElementById("btn-inspect").classList.remove("active");
    document.getElementById("btn-inspect").innerHTML = '<span class="btn-icon">⊕</span> Inspect';
    sendToContent({ type: "INSPECT_CANCEL" });
    clearStatus();
  } else {
    inspecting = true;
    document.getElementById("btn-inspect").classList.add("active");
    document.getElementById("btn-inspect").innerHTML = '<span class="btn-icon">⊕</span> Picking…';
    showStatus("페이지에서 요소를 클릭하세요 (ESC 또는 버튼으로 취소)");
    await sendToContent({ type: "INSPECT_START" });
  }
});

document.getElementById("btn-clear").addEventListener("click", () => {
  currentData = null;
  document.getElementById("results").classList.add("hidden");
  document.getElementById("empty-state").classList.remove("hidden");
  clearStatus();
});

// ── UI: Token file upload ─────────────────────────────────────────────────────

document.getElementById("token-file").addEventListener("change", (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (ev) => {
    try {
      const raw = JSON.parse(ev.target.result);
      tokens = flattenTokens(raw);
      const count = Object.keys(tokens).length;
      chrome.storage.local.set({ cssProbeTokens: tokens });
      const status = document.getElementById("token-status");
      status.textContent = `✓ ${count} tokens`;
      status.classList.remove("hidden");
      if (currentData) renderTokens(currentData);
    } catch {
      alert("Invalid JSON token file.");
    }
  };
  reader.readAsText(file);
});

chrome.storage.local.get(["cssProbeTokens"], (res) => {
  if (res.cssProbeTokens) {
    tokens = res.cssProbeTokens;
    const count = Object.keys(tokens).length;
    const status = document.getElementById("token-status");
    status.textContent = `✓ ${count} tokens`;
    status.classList.remove("hidden");
  }
});

// ── UI: Tabs ──────────────────────────────────────────────────────────────────

document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach(b => b.classList.remove("active"));
    document.querySelectorAll(".tab-content").forEach(c => c.classList.add("hidden"));
    btn.classList.add("active");
    document.getElementById(`tab-${btn.dataset.tab}`).classList.remove("hidden");
  });
});

document.getElementById("prop-search").addEventListener("input", (e) => {
  const q = e.target.value.toLowerCase();
  document.querySelectorAll(".prop-group").forEach((g) => {
    g.style.display = (g.dataset.prop || "").includes(q) ? "" : "none";
  });
});

document.getElementById("toggle-overridden").addEventListener("change", (e) => {
  document.querySelectorAll(".rule-item.overridden").forEach((el) => {
    el.style.display = e.target.checked ? "" : "none";
  });
});

// ── Renderers ─────────────────────────────────────────────────────────────────

function isColorValue(v) {
  return /^(#|rgb|hsl|oklch)/.test((v || "").trim());
}

function colorSwatch(value) {
  return `<span class="color-swatch" style="background:${value}"></span>`;
}

function formatSource(source) {
  if (source === "inline") return "inline style";
  if (source === "inherited/default") return "browser default";
  return source.replace(/^https?:\/\/[^/]+/, "").replace(/\?.*$/, "");
}

function renderLayers(data) {
  const list = document.getElementById("layers-list");
  list.innerHTML = "";
  const showOverridden = document.getElementById("toggle-overridden").checked;

  for (const prop of Object.keys(data.layers).sort()) {
    const rules = data.layers[prop];
    if (!rules || rules.length === 0) continue;
    const winning = rules.find(r => r.winning);
    if (!winning) continue;

    const tokenMatch = lookupToken(winning.computedValue);
    const tokenWarn  = Object.keys(tokens).length > 0 && !tokenMatch && isColorValue(winning.computedValue);

    const group = document.createElement("div");
    group.className = "prop-group";
    group.dataset.prop = prop;

    const swatch    = isColorValue(winning.computedValue || "") ? colorSwatch(winning.computedValue) : "";
    const warnBadge = tokenWarn ? `<span class="prop-token-warn" title="No matching design token">⚠</span>` : "";
    const tokBadge  = tokenMatch ? `<span class="prop-token-warn" style="color:var(--success)">✓ ${tokenMatch[0].name}</span>` : "";

    group.innerHTML = `
      <div class="prop-header" data-expanded="false">
        <span class="prop-name">${prop}</span>
        ${swatch}
        <span class="prop-value">${winning.computedValue || winning.value}</span>
        ${warnBadge}${tokBadge}
        <span class="prop-count">${rules.length > 1 ? rules.length : ""}</span>
      </div>
      <div class="rule-list" style="display:none"></div>
    `;

    const header   = group.querySelector(".prop-header");
    const ruleList = group.querySelector(".rule-list");

    for (const rule of rules) {
      const item = document.createElement("div");
      item.className = `rule-item ${rule.winning ? "winning" : "overridden"}`;
      if (!showOverridden && !rule.winning) item.style.display = "none";

      const rs = isColorValue(rule.value) ? colorSwatch(rule.value) : "";
      item.innerHTML = `
        <span class="rule-win-icon ${rule.winning ? "win" : "override"}">${rule.winning ? "✓" : "✕"}</span>
        <div class="rule-info">
          <div class="rule-value ${rule.winning ? "" : "strikethrough"}">${rs} ${rule.value} ${rule.important ? '<span class="important-badge">!important</span>' : ""}</div>
          <div class="rule-source">
            <span class="rule-selector">${rule.selector}</span>
            ${rule.source !== "inline" && rule.source !== "inherited/default" ? ` — ${formatSource(rule.source)}` : ""}
          </div>
        </div>
      `;
      ruleList.appendChild(item);
    }

    header.addEventListener("click", () => {
      const expanded = header.dataset.expanded === "true";
      header.dataset.expanded = String(!expanded);
      ruleList.style.display = expanded ? "none" : "";
    });

    list.appendChild(group);
  }
}

function renderTokens(data) {
  const hint    = document.getElementById("token-hint");
  const results = document.getElementById("token-results");

  if (Object.keys(tokens).length === 0) {
    hint.classList.remove("hidden");
    results.classList.add("hidden");
    return;
  }

  hint.classList.add("hidden");
  results.classList.remove("hidden");
  results.innerHTML = "";

  for (const prop of ["color","background-color","border-color","font-size","font-weight","padding","margin","gap","border-radius","box-shadow"]) {
    const val = (data.computedSnapshot || {})[prop];
    if (!val) continue;

    const matches = lookupToken(val);
    const isColor = isColorValue(val);
    const item = document.createElement("div");
    item.className = `token-item ${matches ? "match" : (isColor ? "mismatch" : "")}`;

    item.innerHTML = `
      <span class="token-icon">${matches ? "✓" : (isColor ? "⚠" : "·")}</span>
      <div class="token-body">
        <div class="token-prop">${prop}</div>
        <div class="token-row">
          <span class="token-elem"><span class="token-label">value: </span>${isColor ? colorSwatch(val) : ""}<span class="token-val">${val}</span></span>
          ${matches ? `<span class="token-match-name">${matches.map(t => t.name).join(", ")}</span>` : (isColor ? `<span class="token-mismatch-name">no token match</span>` : "")}
        </div>
      </div>
    `;
    results.appendChild(item);
  }

  if (results.children.length === 0) {
    results.innerHTML = `<div style="padding:16px;color:var(--text-sub);font-size:11px;">No token-comparable properties found.</div>`;
  }
}

const TW_PROP_MAP = {
  "bg-transparent":[["background-color","transparent"]],"bg-white":[["background-color","#ffffff"]],"bg-black":[["background-color","#000000"]],
  "p-0":[["padding","0px"]],"p-1":[["padding","0.25rem"]],"p-2":[["padding","0.5rem"]],"p-3":[["padding","0.75rem"]],"p-4":[["padding","1rem"]],"p-6":[["padding","1.5rem"]],"p-8":[["padding","2rem"]],
  "px-2":[["padding-left","0.5rem"],["padding-right","0.5rem"]],"px-4":[["padding-left","1rem"],["padding-right","1rem"]],
  "py-2":[["padding-top","0.5rem"],["padding-bottom","0.5rem"]],"py-4":[["padding-top","1rem"],["padding-bottom","1rem"]],
  "m-0":[["margin","0px"]],"m-4":[["margin","1rem"]],
  "text-xs":[["font-size","0.75rem"],["line-height","1rem"]],"text-sm":[["font-size","0.875rem"],["line-height","1.25rem"]],
  "text-base":[["font-size","1rem"],["line-height","1.5rem"]],"text-lg":[["font-size","1.125rem"],["line-height","1.75rem"]],
  "text-xl":[["font-size","1.25rem"],["line-height","1.75rem"]],"text-2xl":[["font-size","1.5rem"],["line-height","2rem"]],
  "font-normal":[["font-weight","400"]],"font-medium":[["font-weight","500"]],"font-semibold":[["font-weight","600"]],"font-bold":[["font-weight","700"]],
  "flex":[["display","flex"]],"grid":[["display","grid"]],"block":[["display","block"]],"inline":[["display","inline"]],"hidden":[["display","none"]],
  "w-full":[["width","100%"]],"h-full":[["height","100%"]],"w-auto":[["width","auto"]],
  "rounded":[["border-radius","0.25rem"]],"rounded-md":[["border-radius","0.375rem"]],"rounded-lg":[["border-radius","0.5rem"]],"rounded-xl":[["border-radius","0.75rem"]],"rounded-full":[["border-radius","9999px"]],
  "gap-1":[["gap","0.25rem"]],"gap-2":[["gap","0.5rem"]],"gap-4":[["gap","1rem"]],"gap-6":[["gap","1.5rem"]],
  "items-center":[["align-items","center"]],"items-start":[["align-items","flex-start"]],"items-end":[["align-items","flex-end"]],
  "justify-center":[["justify-content","center"]],"justify-between":[["justify-content","space-between"]],"justify-end":[["justify-content","flex-end"]],
};

function renderTailwind(data) {
  const list = document.getElementById("tailwind-list");
  list.innerHTML = "";

  if (!data.tailwind || data.tailwind.length === 0) {
    list.innerHTML = `<div class="tw-empty">No Tailwind classes detected on this element.</div>`;
    return;
  }

  for (const cls of data.tailwind) {
    const knownProps = TW_PROP_MAP[cls];
    const computed   = data.computedSnapshot || {};
    const item = document.createElement("div");
    item.className = "tw-item";

    let propsHtml = knownProps
      ? knownProps.map(([prop]) => `<div class="tw-prop-row"><span class="tw-prop-name">${prop}:</span> <span class="tw-prop-val">${computed[prop] || "(unknown)"}</span></div>`).join("")
      : `<div class="tw-prop-row" style="color:var(--text-sub)">arbitrary or unmapped class</div>`;

    item.innerHTML = `<span class="tw-class-name">.${cls}</span><div class="tw-props">${propsHtml}</div>`;
    list.appendChild(item);
  }
}

function renderResults(data) {
  currentData = data;
  document.getElementById("empty-state").classList.add("hidden");
  document.getElementById("results").classList.remove("hidden");
  document.getElementById("element-selector").textContent = data.selector;
  document.getElementById("tw-badge").classList.toggle("hidden", !(data.tailwind && data.tailwind.length > 0));
  renderLayers(data);
  renderTokens(data);
  renderTailwind(data);
}
