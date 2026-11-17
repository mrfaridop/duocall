/* Fullscreen + mini-player controls for the direct video player.
 *
 * Two buttons are added on top of #musicDirectFrame:
 *  - expand  : native fullscreen (fallback: CSS fullscreen / iOS video fullscreen)
 *  - minimise: video pops out into a small floating window so the rest of the
 *              app can be used while it keeps playing; tap it to restore.
 *
 * The real <video> element is moved (never cloned), so the app's own controls,
 * progress sync and the ~60s pre-buffer logic all keep working untouched.
 */
(function () {
  "use strict";

  var frame = document.getElementById("musicDirectFrame");
  var video = document.getElementById("musicDirectVideo");
  if (!frame || !video || frame.dataset.dcPlayerUi === "1") return;
  frame.dataset.dcPlayerUi = "1";

  var homeParent = frame.parentNode;
  var homeNext = frame.nextSibling;
  var isMini = false;
  var expandBtn = null;
  var miniBtn = null;

  var style = document.createElement("style");
  style.id = "dcPlayerUiStyles";
  style.textContent = [
    "#dcPlayerControls{position:absolute;top:8px;right:8px;display:flex;gap:6px;z-index:30}",
    "#dcPlayerControls button{width:30px;height:30px;padding:0;border-radius:9999px;",
    "border:1px solid rgba(255,255,255,.22);background:rgba(0,0,0,.55);color:#e9edef;",
    "display:flex;align-items:center;justify-content:center;font-size:12px;line-height:1;",
    "backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);",
    "-webkit-tap-highlight-color:transparent;transition:transform .12s ease}",
    "#dcPlayerControls button:active{transform:scale(.9)}",

    "#musicDirectFrame:fullscreen,#musicDirectFrame:-webkit-full-screen{",
    "border-radius:0!important;background:#000!important}",
    "#musicDirectFrame:fullscreen video,#musicDirectFrame:-webkit-full-screen video{",
    "width:100%!important;height:100%!important;object-fit:contain!important}",

    "#musicDirectFrame.dc-fs{position:fixed!important;inset:0!important;left:0!important;",
    "top:0!important;right:0!important;bottom:0!important;width:auto!important;",
    "height:auto!important;z-index:95!important;border-radius:0!important;background:#000!important}",

    "#musicDirectFrame.dc-mini{position:fixed!important;left:auto!important;top:auto!important;",
    "right:12px!important;bottom:calc(env(safe-area-inset-bottom,0px) + 84px)!important;",
    "width:min(46vw,210px)!important;height:auto!important;aspect-ratio:16/9;",
    "z-index:60!important;border-radius:14px!important;border:1px solid rgba(0,168,132,.8);",
    "box-shadow:0 14px 34px rgba(0,0,0,.65);overflow:hidden;background:#000}",
    "#musicDirectFrame.dc-mini video{pointer-events:none}",
    "#musicDirectFrame.dc-mini #dcPlayerControls{top:4px;right:4px;gap:4px}",
    "#musicDirectFrame.dc-mini #dcPlayerControls button{width:24px;height:24px;font-size:10px}"
  ].join("");
  document.head.appendChild(style);

  function makeBtn(icon, title, onClick) {
    var b = document.createElement("button");
    b.type = "button";
    b.title = title;
    b.setAttribute("aria-label", title);
    b.innerHTML = '<i class="fa-solid ' + icon + '"></i>';
    b.addEventListener("click", function (ev) {
      ev.stopPropagation();
      ev.preventDefault();
      onClick();
    });
    return b;
  }

  var fsSupported =
    !!(frame.requestFullscreen || frame.webkitRequestFullscreen) ||
    typeof video.webkitEnterFullscreen === "function";

  expandBtn = makeBtn("fa-expand", "Fullscreen", function () {
    if (isMini) return restoreFromMini();
    if (isFullscreen()) return exitFullscreen();
    enterFullscreen();
  });

  miniBtn = makeBtn("fa-window-minimize", "Chhota player", function () {
    if (isMini) return restoreFromMini();
    enterMini();
  });

  function mountControls() {
    if (frame.querySelector("#dcPlayerControls")) return;
    var wrap = document.createElement("div");
    wrap.id = "dcPlayerControls";
    wrap.appendChild(expandBtn);
    wrap.appendChild(miniBtn);
    frame.appendChild(wrap);
  }

  function isFullscreen() {
    return (
      document.fullscreenElement === frame ||
      document.webkitFullscreenElement === frame ||
      frame.classList.contains("dc-fs")
    );
  }

  function cssFullscreen(on) {
    frame.classList.toggle("dc-fs", !!on);
    update();
  }

  function enterFullscreen() {
    if (isMini) restoreFromMini();
    var iosNative = false;
    try {
      if (frame.requestFullscreen) {
        var p = frame.requestFullscreen();
        if (p && typeof p.catch === "function") p.catch(function () { cssFullscreen(true); });
      } else if (frame.webkitRequestFullscreen) {
        frame.webkitRequestFullscreen();
      } else if (typeof video.webkitEnterFullscreen === "function") {
        iosNative = true;
        video.webkitEnterFullscreen(); // iPhone: native video fullscreen
      } else {
        cssFullscreen(true);
      }
    } catch (e) {
      cssFullscreen(true);
    }
    // Android WebView (the DuoCall APK) has no onShowCustomView handler, so the
    // native request silently does nothing there — fall back to CSS fullscreen.
    if (!iosNative) {
      setTimeout(function () {
        if (!document.fullscreenElement && !document.webkitFullscreenElement) {
          cssFullscreen(true);
        }
      }, 700);
    }
    update();
  }

  function exitFullscreen() {
    try {
      if (document.fullscreenElement && document.exitFullscreen) {
        var p = document.exitFullscreen();
        if (p && typeof p.catch === "function") p.catch(function () {});
      } else if (document.webkitFullscreenElement && document.webkitExitFullscreen) {
        document.webkitExitFullscreen();
      } else if (video.webkitDisplayingFullscreen && video.webkitExitFullscreen) {
        video.webkitExitFullscreen();
      }
    } catch (e) {}
    cssFullscreen(false);
  }

  function roomIsOpen() {
    var room = document.getElementById("musicRoom");
    return (
      !!room &&
      room.style.display === "flex" &&
      !room.classList.contains("music-room-minimized")
    );
  }

  function enterMini() {
    if (isMini) return;
    exitFullscreen();
    isMini = true;
    frame.classList.add("dc-mini");
    document.body.appendChild(frame);
    // Minimise the Listen Together screen too, so the app behind is usable.
    if (roomIsOpen()) {
      var close = document.getElementById("closeMusicBtn");
      if (close) close.click();
    }
    update();
  }

  function restoreFromMini() {
    if (!isMini) return;
    isMini = false;
    frame.classList.remove("dc-mini");
    if (homeNext && homeNext.parentNode === homeParent) {
      homeParent.insertBefore(frame, homeNext);
    } else {
      homeParent.appendChild(frame);
    }
    var opener = document.getElementById("musicTopBtn") || document.getElementById("musicCallBtn");
    if (opener) opener.click();
    update();
  }

  frame.addEventListener("click", function (ev) {
    if (!isMini) return;
    if (ev.target && ev.target.closest && ev.target.closest("#dcPlayerControls")) return;
    restoreFromMini();
  });

  function update() {
    var fs = isFullscreen();
    expandBtn.innerHTML =
      '<i class="fa-solid ' + (fs ? "fa-compress" : "fa-expand") + '"></i>';
    expandBtn.title = fs ? "Fullscreen se bahar" : "Fullscreen";
    expandBtn.setAttribute("aria-label", expandBtn.title);
    expandBtn.style.display = fsSupported || isMini ? "" : "none";
    miniBtn.style.display = isMini ? "none" : "";
  }

  document.addEventListener("fullscreenchange", update);
  document.addEventListener("webkitfullscreenchange", update);
  document.addEventListener("keydown", function (ev) {
    if (ev.key === "Escape" && isFullscreen()) exitFullscreen();
  });

  mountControls();
  update();

  // Controls live inside the frame; re-add them if the app ever clears it.
  setInterval(function () {
    if (!frame.isConnected) return;
    mountControls();
  }, 1500);
})();
