(() => {
  "use strict";

  const button = document.getElementById("match-voices");
  const canvas = document.getElementById("game");
  const url = new URL("voices/", document.baseURI);
  const Audio = window.AudioContext || window.webkitAudioContext;
  const key = "padel-match-voices";
  const decoded = new Map();
  const playing = new Set();
  let enabled = true;
  let context;
  let manifest;
  let queue = [];
  let generation = 0;
  let busy = false;
  let gamepadWasPressed = false;
  let retryAfter = 0;
  try { enabled = localStorage.getItem(key) !== "off"; } catch {}

  function display() {
    const on = enabled && context?.state === "running";
    button.disabled = !Audio;
    button.setAttribute("aria-pressed", String(on));
    button.textContent = !Audio ? "Voices unavailable" : !enabled ? "Voices off" : on ? "Voices on" : "Enable voices";
    button.title = on ? "Mute the AI-generated umpire and player voices" : "Enable AI-generated match voices";
  }

  function stop() {
    generation++;
    queue = [];
    busy = false;
    for (const source of playing) {
      try { source.stop(); } catch {}
    }
    playing.clear();
  }

  function unlock() {
    if (!enabled || !Audio || document.hidden) return;
    if (!context) {
      try {
        context = new Audio({ latencyHint: "interactive" });
        context.addEventListener("statechange", () => {
          display();
          if (context.state === "running") pump();
        });
      } catch { return; }
    }
    if (context.state !== "running") context.resume().then(pump).catch(() => {});
    else pump();
    display();
  }

  function fetchManifest() {
    if (!manifest && Date.now() >= retryAfter) {
      manifest = fetch(new URL("manifest.json", url), { cache: "no-cache" }).then(response => {
        if (!response.ok) throw new Error("Voice manifest " + response.status);
        return response.json();
      }).then(data => {
        if (!Array.isArray(data.clips)) throw new Error("Missing voice clip list");
        return new Set(data.clips);
      }).catch(error => {
        manifest = null;
        retryAfter = Date.now() + 4000;
        console.warn(error.message);
        return null;
      });
    }
    return manifest;
  }

  function bufferFor(id) {
    if (!decoded.has(id)) {
      decoded.set(id, fetch(new URL(id + ".wav", url), { cache: "no-cache" }).then(response => {
        if (!response.ok) throw new Error("Voice recording " + response.status);
        return response.arrayBuffer();
      }).then(bytes => context.decodeAudioData(bytes)).catch(error => {
        decoded.delete(id);
        throw error;
      }));
    }
    return decoded.get(id);
  }

  function idFor(role, text) {
    return role + "-" + text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  }

  async function voiceBuffers(call) {
    const available = await fetchManifest();
    if (!available) return [];
    const full = idFor(call.role, call.text);
    if (available.has(full)) {
      try { return [await bufferFor(full)]; }
      catch (error) { console.warn(error.message); }
    }
    const parts = call.parts.map(part => idFor(call.role, part));
    // An incomplete score can reverse its meaning. Wait for a complete line.
    if (!parts.length || parts.some(id => !available.has(id))) return [];
    return Promise.all(parts.map(bufferFor));
  }

  async function pump() {
    if (busy || !enabled || document.hidden || context?.state !== "running") return;
    const owner = generation;
    busy = true;
    try {
      while (queue.length && owner === generation) {
        const call = queue.shift();
        const maxAge = call.role === "umpire" ? 3600 : 5500;
        if (performance.now() - call.time > maxAge) continue;
        try {
          const buffers = await voiceBuffers(call);
          if (owner !== generation || !buffers.length || context.state !== "running" ||
              performance.now() - call.time > maxAge) continue;
          const gain = context.createGain();
          gain.gain.value = call.role === "umpire" ? .92 : .58;
          gain.connect(context.destination);
          let at = context.currentTime + (call.role === "umpire" ? .008 : .12);
          await new Promise(resolve => {
            buffers.forEach((buffer, i) => {
              const node = context.createBufferSource();
              node.buffer = buffer;
              node.connect(gain);
              node.onended = () => {
                playing.delete(node);
                node.disconnect();
                if (i === buffers.length - 1) {
                  gain.disconnect();
                  resolve();
                }
              };
              playing.add(node);
              node.start(at);
              at += buffer.duration + .045;
            });
          });
        } catch (error) { console.warn("Match voice: " + error.message); }
      }
    } finally {
      if (owner === generation) busy = false;
    }
  }

  window.addEventListener("padel-voice", event => {
    const call = event.detail;
    if (!enabled || document.hidden || !call || !["umpire", "player"].includes(call.role) ||
        typeof call.text !== "string" || !Array.isArray(call.parts) || !call.parts.every(p => typeof p === "string")) return;
    if (call.role === "umpire") stop();
    if (call.role === "player" && queue.some(item => item.role === "player")) return;
    queue.push({ role: call.role, text: call.text, parts: call.parts, time: performance.now() });
    pump();
  });

  button.addEventListener("click", () => {
    if (enabled && context?.state === "running") { enabled = false; stop(); }
    else { enabled = true; unlock(); }
    try { localStorage.setItem(key, enabled ? "on" : "off"); } catch {}
    display();
    canvas.focus({ preventScroll: true });
  });
  for (const event of ["pointerdown", "keydown", "touchend"]) {
    window.addEventListener(event, e => {
      if (e.target !== button && context?.state !== "running") unlock();
    }, { capture: true, passive: true });
  }
  window.addEventListener("gamepadconnected", unlock);
  setInterval(() => {
    if (!enabled || !Audio || document.hidden || context?.state === "running") return;
    let pads;
    try { pads = navigator.getGamepads?.(); } catch { return; }
    const pressed = pads && Array.from(pads).some(pad => pad?.buttons.some(button => button.pressed));
    if (pressed && !gamepadWasPressed) unlock();
    gamepadWasPressed = !!pressed;
  }, 180);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stop();
    else display();
  });
  window.addEventListener("pagehide", stop);
  if (enabled && Audio) fetchManifest();
  display();
})();
