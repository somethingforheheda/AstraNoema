// Auto-generated from web/media.ts by ops/web-build.ts. Do not edit directly.
import {S, change, changeSinglePage, typing, title, finishUpload, checkConnection, viewOwner, editablePageTarget} from './state.js'
import {cancelUpload} from './storage.js'
import {safeURL, clamp, importedCaption} from './model.js'
import {placeUploads, uploadEntry, findUploads} from './uploads.js'
import {$, $$, h, div, span, btn, ib, item, note, line, grow, icon, input, pop, pos, modal, dismiss, closeModal, promptEdit, toast, fail, L, stop, download, pickFiles, dragResize, sizeText, focusSoon, isComposingInput} from './ui.js'
import {zoomImage, reveal, animateUI} from './motion.js'
import {setMediaPreloadPolicy, getMediaPreloadPolicy} from './media-preload.js'
import {mountMedia, watchImage, claimLiveMedia, bindMediaState, warmMediaUrl, requestVideoPreview, activateMediaPlayback, retryMedia, isMediaReleased, releaseMediaIn, sweepDetachedMedia} from './media-lifecycle.js'
const types = { image: ["\u56FE\u7247", "Image", "image/*"], video: ["\u89C6\u9891", "Video", "video/*"], audio: ["\u97F3\u9891", "Audio", "audio/*"], file: ["\u6587\u4EF6", "File", ""] };
const fileIcon = (k) => k === "file" ? "clip" : k;
const kindName = (k) => L(...types[k]);
function toMediaKind(type) {
  return type === "image" || type === "video" || type === "audio" || type === "file" ? type : "file";
}
function mediaKind(m) {
  if (!m?.url && (/image\/svg\+xml/i.test(m?.mime || m?.type || "") || /\.svg$/i.test(m?.name || ""))) return "file";
  const type = m?.mime?.split("/")[0] || m?.type?.split("/")[0];
  if (type === "video" || type === "image" || type === "audio") return type;
  const source = m?.url || m?.name || "";
  const path = source.split(/[?#]/)[0];
  if (/\.(jpe?g|png|webp|gif|bmp|avif|heic|svg)$/i.test(path)) return "image";
  if (/\.(webm|mp4|mov|m4v|ogv)$/i.test(path) || embedURL(source)) return "video";
  if (/\.(mp3|m4a|ogg|wav|aac|flac)$/i.test(path)) return "audio";
  return "file";
}
function embedURL(text) {
  if (!text || !/^https?:\/\//i.test(text)) return "";
  try {
    const u = new URL(text);
    const host = u.hostname.replace(/^www\.|^m\./, "");
    if (["youtube.com", "youtu.be", "youtube-nocookie.com"].includes(host)) {
      const id = host === "youtu.be" ? u.pathname.slice(1) : u.searchParams.get("v") || u.pathname.match(/^\/(?:embed|shorts)\/([\w-]+)/)?.[1];
      if (id && /^[\w-]{11}$/.test(id)) return "https://www.youtube-nocookie.com/embed/" + id;
    }
    if (["vimeo.com", "player.vimeo.com"].includes(host)) {
      const id = u.pathname.match(/\/(\d+)(?:\/|$)/)?.[1];
      if (id) return "https://player.vimeo.com/video/" + id;
    }
    if (["bilibili.com", "player.bilibili.com"].includes(host)) {
      const id = u.pathname.match(/\/(BV\w+)/)?.[1] || u.searchParams.get("bvid") || "";
      if (/^BV[A-Za-z0-9]+$/.test(id)) return "https://player.bilibili.com/player.html?bvid=" + id + "&autoplay=0";
    }
  } catch {
  }
  return "";
}
function urlMedia(text, kind) {
  const url = safeURL(text);
  if (!url) throw Error(L("\u8BF7\u8F93\u5165\u6709\u6548\u7684\u7F51\u5740", "Enter a valid URL"));
  const u = new URL(url);
  if (kind !== "file" && u.protocol !== "https:") throw Error(L("\u5D4C\u5165\u5A92\u4F53\u8BF7\u4F7F\u7528 HTTPS \u94FE\u63A5", "Use an HTTPS media link"));
  let name = u.hostname;
  try {
    name = decodeURIComponent(u.pathname.split("/").filter(Boolean).at(-1) || name);
  } catch {
  }
  const media = { url, name, mime: kind === "file" ? "application/octet-stream" : kind + "/*" };
  if (kind === "file") {
    const detected = mediaKind(media);
    if (detected !== "file") media.mime = detected + "/*";
  }
  return media;
}
function linkMedia(text, kind) {
  return urlMedia(text, kind);
}
async function sendFiles(files, callback) {
  if (!files?.length || !S.store) return;
  const abort = new AbortController();
  const progress = h("progress", { max: 1, value: 0 }), text = span("truncate", ""), pct = span("meta", "");
  const info = div("upload-progress", div("row", icon("upload", 16), text, grow(), pct, ib("x", L("\u53D6\u6D88\u4E0A\u4F20", "Cancel upload"), () => cancelUpload(abort), "tiny", 14)), progress);
  const holder = $(".upload-stack") || div("upload-stack");
  if (!holder.isConnected) document.body.append(holder);
  holder.append(info);
  S.uploads = (S.uploads || 0) + 1;
  const result = [];
  try {
    for (const file of files) {
      if (abort.signal.aborted) break;
      text.textContent = (files.length > 1 ? result.length + 1 + "/" + files.length + " \xB7 " : "") + file.name;
      progress.value = 0;
      pct.textContent = sizeText(file.size);
      const saved = await S.store.upload(file, (n) => {
        progress.value = n;
        pct.textContent = Math.round(n * 100) + "%";
      }, abort.signal);
      if (abort.signal.aborted) break;
      result.push(saved);
    }
  } catch (e) {
    if (!abort.signal.aborted) fail(e);
  } finally {
    info.remove();
    if (!holder.childElementCount) holder.remove();
    S.uploads--;
  }
  if (result.length) callback(result);
}
const uploadsDisabled = () => S.store?.config.team && !S.store.config.upload;
const uploadNotice = () => L("\u6B64\u9875\u9762\u672A\u5F00\u653E\u9644\u4EF6\u4E0A\u4F20", "File uploads are disabled on this page.");
function mediaPicker(target, kind, callback, opts = {}) {
  const r = pos(target);
  const receive = (files) => {
    if (kind === "image" && !opts.onFiles && files.some((file) => mediaKind(file) === "file"))
      return toast(L("\u8BF7\u9009\u62E9 PNG\u3001JPEG \u6216 WebP \u7B49\u4F4D\u56FE\u3002", "Choose a raster image such as PNG, JPEG or WebP."));
    return opts.onFiles ? opts.onFiles(files) : sendFiles(files, callback);
  };
  const disabled = uploadsDisabled();
  let tab = disabled ? "url" : opts.tab || "upload";
  function show() {
    const tabItems = [["upload", L("\u4E0A\u4F20", "Upload")], ["url", L("\u5D4C\u5165\u94FE\u63A5", "Embed link")]];
    const switcher = div(
      "tabs",
      ...tabItems.filter(([key]) => !disabled || key !== "upload").map(([key, name]) => btn(null, name, () => {
        tab = key;
        show();
      }, "tab-btn " + (tab === key ? "selected" : "")))
    );
    const body = div("media-picker-body");
    if (disabled) body.append(note(uploadNotice()));
    let focus;
    if (tab === "upload") {
      const choose = btn(null, opts.multiple ? L("\u9009\u62E9\u6587\u4EF6", "Choose files") : L("\u9009\u62E9", "Choose ") + kindName(kind), async () => {
        const files = await pickFiles(types[kind][2], opts.multiple);
        if (!files.length) return;
        dismiss();
        await receive(files);
      }, "btn primary wide-btn");
      const hint = note(L("\u6216\u5C06\u6587\u4EF6\u62D6\u5230\u8FD9\u91CC", "Or drag a file here") + (S.store?.config.maxFile ? " \xB7 " + sizeText(S.store.config.maxFile) : S.store?.private ? L("\u3002\u5927\u6587\u4EF6\u4E2D\u65AD\u540E\uFF0C\u91CD\u9009\u540C\u4E00\u6587\u4EF6\u53EF\u7EED\u4F20\u3002", ". Re-select an interrupted large file to resume.") : ""));
      body.append(choose, hint);
      body.ondragover = (e) => {
        stop(e);
        body.classList.add("drop-over");
      };
      body.ondragleave = () => body.classList.remove("drop-over");
      body.ondrop = (e) => {
        stop(e);
        dismiss();
        if (e.dataTransfer) receive([...e.dataTransfer.files].slice(0, opts.multiple ? void 0 : 1));
      };
    } else {
      const save = () => {
        try {
          const media = urlMedia(field.value, kind);
          dismiss();
          callback([media]);
        } catch (e) {
          fail(e);
        }
      };
      const field = input("", L("\u7C98\u8D34\u94FE\u63A5\u2026", "Paste a link\u2026"), null, { onkeydown: (e) => {
        if (e.key === "Enter") {
          stop(e);
          save();
        }
      } });
      focus = field;
      body.append(field, btn(null, L("\u5D4C\u5165", "Embed ") + kindName(kind), save, "btn primary wide-btn"));
      if (kind === "video") body.append(note(L("\u652F\u6301\u89C6\u9891\u76F4\u94FE\u3001\u54D4\u54E9\u54D4\u54E9\u3001YouTube \u548C Vimeo\u3002", "Use a direct video URL, Bilibili, YouTube or Vimeo.")));
    }
    pop(r, [switcher, body, opts.footer], { width: 410, focus, align: opts.align || "center" });
  }
  show();
}
async function saveMedia(m) {
  if (m.url) {
    const url = safeURL(m.url);
    if (url) window.open(url, "_blank", "noopener,noreferrer");
  } else if (m.asset && S.store) {
    const store = S.store, key = m.asset, name = m.name || "attachment";
    const current = viewOwner(), access = S.team?.access;
    const valid = () => current() && S.team?.access === access && m.asset === key && !m.url;
    if (store.private && mediaKind(m) === "file" && S.team?.cachedFile) {
      const cached = await S.team.cachedFile(key);
      if (!valid()) return;
      if (cached) {
        download(cached.blob, name, cached.signal);
        return;
      }
    }
    const url = await store.url(m);
    if (valid() && url) download(url, name);
  }
}
const ASSET_ID_PATTERN = /^[a-z0-9]{10,80}$/i;
const SAFE_DATA_IMAGE_PATTERN = /^data:image\/(?:png|jpeg|webp|gif|avif);base64,[A-Za-z0-9+/=]+$/i;
function syncPosterURL(poster) {
  if (typeof poster !== "string") return "";
  const raw = poster.trim();
  if (!raw) return "";
  if (/^\/(?!\/)[^\s\\]+$/.test(raw)) return raw;
  if (SAFE_DATA_IMAGE_PATTERN.test(raw)) return raw;
  if (/^https?:\/\//i.test(raw)) return safeURL(raw);
  return "";
}
async function resolvePosterURL(poster) {
  const direct = syncPosterURL(poster);
  if (direct) return direct;
  if (typeof poster !== "string") return "";
  const raw = poster.trim();
  if (ASSET_ID_PATTERN.test(raw)) {
    try {
      return await S.store?.url({ asset: raw }) || "";
    } catch {
      return "";
    }
  }
  return "";
}
function makeMediaThumb(kind, alt, name) {
  const el = div(
    "media-object thumbnail media-" + kind + "-thumb",
    icon(kind, 24),
    name ? span("media-thumb-label truncate", name) : null
  );
  el.setAttribute("role", "img");
  el.setAttribute("aria-label", alt || kindName(kind));
  return el;
}
function makeMediaStage(el, kind, m) {
  const isVideo = kind === "video";
  const label = (isVideo ? L("\u64AD\u653E\u89C6\u9891", "Play video") : L("\u64AD\u653E\u97F3\u9891", "Play audio")) + (m.name ? " " + m.name : "");
  const trigger = h("button", {
    type: "button",
    class: isVideo ? "media-play-trigger" : "media-audio-trigger",
    "aria-label": label,
    onpointerdown: () => {
      warmMediaUrl(el);
    },
    onclick: (e) => {
      e.stopPropagation();
      activateMediaPlayback(el);
    }
  }, isVideo ? [div("media-play-badge", icon("play", 22)), m.name ? span("media-play-name truncate", m.name) : null] : [icon("play", 16), span("truncate", m.name || L("\u64AD\u653E\u97F3\u9891", "Play audio"))]);
  bindMediaState(el, (state, node, activated) => {
    trigger.hidden = state === "ready" || state === "playing" || state === "error" || state === "released" || activated || node.readyState >= 1 || !node.paused || !isVideo && Boolean(node.getAttribute("src"));
  });
  return div(isVideo ? "media-stage" : "media-stage media-stage-audio", el, trigger);
}
const pendingPreviews = /* @__PURE__ */ new Map();
let retryTimer, retryDelay = 1e3, reconnectListening = false;
function syncReconnectListener() {
  if (typeof document === "undefined" || typeof document.addEventListener !== "function") return;
  if (pendingPreviews.size && !reconnectListening) {
    reconnectListening = true;
    document.addEventListener("ink:reconnected", resumePreviews);
  } else if (!pendingPreviews.size && reconnectListening) {
    reconnectListening = false;
    document.removeEventListener("ink:reconnected", resumePreviews);
  }
}
function resumePreviews() {
  clearTimeout(retryTimer);
  retryTimer = void 0;
  retryDelay = 1e3;
  const jobs2 = [...pendingPreviews.values()];
  pendingPreviews.clear();
  syncReconnectListener();
  for (const job of jobs2) job.retry();
}
function schedulePreviews() {
  syncReconnectListener();
  if (retryTimer || !pendingPreviews.size) return;
  retryTimer = setTimeout(async () => {
    for (const item2 of pendingPreviews.keys()) if (!item2.isConnected) pendingPreviews.delete(item2);
    if (!pendingPreviews.size) {
      retryTimer = void 0;
      retryDelay = 1e3;
      syncReconnectListener();
      return;
    }
    if (await checkConnection()) {
      resumePreviews();
    } else {
      for (const { label } of pendingPreviews.values()) label.textContent = L("\u8FDE\u63A5\u5DF2\u65AD\u5F00\uFF0C\u7B49\u5F85\u91CD\u8FDE", "Waiting for the private connection");
      retryTimer = void 0;
      retryDelay = Math.min(12e3, retryDelay * 2);
      schedulePreviews();
    }
  }, retryDelay);
}
function previewNode(m, kind = mediaKind(m), options = {}) {
  const alt = options.alt || m.name || "";
  const external = kind === "video" && embedURL(m.url);
  if (external && !options.thumb) {
    if (S.team) {
      const host = new URL(external).hostname;
      const site = host === "www.youtube-nocookie.com" ? "YouTube" : host === "player.vimeo.com" ? "Vimeo" : L("\u54D4\u54E9\u54D4\u54E9", "Bilibili");
      return h(
        "a",
        { class: "bookmark video-link", href: safeURL(m.url), title: m.name, target: "_blank", rel: "noopener noreferrer", referrerpolicy: "no-referrer" },
        icon("video", 21),
        div(
          "grow",
          div("truncate bookmark-title", L("\u5728 " + site + " \u89C2\u770B", "Watch on " + site)),
          m.name && div("truncate muted", m.name)
        ),
        icon("external", 16)
      );
    }
    return h("iframe", { class: "video-embed", loading: "lazy", src: external, title: alt, allow: "fullscreen; picture-in-picture; encrypted-media", allowfullscreen: "", referrerpolicy: "no-referrer", sandbox: "allow-scripts allow-same-origin allow-presentation" });
  }
  if (kind === "file" || external) return btn(fileIcon(kind), m.name || L("\u9644\u4EF6", "Attachment"), () => saveMedia(m).catch(fail), "file-preview");
  if (options.thumb && (kind === "video" || kind === "audio")) {
    const fallback = () => makeMediaThumb(kind, alt, m.name);
    if (kind === "video" && m.poster) {
      const direct = syncPosterURL(m.poster);
      if (direct || ASSET_ID_PATTERN.test(m.poster.trim())) {
        const img = h("img", { alt: alt || L("\u89C6\u9891\u5C01\u9762", "Video poster"), draggable: false, loading: options.eager ? "eager" : "lazy", decoding: "async", referrerpolicy: "no-referrer" });
        img.className = "media-object thumbnail";
        const swap = () => {
          if (img.parentNode) img.replaceWith(fallback());
        };
        img.addEventListener("error", swap, { once: true });
        if (direct) img.src = direct;
        else void resolvePosterURL(m.poster).then((url) => {
          if (!url) swap();
          else if (img.isConnected || img.parentNode) img.src = url;
        });
        return img;
      }
    }
    return fallback();
  }
  const mediaProps = { controls: true, preload: "none", playsinline: "", "aria-label": alt };
  const node = kind === "image" ? h("img", { alt, draggable: false, loading: options.eager ? "eager" : "lazy", decoding: "async", referrerpolicy: "no-referrer" }) : kind === "video" ? h("video", mediaProps) : h("audio", mediaProps);
  node.className = "media-object " + (options.thumb ? "thumbnail" : "");
  if (!options.thumb && ["image", "video"].includes(kind) && m.ratio !== void 0 && Number.isFinite(m.ratio) && m.ratio > 0) node.style.aspectRatio = "auto " + m.ratio;
  let attempts = 0, card = null;
  const loadImage = async () => {
    try {
      const url = await S.store?.url(m);
      if (!url) {
        unavailable();
        return;
      }
      node.src = url;
      if (m.asset && !m.url && S.store?.private && node instanceof HTMLImageElement) watchImage(node);
    } catch {
      unavailable();
    }
  };
  const retry = () => {
    if (!card) return;
    pendingPreviews.delete(card);
    syncReconnectListener();
    if (!card.isConnected) return;
    card.replaceWith(node);
    card = null;
    if (kind === "image") void loadImage();
    else if (node instanceof HTMLMediaElement) retryMedia(node);
  };
  function unavailable() {
    if (card || !node.parentNode) return;
    if (kind !== "image" && node instanceof HTMLMediaElement && isMediaReleased(node)) return;
    const auto = S.store?.private && m.asset && !m.url && attempts++ < 3;
    const label = span("", auto ? L("\u6B63\u5728\u91CD\u8BD5\u52A0\u8F7D", "Retrying preview") : L("\u9884\u89C8\u52A0\u8F7D\u5931\u8D25", "Preview unavailable"));
    const manual = () => {
      attempts = 0;
      retry();
    };
    const replacement = options.thumb ? btn(fileIcon(kind), "", manual, "tiny", L("\u91CD\u65B0\u52A0\u8F7D", "Retry")) : div(
      "media-error",
      icon("alert", 18),
      label,
      btn("refresh", L("\u91CD\u8BD5", "Retry"), manual, "btn border small"),
      btn("download", L("\u6253\u5F00\u539F\u6587\u4EF6", "Open original"), () => saveMedia(m).catch(fail), "btn border small")
    );
    card = replacement;
    node.replaceWith(card);
    if (auto) {
      pendingPreviews.set(card, { retry, label });
      schedulePreviews();
    }
  }
  if (kind === "image") {
    node.addEventListener("error", () => {
      if (node.hasAttribute("src")) unavailable();
    });
    node.addEventListener("load", () => {
      attempts = 0;
    });
    void loadImage();
    return node;
  }
  const mediaEl = node;
  const poster = kind === "video" && typeof m.poster === "string" ? m.poster.trim() : "";
  mountMedia(mediaEl, m, kind, {
    showPoster: poster ? () => {
      const direct = syncPosterURL(poster);
      if (direct) mediaEl.setAttribute("poster", direct);
      else if (ASSET_ID_PATTERN.test(poster)) {
        void resolvePosterURL(poster).then((url) => {
          if (url && !isMediaReleased(mediaEl)) mediaEl.setAttribute("poster", url);
        });
      }
    } : void 0,
    eager: Boolean(options.eager),
    scopeKey: options.scopeKey,
    slotKey: options.slotKey,
    isErrorCardActive: () => Boolean(card && card.isConnected),
    onUnavailable: unavailable,
    onResetAttempts: () => {
      attempts = 0;
    }
  });
  return mediaEl;
}
function lightbox(media, index = 0, kind, origin = null) {
  const items = Array.isArray(media) ? media : [media];
  const m = items[index], type = kind || mediaKind(m);
  const content = previewNode(m, type, { eager: true, scopeKey: "lightbox" });
  let zoom = 1, rotation = 0, dx = 0, dy = 0;
  const scale = span("zoom-display", "100%");
  const draw = () => {
    const rotated = rotation % 180 !== 0;
    const maxX = (rotated ? content.offsetHeight : content.offsetWidth) * Math.max(0, zoom - 1) / 2;
    const maxY = (rotated ? content.offsetWidth : content.offsetHeight) * Math.max(0, zoom - 1) / 2;
    dx = clamp(dx, -maxX, maxX);
    dy = clamp(dy, -maxY, maxY);
    content.style.transform = "translate(" + dx + "px," + dy + "px) rotate(" + rotation + "deg) scale(" + zoom + ")";
    scale.textContent = Math.round(zoom * 100) + "%";
  };
  const zoomBy = (n) => {
    zoom = clamp(zoom + n, 0.25, 6);
    if (zoom <= 1) {
      dx = dy = 0;
    }
    draw();
  };
  const navigate = (n) => lightbox(items, (index + n + items.length) % items.length);
  const imageTools = type === "image" ? [ib("minus", L("\u7F29\u5C0F", "Zoom out"), () => zoomBy(-0.25)), btn(null, scale, () => {
    zoom = 1;
    dx = dy = 0;
    rotation = 0;
    draw();
  }, "btn small"), ib("plus", L("\u653E\u5927", "Zoom in"), () => zoomBy(0.25)), ib("refresh", L("\u65CB\u8F6C", "Rotate"), () => {
    rotation += 90;
    draw();
  })] : null;
  if (type === "image") {
    content.ondblclick = () => zoomBy(zoom > 1 ? 1 - zoom : 1);
    content.onwheel = (e) => {
      stop(e);
      zoomBy(e.deltaY < 0 ? 0.15 : -0.15);
    };
    const endPan = () => {
      content.onpointermove = null;
      content.onpointerup = null;
      content.onpointercancel = null;
      content.onlostpointercapture = null;
    };
    content.onpointerdown = (e) => {
      if (e.button !== 0) return;
      content.setPointerCapture?.(e.pointerId);
      if (zoom <= 1) return;
      const x = e.clientX - dx, y = e.clientY - dy;
      content.onpointermove = (ev) => {
        dx = ev.clientX - x;
        dy = ev.clientY - y;
        draw();
      };
      content.onpointerup = endPan;
      content.onpointercancel = endPan;
      content.onlostpointercapture = endPan;
    };
  }
  const onKey = (e) => {
    if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
    if (type === "image") {
      if (["+", "=", "-"].includes(e.key)) {
        stop(e);
        zoomBy(e.key === "-" ? -0.25 : 0.25);
        return;
      }
      if (e.key === "0") {
        stop(e);
        zoom = 1;
        dx = dy = 0;
        rotation = 0;
        draw();
        return;
      }
      if (e.key === "r" || e.key === "R") {
        stop(e);
        rotation += 90;
        draw();
        return;
      }
    }
    if (items.length > 1 && ["ArrowLeft", "ArrowRight"].includes(e.key)) {
      stop(e);
      navigate(e.key === "ArrowLeft" ? -1 : 1);
    }
  };
  const stage = div("lightbox-stage", content);
  stage.onclick = (e) => {
    if (e.target === stage) closeModal();
  };
  const counter = items.length > 1 ? span("meta", `${index + 1} / ${items.length}`) : null;
  const box = modal([
    div(
      "lightbox-bar",
      span("truncate", m.name),
      counter,
      grow(),
      imageTools,
      ib(m.url ? "external" : "download", L("\u6253\u5F00\u539F\u6587\u4EF6", "Open original"), () => saveMedia(m).catch(fail)),
      ib("x", L("\u5173\u95ED", "Close"), closeModal)
    ),
    stage,
    items.length > 1 ? [ib("left", L("\u4E0A\u4E00\u4E2A", "Previous"), () => navigate(-1), "prev"), ib("right", L("\u4E0B\u4E00\u4E2A", "Next"), () => navigate(1), "next")] : null
  ], { cls: "lightbox", width: innerWidth, focus: false, title: m.name, close: () => {
    document.removeEventListener("keydown", onKey);
    releaseMediaIn(stage);
  } });
  document.addEventListener("keydown", onKey);
  if (type === "video" && content instanceof HTMLMediaElement) requestVideoPreview(content);
  if (type === "image" && content instanceof HTMLImageElement) zoomImage(box, content, origin);
}
function fileList(media, changeList) {
  const files = media || [];
  return div("file-list", files.map((m, i) => {
    const kind = mediaKind(m);
    return div(
      "file-row",
      btn(null, [kind === "image" ? previewNode(m, kind, { thumb: true }) : icon(fileIcon(kind), 18), span("truncate", m.name)], (_e, t) => lightbox(files, i, kind, $("img", t)), "file-name"),
      grow(),
      ib(m.url ? "external" : "download", L("\u4E0B\u8F7D", "Download"), () => saveMedia(m).catch(fail), "tiny", 16),
      changeList ? ib("x", L("\u79FB\u9664", "Remove"), () => changeList(files.filter((_, j) => i !== j), i), "tiny", 16) : null
    );
  }));
}
function pickBlockMedia(target, p, b) {
  const locate = () => {
    const page = S.doc?.pages[p.id], slot = page?.blocks.find((x) => x.id === b.id);
    if (page && slot && !page.locked && slot.type === b.type) return { page, slot };
  };
  mediaPicker(target, toMediaKind(b.type), ([file]) => {
    const match = locate();
    if (!match) return;
    const { page, slot } = match;
    change(title(page), () => {
      delete slot.upload;
      slot.media = file;
      if (slot.type !== "file" && mediaKind(file) !== "file") slot.type = mediaKind(file);
    }, true, page, "", "page");
  }, { onFiles: (files) => {
    const match = locate();
    if (match) insertMedia(match.page, match.page.blocks.indexOf(match.slot), files, { target: b.id });
  } });
}
function editBlockLabel(p, b, key, heading) {
  const current = editablePageTarget(p);
  const source = (block) => block.type === "bookmark" ? block.url : block.media?.asset || block.media?.url;
  const id = b.id, type = b.type, original = b[key] || "", media = source(b);
  promptEdit(heading, original, (input2) => {
    const page = current(), target = page?.blocks.find((x) => x.id === id);
    const next = key === "href" ? safeURL(input2) : input2;
    if (key === "href" && input2.trim() && !next) {
      toast(L("\u8BF7\u586B\u5199\u6709\u6548\u7684\u7F51\u9875\u94FE\u63A5\uFF0C\u6216\u7559\u7A7A\u79FB\u9664\u94FE\u63A5", "Enter a valid web address or leave it empty to remove the link."));
      return false;
    }
    if (!page || !target || target.type !== type || source(target) !== media || (target[key] || "") !== original && target[key] !== next) {
      toast(L("\u533A\u5757\u6216\u6743\u9650\u5DF2\u53D8\u5316\uFF0C\u672A\u4FDD\u5B58\u3002\u8F93\u5165\u5185\u5BB9\u4ECD\u5728\u6B64\u5904\u3002", "The block or access changed. Your draft is still here."));
      return false;
    }
    if ((target[key] || "") === next) return true;
    let applied = false;
    change(title(page), () => {
      target[key] = next;
      applied = true;
    }, true, page, "", "page");
    return applied;
  });
}
function mediaBlock(p, b, locked = false) {
  const m = b.media, kind = m?.asset && mediaKind(m) === "file" ? "file" : toMediaKind(b.type);
  if (b.upload) return uploadSlot(p, b, locked, b.upload);
  const replace = (target) => pickBlockMedia(target, p, b);
  if (!m) return btn(fileIcon(kind), L("\u6DFB\u52A0", "Add ") + kindName(kind), (_e, t) => !locked && replace(t), "upload-btn");
  const view = div("media-wrap align-" + (b.align || "center"));
  const figure = h("figure", { class: "media-figure media-" + kind, style: { width: clamp(Number(b.width) || 100, 12, 100) + "%" } });
  const following = p.blocks[p.blocks.indexOf(b) + 1];
  const generated = p.notionLayout && importedCaption(b, following);
  const syncCaption = () => {
    if (!isComposingInput(caption) && caption.innerText !== b.caption) typing(p, b.id + "caption", () => b.caption = caption.innerText);
  };
  let caption = h("figcaption", {
    contenteditable: locked ? "false" : "plaintext-only",
    "data-placeholder": L("\u6DFB\u52A0\u8BF4\u660E\u2026", "Write a caption\u2026"),
    hidden: !b.caption || !!generated,
    oninput: syncCaption,
    oncompositionend: syncCaption,
    onkeydown: (e) => {
      if (!e.isComposing && e.key === "Enter" && !e.shiftKey) {
        stop(e);
        caption.blur();
      }
    },
    onblur: () => {
      caption.hidden = !caption.innerText;
    }
  }, generated ? "" : b.caption || "");
  const setLayout = (patch) => {
    if (locked || !view.isConnected || p.locked || p.id !== (S.peekId || S.pageId) || S.team && !S.team.canEdit(p) || !p.blocks.includes(b) || b.media !== m) return false;
    let applied = false;
    changeSinglePage(p, () => {
      Object.assign(b, patch);
      applied = true;
    });
    if (!applied || S.doc?.pages[p.id] !== p) return false;
    if ("align" in patch) view.className = "media-wrap align-" + patch.align;
    else figure.style.width = patch.width + "%";
    if (p.db) S.recordBodyChanged?.(p, true);
    return true;
  };
  const menu = (target) => {
    pop(target, [
      !locked && ["image", "video"].includes(kind) ? [div("choices", ...["Left", "Center", "Right"].map((x, i) => btn("align" + x, [L("\u9760\u5DE6", "Left"), L("\u5C45\u4E2D", "Center"), L("\u9760\u53F3", "Right")][i], () => {
        dismiss();
        const align = x.toLowerCase();
        if ((b.align || "center") !== align) setLayout({ align });
      }, "btn " + ((b.align || "center") === x.toLowerCase() ? "active" : "")))), line()] : null,
      item("maximize", L("\u67E5\u770B\u539F\u4EF6", "View original"), () => lightbox(m, 0, kind, $("img", figure))),
      item(m.url ? "external" : "download", m.url ? L("\u6253\u5F00\u94FE\u63A5", "Open link") : L("\u4E0B\u8F7D", "Download"), () => saveMedia(m).catch(fail)),
      !locked ? [
        item("refresh", L("\u66FF\u6362", "Replace"), () => replace(pos(figure))),
        item("text", L("\u6DFB\u52A0\u8BF4\u660E", "Caption"), () => {
          if (generated === "paragraph" || following?.mediaCaption) return S.focusBlock?.(p, following, "end");
          caption.hidden = false;
          focusSoon(caption);
        }),
        kind === "image" ? item("link", L("\u6DFB\u52A0\u94FE\u63A5", "Add link"), () => editBlockLabel(p, b, "href", L("\u56FE\u7247\u94FE\u63A5", "Image link"))) : null,
        kind === "image" ? item("pen", L("\u66FF\u4EE3\u6587\u5B57", "Alt text"), () => editBlockLabel(p, b, "alt", L("\u66FF\u4EE3\u6587\u5B57", "Alt text"))) : null,
        line(),
        item("trash", L("\u5220\u9664", "Delete"), () => S.removeBlock?.(p, b), null, "danger")
      ] : null
    ], { align: "right", width: 225 });
  };
  if (kind === "file") {
    figure.append(btn("clip", [span("truncate", m.name), span("meta", m.size ? sizeText(m.size) : "")], () => saveMedia(m).catch(fail), "upload-btn file-link"));
  } else {
    const altText = b.alt || b.caption;
    const slotKey = kind === "video" || kind === "audio" ? p.id + "\0" + b.id + "\0" + kind + "\0" + String(m.asset || m.url || "") : "";
    const live = slotKey ? claimLiveMedia(slotKey, p.id) : null;
    const obj = live || previewNode(m, kind, { alt: altText, scopeKey: p.id + ":" + b.id, slotKey });
    if (live) {
      live.setAttribute("aria-label", altText || m.name || "");
      if (kind === "video" && m.ratio !== void 0 && Number.isFinite(m.ratio) && m.ratio > 0) live.style.aspectRatio = "auto " + m.ratio;
    }
    if (kind === "image") obj.onclick = (e) => {
      e.stopPropagation();
      if (safeURL(b.href)) window.open(safeURL(b.href), "_blank", "noopener,noreferrer");
      else lightbox(m, 0, kind, obj);
    };
    if ((kind === "video" || kind === "audio") && obj instanceof HTMLMediaElement) figure.append(makeMediaStage(obj, kind, m));
    else figure.append(obj);
    if (!locked && kind !== "audio") for (const side of [-1, 1]) {
      const handle = div("media-handle " + (side === 1 ? "right" : "left"));
      handle.onpointerdown = (e) => {
        if (e.button !== 0 || !e.isPrimary) return;
        const w = pos(figure).width, container = pos(view).width;
        if (!container) return;
        const current = editablePageTarget(p);
        const reset = () => {
          figure.style.width = clamp(Number(b.width) || 100, 12, 100) + "%";
        };
        const initial = b.width || 100;
        let next = initial;
        dragResize(e, (dx) => {
          next = dx === 0 ? initial : clamp(Math.round((w + dx * side * ((b.align || "center") === "center" ? 2 : 1)) * 100 / container), Math.min(100, 12e3 / container), 100);
          figure.style.width = next + "%";
        }, () => {
          if (next === initial || !figure.isConnected || current() !== p || !p.blocks.includes(b) || b.media !== m || (b.width || 100) !== initial) return reset();
          if (!setLayout({ width: next })) reset();
        }, reset);
      };
      handle.ondblclick = () => {
        if ((b.width || 100) !== 100) setLayout({ width: 100 });
      };
      figure.append(handle);
    }
  }
  const actions = div(
    "media-tools",
    kind !== "file" ? ib("maximize", L("\u67E5\u770B", "View"), () => lightbox(m, 0, kind, $("img", figure)), "", 16) : null,
    ib(m.url ? "external" : "download", L("\u6253\u5F00\u539F\u6587\u4EF6", "Open original"), () => saveMedia(m).catch(fail), "", 16),
    ib("more", L("\u66F4\u591A", "More"), (_e, t) => menu(t), "", 16)
  );
  figure.append(actions, caption);
  view.append(figure);
  return view;
}
const jobs = /* @__PURE__ */ new Map();
function releaseJob(job, completed = false) {
  jobs.delete(job.marker.id);
  if (!completed) job.controller.abort();
  if (!completed) job.dock?.remove();
  if (job.url) URL.revokeObjectURL(job.url);
}
function reconcileUploads() {
  sweepDetachedMedia();
  for (const card of pendingPreviews.keys()) if (!card.isConnected) pendingPreviews.delete(card);
  syncReconnectListener();
  if (!jobs.size) return;
  const live = new Set(findUploads(S.doc).map(({ b }) => b.upload?.id));
  for (const [id, job] of jobs) if (!live.has(id)) releaseJob(job);
  queueMicrotask(() => {
    for (const job of jobs.values()) if (job.dock) paintUpload(job);
  });
}
function jobNodes(id) {
  return $$(".upload-slot").filter((el) => el.dataset.transfer === id);
}
function paintUpload(job) {
  const waiting = job.phase === "queued";
  const finalizing = job.progress >= 1;
  const phase = waiting ? L("\u7B49\u5F85\u4E0A\u4F20", "Queued") : finalizing ? L("\u6B63\u5728\u4FDD\u5B58\u2026", "Saving\u2026") : S.store?.private ? L("\u6B63\u5728\u4E0A\u4F20", "Uploading") : L("\u6B63\u5728\u4FDD\u5B58", "Saving");
  const percent = Math.min(99, Math.floor(job.progress * 100)) + "%";
  const nodes = jobNodes(job.marker.id);
  const visible = nodes.some((el) => {
    const rect = pos(el), frame = pos(el.closest(".scroller") || document.documentElement);
    return rect.bottom > frame.top && rect.top < frame.bottom;
  });
  if (job.dock) {
    job.dock.hidden = visible;
    nodes.push(job.dock);
  }
  for (const el of nodes) {
    const progress = $("progress", el);
    if (!progress) continue;
    progress.value = job.progress;
    const stateEl = $(".transfer-state", el);
    if (stateEl) stateEl.textContent = phase;
    const pctEl = $(".transfer-pct", el);
    if (pctEl) pctEl.textContent = waiting || finalizing ? "" : percent;
  }
}
function refreshSlot(p, b, id) {
  for (const slot of jobNodes(id)) {
    const el = slot.closest(".block");
    if (el?.dataset.bid !== b.id || el.closest("[data-doc]")?.dataset.doc !== p.id) continue;
    el.classList.remove("b-video", "b-image", "b-audio", "b-file");
    el.classList.add("b-" + b.type);
    const next = mediaBlock(p, b, p.locked);
    el.classList.toggle("uploading", !!b.upload);
    slot.replaceWith(next);
    const media = next.querySelector("video,img,audio");
    if (!media) reveal(next, 0, 4);
    else media.addEventListener(media.tagName === "IMG" ? "load" : "loadedmetadata", () => reveal(media, 0, 3, 270), { once: true });
  }
}
function cancelSlot(p, b) {
  if (p.locked || !b.upload) return;
  const id = b.upload.id;
  const job = jobs.get(id);
  if (job && p.blocks.includes(b)) cancelUpload(job.controller);
  if (!b.media) {
    const at = p.blocks.indexOf(b);
    if (at < 0) return;
    if (p.blocks.length === 1 || b.columns || p.blocks[at + 1]?.type !== "text") return S.removeBlock?.(p, b);
    change(title(p), () => p.blocks.splice(at, 1), false, p, "", "page");
    for (const node of jobNodes(id)) {
      const row = node.closest(".block");
      if (row?.dataset.bid === b.id && row.closest("[data-doc]")?.dataset.doc === p.id) row.remove();
    }
  } else {
    change(title(p), () => delete b.upload, false, p, "", "page");
    refreshSlot(p, b, id);
  }
  reconcileUploads();
}
function uploadSlot(p, b, locked, { id, name, size }) {
  const job = jobs.get(id);
  const kind = job?.kind || b.type;
  const visual = kind === "video" || kind === "image";
  const failed = !job || job.phase === "failed";
  const shell = h("div", { class: "upload-slot align-" + (b.align || "center"), "data-transfer": id });
  const card = h("div", {
    class: "upload-card" + (visual ? " visual" : "") + (failed ? " failed" : ""),
    style: { width: clamp(Number(b.width) || 100, 12, 100) + "%" },
    "aria-busy": String(!failed)
  });
  if (visual) {
    card.style.aspectRatio = String(job?.ratio || 16 / 9);
    card.append(icon(kind, 36));
    if (job?.url) {
      const onReady = (preview, ratio) => {
        if (!Number.isFinite(ratio) || ratio <= 0 || !card.isConnected) return;
        const focused = document.activeElement;
        const writing = focused && focused.matches(".rich") && card.closest("[data-doc]") === focused.closest("[data-doc]") && !!(card.compareDocumentPosition(focused) & Node.DOCUMENT_POSITION_FOLLOWING);
        const y = writing ? pos(focused).top : 0;
        job.ratio = ratio;
        card.style.aspectRatio = String(ratio);
        if (writing && focused) {
          const scroll = focused.closest(".scroller");
          if (scroll) scroll.scrollTop += pos(focused).top - y;
        }
        preview.classList.add("ready");
      };
      if (kind === "video") {
        const preview = h("video", { preload: "metadata", muted: true, playsinline: "" });
        preview.className = "upload-preview";
        preview.draggable = false;
        preview.setAttribute("aria-hidden", "true");
        preview.addEventListener("loadedmetadata", () => onReady(preview, preview.videoWidth / preview.videoHeight), { once: true });
        preview.src = job.url;
        card.append(preview);
      } else {
        const preview = h("img", { alt: "" });
        preview.className = "upload-preview";
        preview.draggable = false;
        preview.setAttribute("aria-hidden", "true");
        preview.addEventListener("load", () => onReady(preview, preview.naturalWidth / preview.naturalHeight), { once: true });
        preview.src = job.url;
        card.append(preview);
      }
    }
  }
  const cancel = locked ? null : ib("x", failed ? L("\u79FB\u9664\u5360\u4F4D", "Remove placeholder") : L("\u53D6\u6D88\u4E0A\u4F20", "Cancel upload"), () => cancelSlot(p, b), "tiny", 16);
  const details = div("upload-details", div("row", icon(fileIcon(kind), 17), span("truncate grow", name), span("upload-size", sizeText(size)), cancel));
  if (failed) {
    const retry = () => {
      if (job) runUpload(job);
      else pickBlockMedia(card, p, b);
    };
    details.append(div(
      "row",
      span("grow upload-reason", job?.error || L("\u4E0A\u4F20\u4E2D\u65AD\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9\u539F\u6587\u4EF6", "Interrupted. Select the original file to resume.")),
      !locked ? btn("refresh", job ? L("\u91CD\u8BD5", "Retry") : L("\u91CD\u65B0\u9009\u62E9", "Select file"), retry, "btn small border") : null
    ));
  } else {
    details.append(div("row", span("transfer-state"), h("progress", { max: 1, value: job.progress, "aria-label": name }), span("transfer-pct")));
    queueMicrotask(() => {
      if (shell.isConnected) paintUpload(job);
    });
  }
  card.append(details);
  details.addEventListener("mousedown", (e) => {
    if (e.target instanceof Element && e.target.closest("button")) e.preventDefault();
  });
  shell.append(card);
  return shell;
}
async function runUpload(job) {
  const { id, name } = job.marker;
  if (!jobs.has(id) || job.phase === "sending" || !S.store) return;
  const retry = job.phase === "failed";
  job.phase = "sending";
  job.progress = 0;
  if (retry) {
    for (const { p, b } of findUploads(S.doc)) if (b.upload?.id === id) refreshSlot(p, b, id);
  }
  const cancel = () => {
    for (const { p, b } of findUploads(S.doc)) if (b.upload?.id === id) cancelSlot(p, b);
  };
  const dock = div(
    "upload-progress",
    div(
      "row",
      icon("upload", 16),
      span("truncate grow", name),
      span("transfer-state meta"),
      span("transfer-pct meta"),
      ib("x", L("\u53D6\u6D88\u4E0A\u4F20", "Cancel upload"), cancel, "tiny", 14)
    ),
    h("progress", { max: 1, value: 0, "aria-label": name })
  );
  job.dock = dock;
  const holder = $(".upload-stack") || div("upload-stack");
  if (!holder.isConnected) document.body.append(holder);
  holder.append(dock);
  const onScroll = () => paintUpload(job);
  document.addEventListener("scroll", onScroll, true);
  S.uploads = (S.uploads || 0) + 1;
  let updated;
  try {
    paintUpload(job);
    const media = await S.store.upload(job.file, (n) => {
      job.progress = n;
      paintUpload(job);
    }, job.controller.signal);
    if (!jobs.has(id) || job.controller.signal.aborted) return;
    updated = finishUpload(id, { kind: job.kind, media: job.ratio ? { ...media, ratio: job.ratio } : media });
    releaseJob(job, true);
  } catch (err) {
    if (job.controller.signal.aborted) return;
    job.phase = "failed";
    job.error = err instanceof Error && err.name === "QuotaExceededError" ? L("\u6B64\u6D4F\u89C8\u5668\u7684\u5B58\u50A8\u7A7A\u95F4\u4E0D\u8DB3", "Browser storage is full") : err instanceof Error && err.message || L("\u4E0A\u4F20\u5931\u8D25", "Upload failed");
    for (const { p, b } of findUploads(S.doc)) if (b.upload?.id === id) refreshSlot(p, b, id);
  } finally {
    document.removeEventListener("scroll", onScroll, true);
    job.dock = null;
    S.uploads--;
    dock.inert = true;
    animateUI(dock, [{ opacity: 1 }, { translate: "0 8px", opacity: 0 }], 145, "ease-in", () => {
      dock.remove();
      if (!holder.childElementCount) holder.remove();
    });
  }
  for (const { p, b } of updated || []) refreshSlot(p, b, id);
}
async function insertMedia(p, at, files, opts = {}) {
  if (p.database || p.locked || !files?.length || p !== S.doc?.pages[p.id] || S.status === "conflict") return;
  if (uploadsDisabled()) {
    fail(new Error(uploadNotice()));
    return;
  }
  const anchor = p.blocks[at];
  const target = opts.target || (files.length === 1 && anchor && !anchor.media && !anchor.upload && Object.hasOwn(types, anchor.type) ? anchor.id : null);
  const batch = Array.from(files, (file) => {
    const kind = target && anchor?.type === "file" ? "file" : mediaKind(file);
    return { ...uploadEntry(file, kind), file, phase: "queued", progress: 0, controller: new AbortController() };
  });
  let line2;
  change(title(p), () => {
    line2 = placeUploads(p, at, batch, { ...opts, target });
    for (const job of batch) {
      jobs.set(job.marker.id, job);
      if (["video", "image"].includes(job.kind)) job.url = URL.createObjectURL(job.file);
    }
  }, true, p, "", "page");
  if (line2) S.focusBlock?.(p, line2, 0);
  for (const job of batch) await runUpload(job);
}
export {editBlockLabel, embedURL, fileList, getMediaPreloadPolicy, insertMedia, lightbox, linkMedia, mediaBlock, mediaKind, mediaPicker, pickBlockMedia, previewNode, reconcileUploads, releaseMediaIn, saveMedia, sendFiles, setMediaPreloadPolicy}
