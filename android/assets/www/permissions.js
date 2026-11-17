/* DuoCall — Mic & Camera permission controls for the Setup modal.
   Kept in its own file so the 375KB app.js never has to be touched.
   Works both in a normal browser (navigator.permissions + getUserMedia)
   and inside the Android WebView (getUserMedia triggers onPermissionRequest,
   which the native shell auto-grants once Android runtime permission is set). */
(function () {
  "use strict";

  function statusEl(id) { return document.getElementById(id); }

  function paint(id, text, kind) {
    var el = statusEl(id);
    if (!el) return;
    el.textContent = text;
    el.className = "text-[10px] truncate " + (
      kind === "ok" ? "text-emerald-400" :
      kind === "bad" ? "text-red-400" :
      "text-gray-500"
    );
  }

  function isApk() {
    return /DuoCallAPK/.test(navigator.userAgent || "") ||
      !!(window.DuoCallNative && typeof window.DuoCallNative.platform === "function" &&
         window.DuoCallNative.platform() === "android-apk");
  }

  // Query current state. In WebView / Safari the Permissions API may not
  // support 'microphone'/'camera' — fall back to "unknown" (button still works).
  async function query(kind) {
    if (!navigator.permissions || !navigator.permissions.query) return "unknown";
    try {
      var name = kind === "mic" ? "microphone" : "camera";
      var result = await navigator.permissions.query({ name: name });
      var state = result.state; // granted | prompt | denied
      if (result.onchange !== undefined) {
        result.onchange = function () { show(kind); };
      }
      return state;
    } catch (e) {
      return "unknown";
    }
  }

  async function show(kind) {
    var sid = kind === "mic" ? "micPermStatus" : "camPermStatus";
    var state = await query(kind);
    if (state === "granted") paint(sid, "● Granted", "ok");
    else if (state === "denied") paint(sid, "● Denied", "bad");
    else if (state === "prompt") paint(sid, "● Ask when used", "");
    else paint(sid, isApk() ? "● Tap to check" : "● Unknown", "");
  }

  // Actually request the device. Browser shows a prompt; WebView routes it to
  // onPermissionRequest. Tracks are stopped immediately — we only want the grant.
  async function grant(kind) {
    var sid = kind === "mic" ? "micPermStatus" : "camPermStatus";
    var btn = statusEl(kind === "mic" ? "btnMicPerm" : "btnCamPerm");
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      paint(sid, "Not supported here", "bad");
      return;
    }
    if (btn) { btn.disabled = true; btn.textContent = "Requesting..."; }
    paint(sid, "Requesting...", "");
    var constraints = kind === "mic" ? { audio: true, video: false } : { audio: false, video: true };
    var stream = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia(constraints);
      paint(sid, "● Granted", "ok");
    } catch (e) {
      var name = e && e.name ? e.name : "";
      if (name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError") {
        paint(sid, isApk() ? "Denied — allow in Android Settings" : "Denied — allow in browser", "bad");
      } else if (name === "NotFoundError" || name === "DevicesNotFoundError" || name === "OverconstrainedError") {
        paint(sid, "No device found", "bad");
      } else if (name === "NotReadableError" || name === "TrackStartError") {
        paint(sid, "Device busy (in use)", "bad");
      } else {
        paint(sid, "Failed: " + (name || "error"), "bad");
      }
    } finally {
      if (stream) stream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} });
      if (btn) { btn.disabled = false; btn.textContent = "Check / Grant"; }
    }
  }

  function wire() {
    var micBtn = statusEl("btnMicPerm");
    var camBtn = statusEl("btnCamPerm");
    if (!micBtn && !camBtn) {
      // Setup modal markup not present yet — retry shortly.
      setTimeout(wire, 500);
      return;
    }
    if (micBtn) micBtn.addEventListener("click", function () { grant("mic"); });
    if (camBtn) camBtn.addEventListener("click", function () { grant("cam"); });
    show("mic");
    show("cam");
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", wire);
  } else {
    wire();
  }
})();
