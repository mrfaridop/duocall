/* Android PiP layout for the Listen Together player.
 *
 * The APK floats the whole activity in Picture-in-Picture when the user presses
 * Home while music is playing (native side: MainActivity.onUserLeaveHint /
 * setAutoEnterEnabled). This script receives that state through
 * window.DuoCallPip(true/false) and strips the screen down to the player so the
 * floating window looks like a video PiP instead of the full app.
 *
 * CSS-only on purpose: never re-parent the YouTube iframe (moving an iframe in
 * the DOM reloads it and would restart the song). Classes are removed on exit,
 * so the room's previous open/minimised state is preserved.
 */
(function () {
  "use strict";

  var style = document.createElement("style");
  style.id = "dcPipStyles";
  style.textContent = [
    "html.dc-pip,html.dc-pip body{background:#000!important;overflow:hidden!important;}",
    "html.dc-pip body>*:not(#musicRoom):not(#musicDirectFrame){display:none!important;}",
    "html.dc-pip #musicRoom.dc-pip-room{display:flex!important;position:fixed!important;",
    "inset:0!important;padding:0!important;transform:none!important;opacity:1!important;",
    "visibility:visible!important;pointer-events:auto!important;z-index:2147483000!important;",
    "background:#000!important;}",
    "html.dc-pip #musicRoom.dc-pip-room>header{display:none!important;}",
    "html.dc-pip #musicRoom.dc-pip-room>#musicPip{display:none!important;}",
    "html.dc-pip .dc-pip-scroll{display:block!important;position:fixed!important;inset:0!important;",
    "overflow:hidden!important;padding:0!important;margin:0!important;transform:none!important;}",
    "html.dc-pip .dc-pip-inner{display:block!important;max-width:none!important;width:100%!important;",
    "height:100%!important;margin:0!important;padding:0!important;}",
    "html.dc-pip .dc-pip-inner>*{display:none!important;}",
    "html.dc-pip .dc-pip-player{display:block!important;position:fixed!important;inset:0!important;",
    "width:100%!important;height:100%!important;aspect-ratio:auto!important;border:0!important;",
    "border-radius:0!important;z-index:2147483001!important;background:#000!important;}",
    "html.dc-pip .dc-pip-player #musicPlayerFrame,html.dc-pip .dc-pip-player #musicDirectFrame{",
    "width:100%!important;height:100%!important;}",
    "html.dc-pip #musicDirectFrame:not(.hidden){display:block!important;position:fixed!important;",
    "inset:0!important;left:0!important;top:0!important;right:0!important;bottom:0!important;",
    "width:100%!important;height:100%!important;z-index:2147483002!important;border:0!important;",
    "border-radius:0!important;background:#000!important;}",
    "html.dc-pip #dcPlayerControls,html.dc-pip #musicTapOverlay,html.dc-pip #musicSkipBtn{",
    "display:none!important;}",
    "html.dc-pip #musicDirectVideo{width:100%!important;height:100%!important;object-fit:contain!important;}"
  ].join("");
  document.head.appendChild(style);

  var TAGS = ["dc-pip-room", "dc-pip-scroll", "dc-pip-inner", "dc-pip-player"];

  function playerBox() {
    var frame = document.getElementById("musicPlayerFrame");
    if (!frame || typeof frame.closest !== "function") return null;
    return frame.closest(".aspect-video") || frame.parentElement;
  }

  function enterPip() {
    var html = document.documentElement;
    var room = document.getElementById("musicRoom");
    if (!room) return;
    html.classList.add("dc-pip");
    room.classList.add("dc-pip-room");

    var player = playerBox();
    if (!player) return;
    player.classList.add("dc-pip-player");
    var inner = player.parentElement;
    if (inner) inner.classList.add("dc-pip-inner");
    if (inner && inner.parentElement) inner.parentElement.classList.add("dc-pip-scroll");
  }

  function exitPip() {
    document.documentElement.classList.remove("dc-pip");
    // Remove every tag from wherever it currently lives.
    for (var i = 0; i < TAGS.length; i++) {
      var els = document.getElementsByClassName(TAGS[i]);
      while (els.length) els[0].classList.remove(TAGS[i]);
    }
  }

  window.DuoCallPip = function (on) {
    var isOn = !!on;
    try {
      if (isOn) enterPip();
      else exitPip();
    } catch (e) {
      // Never let a layout hiccup break the native callback.
    }
    // Let app.js know so it can resume music that PiP/DOM visibility paused.
    try {
      var ev;
      try {
        ev = new CustomEvent("duocall-pip", { detail: { on: isOn } });
      } catch (e2) {
        ev = document.createEvent("Event");
        ev.initEvent("duocall-pip", false, false);
        ev.dcPipOn = isOn;
      }
      window.dispatchEvent(ev);
    } catch (e) {}
  };
})();
