/* DuoCall camera extras — in-call camera tuning.
 *
 * Loaded before app.js and works purely by hooking public browser APIs, so the
 * minified app.js is never touched:
 *   - navigator.mediaDevices.getUserMedia  (track registry + data saver caps)
 *   - window.RTCPeerConnection            (video sender discovery, stats)
 *
 * Features
 *  1. in-call torch (rear camera, when the device exposes it)
 *  2. pinch / slider zoom (when the camera exposes a zoom range)
 *  3. contentHint "motion" + maintain-framerate degradation preference
 *  4. in-call quality chips (re-uses the app's own settings handlers)
 *  5. data saver (auto on 2G/3G, or forced on/off)
 *  6. 30 / 15 fps switch + 5 fps while the app is in the background
 *  7. adaptive quality (packet loss / RTT / available bitrate driven)
 *  8. optional H.264-first codec preference (next call)
 *  9. remote video fit/fill + local preview mirror override
 */
(function () {
  "use strict";

  if (window.__dcCameraExtras) return;
  window.__dcCameraExtras = true;

  var LS = "duocall-camera-extras-v1";
  var APP_CFG = "duocall-config-v1";

  var levels = {
    "1080p": { w: 1920, h: 1080, br: 3000000 },
    "720p": { w: 1280, h: 720, br: 1500000 },
    "480p": { w: 854, h: 480, br: 800000 },
    "360p": { w: 640, h: 360, br: 500000 }
  };
  var order = ["1080p", "720p", "480p", "360p"];

  var state = {
    ds: "auto", // auto | on | off
    h264: false,
    mirror: "default", // default | on | off
    fit: "cover",
    fps: 0, // 0 = app default, else 30 / 15 / 5
    zoom: null
  };
  try {
    var saved = JSON.parse(localStorage.getItem(LS) || "{}");
    if (saved && typeof saved === "object") {
      if (saved.ds === "auto" || saved.ds === "on" || saved.ds === "off") state.ds = saved.ds;
      if (typeof saved.h264 === "boolean") state.h264 = saved.h264;
      if (saved.mirror === "default" || saved.mirror === "on" || saved.mirror === "off") state.mirror = saved.mirror;
      if (saved.fit === "cover" || saved.fit === "contain") state.fit = saved.fit;
      if ([0, 60, 30, 15, 5].indexOf(saved.fps) >= 0) state.fps = saved.fps;
    }
  } catch (e) {}
  function saveState() {
    try {
      localStorage.setItem(LS, JSON.stringify(state));
    } catch (e) {}
  }

  function connection() {
    try {
      return navigator.connection || navigator.mozConnection || {};
    } catch (e) {
      return {};
    }
  }
  function netIsWeak() {
    var c = connection();
    return !!(c.saveData || /(^|-)2g$|^3g$/.test(c.effectiveType || ""));
  }
  function dataSaverOn() {
    return state.ds === "on" || (state.ds === "auto" && netIsWeak());
  }

  function appQuality() {
    try {
      var c = JSON.parse(localStorage.getItem(APP_CFG) || "{}");
      return c.cameraQuality || "auto";
    } catch (e) {
      return "auto";
    }
  }
  function maxLevel() {
    var q = appQuality();
    if (dataSaverOn()) return "480p";
    if (q === "auto") return "720p";
    return levels[q] ? q : "720p";
  }
  function levelOfHeight(h) {
    if (!h) return null;
    if (h >= 900) return "1080p";
    if (h >= 600) return "720p";
    if (h >= 400) return "480p";
    return "360p";
  }

  /* ---------------------------------------------------------------- tracks */

  var lastVideoTrack = null;
  var pcs = [];

  function noteTrack(track) {
    if (!track || track.kind !== "video") return;
    lastVideoTrack = track;
    setMotionHint(track);
    try {
      track.addEventListener("ended", function () {
        if (lastVideoTrack === track) lastVideoTrack = null;
      });
    } catch (e) {}
  }

  function setMotionHint(track) {
    try {
      if (track && track.contentHint !== "motion") track.contentHint = "motion";
    } catch (e) {}
  }

  function trackCaps(track) {
    try {
      return (track && track.getCapabilities && track.getCapabilities()) || {};
    } catch (e) {
      return {};
    }
  }
  function trackSettings(track) {
    try {
      return (track && track.getSettings && track.getSettings()) || {};
    } catch (e) {
      return {};
    }
  }

  /* ---------------------------------------------------------- getUserMedia */

  var md = navigator.mediaDevices;
  if (md && typeof md.getUserMedia === "function") {
    var origGUM = md.getUserMedia;
    md.getUserMedia = function (constraints) {
      var c = constraints;
      try {
        c = constraints ? JSON.parse(JSON.stringify(constraints)) : constraints;
      } catch (e) {
        c = constraints;
      }
      if (c && c.video && dataSaverOn()) {
        var v = c.video === true ? {} : c.video;
        if (v && typeof v === "object") {
          v.width = { ideal: 854, max: 854 };
          v.height = { ideal: 480, max: 480 };
          v.frameRate = { ideal: 15, max: 15 };
          c.video = v;
        }
      }
      return origGUM.call(md, c).then(function (stream) {
        try {
          var tracks = stream.getVideoTracks();
          for (var i = 0; i < tracks.length; i++) noteTrack(tracks[i]);
        } catch (e) {}
        return stream;
      });
    };
  }

  /* ------------------------------------------------- logged into pages too */

  /* ---------------------------------------------------- peer connections */

  function preferH264(transceiver) {
    if (!state.h264) return;
    try {
      if (!transceiver || typeof transceiver.setCodecPreferences !== "function") return;
      var caps =
        typeof RTCRtpSender !== "undefined" && RTCRtpSender.getCapabilities
          ? RTCRtpSender.getCapabilities("video")
          : null;
      if (!caps || !caps.codecs || !caps.codecs.length) return;
      var sorted = caps.codecs.slice().sort(function (a, b) {
        var ah = /H264/i.test(a.mimeType || "") ? 0 : 1;
        var bh = /H264/i.test(b.mimeType || "") ? 0 : 1;
        return ah - bh;
      });
      transceiver.setCodecPreferences(sorted);
    } catch (e) {}
  }

  function applyCodecPref(pc, track) {
    if (!state.h264) return;
    try {
      var trs = pc.getTransceivers ? pc.getTransceivers() : [];
      for (var i = 0; i < trs.length; i++) {
        if (trs[i].sender && trs[i].sender.track === track) {
          preferH264(trs[i]);
          return;
        }
      }
    } catch (e) {}
  }

  var NativePC = window.RTCPeerConnection || window.webkitRTCPeerConnection;
  if (NativePC) {
    var Wrapped = function (cfg) {
      var pc = new NativePC(cfg);
      try {
        pcs.push(pc);
        pc.addEventListener("connectionstatechange", function () {
          if (pc.connectionState === "closed" || pc.connectionState === "failed") {
            var i = pcs.indexOf(pc);
            if (i >= 0) pcs.splice(i, 1);
            if (!active()) closePanel();
          }
        });
      } catch (e) {}
      return pc;
    };
    Wrapped.prototype = NativePC.prototype;
    try {
      window.RTCPeerConnection = Wrapped;
      window.webkitRTCPeerConnection = Wrapped;
    } catch (e) {}

    try {
      var origAddTrack = NativePC.prototype.addTrack;
      if (origAddTrack) {
        NativePC.prototype.addTrack = function (track) {
          var sender = origAddTrack.apply(this, arguments);
          if (track && track.kind === "video") {
            noteTrack(track);
            applyCodecPref(this, track);
          }
          return sender;
        };
      }
      var origAddTr = NativePC.prototype.addTransceiver;
      if (origAddTr) {
        NativePC.prototype.addTransceiver = function (kind) {
          var tr = origAddTr.apply(this, arguments);
          var k = typeof kind === "string" ? kind : kind && kind.kind;
          if (k === "video") preferH264(tr);
          return tr;
        };
      }
    } catch (e) {}
  }

  function videoSenderOf(pc) {
    try {
      var senders = pc.getSenders ? pc.getSenders() : [];
      for (var i = 0; i < senders.length; i++) {
        var s = senders[i];
        if (s && s.track && s.track.kind === "video" && s.track.readyState === "live") return s;
      }
    } catch (e) {}
    return null;
  }

  function active() {
    for (var i = pcs.length - 1; i >= 0; i--) {
      var pc = pcs[i];
      if (pc.connectionState === "closed" || pc.connectionState === "failed") continue;
      var sender = videoSenderOf(pc);
      if (sender) return { pc: pc, sender: sender, track: sender.track };
    }
    if (lastVideoTrack && lastVideoTrack.readyState === "live") {
      return { pc: null, sender: null, track: lastVideoTrack };
    }
    return null;
  }

  /* -------------------------------------------------------------- controls */

  function setBitrate(sender, bitrate, degrade) {
    if (!sender) return;
    try {
      var p = sender.getParameters ? sender.getParameters() : null;
      if (!p) return;
      if (!p.encodings || !p.encodings.length) p.encodings = [{}];
      if (bitrate) p.encodings[0].maxBitrate = bitrate;
      if (degrade) p.degradationPreference = degrade;
      var r = sender.setParameters(p);
      if (r && typeof r.catch === "function") r.catch(function () {});
    } catch (e) {}
  }

  function setDegradation(sender) {
    try {
      var p = sender.getParameters ? sender.getParameters() : null;
      if (!p) return;
      if (p.degradationPreference === "maintain-framerate") return;
      p.degradationPreference = "maintain-framerate";
      var r = sender.setParameters(p);
      if (r && typeof r.catch === "function") r.catch(function () {});
    } catch (e) {}
  }

  function applyLevel(name, auto) {
    var a = active();
    if (!a) return;
    var q = levels[name];
    if (!q) return;
    try {
      var p = a.track.applyConstraints({
        width: { ideal: q.w, max: q.w },
        height: { ideal: q.h, max: q.h }
      });
      if (p && typeof p.catch === "function") p.catch(function () {});
    } catch (e) {}
    setBitrate(a.sender, Math.round(q.br * fpsFactor()), "maintain-framerate");
    gov.level = name;
    gov.lastChange = Date.now();
    if (auto) toast("Auto quality: " + name);
    refreshPanel();
  }

  function desiredFps() {
    var base = state.fps || 0;
    if (dataSaverOn()) return base ? Math.min(base, 15) : 15;
    return base;
  }

  // Higher frame rates need a bit more bitrate to stay sharp; low ones less.
  function fpsFactor() {
    var f = state.fps || 30;
    if (f >= 60) return 1.4;
    if (f <= 5) return 0.5;
    if (f <= 15) return 0.75;
    return 1;
  }

  function applyFps(force) {
    var a = active();
    if (!a) return;
    var want = desiredFps();
    if (!want) return;
    if (!force && Date.now() - fpsLastApply < 4000) return;
    var cur = trackSettings(a.track).frameRate || 0;
    if (!force && cur && Math.abs(cur - want) < 3) return;
    if (!force && want === fpsCappedWant && Date.now() < fpsCappedUntil) return;
    fpsLastApply = Date.now();
    fpsPending = want;
    fpsPendingAt = Date.now();
    try {
      var p = a.track.applyConstraints({ frameRate: { ideal: want, max: want } });
      if (p && typeof p.catch === "function") p.catch(function () {});
    } catch (e) {}
  }
  var fpsLastApply = 0;
  var fpsPending = 0;
  var fpsPendingAt = 0;
  var fpsCappedWant = 0;
  var fpsCappedUntil = 0;

  // Some cameras can only do 30fps at the current resolution. If the request
  // never lands, stop retrying for a while instead of re-applying every tick.
  function checkFpsReality() {
    if (!fpsPending) return;
    if (Date.now() - fpsPendingAt < 2600) return;
    var a = active();
    var cur = a ? trackSettings(a.track).frameRate || 0 : 0;
    if (cur && cur + 3 < fpsPending) {
      fpsCappedWant = fpsPending;
      fpsCappedUntil = Date.now() + 300000;
      toast("Camera " + fpsPending + "fps support nahi — " + Math.round(cur) + "fps par chal raha hai");
    }
    fpsPending = 0;
  }

  /* --------------------------------------------------- adaptive quality */

  var gov = { level: "720p", down: 0, up: 0, lastChange: 0, loss: null, rtt: null, avail: null };

  function sampleStats(pc, cb) {
    try {
      pc.getStats().then(function (stats) {
        var v = null;
        var pair = null;
        stats.forEach(function (s) {
          if (s.type === "inbound-rtp" && (s.kind === "video" || s.mediaType === "video")) v = s;
          if (
            s.type === "candidate-pair" &&
            s.state === "succeeded" &&
            (s.nominated || s.selected)
          ) {
            pair = s;
          }
        });
        var recv = v ? v.packetsReceived || 0 : 0;
        var lost = v ? v.packetsLost || 0 : 0;
        var prev = pc.__dcPrev;
        var loss = null;
        if (prev && recv >= prev.recv) {
          var d = recv - prev.recv;
          var dl = Math.max(0, lost - prev.lost);
          var total = d + dl;
          loss = total > 0 ? (dl / total) * 100 : 0;
        }
        pc.__dcPrev = { recv: recv, lost: lost };
        cb({
          loss: loss,
          rtt:
            pair && typeof pair.currentRoundTripTime === "number"
              ? pair.currentRoundTripTime * 1000
              : null,
          avail: pair && pair.availableOutgoingBitrate ? pair.availableOutgoingBitrate : null
        });
      }).catch(function () {});
    } catch (e) {}
  }

  function governor(a) {
    if (!a || !a.pc || !a.sender) return;
    if (appQuality() !== "auto") {
      gov.level = levelOfHeight(trackSettings(a.track).height) || gov.level;
      return;
    }
    if (Date.now() - gov.lastChange < 8000) return;
    sampleStats(a.pc, function (m) {
      if (!m || m.loss === null) return;
      gov.loss = m.loss;
      gov.rtt = m.rtt;
      gov.avail = m.avail;

      var i = order.indexOf(gov.level);
      if (i < 0) i = 1;
      var need = Math.round(levels[order[i]].br * fpsFactor());
      var bad = m.loss > 5 || (m.rtt && m.rtt > 600) || (m.avail && m.avail < need * 0.7);
      var good = m.loss < 1.5 && (!m.rtt || m.rtt < 250) && (!m.avail || m.avail > need * 1.4);

      if (bad) {
        gov.down += 1;
        gov.up = 0;
        if (gov.down >= 2 && i < order.length - 1) {
          applyLevel(order[i + 1], true);
          gov.down = 0;
        }
      } else if (good) {
        gov.up += 1;
        gov.down = 0;
        if (gov.up >= 4 && i > 0) {
          var upName = order[i - 1];
          if (order.indexOf(upName) >= order.indexOf(maxLevel())) applyLevel(upName, true);
          gov.up = 0;
        }
      } else {
        gov.down = 0;
        gov.up = 0;
      }
      refreshPanel();
    });
  }

  /* ------------------------------------------------------------ background */

  var bgFps = null;
  document.addEventListener("visibilitychange", function () {
    var a = active();
    if (!a) return;
    if (document.hidden) {
      bgFps = trackSettings(a.track).frameRate || 30;
      try {
        var p = a.track.applyConstraints({ frameRate: { ideal: 5, max: 5 } });
        if (p && typeof p.catch === "function") p.catch(function () {});
      } catch (e) {}
    } else if (bgFps) {
      var want = state.fps || bgFps;
      try {
        var q = a.track.applyConstraints({ frameRate: { ideal: want, max: want } });
        if (q && typeof q.catch === "function") q.catch(function () {});
      } catch (e) {}
      bgFps = null;
    }
  });

  /* ------------------------------------------------------------------ UI */

  var style = document.createElement("style");
  style.id = "dcCameraStyles";
  style.textContent = [
    "#dcCamBtn{position:relative}",
    "#dcCamBtn.dc-cam-on::after{content:'';position:absolute;top:2px;right:2px;width:6px;height:6px;",
    "border-radius:9999px;background:#34d399;box-shadow:0 0 0 2px #202c33}",
    "#dcCamPanel{position:fixed;left:8px;right:8px;bottom:calc(env(safe-area-inset-bottom,0px) + 86px);",
    "z-index:60;display:none;flex-direction:column;gap:10px;padding:14px;border-radius:20px;",
    "background:rgba(17,27,33,.97);border:1px solid #2a3942;color:#e9edef;",
    "box-shadow:0 18px 50px rgba(0,0,0,.6);max-height:64vh;overflow-y:auto;",
    "font-family:'Plus Jakarta Sans',sans-serif;backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px)}",
    "#dcCamPanel.dc-open{display:flex}",
    "#dcCamHead{display:flex;align-items:center;justify-content:space-between;gap:8px}",
    "#dcCamHead b{font-size:12px;letter-spacing:.02em;text-transform:uppercase;color:#9fb3ae}",
    "#dcCamClose{background:none;border:0;color:#9fb3ae;font-size:16px;line-height:1;padding:4px 6px;cursor:pointer}",
    "#dcCamStatus{font-size:10.5px;color:#7f929c;line-height:1.4;word-break:break-word}",
    ".dcCamRow{display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:11.5px;color:#c7d2d6}",
    ".dcCamRow>span{flex:0 0 auto}",
    ".dcCamChips{display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end}",
    ".dcCamChips button{padding:5px 9px;border-radius:9999px;border:1px solid #2a3942;background:#111b21;",
    "color:#c7d2d6;font-size:10.5px;font-weight:600;cursor:pointer;transition:.15s}",
    ".dcCamChips button.dc-on{background:#00a884;border-color:#00a884;color:#fff}",
    "#dcCamZoom{flex:1;min-width:90px;accent-color:#00a884}",
    "#dcCamToast{position:fixed;left:50%;transform:translateX(-50%);bottom:calc(env(safe-area-inset-bottom,0px) + 160px);",
    "z-index:61;padding:8px 14px;border-radius:9999px;background:rgba(17,27,33,.96);border:1px solid #2a3942;",
    "color:#e9edef;font:600 11px/1 'Plus Jakarta Sans',sans-serif;box-shadow:0 10px 30px rgba(0,0,0,.5);",
    "opacity:0;pointer-events:none;transition:opacity .2s ease}",
    "#dcCamToast.dc-show{opacity:1}",
    "#localVideo.dc-mirror-on{transform:scaleX(-1)!important}",
    "#localVideo.dc-mirror-off{transform:scaleX(1)!important}"
  ].join("");

  var els = {};
  var toastTimer = null;

  function toast(text) {
    if (!els.toast) return;
    els.toast.textContent = text;
    els.toast.classList.add("dc-show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      els.toast.classList.remove("dc-show");
    }, 2400);
  }

  function btn(label, value, on) {
    return (
      '<button type="button" data-dc="' +
      label +
      '" data-value="' +
      value +
      '"' +
      (on ? ' class="dc-on"' : "") +
      ">" +
      value +
      "</button>"
    );
  }

  function buildUI() {
    var bar = document.getElementById("activeControls");
    if (!bar || document.getElementById("dcCamBtn")) return false;

    var camBtn = document.createElement("button");
    camBtn.id = "dcCamBtn";
    camBtn.type = "button";
    camBtn.title = "Camera settings";
    camBtn.className =
      "w-9 h-9 rounded-full bg-zinc-700/80 hover:bg-zinc-600 active:scale-95 flex items-center justify-center text-white text-base transition";
    camBtn.innerHTML = '<i class="fa-solid fa-sliders"></i>';
    camBtn.addEventListener("click", function (ev) {
      ev.stopPropagation();
      ev.preventDefault();
      togglePanel();
    });
    var anchor = document.getElementById("musicCallBtn") || document.getElementById("btnEndCall");
    if (anchor && anchor.parentNode === bar) bar.insertBefore(camBtn, anchor);
    else bar.appendChild(camBtn);

    var panel = document.createElement("div");
    panel.id = "dcCamPanel";
    panel.innerHTML = [
      '<div id="dcCamHead"><b>Camera</b><button type="button" id="dcCamClose"><i class="fa-solid fa-xmark"></i></button></div>',
      '<div id="dcCamStatus">Camera ready nahi</div>',
      '<div class="dcCamRow" id="dcCamTorchRow"><span><i class="fa-solid fa-lightbulb" style="color:#fbbf24"></i> Torch</span>',
      '<div class="dcCamChips" id="dcCamTorch">' + btn("torch", "off", true) + btn("torch", "on", false) + "</div></div>",
      '<div class="dcCamRow" id="dcCamZoomRow"><span><i class="fa-solid fa-magnifying-glass-plus" style="color:#34d399"></i> Zoom</span>',
      '<input id="dcCamZoom" type="range" min="1" max="1" step="0.1" value="1"><span id="dcCamZoomVal" style="width:34px;text-align:right">1x</span></div>',
      '<div class="dcCamRow"><span>Quality</span><div class="dcCamChips" id="dcCamQuality">' +
        btn("quality", "auto", true) +
        btn("quality", "1080p", false) +
        btn("quality", "720p", false) +
        btn("quality", "480p", false) +
        "</div></div>",
      '<div class="dcCamRow"><span>FPS</span><div class="dcCamChips" id="dcCamFps">' +
        btn("fps", "60", false) +
        btn("fps", "30", false) +
        btn("fps", "15", false) +
        btn("fps", "5", false) +
        "</div></div>",
      '<div class="dcCamRow"><span>Preview</span><div class="dcCamChips" id="dcCamMirror">' +
        btn("mirror", "mirror", false) +
        "</div></div>",
      '<div class="dcCamRow"><span>Remote video</span><div class="dcCamChips" id="dcCamFit">' +
        btn("fit", "fill", true) +
        btn("fit", "fit", false) +
        "</div></div>",
      '<div class="dcCamRow"><span>Data saver</span><div class="dcCamChips" id="dcCamDs">' +
        btn("ds", "auto", true) +
        btn("ds", "on", false) +
        btn("ds", "off", false) +
        "</div></div>",
      '<div class="dcCamRow"><span>Codec</span><div class="dcCamChips" id="dcCamCodec">' +
        btn("codec", "default", true) +
        btn("codec", "h264", false) +
        "</div></div>"
    ].join("");
    document.body.appendChild(panel);

    var t = document.createElement("div");
    t.id = "dcCamToast";
    document.body.appendChild(t);

    els.btn = camBtn;
    els.panel = panel;
    els.status = panel.querySelector("#dcCamStatus");
    els.torchRow = panel.querySelector("#dcCamTorchRow");
    els.torch = panel.querySelector("#dcCamTorch");
    els.zoomRow = panel.querySelector("#dcCamZoomRow");
    els.zoom = panel.querySelector("#dcCamZoom");
    els.zoomVal = panel.querySelector("#dcCamZoomVal");
    els.quality = panel.querySelector("#dcCamQuality");
    els.fps = panel.querySelector("#dcCamFps");
    els.mirror = panel.querySelector("#dcCamMirror");
    els.fit = panel.querySelector("#dcCamFit");
    els.ds = panel.querySelector("#dcCamDs");
    els.codec = panel.querySelector("#dcCamCodec");
    els.toast = t;

    panel.querySelector("#dcCamClose").addEventListener("click", closePanel);

    panel.addEventListener("click", function (ev) {
      var b = ev.target && ev.target.closest ? ev.target.closest("button[data-dc]") : null;
      if (!b) return;
      ev.preventDefault();
      ev.stopPropagation();
      onControl(b.getAttribute("data-dc"), b.getAttribute("data-value"));
    });

    var zoomTimer = null;
    els.zoom.addEventListener("input", function () {
      clearTimeout(zoomTimer);
      var v = Number(els.zoom.value);
      els.zoomVal.textContent = v.toFixed(1) + "x";
      zoomTimer = setTimeout(function () {
        var a = active();
        if (!a) return;
        try {
          var p = a.track.applyConstraints({ advanced: [{ zoom: v }] });
          if (p && typeof p.catch === "function") p.catch(function () {});
        } catch (e) {}
      }, 120);
    });

    els.mirror.addEventListener("click", function (ev) {
      var b = ev.target && ev.target.closest ? ev.target.closest("button") : null;
      if (!b) return;
      ev.preventDefault();
      ev.stopPropagation();
      cycleMirror();
    });
    els.fit.addEventListener("click", function (ev) {
      var b = ev.target && ev.target.closest ? ev.target.closest("button") : null;
      if (!b) return;
      ev.preventDefault();
      ev.stopPropagation();
      setFit(b.getAttribute("data-value"));
    });

    syncControls();
    return true;
  }

  function onQuality(q) {
    var chip = document.querySelector('#cameraQualityChips [data-quality="' + q + '"]');
    if (chip) {
      chip.click();
    } else {
      var a = active();
      if (!a) return;
      var lv = q === "auto" ? levels[maxLevel()] : levels[q];
      if (!lv) return;
      try {
        a.track.applyConstraints({
          width: { ideal: lv.w, max: lv.w },
          height: { ideal: lv.h, max: lv.h }
        });
      } catch (e) {}
      setBitrate(a.sender, lv.br, "maintain-framerate");
    }
    gov.level = q === "auto" ? maxLevel() : q;
    gov.lastChange = Date.now();
    syncControls();
    refreshPanel();
  }

  function onControl(kind, value) {
    var a = active();
    if (kind === "torch") {
      if (!a) return;
      var on = value === "on";
      applyTorch(a.track, on).then(
        function () {
          syncTorch(on);
        },
        function () {
          toast("Torch is camera par support nahi");
        }
      );
    } else if (kind === "quality") {
      onQuality(value);
    } else if (kind === "fps") {
      state.fps = value === "0" ? 0 : Number(value);
      saveState();
      fpsCappedWant = 0;
      fpsCappedUntil = 0;
      applyFps(true);
      var lv2 = appQuality() === "auto" ? gov.level : appQuality();
      if (a && levels[lv2]) setBitrate(a.sender, Math.round(levels[lv2].br * fpsFactor()), "maintain-framerate");
      syncControls();
      refreshPanel();
      toast("FPS: " + (state.fps || "auto") + (state.fps === 60 ? " (device support par depend)" : ""));
    } else if (kind === "ds") {
      state.ds = value;
      saveState();
      syncControls();
      refreshPanel();
      if (state.ds !== "off" && dataSaverOn()) applyFps(true);
      toast("Data saver: " + value);
    } else if (kind === "codec") {
      state.h264 = value === "h264";
      saveState();
      syncControls();
      toast(state.h264 ? "H.264 next call se" : "Codec: browser default");
    }
  }

  function applyTorch(track, on) {
    return new Promise(function (resolve, reject) {
      try {
        if (!track || typeof track.applyConstraints !== "function") throw new Error("no track");
        var c = trackCaps(track);
        if (!c.torch) throw new Error("unsupported");
        var p = track.applyConstraints({ advanced: [{ torch: !!on }] });
        if (p && typeof p.then === "function") p.then(resolve, reject);
        else resolve();
      } catch (e) {
        reject(e);
      }
    });
  }

  function syncTorch(on) {
    if (!els.torch) return;
    var kids = els.torch.querySelectorAll("button");
    for (var i = 0; i < kids.length; i++) {
      var v = kids[i].getAttribute("data-value");
      kids[i].classList.toggle("dc-on", (on && v === "on") || (!on && v === "off"));
    }
  }

  function cycleMirror() {
    state.mirror = state.mirror === "default" ? "on" : state.mirror === "on" ? "off" : "default";
    saveState();
    applyMirror();
    syncControls();
    toast("Mirror: " + state.mirror);
  }

  function applyMirror() {
    var v = document.getElementById("localVideo");
    if (!v) return;
    v.classList.remove("dc-mirror-on", "dc-mirror-off");
    if (state.mirror === "on") v.classList.add("dc-mirror-on");
    if (state.mirror === "off") v.classList.add("dc-mirror-off");
  }

  function setFit(mode) {
    state.fit = mode === "fit" ? "contain" : "cover";
    saveState();
    var v = document.getElementById("remoteVideo");
    if (v) v.style.objectFit = state.fit;
    syncControls();
    toast(state.fit === "cover" ? "Remote video: fill" : "Remote video: fit");
  }

  function syncControls() {
    if (!els.panel) return;
    function mark(box, attr, val) {
      if (!box) return;
      var kids = box.querySelectorAll("button");
      for (var i = 0; i < kids.length; i++) {
        kids[i].classList.toggle("dc-on", kids[i].getAttribute(attr) === val);
      }
    }
    mark(els.quality, "data-value", appQuality());
    mark(els.fps, "data-value", String(state.fps || 30));
    mark(els.ds, "data-value", state.ds);
    mark(els.codec, "data-value", state.h264 ? "h264" : "default");
    mark(els.fit, "data-value", state.fit === "contain" ? "fit" : "fill");
    var m = els.mirror && els.mirror.querySelector("button");
    if (m) {
      m.classList.toggle("dc-on", state.mirror !== "default");
      m.innerHTML = "mirror: " + state.mirror;
    }
    applyMirror();
    var rv = document.getElementById("remoteVideo");
    if (rv) rv.style.objectFit = state.fit;
  }

  var lastStatus = "";
  function refreshPanel() {
    if (!els.panel || !els.panel.classList.contains("dc-open")) return;
    var a = active();
    if (!a) {
      els.status.textContent = "Camera ready nahi";
      return;
    }
    var s = trackSettings(a.track);
    var c = trackCaps(a.track);
    var w = s.width || 0;
    var h = s.height || 0;
    var fps = s.frameRate ? Math.round(s.frameRate) : 0;
    var net = gov.loss === null ? "—" : gov.loss < 1.5 ? "good" : gov.loss < 5 ? "fair" : "weak";
    var text =
      (w && h ? w + "×" + h : "video") +
      (fps ? " · " + fps + "fps" : "") +
      " · " + (dataSaverOn() ? "data saver" : "normal") +
      " · net: " + net +
      (appQuality() === "auto" ? " · auto " + gov.level : " · manual " + appQuality());
    if (text !== lastStatus) {
      lastStatus = text;
      els.status.textContent = text;
    }

    if (els.torchRow) {
      els.torchRow.style.display = c.torch ? "" : "none";
    }
    if (els.zoomRow) {
      if (c.zoom) {
        els.zoomRow.style.display = "";
        els.zoom.min = c.zoom.min;
        els.zoom.max = c.zoom.max;
        els.zoom.step = c.zoom.step || 0.1;
        var cur = s.zoom || c.zoom.min;
        if (document.activeElement !== els.zoom) {
          els.zoom.value = cur;
          els.zoomVal.textContent = Number(cur).toFixed(1) + "x";
        }
      } else {
        els.zoomRow.style.display = "none";
      }
    }
  }

  function openPanel() {
    if (!els.panel) return;
    els.panel.classList.add("dc-open");
    syncControls();
    refreshPanel();
  }
  function closePanel() {
    if (!els.panel) return;
    els.panel.classList.remove("dc-open");
  }
  function togglePanel() {
    if (!els.panel) return;
    if (els.panel.classList.contains("dc-open")) closePanel();
    else openPanel();
  }

  /* ------------------------------------------------------------ main loop */

  function tick() {
    var a = active();
    if (a) {
      setMotionHint(a.track);
      if (a.sender) setDegradation(a.sender);
      if (!gov.lastChange) {
        gov.level = levelOfHeight(trackSettings(a.track).height) || gov.level;
      }
      if (!document.hidden) {
        checkFpsReality();
        applyFps(false);
        governor(a);
      }
      if (els.btn) els.btn.classList.add("dc-cam-on");
    } else {
      if (els.btn) els.btn.classList.remove("dc-cam-on");
      if (els.panel && els.panel.classList.contains("dc-open")) closePanel();
    }
    if (els.panel && els.panel.classList.contains("dc-open")) refreshPanel();
  }

  var started = false;
  var styleInjected = false;
  function start() {
    if (started) return;
    if (!document.body) return;
    if (!styleInjected) {
      styleInjected = true;
      document.head.appendChild(style);
    }
    if (!buildUI()) return;
    started = true;
    syncControls();
    setInterval(tick, 3000);
    // governor level starts from what the camera actually gives us
    var a = active();
    var h = a ? trackSettings(a.track).height : 0;
    gov.level = levelOfHeight(h) || "720p";
    if (dataSaverOn()) applyFps(true);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
  // The in-call toolbar may be rebuilt by the app; retry a few times.
  var retries = 0;
  var retryTimer = setInterval(function () {
    if (started || retries++ > 20) {
      clearInterval(retryTimer);
      return;
    }
    start();
    if (started) clearInterval(retryTimer);
  }, 1500);

  // Small read-only hook, handy for debugging from the console.
  window.__dcCameraExtrasState = function () {
    var a = active();
    return {
      active: !!a,
      gov: { level: gov.level, loss: gov.loss, rtt: gov.rtt, avail: gov.avail, down: gov.down, up: gov.up },
      appQuality: appQuality(),
      dataSaver: dataSaverOn(),
      fps: state.fps,
      fpsPending: fpsPending,
      fpsCappedWant: fpsCappedWant,
      fpsCappedFor: Math.max(0, Math.round((fpsCappedUntil - Date.now()) / 1000)),
      hidden: document.hidden
    };
  };
})();
