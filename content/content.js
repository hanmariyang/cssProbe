/**
 * CSSProbe — Content Script
 *
 * Responsibilities:
 * 1. Element picker (hover highlight + click to select)
 * 2. CSS rule extraction: collects all matched rules per property,
 *    marks overridden ones, records source (stylesheet href + line)
 * 3. Tailwind class detection
 * 4. Posts results back to panel via chrome.runtime.sendMessage
 */

// Guard against double-injection (executeScript called on already-injected tab)
if (window.__cssprobe_loaded__) {
  // Already loaded — just re-register the message listener (no-op safe)
} else {
  window.__cssprobe_loaded__ = true;
}

let picking = false;
let overlay = null;

// ── Picker ──────────────────────────────────────────────────────────────────

function createOverlay() {
  const el = document.createElement("div");
  el.id = "__cssprobe_overlay__";
  el.style.cssText = `
    position: fixed;
    pointer-events: none;
    z-index: 2147483647;
    background: rgba(59,130,246,0.15);
    border: 2px solid rgba(59,130,246,0.8);
    box-sizing: border-box;
    transition: all 60ms ease;
  `;
  document.body.appendChild(el);
  return el;
}

function removeOverlay() {
  if (overlay) { overlay.remove(); overlay = null; }
}

function positionOverlay(el) {
  if (!overlay) return;
  const r = el.getBoundingClientRect();
  overlay.style.top    = r.top + "px";
  overlay.style.left   = r.left + "px";
  overlay.style.width  = r.width + "px";
  overlay.style.height = r.height + "px";
}

function onMouseOver(e) {
  if (!picking) return;
  positionOverlay(e.target);
}

function onMouseOut(e) {
  if (!picking || !overlay) return;
  overlay.style.width = "0";
  overlay.style.height = "0";
}

function onClick(e) {
  if (!picking) return;
  e.preventDefault();
  e.stopPropagation();

  const target = e.target;
  stopPicker();
  const data = inspectElement(target);
  chrome.runtime.sendMessage({ type: "ELEMENT_INSPECTED", data });
}

function onKeyDown(e) {
  if (!picking) return;
  if (e.key === "Escape") {
    stopPicker();
    chrome.runtime.sendMessage({ type: "INSPECT_CANCELLED" });
  }
}

function startPicker() {
  picking = true;
  overlay = createOverlay();
  document.addEventListener("mouseover", onMouseOver, true);
  document.addEventListener("mouseout",  onMouseOut,  true);
  document.addEventListener("click",     onClick,     true);
  document.addEventListener("keydown",   onKeyDown,   true);
  document.body.style.cursor = "crosshair";
}

function stopPicker() {
  picking = false;
  removeOverlay();
  document.removeEventListener("mouseover", onMouseOver, true);
  document.removeEventListener("mouseout",  onMouseOut,  true);
  document.removeEventListener("click",     onClick,     true);
  document.removeEventListener("keydown",   onKeyDown,   true);
  document.body.style.cursor = "";
}

// ── CSS Rule Extraction ──────────────────────────────────────────────────────

const PROPERTIES_OF_INTEREST = [
  "color", "background-color", "background",
  "font-size", "font-family", "font-weight", "line-height",
  "margin", "margin-top", "margin-right", "margin-bottom", "margin-left",
  "padding", "padding-top", "padding-right", "padding-bottom", "padding-left",
  "width", "height", "min-width", "max-width", "min-height", "max-height",
  "border", "border-radius",
  "display", "flex-direction", "align-items", "justify-content",
  "gap", "grid-template-columns",
  "opacity", "box-shadow", "z-index", "position",
  "text-align", "letter-spacing",
];

