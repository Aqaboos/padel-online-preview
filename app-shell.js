// Home-screen app support: "Install app" / "Add to Home Screen" prompts,
// an edge-to-edge standalone layout (?app=1 previews it in any tab),
// and a global reload helper used by the small corner/HUD refresh buttons.
(() => {
  const forced = new URLSearchParams(location.search).get("app") === "1";
  const standalone = forced || navigator.standalone === true ||
    matchMedia("(display-mode: fullscreen)").matches || matchMedia("(display-mode: standalone)").matches;
  if (standalone) document.documentElement.classList.add("app");

  window.__padelHardReload = () => {
    try { location.reload(); } catch { location.href = location.href; }
  };

  const ready = (fn) => (document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", fn) : fn());
  ready(() => {
    const appRefresh = document.getElementById("app-refresh");
    if (appRefresh) appRefresh.addEventListener("click", () => window.__padelHardReload());

    const installBtns = [
      document.getElementById("install-app"),
      document.getElementById("lobby-install"),
    ].filter(Boolean);
    const tip = document.getElementById("install-tip");
    if (standalone) {
      for (const b of installBtns) b.hidden = true;
      return;
    }

    let deferred = null;
    const setInstallVisible = (visible) => {
      for (const b of installBtns) b.hidden = !visible;
    };

    addEventListener("beforeinstallprompt", (event) => {
      event.preventDefault();
      deferred = event;
      setInstallVisible(true);
    });
    addEventListener("appinstalled", () => {
      deferred = null;
      setInstallVisible(false);
    });

    const iOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    if (iOS) setInstallVisible(true);

    for (const b of installBtns) {
      b.addEventListener("click", async () => {
        if (deferred) {
          deferred.prompt();
          try { await deferred.userChoice; } catch (_) {}
          deferred = null;
          setInstallVisible(false);
          return;
        }
        if (tip) tip.hidden = false;
      });
    }

    if (tip) {
      tip.querySelector("button")?.addEventListener("click", () => { tip.hidden = true; });
      tip.addEventListener("click", (e) => { if (e.target === tip) tip.hidden = true; });
    }
  });
  if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
})();
