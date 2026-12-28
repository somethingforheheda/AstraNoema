// Auto-generated from web/skin.ts by ops/web-build.ts. Do not edit directly.
const key = "boundless-skin";
const palettes = [
  ["pine", "\u96FE\u677E", "Pine"],
  ["paper", "\u5BA3\u7EB8", "Rice paper"],
  ["ocean", "\u6674\u6D77", "Ocean"],
  ["iris", "\u661F\u91CE", "Starlight"],
  ["apricot", "\u674F\u66AE", "Apricot"],
  ["graphite", "\u77F3\u58A8", "Graphite"]
];
let started = false;
let nextPicker = 0;
function selected(value) {
  return palettes.find(([id]) => id === value)?.[0] ?? "";
}
function paint(skin) {
  const root = document.documentElement;
  if (skin) root.dataset.skin = skin;
  else delete root.dataset.skin;
  for (const panel of document.querySelectorAll(".skin-chooser")) {
    syncPicker(panel, skin);
  }
}
function restoreSkin() {
  try {
    paint(selected(localStorage.getItem(key)));
  } catch {
  }
}
function startSkin() {
  if (started) return;
  started = true;
  restoreSkin();
  const root = document.documentElement;
  if (root.dataset.skin) {
    try {
      const pref = JSON.parse(localStorage.getItem("boundless-appearance") || "{}");
      if (pref?.theme === "light" || pref?.theme === "dark") root.dataset.theme = pref.theme;
      if (pref?.theme === "system") root.dataset.theme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
      if (pref?.highContrast === true) root.dataset.contrast = "high";
    } catch {
    }
  }
  window.addEventListener("storage", (event) => {
    if (event.key === key || event.key === null) restoreSkin();
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) restoreSkin();
  });
}
function chooseSkin(skin) {
  paint(skin);
  try {
    if (skin) localStorage.setItem(key, skin);
    else localStorage.removeItem(key);
  } catch {
  }
}
function syncPicker(panel, skin) {
  for (const input of panel.querySelectorAll("input[type=radio]")) {
    input.checked = input.value === skin;
  }
  const reset = panel.querySelector(".skin-reset");
  const english = panel.lang === "en";
  reset.textContent = skin ? english ? "Reset to default" : "\u6062\u590D\u9ED8\u8BA4" : english ? "Default" : "\u9ED8\u8BA4";
  reset.setAttribute("aria-disabled", String(!skin));
}
function skinPicker(english) {
  const panel = document.createElement("div");
  panel.className = "skin-chooser";
  panel.lang = english ? "en" : "zh-CN";
  const title = document.createElement("div");
  title.className = "skin-heading";
  const name = "skin-choice-" + ++nextPicker;
  const heading = document.createElement("span");
  heading.id = name;
  heading.textContent = english ? "Page skin" : "\u9875\u9762\u76AE\u80A4";
  const reset = document.createElement("button");
  reset.type = "button";
  reset.className = "skin-reset";
  reset.addEventListener("click", () => {
    if (reset.getAttribute("aria-disabled") !== "true") chooseSkin("");
  });
  title.append(heading, reset);
  const list = document.createElement("div");
  list.className = "skin-options";
  list.setAttribute("role", "radiogroup");
  list.setAttribute("aria-labelledby", name);
  for (const [id, zh, en] of palettes) {
    const label = document.createElement("label");
    label.className = "skin-choice";
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = name;
    radio.value = id;
    radio.addEventListener("change", () => {
      if (radio.checked) chooseSkin(id);
    });
    const sample = document.createElement("span");
    sample.className = "skin-swatch";
    sample.dataset.palette = id;
    sample.setAttribute("aria-hidden", "true");
    const text = document.createElement("span");
    text.className = "skin-name";
    text.textContent = english ? en : zh;
    label.append(radio, sample, text);
    list.append(label);
  }
  panel.append(title, list);
  syncPicker(panel, selected(document.documentElement.dataset.skin));
  return panel;
}
export {skinPicker, startSkin}
