// Home-screen app support: an "Install app" button, the iOS "Add to Home Screen" tip,
// and an app layout without the page header and footer when launched from the home screen.
// ?app=1 previews that layout in a normal browser tab.
(() => {
  const forced = new URLSearchParams(location.search).get("app") === "1";
  const standalone = forced || navigator.standalone === true ||
    matchMedia("(display-mode: fullscreen)").matches || matchMedia("(display-mode: standalone)").matches;
  if (standalone) document.documentElement.classList.add("app");
  const ready = (fn) => (document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", fn) : fn());
  ready(() => {
    const button = document.getElementById("install-app");
    const tip = document.getElementById("install-tip");
    if (standalone) {
      // The header is hidden in the app, so keep the voices toggle on the court.
      const voices = document.getElementById("match-voices");
      const stage = document.getElementById("stage");
      if (voices && stage) { voices.classList.add("app-floating"); stage.appendChild(voices); }
      return;
    }
    let deferred = null;
    addEventListener("beforeinstallprompt", (event) => { event.preventDefault(); deferred = event; button.hidden = false; });
    addEventListener("appinstalled", () => { deferred = null; button.hidden = true; });
    const iOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    if (iOS) button.hidden = false;
    button.addEventListener("click", async () => {
      if (deferred) {
        deferred.prompt();
        try { await deferred.userChoice; } catch (_) {}
        deferred = null; button.hidden = true;
        return;
      }
      tip.hidden = false;
    });
    tip.querySelector("button").addEventListener("click", () => { tip.hidden = true; });
  });
  if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
})();
