// Private online 1v1: rooms, a direct WebRTC link with a public relay fallback,
// and the bridge that feeds Unity's PadelOnline component.
(() => {
  "use strict";

  const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const PEER_PREFIX = "padelevo-1v1-v1-";
  const TOPIC = "padelevo1v1/v1/";
  const RELAYS = ["wss://broker.hivemq.com:8884/mqtt", "wss://test.mosquitto.org:8081/mqtt"];
  const ICE = [
    { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] },
    { urls: "stun:stun.cloudflare.com:3478" }
  ];
  const DIRECT_WAIT_MS = 7000;
  const GIVE_UP_MS = 20000;
  const SILENCE_MS = 6000;

  const params = new URLSearchParams(location.search);
  const sim = parseSim(params.get("netsim"));
  // Test switch: ?transport=relay skips the direct link so every message crosses the internet relay.
  const forceRelay = params.get("transport") === "relay";
  const $ = id => document.getElementById(id);
  const ui = {
    lobby: $("lobby"), home: $("lobby-home"), wait: $("lobby-wait"), join: $("lobby-join"), status: $("lobby-status"),
    code: $("room-code"), codeInput: $("code-input"), link: $("invite-link"), copy: $("copy-link"),
    create: $("create-room"), joinBtn: $("join-room"), joinGo: $("join-go"), back: $("join-back"), cancel: $("wait-cancel"),
    playAi: $("play-ai"), diffBtns: Array.from(document.querySelectorAll(".diff-opt")),
    bar: $("online-bar"), barText: $("online-text"), mic: $("mic"), leave: $("leave"), rematch: $("rematch"),
    notice: $("online-notice"), noticeText: $("notice-text"), noticeBack: $("notice-back")
  };

  const net = window.padelNet = {
    inbox: [],
    role: null,
    code: null,
    transport: "none",
    rtt: null,
    stats: { sentBytes: 0, recvBytes: 0, sentMsgs: 0, recvMsgs: 0 },
    sim,
    sendFromUnity(bytes, reliable) { sendUnity(bytes, reliable); },
    fromUnity(message) { onUnityEvent(message); },
    log: []
  };

  let unity = null;
  let unityReady = false;
  let peer = null;
  let conn = null;
  let fast = null;
  let relay = null;
  let relayBatch = [];
  let relayFlushQueued = false;
  let remoteReady = false;
  let pendingSolo = false;
  let soloDifficulty = "normal";
  let started = false;
  let ended = false;
  let lastHeard = 0;
  let pingTimer = 0;
  let joinTimer = 0;
  let helloTimer = 0;
  let localStream = null;
  let outgoingCall = null;
  let remotePeerId = null;
  let lastReliableAt = 0;

  function log(text) {
    const line = new Date().toISOString().slice(11, 23) + " " + text;
    net.log.push(line);
    if (net.log.length > 400) net.log.shift();
    console.log("PADEL_ONLINE " + text);
  }

  // Test lag: delay ± jitter (uniform), never below zero.
  function simWait() { return Math.max(0, sim.delay + (Math.random() * 2 - 1) * sim.jitter); }

  function parseSim(value) {
    if (!value) return null;
    const [delay, jitter, loss] = value.split(",").map(Number);
    return { delay: delay || 0, jitter: jitter || 0, loss: (loss || 0) / 100 };
  }

  // ---------- UI ----------

  function show(panel) {
    for (const p of [ui.home, ui.wait, ui.join]) p.hidden = p !== panel;
    ui.lobby.hidden = false;
  }

  function setStatus(text, tone) {
    ui.status.textContent = text || "";
    ui.status.dataset.tone = tone || "";
  }

  function makeCode() {
    const bytes = crypto.getRandomValues(new Uint8Array(5));
    return Array.from(bytes, b => ALPHABET[b % ALPHABET.length]).join("");
  }

  function cleanCode(text) {
    return (text || "").toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/[IOL01]/g, c => ({ I: "J", O: "Q", L: "M", "0": "Q", "1": "J" }[c])).slice(0, 5);
  }

  function inviteUrl(code) {
    const url = new URL(location.href);
    url.search = "";
    url.searchParams.set("room", code);
    if (sim) url.searchParams.set("netsim", params.get("netsim"));
    return url.toString();
  }

  function updateBar() {
    if (!started) return;
    if (net.role === "solo") {
      const lbl = soloDifficulty === "easy" ? "Easy" : soloDifficulty === "pro" ? "Pro" : "Normal";
      ui.barText.textContent = "vs AI · " + lbl;
      ui.mic.hidden = true;
      return;
    }
    ui.mic.hidden = false;
    const how = net.transport === "direct" ? "Direct" : net.transport === "relay" ? "Relay" : "Reconnecting";
    const ms = net.rtt != null ? " · " + Math.round(net.rtt) + " ms" : "";
    const who = net.role === "host" ? "Host" : "Guest";
    ui.barText.textContent = who + " · " + how + ms + (sim ? " · +" + sim.delay + " ms" : "");
    ui.mic.disabled = net.transport !== "direct";
    ui.mic.title = net.transport === "direct" ? "" : "Voice chat needs a direct link";
  }

  function endWith(text) {
    if (ended) return;
    ended = true;
    ui.noticeText.textContent = text;
    ui.notice.hidden = false;
    ui.bar.hidden = true;
    stopMic();
    log("ended: " + text);
  }

  function backToLobby() {
    if (net.role === "solo") {
      started = false;
      pendingSolo = false;
      net.role = null;
      ui.bar.hidden = true;
      ui.rematch.hidden = true;
      show(ui.home);
      setStatus("");
      window.padelProPad?.onLobbyReturn();
      return;
    }
    try { sendControl({ t: "bye" }); } catch (e) {}
    const url = new URL(location.href);
    url.searchParams.delete("room");
    location.href = url.toString();
  }

  // ---------- Unity bridge ----------

  net.attachUnity = player => {
    unity = player;
    window.padelProPad?.attachUnity(player);
    log("unity instance attached");
  };

  // Test hook: ball position relative to this player, in this player's camera basis.
  net.enableTelemetry = () => unitySend("EnableTelemetry", "1");
  // Test hook (works only after enableTelemetry): host feeds a deep ball into a team's back glass.
  net.testFeed = arg => unitySend("TestFeed", arg);
  net.testFlag = flag => unitySend("SetTestFlag", flag);

  function unitySend(method, value) {
    if (unity) unity.SendMessage("PadelOnline", method, value == null ? "" : String(value));
  }

  function onUnityEvent(message) {
    if (!message || !message.k) return;
    if (message.k === "unity-ready") {
      unityReady = true;
      log("unity ready");
      if (pendingSolo) { startSolo(); return; }
      if (net.transport !== "none") sendControl({ t: "ready" });
      maybeStart();
    } else if (message.k === "started") {
      log("unity started as " + message.role);
    } else if (message.k === "score") {
      net.hostReport = message;
      onScore(message.text);
      if (net.role === "host") sendControl({ t: "score", text: message.text });
    } else if (message.k === "gscore") {
      net.guestReport = message;
    } else if (message.k === "pos") {
      net.lastPos = message;
    } else if (message.k === "hev" || message.k === "gev") {
      net.lastBallEvent = message;
      if (net.onBallEvent) net.onBallEvent(message);
    }
  }

  function onScore(text) {
    net.lastScore = text;
    ui.rematch.hidden = !/complete/.test(text || "");
  }

  function pushInbox(bytes) {
    net.inbox.push(bytes);
    if (net.inbox.length > 2500) {
      // Unity is not reading yet: keep reliable messages, drop old snapshots.
      net.inbox = net.inbox.filter((m, i) => m[0] === 4 || i > net.inbox.length - 600);
    }
  }

  // ---------- Sending ----------

  let reliableReadyAt = 0;

  function sendUnity(bytes, reliable) {
    net.stats.sentMsgs++;
    net.stats.sentBytes += bytes.length;
    if (sim) {
      if (!reliable && Math.random() < sim.loss) return;
      const wait = simWait();
      if (reliable) {
        // Keep reliable messages in order under simulated jitter.
        reliableReadyAt = Math.max(reliableReadyAt, performance.now() + wait);
        setTimeout(() => transmitUnity(bytes, reliable), reliableReadyAt - performance.now());
      } else {
        setTimeout(() => transmitUnity(bytes, reliable), wait);
      }
      return;
    }
    transmitUnity(bytes, reliable);
  }

  function transmitUnity(bytes, reliable) {
    if (conn && conn.open) {
      if (!reliable && fast && fast.readyState === "open") {
        if (fast.bufferedAmount < 256 * 1024) fast.send(bytes);
      } else {
        conn.send(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      }
    } else if (relay && net.transport === "relay") {
      relayQueue(0, bytes);
    }
  }

  function sendControl(message) {
    const text = JSON.stringify(message);
    const go = () => {
      if (conn && conn.open) conn.send(text);
      else if (relay) relayQueue(1, new TextEncoder().encode(text));
    };
    if (sim) {
      reliableReadyAt = Math.max(reliableReadyAt, performance.now() + simWait());
      setTimeout(go, reliableReadyAt - performance.now());
    } else go();
  }

  // ---------- Receiving ----------

  function receive(data) {
    lastHeard = performance.now();
    if (typeof data === "string") {
      let message;
      try { message = JSON.parse(data); } catch (e) { return; }
      onControl(message);
      return;
    }
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    net.stats.recvMsgs++;
    net.stats.recvBytes += bytes.length;
    pushInbox(bytes);
  }

  function onControl(m) {
    switch (m.t) {
      case "ready":
        remoteReady = true;
        log("remote unity ready");
        maybeStart();
        break;
      case "start":
        if (net.role === "guest" && !started) beginMatch();
        break;
      case "ping":
        sendControl({ t: "pong", s: m.s });
        break;
      case "pong":
        if (typeof m.s === "number") {
          const rtt = performance.now() - m.s;
          net.rtt = net.rtt == null ? rtt : net.rtt * 0.7 + rtt * 0.3;
          unitySend("OnNetStats", JSON.stringify({ relay: net.transport === "relay", rtt: Math.round(net.rtt) }));
          updateBar();
        }
        break;
      case "voice":
        window.dispatchEvent(new CustomEvent("padel-voice", { detail: m.detail }));
        break;
      case "score":
        onScore(m.text);
        break;
      case "full":
        setStatus("That room already has two players.", "error");
        show(ui.join);
        break;
      case "bye":
        endWith(net.role === "host" ? "Your friend left the match." : "The host left the match.");
        break;
    }
  }

  function maybeStart() {
    if (net.role !== "host" || started || !unityReady || !remoteReady) return;
    sendControl({ t: "start" });
    beginMatch();
  }

  function beginMatch() {
    started = true;
    ui.lobby.hidden = true;
    ui.bar.hidden = false;
    updateBar();
    unitySend("OnNetStats", JSON.stringify({ relay: net.transport === "relay", rtt: Math.round(net.rtt || 80) }));
    unitySend(net.role === "host" ? "BeginHost" : "BeginGuest");
    window.padelProPad?.onPlayStart(net.role);
    document.getElementById("game").focus({ preventScroll: true });
    log("match started as " + net.role + " over " + net.transport);
  }

  function startSolo() {
    if (!unityReady) {
      pendingSolo = true;
      setStatus("Loading the court… match starts automatically.", "ok");
      return;
    }
    pendingSolo = false;
    net.role = "solo";
    started = true;
    ended = false;
    ui.lobby.hidden = true;
    ui.bar.hidden = false;
    ui.rematch.hidden = true;
    updateBar();
    unitySend("BeginSoloAI", soloDifficulty);
    window.padelProPad?.onPlayStart("solo");
    document.getElementById("game").focus({ preventScroll: true });
    log("solo AI started (" + soloDifficulty + ")");
  }

  function startHeartbeat() {
    if (pingTimer) return;
    lastHeard = performance.now();
    pingTimer = setInterval(() => {
      sendControl({ t: "ping", s: performance.now() });
      if (!ended && (conn || relay) && performance.now() - lastHeard > SILENCE_MS) {
        endWith(started ? "Connection to your friend was lost." : "Your friend's connection dropped.");
      }
    }, 1000);
  }

  // ---------- Direct link (WebRTC through PeerJS signalling) ----------

  function newPeer(id) {
    const options = { config: { iceServers: ICE }, debug: 1 };
    return id ? new Peer(id, options) : new Peer(options);
  }

  function attachConnection(c) {
    conn = c;
    remotePeerId = c.peer;
    c.on("data", receive);
    c.on("close", () => {
      log("direct link closed");
      if (conn === c) conn = null;
      if (net.transport === "direct") {
        net.transport = relay ? "relay" : "none";
        if (!relay) endWith(net.role === "host" ? "Your friend left the match." : "The host left the match.");
        updateBar();
      }
    });
    c.on("error", e => log("direct link error " + (e && e.type)));
    const open = () => {
      // Unordered, no retransmits: the newest snapshot always wins.
      try {
        fast = c.peerConnection.createDataChannel("padel-fast", { negotiated: true, id: 9, ordered: false, maxRetransmits: 0 });
        fast.binaryType = "arraybuffer";
        fast.onmessage = e => receive(e.data);
      } catch (e) { log("fast channel failed " + e); }
      net.transport = "direct";
      clearTimeout(joinTimer);
      setStatus("Connected.", "ok");
      log("direct link open");
      startHeartbeat();
      if (unityReady) sendControl({ t: "ready" });
      updateBar();
    };
    if (c.open) open(); else c.on("open", open);
  }

  // ---------- Relay fallback (public MQTT over WebSocket) ----------

  async function connectRelay(code) {
    for (const url of RELAYS) {
      try {
        const client = new MiniMqtt(url, "pe" + makeCode().toLowerCase() + Date.now().toString(36));
        await client.connect(7000);
        const inbound = TOPIC + code + (net.role === "host" ? "/g" : "/h");
        client.subscribe(inbound);
        client.onmessage = (topic, payload) => relayReceive(payload);
        client.onclose = () => { if (relay === client) { relay = null; log("relay closed"); if (net.transport === "relay") endWith("Connection to your friend was lost."); } };
        relay = client;
        relay.url = url;
        log("relay connected " + url);
        return client;
      } catch (e) {
        log("relay failed " + url + " " + e.message);
      }
    }
    return null;
  }

  function relayQueue(kind, bytes) {
    relayBatch.push([kind, bytes]);
    if (!relayFlushQueued) {
      relayFlushQueued = true;
      setTimeout(relayFlush, 0);
    }
  }

  function relayFlush() {
    relayFlushQueued = false;
    if (!relay || relayBatch.length === 0) { relayBatch = []; return; }
    let size = 0;
    for (const [, b] of relayBatch) size += 5 + b.length;
    const out = new Uint8Array(size);
    const view = new DataView(out.buffer);
    let at = 0;
    for (const [kind, b] of relayBatch) {
      out[at] = kind; view.setUint32(at + 1, b.length, true); out.set(b, at + 5); at += 5 + b.length;
    }
    relayBatch = [];
    relay.publish(TOPIC + net.code + (net.role === "host" ? "/h" : "/g"), out);
  }

  function relayReceive(payload) {
    const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    let at = 0;
    while (at + 5 <= payload.length) {
      const kind = payload[at];
      const len = view.getUint32(at + 1, true);
      const body = payload.subarray(at + 5, at + 5 + len);
      at += 5 + len;
      if (kind === 1) {
        const message = JSON.parse(new TextDecoder().decode(body));
        if (message.t === "hello" && net.role === "host") {
          if (!conn || !conn.open) {
            if (net.transport !== "relay") log("guest reached us through the relay");
            net.transport = "relay";
            startHeartbeat();
            sendControl({ t: "welcome" });
            if (unityReady) sendControl({ t: "ready" });
            updateBar();
          }
          continue;
        }
        if (message.t === "welcome" && net.role === "guest") {
          if (!conn || !conn.open) {
            if (net.transport !== "relay") { log("using the relay"); setStatus("Connected through the relay.", "ok"); }
            net.transport = "relay";
            clearInterval(helloTimer);
            clearTimeout(joinTimer);
            startHeartbeat();
            if (unityReady) sendControl({ t: "ready" });
            updateBar();
          }
          continue;
        }
        receive(JSON.stringify(message));
      } else {
        if (conn && conn.open && net.transport === "direct") continue; // duplicate path
        receive(body.slice());
      }
    }
  }

  // ---------- Host / Guest ----------

  async function createRoom() {
    net.role = "host";
    const code = makeCode();
    net.code = code;
    show(ui.wait);
    ui.code.textContent = code;
    ui.link.value = inviteUrl(code);
    setStatus("Opening your room…");
    peer = newPeer(PEER_PREFIX + code);
    peer.on("open", () => {
      setStatus("Room open. Send the code or the link to your friend.", "ok");
      log("room " + code + " open");
    });
    peer.on("connection", c => {
      if (conn && conn.open) {
        c.on("open", () => { c.send(JSON.stringify({ t: "full" })); setTimeout(() => c.close(), 500); });
        return;
      }
      log("friend connecting directly");
      setStatus("Your friend is joining…");
      attachConnection(c);
    });
    peer.on("call", call => answerCall(call));
    peer.on("error", e => {
      log("peer error " + e.type);
      if (e.type === "unavailable-id") { peer.destroy(); createRoom(); }
      else if (!started && !relay) setStatus("The room service is busy. Your friend can still join through the relay.", "warn");
    });
    peer.on("disconnected", () => { if (!ended) try { peer.reconnect(); } catch (e) {} });
    await connectRelay(code);
  }

  async function joinRoom(code) {
    code = cleanCode(code);
    if (code.length !== 5) { setStatus("Enter the 5-character room code.", "error"); return; }
    net.role = "guest";
    net.code = code;
    show(ui.join);
    ui.codeInput.value = code;
    ui.joinGo.disabled = true;
    setStatus("Connecting to room " + code + "…");
    peer = forceRelay ? null : newPeer();
    if (peer) peer.on("open", () => {
      log("guest peer open, connecting to " + code);
      const c = peer.connect(PEER_PREFIX + code, { reliable: true, serialization: "raw" });
      attachConnection(c);
    });
    if (peer) peer.on("call", call => answerCall(call));
    if (peer) peer.on("error", e => {
      log("peer error " + e.type);
      if (e.type === "peer-unavailable" && !relay) setStatus("No room with that code is open right now.", "error");
    });
    const client = await connectRelay(code);
    if (client) {
      const hello = () => { if (!(conn && conn.open) && net.transport !== "relay") relayQueue(1, new TextEncoder().encode(JSON.stringify({ t: "hello" }))); };
      setTimeout(() => {
        // Prefer the direct link; say hello on the relay only if it is slow.
        if (!(conn && conn.open)) { hello(); helloTimer = setInterval(hello, 1500); }
      }, forceRelay ? 0 : DIRECT_WAIT_MS);
    }
    joinTimer = setTimeout(() => {
      if (net.transport === "none") {
        setStatus("Couldn't reach that room. Check the code, or ask your friend to create a new room.", "error");
        ui.joinGo.disabled = false;
        clearInterval(helloTimer);
      }
    }, GIVE_UP_MS);
  }

  // ---------- Voice chat (direct link only) ----------

  async function toggleMic() {
    if (localStream) { stopMic(); return; }
    if (!peer || !remotePeerId) return;
    try {
      localStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (e) {
      ui.mic.textContent = "Mic blocked";
      log("mic blocked " + e.name);
      return;
    }
    outgoingCall = peer.call(remotePeerId, localStream);
    ui.mic.textContent = "Mic on";
    ui.mic.setAttribute("aria-pressed", "true");
    log("voice: calling friend");
  }

  function stopMic() {
    if (outgoingCall) { try { outgoingCall.close(); } catch (e) {} outgoingCall = null; }
    if (localStream) { localStream.getTracks().forEach(t => t.stop()); localStream = null; }
    ui.mic.textContent = "Mic off";
    ui.mic.setAttribute("aria-pressed", "false");
  }

  function answerCall(call) {
    call.answer();
    call.on("stream", stream => {
      let audio = document.getElementById("friend-voice");
      if (!audio) {
        audio = document.createElement("audio");
        audio.id = "friend-voice";
        audio.autoplay = true;
        document.body.appendChild(audio);
      }
      audio.srcObject = stream;
      audio.play().catch(() => {});
      log("voice: hearing friend");
    });
  }

  // Forward the host's umpire and player calls to the guest page.
  window.addEventListener("padel-voice", event => {
    if (net.role === "host" && started && !event.forwarded) sendControl({ t: "voice", detail: event.detail });
  });

  // ---------- Wiring ----------

  ui.create.addEventListener("click", () => createRoom());
  ui.joinBtn.addEventListener("click", () => { show(ui.join); setStatus(""); ui.codeInput.focus(); });
  ui.playAi?.addEventListener("click", () => startSolo());
  for (const btn of ui.diffBtns) {
    btn.addEventListener("click", () => {
      soloDifficulty = btn.dataset.diff || "normal";
      for (const b of ui.diffBtns) b.classList.toggle("active", b === btn);
      if (net.role === "solo") { unitySend("SetDifficulty", soloDifficulty); updateBar(); }
    });
  }
  ui.back.addEventListener("click", () => { show(ui.home); setStatus(""); });
  ui.cancel.addEventListener("click", backToLobby);
  ui.joinGo.addEventListener("click", () => joinRoom(ui.codeInput.value));
  ui.codeInput.addEventListener("input", () => { ui.codeInput.value = cleanCode(ui.codeInput.value); });
  ui.codeInput.addEventListener("keydown", e => { if (e.key === "Enter") joinRoom(ui.codeInput.value); e.stopPropagation(); });
  ui.copy.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(ui.link.value); ui.copy.textContent = "Copied"; }
    catch (e) { ui.link.select(); ui.copy.textContent = "Press Ctrl+C"; }
    setTimeout(() => { ui.copy.textContent = "Copy link"; }, 1800);
  });
  const refocus = () => document.getElementById("game").focus({ preventScroll: true });
  ui.mic.addEventListener("click", () => { toggleMic().finally(refocus); });
  ui.leave.addEventListener("click", backToLobby);
  ui.noticeBack.addEventListener("click", backToLobby);
  ui.rematch.addEventListener("click", () => { unitySend("Rematch"); ui.rematch.hidden = true; refocus(); });
  window.addEventListener("pagehide", () => { try { sendControl({ t: "bye" }); if (relay) relayFlush(); } catch (e) {} });
  setInterval(updateBar, 1000);

  const invited = cleanCode(params.get("room"));
  if (invited.length === 5) joinRoom(invited); else show(ui.home);
  if (sim) log("network test lag: " + sim.delay + " ± " + sim.jitter + " ms each way, loss " + sim.loss * 100 + "%");
})();