function getSpecificity(selectorText) {
  // simple specificity: count id / class / element selectors
  if (!selectorText) return [0, 0, 0];
  const ids      = (selectorText.match(/#[\w-]+/g) || []).length;
  const classes  = (selectorText.match(/[.:\[]/g) || []).length;
  const elements = (selectorText.match(/(?:^|[\s>+~])[\w]+/g) || []).length;
  return [ids, classes, elements];
}

function specifCmp(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return b[i] - a[i];
  }
  return 0;
}

function extractMatchedRules(element) {
  const matched = []; // { prop, value, selector, source, specificity, isInline, index }

  // 1. Inline styles (highest priority, not !important for now)
  const inline = element.style;
  for (const prop of PROPERTIES_OF_INTEREST) {
    const val = inline.getPropertyValue(prop);
    if (val) {
      matched.push({
        prop, value: val.trim(),
        selector: "(inline)",
        source: "inline",
        specificity: [1, 0, 0, 0], // treat inline as highest
        isInline: true,
        index: 9999,
      });
    }
  }

  // 2. Stylesheet rules
  try {
    const sheets = Array.from(document.styleSheets);
    sheets.forEach((sheet, sheetIdx) => {
      let rules;
      try { rules = Array.from(sheet.cssRules || []); } catch { return; }
      const href = sheet.href || "(embedded)";

      rules.forEach((rule, ruleIdx) => {
        if (!(rule instanceof CSSStyleRule)) return;
        let matches = false;
        try { matches = element.matches(rule.selectorText); } catch { return; }
        if (!matches) return;

        for (const prop of PROPERTIES_OF_INTEREST) {
          const val = rule.style.getPropertyValue(prop);
          if (!val) continue;
          const important = rule.style.getPropertyPriority(prop) === "important";
          matched.push({
            prop, value: val.trim(),
            selector: rule.selectorText,
            source: href,
            line: ruleIdx,     // approximation; real line needs source maps
            specificity: getSpecificity(rule.selectorText),
            important,
            isInline: false,
            index: sheetIdx * 10000 + ruleIdx,
          });
        }
      });
    });
  } catch (e) {
    // cross-origin sheets are inaccessible — skip
  }

  return matched;
}

function buildLayers(element) {
  const raw = extractMatchedRules(element);
  const computed = window.getComputedStyle(element);
  const byProp = {};

  for (const rule of raw) {
    if (!byProp[rule.prop]) byProp[rule.prop] = [];
    byProp[rule.prop].push(rule);
  }

  // Sort each prop's rules by specificity + source order (winning rule first)
  const layers = {};
  for (const [prop, rules] of Object.entries(byProp)) {
    const sorted = rules.slice().sort((a, b) => {
      // !important wins
      if (a.important !== b.important) return a.important ? -1 : 1;
      // inline wins
      if (a.isInline !== b.isInline) return a.isInline ? -1 : 1;
      // specificity
      const sc = specifCmp(a.specificity, b.specificity);
      if (sc !== 0) return sc;
      // source order (last wins)
      return b.index - a.index;
    });

    // Winner is first after sort
    layers[prop] = sorted.map((r, i) => ({
      ...r,
      winning: i === 0,
      computedValue: i === 0 ? computed.getPropertyValue(prop).trim() : null,
    }));
  }

  // Add computed-only props not found in any rule
  for (const prop of PROPERTIES_OF_INTEREST) {
    if (!layers[prop]) {
      const val = computed.getPropertyValue(prop).trim();
      if (val) {
        layers[prop] = [{
          prop, value: val, selector: "(browser default)",
          source: "inherited/default", specificity: [0, 0, 0],
          winning: true, computedValue: val, isInline: false,
        }];
      }
    }
  }

  return layers;
}

function getTailwindClasses(element) {
  const classes = Array.from(element.classList);
  // Detect Tailwind: classes that match common Tailwind patterns
  const twPattern = /^(bg-|text-|p-|px-|py-|pt-|pb-|pl-|pr-|m-|mx-|my-|mt-|mb-|ml-|mr-|w-|h-|min-|max-|flex|grid|block|inline|hidden|border|rounded|shadow|opacity-|z-|gap-|font-|leading-|tracking-|align-|justify-|items-|content-|col-|row-|overflow|cursor-|transition|duration-|ease-|scale-|rotate-|translate-|sr-only)/;
  return classes.filter(c => twPattern.test(c));
}

function getElementSelector(el) {
  const id   = el.id ? `#${el.id}` : "";
  const tag  = el.tagName.toLowerCase();
  const cls  = Array.from(el.classList).slice(0, 3).map(c => `.${c}`).join("");
  return `${tag}${id}${cls}`;
}

function inspectElement(element) {
  const layers   = buildLayers(element);
  const tailwind = getTailwindClasses(element);
  const selector = getElementSelector(element);

  // Computed values for token comparison
  const computed = window.getComputedStyle(element);
  const computedSnapshot = {};
  for (const p of PROPERTIES_OF_INTEREST) {
    computedSnapshot[p] = computed.getPropertyValue(p).trim();
  }

  return { selector, layers, tailwind, computedSnapshot };
}

// ── Message Listener ─────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === "INSPECT_START") startPicker();
  if (msg.type === "INSPECT_CANCEL") stopPicker();
});
