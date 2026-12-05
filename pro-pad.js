// Pro Pad touch controls, Max FPS / Auto-Quality, ASTC selector & Phone/iPad wide layout.
(() => {
  "use strict";

  const $ = id => document.getElementById(id);
  const canvas = $("game");
  const isIPhone = /iphone|ipod/i.test(navigator.userAgent);
  const isIPad = /ipad/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const isTouchPrimary = window.matchMedia("(pointer: coarse)").matches || isIPhone || isIPad || /android/i.test(navigator.userAgent);
  let isTablet = false;
  let isPhoneDevice = false;

  function updateDeviceClass() {
    const shortSide = Math.min(window.innerWidth, window.innerHeight);
    isTablet = isIPad || (isTouchPrimary && !isIPhone && shortSide >= 650);
    isPhoneDevice = isTouchPrimary && !isTablet && shortSide < 700;
    document.body.dataset.device = isPhoneDevice ? "mobile" : isTablet ? "ipad" : "desktop";
    return { tablet: isTablet, phone: isPhoneDevice };
  }
  updateDeviceClass();
  document.body.dataset.touch = isTouchPrimary ? "1" : "0";
  document.body.dataset.playing = "0";

  const QUALITY_KEY = "padel-online-quality";
  const CROWD_KEY = "padel-online-crowd";
  const TEXTURE_KEY = "padel-online-textures";
  const TURN_HINT_KEY = "padel-online-turn-hint";
  const QUALITY_MODES = ["lite", "smooth", "high", "ultra"];
  const CROWD_MODES = ["auto", "on", "off"];
  const DPR_STEPS = [2, 1.65, 1.4, 1.2, 1.0];

  let savedQuality = "";
  let crowdMode = "auto";
  try { savedQuality = localStorage.getItem(QUALITY_KEY) || ""; } catch {}
  try {
    const c = localStorage.getItem(CROWD_KEY);
    if (CROWD_MODES.includes(c)) crowdMode = c;
  } catch {}
  if (!QUALITY_MODES.includes(savedQuality) || (savedQuality === "ultra" && isTouchPrimary)) savedQuality = "";

  // Phones & tablets (including iPad) start in Max FPS ('lite'); computers start in Fast ('smooth').
  let qualityMode = savedQuality || (isTouchPrimary ? "lite" : "smooth");
  let controlScheme = isTouchPrimary ? "pad" : "keyboard";
  document.body.dataset.controls = controlScheme;

  let unity = null;
  let playingMode = ""; // "solo" | "host" | "guest" | ""
  let wideRotated = false;
  let userChosePortrait = false;
  let paused = false;
  let dprCap = 2;
  let turnTimer = 0;
  let reloadArmed = false;
  let reloadArmTimer = 0;

  const perf = {
    state: "idle",
    stage: "idle",
    frameMs: null,
    samples: 0,
    switched: false,
    slowDevice: false,
    capped: false,
    userOverrode: Boolean(savedQuality),
    stepFrom: null,
    upgrade: null,
    upgradedFrom: null,
    keptMs: null,
    upgradeFailed: false,
    watchTimer: 0,
    slowTimer: 0,
  };

  function sendUnity(method, value) {
    if (unity) unity.SendMessage("PadelOnline", method, value == null ? "" : String(value));
  }

  function effectiveDpr() {
    const raw = Math.min(window.devicePixelRatio || 1, dprCap);
    if (!isTouchPrimary) return raw;
    // Smart Retina pixel budget on high-DPI iPads & phones: prevents 13" iPad Pro from
    // rendering 5.6 megapixels (2732x2048 @ 2x MSAA) while staying sharper than 1080p Retina.
    const cssW = Math.max(1, canvas?.clientWidth || window.innerWidth);
    const cssH = Math.max(1, canvas?.clientHeight || window.innerHeight);
    const maxPixels = isTablet
      ? (qualityMode === "high" || qualityMode === "ultra" ? 3200000 : 2400000)
      : (qualityMode === "high" || qualityMode === "ultra" ? 2100000 : 1750000);
    const budgetDpr = Math.sqrt(maxPixels / (cssW * cssH));
    return Math.max(1, Math.min(raw, Math.round(budgetDpr * 100) / 100));
  }

  function syncCanvasBackingSize() {
    if (!canvas) return;
    const dpr = effectiveDpr();
    const cssW = Math.max(1, canvas.clientWidth || window.innerWidth);
    const cssH = Math.max(1, canvas.clientHeight || window.innerHeight);
    const targetW = Math.round(cssW * dpr);
    const targetH = Math.round(cssH * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
  }

  function qualityLabel() {
    return qualityMode === "ultra" ? "HD+" : qualityMode === "high" ? "HD" : qualityMode === "lite" ? "Max FPS" : "Fast";
  }

  function effectiveCrowdVisible() {
    if (crowdMode === "on") return true;
    if (crowdMode === "off") return false;
    return !perf.slowDevice && qualityMode !== "lite";
  }

  function frameCap() {
    return perf.capped && (qualityMode === "lite" || qualityMode === "smooth") ? 30 : 0;
  }

  function syncUiLabels() {
    const qBtn = $("play-quality");
    const pq = $("pause-quality");
    const pc = $("pause-crowd");
    const pin = $("pause-controls");
    const padBtn = $("play-controls");
    const wideBtn = $("play-wide");
    if (qBtn) { qBtn.textContent = qualityLabel(); qBtn.dataset.active = qualityMode === "lite" ? "true" : "false"; }
    if (pq) pq.textContent = qualityLabel();
    if (pc) pc.textContent = crowdMode === "auto" ? (effectiveCrowdVisible() ? "Auto (On)" : "Auto (Off)") : crowdMode === "on" ? "On" : "Off";
    if (pin) pin.textContent = controlScheme === "pad" ? "Pro Pad" : "Keyboard";
    if (padBtn) {
      padBtn.textContent = controlScheme === "pad" ? "Pro Pad" : "Keys";
      padBtn.dataset.active = controlScheme === "pad" ? "true" : "false";
    }
    if (wideBtn) {
      const { tablet, phone } = updateDeviceClass();
      wideBtn.hidden = tablet || (!phone && window.innerWidth > window.innerHeight);
      wideBtn.textContent = wideRotated ? "↺ Portrait" : "Wide";
      wideBtn.dataset.active = wideRotated ? "true" : "false";
    }
    const pauseDiff = $("pause-diff-row");
    if (pauseDiff) pauseDiff.hidden = playingMode !== "solo";
  }

  function applyGraphics() {
    syncCanvasBackingSize();
    syncUiLabels();
    sendUnity("SetQuality", qualityMode);
    const pp = !(qualityMode === "lite" || (perf.switched && qualityMode === "smooth"));
    sendUnity("SetPostProcessing", pp ? "1" : "0");
    sendUnity("SetFrameCap", String(frameCap()));
    sendUnity("SetCrowdVisible", effectiveCrowdVisible() ? "1" : "0");
    sendUnity("SetTouchPadActive", controlScheme === "pad" ? "1" : "0");
  }

  function cycleQuality(dir = 1) {
    perf.userOverrode = true;
    clearTimeout(perf.watchTimer);
    clearTimeout(perf.slowTimer);
    const list = isTouchPrimary ? QUALITY_MODES.slice(0, 3) : QUALITY_MODES;
    const i = Math.max(0, list.indexOf(qualityMode));
    qualityMode = list[(i + dir + list.length) % list.length];
    try { localStorage.setItem(QUALITY_KEY, qualityMode); } catch {}
    applyGraphics();
  }

  function cycleCrowd() {
    const i = CROWD_MODES.indexOf(crowdMode);
    crowdMode = CROWD_MODES[(i + 1) % CROWD_MODES.length];
    try { localStorage.setItem(CROWD_KEY, crowdMode); } catch {}
    applyGraphics();
  }

  function toggleControls() {
    controlScheme = controlScheme === "pad" ? "keyboard" : "pad";
    document.body.dataset.controls = controlScheme;
    sendUnity("SetTouchPadActive", controlScheme === "pad" ? "1" : "0");
    syncUiLabels();
  }

  // ---- Fair In-Play Auto-Quality (trimmed mean; never median) ----
  const slowFrameMs = 20;
  const minPerfSamples = 20;
  const maxPerfWindowMs = 7000;
  const fullRateMs = 18;

  function typicalFrameMs(deltas) {
    if (!deltas.length) return 0;
    const sorted = deltas.slice().sort((a, b) => a - b);
    const kept = sorted.slice(0, Math.max(1, Math.ceil(sorted.length * 0.95)));
    return kept.reduce((s, d) => s + d, 0) / kept.length;
  }

  function nextLowerDprStep() {
    const cur = effectiveDpr();
    for (const step of DPR_STEPS) {
      if (step < cur - 0.01) return step;
    }
    return null;
  }

  function scheduleWatch() {
    clearTimeout(perf.watchTimer);
    perf.watchTimer = setTimeout(() => {
      if (!perf.upgradedFrom || perf.userOverrode) return;
      if (paused || document.hidden || !playingMode || perf.state === "measuring") { scheduleWatch(); return; }
      runPerfWindow(1500, "watch");
    }, 45000);
  }

  function dropUpgrade() {
    const from = perf.upgradedFrom;
    perf.upgradedFrom = null;
    perf.upgradeFailed = true;
    clearTimeout(perf.watchTimer);
    if (from) { qualityMode = from; applyGraphics(); }
  }

  function applySlowVerdict(frameMs, samples, stage) {
    perf.state = "done";
    perf.frameMs = Math.round(frameMs * 10) / 10;
    perf.samples = samples;
    const slow = samples < minPerfSamples || frameMs > 25;
    if (stage === "lite" && slow) {
      qualityMode = "lite";
      applyGraphics();
      setTimeout(() => runPerfWindow(2200, "lite-cap"), 1400);
    } else if (stage === "lite-cap" && (samples < minPerfSamples || frameMs > 38)) {
      perf.capped = true;
      applyGraphics();
    }
  }

  function applyVerdict(frameMs, samples, stage) {
    if (perf.userOverrode) { perf.upgrade = null; perf.state = "done"; return; }
    if (stage === "watch") {
      perf.state = "done";
      if (samples >= minPerfSamples && frameMs > Math.max((perf.keptMs || 16) * 1.15, 20)) dropUpgrade();
      else scheduleWatch();
      return;
    }
    if (stage === "lite" || stage === "lite-cap") { applySlowVerdict(frameMs, samples, stage); return; }
    if (samples < minPerfSamples) {
      if (perf.upgrade) { qualityMode = perf.upgrade.from; perf.upgrade = null; perf.upgradeFailed = true; applyGraphics(); }
      perf.state = "done";
      return;
    }
    perf.frameMs = Math.round(frameMs * 10) / 10;
    perf.samples = samples;
    if (perf.upgrade) {
      const { from, baseMs } = perf.upgrade;
      perf.upgrade = null;
      if (frameMs <= Math.max(baseMs * 1.08, baseMs + 1.2) && frameMs <= fullRateMs + 0.5) {
        perf.upgradedFrom = from;
        perf.keptMs = frameMs;
        scheduleWatch();
      } else {
        qualityMode = from;
        perf.upgradeFailed = true;
        applyGraphics();
      }
      perf.state = "done";
      return;
    }
    if (perf.stepFrom && frameMs > perf.stepFrom.frameMs * 0.92) {
      const before = perf.stepFrom.frameMs;
      dprCap = perf.stepFrom.dprCap;
      perf.stepFrom = null;
      syncCanvasBackingSize();
      if (isTouchPrimary && before >= 30 && before <= 36) { perf.state = "done"; return; }
      perf.slowDevice = true;
      perf.switched = true;
      if (qualityMode !== "lite") qualityMode = "smooth";
      applyGraphics();
      clearTimeout(perf.slowTimer);
      perf.slowTimer = setTimeout(() => runPerfWindow(2200, qualityMode === "lite" ? "lite-cap" : "lite"), 1400);
      return;
    }
    perf.stepFrom = null;
    if (frameMs <= slowFrameMs) {
      if (!perf.slowDevice && !perf.upgradeFailed && !perf.upgradedFrom && frameMs <= fullRateMs && !isTouchPrimary && qualityMode === "smooth") {
        perf.upgrade = { from: qualityMode, baseMs: frameMs };
        perf.state = "measuring";
        qualityMode = "high";
        applyGraphics();
        setTimeout(() => runPerfWindow(2200, stage), 800);
        return;
      }
      perf.state = "done";
      return;
    }
    const lowerDpr = nextLowerDprStep();
    if (lowerDpr !== null) {
      perf.stepFrom = { dprCap, frameMs };
      dprCap = lowerDpr;
      syncCanvasBackingSize();
      runPerfWindow(1600, stage);
      return;
    }
    perf.slowDevice = true;
    perf.switched = true;
    if (qualityMode !== "lite") qualityMode = "smooth";
    applyGraphics();
    clearTimeout(perf.slowTimer);
    perf.slowTimer = setTimeout(() => runPerfWindow(2200, qualityMode === "lite" ? "lite-cap" : "lite"), 1400);
  }

  function runPerfWindow(durationMs, stage) {
    perf.state = "measuring";
    perf.stage = stage;
    const deltas = [];
    let last = 0, startedAt = 0;
    const step = now => {
      if (document.hidden || paused || perf.userOverrode || !playingMode) { perf.state = "idle"; return; }
      if (!startedAt) startedAt = now;
      if (last && now - startedAt > 500) {
        const d = now - last;
        if (d >= 4 && d <= 1000) deltas.push(d);
      }
      last = now;
      const elapsed = now - startedAt - 500;
      if (elapsed < durationMs || (deltas.length < minPerfSamples && elapsed < maxPerfWindowMs)) {
        requestAnimationFrame(step);
        return;
      }
      applyVerdict(typicalFrameMs(deltas), deltas.length, stage);
    };
    requestAnimationFrame(step);
  }

  function startProbe() {
    if (!unity || document.hidden || perf.userOverrode || perf.slowDevice || perf.state !== "idle" || !playingMode) return;
    perf.state = "measuring";
    setTimeout(() => { if (!document.hidden && !perf.userOverrode && playingMode) runPerfWindow(2200, "play"); else perf.state = "idle"; }, 1400);
  }

  // ---- Phone auto-wide landscape (never forces iPad) ----
  function hideTurnHint() {
    const el = $("turn-hint");
    if (el) el.hidden = true;
    clearTimeout(turnTimer);
  }

  function maybeShowTurnHint() {
    const el = $("turn-hint");
    if (!el) return;
    try {
      if (localStorage.getItem(TURN_HINT_KEY) === "1") return;
      localStorage.setItem(TURN_HINT_KEY, "1");
    } catch {}
    el.hidden = false;
    clearTimeout(turnTimer);
    turnTimer = setTimeout(hideTurnHint, 3200);
  }

  function setWideRotated(enable) {
    wideRotated = Boolean(enable);
    if (wideRotated) document.body.dataset.wide = "rotated";
    else { delete document.body.dataset.wide; hideTurnHint(); }
    syncUiLabels();
    requestAnimationFrame(() => {
      syncCanvasBackingSize();
      window.dispatchEvent(new Event("resize"));
    });
  }

  function autoLandscapeForPlay() {
    const { tablet, phone } = updateDeviceClass();
    if (!phone || tablet || userChosePortrait || wideRotated) return;
    if (window.innerHeight <= window.innerWidth) return;
    setWideRotated(true);
    maybeShowTurnHint();
  }

  window.addEventListener("resize", () => {
    updateDeviceClass();
    if (wideRotated && window.innerWidth > window.innerHeight) setWideRotated(false);
    syncCanvasBackingSize();
    syncUiLabels();
  });
  window.addEventListener("orientationchange", () => setTimeout(() => { updateDeviceClass(); syncCanvasBackingSize(); syncUiLabels(); }, 80));

  // ---- Touch Pro Pad: Left Stick + 4-Button Shot Diamond ----
  const stickZone = $("stick-zone");
  const stickBase = stickZone?.querySelector(".stick-base");
  const stickKnob = $("stick-knob");
  const psButtons = Array.from(document.querySelectorAll(".ps-btn"));
  let stickPointerId = null, stickCenterX = 0, stickCenterY = 0, lastStickSent = "0,0";
  const heldButtons = [];

  function getStickRadius() {
    return Math.max(32, Math.round((stickBase?.clientWidth || 96) * 0.36));
  }

  function pushStick(nx, ny) {
    const sx = Math.abs(nx) < 0.08 ? 0 : Math.round(nx * 100) / 100;
    const sy = Math.abs(ny) < 0.08 ? 0 : Math.round(ny * 100) / 100;
    const packed = sx + "," + sy;
    if (packed !== lastStickSent) { lastStickSent = packed; sendUnity("SetMove", packed); }
  }

  function updateStick(dx, dy) {
    const r = getStickRadius();
    const dist = Math.hypot(dx, dy);
    const clamped = Math.min(dist, r);
    const angle = Math.atan2(dy, dx);
    const ox = dist > 0.001 ? Math.cos(angle) * clamped : 0;
    const oy = dist > 0.001 ? Math.sin(angle) * clamped : 0;
    if (stickKnob) stickKnob.style.transform = `translate(${ox.toFixed(1)}px, ${oy.toFixed(1)}px)`;
    pushStick(ox / r, -oy / r);
  }

  function stickDelta(e) {
    const rx = e.clientX - stickCenterX, ry = e.clientY - stickCenterY;
    return wideRotated ? { dx: ry, dy: -rx } : { dx: rx, dy: ry };
  }

  if (stickZone) {
    stickZone.addEventListener("pointerdown", e => {
      e.preventDefault(); e.stopPropagation();
      if (stickPointerId !== null && stickPointerId !== e.pointerId) return;
      stickPointerId = e.pointerId;
      try { stickZone.setPointerCapture?.(e.pointerId); } catch {}
      stickZone.classList.add("active");
      const r = stickZone.getBoundingClientRect();
      stickCenterX = r.left + r.width / 2;
      stickCenterY = r.top + r.height / 2;
      const d = stickDelta(e);
      updateStick(d.dx, d.dy);
    });
    window.addEventListener("pointermove", e => {
      if (stickPointerId === null || e.pointerId !== stickPointerId) return;
      if (e.cancelable) e.preventDefault();
      const d = stickDelta(e);
      updateStick(d.dx, d.dy);
    });
    const rel = e => {
      if (stickPointerId === null || (e && e.pointerId !== stickPointerId)) return;
      const id = stickPointerId; stickPointerId = null;
      try { if (stickZone.hasPointerCapture?.(id)) stickZone.releasePointerCapture(id); } catch {}
      stickZone.classList.remove("active");
      if (stickKnob) stickKnob.style.transform = "translate(0px, 0px)";
      pushStick(0, 0);
    };
    stickZone.addEventListener("pointerup", rel);
    stickZone.addEventListener("pointercancel", rel);
    stickZone.addEventListener("lostpointercapture", rel);
    window.addEventListener("pointerup", rel);
    window.addEventListener("pointercancel", rel);
  }

  for (const btn of psButtons) {
    const role = btn.dataset.role;
    const held = new Set();
    heldButtons.push({ btn, role, held });
    btn.addEventListener("pointerdown", e => {
      e.preventDefault(); e.stopPropagation();
      try { btn.setPointerCapture?.(e.pointerId); } catch {}
      const first = held.size === 0;
      held.add(e.pointerId);
      if (first && !paused) { btn.classList.add("pressed"); sendUnity("ButtonDown", role); }
    });
    const end = e => {
      if (!held.delete(e.pointerId)) return;
      try { if (btn.hasPointerCapture?.(e.pointerId)) btn.releasePointerCapture(e.pointerId); } catch {}
      if (held.size === 0) { btn.classList.remove("pressed"); sendUnity("ButtonUp", role); }
    };
    btn.addEventListener("pointerup", end);
    btn.addEventListener("pointercancel", end);
    btn.addEventListener("lostpointercapture", end);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  }

  function releaseAllTouch() {
    stickPointerId = null;
    if (stickZone) stickZone.classList.remove("active");
    if (stickKnob) stickKnob.style.transform = "translate(0px, 0px)";
    pushStick(0, 0);
    for (const entry of heldButtons) {
      if (!entry.held.size) continue;
      entry.held.clear();
      entry.btn.classList.remove("pressed");
      sendUnity("ButtonUp", entry.role);
    }
  }
  window.addEventListener("blur", releaseAllTouch);
  window.addEventListener("pagehide", releaseAllTouch);
  document.addEventListener("visibilitychange", () => { if (document.hidden) releaseAllTouch(); });

  // ---- Pause modal + Top bar wiring + Desktop V/C capture ----
  function refocusCanvas(el) {
    el?.blur?.();
    document.activeElement?.blur?.();
    requestAnimationFrame(() => canvas?.focus({ preventScroll: true }));
  }

  function setPaused(next) {
    paused = Boolean(next) && Boolean(unity) && Boolean(playingMode);
    const menu = $("pause-menu");
    if (menu) menu.hidden = !paused;
    if (paused) releaseAllTouch();
    else refocusCanvas(document.activeElement);
    sendUnity("SetPaused", paused ? "1" : "0");
    syncUiLabels();
  }

  function resetReloadArm() {
    reloadArmed = false;
    clearTimeout(reloadArmTimer);
    const pr = $("play-refresh");
    if (pr) { pr.textContent = "↻"; pr.dataset.active = "false"; }
  }

  function syncPlayVoicesLabel() {
    const mv = $("match-voices");
    const pv = $("play-voices");
    if (pv && mv) pv.dataset.active = mv.getAttribute("aria-pressed") === "true" ? "true" : "false";
  }

  $("play-quality")?.addEventListener("click", () => { cycleQuality(1); refocusCanvas($("play-quality")); });
  $("play-controls")?.addEventListener("click", () => { toggleControls(); refocusCanvas($("play-controls")); });
  $("play-cam")?.addEventListener("click", () => { sendUnity("ToggleCamera"); refocusCanvas($("play-cam")); });
  $("play-1p")?.addEventListener("click", () => { sendUnity("ToggleFirstPerson"); refocusCanvas($("play-1p")); });
  $("play-voices")?.addEventListener("click", () => {
    $("match-voices")?.click();
    syncPlayVoicesLabel();
    refocusCanvas($("play-voices"));
  });
  $("match-voices")?.addEventListener("click", () => requestAnimationFrame(syncPlayVoicesLabel));
  $("play-wide")?.addEventListener("click", () => {
    userChosePortrait = wideRotated;
    setWideRotated(!wideRotated);
    if (wideRotated) maybeShowTurnHint();
    refocusCanvas($("play-wide"));
  });
  $("play-refresh")?.addEventListener("click", () => {
    const pr = $("play-refresh");
    if (reloadArmed) {
      resetReloadArm();
      window.__padelHardReload ? window.__padelHardReload() : location.reload();
      return;
    }
    reloadArmed = true;
    if (pr) { pr.textContent = "↻ Reload?"; pr.dataset.active = "true"; }
    clearTimeout(reloadArmTimer);
    reloadArmTimer = setTimeout(resetReloadArm, 3000);
    refocusCanvas(pr);
  });
  $("play-pause")?.addEventListener("click", () => setPaused(!paused));
  $("pause-resume")?.addEventListener("click", () => setPaused(false));
  $("pause-quality")?.parentElement?.addEventListener("click", () => cycleQuality(1));
  $("pause-crowd")?.parentElement?.addEventListener("click", () => cycleCrowd());
  $("pause-controls")?.parentElement?.addEventListener("click", () => toggleControls());
  $("pause-reload")?.addEventListener("click", () => {
    window.__padelHardReload ? window.__padelHardReload() : location.reload();
  });
  $("pause-menu")?.addEventListener("click", e => { if (e.target === $("pause-menu")) setPaused(false); });
  syncPlayVoicesLabel();

  window.addEventListener("keydown", e => {
    if (e.repeat) return;
    const tag = e.target?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") return;
    if (e.code === "KeyV" || e.code === "KeyC") {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!paused && playingMode) sendUnity(e.code === "KeyV" ? "ToggleFirstPerson" : "ToggleCamera");
      return;
    }
    if (playingMode === "solo" && (e.code === "KeyP" || e.code === "Escape")) {
      e.preventDefault();
      setPaused(!paused);
    }
  }, { capture: true });

  // ---- ASTC Texture Pack Selection (with automatic DXT fallback) ----
  function pickCourtData(files) {
    if (!files.dataAstc) return { url: files.data, astc: false };
    let forced = "";
    try { forced = localStorage.getItem(TEXTURE_KEY) || ""; } catch {}
    if (forced === "dxt") return { url: files.data, astc: false };
    try {
      const gl = document.createElement("canvas").getContext("webgl2");
      if (!gl) return { url: files.data, astc: false };
      const astc = Boolean(gl.getExtension("WEBGL_compressed_texture_astc"));
      const s3tc = Boolean(gl.getExtension("WEBGL_compressed_texture_s3tc"));
      gl.getExtension("WEBGL_lose_context")?.loseContext();
      return astc && (!s3tc || forced === "astc") ? { url: files.dataAstc, astc: true } : { url: files.data, astc: false };
    } catch {
      return { url: files.data, astc: false };
    }
  }

  // Keep scrolling locked during play on touch devices
  document.addEventListener("touchmove", e => {
    if (isTouchPrimary && playingMode && !e.target.closest("#lobby, .pause-card")) {
      if (e.cancelable) e.preventDefault();
    }
  }, { passive: false });

  window.padelProPad = {
    attachUnity(player) {
      unity = player;
      syncCanvasBackingSize();
      applyGraphics();
    },
    onPlayStart(mode) {
      playingMode = mode || "host";
      document.body.dataset.playing = "1";
      const bar = $("play-top");
      if (bar) bar.hidden = false;
      autoLandscapeForPlay();
      syncCanvasBackingSize();
      applyGraphics();
      startProbe();
    },
    onLobbyReturn() {
      playingMode = "";
      document.body.dataset.playing = "0";
      resetReloadArm();
      setPaused(false);
      setWideRotated(false);
      const bar = $("play-top");
      if (bar) bar.hidden = true;
    },
    effectiveDpr,
    syncCanvasBackingSize,
    pickCourtData,
    rememberDxtFallback() { try { localStorage.setItem(TEXTURE_KEY, "dxt"); } catch {} },
  };

  Object.defineProperty(window, "__padelPerf", {
    get: () => ({ ...perf, quality: qualityMode, dprCap, effectiveDpr: effectiveDpr(), crowdMode, crowdVisible: effectiveCrowdVisible(), cap: frameCap(), isIPad, isPhoneDevice, isTouchPrimary, wideRotated }),
  });

  syncUiLabels();
})();
