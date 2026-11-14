/* Pre-buffers the direct media player before playback starts.
 *
 * The browser only buffers a short window ahead, so a slow network stalls
 * playback after a few seconds. This gate waits until ~60 s of the file is
 * buffered (or the whole file, if it is shorter) and only then starts playing,
 * so once it starts it keeps running without hiccups.
 *
 * Live streams (duration = Infinity) are never delayed, and Save-Data / 2G
 * connections fall back to a smaller target so we do not burn data.
 */
(function () {
  "use strict";

  var TARGET_SECONDS = 60;
  var GIVE_UP_MS = 30000; // never block playback for longer than this
  var el = document.getElementById("musicDirectVideo");
  if (!el || el.dataset.dcPrebuffer === "1") return;
  el.dataset.dcPrebuffer = "1";
  el.preload = "auto";

  var origPlay = el.play.bind(el);
  var origPause = el.pause.bind(el);
  var waiting = null;
  var badge = null;
  var timer = null;
  var startTs = 0;

  function bufferedAhead() {
    var t = el.currentTime || 0;
    var b = el.buffered;
    var best = 0;
    for (var i = 0; i < b.length; i++) {
      if (b.start(i) <= t + 0.75 && b.end(i) > t) {
        best = Math.max(best, b.end(i) - t);
      }
    }
    return best;
  }

  function target() {
    var d = el.duration;
    if (!isFinite(d) || d <= 0) return 0; // live stream: nothing to pre-load
    var conn = navigator.connection || navigator.mozConnection || {};
    if (conn.saveData) return Math.min(15, d);
    if (/^(slow-)?2g$/.test(conn.effectiveType || "")) return 0;
    return Math.min(TARGET_SECONDS, d);
  }

  function ensureBadge() {
    if (badge) return badge;
    badge = document.createElement("div");
    badge.style.cssText =
      "position:fixed;left:50%;bottom:max(5.5rem,calc(env(safe-area-inset-bottom) + 4.5rem));" +
      "transform:translateX(-50%);z-index:80;display:flex;align-items:center;gap:.5rem;" +
      "padding:.5rem .85rem;border-radius:9999px;background:rgba(17,27,33,.94);" +
      "border:1px solid #2a3942;color:#e9edef;font:600 11px/1 'Plus Jakarta Sans',sans-serif;" +
      "box-shadow:0 8px 24px rgba(0,0,0,.45);pointer-events:none;white-space:nowrap";
    var dot = document.createElement("span");
    dot.style.cssText =
      "width:8px;height:8px;border-radius:9999px;background:#00a884;display:inline-block";
    var txt = document.createElement("span");
    txt.id = "dcPrebufferText";
    txt.textContent = "Video load ho raha hai\u2026";
    badge.appendChild(dot);
    badge.appendChild(txt);
    document.body.appendChild(badge);
    return badge;
  }

  function paint() {
    var t = target();
    if (!badge || !t) return;
    var have = Math.min(bufferedAhead(), t);
    var txt = badge.querySelector("#dcPrebufferText");
    if (txt) {
      txt.textContent =
        "Video load ho raha hai\u2026 " + Math.round(have) + "s / " + Math.round(t) + "s";
    }
  }

  function hideBadge() {
    if (badge) {
      badge.remove();
      badge = null;
    }
  }

  function finish(play) {
    clearInterval(timer);
    timer = null;
    hideBadge();
    var w = waiting;
    waiting = null;
    if (play) {
      try {
        var p = origPlay();
        if (p && typeof p.catch === "function") p.catch(function () {});
      } catch (e) {}
    }
    if (w) w.resolve();
  }

  function tick() {
    if (!waiting) return;
    var t = target();
    if (!t) return finish(true);
    if (bufferedAhead() >= t - 0.4) return finish(true);
    if (Date.now() - startTs > GIVE_UP_MS) return finish(true);
    paint();
  }

  el.play = function () {
    var t = target();
    if (waiting) return waiting.promise;
    if (!t || bufferedAhead() >= t - 0.4) return origPlay();
    ensureBadge();
    paint();
    startTs = Date.now();
    var resolve;
    var promise = new Promise(function (r) {
      resolve = r;
    });
    waiting = { promise: promise, resolve: resolve };
    timer = setInterval(tick, 250);
    return promise;
  };

  el.pause = function () {
    if (waiting) finish(false); // user cancelled while we were pre-loading
    return origPause();
  };

  el.addEventListener("emptied", function () {
    if (waiting) finish(false);
  });
  el.addEventListener("error", function () {
    if (waiting) finish(false);
  });
  el.addEventListener("play", hideBadge);
})();
