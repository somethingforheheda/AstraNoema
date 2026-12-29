// Auto-generated from web/page-widgets.ts by ops/web-build.ts. Do not edit directly.
import {L, h, div, span, btn, ib, input, select, modal, modalHead, closeModal, toast, label} from './ui.js'
const widgetTypes = ["clock", "calendar", "embed"];
const tones = ["cream", "sage", "rose", "auto"];
function widgetURL(value) {
  if (typeof value !== "string" || value.length > 2048) return "";
  const m = /^https:\/\/([A-Za-z0-9.-]+)(?::443)?(?:[/?#][^\s\\\x00-\x1f\x7f]*)?$/.exec(value);
  if (!m) return "";
  const labels = m[1].toLowerCase().split("."), last = labels.at(-1);
  if (labels.length < 2 || ["localhost", "local", "internal", "lan", "home"].includes(last) || !/^[a-z]+$/.test(last) || !labels.every((x) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(x)))
    return "";
  try {
    const u = new URL(value);
    if (u.origin === location.origin) return "";
    return u.href;
  } catch {
    return "";
  }
}
function widgetSettings(src, onSave) {
  const kind = src.kind || "clock", embed = kind === "embed";
  let tone = tones.includes(src.tone || "") ? src.tone : "cream";
  const url = input(src.url || "", "https://\u2026", null, { type: "url", maxLength: 2048 });
  const caption = input(src.caption || "", L("\u53EF\u9009", "Optional"), null, { maxLength: 160 });
  const height = input(src.height ?? (embed ? 320 : ""), L("\u81EA\u52A8", "Auto"), null, {
    type: "number",
    min: 120,
    max: 1200
  });
  const palette = select(
    [
      ["cream", L("\u5976\u6CB9", "Cream")],
      ["sage", L("\u9F20\u5C3E\u8349", "Sage")],
      ["rose", L("\u73AB\u7470", "Rose")],
      ["auto", L("\u8DDF\u968F\u9875\u9762", "Page theme")]
    ],
    tone,
    (v) => tone = v
  );
  const save = () => {
    const address = embed ? widgetURL(url.value.trim()) : "";
    if (embed && !address) {
      toast(L("\u8BF7\u586B\u5199\u5916\u90E8 HTTPS \u7F51\u9875\u5730\u5740", "Enter an external HTTPS URL"));
      url.focus();
      return;
    }
    if (height.value && !height.checkValidity()) {
      toast(L("\u9AD8\u5EA6\u9700\u8981\u5728 120 \u5230 1200 \u50CF\u7D20\u4E4B\u95F4", "Choose a height between 120 and 1200 px"));
      height.focus();
      return;
    }
    const applied = onSave({
      kind,
      tone,
      ...address ? { url: address } : {},
      ...height.value ? { height: Number(height.value) } : {},
      ...caption.value ? { caption: caption.value } : {}
    });
    if (applied && dialog.isConnected) closeModal();
  };
  const dialog = modal(
    [
      modalHead(
        embed ? L("\u5D4C\u5165\u7F51\u9875", "Embed web page") : kind === "clock" ? L("\u65F6\u949F", "Clock") : L("\u8FF7\u4F60\u6708\u5386", "Mini calendar")
      ),
      div(
        "modal-body widget-form",
        embed ? [
          label(L("\u7F51\u9875\u5730\u5740", "Web address")),
          url,
          div(
            "muted",
            L(
              "\u8BFB\u8005\u70B9\u51FB\u540E\u624D\u4F1A\u8FDE\u63A5\u8BE5\u7F51\u7AD9\u3002\u90E8\u5206\u7F51\u7AD9\u9650\u5236\u5D4C\u5165\u3002",
              "Loads only on a reader\u2019s click. Some sites restrict embedding."
            )
          )
        ] : null,
        label(L("\u914D\u8272", "Palette")),
        palette,
        label(L("\u9AD8\u5EA6\uFF08\u50CF\u7D20\uFF09", "Height (px)")),
        height,
        label(L("\u8BF4\u660E", "Caption")),
        caption,
        btn(null, L("\u4FDD\u5B58", "Save"), save, "btn primary wide-btn")
      )
    ],
    { width: 390, focus: embed ? url : caption }
  );
}
const live = /* @__PURE__ */ new Map();
let timer;
function tick() {
  timer = void 0;
  const now = /* @__PURE__ */ new Date();
  for (const [root, draw] of live)
    if (root.isConnected) draw(now);
    else live.delete(root);
  if (live.size) schedule();
}
function schedule() {
  if (timer === void 0) timer = window.setTimeout(tick, 60025 - Date.now() % 6e4);
}
function watch(root, draw) {
  draw(/* @__PURE__ */ new Date());
  live.set(root, draw);
  schedule();
  requestAnimationFrame(() => {
    if (!root.isConnected) live.delete(root);
  });
}
function clock() {
  const hour = span("dial-hand hour"), minute = span("dial-hand minute"), pin = span("dial-pin");
  const dial = div(
    "widget-dial",
    Array.from(
      { length: 60 },
      (_, i) => h("i", { class: i % 5 ? "minor" : "major", style: { transform: "rotate(" + i * 6 + "deg)" } })
    ),
    hour,
    minute,
    pin
  );
  dial.role = "img";
  watch(dial, (now) => {
    const m = now.getMinutes();
    hour.style.transform = "rotate(" + (now.getHours() % 12 * 30 + m / 2) + "deg)";
    minute.style.transform = "rotate(" + m * 6 + "deg)";
    dial.setAttribute("aria-label", now.toLocaleTimeString(void 0, { hour: "2-digit", minute: "2-digit" }));
  });
  return dial;
}
function month() {
  const title = btn(
    null,
    "",
    () => {
      offset = 0;
      draw(/* @__PURE__ */ new Date());
    },
    "btn calendar-today",
    L("\u56DE\u5230\u672C\u6708", "This month")
  );
  const grid = div("mini-month-grid");
  let offset = 0;
  const draw = (now) => {
    const first = new Date(now.getFullYear(), now.getMonth() + offset, 1);
    const length = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    const start = (first.getDay() + 6) % 7;
    title.textContent = first.toLocaleString(L("zh-CN", "en-US"), { year: "numeric", month: "long" });
    grid.replaceChildren(
      ...L("\u4E00 \u4E8C \u4E09 \u56DB \u4E94 \u516D \u65E5", "M T W T F S S").split(" ").map((x) => span("weekday", x))
    );
    for (let i = 1 - start; i <= length; i++) {
      const date = span("", i > 0 ? String(i) : "");
      if (offset === 0 && i === now.getDate()) date.setAttribute("aria-current", "date");
      grid.append(date);
    }
  };
  const page = (step) => {
    offset += step;
    draw(/* @__PURE__ */ new Date());
  };
  const root = div(
    "mini-month",
    div(
      "mini-month-head",
      ib("left", L("\u4E0A\u4E2A\u6708", "Previous month"), () => page(-1), "tiny", 14),
      title,
      ib("right", L("\u4E0B\u4E2A\u6708", "Next month"), () => page(1), "tiny", 14)
    ),
    grid
  );
  watch(root, draw);
  return root;
}
function webEmbed(b) {
  const url = widgetURL(b.url);
  if (!url) return div("widget-invalid", L("\u65E0\u6548\u7684\u5916\u90E8\u7F51\u9875\u5730\u5740", "Invalid external URL"));
  const host = new URL(url).hostname;
  const box = div("widget-embed");
  const open = h(
    "a",
    {
      class: "btn small",
      href: url,
      target: "_blank",
      rel: "noopener noreferrer",
      referrerpolicy: "no-referrer"
    },
    L("\u65B0\u7A97\u53E3\u6253\u5F00", "Open separately")
  );
  const load = btn(
    "external",
    L("\u52A0\u8F7D\u7F51\u9875", "Load page"),
    () => {
      const frame = document.createElement("iframe");
      frame.setAttribute("sandbox", "allow-scripts");
      frame.setAttribute(
        "allow",
        "camera 'none'; microphone 'none'; geolocation 'none'; payment 'none'; clipboard-read 'none'; clipboard-write 'none'"
      );
      frame.setAttribute("credentialless", "");
      frame.referrerPolicy = "no-referrer";
      frame.title = b.caption || host;
      frame.src = url;
      box.replaceChildren(
        div("embed-bar", span("truncate", host), open, ib("x", L("\u5173\u95ED\u7F51\u9875", "Close page"), reset, "tiny")),
        frame
      );
    },
    "btn widget-load"
  );
  function reset() {
    box.replaceChildren(div("embed-consent", h("strong", "", host), load, open));
  }
  reset();
  return box;
}
function pageWidget(b, edit) {
  const tone = tones.includes(b.tone || "") ? b.tone : "cream";
  const body = div(
    "widget-body tone-" + tone,
    b.kind === "clock" ? clock() : b.kind === "calendar" ? month() : webEmbed(b)
  );
  if (typeof b.height === "number" && Number.isFinite(b.height))
    body.style.height = Math.max(120, Math.min(1200, b.height)) + "px";
  const controls = edit ? ib("settings", L("\u5C0F\u7EC4\u4EF6\u8BBE\u7F6E", "Widget settings"), edit, "widget-edit tiny") : null;
  return div("page-widget", body, controls, b.caption ? div("media-caption", b.caption) : null);
}
export {pageWidget, widgetSettings, widgetTypes, widgetURL}
