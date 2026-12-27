// Auto-generated from web/access.ts by ops/web-build.ts. Do not edit directly.
const form = document.querySelector("form");
const password = document.querySelector("#password");
const mode = document.documentElement.dataset.mode;
if (form && password) {
  if (mode === "setup") password.autocomplete = "new-password";
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = form.querySelector("button");
    const message = document.querySelector("#message");
    const repeat = document.querySelector("#repeat");
    const remember = document.querySelector("#remember");
    if (!button || !message) return;
    if (mode !== "login" && mode !== "setup") return;
    if (mode === "setup" && password.value !== repeat?.value) {
      message.textContent = "\u4E24\u6B21\u5BC6\u7801\u8F93\u5165\u4E0D\u4E00\u81F4";
      return;
    }
    button.disabled = true;
    message.textContent = "";
    try {
      const r = await fetch("/" + mode, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Boundless": "1" },
        body: JSON.stringify({ password: password.value, remember: !!remember?.checked })
      });
      if (r.ok) {
        form.reset();
        location.reload();
        return;
      }
      if (r.status === 429) {
        message.textContent = "\u8BF7\u7A0D\u540E\u518D\u8BD5";
        return;
      }
      let errMsg = "";
      try {
        const body = await r.json();
        if (body !== null && typeof body === "object" && "error" in body && typeof body.error === "string") {
          errMsg = body.error;
        }
      } catch {
      }
      message.textContent = errMsg || "\u8BF7\u91CD\u65B0\u5C1D\u8BD5";
    } catch {
      message.textContent = "\u6682\u65F6\u65E0\u6CD5\u8FDE\u63A5\uFF0C\u8BF7\u91CD\u8BD5";
    } finally {
      button.disabled = false;
    }
  });
}
