let peer = null,
  peerReady = !1,
  callConnected = !1,
  currentCall = null,
  localStream = null,
  callTimerInterval = null,
  callSeconds = 0,
  isMuted = !1,
  isVideoEnabled = !0,
  facingMode = "user",
  cameraDevices = [],
  cameraSwitchBusy = !1,
  torchSupported = !1,
  torchOn = !1,
  cameraTestStream = null,
  cameraTestToken = 0,
  cameraTestTorchSupported = !1,
  cameraTestTorchOn = !1,
  audioContext = null,
  ringInterval = null,
  animFrameId = null,
  visualizerContext = null,
  outgoingCallTimeout = null,
  incomingCallTimeout = null,
  toastTimeout = null,
  isStartingCall = !1,
  statsInterval = null,
  bitrateInterval = null,
  bitratePrev = null,
  bitrateSamples = [],
  previousStats = null,
  vibrationInterval = null,
  deferredInstallPrompt = null,
  controlConn = null,
  controlOutbox = [],
  activeCallId = null,
  activeCallWithVideo = !1,
  callInitiator = !1,
  reconnectState = null;
const RECONNECT_MAX_ATTEMPTS = 8,
  RECONNECT_BACKOFF_BASE_MS = 1e3,
  RECONNECT_BACKOFF_MAX_MS = 15e3;
/* ---- Calling reliability improvements (v1.4.69) ---- */
var callPhase = "idle",              // idle | incoming | connecting | connected | reconnecting | ended
  _acceptInProgress = !1,            // dedupe: only one accept/answer at a time
  _callFailureEvents = [],           // recent ICE/permission/network failures for diagnostics
  _turnRotated = !1;                 // true when backup TURN credentials were used
/* Single source of truth for the current call UI/connection state. */
function setCallPhase(e) {
  callPhase = e;
  try { document.body && document.body.setAttribute("data-call-phase", e); } catch (t) {}
  try { debugLogPush("phase", e); } catch (t) {}
}
/* Record a failure reason (capped) — surfaces in debug report. */
function logCallFailure(e, t) {
  try {
    _callFailureEvents.push({ t: new Date().toTimeString().slice(0, 8), kind: String(e || "unknown"), detail: String(t || "").slice(0, 240) });
    _callFailureEvents.length > 12 && _callFailureEvents.shift();
    debugLogPush("callfail", String(e) + ": " + String(t || ""));
  } catch (x) {}
}
/* Backup TURN credentials (rotate if the primary Metered set expires).
 * Override without a rebuild: localStorage 'duocall_turn_backup' = JSON
 * { username, credential }. Primary creds stay default. */
function getTurnServers() {
  const primary = [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:global.stun.twilio.com:3478" },
    { urls: "turn:global.relay.metered.ca:80", username: "83df7bc53405c28f528cb157", credential: "CHGLEU5K1W5Qzl+8" },
    { urls: "turn:global.relay.metered.ca:80?transport=tcp", username: "83df7bc53405c28f528cb157", credential: "CHGLEU5K1W5Qzl+8" },
    { urls: "turn:global.relay.metered.ca:443", username: "83df7bc53405c28f528cb157", credential: "CHGLEU5K1W5Qzl+8" },
    { urls: "turns:global.relay.metered.ca:443?transport=tcp", username: "83df7bc53405c28f528cb157", credential: "CHGLEU5K1W5Qzl+8" },
  ];
  try {
    const b = JSON.parse(localStorage.getItem("duocall_turn_backup") || "null");
    if (b && b.username && b.credential) {
      _turnRotated = !0;
      return primary.concat([
        { urls: "turn:global.relay.metered.ca:80", username: b.username, credential: b.credential },
        { urls: "turn:global.relay.metered.ca:443", username: b.username, credential: b.credential },
        { urls: "turns:global.relay.metered.ca:443?transport=tcp", username: b.username, credential: b.credential },
      ]);
    }
  } catch (e) {}
  return primary;
}
let callHealthTimer = null,
  lastCallId = null,
  lastCallEndedLocally = !1,
  callCancelled = !1,
  rawLocalStream = null,
  audioProcessingContext = null,
  hdVoicePending = !1,
  hdVoiceActive = !1,
  hdSelfTestToken = 0,
  nativeRouteFixToken = 0,
  audioOnlyAuto = !1,
  poorStreak = 0,
  goodStreak = 0,
  manualAudioOnly = !1,
  peerAudioOnly = !1,
  audioOnlyVideoSender = null,
  previousVideoStats = null,
  previousAudioQuality = null,
  audioBitrateTarget = 64e3,
  audioLossStreak = 0,
  audioGoodStreak = 0,
  jitterBufferTargetMs = 10,
  jitterEma = null,
  jitterTargetChangedAt = 0,
  callRecord = null,
  speakerOn = !1,
  videoFilter = "none",
  voiceEffect = "normal",
  voiceProcessingContext = null,
  filterVideoElement = null,
  filterCanvas = null,
  filterCanvasStream = null,
  filterLoopId = null;
const HISTORY_KEY = "duocall-call-history-v1",
  HISTORY_LIMIT = 60;
let chatUnread = 0;
const seenChatIds = new Set(),
  chatConns = new Set();
let chatConn = null,
  chatOutbox = [],
  typingActive = !1,
  typingStopTimer = null,
  lastTypingSentAt = 0,
  lastTypingEnsureAt = 0,
  remoteTyping = !1,
  remoteTypingTimer = null;
const TYPING_THROTTLE_MS = 1400,
  TYPING_IDLE_MS = 2e3,
  TYPING_REMOTE_TIMEOUT_MS = 4500,
  MUSIC_KEY_PREFIX = "duocall-music-v1",
  MUSIC_QUEUE_LIMIT = 50,
  MUSIC_HEARTBEAT_MS = 4e3,
  MUSIC_DRIFT_SECONDS = 1.2,
  MUSIC_MASTER_STALE_MS = 9e3,
  MUSIC_PROTO = 2,
  MUSIC_ACK_TIMEOUT_MS = 1400,
  MUSIC_ACK_RETRIES = 2,
  MUSIC_AD_CONFIRM_MS = 800,
  MUSIC_AD_END_CONFIRM_MS = 500,
  musicClientId = (() => {
    const e = () =>
      Math.random().toString(36).slice(2) + Date.now().toString(36);
    try {
      const t = window.sessionStorage,
        a = "duocall-music-client-id";
      let i = t.getItem(a);
      return (i || ((i = e()), t.setItem(a, i)), i);
    } catch (e) {}
    try {
      const t = "duocall-music-client-id";
      let a = localStorage.getItem(t);
      return (a || ((a = e()), localStorage.setItem(t, a)), a);
    } catch (e) {}
    return e();
  })(),
  music = {
    queue: [],
    index: -1,
    playing: !1,
    baseTime: 0,
    baseTs: 0,
    masterId: null,
    masterSeenAt: 0,
    rev: 0,
    revBy: null,
    updatedAt: 0,
    player: null,
    playerReady: !1,
    directEl: null,
    directReady: !1,
    userActivated: !1,
    autoplayUnlocked: !1,
    mutedBlocked: !1,
    currentLoadedId: null,
    pending: null,
    volume: 100,
    muted: !1,
    volRev: 0,
    volBy: null,
    seekDragging: !1,
    lastHelloReplyAt: 0,
    buffering: !1,
    bgIntent: !1,
    bgResumeCount: 0,
    bgPausedByBackground: !1,
    bgGuardTimer: null,
    localAdActive: !1,
    peerAdActive: !1,
    adWait: !1,
    adWaitAt: 0,
    adWaitWasPlaying: !1,
    adCandidateAt: 0,
    adEndCandidateAt: 0,
    adAt: 0,
    peerAdAt: 0,
    itemDuration: 0,
    remoteContentDuration: 0,
    peerProto: null,
    peerSeenAt: 0,
    lastSyncAt: 0,
    lastDrift: 0,
    lastDriftAt: 0,
    lastResyncAt: 0,
    resyncingUntil: 0,
    errorRetries: null,
  };
let ytApiPromise = null,
  musicHeartbeatTimer = null,
  musicProgressTimer = null,
  musicWakeLock = null,
  musicHelloAt = 0,
  musicVolumeSendTimer = null,
  musicVolumeSendPending = !1;
const musicPendingAcks = new Map(),
  seenMusicMsgIds = new Set();
let musicMediaSessionHandlersSet = !1,
  musicLastMediaSessionAt = 0,
  musicLastMediaSessionSec = -1,
  musicSearchTimer = null,
  musicSearchLoading = !1,
  musicSearchNoCache = 0,
  musicLyricsLines = [],
  musicLyricsPlainLines = null,
  musicLyricsVideoId = null,
  musicLyricsLoadingFor = null,
  musicLyricsActiveIdx = -2,
  musicLyricsOpen = !1;
const musicSponsorCache = new Map(),
  musicSponsorFetching = new Set();
let wakeLock = null,
  keepAliveAudio = null,
  keepAliveUrl = null,
  micWatchdogTimer = null,
  micMutedTicks = 0,
  lastMicRecoveryAt = 0,
  recoverMicBusy = !1;
const CHAT_KEY_PREFIX = "duocall-chat-v1",
  CHAT_LIMIT = 200,
  CHAT_EMOJIS = [
    "😀",
    "😁",
    "😂",
    "🤣",
    "😊",
    "😍",
    "😘",
    "😎",
    "😢",
    "😭",
    "😡",
    "🤔",
    "😴",
    "🤗",
    "🤩",
    "🥳",
    "😇",
    "🙃",
    "😉",
    "😅",
    "👍",
    "👎",
    "🙏",
    "👏",
    "💪",
    "🤝",
    "❤️",
    "💔",
    "🔥",
    "✨",
    "🎉",
    "🎂",
    "☕",
    "🍕",
    "🌹",
    "🌙",
    "⚡",
    "💯",
    "✅",
    "❌",
  ],
  VIDEO_FILTERS = {
    none: "",
    warm: "sepia(0.25) saturate(1.25) hue-rotate(-8deg)",
    cool: "saturate(1.15) hue-rotate(18deg) brightness(1.05)",
    bw: "grayscale(1) contrast(1.08)",
    soft: "brightness(1.08) contrast(0.92) saturate(1.05) blur(0.4px)",
    vivid: "saturate(1.6) contrast(1.1) brightness(1.03)",
  };
let config = {
  myRole: "user1",
  autoRole: !0,
  roleSource: "manual",
  roomKey: "secret-call-room-99",
  // DIRECT-CALL (Option B): the paired friend's persistent device ID. Peer IDs
  // are device IDs now (not <room>-<role>), so there is no ID collision and no
  // user1/user2 auto-swap "search". Roles stay internal only for push topics.
  friendId: "",
  // NUMBER CALLING: this phone's own number, registered to the directory so
  // friends can call by number. Verified by neither OTP nor anything else.
  myNumber: "",
  studioAudio: !1,
  hdVoiceSeq: 0,
  hdVoiceTs: 0,
  hdVoiceBy: "",
  keepScreenAwake: !0,
  cameraMode: "front",
  cameraDeviceId: "",
  cameraQuality: "auto",
  audioRoute: "auto",
};
const p2pStatusDot = document.getElementById("p2pStatusDot"),
  p2pStatusText = document.getElementById("p2pStatusText"),
  partnerStatusDot = document.getElementById("partnerStatusDot"),
  partnerStatusText = document.getElementById("partnerStatusText"),
  networkBanner = document.getElementById("networkBanner"),
  networkBannerInner = document.getElementById("networkBannerInner"),
  networkBannerIcon = document.getElementById("networkBannerIcon"),
  networkBannerText = document.getElementById("networkBannerText"),
  partnerName = document.getElementById("partnerName"),
  callStateLabel = document.getElementById("callStateLabel"),
  callTimer = document.getElementById("callTimer"),
  callQuality = document.getElementById("callQuality"),
  qualityDot = document.getElementById("qualityDot"),
  qualityText = document.getElementById("qualityText"),
  bitratePanel = document.getElementById("bitratePanel"),
  bitrateTotal = document.getElementById("bitrateTotal"),
  bitrateAudio = document.getElementById("bitrateAudio"),
  bitrateVideo = document.getElementById("bitrateVideo"),
  bitrateData = document.getElementById("bitrateData"),
  bitrateGraph = document.getElementById("bitrateGraph"),
  localVideo = document.getElementById("localVideo"),
  remoteVideo = document.getElementById("remoteVideo"),
  localVideoContainer = document.getElementById("localVideoContainer"),
  pulseEffect = document.getElementById("pulseEffect"),
  toastMessage = document.getElementById("toastMessage"),
  dialControls = document.getElementById("dialControls"),
  activeControls = document.getElementById("activeControls"),
  cancelControls = document.getElementById("cancelControls"),
  btnCancelCall = document.getElementById("btnCancelCall"),
  incomingCallModal = document.getElementById("incomingCallModal"),
  incomingCallerName = document.getElementById("incomingCallerName"),
  btnStartVoiceCall = document.getElementById("btnStartVoiceCall"),
  btnStartVideoCall = document.getElementById("btnStartVideoCall"),
  btnAcceptCall = document.getElementById("btnAcceptCall"),
  btnDeclineCall = document.getElementById("btnDeclineCall"),
  btnEndCall = document.getElementById("btnEndCall"),
  btnToggleMic = document.getElementById("btnToggleMic"),
  btnToggleCam = document.getElementById("btnToggleCam"),
  btnFlipCam = document.getElementById("btnFlipCam"),
  micIcon = document.getElementById("micIcon"),
  camIcon = document.getElementById("camIcon"),
  setupModal = document.getElementById("setupModal"),
  audioRouteSelect = document.getElementById("audioRouteSelect"),
  callAudioStatus = document.getElementById("callAudioStatus"),
  retryBtBtn = document.getElementById("retryBtBtn"),
  toggleSetupModal = document.getElementById("toggleSetupModal"),
  closeSetupModal = document.getElementById("closeSetupModal"),
  roleMeBtn = document.getElementById("roleMeBtn"),
  roleFriendBtn = document.getElementById("roleFriendBtn"),
  sharedRoomKey = document.getElementById("sharedRoomKey"),
  myPairCode = document.getElementById("myPairCode"),
  copyPairCodeBtn = document.getElementById("copyPairCodeBtn"),
  friendPairCode = document.getElementById("friendPairCode"),
  pairFriendBtn = document.getElementById("pairFriendBtn"),
  pairStatus = document.getElementById("pairStatus"),
  dialNumberInput = document.getElementById("dialNumberInput"),
  dialNumberBtn = document.getElementById("dialNumberBtn"),
  dialNumberHint = document.getElementById("dialNumberHint"),
  myNumberInput = document.getElementById("myNumberInput"),
  registerNumberBtn = document.getElementById("registerNumberBtn"),
  numberRegStatus = document.getElementById("numberRegStatus"),
  saveSetupBtn = document.getElementById("saveSetupBtn"),
  shareLinkBtn = document.getElementById("shareLinkBtn"),
  btnSimulateIncoming = document.getElementById("btnSimulateIncoming"),
  btnTestNativeRing = document.getElementById("btnTestNativeRing"),
  btnBackgroundFix = document.getElementById("btnBackgroundFix"),
  bgStatusLine = document.getElementById("bgStatusLine"),
  pushDiagLine = document.getElementById("pushDiagLine"),
  enableNotificationsBtn = document.getElementById("enableNotificationsBtn"),
  notificationStatus = document.getElementById("notificationStatus"),
  installAppBtn = document.getElementById("installAppBtn"),
  hdVoiceBtn = document.getElementById("hdVoiceBtn"),
  keepAwakeBtn = document.getElementById("keepAwakeBtn"),
  historyBtn = document.getElementById("historyBtn"),
  historyModal = document.getElementById("historyModal"),
  historyList = document.getElementById("historyList"),
  closeHistoryModal = document.getElementById("closeHistoryModal"),
  clearHistoryBtn = document.getElementById("clearHistoryBtn"),
  btnToggleSpeaker = document.getElementById("btnToggleSpeaker"),
  speakerIcon = document.getElementById("speakerIcon"),
  btnOpenEffects = document.getElementById("btnOpenEffects"),
  btnSnapshot = document.getElementById("btnSnapshot"),
  effectsPanel = document.getElementById("effectsPanel"),
  closeEffectsPanel = document.getElementById("closeEffectsPanel"),
  applyEffectsBtn = document.getElementById("applyEffectsBtn"),
  filterChips = document.getElementById("filterChips"),
  voiceChips = document.getElementById("voiceChips"),
  swipeHint = document.getElementById("swipeHint"),
  cameraSourceChips = document.getElementById("cameraSourceChips"),
  cameraQualityChips = document.getElementById("cameraQualityChips"),
  cameraDeviceSelect = document.getElementById("cameraDeviceSelect"),
  torchToggleBtn = document.getElementById("torchToggleBtn"),
  cameraStatus = document.getElementById("cameraStatus"),
  openCameraTestBtn = document.getElementById("openCameraTestBtn"),
  cameraTestModal = document.getElementById("cameraTestModal"),
  cameraTestVideo = document.getElementById("cameraTestVideo"),
  cameraTestStatus = document.getElementById("cameraTestStatus"),
  cameraTestSourceChips = document.getElementById("cameraTestSourceChips"),
  cameraTestQualityChips = document.getElementById("cameraTestQualityChips"),
  cameraTestDeviceSelect = document.getElementById("cameraTestDeviceSelect"),
  cameraTestTorchBtn = document.getElementById("cameraTestTorchBtn"),
  closeCameraTestBtn = document.getElementById("closeCameraTestBtn"),
  cameraTestDoneBtn = document.getElementById("cameraTestDoneBtn"),
  chatBtn = document.getElementById("chatBtn"),
  chatUnreadBadge = document.getElementById("chatUnreadBadge"),
  chatModal = document.getElementById("chatModal"),
  closeChatBtn = document.getElementById("closeChatBtn"),
  chatPip = document.getElementById("chatPip"),
  chatPipVideo = document.getElementById("chatPipVideo"),
  musicPip = document.getElementById("musicPip"),
  musicPipVideo = document.getElementById("musicPipVideo"),
  clearChatBtn = document.getElementById("clearChatBtn"),
  chatPartnerName = document.getElementById("chatPartnerName"),
  chatPartnerStatus = document.getElementById("chatPartnerStatus"),
  chatMessagesEl = document.getElementById("chatMessages"),
  chatActionMenu = document.getElementById("chatActionMenu"),
  chatReactionBar = document.getElementById("chatReactionBar"),
  chatReplyBar = document.getElementById("chatReplyBar"),
  emojiPanel = document.getElementById("emojiPanel"),
  emojiGrid = document.getElementById("emojiGrid"),
  btnEmoji = document.getElementById("btnEmoji"),
  chatInput = document.getElementById("chatInput"),
  btnSendChat = document.getElementById("btnSendChat"),
  musicTopBtn = document.getElementById("musicTopBtn"),
  musicTopBadge = document.getElementById("musicTopBadge"),
  musicCallBtn = document.getElementById("musicCallBtn"),
  musicCallBadge = document.getElementById("musicCallBadge"),
  musicRoom = document.getElementById("musicRoom"),
  closeMusicBtn = document.getElementById("closeMusicBtn"),
  musicLeaveBtn = document.getElementById("musicLeaveBtn"),
  musicResyncBtn = document.getElementById("musicResyncBtn"),
  musicDirectFileBtn = document.getElementById("musicDirectFileBtn"),
  musicSyncStatus = document.getElementById("musicSyncStatus"),
  musicPlayerFrame = document.getElementById("musicPlayerFrame"),
  musicDirectFrame = document.getElementById("musicDirectFrame"),
  musicDirectVideo = document.getElementById("musicDirectVideo"),
  musicDirectArt = document.getElementById("musicDirectArt"),
  musicDirectIcon = document.getElementById("musicDirectIcon"),
  musicDirectLabel = document.getElementById("musicDirectLabel"),
  musicPlayerPlaceholder = document.getElementById("musicPlayerPlaceholder"),
  musicTapOverlay = document.getElementById("musicTapOverlay"),
  musicTapBtn = document.getElementById("musicTapBtn"),
  musicUnmuteBubble = document.getElementById("musicUnmuteBubble"),
  musicNowTitle = document.getElementById("musicNowTitle"),
  musicNowMeta = document.getElementById("musicNowMeta"),
  dcMusicAmbient = document.getElementById("dcMusicAmbient"),
  dcMusicAmbientImg = document.getElementById("dcMusicAmbientImg"),
  dcMusicArtBlur = document.getElementById("musicDirectArtBlur"),
  dcMusicPill = document.getElementById("dcMusicPill"),
  dcMusicPillBody = document.getElementById("dcMusicPillBody"),
  dcMusicPillArt = document.getElementById("dcMusicPillArt"),
  dcMusicPillTitle = document.getElementById("dcMusicPillTitle"),
  dcMusicPillIcon = document.getElementById("dcMusicPillIcon"),
  musicTimeNow = document.getElementById("musicTimeNow"),
  musicTimeTotal = document.getElementById("musicTimeTotal"),
  musicSeek = document.getElementById("musicSeek"),
  musicPlayBtn = document.getElementById("musicPlayBtn"),
  musicPlayIcon = document.getElementById("musicPlayIcon"),
  musicPrevBtn = document.getElementById("musicPrevBtn"),
  musicNextBtn = document.getElementById("musicNextBtn"),
  musicBack5Btn = document.getElementById("musicBack5Btn"),
  musicFwd5Btn = document.getElementById("musicFwd5Btn"),
  musicMuteBtn = document.getElementById("musicMuteBtn"),
  musicMuteIcon = document.getElementById("musicMuteIcon"),
  musicVolume = document.getElementById("musicVolume"),
  musicQueueList = document.getElementById("musicQueueList"),
  musicQueueCount = document.getElementById("musicQueueCount"),
  musicClearBtn = document.getElementById("musicClearBtn"),
  musicLinkInput = document.getElementById("musicLinkInput"),
  musicAddBtn = document.getElementById("musicAddBtn"),
  musicSearchInput = document.getElementById("musicSearchInput"),
  musicSearchBtn = document.getElementById("musicSearchBtn"),
  musicSearchResults = document.getElementById("musicSearchResults"),
  musicLyricsBtn = document.getElementById("musicLyricsBtn"),
  musicLyrics = document.getElementById("musicLyrics"),
  musicSkipBtn = document.getElementById("musicSkipBtn"),
  musicSponsorNote = document.getElementById("musicSponsorNote");
function sanitizeRoomKey(e) {
  return (
    String(e || "")
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-+|-+$/g, "") || "secret-call-room-99"
  );
}
const CONFIG_KEY = "duocall-config-v1";
function loadSavedConfig() {
  try {
    const e = JSON.parse(localStorage.getItem(CONFIG_KEY) || "null");
    if (!e) return;
    (("user1" !== e.myRole && "user2" !== e.myRole) ||
      (config.myRole = e.myRole),
      "boolean" == typeof e.autoRole && (config.autoRole = e.autoRole),
      "auto" === e.roleSource && (config.roleSource = "auto"),
      e.roomKey && (config.roomKey = sanitizeRoomKey(e.roomKey)),
      "string" == typeof e.friendId && (config.friendId = e.friendId),
      "string" == typeof e.myNumber && (config.myNumber = e.myNumber),
      "boolean" == typeof e.studioAudio && (config.studioAudio = e.studioAudio),
      "number" == typeof e.hdVoiceSeq && (config.hdVoiceSeq = e.hdVoiceSeq),
      "number" == typeof e.hdVoiceTs && (config.hdVoiceTs = e.hdVoiceTs),
      "string" == typeof e.hdVoiceBy && (config.hdVoiceBy = e.hdVoiceBy),
      "boolean" == typeof e.keepScreenAwake &&
        (config.keepScreenAwake = e.keepScreenAwake),
      ("front" !== e.cameraMode &&
        "rear" !== e.cameraMode &&
        "device" !== e.cameraMode) ||
        (config.cameraMode = e.cameraMode),
      "string" == typeof e.cameraDeviceId &&
        (config.cameraDeviceId = e.cameraDeviceId),
      ["auto", "480p", "720p", "1080p"].includes(e.cameraQuality) &&
        (config.cameraQuality = e.cameraQuality),
      ["auto", "bt", "phone", "speaker"].includes(e.audioRoute) &&
        (config.audioRoute = e.audioRoute));
  } catch (e) {}
}
function saveConfig() {
  try {
    localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
  } catch (e) {}
}
function checkUrlParams() {
  loadSavedConfig();
  const e = new URLSearchParams(window.location.search),
    t = e.get("role"),
    a = e.get("room"),
    f = e.get("friend");
  (("user1" !== t && "user2" !== t) || (config.myRole = t),
    a && (config.roomKey = sanitizeRoomKey(a)),
    // DIRECT-CALL: an invite link carries the sharer's device ID. Pair with it
    // directly instead of deriving a peer ID from room+role.
    f && /^[A-Za-z0-9_-]{4,64}$/.test(f) && (config.friendId = f),
    saveConfig(),
    syncNativePushTopic(),
    (sharedRoomKey.value = config.roomKey),
    updateRoleUI(),
    updateHdVoiceUI(),
    updateKeepAwakeUI(),
    updateCallAudioUI(),
    syncCameraStateFromConfig(),
    refreshCameraDevices());
}
function updateRoleUI() {
  "user1" === config.myRole
    ? ((roleMeBtn.className =
        "py-2.5 rounded-xl text-xs font-bold transition bg-emerald-600 text-white"),
      (roleFriendBtn.className =
        "py-2.5 rounded-xl text-xs font-bold transition text-gray-400 hover:text-white"),
      (partnerName.innerText = "Friend"),
      (incomingCallerName.innerText = "Friend"),
      chatPartnerName && (chatPartnerName.innerText = "Friend"))
    : ((roleFriendBtn.className =
        "py-2.5 rounded-xl text-xs font-bold transition bg-emerald-600 text-white"),
      (roleMeBtn.className =
        "py-2.5 rounded-xl text-xs font-bold transition text-gray-400 hover:text-white"),
      (partnerName.innerText = "User 1"),
      (incomingCallerName.innerText = "User 1"),
      chatPartnerName && (chatPartnerName.innerText = "User 1"));
}
function updateHdVoiceUI() {
  if (!hdVoiceBtn) return;
  const e = !0 === config.studioAudio;
  ((hdVoiceBtn.className = e
    ? "px-2 py-1.5 rounded-full bg-emerald-600 hover:bg-emerald-500 active:scale-95 text-white text-[10px] font-bold tracking-wide transition shadow-md shadow-emerald-900/40"
    : "px-2 py-1.5 rounded-full bg-zinc-800 hover:bg-zinc-700 active:scale-95 text-gray-400 text-[10px] font-bold tracking-wide transition"),
    (hdVoiceBtn.title = e
      ? "HD Voice: ON (this phone)"
      : "HD Voice: OFF (this phone)"));
}
function hdVoicePayload() {
  return {
    type: "hd-voice",
    active: !0 === config.studioAudio,
    seq: Number(config.hdVoiceSeq) || 0,
    ts: Number(config.hdVoiceTs) || 0,
    by: config.hdVoiceBy || "",
    room: config.roomKey,
  };
}
function hdVoiceIncomingWins(e) {
  const t = Number(e.seq) || 0,
    a = Number(config.hdVoiceSeq) || 0;
  if (t !== a) return t > a;
  const i = Number(e.ts) || 0,
    n = Number(config.hdVoiceTs) || 0;
  return i !== n ? i > n : String(e.by || "") > String(config.hdVoiceBy || "");
}
function applyRemoteHdVoice(e) {
  if (!e || "boolean" != typeof e.active) return;
  if (!hdVoiceIncomingWins(e)) return;
  ((config.hdVoiceSeq = Number(e.seq) || 0),
    (config.hdVoiceTs = Number(e.ts) || 0),
    (config.hdVoiceBy = String(e.by || "")),
    saveConfig(),
    updateHdVoiceUI());
}
function broadcastHdVoice() {
  const e = hdVoicePayload();
  let t = !1;
  for (const a of presenceConns)
    if (a && a.open)
      try {
        (a.send(e), (t = !0));
      } catch (e) {}
  if (controlConn && controlConn.open)
    try {
      (controlConn.send(e), (t = !0));
    } catch (e) {}
  return (t || sendControl(e), t);
}
function updateKeepAwakeUI() {
  keepAwakeBtn &&
    (!1 === config.keepScreenAwake
      ? (keepAwakeBtn.innerHTML =
          '<i class="fa-solid fa-mobile-screen-button mr-1"></i> Keep Screen Awake: OFF')
      : (keepAwakeBtn.innerHTML =
          '<i class="fa-solid fa-mobile-screen-button mr-1"></i> Keep Screen Awake: ON'));
}
function playRingtone() {
  (stopRingtone(), startVibration());
  try {
    const e = window.AudioContext || window.webkitAudioContext;
    ((audioContext = new e({ latencyHint: "interactive" })),
      "suspended" === audioContext.state &&
        audioContext.resume().catch(() => {}));
    const t = () => {
      if (!audioContext || "closed" === audioContext.state) return;
      const e = audioContext.createOscillator(),
        t = audioContext.createOscillator(),
        a = audioContext.createGain();
      ((e.type = "sine"),
        (t.type = "sine"),
        (e.frequency.value = 440),
        (t.frequency.value = 480),
        a.gain.setValueAtTime(0.001, audioContext.currentTime),
        a.gain.exponentialRampToValueAtTime(
          0.2,
          audioContext.currentTime + 0.05,
        ),
        a.gain.exponentialRampToValueAtTime(
          0.001,
          audioContext.currentTime + 1.2,
        ),
        e.connect(a),
        t.connect(a),
        a.connect(audioContext.destination),
        e.start(),
        t.start(),
        e.stop(audioContext.currentTime + 1.3),
        t.stop(audioContext.currentTime + 1.3));
    };
    (t(), (ringInterval = setInterval(t, 3e3)));
  } catch (e) {
    console.warn("Audio Context init waiting for user gesture:", e);
  }
}
function stopRingtone() {
  (stopVibration(),
    ringInterval && (clearInterval(ringInterval), (ringInterval = null)),
    audioContext &&
      "closed" !== audioContext.state &&
      (audioContext.close(), (audioContext = null)));
}
function startVibration() {
  if ((stopVibration(), !("vibrate" in navigator))) return;
  const e = [600, 350, 600, 350, 600];
  try {
    (navigator.vibrate(e),
      (vibrationInterval = setInterval(() => navigator.vibrate(e), 6500)));
  } catch (e) {
    console.warn("Vibration failed:", e);
  }
}
function stopVibration() {
  if (
    (vibrationInterval &&
      (clearInterval(vibrationInterval), (vibrationInterval = null)),
    "vibrate" in navigator)
  )
    try {
      navigator.vibrate(0);
    } catch (e) {}
}
function updateNotificationStatus() {
  if (
    !("Notification" in window) ||
    "function" != typeof Notification.requestPermission
  )
    return (
      (notificationStatus.innerText = "Notifications: not supported"),
      void enableNotificationsBtn.classList.add("hidden")
    );
  (enableNotificationsBtn.classList.remove("hidden"),
    "granted" === Notification.permission
      ? ((notificationStatus.innerText = "Notifications: enabled"),
        (enableNotificationsBtn.innerHTML =
          '<i class="fa-solid fa-bell mr-1"></i> Call Notifications Enabled'))
      : "denied" === Notification.permission
        ? ((notificationStatus.innerText =
            "Notifications: blocked in browser settings"),
          (enableNotificationsBtn.innerHTML =
            '<i class="fa-solid fa-bell-slash mr-1"></i> Notifications Blocked'))
        : ((notificationStatus.innerText = "Notifications: not enabled"),
          (enableNotificationsBtn.innerHTML =
            '<i class="fa-solid fa-bell mr-1"></i> Enable Call Notifications')));
}
async function requestNotifications() {
  if (
    "Notification" in window &&
    "function" == typeof Notification.requestPermission
  )
    try {
      const e = await Notification.requestPermission();
      if ((updateNotificationStatus(), "granted" === e)) {
        showToast(
          (await syncPushSubscription())
            ? "Background call notifications enabled"
            : "Notifications enabled (app open only)",
        );
      } else showToast("Notification permission denied");
    } catch (e) {
      (console.warn("Notification permission error:", e),
        showToast("Could not enable notifications"));
    }
  else showToast("Notifications are not supported here");
}
const PUSH_RELAY = "https://ntfy.sh",
  PUSH_TOPIC_PREFIX = "duocall2";
let ntfyConfigPromise = null;
function base64UrlToUint8Array(e) {
  const t = (e + "=".repeat((4 - (e.length % 4)) % 4))
      .replace(/-/g, "+")
      .replace(/_/g, "/"),
    a = atob(t),
    i = new Uint8Array(a.length);
  for (let e = 0; e < a.length; e++) i[e] = a.charCodeAt(e);
  return i;
}
function bufferToBase64Url(e) {
  const t = new Uint8Array(e);
  let a = "";
  for (let e = 0; e < t.length; e++) a += String.fromCharCode(t[e]);
  return btoa(a).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
async function getNtfyPushPublicKey() {
  return (
    ntfyConfigPromise ||
      (ntfyConfigPromise = fetch(`${PUSH_RELAY}/v1/config`, {
        cache: "no-store",
      })
        .then((e) => {
          if (!e.ok) throw new Error(`ntfy config HTTP ${e.status}`);
          return e.json();
        })
        .then((e) => {
          if (!e || !e.web_push_public_key)
            throw new Error("ntfy web push public key missing");
          return e.web_push_public_key;
        })
        .catch((e) => {
          throw ((ntfyConfigPromise = null), e);
        })),
    ntfyConfigPromise
  );
}
async function getPushTopic(e = config.myRole, t = config.roomKey) {
  const n = `duocall-push-v1:${t}:${e}`;
  try {
    if (window.crypto && window.crypto.subtle && window.TextEncoder) {
      const e = await window.crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(n),
      );
      return `duocall2-${Array.from(new Uint8Array(e))
        .slice(0, 16)
        .map((e) => e.toString(16).padStart(2, "0"))
        .join("")}`;
    }
  } catch (e) {}
  let a = 2166136261;
  for (let r = 0; r < n.length; r++)
    ((a ^= n.charCodeAt(r)), (a = Math.imul(a, 16777619)));
  return `duocall2-${(a >>> 0).toString(36)}-${e}`;
}

function getDeviceId() {
  // Native APK: ANDROID_ID-backed id stored in native prefs — survives app
  // data clear / reinstall. Migrate an existing localStorage code once so a
  // current pairing keeps working after this update.
  try {
    const native = window.DuoCallNative;
    if (
      native &&
      typeof native.platform === "function" &&
      native.platform() === "android-apk" &&
      typeof native.getDeviceId === "function"
    ) {
      let id = native.getDeviceId();
      if (typeof id === "string" && id.length > 0) {
        const stored = localStorage.getItem("duocall-device-id-v1");
        if (stored && stored !== id && typeof native.adoptDeviceId === "function") {
          try {
            native.adoptDeviceId(stored);
          } catch (err) {}
          id = native.getDeviceId() || stored;
        }
        try {
          localStorage.setItem("duocall-device-id-v1", id);
        } catch (err) {}
        return id;
      }
    }
  } catch (err) {}
  // Web / TV fallback (no native bridge) — unchanged behaviour.
  let e = localStorage.getItem("duocall-device-id-v1");
  if (!e) {
    e = "dc-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
    try {
      localStorage.setItem("duocall-device-id-v1", e);
    } catch (e) {}
  }
  return e;
}
function isNativeApk() {
  try {
    const n = window.DuoCallNative;
    return !!(
      n &&
      typeof n.platform === "function" &&
      n.platform() === "android-apk"
    );
  } catch (e) {
    return !1;
  }
}
let nativeTopicSeq = 0;
function syncNativePushTopic() {
  const seq = ++nativeTopicSeq;
  const role = config.myRole;
  const room = config.roomKey;
  const deviceId = getDeviceId();
  const native = window.DuoCallNative;
  // Set both role topics natively and synchronously so the listener is updated
  // even if the app is swiped before the async SHA digest finishes.
  if (native && "function" == typeof native.setPushContext) {
    try {
      native.setPushContext(room, role, deviceId);
    } catch (e) {}
  }
  refreshNativePresence();
  // Asynchronous confirmation (matches the web-push topic algorithm exactly).
  (async () => {
    try {
      const topic = await getPushTopic(role, room);
      if (seq !== nativeTopicSeq) return;
      if (native && "function" == typeof native.setPushTopic) {
        native.setPushTopic(topic);
      }
    } catch (e) {}
  })();
}
async function syncPushSubscription() {
  syncNativePushTopic();
  // APK: the native MQTT/ntfy listener (started by syncNativePushTopic) owns
  // call push and ringtone. Web Push + Service Worker notifications are only
  // for the browser / TV build — subscribing here would double-notify.
  if (isNativeApk()) {
    notificationStatus.innerText = "Notifications: native background calls ready";
    enableNotificationsBtn.innerHTML =
      '<i class="fa-solid fa-bell mr-1"></i> Background Notifications Enabled';
    // Purani install ki Web Push subscription hata do — warna SW aur native
    // dono notification bhejenge. Best-effort, failure ignorable.
    try {
      (async () => {
        if (!("serviceWorker" in navigator)) return;
        const reg = await navigator.serviceWorker.ready;
        const sub = reg.pushManager && (await reg.pushManager.getSubscription());
        if (!sub) return;
        await sub.unsubscribe();
        try {
          await fetch(`${PUSH_RELAY}/v1/webpush`, {
            method: "DELETE",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ endpoint: sub.endpoint }),
          });
        } catch (err) {}
      })();
    } catch (e) {}
    return !0;
  }
  if (!("Notification" in window) || "granted" !== Notification.permission)
    return !1;
  if (!("serviceWorker" in navigator) || !("PushManager" in window))
    return (
      (notificationStatus.innerText =
        "Notifications: background push not supported"),
      !1
    );
  try {
    const e = await navigator.serviceWorker.ready;
    if (!e.pushManager)
      return (
        (notificationStatus.innerText =
          "Notifications: background push not supported"),
        !1
      );
    const t = await getNtfyPushPublicKey();
    let a = await e.pushManager.getSubscription();
    if (a) {
      (a.options && a.options.applicationServerKey
        ? bufferToBase64Url(a.options.applicationServerKey)
        : "") !== t && (await a.unsubscribe(), (a = null));
    }
    a ||
      (a = await e.pushManager.subscribe({
        userVisibleOnly: !0,
        applicationServerKey: base64UrlToUint8Array(t),
      }));
    const i = a.getKey("p256dh"),
      n = a.getKey("auth");
    if (!i || !n) throw new Error("Push subscription keys missing");
    const c = await getPushTopic(),
      o = await fetch(`${PUSH_RELAY}/v1/webpush`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          endpoint: a.endpoint,
          p256dh: bufferToBase64Url(i),
          auth: bufferToBase64Url(n),
          topics: [c],
        }),
      });
    if (!o.ok) throw new Error(`ntfy subscription HTTP ${o.status}`);
    try {
      localStorage.setItem("duocall-push-topic-v1", c);
    } catch (e) {}
    return (
      (notificationStatus.innerText = "Notifications: background calls ready"),
      (enableNotificationsBtn.innerHTML =
        '<i class="fa-solid fa-bell mr-1"></i> Background Notifications Enabled'),
      !0
    );
  } catch (e) {
    return (
      console.warn("Background push setup failed:", e),
      (notificationStatus.innerText =
        "Notifications: enabled, background push not ready"),
      !1
    );
  }
}
var pushedCallIds = Object.create(null);
function rememberPushedCall(callId) {
  if (!callId) return;
  pushedCallIds[callId] = Date.now();
  var ids = Object.keys(pushedCallIds);
  if (ids.length > 20) {
    ids
      .sort(function (a, b) { return pushedCallIds[a] - pushedCallIds[b]; })
      .slice(0, ids.length - 20)
      .forEach(function (k) { delete pushedCallIds[k]; });
  }
}
async function notifyRemoteCall(e, t) {
  if (!navigator.onLine || "function" != typeof fetch) return !1;
  let a = null;
  try {
    const i = "user1" === config.myRole ? "user2" : "user1",
      n = await getPushTopic(i),
      c = new URL(window.location.origin + window.location.pathname);
    // DIRECT-CALL: notification click carries my device ID so the callee can
    // pair to me instantly even on a fresh install.
    (c.searchParams.set("friend", getDeviceId()),
      c.searchParams.set("role", i),
      c.searchParams.set("room", config.roomKey),
      c.searchParams.set("incoming", e),
      t && c.searchParams.set("video", "1"));
    const o = "user1" === config.myRole ? "User 1" : "Friend",
      r = new AbortController(),
      d = getDeviceId();
    const pushBody = {
      topic: n,
      kind: "call",
      callId: e,
      title: t ? "Incoming video call" : "Incoming voice call",
      message: `${o} is calling you on DuoCall`,
      priority: 5,
      tags: ["telephone_receiver"],
      click: c.toString(),
      deviceId: d,
      targetRole: i,
      room: config.roomKey,
      time: Math.floor(Date.now() / 1e3),
    };

    // In the APK, publish over the already-open MQTT connection first (no
    // 250/day ntfy limit). The native side returns false if MQTT isn't ready,
    // in which case we fall back to ntfy below. Both paths share callId dedup.
    let mqttOk = !1;
    const native = window.DuoCallNative;
    if (native && "function" == typeof native.publishMqttCall) {
      try {
        mqttOk = !!native.publishMqttCall(i, JSON.stringify(pushBody));
      } catch (err) {}
    }

    let ok = mqttOk;
    if (!ok) {
      a = setTimeout(() => r.abort(), 4e3);
      ok = (
        await fetch(`${PUSH_RELAY}/`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(pushBody),
          signal: r.signal,
        })
      ).ok;
    }
    if (ok) rememberPushedCall(e);
    return ok;
  } catch (e) {
    return (console.warn("Call notification push failed:", e), !1);
  } finally {
    a && clearTimeout(a);
  }
}
/**
 * Tells the callee that this call is over. Without it a callee whose WebView
 * was destroyed keeps ringing for up to a minute after the caller already
 * gave up, and every retry adds another notification.
 */
function notifyRemoteCancel(callId) {
  try {
    if (!callId || !pushedCallIds[callId]) return;
    delete pushedCallIds[callId];
    if (!navigator.onLine || "function" != typeof fetch) return;
    const i = "user1" === config.myRole ? "user2" : "user1",
      d = getDeviceId();
    const cancelBody = {
      kind: "cancel",
      callId: callId,
      title: "Call ended",
      message: "DuoCall call ended",
      priority: 5,
      deviceId: d,
      targetRole: i,
      room: config.roomKey,
    };
    // Cancel over MQTT first (APK), then ntfy fallback. High priority so the
    // callee's ringtone stops immediately even if its WebView is backgrounded.
    let mqttOk = !1;
    const native = window.DuoCallNative;
    if (native && "function" == typeof native.publishMqttCall) {
      try {
        mqttOk = !!native.publishMqttCall(i, JSON.stringify(cancelBody));
      } catch (err) {}
    }
    if (mqttOk) return;
    getPushTopic(i)
      .then(function (topic) {
        if (!topic) return;
        const ctl = new AbortController();
        const timer = setTimeout(function () {
          try { ctl.abort(); } catch (e) {}
        }, 2500);
        cancelBody.topic = topic;
        fetch(`${PUSH_RELAY}/`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(cancelBody),
          signal: ctl.signal,
        })
          .catch(function () {})
          .then(function () { clearTimeout(timer); });
      })
      .catch(function () {});
  } catch (e) {}
}
async function handleServiceWorkerMessage(e) {
  const t = e.data;
  if (
    t &&
    "duocall-notification-click" === t.type &&
    t.url &&
    !(currentCall || reconnectState || isStartingCall)
  )
    try {
      const e = new URL(t.url),
        a = e.searchParams.get("role"),
        i = e.searchParams.get("room");
      let n = !1;
      if (
        (("user1" !== a && "user2" !== a) ||
          a === config.myRole ||
          ((config.myRole = a), (n = !0)),
        i)
      ) {
        const e = sanitizeRoomKey(i);
        e !== config.roomKey &&
          ((config.roomKey = e), (sharedRoomKey.value = e), (n = !0));
      }
      (setupModal.classList.add("hidden"),
        n
          ? (saveConfig(),
            updateRoleUI(),
            initPeer(),
            syncPushSubscription(),
            showToast("Switching to incoming call..."))
          : (peer && peerReady) || initPeer());
    } catch (e) {
      console.warn("Notification click handling failed:", e);
    }
}
async function showIncomingNotification() {
  // APK posts the incoming-call notification natively via showIncomingCall().
  if (isNativeApk()) return;
  if (!("Notification" in window) || "granted" !== Notification.permission)
    return;
  const e = {
    body: `${incomingCallerName.innerText} is calling you`,
    icon: "icon-192.png",
    badge: "icon-192.png",
    tag: "incoming-call",
    renotify: !0,
    requireInteraction: !0,
    silent: !1,
    vibrate: [600, 350, 600, 350, 600],
    data: { url: window.location.href },
  };
  try {
    if ("serviceWorker" in navigator) {
      const t = await navigator.serviceWorker.ready;
      await t.showNotification("Incoming DuoCall", e);
    } else new Notification("Incoming DuoCall", e);
  } catch (e) {
    console.warn("Incoming notification failed:", e);
  }
}
async function closeIncomingNotification() {
  notifyNativeIncomingEnded();
  if (isNativeApk()) return;
  if ("serviceWorker" in navigator)
    try {
      const e = await navigator.serviceWorker.ready;
      (await e.getNotifications({ tag: "incoming-call" })).forEach((e) =>
        e.close(),
      );
    } catch (e) {}
}
let pipSwapped = !1,
  pipDrag = null;
function getPipParent() {
  return localVideoContainer && localVideoContainer.parentElement;
}
function clampPipPosition(e, t) {
  const a = getPipParent();
  if (!a) return { x: e, y: t };
  const i = localVideoContainer.offsetWidth || 105,
    n = localVideoContainer.offsetHeight || 145,
    c = Math.max(0, a.clientWidth - i - 8),
    o = Math.max(0, a.clientHeight - n - 8);
  return { x: Math.min(Math.max(8, e), c), y: Math.min(Math.max(8, t), o) };
}
function restorePipPosition() {
  try {
    const e = JSON.parse(localStorage.getItem("duocall-pip-pos") || "null");
    if (e && "number" == typeof e.x) {
      const t = clampPipPosition(e.x, e.y);
      ((localVideoContainer.style.left = t.x + "px"),
        (localVideoContainer.style.top = t.y + "px"),
        (localVideoContainer.style.right = "auto"));
    } else
      ((localVideoContainer.style.left = "auto"),
        (localVideoContainer.style.top = ""),
        (localVideoContainer.style.right = ""));
  } catch (e) {}
}
function savePipPosition() {
  try {
    const e = localVideoContainer.getBoundingClientRect(),
      t = getPipParent();
    if (!t) return;
    const a = t.getBoundingClientRect();
    localStorage.setItem(
      "duocall-pip-pos",
      JSON.stringify({ x: e.left - a.left, y: e.top - a.top }),
    );
  } catch (e) {}
}
function swapPipVideo() {
  try {
    const e = localVideo.srcObject,
      t = remoteVideo.srcObject;
    ((localVideo.srcObject = t), (remoteVideo.srcObject = e));
    const a = localVideo.muted,
      i = remoteVideo.muted;
    ((localVideo.muted = i),
      (remoteVideo.muted = a),
      (pipSwapped = !pipSwapped),
      applyMirrorClasses(),
      showToast(
        pipSwapped
          ? "Aap bade dikh rahe ho — tap se chhota karo"
          : "Friend bade dikhega — tap se badlo",
      ));
    try {
      (localVideo.play().catch(() => {}), remoteVideo.play().catch(() => {}));
    } catch (e) {}
  } catch (e) {}
}
function setupPipDrag() {
  if (!localVideoContainer) return;
  (restorePipPosition(),
    (localVideoContainer.style.cursor = "grab"),
    localVideoContainer.addEventListener("pointerdown", (e) => {
      try {
        const t = localVideoContainer.getBoundingClientRect(),
          a = getPipParent();
        if (!a) return;
        a.getBoundingClientRect();
        pipDrag = {
          dx: e.clientX - t.left,
          dy: e.clientY - t.top,
          moved: !1,
          startX: e.clientX,
          startY: e.clientY,
          pid: e.pointerId,
        };
        try {
          localVideoContainer.setPointerCapture(e.pointerId);
        } catch (e) {}
        ((localVideoContainer.style.cursor = "grabbing"), e.preventDefault());
      } catch (e) {}
    }),
    localVideoContainer.addEventListener("pointermove", (e) => {
      if (pipDrag)
        try {
          const t = e.clientX - pipDrag.startX,
            a = e.clientY - pipDrag.startY;
          if ((Math.hypot(t, a) > 5 && (pipDrag.moved = !0), !pipDrag.moved))
            return;
          const i = getPipParent().getBoundingClientRect(),
            n = e.clientX - i.left - pipDrag.dx,
            c = clampPipPosition(n, e.clientY - i.top - pipDrag.dy);
          ((localVideoContainer.style.left = c.x + "px"),
            (localVideoContainer.style.top = c.y + "px"),
            (localVideoContainer.style.right = "auto"));
        } catch (e) {}
    }));
  (localVideoContainer.addEventListener("pointerup", (e) => {
    if (!pipDrag) return;
    const t = pipDrag.moved;
    pipDrag = null;
    try {
      localVideoContainer.style.cursor = "grab";
    } catch (e) {}
    t ? savePipPosition() : swapPipVideo();
  }),
    localVideoContainer.addEventListener("pointercancel", () => {
      pipDrag = null;
      try {
        localVideoContainer.style.cursor = "grab";
      } catch (e) {}
    }),
    localVideoContainer.addEventListener("dblclick", (e) => {
      e.preventDefault();
    }));
}
/* Heavy-effect guard: while a full-screen overlay is open the call screen
   behind it is not worth repainting. The avatar ripple, the spectrum bars and
   the pulsing status dots used to keep running at 60fps underneath the music
   and settings tabs — that is what made scrolling there stutter in the APK. */
var dcOverlayOpen = false;
(function dcWatchOverlays() {
  var ids = ["musicRoom", "setupModal", "historyModal", "chatModal",
             "debugModal", "effectsPanel", "cameraTestModal", "photoViewer",
             "incomingCallModal"];
  var tick = function () {
    try {
      var open = false;
      for (var k = 0; k < ids.length; k++) {
        var el = document.getElementById(ids[k]);
        if (el && el.getClientRects().length) { open = true; break; }
      }
      if (open !== dcOverlayOpen) {
        dcOverlayOpen = open;
        document.documentElement.classList.toggle("dc-fx-paused", open);
      }
    } catch (e) {}
  };
  setInterval(tick, 500);
  try { document.addEventListener("visibilitychange", tick); } catch (e) {}
})();

function dcShowApkVersion() {
  try {
    const line = document.getElementById("apkVersionLine");
    if (!line) return;
    const native = window.DuoCallNative;
    if (!native) {
      line.textContent = "Web version";
      return;
    }
    if (typeof native.getApkVersion !== "function") {
      line.textContent = "APK build is older than v1.4.17";
      return;
    }
    line.textContent = String(native.getApkVersion() || "");
  } catch (e) {}
}

function setupVisualizer(e) {
  stopVisualizer();
  let t = null;
  try {
    ((t = new (window.AudioContext || window.webkitAudioContext)({
        latencyHint: "interactive",
      })),
      (visualizerContext = t));
    const a = t.createAnalyser();
    (t.createMediaStreamSource(e).connect(a),
      (a.fftSize = 32),
      "suspended" === t.state && t.resume().catch(() => {}));
    const i = a.frequencyBinCount,
      n = new Uint8Array(i),
      c = document.querySelectorAll("#audioSpectrum .bar");
    let dcFrames = 0,
      dcLoud = !1,
      dcIdle = !1;
    !(function e() {
      animFrameId = requestAnimationFrame(e);
      // ~15fps is plenty for five bars and leaves the frame budget to scroll.
      if ((dcFrames = (dcFrames + 1) % 4)) return;
      if (
        document.hidden ||
        dcOverlayOpen ||
        document.documentElement.classList.contains("dc-lite")
      ) {
        if (!dcIdle) {
          ((dcIdle = !0), (dcLoud = !1));
          c.forEach(function (el) {
            el.style.height = "6px";
          });
          pulseEffect.classList.remove("voice-pulse");
        }
        return;
      }
      dcIdle = !1;
      a.getByteFrequencyData(n);
      let t = 0;
      for (let e = 0; e < c.length; e++) {
        const a = n[e] || 0;
        t += a;
        const i = Math.max(6, (a / 255) * 28);
        c[e].style.height = `${i}px`;
      }
      const loud = t > 140;
      loud !== dcLoud &&
        ((dcLoud = loud),
        loud
          ? pulseEffect.classList.add("voice-pulse")
          : pulseEffect.classList.remove("voice-pulse"));
    })();
  } catch (e) {
    (t && "closed" !== t.state && t.close().catch(() => {}),
      (visualizerContext = null),
      console.warn("Audio Visualizer error:", e));
  }
}
function stopVisualizer() {
  (animFrameId && (cancelAnimationFrame(animFrameId), (animFrameId = null)),
    visualizerContext &&
      "closed" !== visualizerContext.state &&
      visualizerContext.close().catch(() => {}),
    (visualizerContext = null));
  (document
    .querySelectorAll("#audioSpectrum .bar")
    .forEach((e) => (e.style.height = "6px")),
    pulseEffect.classList.remove("voice-pulse"));
}
function getMyPeerId() {
  // DIRECT-CALL: unique per install — no two devices can ever collide, so no
  // unavailable-id and no user1/user2 auto-swap "search".
  return getDeviceId();
}
function getTargetPeerId() {
  // DIRECT-CALL: the paired friend's device ID (learned from the invite link
  // or from an incoming connection). Empty until paired.
  return config.friendId || "";
}
function makeCallId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
function hasLiveMedia(e, t) {
  if (!e) return !1;
  return (
    !!e.getAudioTracks().some((e) => "live" === e.readyState) &&
    (!t || e.getVideoTracks().some((e) => "live" === e.readyState))
  );
}
function setControlConnection(e) {
  if (e) {
    if (controlConn && controlConn !== e)
      try {
        controlConn.close();
      } catch (e) {}
    ((controlConn = e),
      e.on("open", () => {
        if (controlConn === e) {
          flushControlOutbox();
          try {
            e.send(hdVoicePayload());
          } catch (e) {}
        }
      }),
      e.on("data", handleControlMessage),
      e.on("close", () => {
        controlConn === e && (controlConn = null);
      }),
      e.on("error", (e) => {
        console.warn("Control connection error:", e);
      }),
      e.open && flushControlOutbox());
  }
}
function sendControl(e) {
  const t = { ...e, room: config.roomKey };
  if (controlConn && controlConn.open)
    try {
      return (controlConn.send(t), !0);
    } catch (e) {
      console.warn("Control send failed:", e);
    }
  return (
    controlOutbox.push(t),
    controlOutbox.length > 12 && controlOutbox.shift(),
    !1
  );
}
function flushControlOutbox() {
  if (!controlConn || !controlConn.open) return;
  controlOutbox.splice(0).forEach((e) => {
    try {
      controlConn.send(e);
    } catch (e) {}
  });
}
async function waitForControlConnection(e, t = 2200) {
  // DIRECT-CALL: no friend paired yet — can't open a control connection.
  if (!e) return null;
  if (controlConn && controlConn.open && controlConn.peer === e)
    return controlConn;
  if (controlConn) {
    try {
      controlConn.close();
    } catch (e) {}
    controlConn = null;
  }
  return peer && peerReady
    ? new Promise((a) => {
        let i = !1,
          n = null;
        const c = (e) => {
          i || ((i = !0), a(e));
        };
        try {
          n = peer.connect(e, {
            reliable: !0,
            metadata: { app: "duocall-control", room: config.roomKey },
          });
        } catch (e) {
          return void c(null);
        }
        n
          ? (setControlConnection(n),
            n.open
              ? c(n)
              : (n.on("open", () => c(n)),
                n.on("close", () => c(null)),
                n.on("error", () => c(null)),
                setTimeout(() => c(n), t)))
          : c(null);
      })
    : null;
}
async function waitForTargetOnline(e, t, a = null) {
  const i = Date.now() + t;
  for (; Date.now() < i;) {
    if (a && a()) return null;
    if (controlConn && controlConn.open && controlConn.peer === e)
      return controlConn;
    const t = i - Date.now(),
      n = await waitForControlConnection(e, Math.min(2200, t));
    if (a && a()) return null;
    if (n && n.open) return n;
    if (Date.now() >= i) break;
    await new Promise((e) => setTimeout(e, 1e3));
  }
  return null;
}
const presenceConns = new Set();
let presenceEnabled = !1,
  presenceRetryMs = 3e3,
  presenceProbeTimer = null,
  presenceProbeActive = !1,
  presenceProbeAt = 0,
  presenceHeartbeatTimer = null,
  presenceAwaitingPong = !1,
  presencePingAt = 0,
  partnerOnline = !1;
let nativePresenceAvailable = !1,
  nativePresenceSeen = !1,
  nativePartnerOnline = !1,
  webPartnerOnline = null;
function partnerRoleName() {
  return "user1" === config.myRole ? "user2" : "user1";
}
// Renders the partner status row. `e` is true (online), false (offline) or
// null (checking...).
function applyPartnerOnline(e) {
  partnerOnline = !0 === e;
  const t = partnerRoleName();
  partnerStatusText &&
    partnerStatusDot &&
    (null === e
      ? ((partnerStatusDot.className =
          "w-2 h-2 rounded-full bg-amber-500 animate-pulse"),
        (partnerStatusText.className = "text-[11px] text-gray-500"),
        (partnerStatusText.innerText = t + ": checking..."))
      : e
        ? ((partnerStatusDot.className = "w-2 h-2 rounded-full bg-emerald-500"),
          (partnerStatusText.className = "text-[11px] text-emerald-400"),
          (partnerStatusText.innerText = t + ": online"))
        : ((partnerStatusDot.className = "w-2 h-2 rounded-full bg-zinc-600"),
          (partnerStatusText.className = "text-[11px] text-gray-500"),
          (partnerStatusText.innerText = t + ": offline · tap retry")));
}
// Combine both presence sources. The PeerJS presence is accurate while the
// page is visible; the native MQTT presence is the only one that survives
// backgrounding. A false negative from one must never override a true from the
// other: that is what made the APK show "offline" while the web showed online.
function computePartnerOnline() {
  if (!nativePresenceAvailable || !nativePresenceSeen)
    return null === webPartnerOnline ? null : webPartnerOnline;
  if ("visible" !== document.visibilityState)
    return nativePartnerOnline ? !0 : !1;
  return !!(webPartnerOnline || nativePartnerOnline);
}
// Web (PeerJS) presence result.
function setPartnerOnline(e) {
  webPartnerOnline = null === e ? null : !!e;
  applyPartnerOnline(computePartnerOnline());
}
window.DuoCallNativePresence = function (e) {
  nativePresenceSeen = !0;
  nativePartnerOnline = !!e;
  applyPartnerOnline(computePartnerOnline());
};
function refreshNativePresence() {
  const t = window.DuoCallNative;
  let available = !1;
  if (t && "function" == typeof t.hasNativePresence) {
    try {
      available = !!t.hasNativePresence();
    } catch (e) {
      available = !1;
    }
  }
  nativePresenceAvailable = available;
  if (!available) return;
  try {
    if ("function" == typeof t.isPartnerOnlineNative) {
      nativePresenceSeen = !0;
      nativePartnerOnline = !!t.isPartnerOnlineNative();
      applyPartnerOnline(computePartnerOnline());
    }
  } catch (e) {
  }
}
function hasOpenPresenceConn() {
  for (const e of presenceConns) if (e && e.open) return !0;
  return !1;
}
function schedulePresenceConnect(e) {
  if (!presenceEnabled) return;
  clearTimeout(presenceProbeTimer);
  const t = Math.max(1e3, Number(e) || presenceRetryMs);
  presenceProbeTimer = setTimeout(() => {
    ensurePresenceConnection();
  }, t);
}
function setPartnerPresenceConn(e) {
  if (!e || presenceConns.has(e)) return;
  presenceConns.add(e);
  const t = () => {
    ((presenceProbeActive = !1),
      (presenceAwaitingPong = !1),
      (presenceRetryMs = 3e3),
      clearTimeout(presenceProbeTimer),
      presenceEnabled && presenceConns.has(e) && setPartnerOnline(!0));
  };
  (e.on("open", () => {
    t();
    try {
      e.send(hdVoicePayload());
    } catch (e) {}
  }),
    e.on("data", (t) => {
      if (presenceEnabled && t && "object" == typeof t)
        if ("presence-ping" === t.type) {
          try {
            e.send({ type: "presence-pong", ts: Date.now() });
          } catch (e) {}
          ((presenceAwaitingPong = !1), setPartnerOnline(!0));
        } else
          "presence-pong" === t.type
            ? ((presenceAwaitingPong = !1), setPartnerOnline(!0))
            : "hd-voice" === t.type && applyRemoteHdVoice(t);
    }));
  const a = () => {
    (presenceConns.delete(e),
      presenceEnabled &&
        (hasOpenPresenceConn() ||
          (setPartnerOnline(!1),
          (presenceRetryMs = Math.min(12e3, Math.round(1.4 * presenceRetryMs))),
          schedulePresenceConnect(presenceRetryMs))));
  };
  (e.on("close", a), e.on("error", a), e.open && t());
}
function ensurePresenceConnection() {
  // DIRECT-CALL: no friend paired yet — wait for the invite link.
  if (!getTargetPeerId()) return !1;
  if (!presenceEnabled || !peer || !peerReady) return !1;
  if (hasOpenPresenceConn()) return !0;
  if (presenceProbeActive && Date.now() - presenceProbeAt < 7e3) return !1;
  if (presenceConns.size >= 3) return !1;
  let e;
  ((presenceProbeActive = !0), (presenceProbeAt = Date.now()));
  try {
    e = peer.connect(getTargetPeerId(), {
      reliable: !0,
      metadata: { app: "duocall-presence", room: config.roomKey },
    });
  } catch (e) {
    return ((presenceProbeActive = !1), schedulePresenceConnect(), !1);
  }
  if (!e) return ((presenceProbeActive = !1), schedulePresenceConnect(), !1);
  setPartnerPresenceConn(e);
  const t = () => {
    presenceProbeActive = !1;
  };
  return (
    e.on("open", t),
    e.on("close", t),
    e.on("error", t),
    setTimeout(() => {
      try {
        if (e.open) return;
        presenceConns.has(e) && presenceConns.delete(e);
        try {
          e.close();
        } catch (e) {}
        presenceEnabled &&
          !hasOpenPresenceConn() &&
          (setPartnerOnline(!1), schedulePresenceConnect());
      } catch (e) {}
    }, 6e3),
    !0
  );
}
function startPartnerPresence() {
  ((presenceEnabled = !0), (presenceRetryMs = 3e3), setPartnerOnline(null));
  for (const e of presenceConns)
    if (e && e.open) {
      setPartnerOnline(!0);
      break;
    }
  (ensurePresenceConnection(),
    presenceHeartbeatTimer ||
      (presenceHeartbeatTimer = setInterval(presenceHeartbeatTick, 15e3)));
}
function stopPartnerPresence() {
  ((presenceEnabled = !1),
    clearTimeout(presenceProbeTimer),
    (presenceProbeTimer = null),
    (presenceProbeActive = !1),
    (presenceAwaitingPong = !1),
    (presenceRetryMs = 3e3),
    Array.from(presenceConns).forEach((e) => {
      presenceConns.delete(e);
      try {
        e.close();
      } catch (e) {}
    }),
    presenceConns.clear(),
    setPartnerOnline(null));
}
function presenceHeartbeatTick() {
  try {
    if (!presenceEnabled || !peer || !peerReady) return;
    if ("visible" !== document.visibilityState) return;
    let e = null;
    for (const t of presenceConns)
      if (t && t.open) {
        e = t;
        break;
      }
    if (!e) return void ensurePresenceConnection();
    if (presenceAwaitingPong && Date.now() - presencePingAt > 9e3) {
      ((presenceAwaitingPong = !1), presenceConns.delete(e));
      try {
        e.close();
      } catch (e) {}
      return void (
        hasOpenPresenceConn() ||
        (setPartnerOnline(!1), schedulePresenceConnect(1500))
      );
    }
    ((presenceAwaitingPong = !0), (presencePingAt = Date.now()));
    try {
      e.send({ type: "presence-ping", ts: presencePingAt });
    } catch (e) {}
  } catch (e) {}
}
function handleControlMessage(e) {
  if (!e || "object" != typeof e || e.room !== config.roomKey) return;
  if ("chat" === e.type) return void receiveChatMessage(e);
  if ("chat-ack" === e.type) return void handleChatAck(e);
  if ("reconnecting" === e.type) return void handleReconnectRequest(e);
  if ("reconnect-needed" === e.type) return void handleReconnectNeeded(e);
  if ("audio-only" === e.type) {
    if (e.active) {
      ((peerAudioOnly = !0),
        remoteVideo.classList.add("hidden"),
        (activeCallWithVideo = !1));
      try {
        updateCallPips();
      } catch (e) {}
      ((callStateLabel.innerText = "Audio only"),
        showToast("Friend: audio only"));
    } else {
      ((peerAudioOnly = !1),
        remoteVideo.classList.remove("hidden"),
        manualAudioOnly || audioOnlyAuto || (activeCallWithVideo = !0));
      try {
        updateCallPips();
      } catch (e) {}
      ((callStateLabel.innerText = "Connected"), showToast("Friend: video on"));
    }
    return void updateVideoOverlay();
  }
  if ("hd-voice" === e.type) return void applyRemoteHdVoice(e);
  if ("end" !== e.type && "decline" !== e.type) return;
  if (!e.callId) return;
  const t = "decline" === e.type ? "Call declined" : "Call ended",
    a =
      activeCallId ||
      (currentCall && currentCall.metadata && currentCall.metadata.callId);
  currentCall && e.callId === a
    ? endCall(!0, t, { notifyRemote: !1 })
    : !reconnectState ||
      (e.callId !== reconnectState.callId && e.callId !== activeCallId) ||
      endCall(!0, t, { notifyRemote: !1 });
}
function handleReconnectRequest(e) {
  if (!e.callId) return;
  [
    activeCallId,
    currentCall && currentCall.metadata && currentCall.metadata.callId,
    lastCallId,
    reconnectState && reconnectState.callId,
  ]
    .filter(Boolean)
    .includes(e.callId) &&
    (lastCallEndedLocally && lastCallId === e.callId
      ? sendControl({ type: "end", callId: e.callId })
      : reconnectState ||
        ((reconnectState = {
          callId: e.callId,
          withVideo:
            void 0 !== e.withVideo ? !!e.withVideo : activeCallWithVideo,
          initiator: !1,
          attempts: 0,
          startedAt: Date.now(),
          timer: null,
        }),
        (callConnected = !1),
        updateVideoOverlay(),
        (callStateLabel.innerText = "Reconnecting..."),
        setQuality("poor", "Network: reconnecting..."),
        scheduleIncomingWait()));
}
function handleReconnectNeeded(e) {
  if (!e.callId) return;
  [
    activeCallId,
    currentCall && currentCall.metadata && currentCall.metadata.callId,
    lastCallId,
    reconnectState && reconnectState.callId,
  ]
    .filter(Boolean)
    .includes(e.callId) &&
    ((lastCallEndedLocally && lastCallId === e.callId) ||
      reconnectState ||
      ((reconnectState = {
        callId: e.callId,
        withVideo: void 0 !== e.withVideo ? !!e.withVideo : activeCallWithVideo,
        initiator: callInitiator,
        attempts: 0,
        startedAt: Date.now(),
        timer: null,
      }),
      (callConnected = !1),
      updateVideoOverlay(),
      (callStateLabel.innerText = "Reconnecting..."),
      setQuality("poor", "Network: reconnecting..."),
      reconnectState.initiator
        ? scheduleReconnect(300)
        : scheduleIncomingWait()));
}
function initPeer() {
  peerReady = !1;
  try {
    stopPartnerPresence();
  } catch (e) {}
  if (
    ((currentCall || reconnectState) && endCall(!1, "Call ended"),
    cancelReconnect(),
    controlConn)
  ) {
    try {
      controlConn.close();
    } catch (e) {}
    controlConn = null;
  }
  if (((controlOutbox = []), peer)) {
    try {
      peer.destroy();
    } catch (e) {}
    peer = null;
  }
  const e = getMyPeerId();
  ((p2pStatusDot.className = "w-2 h-2 rounded-full bg-amber-500 animate-pulse"),
    (p2pStatusText.innerText = `Connecting as ${config.myRole}...`));
  const t = new Peer(e, {
    debug: 1,
    config: {
      // STUN first (direct P2P); TURN fallback only when direct fails.
      // Backup credentials can be rotated via localStorage without a rebuild.
      iceServers: getTurnServers(),
    },
  });
  ((peer = t),
    t.on("open", () => {
      if (peer === t) {
        ((peerReady = !0),
          (p2pStatusDot.className = "w-2 h-2 rounded-full bg-emerald-500"),
          (p2pStatusText.innerText = config.friendId
            ? "Online · Direct"
            : "Online · friend invite bhejein"),
          showToast(config.friendId
            ? "Connected — friend paired (direct)"
            : "Connected — 'Copy Invite Link' se friend ko add karein"));
        try {
          markRoleSuccess();
        } catch (e) {}
        try {
          startPartnerPresence();
        } catch (e) {}
        reconnectState && reconnectState.initiator && scheduleReconnect(600);
      }
    }),
    t.on("error", (e) => {
      if (peer === t) {
        if ((console.error("PeerJS error:", e), "unavailable-id" === e.type))
          return void handleRoleConflict(t);
        if ("peer-unavailable" !== e.type)
          ((p2pStatusDot.className = "w-2 h-2 rounded-full bg-red-500"),
            (p2pStatusText.innerText = "Connection issue"));
        else {
          if (
            !currentCall &&
            !isStartingCall &&
            !reconnectState &&
            presenceEnabled &&
            (presenceProbeActive || Date.now() - presenceProbeAt < 12e3)
          ) {
            presenceProbeActive = !1;
            try {
              setPartnerOnline(!1);
            } catch (e) {}
            try {
              schedulePresenceConnect();
            } catch (e) {}
            return;
          }
          reconnectState
            ? scheduleReconnect()
            : currentCall
              ? endCall(!1, "Friend is offline")
              : isStartingCall || showToast("Friend is offline");
        }
      }
    }),
    t.on("disconnected", () => {
      peer === t &&
        ((peerReady = !1),
        (p2pStatusDot.className =
          "w-2 h-2 rounded-full bg-amber-500 animate-pulse"),
        (p2pStatusText.innerText = "Reconnecting..."),
        setTimeout(() => {
          if (peer === t && !peerReady)
            try {
              t.reconnect();
            } catch (e) {}
        }, 1e3),
        setTimeout(() => {
          peer !== t ||
            peerReady ||
            showToast("Still reconnecting to P2P network...");
        }, 1e4));
    }),
    t.on("close", () => {
      if (peer === t) {
        ((peerReady = !1),
          (p2pStatusDot.className = "w-2 h-2 rounded-full bg-red-500"),
          (p2pStatusText.innerText = "Offline"));
        try {
          stopPartnerPresence();
        } catch (e) {}
        try {
          setPartnerOnline(!1);
        } catch (e) {}
      }
    }),
    t.on("connection", (e) => {
      if (peer !== t) {
        try {
          e.close();
        } catch (e) {}
        return;
      }
      // DIRECT-CALL: learn the friend's device ID from any connection they
      // open. This pairs both sides symmetrically (each learns the other).
      if (e.peer && /^[A-Za-z0-9_-]{4,64}$/.test(e.peer) && e.peer !== getMyPeerId()) {
        if (!config.friendId) {
          config.friendId = e.peer;
          try {
            saveConfig();
          } catch (err) {}
        }
      }
      const a = e.metadata || {};
      // DIRECT-CALL: room no longer gates pairing; only the app tag matters.
      if ("duocall-presence" !== a.app)
        if ("duocall-chat" !== a.app)
          if ("duocall-control" === a.app) setControlConnection(e);
          else
            try {
              e.close();
            } catch (e) {}
        else setChatConnection(e);
      else setPartnerPresenceConn(e);
    }),
    t.on("call", (e) => {
      if (peer !== t) {
        try {
          e.close();
        } catch (e) {}
        return;
      }
      // DIRECT-CALL: accept the call from our paired friend, and learn their ID
      // if this is the very first contact (friendId not saved yet).
      if (e.peer && !config.friendId && /^[A-Za-z0-9_-]{4,64}$/.test(e.peer)) {
        config.friendId = e.peer;
        try {
          saveConfig();
        } catch (err) {}
      }
      if (getTargetPeerId() && e.peer !== getTargetPeerId()) {
        try {
          e.close();
        } catch (e) {}
        return;
      }
      const a = e.metadata || {},
        i = [
          activeCallId,
          lastCallId,
          reconnectState && reconnectState.callId,
        ].filter(Boolean),
        n = a.reconnect && a.previousCallId && i.includes(a.previousCallId);
      if (
        a.reconnect &&
        !lastCallEndedLocally &&
        (currentCall || reconnectState || n)
      )
        acceptReconnectCall(e);
      else if (n && lastCallEndedLocally) {
        try {
          e.close();
        } catch (e) {}
        sendControl({ type: "end", callId: a.callId });
      } else if (currentCall) {
        try {
          e.close();
        } catch (e) {}
        showToast("Busy on another call");
      } else
        ((activeCallId = a.callId || makeCallId()),
          (activeCallWithVideo = !!a.hasVideo),
          (callInitiator = !1),
          beginCallRecord("incoming", activeCallWithVideo),
          e.on("close", () => {
            currentCall !== e ||
              callConnected ||
              e._everConnected ||
              (incomingCallModal.classList.contains("hidden")
                ? endCall(!0, "", { notifyRemote: !1 })
                : declineIncomingCall("Caller cancelled", !1));
          }),
          (currentCall = e),
          closeCameraTest(),
          (chatModal.style.display = "none"),
          emojiPanel.classList.add("hidden"),
          (() => { try { showActiveCall(); } catch (err) {} })(),
          showIncomingUi(),
          setCallPhase("incoming"),
          (callStateLabel.innerText = "Incoming call..."),
          playRingtone(),
          showIncomingNotification(),
          notifyNativeIncomingCall(incomingCallerName.innerText),
          startIncomingTimeout());
    }));
}
function resetCallControls() {
  ((isMuted = !1),
    (isVideoEnabled = !0),
    (micIcon.className = "fa-solid fa-microphone"),
    (camIcon.className = "fa-solid fa-video"),
    localVideoContainer.classList.remove("opacity-20"),
    (localVideo.style.display = ""),
    (audioOnlyAuto = !1),
    (poorStreak = 0),
    (goodStreak = 0),
    (manualAudioOnly = !1),
    (peerAudioOnly = !1),
    (audioOnlyVideoSender = null),
    (previousVideoStats = null));
  try {
    ((pipSwapped = !1), applyMirrorClasses());
  } catch (e) {}
  updateVideoOverlay();
}
function stopLocalMedia() {
  (localStream &&
    (localStream.getTracks().forEach((e) => e.stop()), (localStream = null)),
    rawLocalStream &&
      (rawLocalStream.getTracks().forEach((e) => e.stop()),
      (rawLocalStream = null)),
    audioProcessingContext &&
      "closed" !== audioProcessingContext.state &&
      audioProcessingContext.close().catch(() => {}),
    (audioProcessingContext = null),
    (hdVoiceActive = !1),
    (hdVoicePending = !1),
    hdSelfTestToken++,
    stopVoiceProcessing(),
    stopFilterPipeline(),
    (torchSupported = !1),
    (torchOn = !1),
    (cameraTestTorchOn = !1),
    updateCameraUI(),
    (localVideo.srcObject = null),
    (localVideo.style.filter = ""),
    (localVideo.style.display = ""),
    localVideoContainer.classList.add("hidden"),
    localVideoContainer.classList.remove("opacity-20"),
    stopVisualizer());
}
function makeSilentWavUrl() {
  if (keepAliveUrl) return keepAliveUrl;
  try {
    const e = 44100,
      t = e,
      a = new ArrayBuffer(44 + 2 * t),
      i = new DataView(a),
      n = (e, t) => {
        for (let a = 0; a < t.length; a++) i.setUint8(e + a, t.charCodeAt(a));
      };
    (n(0, "RIFF"),
      i.setUint32(4, 36 + 2 * t, !0),
      n(8, "WAVE"),
      n(12, "fmt "),
      i.setUint32(16, 16, !0),
      i.setUint16(20, 1, !0),
      i.setUint16(22, 1, !0),
      i.setUint32(24, e, !0),
      i.setUint32(28, 2 * e, !0),
      i.setUint16(32, 2, !0),
      i.setUint16(34, 16, !0),
      n(36, "data"),
      i.setUint32(40, 2 * t, !0),
      (() => {
        for (let s = 0; s < t; s++)
          i.setInt16(
            44 + 2 * s,
            Math.round(1500 * Math.sin((2 * Math.PI * 19e3 * s) / e)),
            !0,
          );
      })(),
      (keepAliveUrl = URL.createObjectURL(
        new Blob([a], { type: "audio/wav" }),
      )));
  } catch (e) {}
  return keepAliveUrl;
}
async function requestCallWakeLock() {
  if (!1 !== config.keepScreenAwake && "wakeLock" in navigator && !wakeLock)
    try {
      ((wakeLock = await navigator.wakeLock.request("screen")),
        wakeLock.addEventListener("release", () => {
          wakeLock = null;
        }));
    } catch (e) {
      console.warn("Wake lock unavailable:", e);
    }
}
function releaseCallWakeLock() {
  if (wakeLock) {
    try {
      wakeLock.release();
    } catch (e) {}
    wakeLock = null;
  }
}
function startCallKeepAlive() {
  try {
    if (
      (keepAliveAudio ||
        ((keepAliveAudio = document.createElement("audio")),
        (keepAliveAudio.loop = !0),
        (keepAliveAudio.preload = "auto"),
        keepAliveAudio.setAttribute("playsinline", ""),
        (keepAliveAudio.src = makeSilentWavUrl()),
        (keepAliveAudio.style.display = "none"),
        document.body.appendChild(keepAliveAudio)),
      (keepAliveAudio.volume = 0.02),
      document.hidden && keepAliveAudio.play().catch(() => {}),
      "mediaSession" in navigator)
    )
      try {
        ((navigator.mediaSession.metadata = new MediaMetadata({
          title: "DuoCall",
          artist: partnerName.innerText || "Private call",
          album: "P2P encrypted call",
        })),
          (navigator.mediaSession.playbackState = "playing"));
      } catch (e) {}
  } catch (e) {}
}
function stopCallKeepAlive() {
  if (keepAliveAudio)
    try {
      keepAliveAudio.pause();
    } catch (e) {}
  if ("mediaSession" in navigator)
    try {
      navigator.mediaSession.playbackState = "none";
    } catch (e) {}
}
async function recoverMicTrack() {
  if (currentCall && currentCall.peerConnection && !recoverMicBusy) {
    recoverMicBusy = !0;
    try {
      const e = (
        await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: !0,
            noiseSuppression: !0,
            autoGainControl: !0,
          },
        })
      ).getAudioTracks()[0];
      if (!e) return;
      e.enabled = !isMuted;
      attachMicRecovery(e);
      const t = currentCall.peerConnection
        .getSenders()
        .find((e) => e.track && "audio" === e.track.kind);
      (t && (await t.replaceTrack(e)),
        rawLocalStream &&
          (rawLocalStream.getAudioTracks().forEach((t) => {
            if (t !== e)
              try {
                t.stop();
              } catch (e) {}
          }),
          rawLocalStream.getAudioTracks().includes(e) ||
            rawLocalStream.addTrack(e)),
        localStream &&
          localStream !== rawLocalStream &&
          (localStream.getAudioTracks().forEach((e) => {
            try {
              localStream.removeTrack(e);
            } catch (e) {}
          }),
          localStream.addTrack(e)));
      if ((!0 === config.studioAudio || "normal" !== voiceEffect) && rawLocalStream)
        try {
          await applyHdVoiceLive();
        } catch (e) {}
      try {
        setupVisualizer(localStream || rawLocalStream);
      } catch (e) {}
      showToast("Mic auto-recovered");
    } catch (e) {
      console.warn("Mic recovery failed:", e);
    } finally {
      recoverMicBusy = !1;
    }
  }
}
function startMicWatchdog() {
  (stopMicWatchdog(),
    (micMutedTicks = 0),
    (micWatchdogTimer = setInterval(() => {
      if (!currentCall || !localStream) return;
      resumeAudioPipeline();
      if (hdVoiceActive) {
        const t = audioProcessingContext;
        if (!t || "closed" === t.state) {
          Date.now() - lastMicRecoveryAt > 8e3 &&
            ((lastMicRecoveryAt = Date.now()),
            revertHdToRaw("HD mic issue — normal mic on"));
          return;
        }
      }
      const e = localStream.getAudioTracks()[0];
      e &&
        (isMuted || e.enabled || (e.enabled = !0),
        "ended" !== e.readyState
          ? !isMuted && e.muted
            ? (micMutedTicks++,
              micMutedTicks >= 3 &&
                Date.now() - lastMicRecoveryAt > 15e3 &&
                ((lastMicRecoveryAt = Date.now()),
                (micMutedTicks = 0),
                recoverMicTrack()))
            : (micMutedTicks = 0)
          : recoverMicTrack());
    }, 2e3)));
}
function stopMicWatchdog() {
  (micWatchdogTimer &&
    (clearInterval(micWatchdogTimer), (micWatchdogTimer = null)),
    (micMutedTicks = 0));
}
function ensureCallStability() {
  (requestCallWakeLock(), startCallKeepAlive(), startMicWatchdog());
}
function stopCallStability() {
  (releaseCallWakeLock(), stopCallKeepAlive(), stopMicWatchdog());
}
async function applyAudioPolish(e) {
  try {
    if (!0 !== config.studioAudio) return e;
    if (isNativeBtActive()) return e;
    if (!e.getAudioTracks().length) return e;
    const t = window.AudioContext || window.webkitAudioContext;
    if (!t) return e;
    const a = new t({ latencyHint: "interactive" });
    if ("running" !== a.state) {
      try {
        await a.resume();
      } catch (e) {}
      if ("running" !== a.state)
        return (
          a.close().catch(() => {}),
          console.warn("HD Voice: context suspended, using raw stream"),
          e
        );
    }
    audioProcessingContext = a;
    const src = a.createMediaStreamSource(e),
      hp = a.createBiquadFilter(),
      lp = a.createBiquadFilter(),
      cut = a.createBiquadFilter(),
      presence = a.createBiquadFilter(),
      comp = a.createDynamicsCompressor(),
      limiter = a.createDynamicsCompressor(),
      out = a.createMediaStreamDestination();
    ((hp.type = "highpass"), (hp.frequency.value = 85), (hp.Q.value = 0.7));
    ((lp.type = "lowpass"), (lp.frequency.value = 16e3), (lp.Q.value = 0.7));
    ((cut.type = "peaking"),
      (cut.frequency.value = 420),
      (cut.Q.value = 1),
      (cut.gain.value = -2));
    ((presence.type = "peaking"),
      (presence.frequency.value = 3e3),
      (presence.Q.value = 1.1),
      (presence.gain.value = 3));
    ((comp.threshold.value = -28),
      (comp.knee.value = 20),
      (comp.ratio.value = 3),
      (comp.attack.value = 0.005),
      (comp.release.value = 0.25));
    ((limiter.threshold.value = -2),
      (limiter.knee.value = 0),
      (limiter.ratio.value = 20),
      (limiter.attack.value = 0.001),
      (limiter.release.value = 0.08));
    (src.connect(hp),
      hp.connect(lp),
      lp.connect(cut),
      cut.connect(presence),
      presence.connect(comp),
      comp.connect(limiter),
      limiter.connect(out));
    const d = out.stream;
    return (e.getVideoTracks().forEach((e) => d.addTrack(e)), d);
  } catch (t) {
    return (console.warn("HD Voice polish failed, using raw stream:", t), e);
  }
}
function closeAudioContext(ctx, keep) {
  if (!ctx || ctx === keep) return;
  if ("closed" !== ctx.state)
    try {
      ctx.close().catch(() => {});
    } catch (e) {}
}
function restoreAudioGlobals(oldAudio, oldVoice, newAudio, newVoice) {
  (closeAudioContext(newAudio, oldAudio),
    closeAudioContext(newVoice, oldVoice),
    (audioProcessingContext =
      oldAudio && "closed" !== oldAudio.state ? oldAudio : null),
    (voiceProcessingContext =
      oldVoice && "closed" !== oldVoice.state ? oldVoice : null));
}
async function revertHdToRaw(reason) {
  hdSelfTestToken++;
  if (!currentCall || !currentCall.peerConnection || !rawLocalStream) return !1;
  const raw = rawLocalStream.getAudioTracks()[0];
  if (!raw) return !1;
  try {
    const senders = currentCall.peerConnection.getSenders(),
      sender =
        senders.find((e) => e.track && "audio" === e.track.kind) ||
        senders.find((e) => !e.track);
    if (!sender) return !1;
    ((raw.enabled = !isMuted), await sender.replaceTrack(raw));
    const oldAudio = audioProcessingContext,
      oldVoice = voiceProcessingContext;
    ((audioProcessingContext = null),
      (voiceProcessingContext = null),
      closeAudioContext(oldAudio),
      closeAudioContext(oldVoice),
      (hdVoiceActive = !1),
      (hdVoicePending = !1),
      (config.studioAudio = !1),
      saveConfig(),
      updateHdVoiceUI());
    localStream &&
      (localStream.getAudioTracks().forEach((e) => {
        if (e !== raw)
          try {
            localStream.removeTrack(e);
          } catch (e) {}
      }),
      localStream.getAudioTracks().includes(raw) || localStream.addTrack(raw),
      (localVideo.srcObject = localStream),
      setupVisualizer(localStream));
    (reapplyNativeAudioRoute(), reason && showToast(reason));
    return !0;
  } catch (e) {
    return (console.warn("HD revert failed:", e), !1);
  }
}
function verifyHdTrackAlive(track) {
  const token = ++hdSelfTestToken;
  setTimeout(() => {
    if (token !== hdSelfTestToken || !currentCall || !currentCall.peerConnection)
      return;
    let sender = null;
    try {
      sender = currentCall.peerConnection
        .getSenders()
        .find((e) => e.track && "audio" === e.track.kind);
    } catch (e) {}
    if (!sender || sender.track !== track) return;
    const ctx = audioProcessingContext;
    "live" === track.readyState && ctx && "running" === ctx.state
      ? (hdVoiceActive = !0)
      : (console.warn("HD Voice self-test failed — reverting to raw mic"),
        revertHdToRaw("HD fail — normal mic restored"));
  }, 1200);
}
async function applyHdVoiceLive() {
  (updateHdVoiceUI(), hdSelfTestToken++);
  if (!currentCall || !currentCall.peerConnection || !rawLocalStream) return !0;
  const wantHd = !0 === config.studioAudio && !isNativeBtActive();
  try {
    const senders = currentCall.peerConnection.getSenders(),
      sender =
        senders.find((e) => e.track && "audio" === e.track.kind) ||
        senders.find((e) => !e.track);
    if (!sender) return !1;
    const oldAudio = audioProcessingContext,
      oldVoice = voiceProcessingContext;
    ((audioProcessingContext = null), (voiceProcessingContext = null));
    let stream = await applyAudioPolish(rawLocalStream);
    const hdActive = wantHd && stream !== rawLocalStream;
    stream = applyVoiceEffect(stream);
    const track = stream.getAudioTracks()[0];
    if (!track || "live" !== track.readyState)
      return (
        restoreAudioGlobals(
          oldAudio,
          oldVoice,
          audioProcessingContext,
          voiceProcessingContext,
        ),
        reapplyNativeAudioRoute(),
        !1
      );
    track.enabled = !isMuted;
    try {
      await sender.replaceTrack(track);
    } catch (e) {
      return (
        console.warn("HD Voice replaceTrack failed:", e),
        restoreAudioGlobals(
          oldAudio,
          oldVoice,
          audioProcessingContext,
          voiceProcessingContext,
        ),
        reapplyNativeAudioRoute(),
        !1
      );
    }
    localStream &&
      (localStream.getAudioTracks().forEach((e) => {
        if (e !== track)
          try {
            localStream.removeTrack(e);
          } catch (e) {}
      }),
      localStream.getAudioTracks().includes(track) ||
        localStream.addTrack(track),
      (localVideo.srcObject = localStream),
      setupVisualizer(localStream));
    (closeAudioContext(oldAudio, audioProcessingContext),
      closeAudioContext(oldVoice, voiceProcessingContext),
      (hdVoiceActive = hdActive),
      (hdVoicePending = wantHd && !hdActive),
      hdActive && verifyHdTrackAlive(track),
      reapplyNativeAudioRoute());
    return hdActive;
  } catch (e) {
    return (
      console.warn("HD Voice live apply failed:", e),
      (hdVoicePending = wantHd),
      reapplyNativeAudioRoute(),
      !1
    );
  }
}
function stopVoiceProcessing() {
  if (voiceProcessingContext && "closed" !== voiceProcessingContext.state)
    try {
      voiceProcessingContext.close().catch(() => {});
    } catch (e) {}
  voiceProcessingContext = null;
}
function applyVoiceEffect(e) {
  try {
    if ("normal" === voiceEffect) return e;
    if (isNativeBtActive()) return e;
    if (!e.getAudioTracks().length) return e;
    const t = window.AudioContext || window.webkitAudioContext;
    if (!t) return e;
    const a = new t({ latencyHint: "interactive" });
    if (
      "running" !== a.state &&
      (a.resume().catch(() => {}), "running" !== a.state)
    )
      return (
        a.close().catch(() => {}),
        console.warn("Voice changer: context suspended, using raw stream"),
        e
      );
    voiceProcessingContext = a;
    const i = a.createMediaStreamSource(e),
      n = a.createMediaStreamDestination();
    let c = i;
    if ("robot" === voiceEffect) {
      const e = a.createGain();
      e.gain.value = 0.5;
      const t = a.createOscillator();
      ((t.type = "sine"), (t.frequency.value = 48));
      const i = a.createGain();
      ((i.gain.value = 0.5),
        t.connect(i),
        i.connect(e.gain),
        t.start(),
        c.connect(e),
        (c = e));
    } else if ("bright" === voiceEffect) {
      const e = a.createBiquadFilter();
      ((e.type = "highpass"), (e.frequency.value = 320));
      const t = a.createBiquadFilter();
      ((t.type = "highshelf"),
        (t.frequency.value = 2400),
        (t.gain.value = 9),
        c.connect(e),
        e.connect(t),
        (c = t));
    } else if ("deep" === voiceEffect) {
      const e = a.createBiquadFilter();
      ((e.type = "lowshelf"), (e.frequency.value = 320), (e.gain.value = 13));
      const t = a.createBiquadFilter();
      ((t.type = "lowpass"),
        (t.frequency.value = 3200),
        c.connect(e),
        e.connect(t),
        (c = t));
    } else if ("radio" === voiceEffect) {
      const e = a.createBiquadFilter();
      ((e.type = "highpass"), (e.frequency.value = 500));
      const t = a.createBiquadFilter();
      ((t.type = "lowpass"), (t.frequency.value = 2700));
      const i = a.createBiquadFilter();
      ((i.type = "peaking"),
        (i.frequency.value = 1500),
        (i.Q.value = 1.1),
        (i.gain.value = 11),
        c.connect(e),
        e.connect(t),
        t.connect(i),
        (c = i));
    } else if ("echo" === voiceEffect) {
      const t = a.createDelay(1);
      t.delayTime.value = 0.22;
      const i = a.createGain();
      i.gain.value = 0.32;
      const o = a.createGain();
      ((o.gain.value = 0.55),
        c.connect(n),
        c.connect(t),
        t.connect(i),
        i.connect(t),
        t.connect(o),
        o.connect(n));
      const r = new MediaStream();
      return (
        n.stream.getAudioTracks().forEach((e) => r.addTrack(e)),
        e.getVideoTracks().forEach((e) => r.addTrack(e)),
        r
      );
    }
    c.connect(n);
    const o = new MediaStream();
    return (
      n.stream.getAudioTracks().forEach((e) => o.addTrack(e)),
      e.getVideoTracks().forEach((e) => o.addTrack(e)),
      o
    );
  } catch (t) {
    return (console.warn("Voice changer failed, using raw stream:", t), e);
  }
}
function stopFilterPipeline() {
  if (
    (filterLoopId &&
      (cancelAnimationFrame(filterLoopId), (filterLoopId = null)),
    filterCanvasStream &&
      (filterCanvasStream.getTracks().forEach((e) => e.stop()),
      (filterCanvasStream = null)),
    filterVideoElement)
  ) {
    try {
      filterVideoElement.pause();
    } catch (e) {}
    ((filterVideoElement.srcObject = null), (filterVideoElement = null));
  }
  filterCanvas = null;
}
function buildFilteredVideoTrack(e) {
  const t = e.getVideoTracks()[0];
  if (!t) return null;
  if ("none" === videoFilter) return t;
  try {
    stopFilterPipeline();
    const e = document.createElement("video");
    ((e.muted = !0),
      (e.playsInline = !0),
      (e.srcObject = new MediaStream([t])),
      e.play().catch(() => {}),
      (filterVideoElement = e));
    const a = document.createElement("canvas");
    ((a.width = 640), (a.height = 480), (filterCanvas = a));
    const i = a.getContext("2d");
    if (!i) return (stopFilterPipeline(), t);
    const n = () => {
      if (!filterCanvas || !filterVideoElement) return;
      const e = filterVideoElement;
      (e.videoWidth &&
        e.videoHeight &&
        (a.width !== e.videoWidth && (a.width = e.videoWidth),
        a.height !== e.videoHeight && (a.height = e.videoHeight),
        (i.filter = VIDEO_FILTERS[videoFilter] || "none"),
        i.drawImage(e, 0, 0, a.width, a.height)),
        (filterLoopId = requestAnimationFrame(n)));
    };
    return (
      n(),
      (filterCanvasStream = a.captureStream(24)),
      filterCanvasStream.getVideoTracks()[0] || t
    );
  } catch (e) {
    return (
      console.warn("Video filter failed, using raw video:", e),
      stopFilterPipeline(),
      t
    );
  }
}
function applyVideoFilterToStream(e, t) {
  if (!t || "none" === videoFilter) return e;
  try {
    const t = buildFilteredVideoTrack(e);
    if (!t) return e;
    const a = new MediaStream();
    return (e.getAudioTracks().forEach((e) => a.addTrack(e)), a.addTrack(t), a);
  } catch (t) {
    return (console.warn("Video filter stream failed:", t), e);
  }
}
async function setVideoFilter(e) {
  if (
    ((videoFilter = Object.prototype.hasOwnProperty.call(VIDEO_FILTERS, e)
      ? e
      : "none"),
    updateEffectChips(),
    currentCall && callConnected && rawLocalStream)
  )
    try {
      const e = currentCall.peerConnection
        .getSenders()
        .find((e) => e.track && "video" === e.track.kind);
      if (!e) return;
      const t = buildFilteredVideoTrack(rawLocalStream);
      if (!t) return;
      (await e.replaceTrack(t),
        (localVideo.srcObject = new MediaStream([t])),
        localVideo.play().catch(() => {}),
        showToast(
          "none" === videoFilter ? "Filter off" : `Filter: ${videoFilter}`,
        ));
    } catch (e) {
      (console.warn("Live filter change failed:", e),
        showToast("Filter apply nahi hua"));
    }
}
function setVoiceEffect(e) {
  ((voiceEffect = e),
    updateEffectChips(),
    showToast(
      "normal" === voiceEffect
        ? "Voice: Normal (next call)"
        : `Voice: ${e} (next call)`,
    ));
}
function updateEffectChips() {
  (filterChips.querySelectorAll(".filter-chip").forEach((e) => {
    const t = e.dataset.filter === videoFilter;
    e.className =
      "filter-chip py-2 rounded-xl text-xs font-semibold border transition " +
      (t
        ? "bg-emerald-600 border-emerald-500 text-white"
        : "bg-zinc-800 border-zinc-700 text-gray-300");
  }),
    voiceChips.querySelectorAll(".voice-chip").forEach((e) => {
      const t = e.dataset.voice === voiceEffect;
      e.className =
        "voice-chip py-2 rounded-xl text-xs font-semibold border transition " +
        (t
          ? "bg-emerald-600 border-emerald-500 text-white"
          : "bg-zinc-800 border-zinc-700 text-gray-300");
    }));
}
async function toggleSpeaker() {
  ((speakerOn = !speakerOn),
    (speakerIcon.className = speakerOn
      ? "fa-solid fa-volume-high"
      : "fa-solid fa-volume-low"));
  const native = window.DuoCallNative;
  if (native && "function" == typeof native.setSpeaker) {
    try {
      return (
        native.setSpeaker(speakerOn),
        showToast(speakerOn ? "Speaker on" : "Speaker off"),
        void setTimeout(refreshNativeAudioStatus, 200)
      );
    } catch (e) {}
  }
  try {
    if (
      remoteVideo.setSinkId &&
      navigator.mediaDevices &&
      navigator.mediaDevices.enumerateDevices
    ) {
      const e = await navigator.mediaDevices.enumerateDevices(),
        t = e
          .filter((e) => "audiooutput" === e.kind)
          .find((e) => /speaker|default/i.test(e.label || ""));
      if (t)
        return (
          await remoteVideo.setSinkId(t.deviceId),
          void showToast(speakerOn ? "Speaker on" : "Earpiece")
        );
    }
  } catch (e) {}
  showToast(
    speakerOn ? "Speaker on — phone volume se confirm karo" : "Speaker off",
  );
}
function takeSnapshot() {
  try {
    const e =
      localVideo && localVideo.videoWidth
        ? localVideo
        : remoteVideo && remoteVideo.videoWidth
          ? remoteVideo
          : null;
    if (!e) return void showToast("Snapshot ke liye video call chahiye");
    const t = document.createElement("canvas");
    ((t.width = e.videoWidth), (t.height = e.videoHeight));
    const a = t.getContext("2d");
    if (!a) return;
    (e === localVideo && (a.translate(t.width, 0), a.scale(-1, 1)),
      a.drawImage(e, 0, 0, t.width, t.height),
      t.toBlob((e) => {
        if (!e) return;
        const t = URL.createObjectURL(e),
          a = document.createElement("a");
        ((a.href = t),
          (a.download = `duocall-snapshot-${Date.now()}.png`),
          document.body.appendChild(a),
          a.click(),
          a.remove(),
          setTimeout(() => URL.revokeObjectURL(t), 4e3),
          showToast("Snapshot saved to downloads"));
      }, "image/png"));
  } catch (e) {
    (console.warn("Snapshot failed:", e), showToast("Snapshot failed"));
  }
}
function loadHistory() {
  try {
    const e = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
    return Array.isArray(e) ? e : [];
  } catch (e) {
    return [];
  }
}
function saveHistory(e) {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(e.slice(0, 60)));
  } catch (e) {}
}
function beginCallRecord(e, t) {
  callRecord = {
    id: activeCallId || makeCallId(),
    direction: e,
    withVideo: !!t,
    startedAt: Date.now(),
    connectedAt: null,
  };
}
function finalizeCallRecord(e) {
  if (!callRecord) return;
  const t = callRecord;
  callRecord = null;
  const a = t.connectedAt
      ? Math.max(0, Math.round((Date.now() - t.connectedAt) / 1e3))
      : 0,
    i = e || (t.connectedAt ? "Completed" : "Cancelled"),
    n = loadHistory();
  (n.unshift({
    id: t.id,
    direction: t.direction,
    withVideo: t.withVideo,
    at: t.startedAt,
    duration: a,
    status: i,
  }),
    saveHistory(n));
}
function statusFromMessage(e) {
  const t = String(e || "").toLowerCase();
  return t.includes("missed")
    ? "Missed"
    : t.includes("declin")
      ? "Declined"
      : t.includes("cancel")
        ? "Cancelled"
        : t.includes("no answer")
          ? "No answer"
          : t.includes("offline") ||
              t.includes("could not") ||
              t.includes("lost") ||
              t.includes("fail")
            ? "Failed"
            : "";
}
function renderHistory() {
  const e = loadHistory();
  if (!e.length)
    return void (historyList.innerHTML =
      '<p class="text-center text-xs text-gray-500 py-10">Abhi tak koi call nahi hui.</p>');
  const t = ["Missed", "Declined", "Failed", "Cancelled", "No answer"];
  historyList.innerHTML = e
    .map((e) => {
      const a = "incoming" === e.direction,
        i = new Date(e.at).toLocaleString("en-IN", {
          day: "2-digit",
          month: "short",
          hour: "2-digit",
          minute: "2-digit",
        }),
        n = t.includes(e.status) ? "text-red-400" : "text-emerald-400",
        c =
          e.duration >= 60
            ? `${Math.floor(e.duration / 60)}m ${e.duration % 60}s`
            : e.duration
              ? `${e.duration}s`
              : "";
      return `\n          <div class="flex items-center gap-3 py-3 px-2">\n            <div class="w-9 h-9 rounded-full bg-zinc-800 flex items-center justify-center ${n}">\n              <i class="fa-solid ${e.withVideo ? "fa-video" : "fa-phone"} text-sm"></i>\n            </div>\n            <div class="flex-1 min-w-0">\n              <div class="flex items-center gap-1.5 text-sm font-semibold ${n}">\n                <i class="fa-solid ${a ? "fa-arrow-down-left" : "fa-arrow-up-right"} text-[10px]"></i>\n                <span>${a ? "Incoming" : "Outgoing"} ${e.withVideo ? "video" : "voice"}</span>\n              </div>\n              <div class="text-[11px] text-gray-400">${i}${c ? " · " + c : ""}</div>\n            </div>\n            <div class="text-[11px] font-medium ${n}">${escapeChatHtml(e.status)}</div>\n          </div>`;
    })
    .join("");
}
function setupSwipeAnswer() {
  let e = null,
    t = null;
  (incomingCallModal.addEventListener(
    "touchstart",
    (a) => {
      incomingCallModal.classList.contains("hidden") ||
        (1 === a.touches.length && ((e = a.touches[0].clientY), (t = e)));
    },
    { passive: !0 },
  ),
    incomingCallModal.addEventListener(
      "touchmove",
      (a) => {
        if (null === e || 1 !== a.touches.length) return;
        t = a.touches[0].clientY;
        const i = t - e;
        swipeHint &&
          ((swipeHint.style.opacity = String(
            Math.max(0.25, 1 - Math.abs(i) / 220),
          )),
          (swipeHint.style.transform = `translateY(${Math.max(-36, Math.min(36, i / 3))}px)`));
      },
      { passive: !0 },
    ),
    incomingCallModal.addEventListener(
      "touchend",
      () => {
        if (null === e) return;
        const a = (t || e) - e;
        ((e = null),
          (t = null),
          swipeHint &&
            ((swipeHint.style.opacity = ""), (swipeHint.style.transform = "")),
          a < -70
            ? acceptIncomingCall()
            : a > 70 && declineIncomingCall("Call declined"));
      },
      { passive: !0 },
    ),
    // M13 fix: a cancelled gesture (lock screen, notification, multi-touch)
    // must reset state without accepting/declining. Otherwise the stale
    // start/end values can trigger a wrong action on the next touchend.
    incomingCallModal.addEventListener(
      "touchcancel",
      () => {
        e = null;
        t = null;
        swipeHint &&
          ((swipeHint.style.opacity = ""), (swipeHint.style.transform = ""));
      },
      { passive: !0 },
    ));
}
const CAMERA_QUALITY_PRESETS = {
  auto: {
    label: "Auto",
    width: { ideal: 1280 },
    height: { ideal: 720 },
    frameRate: { ideal: 30 },
    maxBitrate: 15e5,
  },
  "480p": {
    label: "480p",
    width: { ideal: 854 },
    height: { ideal: 480 },
    frameRate: { ideal: 30 },
    maxBitrate: 8e5,
  },
  "720p": {
    label: "720p",
    width: { ideal: 1280 },
    height: { ideal: 720 },
    frameRate: { ideal: 30 },
    maxBitrate: 15e5,
  },
  "1080p": {
    label: "1080p",
    width: { ideal: 1920 },
    height: { ideal: 1080 },
    frameRate: { ideal: 30 },
    maxBitrate: 3e6,
  },
};
function cameraQualityPreset() {
  return (
    CAMERA_QUALITY_PRESETS[config.cameraQuality] || CAMERA_QUALITY_PRESETS.auto
  );
}
function buildVideoConstraints() {
  const e = cameraQualityPreset(),
    t = {
      width: { ...e.width },
      height: { ...e.height },
      frameRate: { ...e.frameRate },
    };
  return (
    "device" === config.cameraMode && config.cameraDeviceId
      ? (t.deviceId = { exact: config.cameraDeviceId })
      : (t.facingMode = "rear" === config.cameraMode ? "environment" : "user"),
    t
  );
}
function isConstraintError(e) {
  const t = e && e.name;
  return "OverconstrainedError" === t || "ConstraintNotSatisfiedError" === t;
}
function cameraErrorInfo(e) {
  const t = (e && e.name) || "";
  return "NotAllowedError" === t || "SecurityError" === t
    ? {
        short: "Camera permission denied",
        detail: "Chrome/App settings me Camera allow karo.",
      }
    : "NotFoundError" === t || "DevicesNotFoundError" === t
      ? {
          short: "Camera nahi mila",
          detail: "Is phone me koi camera available nahi hai.",
        }
      : "NotReadableError" === t || "TrackStartError" === t
        ? {
            short: "Camera busy hai",
            detail: "Dusri camera/video call app band karke retry karo.",
          }
        : isConstraintError(e)
          ? {
              short: "Camera/quality support nahi",
              detail: "Auto ya dusri quality try karo.",
            }
          : "AbortError" === t
            ? { short: "Camera start abort hua", detail: "Dobara try karo." }
            : {
                short: "Camera start nahi hua",
                detail: t ? "Error: " + t : "Dobara try karo.",
              };
}
function showCameraError(e, t) {
  const a = cameraErrorInfo(e);
  (t && console.warn(t + ":", e),
    showToast(a.short),
    cameraStatus && (cameraStatus.innerText = a.detail),
    cameraTestStatus && (cameraTestStatus.innerText = a.detail));
}
function isFrontCameraSelected() {
  if ("device" === config.cameraMode && config.cameraDeviceId) {
    const e = cameraDevices.find((e) => e.deviceId === config.cameraDeviceId);
    return /front|selfie|user|facetime/i.test((e && e.label) || "");
  }
  return "rear" !== config.cameraMode;
}
function applyMirrorClasses() {
  const e = isFrontCameraSelected();
  try {
    (pipSwapped
      ? (localVideo.classList.remove("-scale-x-100"),
        remoteVideo.classList.toggle("-scale-x-100", e))
      : (localVideo.classList.toggle("-scale-x-100", e),
        remoteVideo.classList.remove("-scale-x-100")),
      cameraTestVideo && cameraTestVideo.classList.toggle("-scale-x-100", e));
  } catch (e) {}
}
function getCameraModeLabel() {
  if ("rear" === config.cameraMode) return "Rear";
  if ("device" === config.cameraMode) {
    const e = cameraDevices.find((e) => e.deviceId === config.cameraDeviceId);
    return (e && e.label) || "Other camera";
  }
  return "Front";
}
function updateCameraStatusText() {
  if (!cameraStatus) return;
  const e =
    rawLocalStream && rawLocalStream.getVideoTracks
      ? rawLocalStream.getVideoTracks()[0]
      : null;
  let t = "";
  try {
    const a = e && e.getSettings ? e.getSettings() : {};
    a.width && a.height && (t = " • " + a.width + "x" + a.height);
  } catch (e) {}
  cameraStatus.innerText =
    getCameraModeLabel() + t + " • " + cameraQualityPreset().label;
}
function populateCameraDeviceSelects() {
  [cameraDeviceSelect, cameraTestDeviceSelect].filter(Boolean).forEach((e) => {
    e.innerHTML = "";
    const t = document.createElement("option");
    ((t.value = ""),
      (t.textContent = "Auto (Front / Rear)"),
      e.appendChild(t),
      cameraDevices.forEach((t, a) => {
        const i = document.createElement("option");
        ((i.value = t.deviceId),
          (i.textContent = t.label || "Camera " + (a + 1)),
          e.appendChild(i));
      }),
      (e.value =
        "device" === config.cameraMode && config.cameraDeviceId
          ? config.cameraDeviceId
          : ""));
  });
}
function updateCameraUI() {
  try {
    (document.querySelectorAll(".camera-source-chip").forEach((e) => {
      const t = e.dataset.camera === config.cameraMode;
      e.className =
        "camera-source-chip py-2 rounded-xl text-xs font-semibold border transition " +
        (t
          ? "bg-emerald-600 border-emerald-500 text-white"
          : "bg-zinc-800 border-zinc-700 text-gray-300");
    }),
      document.querySelectorAll(".camera-quality-chip").forEach((e) => {
        const t = e.dataset.quality === config.cameraQuality;
        e.className =
          "camera-quality-chip py-2 rounded-xl text-xs font-semibold border transition " +
          (t
            ? "bg-emerald-600 border-emerald-500 text-white"
            : "bg-zinc-800 border-zinc-700 text-gray-300");
      }));
  } catch (e) {}
  (cameraDeviceSelect &&
    (cameraDeviceSelect.classList.toggle("hidden", 0 === cameraDevices.length),
    "device" === config.cameraMode
      ? (cameraDeviceSelect.value = config.cameraDeviceId)
      : (cameraDeviceSelect.value = "")),
    cameraTestDeviceSelect &&
      (cameraTestDeviceSelect.classList.toggle(
        "hidden",
        0 === cameraDevices.length,
      ),
      "device" === config.cameraMode
        ? (cameraTestDeviceSelect.value = config.cameraDeviceId)
        : (cameraTestDeviceSelect.value = "")),
    torchToggleBtn &&
      (torchToggleBtn.classList.toggle("hidden", !torchSupported),
      (torchToggleBtn.innerHTML =
        '<i class="fa-solid fa-lightbulb mr-1"></i> Torch: ' +
        (torchOn ? "ON" : "OFF"))),
    cameraTestTorchBtn &&
      (cameraTestTorchBtn.classList.toggle("hidden", !cameraTestTorchSupported),
      (cameraTestTorchBtn.innerHTML =
        '<i class="fa-solid fa-lightbulb mr-1"></i> Torch: ' +
        (cameraTestTorchOn ? "ON" : "OFF"))));
}
async function refreshCameraDevices() {
  try {
    if (navigator.mediaDevices && navigator.mediaDevices.enumerateDevices) {
      const e = await navigator.mediaDevices.enumerateDevices();
      cameraDevices = e.filter((e) => "videoinput" === e.kind);
    } else cameraDevices = [];
  } catch (e) {
    cameraDevices = [];
  }
  return (populateCameraDeviceSelects(), updateCameraUI(), cameraDevices);
}
function refreshTorchCapability(e) {
  try {
    const t =
      e && "function" == typeof e.getCapabilities ? e.getCapabilities() : {};
    torchSupported = !!t.torch;
  } catch (e) {
    torchSupported = !1;
  }
  (torchSupported || (torchOn = !1), updateCameraUI());
}
function refreshCameraTestTorch(e) {
  try {
    const t =
      e && "function" == typeof e.getCapabilities ? e.getCapabilities() : {};
    cameraTestTorchSupported = !!t.torch;
  } catch (e) {
    cameraTestTorchSupported = !1;
  }
  (cameraTestTorchSupported || (cameraTestTorchOn = !1), updateCameraUI());
}
async function applyTorch(e, t) {
  if (!e || "function" != typeof e.applyConstraints)
    throw new Error("Torch unsupported");
  await e.applyConstraints({ advanced: [{ torch: !!t }] });
}
async function toggleTorch() {
  const e =
    rawLocalStream && rawLocalStream.getVideoTracks
      ? rawLocalStream.getVideoTracks()[0]
      : null;
  if (!e || !torchSupported)
    return void showToast("Torch is camera pe available nahi");
  const t = !torchOn;
  try {
    (await applyTorch(e, t),
      (torchOn = t),
      updateCameraUI(),
      showToast(t ? "Torch ON" : "Torch OFF"));
  } catch (e) {
    showToast("Torch change nahi hua");
  }
}
async function toggleCameraTestTorch() {
  const e =
    cameraTestStream && cameraTestStream.getVideoTracks
      ? cameraTestStream.getVideoTracks()[0]
      : null;
  if (!e || !cameraTestTorchSupported)
    return void showToast("Torch is camera pe available nahi");
  const t = !cameraTestTorchOn;
  try {
    (await applyTorch(e, t),
      (cameraTestTorchOn = t),
      updateCameraUI(),
      showToast(t ? "Torch ON" : "Torch OFF"));
  } catch (e) {
    showToast("Torch change nahi hua");
  }
}
function applyVideoBitrateToSender(e) {
  if (currentCall && currentCall.peerConnection && e)
    try {
      const t = currentCall.peerConnection
        .getSenders()
        .find((e) => e.track && "video" === e.track.kind);
      if (
        !t ||
        "function" != typeof t.getParameters ||
        "function" != typeof t.setParameters
      )
        return;
      const a = t.getParameters();
      ((a.encodings && 0 !== a.encodings.length) || (a.encodings = [{}]),
        (a.encodings[0].maxBitrate = e),
        (a.degradationPreference = "balanced"));
      const i = t.setParameters(a);
      i &&
        "function" == typeof i.catch &&
        i.catch((e) => console.warn("Video bitrate tuning failed:", e));
    } catch (e) {
      console.warn("Video bitrate tuning failed:", e);
    }
}
function tuneVideoQuality(e) {
  e &&
    e.peerConnection &&
    applyVideoBitrateToSender(cameraQualityPreset().maxBitrate);
}
async function acquireUserMedia(e) {
  const t = { echoCancellation: !0, noiseSuppression: !0, autoGainControl: !0 };
  if (!e) return navigator.mediaDevices.getUserMedia({ audio: t, video: !1 });
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: t,
      video: buildVideoConstraints(),
    });
  } catch (e) {
    if (!isConstraintError(e)) throw e;
    const a = "rear" === config.cameraMode ? "environment" : "user",
      i = cameraQualityPreset();
    try {
      const e = await navigator.mediaDevices.getUserMedia({
        audio: t,
        video: {
          facingMode: a,
          width: { ...i.width },
          height: { ...i.height },
          frameRate: { ...i.frameRate },
        },
      });
      return (
        "device" === config.cameraMode &&
          ((config.cameraMode = "environment" === a ? "rear" : "front"),
          (config.cameraDeviceId = ""),
          saveConfig(),
          updateCameraUI()),
        e
      );
    } catch (e) {
      if (!isConstraintError(e)) throw e;
      return (
        "device" === config.cameraMode &&
          ((config.cameraMode = "front"), (config.cameraDeviceId = "")),
        "auto" !== config.cameraQuality && (config.cameraQuality = "auto"),
        saveConfig(),
        updateCameraUI(),
        showToast(
          "Selected camera/quality support nahi — default camera use ho raha hai",
        ),
        navigator.mediaDevices.getUserMedia({
          audio: t,
          video: { facingMode: a },
        })
      );
    }
  }
}
async function acquireVideoOnly() {
  try {
    return await navigator.mediaDevices.getUserMedia({
      video: buildVideoConstraints(),
      audio: !1,
    });
  } catch (e) {
    if (!isConstraintError(e)) throw e;
    const t = "rear" === config.cameraMode ? "environment" : "user",
      a = cameraQualityPreset();
    try {
      const e = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: t,
          width: { ...a.width },
          height: { ...a.height },
          frameRate: { ...a.frameRate },
        },
        audio: !1,
      });
      return (
        "device" === config.cameraMode &&
          ((config.cameraMode = "environment" === t ? "rear" : "front"),
          (config.cameraDeviceId = ""),
          saveConfig(),
          updateCameraUI()),
        e
      );
    } catch (e) {
      if (!isConstraintError(e)) throw e;
      return (
        "device" === config.cameraMode &&
          ((config.cameraMode = "front"), (config.cameraDeviceId = "")),
        "auto" !== config.cameraQuality && (config.cameraQuality = "auto"),
        saveConfig(),
        updateCameraUI(),
        showToast(
          "Selected camera/quality support nahi — default camera use ho raha hai",
        ),
        navigator.mediaDevices.getUserMedia({
          video: { facingMode: t },
          audio: !1,
        })
      );
    }
  }
}
async function replaceCameraTrackInStreams(e, t = !0) {
  const a =
      rawLocalStream && rawLocalStream.getVideoTracks
        ? rawLocalStream.getVideoTracks()[0]
        : null,
    i =
      localStream && localStream.getVideoTracks
        ? localStream.getVideoTracks()[0]
        : null,
    n = !(!localStream || !rawLocalStream || localStream !== rawLocalStream);
  (stopFilterPipeline(),
    rawLocalStream || (rawLocalStream = new MediaStream()),
    rawLocalStream.getVideoTracks().forEach((t) => {
      if (t !== e)
        try {
          rawLocalStream.removeTrack(t);
        } catch (e) {}
    }),
    rawLocalStream.getVideoTracks().includes(e) || rawLocalStream.addTrack(e));
  let c = e;
  "none" !== videoFilter && (c = buildFilteredVideoTrack(rawLocalStream) || e);
  try {
    e.enabled = t;
  } catch (e) {}
  if (c !== e)
    try {
      c.enabled = t;
    } catch (e) {}
  if (
    (localStream || (localStream = new MediaStream()),
    n
      ? c !== e &&
        (localStream = new MediaStream([...rawLocalStream.getAudioTracks(), c]))
      : (localStream.getVideoTracks().forEach((e) => {
          if (e !== c)
            try {
              localStream.removeTrack(e);
            } catch (e) {}
        }),
        localStream.getVideoTracks().includes(c) || localStream.addTrack(c)),
    currentCall && currentCall.peerConnection)
  )
    try {
      const e = currentCall.peerConnection
        .getSenders()
        .find((e) => e.track && "video" === e.track.kind);
      e && "function" == typeof e.replaceTrack && (await e.replaceTrack(c));
    } catch (e) {
      console.warn("Camera replaceTrack failed:", e);
    }
  if (a && a !== e)
    try {
      a.stop();
    } catch (e) {}
  if (i && i !== c && i !== a)
    try {
      i.stop();
    } catch (e) {}
  const o = pipSwapped ? remoteVideo : localVideo;
  return (
    o && ((o.srcObject = new MediaStream([c])), o.play().catch(() => {})),
    applyMirrorClasses(),
    applyVideoBitrateToSender(cameraQualityPreset().maxBitrate),
    (torchOn = !1),
    refreshTorchCapability(e),
    attachCameraRecovery(e),
    c
  );
}
let cameraRecoveryTimer = null,
  cameraRecovering = !1,
  cameraRecoveryAttempts = 0;
function attachCameraRecovery(e) {
  if (!e || e.__duocallRecovery) return;
  try {
    e.__duocallRecovery = !0;
    e.addEventListener("ended", handleCameraTrackEnded);
  } catch (t) {}
}
function handleCameraTrackEnded() {
  if (!currentCall) return;
  showToast("Camera disconnect hui — wapas connect kar rahe hain");
  cameraRecoveryTimer && clearTimeout(cameraRecoveryTimer);
  cameraRecoveryTimer = setTimeout(recoverCameraTrack, 1200);
}
async function recoverCameraTrack() {
  if (cameraRecovering || cameraSwitchBusy || !currentCall) return;
  if (cameraRecoveryAttempts >= 10)
    return void showToast("Camera recover nahi ho payi — manually switch karo");
  cameraRecovering = !0;
  cameraRecoveryAttempts++;
  try {
    const e = (await acquireVideoOnly()).getVideoTracks()[0];
    if (!e) throw new Error("No camera track");
    await replaceCameraTrackInStreams(e, isVideoEnabled);
    cameraRecoveryAttempts = 0;
    updateCameraStatusText();
    showToast("Camera wapas connect ho gayi");
  } catch (e) {
    showCameraError(e, "Camera recovery failed");
    cameraRecoveryTimer && clearTimeout(cameraRecoveryTimer);
    cameraRecoveryTimer = setTimeout(recoverCameraTrack, 5000);
  } finally {
    cameraRecovering = !1;
  }
}
function isCameraTrackDead() {
  const e =
    rawLocalStream && rawLocalStream.getVideoTracks
      ? rawLocalStream.getVideoTracks()[0]
      : null;
  return !e || "ended" === e.readyState;
}
function attachMicRecovery(e) {
  if (!e || e.__duocallMicRecovery) return;
  try {
    e.__duocallMicRecovery = !0;
    e.addEventListener("ended", () => {
      if (!currentCall) return;
      showToast("Mic disconnect hua — wapas connect kar rahe hain");
      setTimeout(() => recoverMicTrack(), 500);
    });
  } catch (t) {}
}
function resumeAudioPipeline() {
  try {
    audioProcessingContext &&
      "suspended" === audioProcessingContext.state &&
      audioProcessingContext.resume().catch(() => {});
  } catch (e) {}
  try {
    voiceProcessingContext &&
      "suspended" === voiceProcessingContext.state &&
      voiceProcessingContext.resume().catch(() => {});
  } catch (e) {}
  try {
    if (keepAliveAudio) {
      if (document.hidden)
        keepAliveAudio.paused && keepAliveAudio.play().catch(() => {});
      else !keepAliveAudio.paused && keepAliveAudio.pause();
    }
  } catch (e) {}
}
function initCameraStability() {
  try {
    document.addEventListener("visibilitychange", () => {
      if ("visible" !== document.visibilityState) {
        try {
          currentCall &&
            keepAliveAudio &&
            keepAliveAudio.paused &&
            keepAliveAudio.play().catch(() => {});
        } catch (e) {}
        return;
      }
      try {
        currentCall && requestCallWakeLock();
      } catch (e) {}
      resumeAudioPipeline();
      try {
        currentCall && isCameraTrackDead() && handleCameraTrackEnded();
      } catch (e) {}
      try {
        if (currentCall && rawLocalStream && rawLocalStream.getAudioTracks) {
          const t = rawLocalStream.getAudioTracks()[0];
          (!t || "ended" === t.readyState) && recoverMicTrack();
        }
      } catch (e) {}
    });
  } catch (e) {}
  try {
    navigator.mediaDevices &&
      navigator.mediaDevices.addEventListener &&
      navigator.mediaDevices.addEventListener("devicechange", () => {
        try {
          refreshCameraDevices();
        } catch (e) {}
      });
  } catch (e) {}
}
async function applyCameraSelection() {
  if (cameraSwitchBusy) return !1;
  if (
    !localStream ||
    !localStream.getVideoTracks ||
    0 === localStream.getVideoTracks().length
  )
    return (
      cameraTestStream
        ? await startCameraTest()
        : (showToast("Camera saved: " + getCameraModeLabel()),
          updateCameraStatusText()),
      !0
    );
  cameraSwitchBusy = !0;
  let e = null;
  try {
    const r =
      rawLocalStream && rawLocalStream.getVideoTracks
        ? rawLocalStream.getVideoTracks()[0]
        : null;
    if (r && "live" === r.readyState && "function" == typeof r.applyConstraints)
      try {
        await r.applyConstraints(buildVideoConstraints());
        applyMirrorClasses();
        (torchOn = !1);
        refreshTorchCapability(r);
        applyVideoBitrateToSender(cameraQualityPreset().maxBitrate);
        updateCameraStatusText();
        showToast("Camera: " + getCameraModeLabel());
        return !0;
      } catch (a) {}
    if (
      ((e = (
        await navigator.mediaDevices.getUserMedia({
          video: buildVideoConstraints(),
          audio: !1,
        })
      ).getVideoTracks()[0]),
      !e)
    )
      throw new Error("No camera track");
    return (
      await replaceCameraTrackInStreams(e, isVideoEnabled),
      updateCameraStatusText(),
      showToast("Camera: " + getCameraModeLabel()),
      !0
    );
  } catch (t) {
    if (e)
      try {
        e.stop();
      } catch (e) {}
    return (showCameraError(t, "Camera switch failed"), !1);
  } finally {
    cameraSwitchBusy = !1;
  }
}
async function selectCamera(e, t) {
  if ("device" === e && !t)
    return (
      showToast("Other camera select karo"),
      cameraDeviceSelect && cameraDeviceSelect.classList.remove("hidden"),
      void (
        cameraTestDeviceSelect &&
        cameraTestDeviceSelect.classList.remove("hidden")
      )
    );
  const a = { mode: config.cameraMode, id: config.cameraDeviceId };
  ((config.cameraMode = e),
    (config.cameraDeviceId = "device" === e ? t : ""),
    (facingMode = "rear" === e ? "environment" : "user"),
    saveConfig(),
    updateCameraUI());
  (await applyCameraSelection()) ||
    ((config.cameraMode = a.mode),
    (config.cameraDeviceId = a.id),
    (facingMode = "rear" === a.mode ? "environment" : "user"),
    saveConfig(),
    updateCameraUI());
}
async function setCameraQuality(e) {
  if (!CAMERA_QUALITY_PRESETS[e]) return;
  const t = config.cameraQuality;
  if (
    ((config.cameraQuality = e),
    saveConfig(),
    updateCameraUI(),
    cameraTestStream)
  )
    return void (await startCameraTest());
  const a =
    rawLocalStream && rawLocalStream.getVideoTracks
      ? rawLocalStream.getVideoTracks()[0]
      : null;
  if (!a)
    return (
      showToast("Quality saved: " + cameraQualityPreset().label),
      void updateCameraStatusText()
    );
  const i = cameraQualityPreset();
  try {
    (await a.applyConstraints({
      width: { ...i.width },
      height: { ...i.height },
      frameRate: { ...i.frameRate },
    }),
      applyVideoBitrateToSender(i.maxBitrate),
      updateCameraStatusText(),
      showToast("Camera quality: " + i.label));
  } catch (e) {
    if (isConstraintError(e)) {
      let e = null;
      try {
        return (
          (e = (
            await navigator.mediaDevices.getUserMedia({
              video: buildVideoConstraints(),
              audio: !1,
            })
          ).getVideoTracks()[0]),
          await replaceCameraTrackInStreams(e, isVideoEnabled),
          updateCameraStatusText(),
          void showToast("Camera quality: " + i.label)
        );
      } catch (a) {
        if (e)
          try {
            e.stop();
          } catch (e) {}
        return (
          (config.cameraQuality = t),
          saveConfig(),
          updateCameraUI(),
          void showCameraError(a, "Quality change failed")
        );
      }
    }
    ((config.cameraQuality = t),
      saveConfig(),
      updateCameraUI(),
      showCameraError(e, "Quality change failed"));
  }
}
async function startCameraTest() {
  if (!cameraTestVideo) return;
  if (!cameraTestModal || cameraTestModal.classList.contains("hidden")) return;
  const e = ++cameraTestToken;
  (stopCameraTestStream(),
    cameraTestStatus && (cameraTestStatus.innerText = "Starting camera..."));
  try {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia)
      throw new Error("MediaDevices unavailable");
    const t = await acquireVideoOnly();
    if (
      e !== cameraTestToken ||
      !cameraTestModal ||
      cameraTestModal.classList.contains("hidden")
    )
      return void t.getTracks().forEach((e) => {
        try {
          e.stop();
        } catch (e) {}
      });
    ((cameraTestStream = t),
      (cameraTestVideo.srcObject = t),
      cameraTestVideo.play().catch(() => {}));
    const a = t.getVideoTracks()[0];
    ((cameraTestTorchOn = !1), refreshCameraTestTorch(a), applyMirrorClasses());
    let i = "";
    try {
      const e = a && a.getSettings ? a.getSettings() : {};
      e.width && e.height && (i = " • " + e.width + "x" + e.height);
    } catch (e) {}
    (cameraTestStatus &&
      (cameraTestStatus.innerText =
        getCameraModeLabel() + i + " • " + cameraQualityPreset().label),
      updateCameraUI(),
      refreshCameraDevices());
  } catch (e) {
    (showCameraError(e, "Camera test failed"),
      cameraTestStatus &&
        (cameraTestStatus.innerText = cameraErrorInfo(e).detail));
  }
}
function stopCameraTestStream() {
  if (
    (cameraTestStream &&
      (cameraTestStream.getTracks().forEach((e) => {
        try {
          e.stop();
        } catch (e) {}
      }),
      (cameraTestStream = null)),
    cameraTestVideo)
  )
    try {
      cameraTestVideo.srcObject = null;
    } catch (e) {}
  ((cameraTestTorchOn = !1), (cameraTestTorchSupported = !1), updateCameraUI());
}
async function openCameraTest() {
  currentCall || reconnectState || isStartingCall
    ? showToast(
        "Call/reconnect ke dauran Effects panel se camera settings karo",
      )
    : cameraTestModal &&
      (cameraTestModal.classList.remove("hidden"),
      focusTvOverlay(cameraTestModal, closeCameraTestBtn),
      await refreshCameraDevices(),
      await startCameraTest());
}
function closeCameraTest() {
  (cameraTestToken++,
    stopCameraTestStream(),
    cameraTestModal && cameraTestModal.classList.add("hidden"));
}
function syncCameraStateFromConfig() {
  ((facingMode = "rear" === config.cameraMode ? "environment" : "user"),
    updateCameraUI(),
    applyMirrorClasses());
}
async function getMediaStream(e = !1) {
  (stopLocalMedia(), resetCallControls());
  try {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia)
      throw new Error("MediaDevices API unavailable");
    const t = await acquireUserMedia(e);
    rawLocalStream = t;
    try {
      rawLocalStream.getAudioTracks()[0] &&
        attachMicRecovery(rawLocalStream.getAudioTracks()[0]);
      e &&
        rawLocalStream.getVideoTracks()[0] &&
        attachCameraRecovery(rawLocalStream.getVideoTracks()[0]);
    } catch (e) {}
    const a = await applyAudioPolish(t);
    return (
      (hdVoicePending = !0 === config.studioAudio && a === t),
      (localStream = a),
      (localStream = applyVoiceEffect(localStream)),
      (localStream = applyVideoFilterToStream(localStream, e)),
      (localVideo.srcObject = localStream),
      localVideo.play().catch(() => {}),
      e
        ? (localVideoContainer.classList.remove("hidden"),
          refreshTorchCapability(
            rawLocalStream ? rawLocalStream.getVideoTracks()[0] : null,
          ),
          updateCameraStatusText(),
          applyMirrorClasses(),
          refreshCameraDevices())
        : localVideoContainer.classList.add("hidden"),
      setupVisualizer(localStream),
      localStream
    );
  } catch (t) {
    if ((stopLocalMedia(), e)) showCameraError(t, "Device media error");
    else {
      console.error("Device media error:", t);
      showToast(
        navigator.mediaDevices && navigator.mediaDevices.getUserMedia
          ? "Mic permission denied!"
          : "Mic needs HTTPS",
      );
    }
    throw t;
  }
}
function cancelOutgoingCall() {
  isStartingCall && ((callCancelled = !0), endCall(!1, "Call cancelled"));
}
async function startCall(e = !1) {
  try { showActiveCall(); } catch (err) {}
  if (isStartingCall) return void showToast("Cancelling call...");
  // DIRECT-CALL: must be paired with a friend before calling.
  if (!getTargetPeerId())
    return void showToast("Pehle friend ka invite link kholein — phir call karein");
  if (!peer || !peerReady)
    return void showToast("Still connecting to P2P network...");
  if (currentCall)
    return void showToast(
      reconnectState ? "Still reconnecting..." : "Already in a call",
    );
  if (reconnectState) return void showToast("Still reconnecting...");
  (closeCameraTest(),
    (isStartingCall = !0),
    (callCancelled = !1),
    setCallPhase("connecting"),
    (callStateLabel.innerText = "Ringing..."),
    pulseEffect.classList.add("voice-pulse"),
    dialControls.classList.add("hidden"),
    cancelControls.classList.remove("hidden"),
    cancelControls.classList.add("flex"));
  const t = makeCallId();
  ((activeCallId = t),
    (activeCallWithVideo = e),
    (callInitiator = !0),
    beginCallRecord("outgoing", e));
  try {
    notifyNativeCallState(!0);
    const a = peer,
      i = getTargetPeerId(),
      n = await getMediaStream(e);
    if (currentCall || peer !== a || !peerReady || activeCallId !== t)
      throw new Error("Call state changed while getting media");
    let c = await waitForControlConnection(i, 1500);
    // Always send the background push so the native listener can ring even
    // when the callee's WebView is alive but suspended in the background.
    const pushSent = await notifyRemoteCall(t, e);
    if (currentCall || peer !== a || !peerReady || activeCallId !== t)
      throw new Error("Call state changed while sending notification");
    // Presence says the friend is offline. A control connection that still
    // looks open is stale, and peer.call() would then die after a few seconds
    // with an ICE error instead of waiting for the friend to come online.
    if (!partnerOnline && c) {
      try {
        c.close();
      } catch (err) {}
      if (controlConn === c) controlConn = null;
      c = null;
    }
    if (!c && pushSent)
      showToast("Friend offline — notification bhej di, 30s intezaar...");
    if (!c || !c.open) {
      c = await waitForTargetOnline(
        i,
        pushSent ? 3e4 : 7e3,
        () => callCancelled,
      );
      if (pushSent && (!c || !c.open)) {
        if (currentCall || peer !== a || !peerReady || activeCallId !== t)
          throw new Error("Call state changed while waiting for answer");
        // No answer: callee may still be ringing natively, so send a cancel
        // push to stop the ringtone and notification immediately.
        return void endCall(!0, "No answer", { notifyRemote: !0 });
      }
    }
    if (currentCall || peer !== a || !peerReady || activeCallId !== t)
      throw new Error("Call state changed while opening control channel");
    showToast(`Calling ${partnerName.innerText}...`);
    const o = a.call(i, n, {
      metadata: { hasVideo: e, callId: t },
      sdpTransform: boostOpusBitrate,
    });
    if (!o) throw new Error("Call object was not created");
    ((activeCallId = t),
      (activeCallWithVideo = e),
      (callInitiator = !0),
      setupCallEvents(o, e, !0),
      startOutgoingTimeout(o));
  } catch (e) {
    // M8 fix: always release the native call state on any failure path.
    // Previously the "currentCall" and "state changed" branches left
    // setCallActive(true) stuck, blocking background ring/presence logic.
    try {
      notifyNativeCallState(!1);
    } catch (ignored) {}
    (console.error("Start call failed:", e),
      currentCall
        ? (stopLocalMedia(),
          resetCallControls(),
          (callStateLabel.innerText = "Incoming call..."),
          pulseEffect.classList.remove("voice-pulse"))
        : activeCallId === t
          ? endCall(!1, "Call could not start", { notifyRemote: !1 })
          : (pulseEffect.classList.remove("voice-pulse"),
            stopLocalMedia(),
            resetCallControls()));
  } finally {
    isStartingCall = !1;
  }
}
function tuneAudioQuality(e, t) {
  const a = Math.max(32e3, Math.min(64e3, Math.round(Number(t) || Number(audioBitrateTarget) || 64e3)));
  if (e && e.peerConnection)
    try {
      const t = e.peerConnection
        .getSenders()
        .find((e) => e.track && "audio" === e.track.kind);
      if (!t) return;
      const i = t.getParameters();
      if (!i) return;
      ((i.encodings && i.encodings.length) || (i.encodings = [{}]),
        (i.encodings[0].maxBitrate = a),
        t.setParameters(i).catch((e) => {
          console.warn("Audio quality tuning failed:", e);
        }));
    } catch (e) {
      console.warn("Audio quality tuning failed:", e);
    }
}
function boostOpusBitrate(e) {
  try {
    if (!e || "string" != typeof e) return e;
    const t = e.match(/a=rtpmap:(\d+) opus\/48000\/2/i);
    if (!t || !t[1]) return e;
    const a = t[1],
      i = e.includes("\r\n") ? "\r\n" : "\n",
      n = e.split(i),
      target = Math.max(
        32e3,
        Math.min(64e3, Math.round(Number(audioBitrateTarget) || 64e3)),
      ),
      params = {
        useinbandfec: 1,
        usedtx: 0,
        stereo: 0,
        "sprop-stereo": 0,
        minptime: 10,
        maxaveragebitrate: target,
      },
      keys = Object.keys(params),
      fmtp = keys.map((e) => e + "=" + params[e]).join(";");
    let c = !1;
    const o = n.map((r) => {
      if (!r.startsWith("a=fmtp:" + a)) return r;
      c = !0;
      const s = r
        .slice(("a=fmtp:" + a).length)
        .trim()
        .split(";")
        .map((e) => e.trim())
        .filter(Boolean)
        .filter((e) => !keys.includes(e.split("=")[0].toLowerCase()));
      return "a=fmtp:" + a + " " + s.concat(fmtp).join(";");
    });
    if (!c) {
      const t = o.findIndex((e) => e.startsWith("a=rtpmap:" + a));
      t >= 0 && o.splice(t + 1, 0, "a=fmtp:" + a + " " + fmtp);
    }
    return o.join(i);
  } catch (t) {
    return e;
  }
}
function applyLowLatencyReceiverTuning(e) {
  jitterBufferTargetMs = 10;
  jitterEma = null;
  jitterTargetChangedAt = 0;
  try {
    const t = e && e.peerConnection;
    if (!t) return;
    t.getReceivers().forEach((e) => {
      try {
        e &&
          e.track &&
          "audio" === e.track.kind &&
          "jitterBufferTarget" in e &&
          (e.jitterBufferTarget = 10);
      } catch (e) {}
    });
  } catch (e) {}
}
async function acceptIncomingCall() {
  // Dedupe: a double tap / swipe + click must not answer twice.
  if (_acceptInProgress) return;
  if (!currentCall)
    return (
      stopRingtone(),
      closeIncomingNotification(),
      hideIncomingUi(),
      void (callStateLabel.innerText = "Ready to call")
    );
  _acceptInProgress = !0;
  (closeCameraTest(),
    clearIncomingTimeout(),
    cancelReconnect(),
    stopRingtone(),
    closeIncomingNotification(),
    hideIncomingUi(),
    (callStateLabel.innerText = "Connecting..."));
  // Modal is already hidden by hideIncomingUi(). Show the call screen on the
  // NEXT animation frame so WebView never composites both (or neither) at once.
  const revealCallScreen = () => {
    try {
      // hideIncomingUi() no longer touches callView, so showActiveCall() is
      // now the single owner of the call screen (no competing inline styles).
      showActiveCall();
      window.scrollTo(0, 0);
      document.body.style.transform = "translateZ(0)";
      void document.body.offsetHeight;
      document.body.style.transform = "";
    } catch (e) {}
  };
  if (window.requestAnimationFrame)
    requestAnimationFrame(() => requestAnimationFrame(revealCallScreen));
  else revealCallScreen();
  try {
    const e = currentCall,
      t = e.metadata?.hasVideo || !1;
    notifyNativeCallState(!0);
    setCallPhase("connecting");
    // Bound media acquisition so a slow permission prompt can't hang the
    // accept flow past the caller's timeout. 12s is enough on slow devices.
    const a = await Promise.race([
      getMediaStream(t),
      new Promise((_, rej) => setTimeout(() => rej(new Error("MediaTimeout")), 12e3)),
    ]);
    if (currentCall !== e) { _acceptInProgress = !1; return void stopLocalMedia(); }
    (setupCallEvents(e, t, !1),
      e.answer(a, { sdpTransform: boostOpusBitrate }),
      attachCallHealth(e));
    _acceptInProgress = !1;
  } catch (e) {
    logCallFailure("accept", e && e.message ? e.message : e);
    _acceptInProgress = !1;
    (console.error("Accept call failed:", e),
      endCall(!1, "Could not access microphone"));
  }
}
function callAudioRouteText(d) {
  if (!d) return "Route: —";
  const route =
    "bt" === d.route
      ? "Bluetooth"
      : "speaker" === d.route
        ? "Speaker"
        : "phone" === d.route
          ? "Phone / Earpiece"
          : "Default";
  let s = "Route: " + route;
  (d.btHfp && (s += " • HFP connected"),
    d.sco && (s += " • SCO ON"),
    d.preferred && "auto" !== d.preferred && (s += " • forced: " + d.preferred));
  return s;
}
function updateCallAudioStatus(d) {
  if (!callAudioStatus) return;
  (callAudioStatus.innerText = callAudioRouteText(d),
    (callAudioStatus.className =
      "text-[11px] mt-1 " +
      (d && "bt" === d.route && d.sco
        ? "text-emerald-400"
        : d && d.btHfp
          ? "text-amber-400"
          : "text-gray-400")));
}
function refreshNativeAudioStatus() {
  const n = window.DuoCallNative;
  if (!n || "function" != typeof n.getAudioRoute) {
    return void (
      callAudioStatus &&
      ((callAudioStatus.innerText =
        "Route: web mode — BT routing phone settings par depend karta hai"),
      (callAudioStatus.className = "text-[11px] mt-1 text-gray-400"))
    );
  }
  try {
    updateCallAudioStatus(JSON.parse(n.getAudioRoute() || "{}"));
  } catch (e) {}
}
function sendNativeAudioRoute() {
  const n = window.DuoCallNative;
  if (!n || "function" != typeof n.setAudioRoute) return;
  try {
    n.setAudioRoute(config.audioRoute || "auto");
  } catch (e) {}
}
function nativeAudioRoute() {
  const n = window.DuoCallNative;
  if (!n || "function" != typeof n.getAudioRoute) return null;
  try {
    return JSON.parse(n.getAudioRoute() || "{}");
  } catch (e) {
    return null;
  }
}
function isNativeBtActive() {
  const d = nativeAudioRoute();
  if (d) {
    if ("bt" === d.route) return !0;
    if (!0 === d.btHfp && !0 === d.sco) return !0;
    if ("bt" === d.preferred && !0 === d.btHfp) return !0;
  }
  const n = window.DuoCallNative;
  if (
    n &&
    "function" == typeof n.isBluetoothConnected &&
    ("auto" === config.audioRoute || "bt" === config.audioRoute)
  )
    try {
      return !0 === n.isBluetoothConnected();
    } catch (e) {}
  return !1;
}
function reapplyNativeAudioRoute() {
  const n = window.DuoCallNative;
  if (!n || "function" != typeof n.setAudioRoute) return;
  const apply = () => {
    try {
      n.setAudioRoute(config.audioRoute || "auto");
    } catch (e) {}
  };
  (apply(), setTimeout(apply, 350), setTimeout(apply, 1100));
  const token = ++nativeRouteFixToken;
  setTimeout(() => {
    if (token !== nativeRouteFixToken || !currentCall) return;
    const d = nativeAudioRoute();
    if (!d || !0 !== d.btHfp || !0 === d.sco) return;
    if ("phone" === config.audioRoute || "speaker" === config.audioRoute) return;
    if ("function" == typeof n.retryBluetooth)
      try {
        n.retryBluetooth();
      } catch (e) {}
  }, 1600);
}
function enforceHdBtPolicy(d) {
  if (!d || !currentCall) return;
  const bt = "bt" === d.route || (!0 === d.btHfp && "bt" === d.preferred);
  if (!bt) return;
  if (!0 === config.studioAudio) {
    ((config.studioAudio = !1),
      (hdVoicePending = !1),
      saveConfig(),
      updateHdVoiceUI(),
      applyHdVoiceLive().catch(() => {}),
      showToast("Bluetooth active — HD Voice off (SCO narrowband)"));
  }
}
function updateCallAudioUI() {
  (audioRouteSelect && (audioRouteSelect.value = config.audioRoute || "auto"),
    sendNativeAudioRoute(),
    setTimeout(refreshNativeAudioStatus, 200));
}
window.DuoCallAudioEvent = function (raw) {
  let d = null;
  try {
    d = "string" == typeof raw ? JSON.parse(raw) : raw;
  } catch (e) {
    return;
  }
  if (!d) return;
  (updateCallAudioStatus(d),
    enforceHdBtPolicy(d),
    "bt-failed" === d.event
      ? showToast("BT route fail — phone audio on. 'Retry Bluetooth' dabayein.")
      : "bt-connected" === d.event
        ? showToast("Bluetooth mic active")
        : "bt-unavailable" === d.event
          ? showToast(
              "Headset mic (HFP) nahi mila — Bluetooth settings me 'Phone audio' ON karein",
            )
          : "bt-retry" === d.event && showToast("Bluetooth retry..."));
};
function notifyNativeCallState(e) {
  try {
    if (e) {
      try {
        music.playing && stopMusicPlayback(!0);
      } catch (e) {}
      try {
        radioState.playing && stopRadio();
      } catch (e) {}
    }
    const t = window.DuoCallNative;
    if (!t) return;
    "function" == typeof t.setAudioRoute &&
      t.setAudioRoute(config.audioRoute || "auto");
    "function" == typeof t.setCallActive && t.setCallActive(!!e);
  } catch (e) {}
}
function nativeMusicMode() {
  try {
    const t = window.DuoCallNative;
    return !!(
      t &&
      "function" == typeof t.startDirectAudio &&
      "function" == typeof t.isNativeAudioPlaying
    );
  } catch (e) {}
  return !1;
}
function nativeQueueJson() {
  const arr = (music.queue || []).map((e) => ({
    videoId: String((e && e.videoId) || ""),
    url: String((e && e.url) || ""),
    title: String((e && e.title) || "DuoCall music"),
    artist: String((e && e.channel) || "DuoCall Listen Together"),
    thumb: String((e && e.thumb) || ""),
    source: String((e && e.source) || ""),
  }));
  return JSON.stringify({
    index: Math.max(0, Number(music.index) || 0),
    items: arr,
  });
}
function syncNativeMusicQueue() {
  try {
    const t = window.DuoCallNative;
    if (nativeMusicMode() && t && "function" == typeof t.setNativeQueue)
      t.setNativeQueue(nativeQueueJson());
  } catch (e) {}
}
function createNativeMusicPlayer() {
  const nt = window.DuoCallNative;
  const st = {
    videoId: "",
    start: 0,
    loaded: !1,
    playing: !1,
    lastTs: Date.now(),
    volume: Number(music.volume) || 100,
    muted: !!music.muted,
  };
  const start = () => {
    if (!st.videoId) return;
    try {
      if ("function" == typeof nt.startDirectAudio) nt.startDirectAudio(st.videoId);
    } catch (e) {}
    st.loaded = !0;
    st.playing = !0;
    st.lastTs = Date.now();
  };
  return {
    __dcNative: !0,
    __dcSetVideo(vid, sec, playing) {
      st.videoId = String(vid || "");
      st.start = Math.max(0, Number(sec) || 0);
      st.loaded = !!playing;
      st.playing = !!playing;
      st.lastTs = Date.now();
    },
    loadVideoById(e) {
      st.videoId = String((e && e.videoId) || "");
      st.start = Math.max(0, Number(e && e.startSeconds) || 0);
      st.loaded = !1;
      start();
      setTimeout(() => {
        try { updateMusicPlayUI(); } catch (e) {}
      }, 60);
    },
    cueVideoById(e) {
      st.videoId = String((e && e.videoId) || "");
      st.start = Math.max(0, Number(e && e.startSeconds) || 0);
      st.loaded = !1;
      st.playing = !1;
    },
    playVideo() {
      if (!st.loaded) start();
      else {
        try {
          if ("function" == typeof nt.resumeDirectAudio) nt.resumeDirectAudio();
          else if ("function" == typeof nt.startDirectAudio)
            nt.startDirectAudio(st.videoId);
        } catch (e) {}
        st.playing = !0;
        st.lastTs = Date.now();
      }
    },
    pauseVideo() {
      try {
        if ("function" == typeof nt.pauseDirectAudio) nt.pauseDirectAudio();
      } catch (e) {}
      st.playing = !1;
    },
    stopVideo() {
      try {
        if ("function" == typeof nt.stopDirectAudio) nt.stopDirectAudio();
      } catch (e) {}
      st.loaded = !1;
      st.playing = !1;
    },
    seekTo(e) {
      st.start = Math.max(0, Number(e) || 0);
      try {
        if ("function" == typeof nt.seekDirectAudio) nt.seekDirectAudio(st.start);
      } catch (e) {}
    },
    getCurrentTime() {
      const snap = nativeMusicSnapshot();
      const t = Number(snap.time);
      if (Number.isFinite(t)) return Math.max(0, t);
      return st.playing
        ? st.start + Math.max(0, (Date.now() - st.lastTs) / 1000)
        : st.start;
    },
    getDuration() {
      return Number(music.itemDuration) || 0;
    },
    getPlayerState() {
      const snap = nativeMusicSnapshot();
      if ("boolean" == typeof snap.playing) return snap.playing ? 1 : 2;
      return st.playing ? 1 : 2;
    },
    getVideoData() {
      const e = currentMusicItem();
      return {
        video_id: st.videoId,
        title: e ? e.title : "",
        author: e ? e.channel : "",
      };
    },
    setVolume(e) {
      st.volume = Math.max(0, Math.min(100, Number(e) || 0));
    },
    mute() {
      st.muted = !0;
    },
    unMute() {
      st.muted = !1;
    },
    isMuted() {
      return st.muted;
    },
    getIframe() {
      return null;
    },
    destroy() {},
  };
}
window.DuoCallNativeMusicIndex = function (e) {
  try {
    const n = Math.max(0, Math.min((music.queue || []).length - 1, Number(e) || 0));
    if (n < 0 || n === music.index) return !0;
    music.index = n;
    const i = currentMusicItem();
    if (i) {
      music.currentLoadedId = musicItemKey(i);
      music.playing = !0;
      music.bgIntent = !0;
      music.baseTime = 0;
      music.baseTs = Date.now();
      if (music.player && music.player.__dcNative)
        music.player.__dcSetVideo(i.videoId, 0, !0);
      syncNativeMusicQueue();
    }
    renderMusicQueue();
    updateMusicNowPlaying();
    updateMusicPlayUI();
    notifyNativeMusicMeta();
    saveMusicState();
  } catch (e) {}
  return !0;
};
window.DuoCallNativeMusicStateFromNative = function (e) {
  try {
    const s = JSON.parse(String(e || "{}"));
    const idx = Number(s.index);
    if (Number.isFinite(idx) && music.queue.length && idx !== music.index)
      window.DuoCallNativeMusicIndex(idx);
    if ("boolean" == typeof s.playing) {
      music.playing = !!s.playing;
      music.bgIntent = !!s.playing;
    }
    const t = Number(s.time);
    if (Number.isFinite(t)) {
      music.baseTime = Math.max(0, t);
      music.baseTs = Date.now();
      if (music.player && "function" == typeof music.player.seekTo)
        music.player.seekTo(music.baseTime);
    }
    updateMusicPlayUI();
    updateMusicSyncStatus();
  } catch (e) {}
  return !0;
};
function notifyNativeMusicState(e) {
  try {
    const t = window.DuoCallNative;
    t && "function" == typeof t.setMusicActive && t.setMusicActive(!!e);
    t && "function" == typeof t.setRendererPriority && t.setRendererPriority(!!e);
    if (nativeMusicMode()) {
      // Native-only mode: no iframe / headless WebView audio at all.
      if (e) {
        if ("function" == typeof t.resumeDirectAudio) t.resumeDirectAudio();
        if ("function" == typeof t.requestBatteryOptimizationExempt)
          t.requestBatteryOptimizationExempt();
      }
      if (!e && "function" == typeof t.pauseDirectAudio) t.pauseDirectAudio();
    } else if ("function" == typeof t.musicWebViewExecuteJS) {
      // Legacy web/headless path — never used in the native-only APK.
      if (e) {
        t.musicWebViewAutoPlay();
      } else {
        t.musicWebViewExecuteJS(
          "(function(){try{var v=document.querySelector('video');if(v&&!v.paused)v.pause();return '1';}catch(e){return '0';}})()");
      }
    }
  } catch (e) {}
  try {
    updateMusicAmbientUI();
  } catch (e) {}
  try {
    notifyNativeMusicMeta();
  } catch (e) {}
}
function syncNativeMusicState() {
  let e = !!music.playing;
  try {
    e = e || !!radioState.playing;
  } catch (e) {}
  notifyNativeMusicState(e);
}
function notifyNativeIncomingCall(e) {
  try {
    const t = window.DuoCallNative;
    t &&
      "function" == typeof t.showIncomingCall &&
      t.showIncomingCall(String(e || "Friend"), !!activeCallWithVideo);
  } catch (e) {}
}
function notifyNativeIncomingEnded() {
  try {
    const t = window.DuoCallNative;
    t && "function" == typeof t.stopIncomingCall && t.stopIncomingCall();
  } catch (e) {}
}
window.DuoCallNativeAccept = function () {
  try {
    acceptIncomingCall();
  } catch (e) {}
};
window.DuoCallNativeDecline = function () {
  try {
    declineIncomingCall("Call declined");
  } catch (e) {}
};
window.DuoCallNativeEnd = function () {
  try {
    endCall(!1, "Call ended");
  } catch (e) {}
};
window.DuoCallNativeNotificationClick = function (url) {
  try {
    handleServiceWorkerMessage({
      data: { type: "duocall-notification-click", url: String(url || "") },
    });
  } catch (e) {}
};
window.DuoCallMusicAction = function (e) {
  try {
    if ("pause" === e) {
      if (music.playing) return void toggleMusicPlayback();
      if (radioState.playing) return void stopRadio();
    } else if ("play" === e) {
      if (!music.playing) toggleMusicPlayback();
      else if (nativeMusicMode()) {
        const nt = window.DuoCallNative;
        if (nt && "function" == typeof nt.resumeDirectAudio)
          nt.resumeDirectAudio();
      }
    } else if ("next" === e) {
      return void loadMusicIndex(Math.min(music.index + 1, music.queue.length - 1), {
        autoplay: music.playing,
        broadcast: !0,
        localGesture: !0,
      });
    } else if ("prev" === e) {
      return void loadMusicIndex(Math.max(0, music.index - 1), {
        autoplay: music.playing,
        broadcast: !0,
        localGesture: !0,
      });
    }
  } catch (err) {}
};
function setupCallEvents(e, t, a = !1, i = !1) {
  ((currentCall = e),
    (callConnected = !1),
    (activeCallWithVideo = t),
    (callInitiator = a),
    (activeCallId =
      (e.metadata && e.metadata.callId) || activeCallId || makeCallId()),
    (lastCallId = activeCallId),
    (lastCallEndedLocally = !1),
    (e._withVideo = t),
    (e._isReconnect = i),
    (e._everConnected = !1),
    dialControls.classList.add("hidden"),
    cancelControls.classList.add("hidden"),
    cancelControls.classList.remove("flex"),
    activeControls.classList.remove("hidden"),
    document.body.classList.add("wa-in-call"),
    ensureCallStability(),
    notifyNativeCallState(!0),
    e.on("iceStateChanged", (t) => {
      ((e._lastIceState = t),
        currentCall === e &&
          ("connected" === t || "completed" === t
            ? onCallHealthy(e)
            : ("disconnected" !== t && "failed" !== t) ||
              onCallNetworkTrouble(e)));
    }),
    attachCallHealth(e),
    e.on("stream", (a) => {
      if (currentCall === e) {
        ((e._everConnected = !0),
          (callConnected = !0),
          callRecord &&
            !callRecord.connectedAt &&
            (callRecord.connectedAt = Date.now()),
          clearOutgoingTimeout(),
          clearIncomingTimeout(),
          (callStateLabel.innerText = "Connected"),
          (remoteVideo.srcObject = a),
          remoteVideo.play().catch(() => {}));
        try {
          updateCallPips();
        } catch (e) {}
        (t && remoteVideo.classList.remove("hidden"),
          updateVideoOverlay(),
          startTimer(!i),
          startQualityMonitor(e),
          startBitrateMonitor(e),
          tuneAudioQuality(e),
          applyLowLatencyReceiverTuning(e),
          tuneVideoQuality(e),
          refreshTorchCapability(
            rawLocalStream ? rawLocalStream.getVideoTracks()[0] : null,
          ),
          updateCameraStatusText(),
          reconnectState && finishReconnectSuccess());
      }
    }),
    e.on("close", () => {
      if (currentCall !== e) return;
      const t = e._lastPcState || e._lastIceState;
      !navigator.onLine ||
      "failed" === t ||
      "disconnected" === t ||
      reconnectState
        ? handleCallDrop(e)
        : endCall(!0, "", { notifyRemote: !1 });
    }),
    e.on("error", (t) => {
      if ((console.error("Call error:", t), currentCall !== e)) return;
      const a = e._lastPcState || e._lastIceState;
      navigator.onLine && "failed" !== a && "disconnected" !== a
        ? endCall(!0, "", { notifyRemote: !1 })
        : handleCallDrop(e);
    }));
}
function attachCallHealth(e) {
  if (!e || e._healthAttached || !e.peerConnection) return;
  e._healthAttached = !0;
  const t = e.peerConnection;
  ((e._pc = t),
    (e._lastPcState = t.connectionState),
    (e._lastIceState = t.iceConnectionState));
  const a = () => {
    ((e._lastPcState = t.connectionState),
      (e._lastIceState = t.iceConnectionState),
      currentCall === e &&
        ("connected" === t.connectionState ||
        "connected" === t.iceConnectionState ||
        "completed" === t.iceConnectionState
          ? onCallHealthy(e)
          : ("failed" !== t.connectionState &&
              "disconnected" !== t.connectionState &&
              "failed" !== t.iceConnectionState &&
              "disconnected" !== t.iceConnectionState) ||
            onCallNetworkTrouble(e)));
  };
  (t.addEventListener("connectionstatechange", a),
    t.addEventListener("iceconnectionstatechange", a));
}
function onCallHealthy(e) {
  currentCall === e &&
    (setCallPhase("connected"),
    // Short confirmation buzz when the call actually connects.
    (() => { try { navigator.vibrate && navigator.vibrate(60); } catch (t) {} })(),
    callHealthTimer &&
      (clearTimeout(callHealthTimer), (callHealthTimer = null)),
    reconnectState && e._everConnected
      ? finishReconnectSuccess()
      : callConnected && (callStateLabel.innerText = "Connected"));
}
function onCallNetworkTrouble(e) {
  currentCall === e &&
    (logCallFailure("connection", (e._lastIceState || "?") + "/" + (e._lastPcState || "?") + (navigator.onLine ? "" : " offline")),
    setCallPhase("reconnecting"),
    navigator.onLine &&
    "failed" !== e._lastIceState &&
    "failed" !== e._lastPcState
      ? (callHealthTimer && clearTimeout(callHealthTimer),
        (callHealthTimer = setTimeout(() => {
          if (((callHealthTimer = null), currentCall !== e)) return;
          const t = e._lastIceState || e._lastPcState;
          "connected" !== t && "completed" !== t && markCallUnstable();
        }, 3e3)))
      : markCallUnstable());
}
function handleCallDrop(e) {
  if (currentCall !== e) return;
  if (!e._everConnected)
    return reconnectState && e._isReconnect
      ? (closeCallForReconnect(),
        void (reconnectState.initiator
          ? scheduleReconnect()
          : scheduleIncomingWait()))
      : void endCall(!0, "Connection lost", { notifyRemote: !1 });
  const t = reconnectState ? reconnectState.attempts : 0;
  ((callStateLabel.innerText = `Reconnecting... (${t}/8)`),
    setQuality("poor", `Network: reconnecting... (${t}/8)`),
    showReconnectEndControls(),
    markCallUnstable());
}
function markCallUnstable() {
  if (!currentCall) return;
  setCallPhase("reconnecting");
  if (reconnectState)
    return void (
      currentCall._isReconnect &&
      !currentCall._everConnected &&
      (closeCallForReconnect(),
      reconnectState.initiator
        ? scheduleReconnect(600)
        : scheduleIncomingWait())
    );
  if (!currentCall._everConnected)
    return void endCall(!0, "Connection lost", { notifyRemote: !1 });
  (callHealthTimer && (clearTimeout(callHealthTimer), (callHealthTimer = null)),
    (reconnectState = {
      callId: activeCallId,
      withVideo: activeCallWithVideo,
      initiator: callInitiator,
      attempts: 0,
      startedAt: Date.now(),
      timer: null,
    }),
    (callConnected = !1),
    showReconnectEndControls());
  (!navigator.onLine
    ? ((callStateLabel.innerText = "Waiting for network..."),
      setQuality("poor", "Network: offline"))
    : ((callStateLabel.innerText = "Reconnecting... (0/8)"),
      setQuality("poor", "Network: reconnecting... (0/8)")),
    callInitiator ? scheduleReconnect(600) : scheduleIncomingWait());
}
function cancelReconnect() {
  (callHealthTimer && (clearTimeout(callHealthTimer), (callHealthTimer = null)),
    reconnectState &&
      reconnectState.timer &&
      clearTimeout(reconnectState.timer),
    (reconnectState = null));
}
function reconnectBackoffDelay() {
  const e = reconnectState ? reconnectState.attempts : 0,
    t = Math.floor(500 * Math.random());
  return Math.min(1e3 * Math.pow(2, e) + t, 15e3);
}
function updateReconnectDisplay() {
  if (!reconnectState) return;
  const e = reconnectState.attempts || 0;
  ((callStateLabel.innerText = `Reconnecting... (${e}/8)`),
    setQuality("poor", `Network: reconnecting... (${e}/8)`));
}
function showReconnectEndControls() {
  (dialControls.classList.add("hidden"),
    cancelControls.classList.add("hidden"),
    cancelControls.classList.remove("flex"),
    activeControls.classList.remove("hidden"),
    document.body.classList.add("wa-in-call"));
}
function scheduleReconnect(e) {
  if (!reconnectState || !reconnectState.initiator) return;
  reconnectState.timer && clearTimeout(reconnectState.timer);
  const t = "number" == typeof e ? e : reconnectBackoffDelay();
  reconnectState.timer = setTimeout(() => {
    reconnectState && ((reconnectState.timer = null), attemptReconnect());
  }, t);
}
async function attemptReconnect() {
  if (reconnectState && reconnectState.initiator)
    if (isStartingCall) scheduleReconnect();
    else {
      if (!navigator.onLine)
        return (
          (callStateLabel.innerText = "Waiting for network..."),
          void scheduleReconnect()
        );
      if (peer && peerReady) {
        if (reconnectState.attempts >= 8)
          return (
            (reconnectState = null),
            void endCall(!0, "Could not reconnect", { notifyRemote: !1 })
          );
        (reconnectState.attempts++,
          updateReconnectDisplay(),
          (isStartingCall = !0));
        try {
          const e = reconnectState.withVideo,
            t = getTargetPeerId();
          if (
            currentCall &&
            currentCall.peerConnection &&
            "function" == typeof currentCall.peerConnection.restartIce &&
            reconnectState.attempts <= 1
          ) {
            const e = currentCall;
            try {
              e.peerConnection.restartIce();
            } catch (e) {}
            if ((await new Promise((e) => setTimeout(e, 2e3)), !reconnectState))
              return;
            if (currentCall !== e || callConnected) return;
            return void scheduleReconnect();
          }
          currentCall && closeCallForReconnect();
          let a = localStream;
          if (
            (hasLiveMedia(a, e) || (a = await getMediaStream(e)),
            !reconnectState || currentCall)
          )
            return;
          if (
            (await waitForControlConnection(t, 1800),
            !reconnectState || currentCall)
          )
            return;
          const i = reconnectState.callId;
          sendControl({ type: "reconnecting", callId: i, withVideo: e });
          const n = makeCallId(),
            c = peer.call(t, a, {
              metadata: {
                hasVideo: e,
                callId: n,
                reconnect: !0,
                previousCallId: i,
              },
              sdpTransform: boostOpusBitrate,
            });
          if (!c) throw new Error("Reconnect call was not created");
          ((activeCallId = n),
            (activeCallWithVideo = e),
            (callInitiator = !0),
            setupCallEvents(c, e, !0, !0),
            startOutgoingTimeout(c, 15e3, !0),
            updateReconnectDisplay());
        } catch (e) {
          (console.warn("Reconnect attempt failed:", e),
            reconnectState && scheduleReconnect());
        } finally {
          isStartingCall = !1;
        }
      } else {
        try {
          peer && peer.reconnect();
        } catch (e) {}
        scheduleReconnect();
      }
    }
}
function closeCallForReconnect() {
  (callHealthTimer && (clearTimeout(callHealthTimer), (callHealthTimer = null)),
    clearOutgoingTimeout(),
    clearIncomingTimeout(),
    stopRingtone(),
    closeIncomingNotification(),
    stopQualityMonitor());
  const e = currentCall;
  if (((currentCall = null), (callConnected = !1), e))
    try {
      e.close();
    } catch (e) {}
  try {
    updateCallPips();
  } catch (e) {}
  ((remoteVideo.srcObject = null),
    remoteVideo.classList.add("hidden"),
    updateVideoOverlay(),
    hideIncomingUi());
}
function finishReconnectSuccess() {
  (callHealthTimer && (clearTimeout(callHealthTimer), (callHealthTimer = null)),
    reconnectState &&
      (reconnectState.timer && clearTimeout(reconnectState.timer),
      (reconnectState = null),
      showToast("Call reconnected")),
    currentCall &&
      ((callConnected = !0), (callStateLabel.innerText = "Connected"), setCallPhase("connected")));
}
function scheduleIncomingWait() {
  reconnectState &&
    !reconnectState.initiator &&
    (reconnectState.timer && clearTimeout(reconnectState.timer),
    (reconnectState.timer = setTimeout(() => {
      if (reconnectState) {
        if (
          ((reconnectState.timer = null),
          Date.now() - reconnectState.startedAt > 6e4)
        )
          return (
            (reconnectState = null),
            void endCall(!0, "Connection lost", { notifyRemote: !1 })
          );
        (navigator.onLine && requestCallerReconnect(), scheduleIncomingWait());
      }
    }, 5e3)));
}
async function requestCallerReconnect() {
  const e = reconnectState;
  if (
    e &&
    !e.initiator &&
    !e.requesting &&
    navigator.onLine &&
    peer &&
    peerReady
  ) {
    e.requesting = !0;
    try {
      if (controlConn) {
        try {
          controlConn.close();
        } catch (e) {}
        controlConn = null;
      }
      if (
        (await waitForControlConnection(getTargetPeerId(), 1800),
        !reconnectState || reconnectState !== e)
      )
        return;
      sendControl({
        type: "reconnect-needed",
        callId: e.callId,
        withVideo: e.withVideo,
      });
    } finally {
      e.requesting = !1;
    }
  }
}
async function acceptReconnectCall(e) {
  if (isStartingCall)
    try {
      e.close();
    } catch (e) {}
  else {
    ((isStartingCall = !0), clearOutgoingTimeout());
    try {
      const t = e.metadata?.hasVideo || !1,
        a = e.metadata?.callId || makeCallId();
      (reconnectState
        ? reconnectState.timer &&
          (clearTimeout(reconnectState.timer), (reconnectState.timer = null))
        : (reconnectState = {
            callId: a,
            withVideo: t,
            initiator: !1,
            attempts: 0,
            startedAt: Date.now(),
            timer: null,
          }),
        (reconnectState.startedAt = Date.now()),
        currentCall && closeCallForReconnect(),
        clearIncomingTimeout(),
        stopRingtone(),
        closeIncomingNotification(),
        hideIncomingUi(),
        (callStateLabel.innerText = "Reconnecting..."));
      let i = localStream;
      if (
        (hasLiveMedia(i, t) || (i = await getMediaStream(t)),
        !reconnectState || currentCall)
      ) {
        try {
          e.close();
        } catch (e) {}
        return;
      }
      ((activeCallId = a),
        (activeCallWithVideo = t),
        (callInitiator = !1),
        setupCallEvents(e, t, !1, !0),
        e.answer(i, { sdpTransform: boostOpusBitrate }),
        attachCallHealth(e),
        startReconnectAnswerTimeout(e));
    } catch (t) {
      if ((console.error("Reconnect answer failed:", t), currentCall === e))
        closeCallForReconnect();
      else
        try {
          e.close();
        } catch (e) {}
      reconnectState && scheduleIncomingWait();
    } finally {
      isStartingCall = !1;
    }
  }
}
function startReconnectAnswerTimeout(e) {
  (clearOutgoingTimeout(),
    (outgoingCallTimeout = setTimeout(() => {
      currentCall === e &&
        !callConnected &&
        reconnectState &&
        (closeCallForReconnect(), scheduleIncomingWait());
    }, 15e3)));
}
let networkCallWeak = !1,
  networkConnWeak = !1,
  networkBannerMode = null,
  networkBannerOkTimer = null,
  networkWeakSafetyTimer = null,
  wasOffline = !1;
function connectionIsWeak() {
  try {
    const e =
      navigator.connection ||
      navigator.mozConnection ||
      navigator.webkitConnection;
    if (!e) return !1;
    const t = String(e.effectiveType || "");
    if ("slow-2g" === t || "2g" === t) return !0;
    const a = Number(e.downlink);
    if (Number.isFinite(a) && a > 0 && a < 0.6) return !0;
    const i = Number(e.rtt);
    return !!(Number.isFinite(i) && i > 900);
  } catch (e) {
    return !1;
  }
}
function weakBannerText() {
  return currentCall &&
    activeCallWithVideo &&
    !audioOnlyAuto &&
    !manualAudioOnly
    ? "Network weak — video quality gir sakti hai"
    : "Network slow — internet weak ho sakta hai";
}
function renderNetworkBanner(e) {
  if (networkBanner && networkBannerInner) {
    if (!e)
      return (
        networkBanner.classList.add("hidden"),
        void (networkBannerMode = null)
      );
    ((networkBannerMode = e),
      networkBanner.classList.remove("hidden"),
      "offline" === e
        ? ((networkBannerInner.className =
            "flex items-center gap-2.5 px-4 py-2.5 rounded-2xl shadow-xl border text-xs font-semibold bg-red-600/95 border-red-400/40 text-white"),
          (networkBannerIcon.className = "fa-solid fa-wifi text-sm"),
          (networkBannerText.innerText =
            "Aap offline ho — internet check karo"))
        : "weak" === e
          ? ((networkBannerInner.className =
              "flex items-center gap-2.5 px-4 py-2.5 rounded-2xl shadow-xl border text-xs font-semibold bg-amber-500/95 border-amber-300/50 text-black"),
            (networkBannerIcon.className =
              "fa-solid fa-triangle-exclamation text-sm"),
            (networkBannerText.innerText = weakBannerText()))
          : ((networkBannerInner.className =
              "flex items-center gap-2.5 px-4 py-2.5 rounded-2xl shadow-xl border text-xs font-semibold bg-emerald-600/95 border-emerald-400/40 text-white"),
            (networkBannerIcon.className = "fa-solid fa-circle-check text-sm"),
            (networkBannerText.innerText = "Internet wapas aa gaya")));
  }
}
function refreshNetworkBanner(e) {
  try {
    if (!networkBanner) return;
    if (
      (networkBannerOkTimer &&
        (clearTimeout(networkBannerOkTimer), (networkBannerOkTimer = null)),
      e)
    )
      return void renderNetworkBanner(e);
    let t = null;
    if (
      (!1 === navigator.onLine
        ? (t = "offline")
        : (networkCallWeak || networkConnWeak) && (t = "weak"),
      !t)
    )
      return (
        clearTimeout(networkWeakSafetyTimer),
        (networkWeakSafetyTimer = null),
        void renderNetworkBanner(null)
      );
    if (networkBannerMode === t)
      return void (
        "weak" === t &&
        networkBannerText &&
        networkBannerText.innerText !== weakBannerText() &&
        (networkBannerText.innerText = weakBannerText())
      );
    renderNetworkBanner(t);
  } catch (e) {}
}
function showNetworkRecovered() {
  try {
    (renderNetworkBanner("ok"),
      networkBannerOkTimer && clearTimeout(networkBannerOkTimer),
      (networkBannerOkTimer = setTimeout(() => {
        ((networkBannerOkTimer = null), refreshNetworkBanner());
      }, 2600)));
  } catch (e) {}
}
function setCallNetworkWeak(e) {
  try {
    const t = !!e;
    ((networkCallWeak = t),
      t
        ? (clearTimeout(networkWeakSafetyTimer),
          (networkWeakSafetyTimer = setTimeout(() => {
            ((networkWeakSafetyTimer = null),
              (networkCallWeak = !1),
              (networkConnWeak = connectionIsWeak()),
              refreshNetworkBanner());
          }, 12e3)))
        : (clearTimeout(networkWeakSafetyTimer),
          (networkWeakSafetyTimer = null)),
      refreshNetworkBanner());
  } catch (e) {}
}
function initNetworkBanner() {
  try {
    ((networkConnWeak = connectionIsWeak()),
      !1 === navigator.onLine
        ? ((wasOffline = !0), refreshNetworkBanner())
        : refreshNetworkBanner());
    const e =
      navigator.connection ||
      navigator.mozConnection ||
      navigator.webkitConnection;
    e &&
      "function" == typeof e.addEventListener &&
      e.addEventListener("change", () => {
        ((networkConnWeak = connectionIsWeak()), refreshNetworkBanner());
      });
  } catch (e) {}
}
function setQuality(e, t) {
  const a = { good: "#34d399", fair: "#fbbf24", poor: "#ef4444" },
    i = a[e] || a.fair;
  ((qualityDot.className = "w-2 h-2 rounded-full"),
    (qualityDot.style.backgroundColor = i),
    (qualityText.className = "text-[11px] font-medium"),
    (qualityText.style.color = i),
    (qualityText.innerText = t));
  try {
    setCallNetworkWeak("poor" === e);
  } catch (e) {}
}
function drawBitrateGraph() {
  const e = bitrateGraph;
  if (!e || "function" != typeof e.getContext) return;
  const t = e.getContext("2d");
  if (!t) return;
  const a = e.width || 260,
    i = e.height || 40;
  (t.clearRect(0, 0, a, i),
    (t.strokeStyle = "rgba(255,255,255,0.08)"),
    (t.lineWidth = 1));
  for (let e = 1; e < 4; e++) {
    const n = Math.round((i * e) / 4);
    (t.beginPath(), t.moveTo(0, n), t.lineTo(a, n), t.stroke());
  }
  if (!bitrateSamples.length) return;
  const n = Math.max(100, ...bitrateSamples),
    c = a / Math.max(1, 39),
    o = (e) => i - (e / n) * (i - 6) - 3;
  (t.beginPath(),
    t.moveTo(0, i),
    bitrateSamples.forEach((e, a) => t.lineTo(a * c, o(e))),
    t.lineTo((bitrateSamples.length - 1) * c, i),
    t.closePath(),
    (t.fillStyle = "rgba(52,211,153,0.18)"),
    t.fill(),
    t.beginPath(),
    bitrateSamples.forEach((e, a) => {
      const i = a * c,
        n = o(e);
      a ? t.lineTo(i, n) : t.moveTo(i, n);
    }),
    (t.strokeStyle = "#34d399"),
    (t.lineWidth = 2),
    t.stroke(),
    (t.fillStyle = "rgba(156,163,175,0.9)"),
    (t.font = "9px monospace"),
    t.fillText(Math.round(n) + "k", 2, 9));
}
function startBitrateMonitor(e) {
  if ((stopBitrateMonitor(), !e || !e.peerConnection || !bitratePanel)) return;
  (bitratePanel.classList.remove("hidden"),
    (bitrateSamples = []),
    (bitratePrev = null));
  const t = async () => {
    if (currentCall && currentCall === e && currentCall.peerConnection)
      try {
        const e = await currentCall.peerConnection.getStats();
        let t = 0,
          a = 0,
          i = 0;
        e.forEach((e) => {
          const n = e.kind || e.mediaType;
          "outbound-rtp" === e.type
            ? ("audio" === n && (t += e.bytesSent || 0),
              "video" === n && (a += e.bytesSent || 0),
              (i += e.bytesSent || 0))
            : "inbound-rtp" === e.type &&
              ("audio" === n && (t += e.bytesReceived || 0),
              "video" === n && (a += e.bytesReceived || 0),
              (i += e.bytesReceived || 0));
        });
        const n =
          "undefined" != typeof performance && performance.now
            ? performance.now()
            : Date.now();
        let c = 0,
          o = 0;
        if (bitratePrev) {
          const e = Math.max(0.2, (n - bitratePrev.t) / 1e3);
          ((c = Math.max(0, (8 * (t - bitratePrev.a)) / 1e3 / e)),
            (o = Math.max(0, (8 * (a - bitratePrev.v)) / 1e3 / e)));
        }
        bitratePrev = { t: n, a: t, v: a };
        const r = c + o;
        ((bitrateTotal.innerText = Math.round(r) + " kbps"),
          (bitrateAudio.innerText = "A " + Math.round(c) + " kbps"),
          (bitrateVideo.innerText = "V " + Math.round(o) + " kbps"),
          (bitrateData.innerText = (i / 1024 / 1024).toFixed(2) + " MB"),
          bitrateSamples.push(r),
          bitrateSamples.length > 40 && bitrateSamples.shift(),
          drawBitrateGraph());
      } catch (e) {}
    else stopBitrateMonitor();
  };
  (t(), (bitrateInterval = setInterval(t, 1e3)));
}
function stopBitrateMonitor() {
  (bitrateInterval &&
    (clearInterval(bitrateInterval), (bitrateInterval = null)),
    (bitratePrev = null),
    (bitrateSamples = []),
    bitratePanel && bitratePanel.classList.add("hidden"));
}
function adaptJitterBuffer(e) {
  if (null == e) return;
  const t = Date.now();
  jitterEma = null == jitterEma ? e : 0.7 * jitterEma + 0.3 * e;
  const a =
    jitterEma < 15 ? 10 : jitterEma < 35 ? 30 : jitterEma < 60 ? 50 : 80;
  if (a === jitterBufferTargetMs || t - jitterTargetChangedAt < 9e3) return;
  if (!currentCall || !currentCall.peerConnection) return;
  let i = !1;
  currentCall.peerConnection.getReceivers().forEach((e) => {
    try {
      e &&
        e.track &&
        "audio" === e.track.kind &&
        "jitterBufferTarget" in e &&
        ((e.jitterBufferTarget = a), (i = !0));
    } catch (e) {}
  });
  i && ((jitterBufferTargetMs = a), (jitterTargetChangedAt = t));
}
function setAudioBitrateTarget(e, t) {
  const a = Math.max(32e3, Math.min(64e3, Math.round(Number(e) || 64e3)));
  if (a === audioBitrateTarget) return;
  audioBitrateTarget = a;
  try {
    currentCall && tuneAudioQuality(currentCall, a);
  } catch (e) {}
  t &&
    showToast(
      a < 64e3
        ? "Network weak — voice 48k + FEC"
        : "Voice quality restored — 64k",
    );
}
function adaptAudioBitrate(e, t) {
  const a = Number(e) || 0,
    i = Number(t) || 0,
    n = a > 12 || i > 5,
    c = a > 8 || i > 3;
  n
    ? (audioLossStreak++, (audioGoodStreak = 0))
    : c
      ? ((audioLossStreak = 0), (audioGoodStreak = 0))
      : (audioGoodStreak++, (audioLossStreak = 0));
  audioLossStreak >= 2 && audioBitrateTarget > 48e3
    ? setAudioBitrateTarget(48e3, !0)
    : audioGoodStreak >= 4 &&
      audioBitrateTarget < 64e3 &&
      setAudioBitrateTarget(64e3, !0);
}
function startQualityMonitor(e) {
  if ((stopQualityMonitor(), !e.peerConnection)) return;
  (callQuality.classList.remove("hidden"),
    callQuality.classList.add("flex"),
    setQuality("fair", "Network: checking..."));
  const sample = async () => {
    if (!(currentCall && currentCall === e && currentCall.peerConnection))
      return void stopQualityMonitor();
    try {
      if (reconnectState)
        return void setQuality("poor", "Network: reconnecting...");
      const stats = await currentCall.peerConnection.getStats();
      let audioIn = null,
        videoIn = null,
        pair = null;
      stats.forEach((e) => {
        ("inbound-rtp" === e.type && "audio" === e.kind && (audioIn = e),
          "inbound-rtp" === e.type && "video" === e.kind && (videoIn = e),
          "candidate-pair" === e.type &&
            "succeeded" === e.state &&
            (e.nominated || e.selected) &&
            (pair = e));
      });
      const baseIn = audioIn || videoIn,
        received = baseIn?.packetsReceived || 0,
        lost = baseIn?.packetsLost || 0;
      let lossPct = 0;
      if (previousStats && received >= previousStats.received) {
        const e = received - previousStats.received,
          t = Math.max(0, lost - previousStats.lost),
          a = e + t;
        lossPct = a > 0 ? (t / a) * 100 : 0;
      }
      previousStats = { received, lost };
      const vRec = videoIn?.packetsReceived || 0,
        vLost = videoIn?.packetsLost || 0;
      let videoLossPct = 0,
        videoLossRose = !1;
      if (videoIn && previousVideoStats && vRec >= previousVideoStats.received) {
        const e = vRec - previousVideoStats.received,
          t = Math.max(0, vLost - previousVideoStats.lost);
        ((videoLossRose = vLost > previousVideoStats.lost),
          (videoLossPct = (e + t) > 0 ? (t / (e + t)) * 100 : 0));
      }
      videoIn && (previousVideoStats = { received: vRec, lost: vLost });
      const jitterMs =
        null != audioIn?.jitter
          ? Math.round(1e3 * audioIn.jitter)
          : null != videoIn?.jitter
            ? Math.round(1e3 * videoIn.jitter)
            : null;
      let glitchPct = 0;
      const concealed = Number(audioIn?.concealedSamples) || 0,
        samples = Number(audioIn?.totalSamplesReceived) || 0;
      if (previousAudioQuality) {
        const e = Math.max(0, concealed - previousAudioQuality.concealed),
          t = Math.max(0, samples - previousAudioQuality.samples),
          a = t + e;
        glitchPct = a > 0 ? (e / a) * 100 : 0;
      }
      audioIn &&
        (previousAudioQuality = { concealed, samples });
      const bufMs =
        audioIn && audioIn.jitterBufferEmittedCount
          ? Math.round(
              (1e3 * (audioIn.jitterBufferDelay || 0)) /
                audioIn.jitterBufferEmittedCount,
            )
          : null;
      let videoPoor = !1;
      videoIn &&
        (videoLossPct > 8 && (videoPoor = !0),
        null != jitterMs && jitterMs > 50 && (videoPoor = !0),
        videoLossRose && videoLossPct > 4 && (videoPoor = !0));
      const rttMs =
        pair && null != pair.currentRoundTripTime
          ? Math.round(1e3 * pair.currentRoundTripTime)
          : null;
      const audioPoor =
          lossPct > 6 || glitchPct > 4 || (null != jitterMs && jitterMs > 55),
        audioFair =
          lossPct > 2 || glitchPct > 1.5 || (null != jitterMs && jitterMs > 30);
      let level;
      audioPoor || (null != rttMs && rttMs > 450) || videoPoor
        ? (level = "poor")
        : audioFair || (null != rttMs && rttMs > 200)
          ? (level = "fair")
          : (level = "good");
      const parts = [
        "good" === level ? "Good" : "fair" === level ? "Fair" : "Poor",
      ];
      (null != rttMs && parts.push(`${rttMs} ms`),
        lossPct > 0 && parts.push(`${lossPct.toFixed(1)}% loss`),
        glitchPct > 0 && parts.push(`${glitchPct.toFixed(1)}% glitch`),
        setQuality(level, `Network: ${parts.join(" • ")}`));
      try {
        const e = document.getElementById("netStatsLine");
        e &&
          (e.innerText =
            "RTT " +
            (null != rttMs ? rttMs + "ms" : "—") +
            " • Loss " +
            lossPct.toFixed(1) +
            "%" +
            (null != jitterMs ? " • Jit " + jitterMs + "ms" : "") +
            " • Glitch " +
            glitchPct.toFixed(1) +
            "%" +
            (null != bufMs ? " • Buf " + bufMs + "ms" : ""));
      } catch (e) {}
      (adaptJitterBuffer(jitterMs),
        audioIn && adaptAudioBitrate(lossPct, glitchPct));
      "poor" === level
        ? (poorStreak++, (goodStreak = 0))
        : "good" === level
          ? (goodStreak++, (poorStreak = 0))
          : ((poorStreak = 0), (goodStreak = 0));
      "good" === level &&
        3 === goodStreak &&
        audioOnlyAuto &&
        !manualAudioOnly &&
        (showToast("Network improved — tap camera to turn video back on"),
        (goodStreak = 0));
    } catch (e) {
      console.warn("Network stats error:", e);
    }
  };
  (sample(), (statsInterval = setInterval(sample, 3e3)));
}
function stopQualityMonitor() {
  (statsInterval && (clearInterval(statsInterval), (statsInterval = null)),
    (previousStats = null),
    (previousVideoStats = null),
    (previousAudioQuality = null),
    (poorStreak = 0),
    (goodStreak = 0),
    (jitterEma = null),
    (jitterBufferTargetMs = 10),
    (jitterTargetChangedAt = 0),
    (audioLossStreak = 0),
    (audioGoodStreak = 0),
    (audioBitrateTarget = 64e3),
    callQuality.classList.add("hidden"),
    callQuality.classList.remove("flex"),
    (qualityText.innerText = "Network: checking..."),
    stopBitrateMonitor());
  try {
    setCallNetworkWeak(!1);
  } catch (e) {}
}
function clearOutgoingTimeout() {
  outgoingCallTimeout &&
    (clearTimeout(outgoingCallTimeout), (outgoingCallTimeout = null));
}
function startOutgoingTimeout(e, t = 45e3, a = !1) {
  (clearOutgoingTimeout(),
    (outgoingCallTimeout = setTimeout(() => {
      if (currentCall === e && !callConnected)
        return a && reconnectState
          ? (closeCallForReconnect(), void scheduleReconnect())
          : void endCall(!1, "No answer");
    }, t)));
}
function clearIncomingTimeout() {
  incomingCallTimeout &&
    (clearTimeout(incomingCallTimeout), (incomingCallTimeout = null));
}
function startIncomingTimeout() {
  (clearIncomingTimeout(),
    (incomingCallTimeout = setTimeout(() => {
      !currentCall ||
        callConnected ||
        incomingCallModal.classList.contains("hidden") ||
        declineIncomingCall("Missed call");
    }, 45e3)));
}
function endCall(e = !1, t = "", a = {}) {
  setCallPhase("ended");
  _acceptInProgress = !1;
  if (t) logCallFailure("end", t);
  notifyNativeCallState(!1);
  try {
    (chatPip && chatPip.classList.add("hidden"),
      musicPip && musicPip.classList.add("hidden"));
  } catch (e) {}
  const i = void 0 !== a.notifyRemote ? a.notifyRemote : !e,
    n =
      activeCallId ||
      (currentCall && currentCall.metadata && currentCall.metadata.callId),
    c = callConnected || (callRecord && callRecord.connectedAt);
  (finalizeCallRecord(
    statusFromMessage(t) ||
      (c
        ? "Completed"
        : callRecord && "incoming" === callRecord.direction
          ? "Missed"
          : "Cancelled"),
  ),
    n && ((lastCallId = n), (lastCallEndedLocally = i)),
    n && notifyRemoteCancel(n),
    i &&
      (currentCall || activeCallId) &&
      sendControl({
        type: "end",
        callId:
          activeCallId ||
          (currentCall && currentCall.metadata && currentCall.metadata.callId),
      }),
    cancelReconnect(),
    clearOutgoingTimeout(),
    clearIncomingTimeout(),
    stopRingtone(),
    closeIncomingNotification(),
    stopQualityMonitor(),
    stopLocalMedia(),
    stopCallStability(),
    stopTimer());
  const o = currentCall;
  if (((currentCall = null), (callConnected = !1), (activeCallId = null), o))
    try {
      o.close();
    } catch (e) {}
  ((remoteVideo.srcObject = null), remoteVideo.classList.add("hidden"));
  try {
    updateCallPips();
  } catch (e) {}
  (hideIncomingUi(),
    closeCallMore(),
    dialControls.classList.remove("hidden"),
    cancelControls.classList.add("hidden"),
    cancelControls.classList.remove("flex"),
    activeControls.classList.add("hidden"),
    document.body.classList.remove("wa-in-call"),
    (() => { try { if (waTab === "calls") switchWaTab("calls"); } catch (err) {} })(),
    pulseEffect.classList.remove("voice-pulse"),
    resetCallControls(),
    (callStateLabel.innerText = t || (e ? "Call Ended" : "Ready to call")),
    showToast(t || (e ? "Peer disconnected" : "Call Ended")));
}
function declineIncomingCall(e = "Call declined", t = !0) {
  const a = currentCall,
    i = activeCallId || (a && a.metadata && a.metadata.callId);
  if (
    (finalizeCallRecord(statusFromMessage(e) || "Declined"),
    i && ((lastCallId = i), (lastCallEndedLocally = t)),
    t &&
      (a || activeCallId) &&
      sendControl({
        type: "decline",
        callId: activeCallId || (a && a.metadata && a.metadata.callId),
      }),
    cancelReconnect(),
    clearIncomingTimeout(),
    stopRingtone(),
    stopCallStability(),
    closeIncomingNotification(),
    hideIncomingUi(),
    closeCallMore(),
    pulseEffect.classList.remove("voice-pulse"),
    (currentCall = null),
    (callConnected = !1),
    (activeCallId = null),
    setCallPhase("ended"),
    notifyNativeCallState(!1),
    a)
  )
    try {
      a.close();
    } catch (e) {}
  // Restore the Calls tab so no blank screen is left behind after decline.
  try { switchWaTab("calls"); } catch (e) {}
  (updateVideoOverlay(), (callStateLabel.innerText = e), showToast(e));
}
function startTimer(e = !0) {
  (e && (callSeconds = 0),
    callTimer.classList.remove("hidden"),
    (callTimer.innerText = `${String(Math.floor(callSeconds / 60)).padStart(2, "0")}:${String(callSeconds % 60).padStart(2, "0")}`),
    clearInterval(callTimerInterval),
    (callTimerInterval = setInterval(() => {
      callSeconds++;
      const e = String(Math.floor(callSeconds / 60)).padStart(2, "0"),
        t = String(callSeconds % 60).padStart(2, "0");
      callTimer.innerText = `${e}:${t}`;
    }, 1e3)));
}
function stopTimer() {
  (clearInterval(callTimerInterval),
    callTimer.classList.add("hidden"),
    (callSeconds = 0));
}
function toggleMic() {
  if (!localStream) return;
  const e = localStream.getAudioTracks()[0];
  e &&
    ((isMuted = !isMuted),
    (e.enabled = !isMuted),
    (micIcon.className = isMuted
      ? "fa-solid fa-microphone-slash text-red-500"
      : "fa-solid fa-microphone"),
    showToast(isMuted ? "Microphone muted" : "Microphone active"));
}
function updateVideoOverlay() {
  try {
    const e = remoteVideo ? remoteVideo.srcObject : null,
      t = !!(e && e.getVideoTracks && e.getVideoTracks().length),
      a =
        !!currentCall &&
        callConnected &&
        activeCallWithVideo &&
        t &&
        !!remoteVideo &&
        !remoteVideo.classList.contains("hidden");
    document.body.classList.toggle("video-call-active", a);
  } catch (e) {
    try {
      document.body.classList.remove("video-call-active");
    } catch (e) {}
  }
}
function currentOutgoingVideoTrack() {
  if (currentCall && currentCall.peerConnection)
    try {
      const e = currentCall.peerConnection
        .getSenders()
        .find((e) => e.track && "video" === e.track.kind);
      if (e) return e.track;
    } catch (e) {}
  return localStream ? localStream.getVideoTracks()[0] : null;
}
function toggleCamera() {
  if (!localStream) return;
  const e = currentOutgoingVideoTrack();
  e
    ? ((isVideoEnabled = !isVideoEnabled),
      (e.enabled = isVideoEnabled),
      (camIcon.className = isVideoEnabled
        ? "fa-solid fa-video"
        : "fa-solid fa-video-slash text-red-500"),
      localVideoContainer.classList.toggle("opacity-20", !isVideoEnabled),
      showToast(isVideoEnabled ? "Camera enabled" : "Camera disabled"))
    : showToast("Camera is not active in this call");
}
function switchToAudioOnly(e) {
  if (currentCall || localStream) {
    try {
      if (localStream) {
        const e = localStream.getVideoTracks();
        e.length &&
          e.forEach((e) => {
            try {
              e.enabled = !1;
            } catch (e) {}
          });
      }
      const e = currentOutgoingVideoTrack();
      if (e)
        try {
          e.enabled = !1;
        } catch (e) {}
      let t = null;
      if (currentCall && currentCall.peerConnection) {
        try {
          t = currentCall.peerConnection
            .getSenders()
            .find((e) => e.track && "video" === e.track.kind);
        } catch (e) {}
        if (t && "function" == typeof t.replaceTrack) {
          audioOnlyVideoSender = t;
          const e = t.replaceTrack(null);
          e &&
            "function" == typeof e.catch &&
            e.catch((e) =>
              console.warn("Audio-only replaceTrack(null) failed:", e),
            );
        }
      }
    } catch (e) {
      console.warn("switchToAudioOnly sender handling failed:", e);
    }
    ((isVideoEnabled = !1),
      (camIcon.className = "fa-solid fa-video-slash text-red-500"),
      localVideoContainer.classList.add("hidden"),
      localVideoContainer.classList.remove("opacity-20"),
      (localVideo.style.display = "none"),
      (activeCallWithVideo = !1),
      updateVideoOverlay());
    try {
      updateCallPips();
    } catch (e) {}
    ((audioOnlyAuto = !1), (manualAudioOnly = !0));
    try {
      updateCallPips();
    } catch (e) {}
    ((poorStreak = 0),
      (goodStreak = 0),
      sendControl({ type: "audio-only", active: !0, reason: e }),
      showToast("Audio only mode — camera off"),
      (callStateLabel.innerText = "Audio only"),
      setQuality("fair", "Network: audio only"));
  }
}
function restoreVideo() {
  if (!localStream) return;
  const e = localStream.getVideoTracks();
  if (!e.length) return void showToast("Camera is not active in this call");
  const t = e[0];
  e.forEach((e) => {
    try {
      e.enabled = !0;
    } catch (e) {}
  });
  try {
    const e = currentOutgoingVideoTrack();
    if (e && e !== t)
      try {
        e.enabled = !0;
      } catch (e) {}
  } catch (e) {}
  try {
    if (currentCall && currentCall.peerConnection) {
      let e = audioOnlyVideoSender;
      if (
        ((e && "function" == typeof e.replaceTrack) ||
          (e = currentCall.peerConnection
            .getSenders()
            .find((e) => e.track && "video" === e.track.kind)),
        e && "function" == typeof e.replaceTrack)
      ) {
        if (!e.track || e.track !== t) {
          const a = e.replaceTrack(t);
          a &&
            "function" == typeof a.catch &&
            a.catch((e) =>
              console.warn("Restore video replaceTrack failed:", e),
            );
        }
        audioOnlyVideoSender = null;
      }
    }
  } catch (e) {
    console.warn("restoreVideo sender handling failed:", e);
  }
  ((isVideoEnabled = !0),
    applyVideoBitrateToSender(cameraQualityPreset().maxBitrate),
    (camIcon.className = "fa-solid fa-video"),
    (localVideo.srcObject = localStream),
    localVideo.play().catch(() => {}),
    (localVideo.style.display = ""),
    localVideoContainer.classList.remove("hidden"),
    localVideoContainer.classList.remove("opacity-20"),
    applyMirrorClasses(),
    updateCameraStatusText(),
    (activeCallWithVideo = !0),
    updateVideoOverlay(),
    (manualAudioOnly = !1),
    (audioOnlyAuto = !1));
  try {
    updateCallPips();
  } catch (e) {}
  ((poorStreak = 0), (goodStreak = 0));
  try {
    sendControl({ type: "audio-only", active: !1, reason: "manual" });
  } catch (e) {}
  ((callStateLabel.innerText = peerAudioOnly ? "Audio only" : "Connected"),
    showToast("Camera enabled"),
    setQuality("good", "Network: video on"));
}
function toggleAudioOnly() {
  if (!localStream || 0 === localStream.getVideoTracks().length) {
    if (!localStream) return;
    return void showToast("Camera is not active in this call");
  }
  isVideoEnabled && (activeCallWithVideo || isVideoEnabled)
    ? switchToAudioOnly("manual")
    : restoreVideo();
}
async function flipCamera() {
  if (!localStream || 0 === localStream.getVideoTracks().length)
    return void showToast("Camera is not active in this call");
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia)
    return void showToast("Camera switching is not supported");
  const e = "rear" === config.cameraMode ? "front" : "rear";
  await selectCamera(e, "");
}
function showToast(e) {
  ((toastMessage.innerText = e),
    toastMessage.classList.remove("opacity-0", "translate-y-3"),
    toastMessage.classList.add("opacity-100", "translate-y-0"),
    clearTimeout(toastTimeout),
    (toastTimeout = setTimeout(() => {
      (toastMessage.classList.add("opacity-0", "translate-y-3"),
        toastMessage.classList.remove("opacity-100", "translate-y-0"));
    }, 2500)));
}
function legacyCopy(e) {
  const t = document.createElement("textarea");
  ((t.value = e),
    t.setAttribute("readonly", ""),
    (t.style.position = "fixed"),
    (t.style.opacity = "0"),
    document.body.appendChild(t));
  try {
    return (t.select(), document.execCommand("copy"));
  } finally {
    document.body.removeChild(t);
  }
}
async function copyInviteLink() {
  const e = "user1" === config.myRole ? "user2" : "user1",
    // DIRECT-CALL: carry my device ID as `friend` so the other phone pairs
    // directly to me. role/room kept for backward compatibility / push topics.
    t = `${window.location.href.split("?")[0].split("#")[0]}?friend=${encodeURIComponent(getDeviceId())}&role=${e}&room=${encodeURIComponent(config.roomKey)}`;
  try {
    if (navigator.clipboard && window.isSecureContext)
      await navigator.clipboard.writeText(t);
    else if (!legacyCopy(t)) throw new Error("Clipboard copy failed");
    showToast("Friend invite link copied! Send on WhatsApp");
  } catch (e) {
    (console.error("Copy invite link failed:", e),
      showToast("Could not copy invite link"));
  }
}
/* ---- DIRECT-CALL pairing by code (no browser / link needed) -------------- */
function refreshPairUI() {
  try {
    if (myPairCode) myPairCode.innerText = getDeviceId();
    if (friendPairCode && config.friendId) friendPairCode.value = config.friendId;
    if (pairStatus) {
      pairStatus.innerText = config.friendId
        ? "✅ Paired with " + config.friendId
        : "Not paired — apna code bhejein aur friend ka code yahan paste karein";
      pairStatus.className = config.friendId
        ? "text-[11px] text-emerald-400 mt-2"
        : "text-[11px] text-gray-400 mt-2";
    }
  } catch (e) {}
}
async function copyPairCode() {
  const code = getDeviceId();
  try {
    if (navigator.clipboard && window.isSecureContext)
      await navigator.clipboard.writeText(code);
    else if (!legacyCopy(code)) throw new Error("copy failed");
    showToast("My code copied — friend ko bhejein");
  } catch (e) {
    showToast("Copy fail: code hai " + code);
  }
}
function pairWithFriend() {
  const raw = (friendPairCode && friendPairCode.value || "").trim();
  const code = raw.replace(/^.*friend=([A-Za-z0-9_-]+).*$/, "$1");
  if (!/^[A-Za-z0-9_-]{4,64}$/.test(code)) {
    showToast("Galat code — friend ka dc-... code paste karein");
    return;
  }
  if (code === getDeviceId()) {
    showToast("Ye aapka apna code hai — friend ka code daalein");
    return;
  }
  config.friendId = code;
  saveConfig();
  refreshPairUI();
  showToast("Paired! Ab call kar sakte hain ✅");
  try {
    schedulePeerRestart(200);
  } catch (e) {}
  try {
    if (peer && peerReady) {
      ensurePresenceConnection();
      ensureChatConnection(1800);
    }
  } catch (e) {}
}
/* ---- NUMBER CALLING (no OTP, Vercel Blob directory) --------------------- */
function refreshNumberUI() {
  try {
    if (myNumberInput) myNumberInput.value = config.myNumber || "";
    if (numberRegStatus) {
      numberRegStatus.innerText = config.myNumber
        ? "Registered: " + config.myNumber
        : "Number register karne par friend aapko number se call kar sakta hai.";
    }
    if (dialNumberHint) {
      dialNumberHint.innerText = config.myNumber
        ? "Apna number: " + config.myNumber
        : "Pehle Setup me apna number register karein.";
    }
  } catch (e) {}
}
async function registerMyNumber() {
  const num = (myNumberInput && myNumberInput.value || "").trim();
  if (num.replace(/\D/g, "").length < 8) {
    if (numberRegStatus) numberRegStatus.innerText = "Galat number — 8+ digits daalein.";
    return;
  }
  if (numberRegStatus) numberRegStatus.innerText = "Register ho raha hai...";
  try {
    const r = await fetch("/api/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ number: num, deviceId: getDeviceId() }),
    });
    const d = await r.json();
    if (d && d.ok) {
      config.myNumber = num;
      saveConfig();
      refreshNumberUI();
      if (numberRegStatus) numberRegStatus.innerText = "✅ Registered: " + num;
      showToast("Number register ho gaya ✅");
    } else {
      if (numberRegStatus) numberRegStatus.innerText = "Register fail — dobara try karein.";
    }
  } catch (e) {
    if (numberRegStatus) numberRegStatus.innerText = "Network error — dobara try karein.";
  }
}
async function callByNumber() {
  const num = (dialNumberInput && dialNumberInput.value || "").trim();
  if (num.replace(/\D/g, "").length < 8) {
    showToast("Friend ka number daalein");
    return;
  }
  if (dialNumberHint) dialNumberHint.innerText = "Number dhoondh rahe hain...";
  try {
    const r = await fetch("/api/lookup?number=" + encodeURIComponent(num));
    const d = await r.json();
    if (d && d.ok && d.found && d.deviceId) {
      if (d.deviceId === getDeviceId()) {
        showToast("Ye aapka apna number hai");
        return;
      }
      config.friendId = d.deviceId;
      saveConfig();
      refreshPairUI();
      if (dialNumberHint) dialNumberHint.innerText = "Calling " + num + "...";
      startCall(!1);
    } else {
      if (dialNumberHint) dialNumberHint.innerText = "Number registered nahi hai";
      showToast("Ye number DuoCall par registered nahi hai");
    }
  } catch (e) {
    if (dialNumberHint) dialNumberHint.innerText = "Lookup fail";
    showToast("Number lookup fail — internet check karein");
  }
}
function chatStoreKey() {
  return `${CHAT_KEY_PREFIX}:${config.roomKey}`;
}
function loadChatHistory() {
  try {
    const e = JSON.parse(localStorage.getItem(chatStoreKey()) || "[]");
    return Array.isArray(e) ? e.slice(-200) : [];
  } catch (e) {
    return [];
  }
}
function saveChatHistory(e) {
  try {
    localStorage.setItem(chatStoreKey(), JSON.stringify(e.slice(-200)));
  } catch (e) {}
}
function escapeChatHtml(e) {
  return String(e).replace(
    /[&<>"']/g,
    (e) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        e
      ],
  );
}
function updateChatBadge() {
  chatUnreadBadge &&
    (chatUnread > 0
      ? ((chatUnreadBadge.innerText =
          chatUnread > 99 ? "99+" : String(chatUnread)),
        (chatUnreadBadge.style.display = "flex"))
      : (chatUnreadBadge.style.display = "none"));
}
function formatMediaDuration(e) {
  const t = Math.max(0, Math.round(Number(e) || 0)),
    a = Math.floor(t / 60),
    i = t % 60;
  return a + ":" + String(i).padStart(2, "0");
}
function renderChatBubble(e) {
  const t = "out" === e.dir,
    a = new Date(e.ts || Date.now()).toLocaleTimeString("en-IN", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: !0,
    }),
    n = t ? "wa-bubble-out rounded-br-none" : "wa-bubble-in rounded-bl-none";
  // Blue double ticks when read, grey when delivered, single when sent.
  const tick = t
    ? e.read
      ? '<span class="wa-tick ml-1" style="color:#53bdeb">✓✓</span>'
      : e.delivered
        ? '<span class="wa-tick ml-1">✓✓</span>'
        : '<span class="wa-tick ml-1">✓</span>'
    : "";
  const c = `<div class="wa-time mt-0.5 text-right">${a}${tick}</div>`;
  // Reply quote block
  let quote = "";
  if (e.replyTo && e.replyTo.text) {
    quote = `<div class="mb-1.5 px-2 py-1 rounded-md bg-black/5 border-l-2 ${t ? "border-emerald-500" : "border-emerald-400"} text-[11px] text-gray-600">
      <div class="font-semibold text-emerald-700">${escapeChatHtml(e.replyTo.name || "Friend")}</div>
      <div class="truncate">${escapeChatHtml(String(e.replyTo.text).slice(0, 80))}</div>
    </div>`;
  }
  // Reaction badge
  const react = e.reaction
    ? `<div class="absolute -top-2 ${t ? "left-2" : "right-2"} px-1.5 py-0.5 rounded-full bg-white shadow text-sm border border-gray-200">${escapeChatHtml(e.reaction)}</div>`
    : "";
  // Deleted placeholder
  if (e.deleted) {
    return `\n      <div class="flex ${t ? "justify-end" : "justify-start"}">\n        <div class="max-w-[78%] px-3 py-2 rounded-xl text-sm italic text-gray-500 ${n}" data-chat-id="${escapeChatHtml(e.id || "")}" data-chat-text="${escapeChatHtml(e.text || "")}" data-chat-dir="${e.dir}">\n          🚫 This message was deleted\n          ${c}\n        </div>\n      </div>`;
  }
  if ("photo" === e.kind) {
    const w = Math.max(1, Number(e.w) || 4),
      h = Math.max(1, Number(e.h) || 3),
      style = `width:220px;max-width:68vw;aspect-ratio:${w}/${h}`;
    return `\n      <div class="flex justify-${t ? "end" : "start"}">\n        <div class="max-w-[78%] p-1 rounded-xl ${n}" data-chat-id="${escapeChatHtml(e.id || "")}" data-chat-text="${escapeChatHtml(e.text || "")}" data-chat-dir="${e.dir}">\n          ${react}${quote}\n          <div data-photo-slot="${escapeChatHtml(e.photoId || "")}" class="rounded-lg bg-zinc-200 cursor-pointer overflow-hidden" style="${style}"></div>\n          ${c}\n        </div>\n      </div>`;
  }
  if ("audio" === e.kind) {
    const bars = [6, 12, 18, 10, 22, 14, 24, 8, 16, 22, 12, 20, 9, 15, 23, 11, 17, 7]
      .map((v) => `<span class="w-[3px] rounded-full bg-current opacity-70" style="height:${v}px"></span>`)
      .join("");
    return `\n      <div class="flex justify-${t ? "end" : "start"}">\n        <div class="max-w-[78%] px-3 py-2 rounded-xl text-sm ${n}" data-chat-id="${escapeChatHtml(e.id || "")}" data-chat-text="${escapeChatHtml(e.text || "")}" data-chat-dir="${e.dir}">\n          ${react}${quote}\n          <div class="flex items-center gap-2">\n            <button data-audio="${escapeChatHtml(e.mediaId || "")}" class="w-9 h-9 shrink-0 rounded-full bg-black/5 flex items-center justify-center active:scale-90">\n              <i class="fa-solid fa-play text-xs" data-audio-icon></i>\n            </button>\n            <div class="flex items-center gap-[2px] h-6 text-emerald-700">${bars}</div>\n            <span class="text-[10px] font-mono shrink-0">${formatMediaDuration(e.duration)}</span>\n          </div>\n          ${c}\n        </div>\n      </div>`;
  }
  return `\n      <div class="flex ${t ? "justify-end" : "justify-start"}">\n        <div class="max-w-[78%] px-3 py-2 rounded-xl text-sm leading-snug ${n}" data-chat-id="${escapeChatHtml(e.id || "")}" data-chat-text="${escapeChatHtml(e.text || "")}" data-chat-dir="${e.dir}">\n          ${react}${quote}\n          <div class="whitespace-pre-wrap break-words">${escapeChatHtml(e.text)}</div>\n          ${c}\n        </div>\n      </div>`;
}
function waChatDateLabel(ts) {
  const d = new Date(ts || Date.now()), now = new Date();
  if (d.toDateString() === now.toDateString()) return "TODAY";
  const y = new Date(now); y.setDate(y.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return "YESTERDAY";
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }).toUpperCase();
}
function renderChat() {
  const e = waChatMode === "saved" ? loadSavedMessages() : loadChatHistory();
  (e.length
    ? ((chatMessagesEl.innerHTML =
        '<div class="flex justify-center my-2"><span class="px-3 py-1 rounded-lg bg-white/85 text-[10px] font-medium text-gray-600 shadow-sm">' +
        waChatDateLabel(e[0].ts) + '</span></div>' +
        e.map(renderChatBubble).join("")),
      (chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight))
    : (chatMessagesEl.innerHTML =
        '<p class="text-center text-xs text-gray-500 py-10">Chat shuru karo 👋</p>'),
    hydrateChatMediaSlots());
  try { renderWaChatList(); } catch (err) {}
}

/* ================= WhatsApp-style Home / Chat ================= */
const SAVED_KEY = "duocall-saved-v1",
  FAV_KEY = "duocall-fav-v1";
let waTab = "chats",
  waChip = "all",
  waCallChip = "all",
  waChatMode = "friend";

function loadSavedMessages() {
  try {
    const a = JSON.parse(localStorage.getItem(SAVED_KEY) || "[]");
    return Array.isArray(a) ? a : [];
  } catch (e) { return []; }
}
function saveSavedMessages(a) {
  try { localStorage.setItem(SAVED_KEY, JSON.stringify(a.slice(-200))); } catch (e) {}
}
function loadWaFavs() {
  try {
    const raw = localStorage.getItem(FAV_KEY);
    if (raw === null) return { friend: !0, saved: !0 };
    const o = JSON.parse(raw || "{}");
    return o && typeof o === "object" ? o : {};
  } catch (e) { return { friend: !0, saved: !0 }; }
}
function saveWaFavs(o) {
  try { localStorage.setItem(FAV_KEY, JSON.stringify(o)); } catch (e) {}
}
function waPreview(msg) {
  if (!msg) return "Tap to chat 👋";
  if (msg.kind === "photo") return "📷 Photo";
  if (msg.kind === "audio") return "🎤 Voice note";
  return String(msg.text || "").slice(0, 60);
}
function waTime(ts) {
  const d = new Date(ts || Date.now()), now = new Date();
  const hm = d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true });
  if (d.toDateString() === now.toDateString()) return hm;
  const y = new Date(now); y.setDate(y.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return "Yesterday";
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "2-digit", year: "2-digit" });
}
function waLast(mode) {
  const arr = mode === "saved" ? loadSavedMessages() : loadChatHistory();
  return arr.length ? arr[arr.length - 1] : null;
}
function renderWaChatList() {
  const el = document.getElementById("waChatList");
  if (!el) return;
  const search = document.getElementById("waSearch");
  const q = ((search && search.value) || "").trim().toLowerCase();
  const favs = loadWaFavs();
  const rows = [
    { mode: "friend", name: "Friend", kind: "person" },
    { mode: "saved", name: "Saved Messages", kind: "saved" },
  ].filter((r) => {
    if (waChip === "unread") return r.mode === "friend" && (chatUnread || 0) > 0;
    if (waChip === "fav") return !!favs[r.mode];
    if (waChip === "people") return r.kind === "person";
    return !0;
  }).filter((r) => {
    if (!q) return !0;
    return (r.name + " " + waPreview(waLast(r.mode))).toLowerCase().includes(q);
  });
  if (!rows.length) {
    el.innerHTML = '<p class="text-center text-xs text-gray-500 py-10">Koi chat nahi</p>';
    return;
  }
  let friendOnline = !1;
  try {
    const t = window.DuoCallNative;
    friendOnline = partnerInChat || !!(t && typeof t.isPartnerOnlineNative === "function" && t.isPartnerOnlineNative());
  } catch (e) {}
  el.innerHTML = rows.map((r) => {
    const last = waLast(r.mode);
    const unread = r.mode === "friend" ? (chatUnread || 0) : 0;
    const tick = last && last.dir === "out" ? '<span class="wa-tick">✓✓</span> ' : "";
    const onlineDot = r.mode === "friend" && friendOnline
      ? '<span class="absolute bottom-0 right-0 w-3 h-3 rounded-full bg-emerald-500 border-2 border-white"></span>' : "";
    const pin = favs[r.mode] ? '<i class="fa-solid fa-thumbtack text-gray-400 text-[10px] mr-1"></i>' : "";
    return `<div class="wa-row flex items-center gap-3 px-4 py-3 cursor-pointer" data-wachat="${r.mode}">
      <div class="relative w-12 h-12 shrink-0 rounded-full flex items-center justify-center font-semibold text-lg ${r.mode === "saved" ? "bg-emerald-100 text-emerald-700" : "wa-avatar text-white"}">${r.mode === "saved" ? "💾" : escapeChatHtml(String((partnerName && partnerName.innerText.trim()) || "F").slice(0, 1).toUpperCase())}${onlineDot}</div>
      <div class="flex-1 min-w-0">
        <div class="flex items-center justify-between gap-2">
          <span class="font-semibold text-sm truncate text-[#111b21]">${escapeChatHtml(r.name)}</span>
          <span class="text-[10px] text-gray-500 shrink-0">${last ? waTime(last.ts) : ""}</span>
        </div>
        <div class="flex items-center justify-between gap-2 mt-0.5">
          <span class="text-xs text-gray-500 truncate">${tick}${escapeChatHtml(waPreview(last))}</span>
          <div class="flex items-center gap-2 shrink-0">
            ${unread ? `<span class="wa-badge px-1.5 text-center leading-[18px]">${unread}</span>` : ""}
            <button class="text-yellow-500 text-base leading-none" data-wafav="${r.mode}" title="Favourite">${favs[r.mode] ? "★" : "☆"}</button>
          </div>
        </div>
      </div>
    </div>`;
  }).join("");
  el.querySelectorAll("[data-wachat]").forEach((node) => {
    node.addEventListener("click", (ev) => {
      if (ev.target.closest("[data-wafav]")) return;
      openWaChat(node.getAttribute("data-wachat"));
    });
  });
  el.querySelectorAll("[data-wafav]").forEach((b) => {
    b.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const f = loadWaFavs();
      f[b.getAttribute("data-wafav")] = !f[b.getAttribute("data-wafav")];
      saveWaFavs(f);
      renderWaChatList();
    });
  });
}
function openWaChat(mode) {
  waChatMode = mode === "saved" ? "saved" : "friend";
  try { sendPresenceSignal(!0); } catch (e) {}
  try { updateCallPips(); } catch (e) {}
  const v = document.getElementById("chatVideoCallBtn"),
    c = document.getElementById("chatVoiceCallBtn");
  if (waChatMode === "saved") {
    chatPartnerName.innerText = "Saved Messages";
    try { chatPartnerStatus.innerText = "Only for you • saved on this device"; } catch (e) {}
    v && v.classList.add("hidden");
    c && c.classList.add("hidden");
  } else {
    chatPartnerName.innerText = (partnerName && partnerName.innerText.trim()) || "Friend";
    try { chatPartnerStatus.innerText = partnerInChat ? "Online • P2P encrypted" : waLastSeenText(); } catch (e) {}
    v && v.classList.remove("hidden");
    c && c.classList.remove("hidden");
    peer && peerReady && ensureChatConnection(2500).catch(() => {});
  }
  chatModal.style.display = "flex";
  chatUnread = 0;
  updateChatBadge();
  markChatRead();
  renderChat();
  setTimeout(() => { try { chatInput.focus(); } catch (e) {} }, 150);
}
function waIsCallActive() {
  try {
    const ac = document.getElementById("activeControls");
    return !!(ac && !ac.classList.contains("hidden")) ||
      document.body.classList.contains("wa-in-call");
  } catch (e) { return !1; }
}
function renderWaCalls() {
  const el = document.getElementById("waCallsList");
  if (!el) return;
  const search = document.getElementById("waCallsSearch");
  const q = ((search && search.value) || "").trim().toLowerCase();
  let rows = loadHistory();
  if (waCallChip === "missed") {
    rows = rows.filter((r) => /missed|no answer|fail|declin|cancel/i.test(String(r.status || "")));
  }
  if (q) rows = rows.filter((r) => (String(r.status || "") + " " + (r.withVideo ? "video" : "voice")).toLowerCase().includes(q));
  if (!rows.length) {
    el.innerHTML = '<p class="text-center text-xs text-gray-500 py-10">Koi call nahi</p>';
    return;
  }
  el.innerHTML = rows.map((r) => {
    const missed = /missed|no answer|fail|declin|cancel/i.test(String(r.status || ""));
    const col = missed ? "#e53935" : "#111b21";
    const d = new Date(r.at || Date.now()).toLocaleString("en-IN", {
      day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: !0,
    });
    const dur = r.duration ? (r.duration >= 60 ? Math.floor(r.duration / 60) + "m " + (r.duration % 60) + "s" : r.duration + "s") : "";
    return `<div class="wa-call-row flex items-center gap-3 px-4 py-3 cursor-pointer" data-wacall="${r.withVideo ? "video" : "voice"}">
      <div class="w-11 h-11 shrink-0 rounded-full flex items-center justify-center text-white" style="background:${missed ? "#fdecec" : "#e6f4ee"};color:${col}">
        <i class="fa-solid ${r.withVideo ? "fa-video" : "fa-phone"} text-base"></i>
      </div>
      <div class="flex-1 min-w-0">
        <div class="text-sm font-semibold truncate" style="color:${col}">Friend</div>
        <div class="text-[11px] text-gray-500 truncate">
          <i class="fa-solid ${r.direction === "incoming" ? "fa-arrow-down-left" : "fa-arrow-up-right"} mr-1"></i>${d}${dur ? " · " + dur : ""}
        </div>
      </div>
      <button class="w-9 h-9 shrink-0 rounded-full flex items-center justify-center text-white" style="background:#00a884" data-waredial="${r.withVideo ? "video" : "voice"}" title="Call back">
        <i class="fa-solid ${r.withVideo ? "fa-video" : "fa-phone"} text-xs"></i>
      </button>
    </div>`;
  }).join("");
  el.querySelectorAll("[data-waredial]").forEach((b) => {
    b.addEventListener("click", (ev) => {
      ev.stopPropagation();
      showActiveCall();
      startCall(b.getAttribute("data-waredial") === "video");
    });
  });
}
/* Force the incoming-call screen visible from any state. The modal can get
 * stuck with an inline display:none (photo-viewer/other code) or a stale
 * hidden class; clearing both guarantees the call UI appears instead of a
 * blank white screen. */
function showIncomingUi() {
  try {
    const modal = document.getElementById("incomingCallModal");
    // Modal is now a TOP-LEVEL body child (moved out of #callView), so hiding
    // callView is safe — it gives one clean incoming screen with no overlap.
    const call = document.getElementById("callView");
    if (call) call.style.setProperty("display", "none", "important");
    document.body.classList.add("dc-incoming");
    if (modal) {
      modal.classList.remove("hidden");
      modal.style.removeProperty("display");
      modal.style.removeProperty("visibility");
      modal.style.removeProperty("opacity");
      modal.setAttribute("aria-hidden", "false");
    }
  } catch (e) {}
}
/* ONLY clear the incoming state. The accept/end flow is responsible for
 * showing the call screen — this never touches callView inline styles. */
function hideIncomingUi() {
  try {
    document.body.classList.remove("dc-incoming");
    const modal = document.getElementById("incomingCallModal");
    if (!modal) return;
    modal.classList.add("hidden");
    modal.style.removeProperty("display");
    modal.style.removeProperty("visibility");
    modal.style.removeProperty("opacity");
    modal.setAttribute("aria-hidden", "true");
  } catch (e) {}
}
function showActiveCall(hideCallView) {
  // A call takes over the UI — mark Calls as the active tab so that when it
  // ends, endCall() always restores a valid screen (not a blank one) even if
  // the call arrived while the user was in Chat / Updates / Settings.
  waTab = "calls";
  // An incoming/outgoing call must be visible from ANY screen — chat,
  // settings, music/YouTube, debug, camera. Close/minimize every full-screen
  // overlay first so none of them can cover the call UI (they had higher
  // z-index than the call screen).
  try {
    const music = document.getElementById("musicRoom");
    if (music) { music.classList.add("music-room-minimized"); music.style.display = "none"; }
    if (chatModal) chatModal.style.display = "none";
    if (emojiPanel) emojiPanel.classList.add("hidden");
    if (typeof hideChatActionMenu === "function") hideChatActionMenu();
    // These overlays are class-based ("hidden"); setting inline display:none
    // would stop them reopening, so only toggle the class.
    ["setupModal", "historyModal", "effectsPanel", "debugModal", "cameraTestModal"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.classList.add("hidden");
    });
    // Photo viewer uses inline display too — close it properly.
    if (typeof closePhotoViewer === "function") closePhotoViewer();
  } catch (e) {}
  const home = document.getElementById("waHome"),
    calls = document.getElementById("waCalls"),
    updates = document.getElementById("waUpdates"),
    call = document.getElementById("callView"),
    nav = document.getElementById("waNav"),
    more = document.getElementById("waMore");
  home && home.classList.add("hidden");
  calls && calls.classList.add("hidden");
  updates && updates.classList.add("hidden");
  more && (more.style.display = "none");
  // NEVER hide callView here: the incoming modal is a CHILD of #callView,
  // so hiding it would hide the modal too (white screen). The modal's opaque
  // full-screen background already covers everything behind it.
  if (call) call.style.display = "flex";
  nav && nav.classList.add("hidden");
}
/* Step back from the call screen to the Calls tab. The WebRTC call (if any)
 * keeps running — we only hide the full-screen call UI and restore the tab. */
/* WhatsApp-style call UI: close the "More" sheet whenever the call UI goes
 * away, so it never floats above the Calls tab. */
function closeCallMore() {
  try {
    const p = document.getElementById("callMorePanel");
    if (p) p.classList.add("hidden");
    const ic = document.getElementById("callMoreIcon");
    if (ic) ic.className = "fa-solid fa-ellipsis";
  } catch (e) {}
}
window.DuoCallCloseCallMore = closeCallMore;
function backFromCallScreen() {
  closeCallMore();
  var call = document.getElementById("callView"),
    calls = document.getElementById("waCalls"),
    nav = document.getElementById("waNav");
  if (call) call.style.display = "none";
  if (calls) calls.classList.remove("hidden");
  if (nav) nav.classList.remove("hidden");
  waTab = "calls";
  try { renderWaCalls(); } catch (e) {}
}
function setWaChip(chip) {
  waChip = chip;
  document.querySelectorAll("#waChips button").forEach((b) => {
    b.classList.toggle("active", b.getAttribute("data-chip") === chip);
  });
  renderWaChatList();
}
function switchWaTab(tab) {
  waTab = tab;
  // Stale call state must not block tab switching.
  try {
    const ac = document.getElementById("activeControls");
    if (!ac || ac.classList.contains("hidden")) document.body.classList.remove("wa-in-call");
  } catch (e) {}
  const home = document.getElementById("waHome"),
    call = document.getElementById("callView"),
    more = document.getElementById("waMore"),
    nav = document.getElementById("waNav"),
    calls = document.getElementById("waCalls"),
    updates = document.getElementById("waUpdates");
  // Hide all tab views first.
  home && home.classList.add("hidden");
  calls && calls.classList.add("hidden");
  updates && updates.classList.add("hidden");
  if (call) call.style.display = "none";
  if (more) { more.style.display = "none"; more.classList.add("hidden"); }
  if (chatModal) {
    chatModal.style.display = "none";
    emojiPanel && emojiPanel.classList.add("hidden");
    try { chatInput && chatInput.blur(); } catch (e) {}
    try { stopTyping(); } catch (e) {}
  }
  const music = document.getElementById("musicRoom");
  if (music) music.classList.add("music-room-minimized");
  if (tab === "chats") {
    home && home.classList.remove("hidden");
    nav && nav.classList.remove("hidden");
    renderWaChatList();
  } else if (tab === "updates") {
    updates && updates.classList.remove("hidden");
    nav && nav.classList.remove("hidden");
    renderWaUpdates();
  } else if (tab === "calls") {
    if (waIsCallActive()) {
      if (call) call.style.display = "flex";
      nav && nav.classList.add("hidden");
    } else {
      calls && calls.classList.remove("hidden");
      nav && nav.classList.remove("hidden");
      renderWaCalls();
    }
  } else if (tab === "settings") {
    // Settings opens as a full sheet; keep nav visible underneath.
    nav && nav.classList.remove("hidden");
    if (more) { more.classList.remove("hidden"); more.style.display = "flex"; }
  }
  if (tab !== "settings" && more) { more.style.display = "none"; more.classList.add("hidden"); }
  if (chatModal) { chatUnread = 0; updateChatBadge(); }
  nav && nav.querySelectorAll("button").forEach((b) => {
    b.classList.toggle("active", b.getAttribute("data-tab") === tab);
  });
}
/* WhatsApp-style Updates (status) screen — uses real presence data. */
function renderWaUpdates() {
  try {
    const ms = document.getElementById("waMusicCardStatus");
    if (ms) {
      const playing = music && music.playing;
      const title = (() => { try { return currentMusicItem() && (currentMusicItem().title || "Music"); } catch (e) { return null; } })();
      ms.innerText = playing ? ("▶ " + (title || "Now playing")) : "Saath me YouTube / radio suno";
    }
  } catch (e) {}
  const row = document.getElementById("waStatusRow");
  if (row) {
    const online = partnerInChat || (() => {
      try {
        const t = window.DuoCallNative;
        return !!(t && typeof t.isPartnerOnlineNative === "function" && t.isPartnerOnlineNative());
      } catch (e) { return !1; }
    })();
    const label = online ? "Online now" : waLastSeenText().replace(" • P2P encrypted", "");
    row.innerHTML = `<div class="w-14 h-14 rounded-full p-[2px] ${online ? "bg-emerald-500" : "bg-gray-300"}">
      <div class="w-full h-full rounded-full bg-emerald-700 text-white flex items-center justify-center text-xl font-bold border-2 border-white">F</div>
    </div>
    <div class="flex-1 min-w-0">
      <div class="font-semibold text-sm text-[#111b21]">Friend</div>
      <div class="text-xs ${online ? "text-emerald-600" : "text-gray-500"}">${escapeChatHtml(label)}</div>
    </div>`;
    try {
      row.onclick = () => switchWaTab("chats");
    } catch (e) {}
  }
}
/* ---- WhatsApp-style message actions ---- */
let pendingReply = null,
  pendingActionId = null;
function showChatActionMenu(x, y, id, text, dir) {
  pendingActionId = id;
  if (!chatActionMenu) return;
  chatActionMenu.style.display = "block";
  chatActionMenu.classList.remove("hidden");
  const maxX = window.innerWidth - 170, maxY = window.innerHeight - 220;
  chatActionMenu.style.left = Math.max(4, Math.min(x, maxX)) + "px";
  chatActionMenu.style.top = Math.max(4, Math.min(y, maxY)) + "px";
  chatActionMenu.dataset.text = text || "";
  chatActionMenu.dataset.dir = dir || "in";
  chatReactionBar && (chatReactionBar.style.display = "none", chatReactionBar.classList.add("hidden"));
}
function hideChatActionMenu() {
  if (chatActionMenu) { chatActionMenu.style.display = "none"; chatActionMenu.classList.add("hidden"); }
  if (chatReactionBar) { chatReactionBar.style.display = "none"; chatReactionBar.classList.add("hidden"); }
}
function showReactionBar(x, y) {
  if (!chatReactionBar) return;
  chatActionMenu && (chatActionMenu.style.display = "none", chatActionMenu.classList.add("hidden"));
  chatReactionBar.style.display = "flex";
  chatReactionBar.classList.remove("hidden");
  chatReactionBar.style.left = Math.max(4, Math.min(x, window.innerWidth - 230)) + "px";
  chatReactionBar.style.top = Math.max(4, y - 50) + "px";
}
function setReply(id, text, name) {
  pendingReply = { id: id, text: text || "", name: name || "Friend" };
  if (chatReplyBar) {
    chatReplyBar.style.display = "flex";
    chatReplyBar.classList.remove("hidden");
    try { document.getElementById("chatReplyName").innerText = pendingReply.name; } catch (e) {}
    try { document.getElementById("chatReplyText").innerText = String(text).slice(0, 80); } catch (e) {}
  }
  hideChatActionMenu();
  try { chatInput && chatInput.focus(); } catch (e) {}
}
function clearReply() {
  pendingReply = null;
  if (chatReplyBar) { chatReplyBar.style.display = "none"; chatReplyBar.classList.add("hidden"); }
}
function reactToMessage(id, emoji) {
  const t = loadChatHistory(), m = t.find((x) => x.id === id);
  if (m) {
    m.reaction = m.reaction === emoji ? "" : emoji;
    saveChatHistory(t);
    renderChat();
    sendChatReceipt("chat-reaction", { id: id, emoji: m.reaction });
  }
  hideChatActionMenu();
}
function deleteMessage(id) {
  const t = loadChatHistory(), m = t.find((x) => x.id === id);
  if (m) {
    m.deleted = !0;
    delete m.text;
    delete m.kind;
    saveChatHistory(t);
    renderChat();
    sendChatReceipt("chat-delete", { id: id });
  }
  hideChatActionMenu();
}
function forwardMessage(id) {
  const t = loadChatHistory(), m = t.find((x) => x.id === id);
  if (m && m.text) {
    const arr = loadSavedMessages();
    arr.push({ id: makeCallId(), dir: "out", text: "[Forwarded] " + m.text, ts: Date.now(), kind: "text" });
    saveSavedMessages(arr);
    showToast("Saved Messages me forward ho gaya");
  }
  hideChatActionMenu();
}
function addChatMessage(e, t, a, i, replyTo) {
  const n = String(t || "").slice(0, 1e3);
  if (!n.trim()) return;
  const c = loadChatHistory();
  (i && c.some((e) => e.id === i)) ||
    (c.push({ id: i || makeCallId(), dir: e, text: n, ts: a || Date.now(),
      ...(replyTo ? { replyTo: replyTo } : {}) }),
    saveChatHistory(c),
    "flex" === chatModal.style.display && renderChat(),
    (() => { try { renderWaChatList(); } catch (err) {} })());
}
function addMediaChatMessage(e) {
  if (!e || (!e.photoId && !e.mediaId)) return;
  const t = loadChatHistory();
  t.push({ ...e, id: e.id || makeCallId(), ts: e.ts || Date.now() }),
    saveChatHistory(t),
    "flex" === chatModal.style.display && renderChat(),
    (() => { try { renderWaChatList(); } catch (err) {} })();
}
function setChatConnection(e) {
  e &&
    !chatConns.has(e) &&
    (chatConns.add(e),
    e.open && (chatConn = e),
    e.on("open", () => {
      ((chatConn = e), flushChatOutbox());
      try {
        onMusicTransportReady();
      } catch (e) {}
    }),
    e.on("data", (t) => handleChatData(t, e)),
    e.on("close", () => {
      (chatConns.delete(e),
        chatConn === e &&
          (chatConn = Array.from(chatConns).find((e) => e.open) || null));
      try {
        updateMusicSyncStatus();
      } catch (e) {}
    }),
    e.on("error", () => {
      (chatConns.delete(e), chatConn === e && (chatConn = null));
      try {
        updateMusicSyncStatus();
      } catch (e) {}
    }),
    e.open && flushChatOutbox());
}
function openChatConn() {
  return Array.from(chatConns).find((e) => e.open) || null;
}
async function ensureChatConnection(e = 3e3) {
  const t = openChatConn();
  if (t) return ((chatConn = t), t);
  // DIRECT-CALL: no friend paired yet — nothing to connect to.
  if (!getTargetPeerId()) return null;
  if (!peer || !peerReady) return null;
  if (chatConns.size >= 4)
    return (await new Promise((e) => setTimeout(e, 600)), openChatConn());
  let a;
  try {
    a = peer.connect(getTargetPeerId(), {
      reliable: !0,
      metadata: { app: "duocall-chat", room: config.roomKey },
    });
  } catch (e) {
    return null;
  }
  return a
    ? (setChatConnection(a),
      a.open
        ? a
        : new Promise((t) => {
            let i = !1;
            const n = (e) => {
              i || ((i = !0), t(e));
            };
            (a.on("open", () => n(a)),
              a.on("close", () => n(null)),
              a.on("error", () => n(null)),
              setTimeout(() => n(a.open ? a : null), e));
          }))
    : null;
}
function flushChatOutbox() {
  if (!chatOutbox.length) return;
  const e = Array.from(chatConns).filter((e) => e.open);
  if (!e.length) return;
  (chatOutbox.splice(0).forEach((t) => {
    let a = !1;
    for (const i of e)
      try {
        (i.send(t), (a = !0));
        break;
      } catch (e) {}
    a || chatOutbox.push(t);
  }),
    chatOutbox.length > 50 && (chatOutbox = chatOutbox.slice(-50)));
}
function handleChatData(e, t) {
  if (!e || "object" != typeof e || e.room !== config.roomKey) return;
  if ("chat" === e.type) return void receiveChatMessage(e, t);
  if ("chat-ack" === e.type) return void handleChatAck(e);
  if ("chat-read" === e.type) return void handleChatRead(e);
  if ("chat-reaction" === e.type) return void handleChatReaction(e);
  if ("chat-delete" === e.type) return void handleChatDelete(e);
  if ("chat-typing" === e.type) return void handleChatTyping(e);
  if ("chat-presence" === e.type) return void handleChatPresence(e);
  if ("string" != typeof e.type) return;
  if (0 === e.type.indexOf("music-")) return void handleMusicData(e);
  if (0 === e.type.indexOf("media-")) handleMediaData(e, t);
}
function handleChatAck(e) {
  if (!e.id) return;
  const t = loadChatHistory(),
    a = t.find((t) => t.id === e.id);
  a &&
    !a.delivered &&
    ((a.delivered = !0),
    saveChatHistory(t),
    "flex" === chatModal.style.display && renderChat());
}
/* Read receipts: partner opened the chat and read our message(s). */
function handleChatRead(e) {
  const ids = e.ids || (e.id ? [e.id] : []);
  if (!ids.length) return;
  const t = loadChatHistory();
  let changed = !1;
  t.forEach((m) => {
    if (m.dir === "out" && ids.indexOf(m.id) >= 0 && !m.read) {
      m.read = !0;
      m.delivered = !0;
      changed = !0;
    }
  });
  if (changed) {
    saveChatHistory(t);
    "flex" === chatModal.style.display && renderChat();
  }
}
/* Reaction on a message (synced to both devices). */
function handleChatReaction(e) {
  if (!e.id) return;
  const t = loadChatHistory(),
    a = t.find((t) => t.id === e.id);
  if (a) {
    a.reaction = e.emoji || "";
    saveChatHistory(t);
    "flex" === chatModal.style.display && renderChat();
  }
}
/* Message deleted by partner. */
function handleChatDelete(e) {
  if (!e.id) return;
  const t = loadChatHistory(),
    a = t.find((t) => t.id === e.id);
  if (a) {
    a.deleted = !0;
    delete a.text;
    delete a.kind;
    saveChatHistory(t);
    "flex" === chatModal.style.display && renderChat();
  }
}
function sendChatReceipt(type, payload) {
  const conn = openChatConn() || chatConn;
  if (!conn || !conn.open) return !1;
  try {
    conn.send(Object.assign({ type: type, room: config.roomKey }, payload || {}));
    return !0;
  } catch (e) {
    return !1;
  }
}
/* Mark all incoming messages as read when the chat screen opens. */
function markChatRead() {
  try {
    const t = loadChatHistory();
    const ids = t.filter((m) => m.dir === "in" && !m.read).map((m) => m.id);
    if (ids.length) {
      t.forEach((m) => { if (m.dir === "in") m.read = !0; });
      saveChatHistory(t);
      sendChatReceipt("chat-read", { ids: ids });
    }
  } catch (e) {}
}
function receiveChatMessage(e, t) {
  const a = "string" == typeof e.text ? e.text.slice(0, 1e3) : "";
  if (a.trim() && (!e.id || !seenChatIds.has(e.id))) {
    if (
      (e.id && seenChatIds.add(e.id),
      addChatMessage("in", a, Number(e.ts) || Date.now(), e.id, e.replyTo),
      (remoteTyping = !1),
      clearTimeout(remoteTypingTimer),
      (remoteTypingTimer = null),
      showRemoteTyping(!1),
      t && t.open && e.id)
    )
      try {
        t.send({ type: "chat-ack", id: e.id, room: config.roomKey });
        // Chat screen open -> mark as read so partner sees blue ticks.
        if ("flex" === chatModal.style.display) {
          t.send({ type: "chat-read", id: e.id, room: config.roomKey });
        }
      } catch (e) {}
    "flex" !== chatModal.style.display &&
      (chatUnread++, updateChatBadge(), showToast(`💬 ${a.slice(0, 42)}`));
  }
}
let partnerInChat = !1,
  partnerPresenceTimer = null;
const chatPresencePeek = document.getElementById("chatPresencePeek"),
  chatPresenceAvatar = document.getElementById("chatPresenceAvatar"),
  chatPresenceBubble = document.getElementById("chatPresenceBubble"),
  chatPresenceEmoji = document.getElementById("chatPresenceEmoji");
function updatePresencePeek() {
  try {
    if (!chatPresencePeek) return;
    const e = partnerInChat && chatModal && "flex" === chatModal.style.display;
    if (
      (chatPresencePeek.classList.toggle("hidden", !e), e && chatPresenceAvatar)
    ) {
      const e = (chatPartnerName && chatPartnerName.innerText.trim()) || "F";
      ((chatPresenceAvatar.innerText = (e[0] || "F").toUpperCase()),
        chatPresenceEmoji &&
          (chatPresenceEmoji.innerText = remoteTyping ? "💬" : "👋"));
    }
    chatPresenceBubble &&
      chatPresenceBubble.classList.toggle("hidden", !(e && remoteTyping));
  } catch (e) {}
}
function sendPresenceSignal(e) {
  const t = openChatConn() || chatConn;
  if (!t || !t.open) return !1;
  try {
    return (
      t.send({ type: "chat-presence", active: !!e, room: config.roomKey }),
      !0
    );
  } catch (e) {
    return !1;
  }
}
let partnerLastSeen = 0;
function waLastSeenText() {
  if (partnerInChat) return "Online • P2P encrypted";
  if (!partnerLastSeen) return "Last seen recently • P2P encrypted";
  const d = new Date(partnerLastSeen), now = new Date();
  let when;
  if (d.toDateString() === now.toDateString()) {
    when = "today at " + d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: !0 });
  } else {
    const y = new Date(now); y.setDate(y.getDate() - 1);
    when = d.toDateString() === y.toDateString()
      ? "yesterday at " + d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: !0 })
      : d.toLocaleDateString("en-IN", { day: "2-digit", month: "short" });
  }
  return "last seen " + when + " • P2P encrypted";
}
function updateChatHeaderStatus() {
  try {
    const el = document.getElementById("chatPartnerStatus");
    if (!el || waChatMode === "saved") return;
    el.innerText = waLastSeenText();
  } catch (e) {}
}
function handleChatPresence(e) {
  ((partnerInChat = !!e.active),
    partnerInChat
      ? (clearTimeout(partnerPresenceTimer),
        (partnerPresenceTimer = setTimeout(() => {
          ((partnerInChat = !1), (partnerLastSeen = Date.now()), updatePresencePeek(), updateChatHeaderStatus());
        }, 5e3)))
      : (clearTimeout(partnerPresenceTimer), (partnerPresenceTimer = null), (partnerLastSeen = Date.now())),
    updatePresencePeek(),
    updateChatHeaderStatus());
}
function startPresenceHeartbeat() {
  try {
    if (!chatModal || "flex" !== chatModal.style.display) return;
    ("visible" === document.visibilityState && sendPresenceSignal(!0),
      partnerPresenceTimer && clearTimeout(partnerPresenceTimer),
      (partnerPresenceTimer = setTimeout(() => {}, 0)));
  } catch (e) {}
}
function sendTypingSignal(e) {
  const t = openChatConn() || chatConn;
  if (!t || !t.open) return !1;
  try {
    return (
      t.send({ type: "chat-typing", active: !!e, room: config.roomKey }),
      !0
    );
  } catch (e) {
    return !1;
  }
}
function stopTyping() {
  (clearTimeout(typingStopTimer),
    (typingStopTimer = null),
    typingActive && ((typingActive = !1), sendTypingSignal(!1)));
}
function notifyTyping() {
  if (!peer || !peerReady) return;
  const e = Date.now();
  (!openChatConn() &&
    e - lastTypingEnsureAt > 2e3 &&
    ((lastTypingEnsureAt = e),
    ensureChatConnection(1800)
      .then(() => {
        typingActive && sendTypingSignal(!0);
      })
      .catch(() => {})),
    typingActive
      ? e - lastTypingSentAt >= 1400 &&
        ((lastTypingSentAt = e), sendTypingSignal(!0))
      : ((typingActive = !0), (lastTypingSentAt = e), sendTypingSignal(!0)),
    clearTimeout(typingStopTimer),
    (typingStopTimer = setTimeout(() => {
      ((typingStopTimer = null),
        typingActive && ((typingActive = !1), sendTypingSignal(!1)));
    }, 2e3)));
}
function showRemoteTyping(e) {
  (chatPartnerStatus &&
    (chatPartnerStatus.textContent = e
      ? "typing..."
      : partnerInChat
        ? "Online • P2P encrypted"
        : waLastSeenText()),
    updatePresencePeek());
}
function handleChatTyping(e) {
  const t = !!e.active;
  if ((clearTimeout(remoteTypingTimer), (remoteTypingTimer = null), !t))
    return ((remoteTyping = !1), void showRemoteTyping(!1));
  ((remoteTyping = !0),
    "flex" === chatModal.style.display && showRemoteTyping(!0),
    (remoteTypingTimer = setTimeout(() => {
      ((remoteTypingTimer = null), (remoteTyping = !1), showRemoteTyping(!1));
    }, 4500)));
}
function updateChatPip() {
  try {
    if (!chatPip) return;
    const e = !!(
      currentCall &&
      currentCall.peerConnection &&
      activeCallWithVideo &&
      remoteVideo.srcObject
    );
    if ((chatPip.classList.toggle("hidden", !e), !e)) return;
    const t = remoteVideo.srcObject;
    chatPipVideo &&
      t &&
      chatPipVideo.srcObject !== t &&
      ((chatPipVideo.srcObject = t),
      chatPipVideo.play && chatPipVideo.play().catch(() => {}));
  } catch (e) {}
}
function updateMusicPip() {
  try {
    if (!musicPip) return;
    const e =
      "flex" === musicRoom.style.display &&
      !musicRoom.classList.contains("music-room-minimized") &&
      !!currentCall &&
      !!currentCall.peerConnection &&
      !!activeCallWithVideo &&
      !!remoteVideo.srcObject;
    if ((musicPip.classList.toggle("hidden", !e), !e)) return;
    const t = remoteVideo.srcObject;
    musicPipVideo &&
      t &&
      musicPipVideo.srcObject !== t &&
      ((musicPipVideo.srcObject = t),
      musicPipVideo.play && musicPipVideo.play().catch(() => {}));
  } catch (e) {}
}
function updateCallPips() {
  try {
    updateChatPip();
  } catch (e) {}
  try {
    updateMusicPip();
  } catch (e) {}
}
function setupFloatingPipDrag(e) {
  if (e)
    try {
      let t = null;
      const a = e.offsetParent || e.parentElement;
      if (!a) return;
      const i = () => Math.max(0, a.clientWidth - e.offsetWidth - 4),
        n = () => Math.max(0, a.clientHeight - e.offsetHeight - 4),
        c = (e, t) => ({
          x: Math.min(Math.max(4, e), i()),
          y: Math.min(Math.max(4, t), n()),
        });
      (e.addEventListener("pointerdown", (a) => {
        try {
          const i = e.getBoundingClientRect();
          ((t = {
            dx: a.clientX - i.left,
            dy: a.clientY - i.top,
            moved: !1,
            sx: a.clientX,
            sy: a.clientY,
          }),
            e.setPointerCapture(a.pointerId),
            (e.style.cursor = "grabbing"),
            a.preventDefault());
        } catch (e) {}
      }),
        e.addEventListener("pointermove", (i) => {
          if (t)
            try {
              if (
                (Math.hypot(i.clientX - t.sx, i.clientY - t.sy) > 5 &&
                  (t.moved = !0),
                !t.moved)
              )
                return;
              const n = a.getBoundingClientRect(),
                o = c(i.clientX - n.left - t.dx, i.clientY - n.top - t.dy);
              ((e.style.left = o.x + "px"),
                (e.style.top = o.y + "px"),
                (e.style.right = "auto"),
                (e.style.bottom = "auto"));
            } catch (e) {}
        }));
      const o = () => {
        t = null;
        try {
          e.style.cursor = "grab";
        } catch (e) {}
      };
      (e.addEventListener("pointerup", o),
        e.addEventListener("pointercancel", o));
    } catch (e) {}
}
function setupChatPipDrag() {
  setupFloatingPipDrag(chatPip);
}
function openChat() {
  waChatMode = "friend";
  try {
    document.getElementById("chatVideoCallBtn")?.classList.remove("hidden");
    document.getElementById("chatVoiceCallBtn")?.classList.remove("hidden");
  } catch (e) {}
  try {
    sendPresenceSignal(!0);
  } catch (e) {}
  try {
    updateCallPips();
  } catch (e) {}
  (setTimeout(() => {
    try {
      sendPresenceSignal(!0);
    } catch (e) {}
  }, 1200),
    openChat._hb ||
      (openChat._hb = setInterval(() => {
        try {
          chatModal &&
            "flex" === chatModal.style.display &&
            "visible" === document.visibilityState &&
            (sendPresenceSignal(!0), updateCallPips());
        } catch (e) {}
      }, 1500)),
    (chatPartnerName.innerText = partnerName.innerText),
    (chatModal.style.display = "flex"),
    (chatUnread = 0),
    updateChatBadge(),
    markChatRead(),
    renderChat(),
    showRemoteTyping(remoteTyping),
    peer && peerReady && ensureChatConnection(2500).catch(() => {}),
    setTimeout(() => {
      try {
        if (document.documentElement.classList.contains("tv-mode")) {
          focusTvOverlay(chatModal, closeChatBtn);
        } else {
          chatInput.focus();
        }
      } catch (e) {}
    }, 150));
}
function closeChat() {
  stopTyping();
  try {
    sendPresenceSignal(!1);
  } catch (e) {}
  try {
    openChat._hb && (clearInterval(openChat._hb), (openChat._hb = null));
  } catch (e) {}
  ((chatModal.style.display = "none"),
    emojiPanel.classList.add("hidden"),
    chatInput.blur(),
    (() => {
      try {
        voiceRecorder && stopVoiceRecording(!0);
      } catch (e) {}
      try {
        chatAudioEl && !chatAudioEl.paused && (chatAudioEl.pause(), setChatAudioIcons(chatAudioId, !1));
      } catch (e) {}
    })());
}
function insertEmoji(e) {
  const t = chatInput.value || "",
    a = null === chatInput.selectionStart ? t.length : chatInput.selectionStart,
    i = null === chatInput.selectionEnd ? t.length : chatInput.selectionEnd;
  chatInput.value = t.slice(0, a) + e + t.slice(i);
  const n = a + e.length;
  try {
    chatInput.setSelectionRange(n, n);
  } catch (e) {}
  chatInput.focus();
}
function syncComposerToggle() {
  try {
    const hasText = !!(chatInput.value && chatInput.value.trim());
    const send = document.getElementById("btnSendChat"),
      voice = document.getElementById("btnVoice"),
      attach = document.getElementById("btnAttach"),
      cam = document.getElementById("btnCamera");
    if (send) {
      send.style.display = hasText ? "flex" : "none";
      send.classList.toggle("hidden", !hasText);
    }
    if (voice) voice.style.display = hasText ? "none" : "flex";
    if (attach) attach.style.display = hasText ? "none" : "flex";
    if (cam) cam.style.display = hasText ? "none" : "flex";
  } catch (e) {}
}
async function sendChatMessage() {
  const e = (chatInput.value || "").trim();
  if (!e) return;
  if (waChatMode === "saved") {
    const arr = loadSavedMessages();
    arr.push({ id: makeCallId(), dir: "out", text: e, ts: Date.now(), kind: "text",
      ...(pendingReply ? { replyTo: pendingReply } : {}) });
    saveSavedMessages(arr);
    chatInput.value = "";
    emojiPanel.classList.add("hidden");
    syncComposerToggle();
    clearReply();
    renderChat();
    return;
  }
  const t = makeCallId(),
    a = Date.now(),
    i = { type: "chat", id: t, text: e, ts: a, room: config.roomKey,
      ...(pendingReply ? { replyTo: pendingReply } : {}) };
  (addChatMessage("out", e, a, t, pendingReply),
    (chatInput.value = ""),
    emojiPanel.classList.add("hidden"),
    syncComposerToggle(),
    clearReply(),
    stopTyping());
  let n = openChatConn();
  if (!n)
    try {
      n = await ensureChatConnection(3e3);
    } catch (e) {
      n = null;
    }
  let c = !1;
  if (n && n.open)
    try {
      (n.send(i), (c = !0));
    } catch (e) {
      (console.warn("Chat send failed, retrying on a fresh connection:", e),
        chatConns.delete(n),
        chatConn === n && (chatConn = null));
    }
  if (!c) {
    try {
      n = await ensureChatConnection(2500);
    } catch (e) {
      n = null;
    }
    if (n && n.open)
      try {
        (n.send(i), (c = !0));
      } catch (e) {}
  }
  c ||
    (chatOutbox.push(i),
    chatOutbox.length > 50 && (chatOutbox = chatOutbox.slice(-50)),
    showToast("Message pending — friend online hone par jayega"));
}
function musicStoreKey() {
  return `${MUSIC_KEY_PREFIX}:${config.roomKey}`;
}
const DIRECT_MEDIA_EXT_RE =
  /\.(mp4|webm|m4v|mov|ogv|m3u8|mp3|m4a|aac|ogg|oga|wav|flac|opus)$/i;
function directMediaTypeFromUrl(e) {
  try {
    const raw = String(e || "").trim();
    // Google Drive proxy URL (relative) — always a streamed video.
    if (/^\/api\/drive\b/.test(raw)) return "video";
    const t = new URL(raw, window.location.href);
    if (!/^https?:$/.test(t.protocol)) return "";
    const a = t.pathname.toLowerCase();
    if (/\/api\/drive\b/.test(a)) return "video";
    if (!DIRECT_MEDIA_EXT_RE.test(a)) return "";
    return /\.(mp3|m4a|aac|ogg|oga|wav|flac|opus)$/i.test(a)
      ? "audio"
      : "video";
  } catch (e) {
    return "";
  }
}
function directMediaThumb() {
  try {
    return new URL("icon-192.png", window.location.href).href;
  } catch (e) {
    return "icon-192.png";
  }
}
/* Static blurred artwork background. No BotGuard, no proxy, no stream change:
   we only reuse the cover art already shown in the queue / MediaSession. */
function setMusicArtwork(e) {
  const t = String(e || directMediaThumb() || "");
  [dcMusicAmbientImg, dcMusicArtBlur, dcMusicPillArt].forEach((a) => {
    if (!a) return;
    try {
      if (a.getAttribute("src") !== t) a.src = t;
    } catch (e) {}
  });
}
function musicAmbientIsActive() {
  let e = !!music.playing;
  try {
    e = e || !!radioState.playing;
  } catch (e) {}
  try {
    if (currentCall || document.body.classList.contains("dc-incoming")) e = !1;
  } catch (e) {}
  return e;
}
function updateMusicAmbientUI() {
  const e = musicAmbientIsActive();
  try {
    dcMusicAmbient && dcMusicAmbient.classList.toggle("dc-ambient-on", e);
  } catch (e) {}
  let t = "",
    a = !0;
  try {
    t = String(currentMusicItem()?.title || "");
  } catch (e) {}
  if (!t)
    try {
      t = String(radioState.station?.name || "Music chal raha hai");
    } catch (e) {}
  if (!t) t = "Music chal raha hai";
  try {
    dcMusicPillTitle && (dcMusicPillTitle.innerText = t);
    dcMusicPillIcon &&
      (dcMusicPillIcon.className = e
        ? "fa-solid fa-pause text-xs"
        : "fa-solid fa-play text-xs");
  } catch (e) {}
  try {
    if (
      musicRoom &&
      musicRoom.style.display === "flex" &&
      !musicRoom.classList.contains("music-room-minimized")
    )
      a = !1;
  } catch (e) {}
  try {
    if (document.querySelector("#musicDirectFrame.dc-mini")) a = !1;
  } catch (e) {}
  try {
    dcMusicPill && dcMusicPill.classList.toggle("dc-pill-hidden", !e || !a);
  } catch (e) {}
}
function notifyNativeMusicMeta() {
  try {
    const t = window.DuoCallNative;
    if (!t || "function" != typeof t.setMusicMeta) return;
    let e = "";
    try {
      e = String(currentMusicItem()?.title || "");
    } catch (e) {}
    if (!e)
      try {
        e = String(radioState.station?.name || "DuoCall music");
      } catch (e) {}
    let a = String(currentMusicItem()?.channel || "DuoCall Listen Together");
    if (!currentMusicItem())
      try {
        radioState.station && (a = "DuoCall Radio");
      } catch (e) {}
    let i = "";
    try {
      i = String(currentMusicItem()?.thumb || directMediaThumb());
    } catch (e) {}
    t.setMusicMeta(e || "DuoCall music", a, i);
  } catch (e) {}
}
try {
  dcMusicPillBody &&
    dcMusicPillBody.addEventListener("click", (ev) => {
      try {
        ev.stopPropagation();
        if (!musicAmbientIsActive()) return;
        if (radioState.playing) return void radioToggle();
        toggleMusicPlayback();
      } catch (e) {}
    });
  dcMusicPill &&
    dcMusicPill.addEventListener("click", (e) => {
      if (e.target && e.target.closest && e.target.closest(".dc-pill-toggle")) return;
      try {
        openMusicRoom && openMusicRoom().catch(() => {});
      } catch (e) {}
    });
} catch (e) {}
function directMediaTitleFromUrl(e) {
  try {
    const t = new URL(String(e || "").trim());
    let a = t.pathname.split("/").filter(Boolean).pop() || t.hostname;
    try {
      a = decodeURIComponent(a);
    } catch (e) {}
    a = a
      .replace(/\.[a-z0-9]{2,5}$/i, "")
      .replace(/[+_]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return (a || "Direct media").slice(0, 140);
  } catch (e) {
    return "Direct media";
  }
}
function extractGoogleDriveUrls(e) {
  // Convert public Google Drive file links into our streaming proxy URL.
  // Supports /file/d/<ID>/view, /open?id=<ID>, /uc?id=<ID>, drive.google.com
  const t = [],
    s = String(e || "");
  const re = /https?:\/\/(?:drive|docs)\.google\.com\/[^\s"'<>]*?(?:file\/d\/|id=)([A-Za-z0-9_-]{10,})[^\s"'<>]*/gi;
  let m;
  for (; null !== (m = re.exec(s));) {
    const id = m[1];
    // Fake .mp4 extension so directMediaTypeFromUrl() classifies it as video.
    const url = `/api/drive?id=${encodeURIComponent(id)}&name=${encodeURIComponent(id)}.mp4`;
    if (!t.some((x) => x.url === url)) t.push({ url, mediaType: "video" });
  }
  return t;
}
function extractDirectMediaUrls(e) {
  const t = extractGoogleDriveUrls(e),
    a = /https?:\/\/[^\s"'<>]+/gi,
    i = String(e || "");
  let n;
  for (; null !== (n = a.exec(i));) {
    let e = n[0].replace(/&amp;/gi, "&").replace(/[)\].,;]+$/, "");
    const a = directMediaTypeFromUrl(e);
    a && !t.some((t) => t.url === e) && t.push({ url: e, mediaType: a });
  }
  return t;
}
function isDirectMusicItem(e) {
  return !!(e && "direct" === e.source && e.url && e.mediaType);
}
function musicItemKey(e) {
  return isDirectMusicItem(e) ? `direct:${e.id}` : e ? String(e.videoId || "") : "";
}
function normalizeMusicItem(e) {
  if (!e || "object" != typeof e) return null;
  const t = String(e.videoId || ""),
    a = String(e.url || "").trim().slice(0, 2000),
    i = directMediaTypeFromUrl(a),
    n =
      "direct" === e.source || (i && !/^[A-Za-z0-9_-]{11}$/.test(t))
        ? "direct"
        : "youtube";
  if ("direct" === n) {
    if (!i) return null;
    return {
      id: "string" == typeof e.id && e.id ? e.id.slice(0, 80) : makeCallId(),
      source: "direct",
      url: a,
      mediaType: i,
      title: String(e.title || directMediaTitleFromUrl(a)).slice(0, 140),
      thumb:
        "string" == typeof e.thumb && e.thumb
          ? e.thumb.slice(0, 300)
          : directMediaThumb(),
      addedByRole:
        "user1" === e.addedByRole || "user2" === e.addedByRole
          ? e.addedByRole
          : null,
      ts: Number(e.ts) || Date.now(),
    };
  }
  return /^[A-Za-z0-9_-]{11}$/.test(t)
    ? {
        id: "string" == typeof e.id && e.id ? e.id.slice(0, 80) : makeCallId(),
        source: "youtube",
        videoId: t,
        title: String(e.title || "YouTube video").slice(0, 140),
        thumb:
          "string" == typeof e.thumb && e.thumb
            ? e.thumb.slice(0, 300)
            : `https://img.youtube.com/vi/${t}/hqdefault.jpg`,
        addedByRole:
          "user1" === e.addedByRole || "user2" === e.addedByRole
            ? e.addedByRole
            : null,
        ts: Number(e.ts) || Date.now(),
      }
    : null;
}
function loadMusicState() {
  try {
    const e = JSON.parse(localStorage.getItem(musicStoreKey()) || "null");
    if (!e || "object" != typeof e) return;
    (Array.isArray(e.queue) &&
      (music.queue = e.queue
        .map(normalizeMusicItem)
        .filter(Boolean)
        .slice(0, 50)),
      (music.index = Number.isInteger(e.index)
        ? e.index
        : music.queue.length
          ? 0
          : -1),
      music.index >= music.queue.length &&
        (music.index = music.queue.length - 1),
      music.index < 0 && music.queue.length && (music.index = 0),
      (music.updatedAt = Number(e.updatedAt) || 0),
      (music.rev = Number(e.rev) || 0),
      (music.revBy = "string" == typeof e.revBy ? e.revBy : null),
      "number" == typeof e.volume &&
        (music.volume = Math.max(0, Math.min(100, e.volume))),
      "boolean" == typeof e.muted && (music.muted = e.muted),
      (music.volRev = Number(e.volRev) || 0),
      (music.volBy = "string" == typeof e.volBy ? e.volBy : null),
      (music.playing = !1),
      (music.baseTime = 0));
    try {
      music.userActivated =
        "1" === window.sessionStorage.getItem("duocall-music-activated");
    } catch (e) {
      music.userActivated = music.userActivated || !1;
    }
    ((music.currentLoadedId = null),
      (music.buffering = !1),
      (music.localAdActive = !1),
      (music.peerAdActive = !1),
      (music.adWait = !1),
      (music.adWaitAt = 0),
      (music.adWaitWasPlaying = !1),
      (music.adCandidateAt = 0),
      (music.adEndCandidateAt = 0),
      (music.adAt = 0),
      (music.peerAdAt = 0),
      (music.itemDuration = 0),
      (music.remoteContentDuration = 0),
      (music.peerProto = null),
      (music.peerSeenAt = 0),
      (music.lastSyncAt = 0),
      (music.lastDrift = 0),
      (music.lastDriftAt = 0),
      (music.lastResyncAt = 0),
      (music.resyncingUntil = 0),
      (music.errorRetries = null));
  } catch (e) {}
}
function saveMusicState() {
  try {
    localStorage.setItem(
      musicStoreKey(),
      JSON.stringify({
        queue: music.queue,
        index: music.index,
        updatedAt: music.updatedAt,
        rev: music.rev,
        revBy: music.revBy,
        volume: music.volume,
        muted: music.muted,
        volRev: music.volRev,
        volBy: music.volBy,
      }),
    );
  } catch (e) {}
}
function currentMusicItem() {
  return music.index >= 0 && music.index < music.queue.length
    ? music.queue[music.index]
    : null;
}
function musicAddedByLabel(e) {
  return e && e.addedByRole && e.addedByRole === config.myRole
    ? "You"
    : partnerName.innerText || "Friend";
}
function formatMusicTime(e) {
  const t = Math.max(0, Math.floor(Number(e) || 0));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
}
function escapeMusicAttr(e) {
  return escapeChatHtml(String(null == e ? "" : e));
}
function extractYouTubeIds(e) {
  const t = [],
    a = (e) => {
      /^[A-Za-z0-9_-]{11}$/.test(e) && !t.includes(e) && t.push(e);
    },
    i =
      /(?:youtube\.com\/(?:watch\?(?:[^#\s]*&)?v=|shorts\/|live\/|embed\/)|youtu\.be\/|youtube-nocookie\.com\/embed\/)([A-Za-z0-9_-]{11})/gi,
    n = String(e || "");
  let c;
  for (; null !== (c = i.exec(n));) a(c[1]);
  return (t.length || n.split(/[\s,]+/).forEach((e) => a(e.trim())), t);
}
async function fetchMusicMeta(e) {
  const t = {
    title: "YouTube video",
    thumb: `https://img.youtube.com/vi/${e}/hqdefault.jpg`,
  };
  try {
    const a = new AbortController(),
      i = setTimeout(() => a.abort(), 5e3),
      n = `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${e}`)}&format=json`,
      c = await fetch(n, { signal: a.signal });
    if ((clearTimeout(i), !c.ok)) return t;
    const o = await c.json();
    return {
      title: String(o.title || t.title).slice(0, 140),
      thumb: String(o.thumbnail_url || t.thumb).slice(0, 300),
    };
  } catch (e) {
    return t;
  }
}
function computedMusicTime() {
  return music.playing
    ? music.baseTime + (Date.now() - music.baseTs) / 1e3
    : music.baseTime;
}
function setupMusicMediaSessionHandlers() {
  try {
    if (musicMediaSessionHandlersSet) return;
    if (!("mediaSession" in navigator)) return;
    const e = navigator.mediaSession;
    if (!e || "function" != typeof e.setActionHandler) return;
    (e.setActionHandler("play", () => {
      try {
        radioState.station ? radioToggle() : toggleMusicPlayback();
      } catch (e) {}
    }),
      e.setActionHandler("pause", () => {
        try {
          radioState.station ? radioToggle() : toggleMusicPlayback();
        } catch (e) {}
      }),
      e.setActionHandler("previoustrack", () => {
        try {
          musicNext(!0);
        } catch (e) {}
      }),
      e.setActionHandler("nexttrack", () => {
        try {
          musicNext(!1);
        } catch (e) {}
      }),
      e.setActionHandler("seekto", (e) => {
        try {
          const t = e && "number" == typeof e.seekTime ? e.seekTime : 0;
          seekMusicTo(Math.max(0, t));
        } catch (e) {}
      }),
      e.setActionHandler("seekbackward", (e) => {
        try {
          const t = e && "number" == typeof e.seekTime ? e.seekTime : 10;
          seekMusicTo(Math.max(0, currentMusicTime() - t));
        } catch (e) {}
      }),
      e.setActionHandler("seekforward", (e) => {
        try {
          const t = e && "number" == typeof e.seekTime ? e.seekTime : 10;
          seekMusicTo(Math.max(0, currentMusicTime() + t));
        } catch (e) {}
      }),
      (musicMediaSessionHandlersSet = !0));
  } catch (e) {}
}
function updateMusicMediaSession(e) {
  try {
    if (currentCall) return;
    if (!("mediaSession" in navigator)) return;
    setupMusicMediaSessionHandlers();
    const t = currentMusicItem();
    if (!t) return;
    if (music.playing)
      try {
        requestMusicWakeLock();
      } catch (e) {}
    let a = 0,
      i = 0;
    try {
      a = currentMusicTime();
    } catch (e) {
      a = Math.max(0, Number(music.baseTime) || 0);
    }
    try {
      i = musicMediaDuration();
    } catch (e) {}
    i > 0 || (i = Number(music.itemDuration) || 0);
    const n = Date.now(),
      c = Math.floor(a);
    if (!e) {
      if (c === musicLastMediaSessionSec && n - musicLastMediaSessionAt < 2e3)
        return;
      if (
        n - musicLastMediaSessionAt < 700 &&
        c !== musicLastMediaSessionSec &&
        n - musicLastMediaSessionAt < 500
      )
        return;
    }
    if (
      ((musicLastMediaSessionAt = n),
      (musicLastMediaSessionSec = c),
      "undefined" != typeof MediaMetadata)
    )
      try {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: String(t.title || "DuoCall media"),
          artist: "DuoCall Listen Together",
          album: "Private DuoCall",
          artwork: [
            {
              src: String(t.thumb || directMediaThumb()),
              sizes: "512x512",
            },
          ],
        });
      } catch (e) {}
    try {
      navigator.mediaSession.playbackState = music.playing
        ? "playing"
        : "paused";
    } catch (e) {}
    try {
      i > 0 &&
        navigator.mediaSession.setPositionState &&
        navigator.mediaSession.setPositionState({
          duration: i,
          position: Math.min(Math.max(0, a), i),
          playbackRate: 1,
        });
    } catch (e) {}
  } catch (e) {}
}
function scheduleMusicSearch() {
  try {
    (musicSearchTimer && clearTimeout(musicSearchTimer),
      (musicSearchTimer = setTimeout(() => {
        try {
          searchYouTube(musicSearchInput ? musicSearchInput.value : "").catch(
            () => {},
          );
        } catch (e) {}
      }, 350)));
  } catch (e) {}
}
function renderMusicSearchResults(e) {
  try {
    if (!musicSearchResults) return;
    if (!e || !e.length)
      return (
        (musicSearchResults.innerHTML =
          '<p class="px-4 py-3 text-xs text-gray-500">Koi result nahi mila — kuch aur likhke try karo</p>'),
        musicSearchResults.classList.remove("hidden"),
        void (musicSearchResults.style.display = "block")
      );
    ((musicSearchResults.innerHTML = e
      .slice(0, 12)
      .map((e) => {
        const t = escapeMusicAttr(e.videoId),
          a = escapeChatHtml(e.title || "YouTube video"),
          i = escapeMusicAttr(e.thumb || ""),
          n = e.channel ? escapeChatHtml(e.channel) : "YouTube";
        return (
          '<div class="music-search-card flex items-center gap-3 px-3 py-3 hover:bg-zinc-800/50 active:bg-zinc-800/70 cursor-pointer transition" data-video-id="' +
          t +
          '" data-title="' +
          escapeMusicAttr(e.title || "YouTube video") +
          '" data-thumb="' +
          i +
          '"><div class="relative w-28 shrink-0"><img src="' +
          i +
          '" alt="" loading="lazy" class="w-28 h-16 rounded-xl object-cover bg-zinc-800"><span class="absolute inset-0 flex items-center justify-center"><span class="w-9 h-9 rounded-full bg-black/70 border border-white/20 flex items-center justify-center text-white"><i class="fa-solid fa-play text-xs ml-0.5"></i></span></span></div><span class="min-w-0 flex-1"><span class="block text-[13px] font-medium leading-tight text-gray-100" style="display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden">' +
          a +
          '</span><span class="block text-[11px] text-gray-500 truncate mt-1">' +
          n +
          ' • YouTube</span></span><button type="button" class="music-search-add shrink-0 px-2.5 py-1.5 rounded-full bg-zinc-800 hover:bg-zinc-700 active:scale-95 text-emerald-400 text-[11px] font-semibold border border-zinc-700 transition" data-video-id="' +
          t +
          '" data-title="' +
          escapeMusicAttr(e.title || "YouTube video") +
          '" data-thumb="' +
          i +
          '">+ Queue</button></div>'
        );
      })
      .join("")),
      musicSearchResults.classList.remove("hidden"),
      (musicSearchResults.style.display = "block"));
  } catch (e) {}
}
async function addMusicVideoAndPlay(e, t, a) {
  try {
    const i = String(e || "");
    if (!/^[A-Za-z0-9_-]{11}$/.test(i)) return;
    const n = music.queue.findIndex((e) => e.videoId === i);
    if (n >= 0)
      return void loadMusicIndex(n, {
        autoplay: !0,
        localGesture: !0,
        broadcast: !0,
      });
    await addMusicVideoById(i, t, a);
    const c = music.queue.findIndex((e) => e.videoId === i);
    c >= 0 &&
      loadMusicIndex(c, { autoplay: !0, localGesture: !0, broadcast: !0 });
  } catch (e) {}
}
async function searchYouTube(e) {
  const t = String(e || "").trim();
  if (!musicSearchResults) return [];
  if (!t) {
    try {
      ((musicSearchResults.innerHTML = ""),
        musicSearchResults.classList.add("hidden"),
        (musicSearchResults.style.display = "none"));
    } catch (e) {}
    return [];
  }
  musicSearchLoading = !0;
  try {
    (musicSearchResults.classList.remove("hidden"),
      (musicSearchResults.style.display = "block"),
      (musicSearchResults.innerHTML =
        '<p class="px-4 py-3 text-xs text-gray-400">Searching...</p>'));
  } catch (e) {}
  let a = [];
  try {
    const e = new AbortController(),
      i = setTimeout(() => {
        try {
          e.abort();
        } catch (e) {}
      }, 9e3);
    let n = null;
    try {
      n = await fetch(
        "/api/search?q=" +
          encodeURIComponent(t) +
          (musicSearchNoCache ? "&r=" + musicSearchNoCache : ""),
        { signal: e.signal },
      );
    } catch (e) {
      n = null;
    }
    try {
      clearTimeout(i);
    } catch (e) {}
    if (n && n.ok)
      try {
        const e = await n.json();
        e &&
          Array.isArray(e.items) &&
          (a = e.items
            .map((e) => {
              try {
                const t = e && e.videoId ? String(e.videoId) : "";
                if (!/^[A-Za-z0-9_-]{11}$/.test(t)) return null;
                const a = String(e.title || "YouTube video").slice(0, 140);
                let i = String(e.thumb || "");
                return (
                  i ||
                    (i = "https://img.youtube.com/vi/" + t + "/hqdefault.jpg"),
                  {
                    videoId: t,
                    title: a,
                    thumb: i,
                    channel: String(e.channel || ""),
                  }
                );
              } catch (e) {
                return null;
              }
            })
            .filter(Boolean));
      } catch (e) {}
  } catch (e) {}
  if (!a.length) {
    const e = [
      "https://pipedapi.reallyaweso.me/search?q=",
      "https://pipedapi.kavin.rocks/search?q=",
    ];
    for (const i of e) {
      try {
        const e = new AbortController(),
          n = setTimeout(() => {
            try {
              e.abort();
            } catch (e) {}
          }, 7e3);
        let c = null;
        try {
          c = await fetch(i + encodeURIComponent(t) + "&filter=videos", {
            signal: e.signal,
          });
        } catch (e) {
          c = null;
        }
        try {
          clearTimeout(n);
        } catch (e) {}
        if (c && c.ok)
          try {
            const e = await c.json();
            if (
              e &&
              Array.isArray(e.items) &&
              ((a = e.items
                .map((e) => {
                  try {
                    const t = String(e && e.url ? e.url : "");
                    let a = "";
                    try {
                      a =
                        new URL(t, "https://www.youtube.com").searchParams.get(
                          "v",
                        ) || "";
                    } catch (e) {}
                    if (!/^[A-Za-z0-9_-]{11}$/.test(a)) {
                      const e = t.match(/([A-Za-z0-9_-]{11})/);
                      a = e ? e[1] : "";
                    }
                    if (!/^[A-Za-z0-9_-]{11}$/.test(a)) return null;
                    const i = String(e.title || "YouTube video").slice(0, 140);
                    let n = String(e.thumbnail ? e.thumbnail : "");
                    return (
                      n ||
                        (n =
                          "https://img.youtube.com/vi/" + a + "/hqdefault.jpg"),
                      {
                        videoId: a,
                        title: i,
                        thumb: n,
                        channel: String(e.uploaderName || ""),
                      }
                    );
                  } catch (e) {
                    return null;
                  }
                })
                .filter(Boolean)),
              a.length)
            )
              break;
          } catch (e) {}
      } catch (e) {}
      if (a.length) break;
    }
  }
  musicSearchLoading = !1;
  try {
    a.length ? renderMusicSearchResults(a) : renderMusicSearchResults([]);
  } catch (e) {}
  return a;
}
/* ── Direct file / Google Drive audio-video ──
 * Aap koi bhi direct MP3/MP4 link ya Google Drive file ID paste kar sakte hain.
 * YouTube par depend nahi karta — ExoPlayer/MediaPlayer directly stream karega,
 * isliye screen-off aur lock-screen controls kaam karenge. */
function driveIdToDownloadUrl(input) {
  const s = String(input || "").trim();
  if (!s) return "";
  // Already a direct URL
  if (/^https?:\/\//i.test(s)) return s;
  // Extract file ID from common Drive share links
  const m = s.match(/\/file\/d\/([a-zA-Z0-9_-]+)/) || s.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  const id = m ? m[1] : s;
  if (/^[a-zA-Z0-9_-]{20,}$/.test(id)) {
    return "https://drive.usercontent.google.com/download?id=" + id + "&export=download&confirm=t";
  }
  return s;
}
function addDirectFile(url, title, thumb) {
  try {
    const finalUrl = driveIdToDownloadUrl(url);
    if (!finalUrl) return void showToast("Koi valid link nahi diya");
    const item = normalizeMusicItem({
      id: "direct_" + Date.now(),
      url: finalUrl,
      title: String(title || "Direct file").slice(0, 140),
      thumb: String(thumb || ""),
      addedByRole: config.myRole,
      ts: Date.now(),
    });
    if (!item) return void showToast("Direct file add nahi ho paya");
    if (music.queue.some((e) => e.url === item.url))
      return void showToast("Ye file already queue me hai");
    if (music.queue.length >= 50) return void showToast("Queue full hai");
    const n = 0 === music.queue.length;
    setMusicActivated();
    hideMusicTapPrompt();
    music.queue.push(item);
    sendMusic({ type: "music-add", item: item, updatedAt: Date.now() });
    music.updatedAt = Date.now();
    music.index < 0 && (music.index = 0);
    saveMusicState();
    renderMusicQueue();
    updateMusicNowPlaying();
    updateMusicPlayUI();
    updateMusicSyncStatus();
    showToast("Direct file queue me add ho gaya");
    // Tell native service to play this direct URL (skips YouTube resolver entirely)
    try {
      const nt = window.DuoCallNative;
      if (nt && "function" == typeof nt.startDirectAudio)
        nt.startDirectAudio(finalUrl);
    } catch (e) {}
    n && loadMusicIndex(0, { autoplay: !0, localGesture: !0, broadcast: !0 });
  } catch (e) {}
}

async function addMusicVideoById(e, t, a) {
  try {
    const i = String(e || "");
    if (!/^[A-Za-z0-9_-]{11}$/.test(i))
      return void showToast("YouTube link samajh nahi aaya");
    if (music.queue.some((e) => e.videoId === i))
      return void showToast("Ye song already queue me hai");
    if (music.queue.length >= 50) return void showToast("Queue full hai");
    const n = 0 === music.queue.length;
    let c = String(t || "").trim(),
      o = String(a || "").trim();
    if (!c || !o)
      try {
        const e = await fetchMusicMeta(i);
        (c || (c = e && e.title ? String(e.title) : "YouTube video"),
          o ||
            (o =
              e && e.thumb
                ? String(e.thumb)
                : "https://img.youtube.com/vi/" + i + "/hqdefault.jpg"));
      } catch (e) {}
    (c || (c = "YouTube video"),
      o || (o = "https://img.youtube.com/vi/" + i + "/hqdefault.jpg"));
    const r = normalizeMusicItem({
      id: makeCallId(),
      videoId: i,
      title: c,
      thumb: o,
      addedByRole: config.myRole,
      ts: Date.now(),
    });
    if (!r) return;
    (setMusicActivated(),
      hideMusicTapPrompt(),
      music.queue.push(r),
      sendMusic({ type: "music-add", item: r, updatedAt: Date.now() }),
      (music.updatedAt = Date.now()),
      music.index < 0 && (music.index = 0),
      saveMusicState(),
      renderMusicQueue(),
      updateMusicNowPlaying(),
      updateMusicPlayUI(),
      updateMusicSyncStatus(),
      showToast("Song queue me add ho gaya"),
      n &&
        loadMusicIndex(0, { autoplay: !0, localGesture: !0, broadcast: !0 }));
  } catch (e) {}
}
async function addMusicVideo(e, t, a) {
  try {
    await addMusicVideoById(e, t, a);
  } catch (e) {}
}
function parseMusicLrc(e) {
  const t = [];
  try {
    (String(e || "")
      .split("\n")
      .forEach((e) => {
        try {
          const a = String(e || "").trim();
          if (!a) return;
          const i = /\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g,
            n = [];
          let c;
          for (; null !== (c = i.exec(a));) {
            const e = Number(c[1]) || 0,
              t = Number(c[2]) || 0,
              a = c[3] ? Number(c[3]) / Math.pow(10, String(c[3]).length) : 0;
            n.push(60 * e + t + a);
          }
          if (!n.length) return;
          const o = a.replace(/\[\d{1,2}:\d{2}(?:[.:]\d{1,3})?\]/g, "").trim();
          if (!o) return;
          n.forEach((e) => {
            t.push({ time: Math.max(0, e), text: o });
          });
        } catch (e) {}
      }),
      t.sort((e, t) => e.time - t.time));
  } catch (e) {}
  return t;
}
function renderMusicLyrics() {
  try {
    if (!musicLyrics) return;
    if (musicLyricsLines && musicLyricsLines.length)
      return void (musicLyrics.innerHTML = musicLyricsLines
        .map((e, t) => {
          const a = t === musicLyricsActiveIdx;
          return (
            '<div class="music-lyrics-line' +
            (a ? " active" : "") +
            '" data-index="' +
            t +
            '" style="color:' +
            (a ? "#34d399" : "") +
            ";font-weight:" +
            (a ? "600" : "400") +
            ';">' +
            escapeChatHtml(e.text) +
            "</div>"
          );
        })
        .join(""));
    if (musicLyricsPlainLines && musicLyricsPlainLines.length)
      return void (musicLyrics.innerHTML = musicLyricsPlainLines
        .map(
          (e) =>
            '<div class="text-xs leading-5 text-gray-300">' +
            escapeChatHtml(e || "") +
            "</div>",
        )
        .join(""));
    if (musicLyricsLoadingFor)
      return void (musicLyrics.innerHTML =
        '<p class="text-xs text-gray-500">Lyrics load ho rahe hain...</p>');
    musicLyrics.innerHTML =
      '<p class="text-xs text-gray-500">Lyrics nahi mile</p>';
  } catch (e) {}
}
function updateMusicLyricsHighlight(e) {
  try {
    if (!musicLyrics) return;
    if (!musicLyricsOpen) return;
    if (!musicLyricsLines || !musicLyricsLines.length) return;
    const t = Math.max(0, Number(e) || 0);
    let a = -1;
    for (
      let e = 0;
      e < musicLyricsLines.length && musicLyricsLines[e].time <= t;
      e++
    )
      a = e;
    if (a === musicLyricsActiveIdx) return;
    musicLyricsActiveIdx = a;
    const i = musicLyrics.querySelectorAll
      ? musicLyrics.querySelectorAll(".music-lyrics-line")
      : [];
    if (i && i.length)
      for (let e = 0; e < i.length; e++) {
        const t = i[e],
          n = e === a;
        try {
          (t.classList.toggle("active", n),
            (t.style.color = n ? "#34d399" : "#9ca3af"),
            (t.style.fontWeight = n ? "600" : "400"),
            n && t.scrollIntoView && t.scrollIntoView({ block: "nearest" }));
        } catch (e) {}
      }
  } catch (e) {}
}
async function fetchMusicLyrics(e) {
  try {
    const t = String(e || "").trim();
    if (!t) return null;
    try {
      const a = new AbortController(),
        i = setTimeout(() => {
          try {
            a.abort();
          } catch (n) {}
        }, 8e3);
      let e = null;
      try {
        e = await fetch(
          "https://lrclib.net/api/search?q=" + encodeURIComponent(t),
          { signal: a.signal },
        );
      } catch (n) {
        e = null;
      }
      try {
        clearTimeout(i);
      } catch (n) {}
      if (e && e.ok) {
        const t = await e.json();
        let a = null;
        if (
          (Array.isArray(t)
            ? (a = t[0] || null)
            : t && "object" == typeof t && (a = t),
          a && (a.syncedLyrics || a.plainLyrics))
        )
          return {
            synced: String(a.syncedLyrics || ""),
            plain: String(a.plainLyrics || ""),
          };
      }
    } catch (e) {}
    try {
      let e = "",
        a = t;
      const i = t.match(/^(.*?)\s*[-|]\s*(.+)$/);
      i ? ((e = i[1].trim()), (a = i[2].trim())) : ((e = "Unknown"), (a = t));
      const r = new AbortController(),
        c = setTimeout(() => {
          try {
            r.abort();
          } catch (n) {}
        }, 8e3);
      let n = null;
      try {
        n = await fetch(
          "https://api.lyrics.ovh/v1/" +
            encodeURIComponent(e) +
            "/" +
            encodeURIComponent(a),
          { signal: r.signal },
        );
      } catch (e) {
        n = null;
      }
      try {
        clearTimeout(c);
      } catch (e) {}
      if (n && n.ok) {
        const e = await n.json();
        if (e && e.lyrics) return { synced: "", plain: String(e.lyrics) };
      }
    } catch (e) {}
    return null;
  } catch (e) {
    return null;
  }
}
async function loadMusicLyricsForCurrentItem() {
  try {
    const e = currentMusicItem();
    if (!e || !musicLyrics || isDirectMusicItem(e)) return;
    if (musicLyricsLoadingFor === e.videoId) return;
    if (
      musicLyricsVideoId === e.videoId &&
      (musicLyricsLines.length || musicLyricsPlainLines)
    )
      return void renderMusicLyrics();
    musicLyricsLoadingFor = e.videoId;
    try {
      musicLyrics.innerHTML =
        '<p class="text-xs text-gray-500">Lyrics load ho rahe hain...</p>';
    } catch (e) {}
    const t = await fetchMusicLyrics(e.title);
    musicLyricsLoadingFor === e.videoId && (musicLyricsLoadingFor = null);
    const a = currentMusicItem();
    if (!a || a.videoId !== e.videoId) return;
    if (((musicLyricsVideoId = e.videoId), (musicLyricsActiveIdx = -2), t)) {
      const e = t.synced ? parseMusicLrc(t.synced) : [];
      e.length
        ? ((musicLyricsLines = e), (musicLyricsPlainLines = null))
        : t.plain
          ? ((musicLyricsLines = []),
            (musicLyricsPlainLines = String(t.plain)
              .split("\n")
              .map((e) => e.trimEnd())
              .filter((e, t, a) => t < 200)))
          : t.synced
            ? ((musicLyricsLines = []),
              (musicLyricsPlainLines = String(t.synced)
                .split("\n")
                .filter(Boolean)
                .slice(0, 200)))
            : ((musicLyricsLines = []), (musicLyricsPlainLines = null));
    } else ((musicLyricsLines = []), (musicLyricsPlainLines = null));
    renderMusicLyrics();
  } catch (e) {}
}
function setMusicLyricsOpen(e) {
  try {
    if (((musicLyricsOpen = !!e), !musicLyrics || !musicLyricsBtn)) return;
    musicLyricsOpen
      ? (musicLyrics.classList.remove("hidden"),
        (musicLyrics.style.display = "block"),
        (musicLyricsBtn.innerHTML =
          '<i class="fa-solid fa-microphone-lines mr-1"></i> Lyrics chhupao'),
        loadMusicLyricsForCurrentItem().catch(() => {}))
      : (musicLyrics.classList.add("hidden"),
        (musicLyrics.style.display = "none"),
        (musicLyricsBtn.innerHTML =
          '<i class="fa-solid fa-microphone-lines mr-1"></i> Lyrics dikhao'));
  } catch (e) {}
}
function resetMusicLyricsForVideo(e) {
  try {
    if (
      ((musicLyricsVideoId = null),
      (musicLyricsLoadingFor = null),
      (musicLyricsLines = []),
      (musicLyricsPlainLines = null),
      (musicLyricsActiveIdx = -2),
      musicLyrics &&
        (musicLyrics.innerHTML =
          '<p class="text-xs text-gray-500">Lyrics load ho rahe hain...</p>'),
      musicLyricsOpen)
    )
      try {
        const t = currentMusicItem();
        t && t.videoId === e && loadMusicLyricsForCurrentItem().catch(() => {});
      } catch (e) {}
  } catch (e) {}
}
function currentSponsorSegment(e, t) {
  try {
    const a = musicSponsorCache.get(e) || [],
      i = Math.max(0, Number(t) || 0);
    for (let e = 0; e < a.length; e++)
      if (i >= a[e].start && i < a[e].end) return a[e];
    return null;
  } catch (e) {
    return null;
  }
}
async function fetchMusicSponsorSegments(e) {
  try {
    const t = String(e || "");
    if (!/^[A-Za-z0-9_-]{11}$/.test(t)) return [];
    if (musicSponsorCache.has(t)) return musicSponsorCache.get(t);
    if (musicSponsorFetching.has(t)) return [];
    musicSponsorFetching.add(t);
    let a = [];
    try {
      const e =
          "https://sponsor.ajay.app/api/skipSegments?videoID=" +
          encodeURIComponent(t) +
          "&category=" +
          encodeURIComponent(
            JSON.stringify(["sponsor", "intro", "outro", "interaction"]),
          ),
        i = await fetch(e);
      if (i && i.ok) {
        const e = await i.json();
        Array.isArray(e) &&
          (a = e
            .map((e) => {
              try {
                const t = e && e.segment;
                if (!Array.isArray(t) || t.length < 2) return null;
                const a = Number(t[0]),
                  i = Number(t[1]);
                return !Number.isFinite(a) || !Number.isFinite(i) || i <= a
                  ? null
                  : { start: a, end: i, category: String(e.category || "") };
              } catch (e) {
                return null;
              }
            })
            .filter(Boolean));
      }
    } catch (e) {}
    (musicSponsorCache.set(t, a), musicSponsorFetching.delete(t));
    try {
      const e = currentMusicItem(),
        i = e && e.videoId === t;
      i && a.length && musicSponsorNote
        ? (musicSponsorNote.classList.remove("hidden"),
          (musicSponsorNote.style.display = "block"))
        : i &&
          !a.length &&
          musicSponsorNote &&
          (musicSponsorNote.classList.add("hidden"),
          (musicSponsorNote.style.display = "none"));
    } catch (e) {}
    return a;
  } catch (e) {
    return [];
  }
}
function updateMusicSkipButton(e) {
  try {
    if (!musicSkipBtn) return;
    const t = currentMusicItem();
    if (!t || isDirectMusicItem(t))
      return (
        musicSkipBtn.classList.add("hidden"),
        void (musicSkipBtn.style.display = "none")
      );
    const a = musicSponsorCache.get(t.videoId);
    if (void 0 === a)
      return (
        fetchMusicSponsorSegments(t.videoId).catch(() => {}),
        musicSkipBtn.classList.add("hidden"),
        void (musicSkipBtn.style.display = "none")
      );
    if (!a || !a.length)
      return (
        musicSkipBtn.classList.add("hidden"),
        void (musicSkipBtn.style.display = "none")
      );
    currentSponsorSegment(t.videoId, e)
      ? (musicSkipBtn.classList.remove("hidden"),
        (musicSkipBtn.style.display = "block"))
      : (musicSkipBtn.classList.add("hidden"),
        (musicSkipBtn.style.display = "none"));
    try {
      musicSponsorNote &&
        (musicSponsorNote.classList.remove("hidden"),
        (musicSponsorNote.style.display = "block"));
    } catch (e) {}
  } catch (e) {}
}
function currentMusicTime() {
  const e = currentMusicItem();
  if (isDirectMusicItem(e) && music.directEl)
    try {
      const t = Number(music.directEl.currentTime);
      if (isFinite(t)) return Math.max(0, t);
    } catch (e) {}
  if (music.playerReady && music.player)
    try {
      const e = music.player.getCurrentTime();
      if ("number" == typeof e && !isNaN(e)) return Math.max(0, e);
    } catch (e) {}
  return Math.max(0, computedMusicTime());
}
function musicRoomActive() {
  return (
    "flex" === musicRoom.style.display &&
    !musicRoom.classList.contains("music-room-minimized")
  );
}
function updateMusicBadges() {
  const e = !!music.playing;
  if (
    (musicTopBadge && musicTopBadge.classList.toggle("hidden", !e),
    musicCallBadge && musicCallBadge.classList.toggle("hidden", !e),
    musicTopBtn)
  ) {
    const t = currentMusicItem();
    ((musicTopBtn.title = e && t ? `Listening: ${t.title}` : "Listen Together"),
      musicTopBtn.classList.toggle("text-emerald-300", e));
  }
}
function updateMusicMuteUI() {
  if (musicMuteIcon) {
    const e = music.muted || 0 === music.volume;
    musicMuteIcon.className = e
      ? "fa-solid fa-volume-xmark text-xs text-red-400"
      : music.volume < 45
        ? "fa-solid fa-volume-low text-xs"
        : "fa-solid fa-volume-high text-xs";
  }
  musicVolume && (musicVolume.value = String(music.volume));
}
function updateMusicPlayUI() {
  musicPlayIcon &&
    (musicPlayIcon.className = music.playing
      ? "fa-solid fa-pause text-xl"
      : "fa-solid fa-play text-xl");
  const e = music.queue.length > 0;
  ([musicPlayBtn, musicPrevBtn, musicNextBtn, musicSeek].forEach((t) => {
    t && (t.disabled = !e);
  }),
    updateMusicBadges(),
    updateMusicMuteUI());
}
function updateMusicSyncStatus() {
  let e = "Queue khaali hai",
    t = "text-gray-400",
    a = "";
  if (music.queue.length > 0) {
    const i = !!openChatConn(),
      n =
        null !== music.peerProto &&
        Number(music.peerProto) < 2 &&
        Date.now() - music.peerSeenAt < 2e4;
    i
      ? n
        ? ((e = "Friend ka app purana hai — update karo"),
          (t = "text-amber-300"),
          (a = "Purana app ad-wait, auto-skip aur resync support nahi karta."))
        : music.adWait
          ? ((e = "Ad — dono wait kar rahe hain"),
            (t = "text-amber-300"),
            (a = music.localAdActive
              ? "Aapki side ad chal raha hai."
              : "Friend ki side ad chal raha hai."))
          : music.resyncingUntil > Date.now()
            ? ((e = "Syncing..."), (t = "text-emerald-300"))
            : music.buffering
              ? ((e = "Buffering..."), (t = "text-amber-300"))
              : music.playing && music.mutedBlocked
                ? ((e = "● Playing • muted — Sound on karo"),
                  (t = "text-amber-300"),
                  (a = "Screen par Sound on karo button dabao."))
                : music.playing
                  ? ((e = "● Synced • playing"),
                    (t = "text-emerald-400"),
                    (a =
                      music.revBy === musicClientId
                        ? "Aap playback owner ho."
                        : "Friend playback owner hai."))
                  : ((e = "● Synced • paused"), (t = "text-emerald-400"))
      : ((e = "Friend offline — local playback"), (t = "text-amber-400"));
  }
  musicSyncStatus &&
    ((musicSyncStatus.innerText = e),
    (musicSyncStatus.className = `text-[11px] truncate ${t}`),
    (musicSyncStatus.title = a || e));
}
function renderMusicQueue() {
  musicQueueList &&
    (musicQueueCount && (musicQueueCount.innerText = `(${music.queue.length})`),
    music.queue.length
      ? (musicQueueList.innerHTML = music.queue
          .map((e, t) => {
            const a = t === music.index;
            return `<div class="flex items-center gap-2 px-2 py-1.5 ${a ? "bg-emerald-500/10" : ""}">\n          <button type="button" class="music-queue-play flex-1 min-w-0 flex items-center gap-2.5 text-left px-1 py-1 rounded-lg active:bg-zinc-800/60" data-index="${t}">\n            <img src="${escapeMusicAttr(e.thumb)}" alt="" loading="lazy" class="w-10 h-10 rounded-lg object-cover bg-zinc-800 shrink-0">\n            <span class="min-w-0 flex-1">\n              <span class="block text-xs font-medium truncate ${a ? "text-emerald-300" : "text-gray-200"}">${a ? '<i class="fa-solid fa-volume-high mr-1"></i>' : ""}${escapeChatHtml(e.title)}</span>\n              <span class="block text-[10px] text-gray-500 truncate">${escapeChatHtml(musicAddedByLabel(e))}</span>\n            </span>\n          </button>\n          <button type="button" class="music-queue-remove w-8 h-8 shrink-0 rounded-full hover:bg-zinc-800 text-gray-500 hover:text-red-400 active:scale-90 flex items-center justify-center transition" data-id="${escapeMusicAttr(e.id)}" title="Remove">\n            <i class="fa-solid fa-xmark text-xs"></i>\n          </button>\n        </div>`;
          })
          .join(""))
      : (musicQueueList.innerHTML =
          '<p class="text-center text-xs text-gray-500 py-6">Queue khaali hai</p>'));
}
function updateMusicNowPlaying() {
  const e = currentMusicItem();
  if (!e)
    return (
      (musicNowTitle.innerText = "Koi song nahi"),
      (musicNowMeta.innerText = "YouTube ya direct video/audio link paste karo"),
      void musicPlayerPlaceholder.classList.remove("hidden")
    );
  musicNowTitle.innerText = e.title;
  try {
    setMusicArtwork(e.thumb);
  } catch (e) {}
  const t =
    music.queue.length > 1 ? ` • ${music.index + 1}/${music.queue.length}` : "";
  ((musicNowMeta.innerText = `${musicAddedByLabel(e)} ne add kiya${t}`),
    musicPlayerPlaceholder.classList.add("hidden"));
  syncNativeMusicQueue();
}
function updateMusicProgress(e, t) {
  if (!music.playerReady && !isDirectMusicItem(currentMusicItem())) return;
  const a = Math.max(0, Number(t) || 0),
    i = Math.max(0, Number(e) || 0);
  if (
    (musicTimeTotal && (musicTimeTotal.innerText = formatMusicTime(a)),
    !music.seekDragging)
  ) {
    (musicTimeNow && (musicTimeNow.innerText = formatMusicTime(i)),
      musicSeek &&
        a > 0 &&
        ((musicSeek.max = String(a)),
        (musicSeek.value = String(Math.min(i, a)))));
    try {
      updateMusicLyricsHighlight(i);
    } catch (e) {}
    try {
      updateMusicSkipButton(i);
    } catch (e) {}
    try {
      updateMusicMediaSession();
    } catch (e) {}
  }
}
function setMusicActivated() {
  music.userActivated = !0;
  try {
    window.sessionStorage.setItem("duocall-music-activated", "1");
  } catch (e) {}
}
function isMusicActivated() {
  if (music.userActivated) return !0;
  try {
    if ("1" === window.sessionStorage.getItem("duocall-music-activated"))
      return ((music.userActivated = !0), !0);
  } catch (e) {}
  return !1;
}
function showMusicUnmuteBubble() {
  musicUnmuteBubble && musicUnmuteBubble.classList.remove("hidden");
}
function hideMusicUnmuteBubble() {
  musicUnmuteBubble && musicUnmuteBubble.classList.add("hidden");
}
function tryUnmuteMusicPlayer() {
  const t = currentMusicItem();
  if (isDirectMusicItem(t) && music.directEl) {
    try {
      ((music.directEl.muted = !!music.muted),
        (music.directEl.volume = music.muted
          ? 0
          : Math.max(0, Math.min(1, music.volume / 100))));
    } catch (e) {}
    ((music.mutedBlocked = !1), hideMusicUnmuteBubble());
    return;
  }
  if (!music.playerReady || !music.player) return;
  // Rave-style: when ExoPlayer is already outputting audio, keep the YouTube
  // iframe muted. Two simultaneous streams fight over audio focus, and the
  // iframe pauses on screen-off — which used to cut the native audio too.
  try {
    const nt = window.DuoCallNative;
    if (nt && "function" == typeof nt.isNativeAudioPlaying && nt.isNativeAudioPlaying()) {
      "function" == typeof music.player.mute && music.player.mute();
      music.mutedBlocked = !1;
      hideMusicUnmuteBubble();
      return;
    }
  } catch (e) {}
  let e = !1;
  try {
    ("function" == typeof music.player.unMute && music.player.unMute(),
      "function" == typeof music.player.setVolume &&
        music.player.setVolume(music.muted ? 0 : music.volume),
      (e =
        "function" != typeof music.player.isMuted || !music.player.isMuted()),
      music.muted && (e = !0));
  } catch (t) {
    e = !1;
  }
  e
    ? ((music.mutedBlocked = !1), hideMusicUnmuteBubble())
    : ((music.mutedBlocked = !0), showMusicUnmuteBubble());
}
function unlockMusicAutoplay() {
  if (!music.autoplayUnlocked) {
    ((music.autoplayUnlocked = !0), setMusicActivated(), hideMusicTapPrompt());
    try {
      const e = document.createElement("iframe");
      ((e.src = "https://www.youtube.com/embed/dQw4w9WgXcQ?autoplay=1&mute=1"),
        (e.style.cssText =
          "position:absolute;width:1px;height:1px;opacity:0;pointer-events:none;left:-9999px;top:-9999px;border:0;"),
        e.setAttribute("aria-hidden", "true"),
        (e.allow = "autoplay; muted"),
        (e.allowFullscreen = !0),
        (document.body || document.documentElement).appendChild(e),
        setTimeout(() => {
          try {
            e.remove();
          } catch (e) {}
        }, 4e3));
    } catch (e) {}
    try {
      tryUnmuteMusicPlayer();
    } catch (e) {}
  }
}
function showMusicTapPrompt() {
  try {
    unlockMusicAutoplay();
  } catch (e) {}
  try {
    tryUnmuteMusicPlayer();
  } catch (e) {}
  music.mutedBlocked && showMusicUnmuteBubble();
}
function hideMusicTapPrompt() {
  (musicTapOverlay &&
    (musicTapOverlay.classList.add("hidden"),
    musicTapOverlay.classList.remove("flex")),
    hideMusicUnmuteBubble());
}
function ensureYouTubeApi() {
  return window.YT && window.YT.Player
    ? Promise.resolve()
    : ytApiPromise ||
        ((ytApiPromise = new Promise((e, t) => {
          const a = window.onYouTubeIframeAPIReady;
          window.onYouTubeIframeAPIReady = () => {
            if ("function" == typeof a)
              try {
                a();
              } catch (e) {}
            e();
          };
          const i = document.createElement("script");
          ((i.src = "https://www.youtube.com/iframe_api"),
            (i.async = !0),
            (i.onerror = () => {
              ((ytApiPromise = null), t(new Error("YouTube API load failed")));
            }),
            document.head.appendChild(i),
            setTimeout(() => {
              window.YT && window.YT.Player
                ? e()
                : ((ytApiPromise = null), t(new Error("YouTube API timeout")));
            }, 9e3));
        })),
        ytApiPromise);
}
function ensureDirectMediaElement() {
  if (music.directEl) return music.directEl;
  const e = musicDirectVideo;
  if (!e) return null;
  music.directEl = e;
  e.addEventListener("loadedmetadata", () => {
    music.directReady = !0;
    music.itemDuration = Number(e.duration) || 0;
    const t = Number(e.dataset.pendingStart || 0);
    if (t > 0)
      try {
        e.currentTime = Math.min(t, Math.max(0, (Number(e.duration) || t) - 0.1));
      } catch (e) {}
    delete e.dataset.pendingStart;
    music.playing && e.paused && playDirectMedia();
    updateMusicProgress(e.currentTime || 0, e.duration || 0);
    try {
      updateMusicMediaSession(!0);
    } catch (e) {}
  });
  e.addEventListener("durationchange", () => {
    const t = Number(e.duration) || 0;
    t > 0 && (music.itemDuration = t);
  });
  e.addEventListener("play", () => {
    ((music.directReady = !0),
      (music.playing = !0),
      (music.bgIntent = !0),
      (music.baseTime = Number(e.currentTime) || 0),
      (music.baseTs = Date.now()),
      (music.buffering = !1),
      hideMusicTapPrompt(),
      requestMusicWakeLock(),
      notifyNativeMusicState(!0),
      updateMusicPlayUI(),
      updateMusicSyncStatus(),
      saveMusicState());
    try {
      updateMusicMediaSession(!0);
    } catch (e) {}
  });
  e.addEventListener("pause", () => {
    if (e._dcSuppressPause || e.ended) return;
    if (dcMusicBackgrounded() && music.bgIntent) {
      music.bgPausedByBackground = !0;
      setTimeout(() => {
        try {
          dcMusicBackgrounded() && music.bgIntent && e.paused && e.play();
        } catch (e) {}
      }, 350);
      return;
    }
    music.bgPausedByBackground = !1;
    ((music.playing = !1),
      (music.bgIntent = !1),
      (music.baseTime = Number(e.currentTime) || 0),
      (music.baseTs = Date.now()),
      releaseMusicWakeLock(),
      syncNativeMusicState(),
      updateMusicPlayUI(),
      updateMusicSyncStatus(),
      saveMusicState());
    try {
      updateMusicMediaSession(!0);
    } catch (e) {}
  });
  e.addEventListener("ended", () => {
    handleMusicEnded();
  });
  e.addEventListener("error", () => {
    if (!e.getAttribute("src") || (e.error && 1 === e.error.code)) return;
    ((music.playing = !1),
      (music.bgIntent = !1),
      releaseMusicWakeLock(),
      syncNativeMusicState(),
      updateMusicPlayUI(),
      updateMusicSyncStatus(),
      saveMusicState());
    showToast(
      "Direct media load nahi hua — link expired, blocked ya format unsupported",
    );
  });
  return e;
}
function showDirectMediaFrame(e) {
  if (!musicDirectFrame) return;
  musicPlayerFrame && (musicPlayerFrame.style.display = "none");
  (musicDirectFrame.classList.remove("hidden"),
    (musicDirectFrame.style.display = "block"),
    musicPlayerPlaceholder && musicPlayerPlaceholder.classList.add("hidden"));
  const t = !!(e && "audio" === e.mediaType);
  (musicDirectVideo &&
    (musicDirectVideo.classList.remove("hidden"),
    (musicDirectVideo.style.display = "block")),
    musicDirectArt &&
      (musicDirectArt.classList.toggle("hidden", !t),
      (musicDirectArt.style.display = t ? "flex" : "none")),
    musicDirectIcon &&
      (musicDirectIcon.className = t
        ? "fa-solid fa-music text-5xl text-emerald-400"
        : "fa-solid fa-video text-5xl text-emerald-400"),
    musicDirectLabel &&
      (musicDirectLabel.innerText = t ? "Direct audio" : "Direct video"));
}
function hideDirectMediaFrame() {
  (musicDirectFrame &&
    (musicDirectFrame.classList.add("hidden"),
    (musicDirectFrame.style.display = "none")),
    musicPlayerFrame && (musicPlayerFrame.style.display = "block"));
}
function playDirectMedia() {
  const e = music.directEl;
  if (!e) return;
  try {
    const t = e.play();
    if (t && "function" == typeof t.catch) {
      t.catch(() => {
        // Autoplay blocked (user gesture expired after async meta fetch).
        // Browsers always allow MUTED autoplay — retry muted, then show an
        // unmute prompt. This makes proxied YouTube/Drive videos start instead
        // of showing a dead "play button dabao" message.
        try {
          e.muted = true;
          music.muted = true; // keep state consistent so volume button unmutes
          updateMusicMuteUI && updateMusicMuteUI();
          const t2 = e.play();
          if (t2 && "function" == typeof t2.catch) {
            t2.catch(() => {
              ((music.playing = !1),
                (music.bgIntent = !1),
                syncNativeMusicState(),
                updateMusicPlayUI(),
                updateMusicSyncStatus(),
                showToast("Playback blocked — play button dabao"));
            });
          }
          showToast("Muted me shuru — volume ke liye speaker dabao");
        } catch (err) {
          ((music.playing = !1),
            (music.bgIntent = !1),
            syncNativeMusicState(),
            updateMusicPlayUI(),
            updateMusicSyncStatus(),
            showToast("Playback blocked — play button dabao"));
        }
      });
    }
  } catch (err) {
    showToast("Playback blocked — play button dabao");
  }
}
function pauseDirectMedia(e) {
  const t = music.directEl;
  if (t) {
    e && (t._dcSuppressPause = !0);
    try {
      t.pause();
    } catch (e) {}
    e &&
      setTimeout(() => {
        t._dcSuppressPause = !1;
      }, 120);
  }
}
function unloadDirectMedia() {
  const e = music.directEl;
  if (e) {
    ((e._dcSuppressPause = !0), pauseDirectMedia());
    try {
      (e.removeAttribute("src"), e.load());
    } catch (e) {}
    (delete e.dataset.itemId,
      delete e.dataset.pendingStart,
      setTimeout(() => {
        e._dcSuppressPause = !1;
      }, 100));
  }
  ((music.currentLoadedId = null),
    (music.directReady = !1),
    (music.itemDuration = 0),
    hideDirectMediaFrame());
}
function loadDirectForItem(e, t) {
  const a = t || {},
    i = !!a.autoplay,
    n = Math.max(0, Number(a.start) || 0);
  // Native-only mode: send direct URL to ExoPlayer/MediaPlayer, skip HTML5 audio entirely.
  if (nativeMusicMode()) {
    const nt = window.DuoCallNative;
    if (nt && "function" == typeof nt.startDirectAudio) {
      nt.startDirectAudio(e.url);
      nt.setMusicActive && nt.setMusicActive(!0);
      syncNativeMusicQueue();
      music.playing = i;
      music.bgIntent = i;
      music.baseTime = n;
      music.baseTs = Date.now();
      music.currentLoadedId = musicItemKey(e);
      updateMusicPlayUI();
      updateMusicSyncStatus();
      notifyNativeMusicMeta();
      saveMusicState();
      return;
    }
  }
  const c = ensureDirectMediaElement();
  if (!c) return;
  if (music.playerReady && music.player)
    try {
      music.player.pauseVideo();
    } catch (e) {}
  showDirectMediaFrame(e);
  const o = musicItemKey(e),
    r = music.currentLoadedId !== o || c.dataset.itemId !== e.id;
  if (r) {
    ((music.itemDuration = 0),
      (music.remoteContentDuration = 0),
      (music.adCandidateAt = 0),
      (music.adEndCandidateAt = 0),
      (c._dcSuppressPause = !0));
    try {
      c.pause();
    } catch (e) {}
    (c.dataset.itemId = e.id),
      (c.dataset.pendingStart = String(n)),
      (c.src = e.url),
      (music.currentLoadedId = o);
    try {
      c.load();
    } catch (e) {}
    setTimeout(() => {
      c._dcSuppressPause = !1;
    }, 120);
  } else if (n > 0)
    try {
      Math.abs((Number(c.currentTime) || 0) - n) > 0.4 && (c.currentTime = n);
    } catch (e) {}
  try {
    ((c.volume = music.muted ? 0 : Math.max(0, Math.min(1, music.volume / 100))),
      (c.muted = !!music.muted));
  } catch (e) {}
  ((music.playing = i),
    (music.bgIntent = i),
    (music.baseTime = n),
    (music.baseTs = Date.now()));
  if (i)
    (stopRadio(),
      notifyNativeMusicState(!0),
      playDirectMedia(),
      hideMusicTapPrompt());
  else pauseDirectMedia();
  (updateMusicPlayUI(), updateMusicSyncStatus());
}
function musicMediaDuration() {
  const e = currentMusicItem();
  if (isDirectMusicItem(e)) {
    const t = music.directEl && Number(music.directEl.duration);
    return t > 0 ? t : Number(music.itemDuration) || 0;
  }
  try {
    if (music.playerReady && music.player)
      return Number(music.player.getDuration()) || 0;
  } catch (e) {}
  return Number(music.itemDuration) || 0;
}
async function ensureMusicPlayer() {
  if (nativeMusicMode() && !music.player) {
    music.player = createNativeMusicPlayer();
    music.playerReady = !0;
    setTimeout(() => {
      try {
        onMusicPlayerReady();
      } catch (e) {}
    }, 0);
    return Promise.resolve();
  }
  if (!music.player && musicPlayerFrame) {
    try {
      await ensureYouTubeApi();
    } catch (e) {
      return void showToast("YouTube player load nahi hua");
    }
    !music.player &&
      musicPlayerFrame &&
      (music.player = new YT.Player("musicPlayerFrame", {
        width: "100%",
        height: "100%",
        videoId: "",
        playerVars: {
          playsinline: 1,
          controls: 0,
          disablekb: 1,
          modestbranding: 1,
          rel: 0,
          iv_load_policy: 3,
          fs: 0,
          origin: window.location.origin,
        },
        events: {
          onReady: onMusicPlayerReady,
          onStateChange: onMusicStateChange,
          onError: onMusicPlayerError,
        },
      }));
  }
}
function applyLoadToPlayer(e, t, a) {
  if (!e || !music.playerReady || !music.player) return;
  pauseDirectMedia(!0);
  hideDirectMediaFrame();
  t && stopRadio();
  t && notifyNativeMusicState(!0);
  const i = { videoId: e.videoId, startSeconds: Math.max(0, Number(a) || 0) };
  try {
    if (t) {
      try {
        "function" == typeof music.player.mute && music.player.mute();
      } catch (e) {}
      (music.player.loadVideoById(i),
        setTimeout(() => {
          try {
            tryUnmuteMusicPlayer();
          } catch (e) {}
        }, 600));
    } else music.player.cueVideoById(i);
    music.currentLoadedId = musicItemKey(e);
  } catch (e) {}
  t && (hideMusicTapPrompt(), verifyMusicStarted());
  /* Native-only APK: the YouTube iframe is never used for audio. The shim
   * player calls startDirectAudio()/resumeDirectAudio(); MusicService is the
   * single audio source, so screen-off cannot pause it. */
  try {
    const nt = window.DuoCallNative;
    if (nativeMusicMode() && e && e.videoId) {
      syncNativeMusicQueue();
      notifyNativeMusicMeta();
      if (t && "function" == typeof nt.setMusicActive) nt.setMusicActive(!0);
      return;
    }
    if (nt && "function" == typeof nt.loadMusicUrlAutoPlay && e && e.videoId) {
      // Legacy browser / headless path kept only for non-native clients.
      const autop = t ? 1 : 0;
      nt.loadMusicUrlAutoPlay(
        "https://www.youtube.com/embed/" + e.videoId +
        "?autoplay=" + autop +
        "&mute=1" +
        "&playsinline=1" +
        "&modestbranding=1" +
        "&disablekb=1" +
        "&fs=0" +
        "&rel=0" +
        "&iv_load_policy=3" +
        "&enablejsapi=1" +
        "&origin=" + encodeURIComponent(location.origin));
      if ("function" == typeof nt.setMusicUserAgentDesktop) {
        nt.setMusicUserAgentDesktop(true);
      }
    }
  } catch (err) {}
}
function loadVideoForItem(e, t) {
  if (!e) return;
  const a = t || {},
    i = !!a.autoplay,
    n = Math.max(0, Number(a.start) || 0);
  if (isDirectMusicItem(e)) return loadDirectForItem(e, a);
  (pauseDirectMedia(!0), hideDirectMediaFrame());
  if (
    (music.currentLoadedId !== musicItemKey(e) &&
      ((music.itemDuration = 0),
      (music.remoteContentDuration = 0),
      (music.adCandidateAt = 0),
      (music.adEndCandidateAt = 0)),
    !music.playerReady || !music.player)
  )
    return (
      (music.pending = { item: e, autoplay: i, start: n }),
      ensureMusicPlayer().catch(() => {}),
      void (i && hideMusicTapPrompt())
    );
  applyLoadToPlayer(e, i, n);
}
function onMusicPlayerReady() {
  music.playerReady = !0;
  try {
    music.player.setVolume(music.muted ? 0 : music.volume);
  } catch (e) {}
  try {
    const e = music.player.getIframe && music.player.getIframe();
    e &&
      ((e.style.width = "100%"),
      (e.style.height = "100%"),
      (e.style.border = "0"),
      (e.style.display = "block"));
  } catch (e) {}
  const e = music.pending;
  if (((music.pending = null), e && e.item))
    isDirectMusicItem(e.item)
      ? loadDirectForItem(e.item, { autoplay: e.autoplay, start: e.start })
      : applyLoadToPlayer(e.item, e.autoplay, e.start);
  else {
    const e = currentMusicItem();
    e &&
      (isDirectMusicItem(e)
        ? loadDirectForItem(e, { autoplay: music.playing, start: music.baseTime })
        : applyLoadToPlayer(e, music.playing, music.baseTime));
  }
  (startMusicProgressLoop(), updateMusicPlayUI());
  ensureMusicBackgroundGuard();
  try {
    updateMusicMediaSession(!0);
  } catch (e) {}
  try {
    setupMusicMediaSessionHandlers();
  } catch (e) {}
}
/* The APK floats the activity in Picture-in-Picture when Home is pressed while
 * music plays. In PiP the WebView is technically visible, so document.hidden
 * stays false — that made YouTube's pause event look like a deliberate user
 * pause, stopping the service and leaving the song dead after returning.
 * Treat both the real background and our PiP layout as "backgrounded".
 */
function dcMusicBackgrounded() {
  try {
    if (document.hidden || "hidden" === document.visibilityState) return !0;
  } catch (e) {}
  try {
    if (document.documentElement.classList.contains("dc-pip")) return !0;
  } catch (e) {}
  return !1;
}
function ensureMusicBackgroundGuard() {
  if (music.bgGuardTimer) return;
  music.bgGuardTimer = setInterval(() => {
    try {
      if (!dcMusicBackgrounded()) return;
      if (!music.bgIntent) {
        keepAliveAudio &&
          !keepAliveAudio.paused &&
          !currentCall &&
          keepAliveAudio.pause();
        return;
      }
      if (!keepAliveAudio) {
        ((keepAliveAudio = document.createElement("audio")),
          (keepAliveAudio.loop = !0),
          (keepAliveAudio.preload = "auto"),
          keepAliveAudio.setAttribute("playsinline", ""),
          (keepAliveAudio.src = makeSilentWavUrl()),
          (keepAliveAudio.style.display = "none"),
          document.body.appendChild(keepAliveAudio),
          (keepAliveAudio.volume = 0.02));
      }
      keepAliveAudio.paused && keepAliveAudio.play().catch(() => {});
      const e = currentMusicItem();
      if (isDirectMusicItem(e)) {
        music.directEl && music.directEl.paused && playDirectMedia();
        return;
      }
      if (!music.playerReady || !music.player) return;
      const t = music.player.getPlayerState();
      (2 === t || 5 === t) &&
        "function" == typeof music.player.playVideo &&
        music.player.playVideo();
    } catch (e) {}
  }, 1500);
}
function resumeMusicIfNeeded() {
  try {
    const bgResume = !!music.bgPausedByBackground;
    // On return from Home/PiP we must resume even if an earlier version (or a
    // stray state event) already cleared bgIntent. Otherwise the song stayed
    // paused forever after coming back.
    if (!bgResume && (dcMusicBackgrounded() || !music.bgIntent)) return;
    if (bgResume) {
      music.bgPausedByBackground = !1;
      music.bgIntent = !0;
      music.playing = !0;
      music.bgResumeCount = 0;
    }
    const e = currentMusicItem();
    if (isDirectMusicItem(e)) {
      notifyNativeMusicState(!0);
      music.directEl && music.directEl.paused && playDirectMedia();
      return;
    }
    try {
      const nt = window.DuoCallNative;
      if (nativeMusicMode()) {
        // Native-only: just resume ExoPlayer; no iframe/headless WebView.
        if ("function" == typeof nt.resumeDirectAudio) nt.resumeDirectAudio();
      } else if (nt && "function" == typeof nt.musicWebViewAutoPlay) {
        nt.musicWebViewAutoPlay();
      }
    } catch (err) {}
    if (music.playerReady && music.player) {
      const t = music.player.getPlayerState();
      (bgResume || [2, 5].includes(t)) &&
        (notifyNativeMusicState(!0), music.player.playVideo());
    }
  } catch (e) {}
}
window.DuoCallResumeMusic = function () {
  try {
    resumeMusicIfNeeded();
  } catch (e) {}
  return !0;
};
window.DuoCallMusicGetState = function () {
  try {
    const nt = window.DuoCallNative;
    if (nativeMusicMode() && nt && "function" == typeof nt.getNativeMusicState) {
      return nt.getNativeMusicState();
    }
    if (nt && "function" == typeof nt.musicWebViewGetVideoState) {
      return nt.musicWebViewGetVideoState();
    }
  } catch (e) {}
  return "{}";
};
function onMusicStateChange(e) {
  if (isDirectMusicItem(currentMusicItem())) return;
  const t = e && e.data;
  if (((music.buffering = 3 === t), 1 === t)) {
    ((music.playing = !0),
      (music.bgIntent = !0),
      (music.bgResumeCount = 0),
      (music.baseTs = Date.now()));
    try {
      music.baseTime = music.player.getCurrentTime() || music.baseTime;
    } catch (e) {}
    const e = currentMusicItem();
    (e && music.errorRetries && music.errorRetries.delete(e.id),
      hideMusicTapPrompt(),
      setTimeout(() => {
        try {
          tryUnmuteMusicPlayer();
        } catch (e) {}
      }, 400),
      requestMusicWakeLock(),
      notifyNativeMusicState(!0));
  } else if (2 === t) {
    // YouTube pauses its iframe when the Activity enters PiP (document.hidden
    // is FALSE there). Never treat that as a user pause: keep the background
    // intent + foreground service alive and retry until we are back.
    if (dcMusicBackgrounded() && music.bgIntent) {
      music.bgPausedByBackground = !0;
      // No retry cap: the old 40-retry limit expired after roughly a minute
      // with the screen off, after which the song stayed dead until manually
      // restarted. Keep trying for as long as we are backgrounded/PiP.
      music.bgResumeCount++;
      setTimeout(
        () => {
          try {
            if (!dcMusicBackgrounded()) {
              // We came back while the retry was pending — resume now.
              music.bgPausedByBackground = !1;
              music.bgIntent = !0;
              music.player &&
                "function" == typeof music.player.playVideo &&
                music.player.playVideo();
            } else if (
              music.bgIntent &&
              music.player &&
              "function" == typeof music.player.playVideo
            ) {
              music.player.playVideo();
            }
          } catch (e) {}
        },
        Math.min(3000, 500 * music.bgResumeCount),
      );
      // Keep music.playing / bgIntent / the native service ON while hidden.
      return;
    }
    music.bgPausedByBackground = !1;
    ((music.bgIntent = !1), (music.playing = !1));
    try {
      music.baseTime = music.player.getCurrentTime() || music.baseTime;
    } catch (e) {}
    releaseMusicWakeLock();
    syncNativeMusicState();
  } else 0 === t && ((music.bgIntent = !1), handleMusicEnded());
  (updateMusicPlayUI(), updateMusicSyncStatus(), saveMusicState());
  try {
    updateMusicMediaSession(!0);
  } catch (e) {}
}
function onMusicPlayerError(e) {
  if (isDirectMusicItem(currentMusicItem())) return;
  const t = Number(e && e.data) || 0,
    a = currentMusicItem();
  let i = "YouTube player error";
  return (
    101 === t || 150 === t
      ? (i = "Ye video embed nahi ho sakti — next try karo")
      : 100 === t
        ? (i = "Video private ya deleted hai")
        : 2 === t
          ? (i = "Invalid YouTube link")
          : 5 === t && (i = "YouTube player error — retry kar rahe hain"),
    !a || music.localAdActive
      ? (showToast(i), void updateMusicSyncStatus())
      : (5 !== t || music.errorRetries || (music.errorRetries = new Set()),
        5 === t && music.errorRetries && !music.errorRetries.has(a.id)
          ? (music.errorRetries.add(a.id),
            showToast(i),
            void setTimeout(() => {
              const e = currentMusicItem();
              e &&
                e.id === a.id &&
                loadVideoForItem(e, {
                  autoplay: music.playing,
                  start: Math.max(0, music.baseTime),
                });
            }, 900))
          : void ([2, 5, 100, 101, 150].includes(t)
              ? handleLocalMusicUnplayable(a, t, i)
              : (showToast(i), updateMusicSyncStatus())))
  );
}
function handleLocalMusicUnplayable(e, t, a) {
  if (!e) return;
  const i = music.queue.findIndex((t) => t.id === e.id);
  if (i < 0) return;
  const n = i === music.index;
  if (
    (clearMusicAdState(!0),
    music.queue.splice(i, 1),
    music.index > i
      ? (music.index -= 1)
      : music.index === i &&
        (music.index = Math.min(i, music.queue.length - 1)),
    !music.queue.length)
  ) {
    if (
      ((music.index = -1),
      (music.playing = !1),
      (music.baseTime = 0),
      (music.currentLoadedId = null),
      music.playerReady && music.player)
    )
      try {
        music.player.stopVideo();
      } catch (e) {}
    releaseMusicWakeLock();
    syncNativeMusicState();
  }
  ((music.updatedAt = Date.now()),
    saveMusicState(),
    renderMusicQueue(),
    updateMusicNowPlaying(),
    updateMusicPlayUI(),
    updateMusicSyncStatus(),
    sendMusicReliable({
      type: "music-unplayable",
      itemId: e.id,
      videoId: e.videoId,
      code: t,
      reason: a,
    }),
    showToast(
      101 === t || 150 === t
        ? "Embed block hai — dono side next song par ja rahe hain"
        : "Video nahi chali — dono side next song par ja rahe hain",
    ),
    n &&
      music.queue.length &&
      loadMusicIndex(music.index, {
        autoplay: !0,
        localGesture: !0,
        broadcast: !0,
      }));
}
function handleMusicUnplayable(e) {
  const t = String(e.itemId || ""),
    a = String(e.videoId || "");
  let i = t ? music.queue.findIndex((e) => e.id === t) : -1;
  if (
    (i < 0 && a && (i = music.queue.findIndex((e) => e.videoId === a)), i < 0)
  )
    return;
  const n = i === music.index;
  if (
    (clearMusicAdState(!0),
    music.queue.splice(i, 1),
    music.index > i
      ? (music.index -= 1)
      : music.index === i &&
        (music.index = Math.min(i, music.queue.length - 1)),
    music.queue.length)
  ) {
    if (
      n &&
      ((music.playing = !1),
      (music.baseTime = 0),
      (music.currentLoadedId = null),
      music.playerReady && music.player)
    )
      try {
        music.player.stopVideo();
      } catch (e) {}
  } else {
    if (
      ((music.index = -1),
      (music.playing = !1),
      (music.baseTime = 0),
      (music.currentLoadedId = null),
      music.playerReady && music.player)
    )
      try {
        music.player.stopVideo();
      } catch (e) {}
    unloadDirectMedia();
    releaseMusicWakeLock();
    syncNativeMusicState();
  }
  ((music.updatedAt = Math.max(
    music.updatedAt,
    Number(e.updatedAt) || Date.now(),
  )),
    saveMusicState(),
    renderMusicQueue(),
    updateMusicNowPlaying(),
    updateMusicPlayUI(),
    updateMusicSyncStatus(),
    showToast("Friend ki side ye video nahi chali — next song"),
    n &&
      setTimeout(() => {
        if (!music.queue.length || music.playing) return;
        const e = currentMusicItem();
        e &&
          music.currentLoadedId !== musicItemKey(e) &&
          requestMusicResync("unplayable");
      }, 2600));
}
function handleMusicEnded() {
  if (music.adWait || music.localAdActive) return;
  const e = music.index;
  currentMusicItem() &&
    (e + 1 < music.queue.length
      ? loadMusicIndex(e + 1, { autoplay: !0, broadcast: !0, localGesture: !0 })
      : ((music.playing = !1),
        syncNativeMusicState(),
        updateMusicPlayUI(),
        updateMusicSyncStatus()));
}
function maybeSeekMusicPlayer(e) {
  const t = currentMusicItem();
  if (isDirectMusicItem(t) && music.directEl)
    try {
      const t = Number(music.directEl.currentTime) || 0;
      Math.abs(t - e) > 0.8 &&
        (music.directEl.currentTime = Math.max(0, Number(e) || 0));
    } catch (e) {}
  else if (music.playerReady && music.player)
    try {
      const t = music.player.getCurrentTime() || 0;
      Math.abs(t - e) > 0.8 && music.player.seekTo(Math.max(0, e), !0);
    } catch (e) {}
}
function seekMusicPlayer(e) {
  const t = currentMusicItem();
  if (isDirectMusicItem(t) && music.directEl)
    try {
      music.directEl.currentTime = Math.max(0, Number(e) || 0);
    } catch (e) {}
  else if (music.playerReady && music.player)
    try {
      music.player.seekTo(Math.max(0, Number(e) || 0), !0);
    } catch (e) {}
}
function clearMusicAdState(e) {
  const t = music.localAdActive;
  ((music.localAdActive = !1),
    (music.peerAdActive = !1),
    (music.adWait = !1),
    (music.adWaitAt = 0),
    (music.adWaitWasPlaying = !1),
    (music.adCandidateAt = 0),
    (music.adEndCandidateAt = 0),
    (music.adItemId = ""),
    (music.adAt = Date.now()),
    (music.peerAdAt = music.adAt),
    e &&
      t &&
      sendMusicReliable({
        type: "music-ad",
        active: !1,
        itemId: "",
        at: music.adAt,
      }));
}
function setMusicLocalAd(e) {
  if (e === music.localAdActive) return;
  const t = Date.now(),
    a = currentMusicItem();
  if (e)
    ((music.adWaitWasPlaying = music.adWaitWasPlaying || !!music.playing),
      (music.localAdActive = !0),
      (music.adAt = t),
      (music.adCandidateAt = t),
      (music.adEndCandidateAt = 0),
      (music.playing = !1),
      sendMusicReliable({
        type: "music-ad",
        active: !0,
        itemId: a ? a.id : "",
        at: t,
      }));
  else {
    let e = 0;
    try {
      e = music.player ? music.player.getCurrentTime() : 0;
    } catch (e) {}
    if (
      ((music.localAdActive = !1),
      (music.adAt = t),
      (music.adEndCandidateAt = 0),
      (music.baseTime = Math.max(0, Number(e) || 0)),
      (music.baseTs = t),
      (music.playing = !1),
      music.playerReady && music.player)
    )
      try {
        music.player.pauseVideo();
      } catch (e) {}
    sendMusicReliable({
      type: "music-ad",
      active: !1,
      itemId: a ? a.id : "",
      at: t,
    });
  }
  refreshMusicAdWait();
}
function refreshMusicAdWait() {
  const e = !(!music.localAdActive && !music.peerAdActive);
  if (e === music.adWait) return void updateMusicSyncStatus();
  const t = music.adWait;
  if (((music.adWait = e), e)) {
    if (
      ((music.adWaitAt = Date.now()), !music.localAdActive && music.playing)
    ) {
      music.adWaitWasPlaying = !0;
      const e = currentMusicTime();
      if (
        ((music.baseTime = e),
        (music.baseTs = Date.now()),
        (music.playing = !1),
        music.playerReady && music.player)
      )
        try {
          music.player.pauseVideo();
        } catch (e) {}
      releaseMusicWakeLock();
    }
  } else {
    music.adWaitAt = 0;
    const e = t && music.revBy === musicClientId && music.adWaitWasPlaying;
    if (((music.adWaitWasPlaying = !1), e)) {
      const e = currentMusicItem();
      if (e) {
        const t = Math.max(0, Number(music.baseTime) || 0);
        if (
          ((music.playing = !0),
          (music.baseTime = t),
          (music.baseTs = Date.now()),
          music.currentLoadedId !== musicItemKey(e))
        )
          loadVideoForItem(e, { autoplay: !0, start: t });
        else {
          seekMusicPlayer(t);
          try {
            music.player.playVideo();
          } catch (e) {}
        }
        (sendMusicCommand({
          type: "music-play",
          time: t,
          index: music.index,
          itemId: e.id,
        }),
          requestMusicWakeLock(),
          notifyNativeMusicState(!0));
      }
    } else
      t &&
        music.revBy !== musicClientId &&
        setTimeout(() => {
          music.adWait || music.playing || requestMusicResync("ad-resume");
        }, 2600);
  }
  (updateMusicPlayUI(), updateMusicSyncStatus(), saveMusicState());
}
function applyPeerMusicAd(e, t, a) {
  const i = Number(t) || 0;
  if (i && i < (Number(music.peerAdAt) || 0)) return;
  const n = currentMusicItem();
  if (n && a && a !== n.id) return;
  i && (music.peerAdAt = i);
  const c = !!e;
  c !== music.peerAdActive && ((music.peerAdActive = c), refreshMusicAdWait());
}
function inspectMusicAd() {
  if (!music.playerReady || !music.player) return;
  const e = currentMusicItem();
  if (!e) return;
  let t = -1,
    a = 0,
    i = "";
  try {
    ((t = music.player.getPlayerState()),
      (a = Number(music.player.getDuration()) || 0));
    const e = music.player.getVideoData() || {};
    i = String(e.video_id || "");
  } catch (e) {
    return;
  }
  if (1 !== t && 2 !== t && 3 !== t && 5 !== t) return;
  const n = Math.max(
      Number(music.itemDuration) || 0,
      Number(music.remoteContentDuration) || 0,
    ),
    c =
      (/^[A-Za-z0-9_-]{11}$/.test(i) && i !== e.videoId) ||
      (a > 0 && a < 60 && n > 90 && a < 0.7 * n);
  !c && i === e.videoId && a > 45 && (music.itemDuration = a);
  const o = Date.now();
  if (c)
    return (
      (music.adEndCandidateAt = 0),
      music.adCandidateAt || (music.adCandidateAt = o),
      void (
        !music.localAdActive &&
        o - music.adCandidateAt >= 800 &&
        setMusicLocalAd(!0)
      )
    );
  ((music.adCandidateAt = 0),
    music.localAdActive &&
      (i !== e.videoId || a <= 0
        ? (music.adEndCandidateAt = 0)
        : (music.adEndCandidateAt || (music.adEndCandidateAt = o),
          o - music.adEndCandidateAt >= 500 && setMusicLocalAd(!1))));
}
function verifyMusicStarted() {
  let e = 0;
  const t = () => {
    if (!music.playerReady || !music.player) return;
    let a = -1;
    try {
      a = music.player.getPlayerState();
    } catch (e) {}
    if (1 !== a && 3 !== a) {
      if (((e += 1), e <= 2)) {
        try {
          ("function" == typeof music.player.mute && music.player.mute(),
            music.player.playVideo());
        } catch (e) {}
        return (
          setTimeout(() => {
            try {
              tryUnmuteMusicPlayer();
            } catch (e) {}
          }, 500),
          void setTimeout(t, 900)
        );
      }
      try {
        tryUnmuteMusicPlayer();
      } catch (e) {}
      updateMusicSyncStatus();
    }
  };
  setTimeout(t, 1500);
}
function toggleMusicPlayback() {
  const e = currentMusicItem();
  if (!e) return void showToast("Pehle song add karo");
  if (music.adWait)
    return void showToast(
      music.localAdActive
        ? "Ad chal raha hai — khatam hone do"
        : "Friend ki side ad chal rahi hai — thoda wait karo",
    );
  (setMusicActivated(), hideMusicTapPrompt());
  const t = currentMusicTime(),
    a = isDirectMusicItem(e);
  if (music.playing) {
    ((music.playing = !1),
      (music.bgIntent = !1),
      (music.baseTime = t),
      (music.baseTs = Date.now()));
    if (a) pauseDirectMedia();
    else if (music.playerReady && music.player)
      try {
        music.player.pauseVideo();
      } catch (e) {}
    (sendMusicCommand({
      type: "music-pause",
      time: t,
      index: music.index,
      itemId: e.id,
      updatedAt: music.updatedAt,
    }),
      releaseMusicWakeLock(),
      syncNativeMusicState());
  } else {
    stopRadio();
    ((music.playing = !0), (music.baseTime = t), (music.baseTs = Date.now()));
    if (a)
      music.currentLoadedId !== musicItemKey(e)
        ? loadVideoForItem(e, { autoplay: !0, start: t })
        : (seekMusicPlayer(t), playDirectMedia());
    else if (music.playerReady && music.player)
      if (music.currentLoadedId !== musicItemKey(e))
        loadVideoForItem(e, { autoplay: !0, start: t });
      else {
        seekMusicPlayer(t);
        try {
          music.player.playVideo();
        } catch (e) {}
      }
    else loadVideoForItem(e, { autoplay: !0, start: t });
    (sendMusicCommand({
      type: "music-play",
      time: t,
      index: music.index,
      itemId: e.id,
      updatedAt: music.updatedAt,
    }),
      requestMusicWakeLock(),
      notifyNativeMusicState(!0));
  }
  (music.playing && !a && verifyMusicStarted(),
    updateMusicPlayUI(),
    updateMusicSyncStatus(),
    saveMusicState());
  try {
    updateMusicMediaSession(!0);
  } catch (e) {}
}
function seekMusicTo(e) {
  const t = currentMusicItem();
  if (!t) return;
  if (music.adWait) return void showToast("Ad ke baad seek kar sakte ho");
  const a = Math.max(0, Number(e) || 0);
  (setMusicActivated(),
    hideMusicTapPrompt(),
    (music.baseTime = a),
    (music.baseTs = Date.now()),
    seekMusicPlayer(a),
    sendMusicCommand({
      type: "music-seek",
      time: a,
      index: music.index,
      itemId: t.id,
      updatedAt: music.updatedAt,
    }),
    updateMusicProgress(a, musicMediaDuration()));
  try {
    updateMusicMediaSession(!0);
  } catch (e) {}
}
function applyMusicVolumeToPlayer() {
  if (music.directEl)
    try {
      ((music.directEl.volume = music.muted
        ? 0
        : Math.max(0, Math.min(1, music.volume / 100))),
        (music.directEl.muted = !!music.muted));
    } catch (e) {}
  if (music.playerReady && music.player)
    try {
      music.player.setVolume(music.muted ? 0 : music.volume);
    } catch (e) {}
  try {
    const t = window.DuoCallNative;
    if (nativeMusicMode() && t && "function" == typeof t.setMusicVolume)
      t.setMusicVolume(Math.max(0, Math.min(100, Number(music.volume) || 0)), !!music.muted);
  } catch (e) {}
}
function sendMusicVolumeNow() {
  sendMusic({
    type: "music-volume",
    volume: music.volume,
    muted: music.muted,
    volRev: music.volRev,
    volBy: music.volBy || musicClientId,
  });
}
function queueMusicVolumeSend() {
  musicVolumeSendTimer
    ? (musicVolumeSendPending = !0)
    : (sendMusicVolumeNow(),
      (musicVolumeSendTimer = setTimeout(() => {
        ((musicVolumeSendTimer = null),
          musicVolumeSendPending &&
            ((musicVolumeSendPending = !1), sendMusicVolumeNow()));
      }, 120)));
}
function flushMusicVolumeSend() {
  (musicVolumeSendTimer &&
    (clearTimeout(musicVolumeSendTimer), (musicVolumeSendTimer = null)),
    (musicVolumeSendPending = !1),
    sendMusicVolumeNow());
}
function bumpMusicVolumeRevision() {
  ((music.volRev = (Number(music.volRev) || 0) + 1),
    (music.volBy = musicClientId));
}
function setMusicVolume(e, t) {
  ((music.volume = Math.max(0, Math.min(100, Number(e) || 0))),
    (music.muted = 0 === music.volume),
    bumpMusicVolumeRevision(),
    applyMusicVolumeToPlayer(),
    updateMusicMuteUI(),
    saveMusicState(),
    (t && !1 === t.broadcast) || queueMusicVolumeSend());
}
function toggleMusicMute() {
  ((music.muted = !music.muted),
    bumpMusicVolumeRevision(),
    applyMusicVolumeToPlayer(),
    updateMusicMuteUI(),
    saveMusicState(),
    flushMusicVolumeSend());
}
function applyRemoteMusicVolume(e) {
  if (!e || "object" != typeof e) return !1;
  const t = Number.isFinite(Number(e.volRev)),
    a = String(e.volumeBy || e.volBy || "");
  if (!t && !a) return !1;
  const i = Math.max(0, Number(e.volRev) || 0),
    n = Number(e.volume);
  if (!Number.isFinite(n)) return !1;
  const c = !!e.muted,
    o = Number(music.volRev) || 0;
  let r = !1;
  return (
    i > o
      ? (r = !0)
      : i === o &&
        (r = !!a && (music.volBy ? a >= music.volBy : a > musicClientId)),
    !!r &&
      ((music.volRev = i),
      (music.volBy = a || music.volBy),
      (music.volume = Math.max(0, Math.min(100, n))),
      (music.muted = c || 0 === music.volume),
      applyMusicVolumeToPlayer(),
      updateMusicMuteUI(),
      saveMusicState(),
      !0)
  );
}
function sendMusic(e) {
  if (!e || "object" != typeof e) return !1;
  const t = {
      ...e,
      proto: 2,
      room: config.roomKey,
      by: musicClientId,
      ts: e.ts || Date.now(),
    },
    a = openChatConn() || chatConn;
  if (a && a.open)
    try {
      return (a.send(t), !0);
    } catch (e) {}
  return (
    peer &&
      peerReady &&
      ensureChatConnection(1500)
        .then((e) => {
          if (e && e.open)
            try {
              e.send(t);
            } catch (e) {}
        })
        .catch(() => {}),
    !1
  );
}
function sendMusicAck(e) {
  e && sendMusic({ type: "music-ack", ack: e });
}
function handleMusicAck(e) {
  const t = String((e && e.ack) || ""),
    a = t ? musicPendingAcks.get(t) : null;
  a && (a.timer && clearTimeout(a.timer), musicPendingAcks.delete(t));
}
function sendMusicReliable(e) {
  if (!e || "object" != typeof e) return !1;
  const t = e.msgId || makeCallId(),
    a = { ...e, msgId: t },
    i = { attempts: 0, timer: null };
  musicPendingAcks.set(t, i);
  const n = () => {
    if (!musicPendingAcks.has(t)) return;
    i.attempts += 1;
    const e = sendMusic(a);
    (i.timer && clearTimeout(i.timer),
      (i.timer = setTimeout(
        () => {
          musicPendingAcks.has(t) &&
            (i.attempts <= 2
              ? n()
              : (musicPendingAcks.delete(t),
                requestMusicResync("ack-timeout")));
        },
        e ? 1400 : 700,
      )));
  };
  return (n(), !0);
}
function sendMusicCommand(e) {
  return (
    (music.rev += 1),
    (music.revBy = musicClientId),
    (music.updatedAt = Date.now()),
    saveMusicState(),
    sendMusicReliable({
      ...e,
      updatedAt: music.updatedAt,
      rev: music.rev,
      revBy: music.revBy,
    })
  );
}
function requestMusicResync(e) {
  if (
    "manual" !== e &&
    !music.queue.length &&
    !music.playing &&
    !musicRoomActive()
  )
    return !1;
  const t = Date.now();
  if ("manual" !== e && t - music.lastResyncAt < 1500) return !1;
  ((music.lastResyncAt = t), (music.resyncingUntil = t + 2500));
  const a = sendMusic({
    ...musicHelloPayload(),
    request: !0,
    reason: e || "manual",
  });
  return (
    updateMusicSyncStatus(),
    "manual" === e &&
      showToast(
        a ? "Sync refresh bheja" : "Friend offline — connection ka wait karo",
      ),
    a
  );
}
function noteMusicRevision(e) {
  const t = Number(e && e.rev) || 0;
  t > music.rev &&
    ((music.rev = t), (music.revBy = e.revBy || e.by || music.revBy));
}
function musicAcceptRevision(e) {
  const t = Number(e && e.rev) || 0,
    a = String((e && (e.revBy || e.by)) || "");
  return (
    !t ||
    !a ||
    (t > music.rev
      ? ((music.rev = t), (music.revBy = a), !0)
      : t === music.rev &&
        (music.revBy
          ? a === music.revBy || (a > music.revBy && ((music.revBy = a), !0))
          : ((music.revBy = a), !0)))
  );
}
function musicHelloPayload() {
  return {
    type: "music-hello",
    proto: 2,
    queue: music.queue,
    index: music.index,
    playing: !!music.playing,
    time: currentMusicTime(),
    itemId: currentMusicItem() ? currentMusicItem().id : "",
    adActive: !!music.localAdActive,
    adAt: music.adAt,
    updatedAt: music.updatedAt,
    volume: music.volume,
    muted: music.muted,
    volRev: music.volRev,
    volBy: music.volBy || musicClientId,
    rev: music.rev,
    revBy: music.revBy,
    radio: radioState.station
      ? { station: radioState.station, playing: !!radioState.playing }
      : null,
    radioVol: radioVolumeValue(),
  };
}
function onMusicTransportReady() {
  (music.queue.length ||
    music.playing ||
    radioState.station ||
    musicRoomActive()) &&
    ((music.lastResyncAt = Date.now()),
    (music.resyncingUntil = music.lastResyncAt + 2500),
    sendMusic({ ...musicHelloPayload(), request: !0, reason: "transport" }),
    updateMusicSyncStatus());
}
function handleMusicData(e) {
  if (!e || "string" != typeof e.type || 0 !== e.type.indexOf("music-")) return;
  if ("music-ack" === e.type) return void handleMusicAck(e);
  if (
    (e.by &&
      e.by !== musicClientId &&
      ((music.peerSeenAt = Date.now()),
      (music.peerProto = "number" == typeof e.proto ? e.proto : 0)),
    "music-hello" === e.type)
  )
    return void handleMusicHello(e);
  if ("music-sync" === e.type) return void handleMusicSync(e);
  if (e.msgId) {
    if (seenMusicMsgIds.has(e.msgId)) return void sendMusicAck(e.msgId);
    if ((seenMusicMsgIds.add(e.msgId), seenMusicMsgIds.size > 300)) {
      const e = seenMusicMsgIds.values().next().value;
      e && seenMusicMsgIds.delete(e);
    }
  }
  let t = !0;
  if (
    (["music-load", "music-play", "music-pause", "music-seek"].includes(e.type)
      ? (t = musicAcceptRevision(e))
      : noteMusicRevision(e),
    t)
  )
    switch (e.type) {
      case "music-add":
        handleMusicAdd(e);
        break;
      case "music-remove":
        handleMusicRemove(e);
        break;
      case "music-clear":
        handleMusicClear(e);
        break;
      case "music-load":
        handleMusicLoad(e);
        break;
      case "music-play":
      case "music-pause":
        handleMusicPlayPause(e);
        break;
      case "music-seek":
        handleMusicSeek(e);
        break;
      case "music-volume":
        applyRemoteMusicVolume(e);
        break;
      case "music-ad":
        handleMusicAd(e);
        break;
      case "music-unplayable":
        handleMusicUnplayable(e);
        break;
      case "music-radio":
        handleRadioSync(e);
    }
  (e.msgId && sendMusicAck(e.msgId), updateMusicBadges(), saveMusicState());
}
function handleMusicHello(e) {
  if (!Array.isArray(e.queue)) return;
  ((music.lastSyncAt = Date.now()), applyRemoteMusicVolume(e));
  const t = Number(e.updatedAt) || 0,
    a = e.queue.map(normalizeMusicItem).filter(Boolean).slice(0, 50),
    i = music.updatedAt > t;
  if (!i && (t > music.updatedAt || (!music.queue.length && a.length))) {
    (clearMusicAdState(!0),
      (music.queue = a),
      (music.index =
        Number.isInteger(e.index) && e.index >= 0 && e.index < a.length
          ? e.index
          : a.length
            ? 0
            : -1),
      (music.playing = !!e.playing),
      (music.baseTime = Math.max(0, Number(e.time) || 0)),
      (music.baseTs = Date.now()),
      (music.updatedAt = Math.max(music.updatedAt, t)),
      (music.rev = Math.max(music.rev, Number(e.rev) || 0)),
      (music.revBy = e.revBy || e.by || music.revBy),
      saveMusicState(),
      renderMusicQueue(),
      updateMusicNowPlaying(),
      updateMusicPlayUI());
    const i = currentMusicItem();
    if (i)
      e.playing && !e.adActive
        ? loadVideoForItem(i, { autoplay: !0, start: music.baseTime })
        : e.playing || e.adActive
          ? (loadVideoForItem(i, { autoplay: !0, start: music.baseTime }),
            maybePromptMusicRoom())
          : loadVideoForItem(i, { autoplay: !1, start: music.baseTime });
    else if (music.playerReady && music.player)
      try {
        music.player.stopVideo();
      } catch (e) {}
  } else if (e.reply && e.playing && !music.playing) {
    ((music.playing = !0),
      (music.baseTime = Math.max(0, Number(e.time) || 0)),
      (music.baseTs = Date.now()),
      (music.updatedAt = Math.max(music.updatedAt, t)),
      (music.rev = Math.max(music.rev, Number(e.rev) || 0)),
      (music.revBy = e.revBy || e.by || music.revBy),
      saveMusicState(),
      renderMusicQueue(),
      updateMusicNowPlaying(),
      updateMusicPlayUI());
    const a = currentMusicItem();
    a &&
      (loadVideoForItem(a, { autoplay: !0, start: music.baseTime }),
      maybePromptMusicRoom());
  } else
    e.reply ||
      (!i && !e.request) ||
      ((e.request || Date.now() - musicHelloAt > 2500) &&
        ((musicHelloAt = Date.now()),
        sendMusic({ ...musicHelloPayload(), reply: !0 })));
  ("boolean" == typeof e.adActive &&
    applyPeerMusicAd(e.adActive, Number(e.adAt) || 0, e.itemId),
    null != e.radioVol && applyRemoteRadioVolume(e.radioVol),
    e.radio &&
      e.radio.station &&
      e.radio.playing &&
      (!radioState.station || radioState.station.url !== e.radio.station.url) &&
      radioPlayStation(e.radio.station, { remote: !0 }),
    updateMusicSyncStatus());
}
function handleMusicAdd(e) {
  const t = normalizeMusicItem(e.item);
  t &&
    !music.queue.some((e) => e.id === t.id) &&
    (music.queue.length >= 50 ||
      (music.queue.push(t),
      music.index < 0 && (music.index = 0),
      (music.updatedAt = Math.max(
        music.updatedAt,
        Number(e.updatedAt) || Date.now(),
      )),
      saveMusicState(),
      renderMusicQueue(),
      updateMusicNowPlaying(),
      updateMusicPlayUI(),
      updateMusicSyncStatus()));
}
function handleMusicRemove(e) {
  const t = String(e.id || ""),
    a = music.queue.findIndex((e) => e.id === t);
  if (a < 0) return;
  const i = a === music.index;
  if ((music.queue.splice(a, 1), music.index > a)) music.index -= 1;
  else if (
    music.index === a &&
    ((music.index = Math.min(a, music.queue.length - 1)), !music.queue.length)
  ) {
    if (
      ((music.index = -1),
      (music.playing = !1),
      (music.baseTime = 0),
      (music.currentLoadedId = null),
      music.playerReady && music.player)
    )
      try {
        music.player.stopVideo();
      } catch (e) {}
    unloadDirectMedia();
    releaseMusicWakeLock();
    syncNativeMusicState();
  }
  if (
    ((music.updatedAt = Math.max(
      music.updatedAt,
      Number(e.updatedAt) || Date.now(),
    )),
    saveMusicState(),
    renderMusicQueue(),
    updateMusicNowPlaying(),
    updateMusicPlayUI(),
    updateMusicSyncStatus(),
    i && music.queue.length)
  ) {
    const e = currentMusicItem();
    e && loadVideoForItem(e, { autoplay: !1, start: 0 });
  }
}
function handleMusicClear(e) {
  if (
    (clearMusicAdState(!0),
    (music.queue = []),
    (music.index = -1),
    (music.playing = !1),
    (music.baseTime = 0),
    (music.currentLoadedId = null),
    (music.updatedAt = Math.max(
      music.updatedAt,
      Number(e.updatedAt) || Date.now(),
    )),
    music.playerReady && music.player)
  )
    try {
      music.player.stopVideo();
    } catch (e) {}
  unloadDirectMedia();
  (releaseMusicWakeLock(),
    syncNativeMusicState(),
    saveMusicState(),
    renderMusicQueue(),
    updateMusicNowPlaying(),
    updateMusicPlayUI(),
    updateMusicSyncStatus());
}
function handleMusicLoad(e) {
  const t = String(e.videoId || ""),
    a = "string" == typeof e.itemId ? e.itemId : "",
    i = String(e.url || "").trim(),
    n =
      "direct" === e.source ||
      (!/^[A-Za-z0-9_-]{11}$/.test(t) && directMediaTypeFromUrl(i))
        ? "direct"
        : "youtube";
  if ("youtube" === n && !/^[A-Za-z0-9_-]{11}$/.test(t)) return;
  if ("direct" === n && !directMediaTypeFromUrl(i)) return;
  const c = currentMusicItem(),
    o = c ? musicItemKey(c) : music.currentLoadedId;
  let r = a ? music.queue.findIndex((e) => e.id === a) : -1;
  if (r < 0 && "youtube" === n)
    r = music.queue.findIndex((e) => e.videoId === t);
  if (r < 0 && "direct" === n)
    r = music.queue.findIndex((e) => e.url === i);
  if (r < 0) {
    const c = normalizeMusicItem({
      id: a || makeCallId(),
      source: n,
      videoId: t,
      url: i,
      mediaType: e.mediaType,
      title: e.title,
      thumb: e.thumb,
      addedByRole: e.addedByRole,
      ts: e.ts,
    });
    if (!c || music.queue.length >= 50) return;
    (music.queue.push(c), (r = music.queue.length - 1));
  }
  const s = music.queue[r],
    l = s ? musicItemKey(s) : "";
  (clearMusicAdState(!0),
    o !== l && ((music.itemDuration = 0), (music.remoteContentDuration = 0)),
    (music.index = r),
    (music.playing = !!e.playing),
    (music.baseTime = Math.max(0, Number(e.start) || Number(e.time) || 0)),
    (music.baseTs = Date.now()),
    (music.updatedAt = Math.max(
      music.updatedAt,
      Number(e.updatedAt) || Date.now(),
    )),
    saveMusicState(),
    renderMusicQueue(),
    updateMusicNowPlaying(),
    updateMusicPlayUI());
  const d = currentMusicItem();
  (d &&
    (music.playing
      ? (loadVideoForItem(d, { autoplay: !0, start: music.baseTime }),
        maybePromptMusicRoom())
      : loadVideoForItem(d, { autoplay: !1, start: music.baseTime })),
    updateMusicSyncStatus());
}
function handleMusicPlayPause(e) {
  const t = "music-play" === e.type;
  clearMusicAdState(!1);
  const a = "string" == typeof e.itemId ? e.itemId : "";
  let i = a ? music.queue.findIndex((e) => e.id === a) : music.index;
  if (i >= 0 && i !== music.index) {
    music.index = i;
    const t = currentMusicItem();
    (t &&
      loadVideoForItem(t, {
        autoplay: !1,
        start: Math.max(0, Number(e.time) || 0),
      }),
      renderMusicQueue(),
      updateMusicNowPlaying());
  }
  const n = currentMusicItem(),
    c = isDirectMusicItem(n);
  if (
    ((music.playing = t),
    (music.bgIntent = t),
    t && stopRadio(),
    (music.baseTime = Math.max(0, Number(e.time) || 0)),
    (music.baseTs = Date.now()),
    (music.updatedAt = Math.max(
      music.updatedAt,
      Number(e.updatedAt) || Date.now(),
    )),
    c && n)
  ) {
    if (t) {
      music.currentLoadedId !== musicItemKey(n)
        ? loadVideoForItem(n, { autoplay: !0, start: music.baseTime })
        : (maybeSeekMusicPlayer(music.baseTime), playDirectMedia());
      maybePromptMusicRoom();
    } else {
      (pauseDirectMedia(),
        maybeSeekMusicPlayer(music.baseTime),
        releaseMusicWakeLock());
    }
  } else if (music.playerReady && music.player) {
    if (t) {
      maybeSeekMusicPlayer(music.baseTime);
      try {
        ("function" == typeof music.player.mute && music.player.mute(),
          music.player.playVideo(),
          setTimeout(() => {
            try {
              tryUnmuteMusicPlayer();
            } catch (e) {}
          }, 600));
      } catch (e) {}
      maybePromptMusicRoom();
    } else {
      try {
        music.player.pauseVideo();
      } catch (e) {}
      (maybeSeekMusicPlayer(music.baseTime), releaseMusicWakeLock());
    }
  }
  (t && !c && verifyMusicStarted(),
    updateMusicPlayUI(),
    updateMusicSyncStatus(),
    saveMusicState());
}
function handleMusicSeek(e) {
  clearMusicAdState(!1);
  const t = Math.max(0, Number(e.time) || 0),
    a = "string" == typeof e.itemId ? e.itemId : "";
  let i = a ? music.queue.findIndex((e) => e.id === a) : music.index;
  if (i >= 0 && i !== music.index) {
    music.index = i;
    const e = currentMusicItem();
    (e && loadVideoForItem(e, { autoplay: !1, start: t }),
      renderMusicQueue(),
      updateMusicNowPlaying());
  }
  const n = currentMusicItem();
  ((music.baseTime = t),
    (music.baseTs = Date.now()),
    (music.updatedAt = Math.max(
      music.updatedAt,
      Number(e.updatedAt) || Date.now(),
    )),
    n &&
    isDirectMusicItem(n) &&
    music.currentLoadedId !== musicItemKey(n)
      ? loadVideoForItem(n, { autoplay: !1, start: t })
      : seekMusicPlayer(t),
    updateMusicProgress(t, musicMediaDuration()));
}
function handleMusicAd(e) {
  const t = !!e.active;
  (applyPeerMusicAd(
    t,
    Number(e.at) || 0,
    "string" == typeof e.itemId ? e.itemId : "",
  ),
    t && showToast("Friend ki side ad chal raha hai — dono wait kar rahe hain"),
    updateMusicSyncStatus(),
    saveMusicState());
}
function handleMusicSync(e) {
  if (e.by === musicClientId) return;
  if (
    ((music.lastSyncAt = Date.now()),
    (music.resyncingUntil = 0),
    "number" == typeof e.volume && e.volBy && applyRemoteMusicVolume(e),
    !music.revBy &&
      Number(e.rev) === music.rev &&
      e.revBy &&
      (music.revBy = e.revBy),
    Number(e.rev) !== music.rev || e.revBy !== music.revBy)
  )
    return;
  const t = currentMusicItem();
  if (!t) return;
  if (e.itemId && e.itemId !== t.id) return;
  const a = Math.max(0, Number(e.time) || 0),
    i = Number(e.duration) || 0;
  if (
    (i > 90 && !e.adActive && (music.remoteContentDuration = i),
    "boolean" == typeof e.adActive &&
      applyPeerMusicAd(e.adActive, Number(e.adAt) || 0, e.itemId),
    music.adWait || e.adActive)
  )
    return (
      (music.baseTime = a),
      (music.baseTs = Date.now()),
      e.playing || (music.playing = !1),
      updateMusicPlayUI(),
      void updateMusicSyncStatus()
    );
  const n = music.playing;
  if (isDirectMusicItem(t)) {
    ((music.baseTime = a), (music.baseTs = Date.now()));
    if (music.currentLoadedId !== musicItemKey(t))
      loadVideoForItem(t, { autoplay: !!e.playing, start: a });
    else {
      if (e.playing && (!n || (music.directEl && music.directEl.paused))) {
        ((music.playing = !0),
          (music.bgIntent = !0),
          playDirectMedia(),
          requestMusicWakeLock(),
          notifyNativeMusicState(!0));
      } else if (
        !e.playing &&
        (n || (music.directEl && !music.directEl.paused))
      ) {
        ((music.playing = !1),
          (music.bgIntent = !1),
          pauseDirectMedia(),
          releaseMusicWakeLock(),
          syncNativeMusicState());
      } else music.playing = !!e.playing;
      const r = Number(music.directEl && music.directEl.currentTime) || 0;
      ((music.lastDrift = r - a),
        (music.lastDriftAt = Date.now()),
        Math.abs(r - a) > 1.2 &&
          music.directEl &&
          (music.directEl.currentTime = a));
    }
    (updateMusicBadges(),
      updateMusicPlayUI(),
      updateMusicSyncStatus(),
      saveMusicState());
    return;
  }
  if (
    ((music.baseTime = a),
    (music.baseTs = Date.now()),
    !music.playerReady || !music.player)
  )
    return (
      (music.playing = !!e.playing),
      e.playing && loadVideoForItem(t, { autoplay: !0, start: a }),
      updateMusicPlayUI(),
      updateMusicSyncStatus(),
      void saveMusicState()
    );
  if (music.currentLoadedId !== musicItemKey(t))
    return (
      loadVideoForItem(t, { autoplay: !!e.playing, start: a }),
      updateMusicPlayUI(),
      updateMusicSyncStatus(),
      void saveMusicState()
    );
  let c = -1;
  try {
    c = music.player.getPlayerState();
  } catch (e) {}
  if (((music.buffering = 3 === c), 3 === c || -1 === c))
    return void updateMusicSyncStatus();
  let o = 0;
  try {
    o = music.player.getDuration() || 0;
  } catch (e) {}
  if (i > 0 && o > 0 && Math.abs(i - o) > 3)
    return (
      i > 90 && o < 60
        ? setMusicLocalAd(!0)
        : o > 90 && i < 60 && applyPeerMusicAd(!0, 0, t.id),
      void updateMusicSyncStatus()
    );
  let r = 0;
  try {
    r = music.player.getCurrentTime() || 0;
  } catch (e) {}
  if (
    ((music.lastDrift = r - a),
    (music.lastDriftAt = Date.now()),
    e.playing && !n)
  ) {
    music.playing = !0;
    try {
      music.player.playVideo();
    } catch (e) {}
    requestMusicWakeLock();
    notifyNativeMusicState(!0);
  } else if (!e.playing && n) {
    music.playing = !1;
    try {
      music.player.pauseVideo();
    } catch (e) {}
    releaseMusicWakeLock();
    syncNativeMusicState();
  } else music.playing = !!e.playing;
  if (e.playing && (5 === c || 2 === c))
    try {
      music.player.playVideo();
    } catch (e) {}
  if (Math.abs(r - a) > 1.2)
    try {
      music.player.seekTo(a, !0);
    } catch (e) {}
  (updateMusicBadges(),
    updateMusicPlayUI(),
    updateMusicSyncStatus(),
    saveMusicState());
}
async function addMusicLinks(e) {
  const t = extractYouTubeIds(e),
    d = extractDirectMediaUrls(e);
  if (!t.length && !d.length)
    return void (/[?&]list=|youtube\.com\/playlist/i.test(String(e || ""))
      ? showToast(
          "Playlist link support nahi hai — ek-ek video ka link paste karo",
        )
      : showToast(
          "Link samajh nahi aaya — YouTube ya direct MP4/WebM/HLS/MP3 link paste karo",
        ));
  const a = new Set(
      music.queue.filter((e) => !isDirectMusicItem(e)).map((e) => e.videoId),
    ),
    u = new Set(
      music.queue.filter((e) => isDirectMusicItem(e)).map((e) => e.url),
    ),
    i = 0 === music.queue.length,
    n = Math.max(0, 50 - music.queue.length),
    c = t.filter((e) => !a.has(e)).slice(0, n),
    o = d
      .filter((e) => !u.has(e.url))
      .slice(0, Math.max(0, n - c.length));
  if (!c.length && !o.length)
    return void showToast("Ye song already queue me hai");
  (setMusicActivated(), hideMusicTapPrompt());
  const r = await Promise.all(c.map((e) => fetchMusicMeta(e)));
  let s = 0;
  (c.forEach((e, t) => {
    const a = r[t] || {},
      // YouTube ko official iframe player par chalayein — proxy experiments
      // (Piped/Invidious) bot-block hote hain, unreliable the.
      i = normalizeMusicItem({
        id: makeCallId(),
        source: "youtube",
        videoId: e,
        title: a.title || "YouTube video",
        thumb: a.thumb || `https://img.youtube.com/vi/${e}/hqdefault.jpg`,
        addedByRole: config.myRole,
        ts: Date.now(),
      });
    i &&
      (music.queue.push(i),
      (s += 1),
      sendMusic({ type: "music-add", item: i, updatedAt: Date.now() }));
  }),
    o.forEach((e) => {
      const t = normalizeMusicItem({
        id: makeCallId(),
        source: "direct",
        url: e.url,
        mediaType: e.mediaType,
        title: directMediaTitleFromUrl(e.url),
        thumb: directMediaThumb(),
        addedByRole: config.myRole,
        ts: Date.now(),
      });
      t &&
        (music.queue.push(t),
        (s += 1),
        sendMusic({ type: "music-add", item: t, updatedAt: Date.now() }));
    }),
    s &&
      ((music.updatedAt = Date.now()),
      music.index < 0 && (music.index = 0),
      saveMusicState(),
      renderMusicQueue(),
      updateMusicNowPlaying(),
      updateMusicPlayUI(),
      updateMusicSyncStatus(),
      showToast(
        s > 1
          ? `${s} media added`
          : o.length && !c.length
            ? "Direct media queue me add ho gaya"
            : "Song queue me add ho gaya",
      ),
      i &&
        loadMusicIndex(0, { autoplay: !0, localGesture: !0, broadcast: !0 })));
}
function loadMusicIndex(e, t) {
  const a = t || {},
    i = music.queue[e];
  if (i) {
    (clearMusicAdState(!0),
      (music.index = e),
      a.localGesture && (setMusicActivated(), hideMusicTapPrompt()),
      (music.playing = !1 !== a.autoplay),
      (music.baseTime = Math.max(0, Number(a.start) || 0)),
      (music.baseTs = Date.now()),
      (music.updatedAt = Date.now()),
      saveMusicState(),
      renderMusicQueue(),
      updateMusicNowPlaying(),
      updateMusicPlayUI(),
      loadVideoForItem(i, { autoplay: music.playing, start: music.baseTime }),
      !1 !== a.broadcast &&
        sendMusicCommand({
          type: "music-load",
          itemId: i.id,
          source: i.source,
          videoId: i.videoId,
          url: i.url,
          mediaType: i.mediaType,
          index: e,
          title: i.title,
          thumb: i.thumb,
          addedByRole: i.addedByRole,
          start: music.baseTime,
          playing: music.playing,
          updatedAt: music.updatedAt,
        }),
      music.playing
        ? (requestMusicWakeLock(), notifyNativeMusicState(!0))
        : (releaseMusicWakeLock(), syncNativeMusicState()),
      updateMusicSyncStatus());
    try {
      updateMusicMediaSession(!0);
    } catch (e) {}
    if (!isDirectMusicItem(i)) {
      try {
        resetMusicLyricsForVideo(i.videoId);
      } catch (e) {}
      try {
        fetchMusicSponsorSegments(i.videoId).catch(() => {});
      } catch (e) {}
    }
    try {
      (musicSkipBtn &&
        (musicSkipBtn.classList.add("hidden"),
        (musicSkipBtn.style.display = "none")),
        musicSponsorNote &&
          (musicSponsorNote.classList.add("hidden"),
          (musicSponsorNote.style.display = "none")));
    } catch (e) {}
  }
}
function musicNext(e) {
  if (!music.queue.length) return;
  const t = music.index + (e ? -1 : 1);
  t < 0 ||
    (t >= music.queue.length
      ? showToast("Queue khatam")
      : loadMusicIndex(t, { autoplay: !0, localGesture: !0, broadcast: !0 }));
}
function removeMusicItem(e) {
  const t = music.queue.findIndex((t) => t.id === e);
  if (t < 0) return;
  const a = t === music.index;
  if (
    (a && clearMusicAdState(!0),
    music.queue.splice(t, 1),
    music.index > t
      ? (music.index -= 1)
      : music.index === t &&
        (music.index = Math.min(t, music.queue.length - 1)),
    (music.updatedAt = Date.now()),
    saveMusicState(),
    renderMusicQueue(),
    updateMusicNowPlaying(),
    updateMusicPlayUI(),
    sendMusic({ type: "music-remove", id: e, updatedAt: music.updatedAt }),
    a)
  )
    if (music.queue.length)
      loadMusicIndex(Math.min(t, music.queue.length - 1), {
        autoplay: !0,
        localGesture: !0,
        broadcast: !0,
      });
    else {
      if (
        ((music.index = -1),
        (music.playing = !1),
        (music.baseTime = 0),
        (music.currentLoadedId = null),
        music.playerReady && music.player)
      )
        try {
          music.player.stopVideo();
        } catch (e) {}
      unloadDirectMedia();
      (releaseMusicWakeLock(),
        syncNativeMusicState(),
        saveMusicState(),
        renderMusicQueue(),
        updateMusicNowPlaying(),
        updateMusicPlayUI(),
        updateMusicSyncStatus());
    }
}
function clearMusicQueue() {
  if (
    ((music.queue = []),
    (music.index = -1),
    (music.playing = !1),
    (music.baseTime = 0),
    (music.currentLoadedId = null),
    (music.updatedAt = Date.now()),
    music.playerReady && music.player)
  )
    try {
      music.player.stopVideo();
    } catch (e) {}
  unloadDirectMedia();
  (releaseMusicWakeLock(),
    syncNativeMusicState(),
    saveMusicState(),
    renderMusicQueue(),
    updateMusicNowPlaying(),
    updateMusicPlayUI(),
    updateMusicSyncStatus(),
    sendMusic({ type: "music-clear", updatedAt: music.updatedAt }),
    showToast("Queue clear"));
}
function stopMusicPlayback(e) {
  const t = currentMusicTime();
  if (
    ((music.playing = !1),
    (music.bgIntent = !1),
    (music.baseTime = t),
    (music.baseTs = Date.now()),
    music.playerReady && music.player)
  )
    try {
      music.player.pauseVideo();
    } catch (e) {}
  pauseDirectMedia();
  if (
    (releaseMusicWakeLock(),
    syncNativeMusicState(),
    updateMusicPlayUI(),
    updateMusicSyncStatus(),
    saveMusicState(),
    e)
  ) {
    const e = currentMusicItem();
    sendMusicCommand({
      type: "music-pause",
      time: t,
      index: music.index,
      itemId: e ? e.id : "",
      updatedAt: music.updatedAt,
    });
  }
}
function maybePromptMusicRoom() {
  isMusicActivated() ||
    musicRoomActive() ||
    (currentCall
      ? showToast("Friend ne music lagaya — in-call music icon dabao")
      : openMusicRoom().catch(() => {}));
}
function focusTvOverlay(root, preferred) {
  if (!document.documentElement.classList.contains("tv-mode") || !root) return;
  requestAnimationFrame(() => {
    try {
      const candidates = root.querySelectorAll(
        'button:not([disabled]), a[href], input:not([type="hidden"]), select, textarea, [tabindex="0"]'
      );
      const visible = (el) => el && el.offsetParent !== null && !el.disabled;
      const target = visible(preferred)
        ? preferred
        : Array.from(candidates).find(visible);
      if (!target || typeof target.focus !== "function") return;
      target.focus({ preventScroll: true });
      if (target.scrollIntoView) target.scrollIntoView({ block: "nearest" });
    } catch (e) {}
  });
}
async function openMusicRoom() {
  try {
    unlockMusicAutoplay();
  } catch (e) {}
  (musicRoom.classList.remove("hidden"),
    (musicRoom.style.display = "flex"),
    requestAnimationFrame(() => {
      musicRoom.classList.remove("music-room-minimized");
      try {
        updateMusicPip();
      } catch (e) {}
    }));
  focusTvOverlay(musicRoom, closeMusicBtn);
  try {
    updateMusicPip();
  } catch (e) {}
  (renderMusicQueue(),
    updateMusicNowPlaying(),
    updateMusicPlayUI(),
    updateMusicSyncStatus());
  const e = currentMusicItem();
  if (e && isDirectMusicItem(e)) {
    music.currentLoadedId !== musicItemKey(e) &&
      loadVideoForItem(e, { autoplay: music.playing, start: music.baseTime });
  } else {
    ensureMusicPlayer().catch(() => {});
    e &&
      music.playerReady &&
      music.currentLoadedId !== musicItemKey(e) &&
      !music.pending &&
      loadVideoForItem(e, { autoplay: music.playing, start: music.baseTime });
  }
  (peer &&
      peerReady &&
      ensureChatConnection(2500)
        .then(() => {
          (sendMusic({ ...musicHelloPayload(), request: !0 }),
            updateMusicSyncStatus());
        })
        .catch(() => {}),
    music.playing && requestMusicWakeLock(),
    startMusicProgressLoop());
  try {
    (musicSearchResults && musicSearchResults.dataset.loaded) ||
      (musicSearchResults && (musicSearchResults.dataset.loaded = "1"),
      musicSearchInput &&
        !musicSearchInput.value &&
        (musicSearchInput.value = "Hindi trending songs"),
      searchYouTube("Hindi trending songs").catch(() => {}));
  } catch (e) {}
}
function closeMusicRoom() {
  music.playing
    ? (musicRoom.classList.add("music-room-minimized"),
      showToast("Music chalta rahega — music icon se wapas aao"))
    : (musicRoom.classList.add("hidden"),
      (musicRoom.style.display = "none"),
      musicRoom.classList.remove("music-room-minimized"));
  try {
    updateMusicPip();
  } catch (e) {}
}
function leaveMusicRoom() {
  (stopMusicPlayback(!0),
    musicRoom.classList.add("hidden"),
    (musicRoom.style.display = "none"),
    musicRoom.classList.remove("music-room-minimized"));
  try {
    updateMusicPip();
  } catch (e) {}
  showToast("Music paused — queue saved");
}
function switchMusicRoom() {
  if ((releaseMusicWakeLock(), syncNativeMusicState(), music.playerReady && music.player))
    try {
      music.player.stopVideo();
    } catch (e) {}
  unloadDirectMedia();
  ((music.queue = []),
    (music.index = -1),
    (music.playing = !1),
    (music.baseTime = 0),
    (music.updatedAt = 0),
    (music.rev = 0),
    (music.revBy = null),
    (music.volRev = 0),
    (music.volBy = null),
    (musicHelloAt = 0),
    (music.currentLoadedId = null),
    (music.pending = null),
    hideMusicTapPrompt(),
    loadMusicState(),
    renderMusicQueue(),
    updateMusicNowPlaying(),
    updateMusicPlayUI(),
    updateMusicSyncStatus());
}
async function requestMusicWakeLock() {
  // In the APK the native MusicService holds a partial wake lock, which keeps
  // the CPU/WebView alive without forcing the screen to stay on.
  try {
    const n = window.DuoCallNative;
    if (n && "function" == typeof n.setMusicActive) return;
  } catch (e) {}
  if ("wakeLock" in navigator && !musicWakeLock)
    try {
      ((musicWakeLock = await navigator.wakeLock.request("screen")),
        musicWakeLock.addEventListener("release", () => {
          musicWakeLock = null;
        }));
    } catch (e) {}
}
function releaseMusicWakeLock() {
  if (musicWakeLock) {
    try {
      musicWakeLock.release();
    } catch (e) {}
    musicWakeLock = null;
  }
}
function startMusicProgressLoop() {
  musicProgressTimer ||
    (musicProgressTimer = setInterval(() => {
      const e = currentMusicItem();
      if (isDirectMusicItem(e)) {
        if (music.directEl)
          try {
            updateMusicProgress(
              music.directEl.currentTime || 0,
              music.directEl.duration || 0,
            );
          } catch (e) {}
        return;
      }
      if (music.playerReady && music.player)
        try {
          (updateMusicProgress(
            music.player.getCurrentTime() || 0,
            music.player.getDuration() || 0,
          ),
            inspectMusicAd());
        } catch (e) {}
    }, 500));
}
function startMusicHeartbeat() {
  musicHeartbeatTimer ||
    (musicHeartbeatTimer = setInterval(() => {
      if (!music.queue.length) return;
      if (music.revBy !== musicClientId) return;
      const e = currentMusicItem();
      if (!e) return;
      if (!isDirectMusicItem(e) && (!music.playerReady || !music.player))
        return;
      let t = 0;
      try {
        t = musicMediaDuration();
      } catch (e) {}
      sendMusic({
        type: "music-sync",
        rev: music.rev,
        revBy: music.revBy,
        itemId: e.id,
        index: music.index,
        playing: !!music.playing,
        time: currentMusicTime(),
        duration: t,
        volume: music.volume,
        muted: music.muted,
        volRev: music.volRev,
        volBy: music.volBy || musicClientId,
      });
    }, 4e3));
}
function bindCameraSourceChips(e, t) {
  e &&
    e.addEventListener("click", (e) => {
      const a =
        e.target && e.target.closest
          ? e.target.closest(".camera-source-chip")
          : null;
      if (!a) return;
      const i = a.dataset.camera;
      if ("device" === i)
        return cameraDevices.length
          ? void (t && t.value
              ? selectCamera("device", t.value)
              : (t && t.classList.remove("hidden"),
                showToast("Other camera select karo")))
          : void showToast("Koi extra camera nahi mila");
      selectCamera(i, "");
    });
}
function bindCameraQualityChips(e) {
  e &&
    e.addEventListener("click", (e) => {
      const t =
        e.target && e.target.closest
          ? e.target.closest(".camera-quality-chip")
          : null;
      t && setCameraQuality(t.dataset.quality);
    });
}
function skipMusicSeconds(e) {
  if (!currentMusicItem()) {
    try {
      showToast("Pehle song chuno");
    } catch (e) {}
    return;
  }
  try {
    music.adWait &&
      music.adWaitAt &&
      Date.now() - music.adWaitAt > 75e3 &&
      clearMusicAdState(!0);
  } catch (e) {}
  const t = Math.max(0, currentMusicTime() + e);
  if (music.adWait)
    try {
      showToast("Ad ke baad aaram se seek kar sakte ho");
    } catch (e) {}
  else seekMusicTo(t);
}
(btnStartVoiceCall.addEventListener("click", () => startCall(!1)),
  btnStartVideoCall.addEventListener("click", () => startCall(!0)),
  btnAcceptCall.addEventListener("click", acceptIncomingCall),
  btnDeclineCall.addEventListener("click", () =>
    declineIncomingCall("Call declined"),
  ),
  btnEndCall.addEventListener("click", () => endCall(!1)),
  // More sheet toggle — extra tools stay out of the primary call toolbar.
  (() => {
    const panel = document.getElementById("callMorePanel"),
      more = document.getElementById("btnCallMore"),
      icon = document.getElementById("callMoreIcon");
    more &&
      more.addEventListener("click", () => {
        if (!panel) return;
        const opening = panel.classList.contains("hidden");
        panel.classList.toggle("hidden", !opening);
        if (icon)
          icon.className = opening
            ? "fa-solid fa-ellipsis-vertical"
            : "fa-solid fa-ellipsis";
      });
  })(),
  btnCancelCall.addEventListener("click", cancelOutgoingCall),
  btnToggleMic.addEventListener("click", toggleMic),
  btnToggleCam.addEventListener("click", toggleAudioOnly),
  btnFlipCam.addEventListener("click", flipCamera),
  shareLinkBtn.addEventListener("click", copyInviteLink),
  copyPairCodeBtn && copyPairCodeBtn.addEventListener("click", copyPairCode),
  pairFriendBtn && pairFriendBtn.addEventListener("click", pairWithFriend),
  registerNumberBtn && registerNumberBtn.addEventListener("click", registerMyNumber),
  dialNumberBtn && dialNumberBtn.addEventListener("click", callByNumber),
  dialNumberInput && dialNumberInput.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") callByNumber();
  }),
  historyBtn.addEventListener("click", () => {
    (renderHistory(),
      historyModal.classList.remove("hidden"),
      focusTvOverlay(historyModal, closeHistoryModal));
  }),
  closeHistoryModal.addEventListener("click", () =>
    historyModal.classList.add("hidden"),
  ),
  clearHistoryBtn.addEventListener("click", () => {
    (saveHistory([]), renderHistory(), showToast("Call history cleared"));
  }),
  historyModal.addEventListener("click", (e) => {
    e.target === historyModal && historyModal.classList.add("hidden");
  }),
  btnToggleSpeaker.addEventListener("click", toggleSpeaker),
  btnOpenEffects.addEventListener("click", () => {
    (updateEffectChips(),
      updateCameraUI(),
      refreshCameraDevices(),
      effectsPanel.classList.remove("hidden"),
      focusTvOverlay(effectsPanel, closeEffectsPanel));
  }),
  closeEffectsPanel.addEventListener("click", () =>
    effectsPanel.classList.add("hidden"),
  ),
  applyEffectsBtn.addEventListener("click", () =>
    effectsPanel.classList.add("hidden"),
  ),
  effectsPanel.addEventListener("click", (e) => {
    e.target === effectsPanel && effectsPanel.classList.add("hidden");
  }),
  btnSnapshot.addEventListener("click", takeSnapshot),
  filterChips.querySelectorAll(".filter-chip").forEach((e) => {
    e.addEventListener("click", () => setVideoFilter(e.dataset.filter));
  }),
  voiceChips.querySelectorAll(".voice-chip").forEach((e) => {
    e.addEventListener("click", () => setVoiceEffect(e.dataset.voice));
  }),
  bindCameraSourceChips(cameraSourceChips, cameraDeviceSelect),
  bindCameraSourceChips(cameraTestSourceChips, cameraTestDeviceSelect),
  bindCameraQualityChips(cameraQualityChips),
  bindCameraQualityChips(cameraTestQualityChips),
  cameraDeviceSelect &&
    cameraDeviceSelect.addEventListener("change", () => {
      cameraDeviceSelect.value
        ? selectCamera("device", cameraDeviceSelect.value)
        : selectCamera("front", "");
    }),
  cameraTestDeviceSelect &&
    cameraTestDeviceSelect.addEventListener("change", () => {
      cameraTestDeviceSelect.value
        ? selectCamera("device", cameraTestDeviceSelect.value)
        : selectCamera("front", "");
    }),
  torchToggleBtn && torchToggleBtn.addEventListener("click", toggleTorch),
  cameraTestTorchBtn &&
    cameraTestTorchBtn.addEventListener("click", toggleCameraTestTorch),
  openCameraTestBtn &&
    openCameraTestBtn.addEventListener("click", openCameraTest),
  closeCameraTestBtn &&
    closeCameraTestBtn.addEventListener("click", closeCameraTest),
  cameraTestDoneBtn &&
    cameraTestDoneBtn.addEventListener("click", closeCameraTest),
  cameraTestModal &&
    cameraTestModal.addEventListener("click", (e) => {
      e.target === cameraTestModal && closeCameraTest();
    }),
  navigator.mediaDevices &&
    "function" == typeof navigator.mediaDevices.addEventListener &&
    navigator.mediaDevices.addEventListener("devicechange", () => {
      refreshCameraDevices();
    }),
  chatBtn.addEventListener("click", openChat),
  closeChatBtn.addEventListener("click", closeChat),
  btnSendChat.addEventListener("click", sendChatMessage),
  btnEmoji.addEventListener("click", () =>
    emojiPanel.classList.toggle("hidden"),
  ),
  chatInput.addEventListener("keydown", (e) => {
    "Enter" === e.key && (e.preventDefault(), sendChatMessage());
  }),
  chatInput.addEventListener("input", () => {
    notifyTyping();
    syncComposerToggle();
  }),
  (emojiGrid.innerHTML = CHAT_EMOJIS.map(
    (e) =>
      `<button type="button" class="emoji-btn text-xl leading-none py-1.5 rounded-lg hover:bg-zinc-800 active:scale-90 transition" data-emoji="${e}">${e}</button>`,
  ).join("")),
  emojiGrid.addEventListener("click", (e) => {
    const t = e.target.closest(".emoji-btn");
    t && t.dataset.emoji && insertEmoji(t.dataset.emoji);
  }),
  clearChatBtn.addEventListener("click", () => {
    (saveChatHistory([]),
      renderChat(),
      mediaClear(),
      closePhotoViewer(),
      showToast("Chat cleared"));
  }),
  musicTopBtn.addEventListener("click", () => {
    openMusicRoom().catch(() => {});
  }),
  musicCallBtn.addEventListener("click", () => {
    openMusicRoom().catch(() => {});
  }),
  closeMusicBtn.addEventListener("click", closeMusicRoom),
  musicLeaveBtn.addEventListener("click", leaveMusicRoom),
  musicResyncBtn.addEventListener("click", () => {
    requestMusicResync("manual");
  }),
  musicDirectFileBtn.addEventListener("click", () => {
    const input = prompt("Direct MP3/MP4 link ya Google Drive file ID paste karo:\n(Udaharan: https://.../song.mp3 ya Drive ka file ID)");
    if (input && input.trim()) {
      addDirectFile(input.trim(), "", "");
    }
  }),
  musicPlayBtn.addEventListener("click", toggleMusicPlayback),
  musicPrevBtn.addEventListener("click", () => musicNext(!0)),
  musicNextBtn.addEventListener("click", () => musicNext(!1)),
  musicBack5Btn &&
    musicBack5Btn.addEventListener("click", () => {
      try {
        skipMusicSeconds(-5);
      } catch (e) {}
    }),
  musicFwd5Btn &&
    musicFwd5Btn.addEventListener("click", () => {
      try {
        skipMusicSeconds(5);
      } catch (e) {}
    }),
  musicMuteBtn.addEventListener("click", toggleMusicMute),
  musicClearBtn.addEventListener("click", clearMusicQueue));
const submitMusicLink = () => {
  const e = musicLinkInput.value || "";
  e.trim()
    ? ((musicLinkInput.value = ""), addMusicLinks(e).catch(() => {}))
    : showToast("YouTube ya direct media link paste karo");
};
(musicAddBtn.addEventListener("click", submitMusicLink),
  musicLinkInput.addEventListener("keydown", (e) => {
    "Enter" === e.key && (e.preventDefault(), submitMusicLink());
  }),
  musicSearchBtn &&
    musicSearchBtn.addEventListener("click", scheduleMusicSearch),
  musicSearchInput &&
    musicSearchInput.addEventListener("keydown", (e) => {
      "Enter" === e.key && (e.preventDefault(), scheduleMusicSearch());
    }),
  musicSearchResults &&
    musicSearchResults.addEventListener("click", (e) => {
      try {
        const t =
          e.target && e.target.closest
            ? e.target.closest(".music-search-add")
            : null;
        if (t && t.dataset && t.dataset.videoId)
          return (
            e.stopPropagation(),
            addMusicVideo(
              t.dataset.videoId,
              t.dataset.title || "YouTube video",
              t.dataset.thumb || "",
            ).catch(() => {}),
            void showToast("Song queue me add ho gaya")
          );
        const a =
          e.target && e.target.closest
            ? e.target.closest(".music-search-card")
            : null;
        if (a && a.dataset && a.dataset.videoId)
          return void addMusicVideoAndPlay(
            a.dataset.videoId,
            a.dataset.title || "YouTube video",
            a.dataset.thumb || "",
          ).catch(() => {});
      } catch (e) {}
    }));
try {
  const e = document.getElementById("musicChipRow");
  e &&
    e.addEventListener("click", (t) => {
      const a =
        t.target && t.target.closest ? t.target.closest(".music-chip") : null;
      if (!a || !a.dataset || !a.dataset.chipQ) return;
      const i = a.dataset.chipQ;
      musicSearchInput && (musicSearchInput.value = i);
      document.getElementById("musicRefreshBrowseBtn");
      searchYouTube(i).catch(() => {});
      try {
        (e.querySelectorAll(".music-chip").forEach((e) => {
          (e.classList.remove("bg-emerald-600", "text-white"),
            e.classList.add("bg-zinc-800"));
        }),
          a.classList.remove("bg-zinc-800"),
          a.classList.add("bg-emerald-600", "text-white"));
      } catch (e) {}
    });
  const t = [
    "Hindi trending songs",
    "Latest Hindi songs 2026",
    "New Bollywood hits",
    "Trending Hindi music",
    "Viral Hindi songs",
    "Fresh Hindi songs 2026",
    "Hindi hits this week",
    "Top Hindi songs right now",
    "New Hindi bollywood songs",
    "Hindi songs latest release",
  ];
  let a = 0;
  try {
    const e = document.getElementById("musicRefreshBrowseBtn");
    e &&
      e.addEventListener("click", () => {
        a = (a + 1) % t.length;
        const i = t[a];
        try {
          musicSearchInput && (musicSearchInput.value = i);
        } catch (e) {}
        try {
          e.querySelector("i").classList.add("fa-spin");
        } catch (e) {}
        ((musicSearchNoCache = Date.now()),
          searchYouTube(i).catch(() => {}),
          setTimeout(() => {
            try {
              e.querySelector("i").classList.remove("fa-spin");
            } catch (e) {}
          }, 1500));
      });
  } catch (e) {}
} catch (e) {}
(musicLyricsBtn &&
  musicLyricsBtn.addEventListener("click", () => {
    try {
      setMusicLyricsOpen(!musicLyricsOpen);
    } catch (e) {}
  }),
  musicSkipBtn &&
    musicSkipBtn.addEventListener("click", () => {
      try {
        const e = currentMusicItem();
        if (!e || isDirectMusicItem(e)) return;
        const t = currentMusicTime(),
          a = currentSponsorSegment(e.videoId, t);
        if (a) return void seekMusicTo(a.end + 0.5);
        const i = (musicSponsorCache.get(e.videoId) || []).find(
          (e) => e.start > t,
        );
        i && seekMusicTo(i.end + 0.5);
      } catch (e) {}
    }));
try {
  setupMusicMediaSessionHandlers();
} catch (e) {}
function resumeAudioContexts() {
  const e = [
      audioProcessingContext,
      voiceProcessingContext,
      visualizerContext,
    ].filter((e) => e && "suspended" === e.state),
    t = () => {
      hdVoicePending &&
        !0 === config.studioAudio &&
        currentCall &&
        ((hdVoicePending = !1), applyHdVoiceLive());
    };
  e.length
    ? Promise.all(
        e.map((e) => {
          try {
            return e.resume();
          } catch (e) {
            return Promise.resolve();
          }
        }),
      )
        .then(t)
        .catch(t)
    : t();
}
(musicSeek.addEventListener("input", () => {
  ((music.seekDragging = !0),
    musicTimeNow &&
      (musicTimeNow.innerText = formatMusicTime(Number(musicSeek.value) || 0)));
}),
  musicSeek.addEventListener("change", () => {
    ((music.seekDragging = !1), seekMusicTo(Number(musicSeek.value) || 0));
  }),
  musicVolume.addEventListener("input", () => {
    setMusicVolume(Number(musicVolume.value) || 0);
  }),
  musicVolume.addEventListener("change", () => {
    flushMusicVolumeSend();
  }),
  musicTapBtn.addEventListener("click", () => {
    (unlockMusicAutoplay(), hideMusicTapPrompt());
    const e = currentMusicItem();
    if (!e) return;
    const t = Math.max(0, music.baseTime || 0),
      a = isDirectMusicItem(e);
    if (a) {
      music.currentLoadedId === musicItemKey(e)
        ? (seekMusicPlayer(t), music.playing && playDirectMedia())
        : loadVideoForItem(e, { autoplay: music.playing, start: t });
    } else if (
      music.playerReady &&
      music.player &&
      music.currentLoadedId === musicItemKey(e)
    ) {
      if ((seekMusicPlayer(t), music.playing)) {
        try {
          music.player.playVideo();
        } catch (e) {}
        setTimeout(() => {
          try {
            tryUnmuteMusicPlayer();
          } catch (e) {}
        }, 500);
      }
    } else loadVideoForItem(e, { autoplay: music.playing, start: t });
    (requestMusicWakeLock(),
      music.playing && !a && verifyMusicStarted(),
      updateMusicSyncStatus());
  }),
  musicUnmuteBubble.addEventListener("click", () => {
    (setMusicActivated(), tryUnmuteMusicPlayer(), hideMusicUnmuteBubble());
  }),
  musicQueueList.addEventListener("click", (e) => {
    const t = e.target.closest(".music-queue-play");
    if (t)
      return void loadMusicIndex(Number(t.dataset.index), {
        autoplay: !0,
        localGesture: !0,
        broadcast: !0,
      });
    const a = e.target.closest(".music-queue-remove");
    a && removeMusicItem(a.dataset.id);
  }),
  document.addEventListener("visibilitychange", () => {
    ("visible" === document.visibilityState &&
      presenceEnabled &&
      !hasOpenPresenceConn() &&
      ensurePresenceConnection(),
      "visible" === document.visibilityState &&
        music.playing &&
        requestMusicWakeLock(),
      "visible" === document.visibilityState &&
        nativeMusicMode() &&
        setTimeout(() => {
          try {
            const s = window.DuoCallMusicGetState();
            if (s && s !== "{}") window.DuoCallNativeMusicStateFromNative(s);
          } catch (e) {}
        }, 120),
      resumeMusicIfNeeded());
  }),
  window.addEventListener("duocall-pip", (e) => {
    try {
      const on =
        e && e.detail && "on" in e.detail ? e.detail.on : e && e.dcPipOn;
      if (on === !1) setTimeout(() => resumeMusicIfNeeded(), 120);
    } catch (err) {}
  }),
  updateChatBadge(),
  setupSwipeAnswer(),
  updateEffectChips(),
  enableNotificationsBtn.addEventListener("click", requestNotifications),
  installAppBtn.addEventListener("click", async () => {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      try {
        await deferredInstallPrompt.userChoice;
      } catch (e) {}
      ((deferredInstallPrompt = null), installAppBtn.classList.add("hidden"));
    }
  }),
  window.addEventListener("beforeinstallprompt", (e) => {
    (e.preventDefault(),
      (deferredInstallPrompt = e),
      installAppBtn.classList.remove("hidden"));
  }),
  window.addEventListener("appinstalled", () => {
    ((deferredInstallPrompt = null),
      installAppBtn.classList.add("hidden"),
      showToast("DuoCall installed"));
  }),
  window.addEventListener("offline", () => {
    ((wasOffline = !0),
      (networkCallWeak = !1),
      refreshNetworkBanner(),
      currentCall &&
        ((callStateLabel.innerText = "Waiting for network..."),
        markCallUnstable()));
  }),
  document.addEventListener("visibilitychange", () => {
    if ("visible" !== document.visibilityState) return;
    if (!currentCall) return;
    (requestCallWakeLock(), startCallKeepAlive(), startMicWatchdog());
    const e = localStream && localStream.getAudioTracks()[0];
    e && "ended" === e.readyState && recoverMicTrack();
  }),
  window.addEventListener("online", () => {
    ((networkConnWeak = connectionIsWeak()),
      wasOffline
        ? ((wasOffline = !1), showNetworkRecovered())
        : refreshNetworkBanner(),
      (currentCall || reconnectState) &&
        (reconnectState
          ? ((callStateLabel.innerText = "Reconnecting..."),
            reconnectState.initiator
              ? scheduleReconnect(600)
              : requestCallerReconnect())
          : callConnected || onCallNetworkTrouble(currentCall)));
  }),
  toggleSetupModal.addEventListener("click", () => {
    (setupModal.classList.remove("hidden"),
      refreshNativeAudioStatus(),
      dcShowApkVersion(),
      refreshPairUI(),
      refreshNumberUI(),
      focusTvOverlay(setupModal, closeSetupModal));
  }),
  closeSetupModal.addEventListener("click", () =>
    setupModal.classList.add("hidden"),
  ),
  roleMeBtn.addEventListener("click", () => {
    ((config.myRole = "user1"),
      (config.roleSource = "manual"),
      saveConfig(),
      updateRoleUI(),
      syncPushSubscription(),
      resetRoleRecovery(),
      schedulePeerRestart(250));
  }),
  roleFriendBtn.addEventListener("click", () => {
    ((config.myRole = "user2"),
      (config.roleSource = "manual"),
      saveConfig(),
      updateRoleUI(),
      syncPushSubscription(),
      resetRoleRecovery(),
      schedulePeerRestart(250));
  }),
  saveSetupBtn.addEventListener("click", () => {
    sharedRoomKey.value.trim()
      ? ((config.roomKey = sanitizeRoomKey(sharedRoomKey.value)),
        (() => {
          const e = document.getElementById("autoRoleToggle");
          config.autoRole = e ? !!e.checked : !0;
        })(),
        (sharedRoomKey.value = config.roomKey),
        saveConfig(),
        switchMusicRoom(),
        setupModal.classList.add("hidden"),
        resetRoleRecovery(),
        schedulePeerRestart(200),
        syncPushSubscription())
      : showToast("Please enter a room key");
  }),
  audioRouteSelect &&
    audioRouteSelect.addEventListener("change", () => {
      const v = audioRouteSelect.value;
      config.audioRoute = ["auto", "bt", "phone", "speaker"].includes(v)
        ? v
        : "auto";
      (saveConfig(),
        sendNativeAudioRoute(),
        setTimeout(refreshNativeAudioStatus, 250),
        showToast(
          "Call audio: " +
            ("bt" === config.audioRoute
              ? "Bluetooth"
              : "speaker" === config.audioRoute
                ? "Speaker"
                : "phone" === config.audioRoute
                  ? "Phone / Earpiece"
                  : "Auto"),
        ));
    }),
  retryBtBtn &&
    retryBtBtn.addEventListener("click", () => {
      const n = window.DuoCallNative;
      n && "function" == typeof n.retryBluetooth
        ? (n.retryBluetooth(),
          showToast("Bluetooth retry..."),
          setTimeout(refreshNativeAudioStatus, 400))
        : showToast("Bluetooth retry sirf APK me available hai");
    }),
  hdVoiceBtn.addEventListener("click", async () => {
    if (!0 !== config.studioAudio && isNativeBtActive())
      return void showToast("HD Voice Bluetooth par off — SCO narrowband");
    ((config.studioAudio = !0 !== config.studioAudio),
      (config.hdVoiceSeq = (Number(config.hdVoiceSeq) || 0) + 1),
      (config.hdVoiceTs = Date.now()),
      (config.hdVoiceBy = musicClientId),
      saveConfig(),
      updateHdVoiceUI());
    const t = await applyHdVoiceLive();
    config.studioAudio
      ? showToast(
          t
            ? "HD Voice ON (this phone)"
            : "HD Voice ON — mic processing unavailable, tap HD again",
        )
      : showToast("HD Voice OFF");
  }),
  document.addEventListener("pointerdown", resumeAudioContexts, {
    passive: !0,
  }),
  document.addEventListener("touchstart", resumeAudioContexts, { passive: !0 }),
  keepAwakeBtn.addEventListener("click", () => {
    ((config.keepScreenAwake = !1 === config.keepScreenAwake),
      saveConfig(),
      updateKeepAwakeUI(),
      config.keepScreenAwake && currentCall && requestCallWakeLock(),
      config.keepScreenAwake || releaseCallWakeLock(),
      showToast(
        config.keepScreenAwake ? "Screen awake on call" : "Screen awake off",
      ));
  }),
  btnSimulateIncoming.addEventListener("click", () => {
    currentCall || reconnectState
      ? showToast(
          reconnectState ? "Still reconnecting..." : "Already in a call",
        )
      : (closeCameraTest(),
        setupModal.classList.add("hidden"),
        (() => { try { showActiveCall(); } catch (err) {} })(),
        showIncomingUi(),
        (callStateLabel.innerText = "Incoming call..."),
        playRingtone(),
        showIncomingNotification());
  }),

  btnTestNativeRing &&
    btnTestNativeRing.addEventListener("click", () => {
      const duo = window.DuoCallNative;
      if (!duo || typeof duo.testRing !== "function") return;
      if (btnTestNativeRing.classList.contains("ringing")) {
        duo.stopRing();
        btnTestNativeRing.classList.remove("ringing");
        btnTestNativeRing.innerHTML =
          '<i class="fa-solid fa-phone mr-1"></i> Test Background Ring (native)';
      } else {
        duo.testRing();
        btnTestNativeRing.classList.add("ringing");
        btnTestNativeRing.innerHTML =
          '<i class="fa-solid fa-stop-circle mr-1"></i> Stop Test Ring';
      }
    }),

  btnBackgroundFix &&
    btnBackgroundFix.addEventListener("click", () => {
      const duo = window.DuoCallNative;
      if (duo && typeof duo.openBackgroundSettings === "function")
        duo.openBackgroundSettings();
      else showToast("APK me ye button nahi — browser se test karo");
    }),

  // Android 14+ full-screen incoming call permission (background calls).
  (() => {
    const row = document.getElementById("moreFullScreen"),
      label = document.getElementById("fullScreenStatus");
    const refresh = () => {
      const duo = window.DuoCallNative;
      const allowed =
        !duo || typeof duo.fullScreenIntentAllowed !== "function"
          ? !0
          : !!duo.fullScreenIntentAllowed();
      if (label)
        label.textContent = allowed
          ? "Full-screen calls: On"
          : "Full-screen calls: Tap to allow";
    };
    window.DuoCallRefreshFullScreenStatus = refresh;
    refresh();
    row &&
      row.addEventListener("click", () => {
        const duo = window.DuoCallNative;
        if (duo && typeof duo.openFullScreenIntentSettings === "function")
          duo.openFullScreenIntentSettings();
        else showToast("Full-screen calls need the Android app");
      });
  })(),

  window.addEventListener("load", () => {
    (checkUrlParams(),
      refreshPairUI(),
      refreshNumberUI(),
      loadMusicState(),
      renderMusicQueue(),
      updateMusicNowPlaying(),
      updateMusicPlayUI(),
      updateMusicSyncStatus(),
      startMusicHeartbeat(),
      setupPipDrag(),
      setupChatPipDrag(),
      setupFloatingPipDrag(musicPip),
      initNetworkBanner(),
      initPeer(),
      initCameraStability(),
      updateNotificationStatus(),
      "serviceWorker" in navigator &&
        ("function" == typeof navigator.serviceWorker.addEventListener &&
          navigator.serviceWorker.addEventListener(
            "message",
            handleServiceWorkerMessage,
          ),
        navigator.serviceWorker
          .register("./sw.js?v=147")
          .then(() => syncPushSubscription())
          .catch((e) => {
            console.warn("Service worker registration failed:", e);
          })));
  }));

/* ---------------- Internet Radio (screen-off friendly) ---------------- */
let radioAudio = null,
  radioState = { station: null, playing: !1, loading: !1 },
  radioReqId = 0,
  radioUiReady = !1,
  radioWantPlay = !1,
  radioBanner = null,
  radioBannerTimer = null;

function radioEl(e) {
  return document.getElementById(e);
}
function radioClock() {
  return new Date().toTimeString().slice(0, 8);
}
function radioSyncStatus(e) {
  try {
    const t = radioEl("radioSyncState");
    t &&
      ((t.textContent = e),
      (t.style.opacity = "1"),
      setTimeout(() => {
        t.style.opacity = "0.55";
      }, 4e3));
  } catch (e) {}
}
function updateRadioUI() {
  try {
    const e = radioEl("radioNow"),
      t = radioEl("radioPlayIcon"),
      a = radioEl("radioLiveBadge");
    if (e)
      if (radioState.station) {
        (e.classList.remove("hidden"), (e.style.display = "flex"));
        const a = radioEl("radioNowTitle"),
          i = radioEl("radioNowMeta"),
          n = [
            radioState.station.country,
            radioState.station.codec,
            radioState.station.bitrate
              ? radioState.station.bitrate + "kbps"
              : "",
          ]
            .filter(Boolean)
            .join(" • ");
        (a && (a.innerText = radioState.station.name || "Radio"),
          i && (i.innerText = n || "LIVE radio"));
      } else (e.classList.add("hidden"), (e.style.display = "none"));
    (t &&
      (t.className = radioState.loading
        ? "fa-solid fa-spinner fa-spin text-sm"
        : radioState.playing
          ? "fa-solid fa-pause text-sm"
          : "fa-solid fa-play text-sm"),
      a &&
        (radioState.playing
          ? a.classList.remove("hidden")
          : a.classList.add("hidden")));
  } catch (e) {}
}
function radioShowJoinBanner() {
  if (radioBanner || !radioState.station) return;
  try {
    const e = document.createElement("div");
    ((e.id = "radioJoinBanner"),
      (e.style.cssText =
        "position:fixed;left:12px;right:12px;bottom:20px;z-index:99999;display:flex;align-items:center;gap:10px;padding:12px 14px;border-radius:16px;background:linear-gradient(135deg,#065f46,#0f766e);color:#fff;box-shadow:0 12px 34px rgba(0,0,0,.55);font:600 13px/1.35 system-ui,-apple-system,sans-serif;cursor:pointer"));
    const t = document.createElement("span");
    ((t.style.cssText =
      "flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"),
      (t.textContent =
        "🎧 " + (radioState.station.name || "Radio") + " — tap to listen"));
    const a = document.createElement("span");
    ((a.style.cssText =
      "flex-shrink:0;padding:7px 14px;border-radius:999px;background:#fff;color:#065f46;font-weight:800;font-size:12px"),
      (a.textContent = "▶ Play"));
    (e.appendChild(t),
      e.appendChild(a),
      e.addEventListener("click", (e) => {
        (e.preventDefault(), radioResumeNow());
      }),
      document.body.appendChild(e),
      (radioBanner = e),
      radioBannerTimer && clearTimeout(radioBannerTimer),
      (radioBannerTimer = setTimeout(radioHideBanner, 2e4)));
  } catch (e) {}
}
function radioHideBanner() {
  try {
    (radioBanner && radioBanner.remove(),
      (radioBanner = null),
      radioBannerTimer && clearTimeout(radioBannerTimer),
      (radioBannerTimer = null));
  } catch (e) {}
}
async function radioResumeNow() {
  if (!radioState.station) return void radioHideBanner();
  try {
    const e = getRadioAudio();
    (e.paused && (await e.play()),
      notifyNativeMusicState(!0),
      (radioWantPlay = !1),
      radioHideBanner());
    showToast("🎧 " + (radioState.station.name || "Radio"));
  } catch (e) {
    showToast("Play nahi hua — station change karke try karo");
  }
}
function radioUnlockAudio() {
  try {
    if (radioState.station) return;
    const e = getRadioAudio();
    if (e.src) return;
    const t =
      "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQQAAAAAAA==";
    ((e.muted = !0),
      (e.src = t),
      e
        .play()
        .then(() => {
          (0 === String(e.src).indexOf("data:audio/wav") &&
            (e.pause(), e.removeAttribute("src"), e.load()),
            (e.muted = !1));
        })
        .catch(() => {
          (0 === String(e.src).indexOf("data:audio/wav") &&
            e.removeAttribute("src"),
            (e.muted = !1));
        }));
  } catch (e) {}
}
function getRadioAudio() {
  return (
    radioAudio ||
      ((radioAudio = document.createElement("audio")),
      (radioAudio.preload = "none"),
      radioAudio.setAttribute("playsinline", ""),
      (radioAudio.style.display = "none"),
      radioAudio.addEventListener("playing", () => {
        ((radioState.playing = !0), (radioState.loading = !1), updateRadioUI());
      }),
      radioAudio.addEventListener("pause", () => {
        ((radioState.playing = !1), updateRadioUI());
      }),
      radioAudio.addEventListener("waiting", () => {
        ((radioState.loading = !0), updateRadioUI());
      }),
      radioAudio.addEventListener("error", () => {
        ((radioState.playing = !1),
          (radioState.loading = !1),
          updateRadioUI(),
          showToast("Ye station nahi chal raha — doosra try karo"));
      }),
      document.body.appendChild(radioAudio)),
    radioAudio
  );
}
function radioRow(e) {
  const t = document.createElement("button");
  ((t.type = "button"),
    (t.className =
      "w-full text-left px-3 py-2.5 hover:bg-zinc-800/60 active:bg-zinc-800 transition flex items-center gap-2"));
  const a = document.createElement("span");
  ((a.className =
    "w-8 h-8 shrink-0 rounded-full bg-zinc-800 flex items-center justify-center text-emerald-400"),
    (a.innerHTML = '<i class="fa-solid fa-play text-[11px]"></i>'));
  const i = document.createElement("span"),
    n = document.createElement("span"),
    c = document.createElement("span");
  ((i.className = "min-w-0 flex-1"),
    (n.className = "block text-xs font-semibold text-white truncate"),
    (n.textContent = e.name || "Radio station"),
    (c.className = "block text-[10px] text-gray-500 truncate"),
    (c.textContent =
      [e.country, e.codec, e.bitrate ? e.bitrate + "kbps" : ""]
        .filter(Boolean)
        .join(" • ") || "LIVE radio"),
    i.appendChild(n),
    i.appendChild(c),
    t.appendChild(a),
    t.appendChild(i),
    t.addEventListener("click", () => radioPlayStation(e)));
  return t;
}
async function radioSearch(e) {
  const t = radioEl("radioResults");
  if (!t) return;
  const a = ++radioReqId,
    i = String(e || "").trim() || "Bollywood";
  (t.classList.remove("hidden"), (t.style.display = "block"));
  t.innerHTML = "";
  const n = document.createElement("p");
  ((n.className = "text-center text-xs text-gray-500 py-4"),
    (n.textContent = "Stations dhoond rahe hain..."),
    t.appendChild(n));
  try {
    const e = await fetch(
      "https://de1.api.radio-browser.info/json/stations/search?limit=25&hidebroken=true&is_https=true&order=clickcount&reverse=true&name=" +
        encodeURIComponent(i),
      { headers: { Accept: "application/json" } },
    );
    if (!e.ok) throw new Error("HTTP " + e.status);
    const n = await e.json();
    if (a !== radioReqId) return;
    if (((t.innerHTML = ""), !Array.isArray(n) || !n.length)) {
      const e = document.createElement("p");
      return (
        (e.className = "text-center text-xs text-gray-500 py-4"),
        (e.textContent = "Koi station nahi mila — kuch aur dhundo"),
        void t.appendChild(e)
      );
    }
    n.slice(0, 25).forEach((e) => t.appendChild(radioRow(e)));
  } catch (e) {
    if (a !== radioReqId) return;
    t.innerHTML = "";
    const i = document.createElement("p");
    ((i.className = "text-center text-xs text-gray-500 py-4"),
      (i.textContent = "Search fail — internet check karke dobara try karo"),
      t.appendChild(i));
  }
}
function sendRadioSync(e, t, a) {
  try {
    const i = t || radioState.station;
    i &&
      (sendMusicReliable({
        type: "music-radio",
        action: e,
        station: i,
        ...(a || {}),
      }),
      "volume" !== e &&
        radioSyncStatus("Sent " + e + " · " + radioClock()));
  } catch (e) {}
}
function radioVolumeValue() {
  const e = radioEl("radioVolume");
  return Math.max(0, Math.min(100, Math.round(Number(e && e.value) || 70)));
}
let radioVolSyncTimer = null,
  radioVolRemote = !1;
function scheduleRadioVolumeSync() {
  if (radioVolRemote) return;
  (radioVolSyncTimer && clearTimeout(radioVolSyncTimer),
    (radioVolSyncTimer = setTimeout(() => {
      ((radioVolSyncTimer = null),
        radioState.station &&
          sendRadioSync("volume", radioState.station, {
            volume: radioVolumeValue(),
          }));
    }, 180)));
}
function applyRemoteRadioVolume(e) {
  const t = Number(e);
  if (!isFinite(t)) return;
  const a = Math.max(0, Math.min(100, Math.round(t)));
  radioVolRemote = !0;
  try {
    const e = radioEl("radioVolume");
    (e && (e.value = String(a)),
      radioAudio && (radioAudio.volume = a / 100));
  } catch (e) {}
  setTimeout(() => {
    radioVolRemote = !1;
  }, 350);
}
function handleRadioSync(e) {
  if (!e || (e.by && e.by === musicClientId)) return;
  const t = e.action,
    a = e.station;
  if ("volume" === t)
    return void applyRemoteRadioVolume(e.volume);
  t && radioSyncStatus("Received " + t + " · " + radioClock());
  if ("play" === t && a && (a.url || a.url_resolved)) {
    const t = a.url_resolved || a.url;
    (null != e.volume && applyRemoteRadioVolume(e.volume),
    radioState.station && radioState.station.url === t && radioState.playing) ||
      (radioPlayStation(a, { remote: !0 }),
      showToast("🎧 Friend ne radio on kiya: " + (a.name || "Radio")));
    return;
  }
  if ("pause" === t) {
    try {
      radioAudio && !radioAudio.paused && radioAudio.pause();
    } catch (e) {}
    radioState.playing = !1;
    syncNativeMusicState();
    return;
  }
  "stop" === t &&
    radioState.station &&
    (stopRadio({ remote: !0 }), showToast("Friend ne radio band kiya"));
}
async function radioPlayStation(e, t) {
  if (!e || !(e.url_resolved || e.url)) return;
  const a = !!(t && t.remote);
  try {
    music.playing && stopMusicPlayback(!0);
  } catch (e) {}
  ((radioState.station = {
    name: e.name || "Radio",
    country: e.country || "",
    codec: e.codec || "",
    bitrate: e.bitrate || 0,
    url: e.url_resolved || e.url,
  }),
    (radioState.playing = !1),
    (radioState.loading = !0),
    updateRadioUI());
  const i = getRadioAudio();
  try {
    i.pause();
  } catch (e) {}
  i.src = radioState.station.url;
  try {
    i.load();
  } catch (e) {}
  const n = radioEl("radioVolume");
  i.volume = Math.min(1, Math.max(0, (Number(n && n.value) || 70) / 100));
  try {
    (await i.play(),
      setMusicArtwork(directMediaThumb()),
      notifyNativeMusicState(!0),
      (radioWantPlay = !1),
      radioHideBanner(),
      a ||
        (showToast("Radio: " + radioState.station.name),
        sendRadioSync("play", null, { volume: radioVolumeValue() })),
      "mediaSession" in navigator &&
        !currentCall &&
        (navigator.mediaSession.metadata = new MediaMetadata({
          title: radioState.station.name,
          artist: "Internet Radio",
          album: "DuoCall Radio",
        })));
  } catch (e) {
    ((radioState.loading = !1),
      updateRadioUI(),
      a
        ? ((radioWantPlay = !0),
          radioShowJoinBanner(),
          showToast("🎧 Radio ready — tap Play"))
        : showToast("Station start nahi hua — doosra try karo"));
  }
}
function stopRadio(e) {
  const t = !!(e && e.remote),
    a = radioState.station;
  try {
    radioAudio &&
      (radioAudio.pause(),
      radioAudio.removeAttribute("src"),
      radioAudio.load());
  } catch (e) {}
  ((radioState.playing = !1),
    (radioState.station = null),
    (radioState.loading = !1),
    (radioWantPlay = !1),
    syncNativeMusicState(),
    radioHideBanner(),
    updateRadioUI(),
    a && !t && sendRadioSync("stop", a));
}
function radioToggle(e) {
  const t = getRadioAudio(),
    a = radioEl("radioSearchInput"),
    i = !!(e && e.remote);
  if (!radioState.station)
    return void radioSearch(a && a.value ? a.value : "Bollywood");
  t.paused
    ? t
        .play()
        .then(() => {
          notifyNativeMusicState(!0);
          i || sendRadioSync("play");
        })
        .catch(() =>
          showToast("Station dobara start nahi hua — naya station chuno"),
        )
    : (t.pause(),
      (radioState.playing = !1),
      syncNativeMusicState(),
      i || sendRadioSync("pause"));
}
function setupRadioUi() {
  if (radioUiReady) return;
  const e = radioEl("radioSearchInput"),
    t = radioEl("radioSearchBtn"),
    a = radioEl("radioChipRow");
  if (!e || !t) return;
  radioUiReady = !0;
  const i = () => {
    const t = e.value.trim() || "Bollywood";
    try {
      e.blur();
    } catch (e) {}
    radioSearch(t);
  };
  (t.addEventListener("click", i),
    e.addEventListener("keydown", (e) => {
      "Enter" === e.key && (e.preventDefault(), i());
    }),
    a &&
      a.addEventListener("click", (e) => {
        const t = e.target.closest("[data-radio-q]");
        t && ((e = t.dataset.radioQ), (document.getElementById("radioSearchInput").value = e), radioSearch(e));
      }));
  const n = radioEl("radioPlayBtn"),
    c = radioEl("radioStopBtn"),
    s = radioEl("radioVolume"),
    u = radioEl("radioSyncBtn");
  (n && n.addEventListener("click", radioToggle),
    c && c.addEventListener("click", stopRadio),
    u &&
      u.addEventListener("click", () => {
        try {
          radioState.station
            ? (sendRadioSync("play", radioState.station, {
                volume: radioVolumeValue(),
              }),
              showToast("Radio sync bheja: " + (radioState.station.name || "")))
            : (sendMusic({
                ...musicHelloPayload(),
                request: !0,
                reason: "radio-manual",
              }),
              showToast("Friend se radio sync maanga"));
        } catch (e) {}
      }),
    s &&
      s.addEventListener("input", () => {
        try {
          getRadioAudio().volume = Math.min(
            1,
            Math.max(0, Number(s.value) / 100),
          );
          scheduleRadioVolumeSync();
        } catch (e) {}
      }),
    document.addEventListener(
      "pointerdown",
      () => {
        (radioUnlockAudio(), radioWantPlay && radioResumeNow());
      },
      !0,
    ),
    document.addEventListener("visibilitychange", () => {
      try {
        document.hidden
          ? radioAudio &&
            radioState.station &&
            radioState.playing &&
            radioAudio.paused &&
            radioAudio.play().catch(() => {})
          : radioWantPlay && radioResumeNow();
      } catch (e) {}
    }));
}
setupRadioUi();

/* ---------------- Home refresh button (force latest version) ---------------- */
function refreshApp() {
  showToast("Refreshing — latest version load ho raha hai...");
  (async () => {
    try {
      if ("serviceWorker" in navigator) {
        const e = await navigator.serviceWorker.getRegistrations();
        await Promise.all(e.map((e) => e.unregister().catch(() => {})));
      }
    } catch (e) {}
    try {
      if ("caches" in self) {
        const e = await caches.keys();
        await Promise.all(e.map((e) => caches.delete(e)));
      }
    } catch (e) {}
    try {
      const e = new URL(location.href);
      (e.searchParams.set("fresh", Date.now().toString(36)),
        location.replace(e.toString()));
    } catch (e) {
      location.reload();
    }
  })();
}
function setupRefreshUi() {
  const e = document.getElementById("appRefreshBtn");
  e && e.addEventListener("click", refreshApp);
}
setupRefreshUi();

/* ================= Media (photos + voice notes) ================= */
var mediaUrlCache = null,
  mediaInbox = null,
  mediaSeen = null,
  chatAudioEl = null,
  chatAudioId = null,
  chatAudioUrl = null;

function mediaCacheMap() {
  return mediaUrlCache || (mediaUrlCache = new Map());
}
function mediaInboxMap() {
  return mediaInbox || (mediaInbox = new Map());
}
function mediaSeenSet() {
  return mediaSeen || (mediaSeen = new Set());
}
function mediaDbOpen() {
  return new Promise((res, rej) => {
    try {
      const r = indexedDB.open("duocall-media-v1", 1);
      ((r.onupgradeneeded = () => {
        const e = r.result;
        e.objectStoreNames.contains("media") || e.createObjectStore("media");
      }),
        (r.onsuccess = () => res(r.result)),
        (r.onerror = () => rej(r.error)));
    } catch (e) {
      rej(e);
    }
  });
}
async function mediaPut(e, t) {
  const a = await mediaDbOpen();
  return new Promise((res, rej) => {
    const i = a.transaction("media", "readwrite");
    (i.objectStore("media").put(t, e),
      (i.oncomplete = () => res(!0)),
      (i.onerror = () => rej(i.error)));
  });
}
async function mediaGet(e) {
  const t = await mediaDbOpen();
  return new Promise((res, rej) => {
    const a = t.transaction("media", "readonly"),
      i = a.objectStore("media").get(e);
    ((i.onsuccess = () => res(i.result || null)),
      (i.onerror = () => rej(i.error)));
  });
}
async function mediaClear() {
  try {
    const e = mediaCacheMap();
    (e.forEach((e) => {
      try {
        URL.revokeObjectURL(e);
      } catch (e) {}
    }),
      e.clear());
    const t = await mediaDbOpen();
    await new Promise((res, rej) => {
      const e = t.transaction("media", "readwrite");
      (e.objectStore("media").clear(),
        (e.oncomplete = () => res(!0)),
        (e.onerror = () => rej(e.error)));
    });
  } catch (e) {}
}
async function mediaUrlFor(e) {
  const t = mediaCacheMap();
  if (t.has(e)) return t.get(e);
  const a = await mediaGet(e);
  if (!a) return null;
  const i = URL.createObjectURL(a);
  return (t.set(e, i), i);
}
function dataUrlToBase64(e) {
  const t = String(e || ""),
    a = t.indexOf(",");
  return a >= 0 ? t.slice(a + 1) : "";
}
function base64ToBlob(e, t) {
  const a = atob(String(e || "")),
    i = new Uint8Array(a.length);
  for (let e = 0; e < a.length; e++) i[e] = a.charCodeAt(e);
  return new Blob([i], { type: t || "application/octet-stream" });
}
function blobToBase64(e) {
  return new Promise((res, rej) => {
    const t = new FileReader();
    ((t.onload = () => res(dataUrlToBase64(t.result))),
      (t.onerror = () => rej(t.error)),
      t.readAsDataURL(e));
  });
}
function chatConnOpen() {
  const e = openChatConn() || chatConn;
  return e && e.open ? e : null;
}
function mediaBufferLow(e) {
  try {
    const t = e.dataChannel;
    return !t || t.bufferedAmount < 1048576;
  } catch (e) {
    return !0;
  }
}
async function sendMediaPayload(e, t, a) {
  const i = chatConnOpen();
  if (!i) return (showToast("Friend offline — media nahi ja sakti"), !1);
  const n = 45e3,
    c = Math.ceil(a.length / n) || 1;
  try {
    (i.send({
      type: "media-start",
      room: config.roomKey,
      id: e,
      by: musicClientId,
      meta: { ...t, total: a.length, chunks: c },
      ts: Date.now(),
    }),
      await new Promise((e) => setTimeout(e, 30)));
    for (let t = 0; t < c; t++) {
      let o = 0;
      while (!mediaBufferLow(i) && o++ < 120)
        await new Promise((e) => setTimeout(e, 60));
      if (
        (i.send({
          type: "media-chunk",
          room: config.roomKey,
          id: e,
          i: t,
          d: a.slice(t * n, (t + 1) * n),
        }),
        t % 8 === 7)
      )
        await new Promise((e) => setTimeout(e, 25));
    }
    return (i.send({ type: "media-end", room: config.roomKey, id: e }), !0);
  } catch (e) {
    return !1;
  }
}
function handleMediaData(e) {
  try {
    if (!e || e.room !== config.roomKey) return;
    const t = String(e.id || "");
    if (!t) return;
    const a = mediaInboxMap(),
      i = mediaSeenSet();
    if ("media-start" === e.type)
      return (
        a.set(t, { id: t, meta: e.meta || {}, parts: [], at: Date.now() }),
        a.size > 6 && a.delete(a.keys().next().value),
        void 0
      );
    if ("media-chunk" === e.type) {
      const i = a.get(t);
      return void (i && (i.parts[Number(e.i) || 0] = String(e.d || "")));
    }
    if ("media-end" === e.type) {
      if (i.has(t)) return;
      i.add(t);
      i.size > 300 && i.delete(i.values().next().value);
      const n = a.get(t);
      if (!n) return;
      (a.delete(t), finishIncomingMedia(n));
    }
  } catch (e) {}
}
async function finishIncomingMedia(e) {
  try {
    const t = e.meta || {},
      a = e.parts.join("");
    if (!a) return;
    if (t.total && a.length !== t.total)
      return void showToast("Media adhura mila — dobara bhejne ko bolo");
    const i = base64ToBlob(a, t.mime);
    await mediaPut(e.id, i).catch(() => {});
    if ("photo" === t.kind) {
      (addMediaChatMessage({
        dir: "in",
        kind: "photo",
        photoId: e.id,
        w: t.w || 4,
        h: t.h || 3,
        size: t.size || i.size,
        name: t.name || "photo.jpg",
      }),
        notifyIncomingMedia("📷 Photo aayi"));
    } else {
      (addMediaChatMessage({
        dir: "in",
        kind: "audio",
        mediaId: e.id,
        duration: t.duration || 0,
        mime: t.mime || "audio/webm",
        size: i.size,
      }),
        notifyIncomingMedia("🎙 Voice note aayi"));
    }
  } catch (e) {
    showToast("Media receive nahi hui");
  }
}
function notifyIncomingMedia(e) {
  try {
    "flex" !== chatModal.style.display &&
      ((chatUnread += 1), updateChatBadge());
  } catch (e) {}
  showToast(e);
}
async function hydrateChatMediaSlots() {
  try {
    const e = chatMessagesEl.querySelectorAll(
      "[data-photo-slot]:not([data-loaded])",
    );
    for (const t of e) {
      const e = t.getAttribute("data-photo-slot");
      if (!e) continue;
      t.setAttribute("data-loaded", "1");
      const a = await mediaUrlFor(e);
      if (!a) {
        ((t.style.background = "rgba(63,63,70,.45)"),
          (t.innerHTML =
            '<div class="w-full h-full flex items-center justify-center text-[10px] text-gray-400">Photo missing</div>'));
        continue;
      }
      ((t.style.backgroundImage = 'url("' + a + '")'),
        (t.style.backgroundSize = "cover"),
        (t.style.backgroundPosition = "center"));
    }
  } catch (e) {}
}
async function openPhotoViewer(e) {
  try {
    const t = await mediaUrlFor(e);
    if (!t) return void showToast("Photo missing — storage clear ho gayi");
    const a = document.getElementById("photoViewer"),
      i = document.getElementById("photoViewerImg"),
      n = document.getElementById("photoViewerDownload");
    (i && ((i.src = t), (i.dataset.url = t)),
      n && ((n.href = t), (n.download = "duocall-photo-" + Date.now() + ".jpg")),
      a && ((a.classList.remove("hidden"), (a.style.display = "flex"))));
  } catch (e) {}
}
function closePhotoViewer() {
  const e = document.getElementById("photoViewer");
  e && ((e.style.display = "none"), e.classList.add("hidden"));
}
function setChatAudioIcons(e, t) {
  chatMessagesEl &&
    chatMessagesEl.querySelectorAll("[data-audio]").forEach((a) => {
      const i = a.querySelector("[data-audio-icon]");
      i &&
        (i.className =
          "fa-solid " +
          (a.getAttribute("data-audio") === e && t ? "fa-pause" : "fa-play") +
          " text-xs");
    });
}
async function toggleChatAudio(e) {
  if (!e) return;
  try {
    if (chatAudioEl && chatAudioId === e && chatAudioEl.src && !chatAudioEl.paused)
      return (chatAudioEl.pause(), void setChatAudioIcons(e, !1));
    if (!chatAudioEl) {
      ((chatAudioEl = new Audio()),
        chatAudioEl.addEventListener("ended", () =>
          setChatAudioIcons(chatAudioId, !1),
        ),
        chatAudioEl.addEventListener("pause", () =>
          setChatAudioIcons(chatAudioId, !1),
        ));
    }
    if (chatAudioId === e && chatAudioEl.src && chatAudioEl.paused && chatAudioEl.currentTime > 0.01) {
      (await chatAudioEl.play(), setChatAudioIcons(e, !0));
      return;
    }
    const t = await mediaGet(e);
    if (!t) return void showToast("Voice note missing");
    (chatAudioUrl && URL.revokeObjectURL(chatAudioUrl),
      (chatAudioUrl = URL.createObjectURL(t)),
      (chatAudioEl.src = chatAudioUrl),
      (chatAudioId = e));
    (await chatAudioEl.play(), setChatAudioIcons(e, !0));
  } catch (e) {
    showToast("Voice note play nahi hua");
  }
}
function loadImageElement(e) {
  return new Promise((t, a) => {
    const i = new Image();
    ((i.onload = () => t(i)), (i.onerror = () => a(new Error("image"))), (i.src = e));
  });
}
async function fileToPhotoPayload(e) {
  const t = URL.createObjectURL(e);
  try {
    const a = await loadImageElement(t);
    let i = a.naturalWidth || a.width || 1,
      n = a.naturalHeight || a.height || 1;
    const c = Math.min(1, 1600 / Math.max(i, n));
    ((i = Math.max(1, Math.round(i * c))),
      (n = Math.max(1, Math.round(n * c))));
    const o = document.createElement("canvas");
    ((o.width = i), (o.height = n));
    const s = o.getContext("2d");
    (s.fillStyle = "#000"),
      s.fillRect(0, 0, i, n),
      s.drawImage(a, 0, 0, i, n);
    const l = o.toDataURL("image/jpeg", 0.85),
      u = Math.min(220, i),
      d = Math.max(1, Math.round(n * (u / i))),
      m = document.createElement("canvas");
    ((m.width = u), (m.height = d));
    const p = m.getContext("2d");
    (p.fillStyle = "#000"),
      p.fillRect(0, 0, u, d),
      p.drawImage(o, 0, 0, u, d);
    const h = m.toDataURL("image/jpeg", 0.62);
    return {
      full: l,
      thumb: h,
      w: i,
      h: n,
      size: Math.round((dataUrlToBase64(l).length * 3) / 4),
      name: e.name || "photo.jpg",
      mime: "image/jpeg",
    };
  } finally {
    URL.revokeObjectURL(t);
  }
}
async function handlePhotoPick(e) {
  const t = Array.from((e.target && e.target.files) || [])
    .filter((e) => e && /^image\//.test(e.type))
    .slice(0, 5);
  e.target.value = "";
  if (!t.length) return;
  for (const e of t) {
    try {
      if (e.size > 30 * 1048576) {
        showToast("Photo bahut badi hai (30MB max)");
        continue;
      }
      showToast("Photo taiyar ho rahi hai...");
      const t = await fileToPhotoPayload(e),
        a = makeCallId(),
        i = base64ToBlob(dataUrlToBase64(t.full), t.mime);
      (await mediaPut(a, i).catch(() => {}),
        addMediaChatMessage({
          dir: "out",
          kind: "photo",
          photoId: a,
          w: t.w,
          h: t.h,
          size: t.size,
          name: t.name,
        }));
      const n = await sendMediaPayload(
        a,
        { kind: "photo", mime: t.mime, name: t.name, w: t.w, h: t.h, size: t.size },
        dataUrlToBase64(t.full),
      );
      showToast(n ? "📷 Photo bheji" : "Photo save hui, friend ko nahi gayi");
    } catch (e) {
      showToast("Ye photo process nahi hui");
    }
  }
}

/* ================= Voice notes ================= */
var voiceRecorder = null,
  voiceChunks = [],
  voiceStartedAt = 0,
  voiceTimerId = null,
  voiceStreamRef = null,
  voiceOwnStream = !1,
  voiceCanceled = !1,
  voiceFinished = !1,
  voiceMime = "";

function voiceBarEl() {
  return document.getElementById("voiceRecordBar");
}
function showVoiceBar(e) {
  const t = voiceBarEl();
  t &&
    (e
      ? (t.classList.remove("hidden"), (t.style.display = "flex"))
      : (t.classList.add("hidden"), (t.style.display = "none")));
}
function updateVoiceTimerUi() {
  const e = document.getElementById("voiceRecordTime"),
    t = Math.max(0, (Date.now() - voiceStartedAt) / 1e3);
  (e && (e.innerText = formatMediaDuration(t)),
    t >= 120 && stopVoiceRecording(!1));
}
async function startVoiceRecording() {
  if (voiceRecorder) return;
  try {
    if (!window.MediaRecorder) throw new Error("no recorder");
    let e = null,
      t = !1;
    if (
      localStream &&
      localStream.getAudioTracks().some((e) => "live" === e.readyState)
    )
      e = new MediaStream(localStream.getAudioTracks());
    else
      ((e = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: !0, noiseSuppression: !0, autoGainControl: !0 },
      })),
        (t = !0));
    if (isMuted) showToast("Mic mute hai — awaaz record nahi hogi");
    voiceMime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
      ? "audio/webm;codecs=opus"
      : MediaRecorder.isTypeSupported("audio/webm")
        ? "audio/webm"
        : "";
    voiceRecorder = voiceMime
      ? new MediaRecorder(e, {
          mimeType: voiceMime,
          audioBitsPerSecond: 48000,
        })
      : new MediaRecorder(e);
    ((voiceChunks = []),
      (voiceCanceled = !1),
      (voiceFinished = !1),
      (voiceStartedAt = Date.now()),
      (voiceStreamRef = e),
      (voiceOwnStream = t));
    voiceRecorder.addEventListener("dataavailable", (e) => {
      e.data && e.data.size && voiceChunks.push(e.data);
    });
    voiceRecorder.addEventListener("stop", finishVoiceRecording);
    voiceRecorder.addEventListener("error", () => {
      (showToast("Recording error"), resetVoiceState());
    });
    (voiceRecorder.start(250),
      showVoiceBar(!0),
      updateVoiceTimerUi(),
      (voiceTimerId = setInterval(updateVoiceTimerUi, 250)));
    const a = document.getElementById("btnVoiceIcon");
    a && (a.className = "fa-solid fa-stop text-sm text-red-400");
  } catch (e) {
    (showToast("Mic access nahi mila"), resetVoiceState());
  }
}
function stopVoiceRecording(e) {
  voiceCanceled = !!e;
  try {
    voiceRecorder && "inactive" !== voiceRecorder.state
      ? voiceRecorder.stop()
      : finishVoiceRecording();
  } catch (e) {
    finishVoiceRecording();
  }
}
function resetVoiceState() {
  (voiceTimerId && (clearInterval(voiceTimerId), (voiceTimerId = null)),
    voiceOwnStream &&
      voiceStreamRef &&
      voiceStreamRef.getTracks().forEach((e) => {
        try {
          e.stop();
        } catch (e) {}
      }),
    (voiceStreamRef = null),
    (voiceOwnStream = !1),
    (voiceRecorder = null),
    (voiceChunks = []),
    showVoiceBar(!1));
  const e = document.getElementById("btnVoiceIcon");
  e && (e.className = "fa-solid fa-microphone text-sm");
}
async function finishVoiceRecording() {
  if (voiceFinished) return;
  voiceFinished = !0;
  const e = Math.max(0, (Date.now() - voiceStartedAt) / 1e3),
    t = voiceMime || (voiceRecorder && voiceRecorder.mimeType) || "audio/webm",
    a = new Blob(voiceChunks, { type: t }),
    i = voiceCanceled;
  resetVoiceState();
  if (i) return void showToast("Recording cancel");
  if (!a.size || e < 0.7) return void showToast("Voice note bahut chhoti hai");
  try {
    const t = makeCallId();
    (await mediaPut(t, a).catch(() => {}),
      addMediaChatMessage({
        dir: "out",
        kind: "audio",
        mediaId: t,
        duration: e,
        mime: a.type,
        size: a.size,
      }));
    const i = await blobToBase64(a),
      n = await sendMediaPayload(
        t,
        { kind: "audio", mime: a.type, duration: Math.round(e), size: a.size },
        i,
      );
    showToast(n ? "🎙 Voice note bheji" : "Voice note save hui, friend ko nahi gayi");
  } catch (e) {
    showToast("Voice note bhejne me error");
  }
}

/* ================= Debug & network stats ================= */
var __debugLog = [],
  __debugPrev = null,
  __debugTimer = null,
  __debugReport = null,
  __debugHooked = !1;

function debugLogPush(e, t) {
  try {
    (__debugLog.push({
      t: new Date().toTimeString().slice(0, 8),
      level: e,
      msg: String(t).slice(0, 400),
    }),
      __debugLog.length > 60 && __debugLog.shift());
  } catch (e) {}
}
function installDebugHooks() {
  if (__debugHooked) return;
  __debugHooked = !0;
  (window.addEventListener("error", (e) =>
    debugLogPush("error", (e.message || "error") + " @ " + (e.filename || "") + ":" + (e.lineno || 0)),
  ),
    window.addEventListener("unhandledrejection", (e) =>
      debugLogPush("promise", (e.reason && (e.reason.message || e.reason)) || "rejection"),
    ));
  const e = console.warn,
    t = console.error;
  ((console.warn = function () {
    return (debugLogPush("warn", Array.from(arguments).join(" ")), e.apply(console, arguments));
  }),
    (console.error = function () {
      return (debugLogPush("error", Array.from(arguments).join(" ")), t.apply(console, arguments));
    }));
}
function debugSet(e) {
  __debugReport = e;
}
async function debugCollect() {
  const e = {
    generatedAt: new Date().toISOString(),
    app: {},
    peer: {},
    call: {
      phase: callPhase,
      failures: _callFailureEvents.slice(-8),
      turnRotated: _turnRotated ? "yes" : "no",
    },
    radio: {},
    music: {},
    device: {},
    errors: __debugLog.slice(-14),
  };
  try {
    const t = Array.from(document.querySelectorAll("script[src]"))
      .map((e) => e.getAttribute("src"))
      .filter((e) => /app\.js|sw\.js/.test(e || ""));
    ((e.app.version = t.join(", ") || "—"),
      (e.app.online = navigator.onLine ? "yes" : "NO"),
      (e.app.visibility = document.visibilityState),
      (e.app.sw =
        "serviceWorker" in navigator
          ? navigator.serviceWorker.controller
            ? "active"
            : "not controlling"
          : "unsupported"),
      (e.app.wakeLock = wakeLock ? "screen ON" : "off"),
      (e.app.musicWakeLock = musicWakeLock ? "screen ON" : "off"));
    if ("caches" in window) {
      const t = await caches.keys();
      e.app.caches = t.join(", ") || "none";
    }
  } catch (e) {}
  try {
    e.peer = {
      myId: (peer && peer.id) || "—",
      role: config.myRole + ("auto" === config.roleSource ? " (auto)" : " (manual)"),
      roleSwaps: roleRecoverySwaps,
      roleRetries: roleRecoveryAttempt,
      partnerId: getTargetPeerId(),
      ready: peerReady ? "yes" : "no",
      destroyed: peer && peer.destroyed ? "yes" : "no",
      socket: peer ? (peer.open ? "open" : peer.disconnected ? "disconnected" : "connecting") : "none",
      presence: !1 === presenceEnabled ? "off" : partnerOnline ? "online" : hasOpenPresenceConn() ? "connected" : "searching",
      presenceSource: nativePresenceAvailable
        ? "native " + (nativePartnerOnline ? "online" : "offline") +
          " / web " + (null === webPartnerOnline ? "checking" : webPartnerOnline ? "online" : "offline")
        : "web",
      presenceRetrySec: Math.round((Number(presenceRetryMs) || 0) / 1e3),
      chatConns: Array.from(chatConns).filter((e) => e.open).length,
      control: controlConn && controlConn.open ? "open" : "closed",
      reconnecting: reconnectState ? "yes" : "no",
      room: config.roomKey ? config.roomKey.slice(0, 2) + "***" + config.roomKey.slice(-2) : "—",
    };
  } catch (e) {}
  try {
    e.radio = {
      station: radioState.station ? radioState.station.name : "—",
      playing: radioState.station && radioState.playing ? "yes" : "no",
      loading: radioState.station && radioState.loading ? "yes" : "no",
      volume: radioVolumeValue() + "%",
      wantPlay: radioWantPlay ? "yes" : "no",
    };
  } catch (e) {}
  try {
    e.music = {
      queue: music.queue.length,
      playing: music.playing ? "yes" : "no",
      rev: music.rev,
      peerSeen: music.peerSeenAt ? Math.round((Date.now() - music.peerSeenAt) / 1000) + "s ago" : "—",
    };
  } catch (e) {}
  try {
    const nt = window.DuoCallNative;
    if (nativeMusicMode() && nt && "function" == typeof nt.getNativeMusicDebug) {
      const dbg = JSON.parse(nt.getNativeMusicDebug() || "{}");
      e.music.nativePlaying = dbg.playing ? "yes" : "no";
      e.music.nativeStatus = dbg.status || "—";
      e.music.streamUrl = dbg.streamUrl || "—";
      e.music.nativeLogs = (dbg.logs || []).slice(-8);
    } else {
      e.music.nativePlaying = "—";
      e.music.nativeStatus = "not native";
    }
  } catch (e) {}
  try {
    const t = navigator;
    e.device = {
      ua: t.userAgent.replace(/^Mozilla\/5\.0\s*/, "").slice(0, 110),
      screen: window.screen.width + "x" + window.screen.height + " @" + (window.devicePixelRatio || 1) + "x",
      cores: t.hardwareConcurrency || "—",
      memoryGB: t.deviceMemory || "—",
      language: t.language,
      touch: "ontouchstart" in window ? "yes" : "no",
    };
  } catch (e) {}
  try {
    const n = window.DuoCallNative;
    if (n && "function" == typeof n.batteryDiag)
      e.device.battery = JSON.parse(n.batteryDiag() || "{}");
  } catch (e) {}
  try {
    if (currentCall && currentCall.peerConnection) {
      const t = currentCall.peerConnection,
        a = { active: "yes", seconds: callSeconds, muted: isMuted ? "yes" : "no", video: isVideoEnabled ? "yes" : "no", ice: t.iceConnectionState, conn: t.connectionState, signaling: t.signalingState },
        i = await t.getStats();
      let n = null,
        c = null,
        o = null,
        s = null;
      (i.forEach((e) => {
        ("inbound-rtp" === e.type && "audio" === e.kind && (n = e),
          "inbound-rtp" === e.type && "video" === e.kind && (c = e),
          "candidate-pair" === e.type &&
            "succeeded" === e.state &&
            (e.selected || e.nominated) &&
            (o = e));
      }),
        o &&
          ((a.rttMs =
            null != o.currentRoundTripTime
              ? Math.round(1e3 * o.currentRoundTripTime)
              : "—"),
          (a.pair = "—"),
          (a.availableOutgoingKbps =
            o.availableOutgoingBitrate
              ? Math.round(o.availableOutgoingBitrate / 1e3)
              : "—")));
      if (o) {
        const e = i.get(o.localCandidateId),
          t = i.get(o.remoteCandidateId);
        e && t && (a.pair = e.candidateType + " → " + t.candidateType);
      }
      if (n) {
        ((a.jitterMs = null != n.jitter ? Math.round(1e3 * n.jitter) : "—"),
          (a.packetsLost = n.packetsLost || 0),
          (a.lossPct =
            n.packetsReceived + (n.packetsLost || 0) > 0
              ? (
                  (100 * (n.packetsLost || 0)) /
                  (n.packetsReceived + (n.packetsLost || 0))
                ).toFixed(2) + "%"
              : "0%"));
        const e = n.codecId ? i.get(n.codecId) : null;
        e && (a.codec = e.mimeType + " " + (e.clockRate || "") + "Hz");
        ((a.audioTargetKbps = Math.round(audioBitrateTarget / 1e3)),
          (a.jitterBufferTargetMs = jitterBufferTargetMs));
        const cS = Number(n.concealedSamples) || 0,
          tS = Number(n.totalSamplesReceived) || 0;
        cS + tS > 0 &&
          (a.glitchPct = ((100 * cS) / (cS + tS)).toFixed(2) + "%");
        n.jitterBufferEmittedCount &&
          (a.jitterBufferMs = Math.round(
            (1e3 * (n.jitterBufferDelay || 0)) / n.jitterBufferEmittedCount,
          ));
        if (__debugPrev) {
          const e = Math.max(0.2, (performance.now() - __debugPrev.t) / 1e3);
          a.audioInKbps = Math.round(
            (8 * Math.max(0, n.bytesReceived - __debugPrev.audio)) / 1e3 / e,
          );
        }
      }
      if (c) {
        a.videoInKbps = __debugPrev
          ? Math.round((8 * Math.max(0, c.bytesReceived - __debugPrev.video)) / 1e3 / Math.max(0.2, (performance.now() - __debugPrev.t) / 1e3))
          : 0;
        c.frameWidth && (a.resolution = c.frameWidth + "x" + c.frameHeight);
        a.fps = c.framesPerSecond ? Math.round(c.framesPerSecond) : "—";
      }
      ((__debugPrev = {
        t: performance.now(),
        audio: n ? n.bytesReceived : 0,
        video: c ? c.bytesReceived : 0,
      }),
        (e.call = a));
    } else e.call = { active: "no" };
  } catch (t) {
    e.call = { active: "error", error: t.message };
  }
  return (debugSet(e), e);
}
function debugRowsHtml(e, t) {
  const a = Object.entries(t)
    .map(
      ([e, t]) =>
        `<div class="flex justify-between gap-3 py-0.5"><span class="text-gray-500 shrink-0">${escapeChatHtml(e)}</span><span class="text-gray-200 font-mono text-right break-all">${escapeChatHtml(String(t))}</span></div>`,
    )
    .join("");
  return `<div class="rounded-xl bg-[#0b141a] border border-zinc-800 p-2.5"><p class="text-[10px] uppercase tracking-wider text-emerald-400 font-bold mb-1">${escapeChatHtml(e)}</p>${a}</div>`;
}
async function renderDebugPanel() {
  const e = document.getElementById("debugBody");
  if (!e) return;
  const t = await debugCollect();
  e.innerHTML =
    debugRowsHtml("App", t.app) +
    debugRowsHtml("Peer / Connection", t.peer) +
    debugRowsHtml("Call", t.call) +
    debugRowsHtml("Radio", t.radio) +
    debugRowsHtml("Music", t.music) +
    debugRowsHtml("Device", t.device) +
    debugRowsHtml(
      "Recent errors",
      t.errors.length
        ? Object.fromEntries(t.errors.map((e, t) => [e.t + " " + e.level, e.msg]))
        : { none: "—" },
    );
}
function openDebugPanel() {
  const e = document.getElementById("debugModal");
  if (!e) return;
  (e.classList.remove("hidden"),
    (e.style.display = "flex"),
    installDebugHooks(),
    renderDebugPanel(),
    focusTvOverlay(e, document.getElementById("closeDebugBtn")),
    __debugTimer && clearInterval(__debugTimer),
    (__debugTimer = setInterval(renderDebugPanel, 2500)));
}
function closeDebugPanel() {
  const e = document.getElementById("debugModal");
  (e && ((e.style.display = "none"), e.classList.add("hidden")),
    __debugTimer && (clearInterval(__debugTimer), (__debugTimer = null)));
}
function debugReportText() {
  return JSON.stringify(__debugReport || {}, null, 2);
}
async function copyDebugReport() {
  const e = debugReportText();
  try {
    (await navigator.clipboard.writeText(e), showToast("Debug report copied"));
  } catch (t) {
    try {
      const t = document.createElement("textarea");
      ((t.value = e),
        (t.style.position = "fixed"),
        (t.style.left = "-9999px"),
        document.body.appendChild(t),
        t.select(),
        document.execCommand("copy"),
        t.remove(),
        showToast("Debug report copied"));
    } catch (e) {
      showToast("Copy fail — Download use karo");
    }
  }
}
function downloadDebugReport() {
  try {
    const e = new Blob([debugReportText()], { type: "application/json" }),
      t = URL.createObjectURL(e),
      a = document.createElement("a");
    ((a.href = t),
      (a.download = "duocall-debug-" + Date.now() + ".json"),
      document.body.appendChild(a),
      a.click(),
      a.remove(),
      setTimeout(() => URL.revokeObjectURL(t), 4e3),
      showToast("Debug report downloaded"));
  } catch (e) {
    showToast("Download fail");
  }
}

/* ================= Wiring ================= */
function setupMediaUi() {
  const e = document.getElementById("btnAttach"),
    cam = document.getElementById("btnCamera"),
    t = document.getElementById("photoInput"),
    a = document.getElementById("btnVoice"),
    i = document.getElementById("voiceSendBtn"),
    n = document.getElementById("voiceCancelBtn"),
    c = document.getElementById("photoViewer"),
    o = document.getElementById("photoViewerClose");
  (e && t && e.addEventListener("click", () => t.click()),
    cam &&
      t &&
      cam.addEventListener("click", () => {
        try {
          t.setAttribute("capture", "environment");
        } catch (err) {}
        t.click();
        try {
          t.removeAttribute("capture");
        } catch (err) {}
      }),
    t && t.addEventListener("change", handlePhotoPick),
    a &&
      a.addEventListener("click", () =>
        voiceRecorder ? stopVoiceRecording(!1) : startVoiceRecording(),
      ),
    i && i.addEventListener("click", () => stopVoiceRecording(!1)),
    n && n.addEventListener("click", () => stopVoiceRecording(!0)),
    c &&
      c.addEventListener("click", (e) => {
        e.target === c && closePhotoViewer();
      }),
    o && o.addEventListener("click", closePhotoViewer),
    chatMessagesEl.addEventListener("click", (e) => {
      const t = e.target.closest("[data-photo-slot]");
      if (t) return void openPhotoViewer(t.getAttribute("data-photo-slot"));
      const a = e.target.closest("[data-audio]");
      a && toggleChatAudio(a.getAttribute("data-audio"));
    }));
}
function setupDebugUi() {
  const e = document.getElementById("openDebugBtn"),
    t = document.getElementById("closeDebugBtn"),
    a = document.getElementById("debugRefreshBtn"),
    i = document.getElementById("debugCopyBtn"),
    n = document.getElementById("debugDownloadBtn"),
    r = document.getElementById("debugResetBtn"),
    c = document.getElementById("callQuality");
  (e && e.addEventListener("click", openDebugPanel),
    t && t.addEventListener("click", closeDebugPanel),
    a && a.addEventListener("click", renderDebugPanel),
    i && i.addEventListener("click", copyDebugReport),
    n && n.addEventListener("click", downloadDebugReport),
    r && r.addEventListener("click", hardResetConnection),
    c && c.addEventListener("click", openDebugPanel));
}
function setupChatMessageActions() {
  if (!chatMessagesEl) return;
  let pressTimer = null, pressEl = null, pressX = 0, pressY = 0;
  const getBubbleData = (node) => {
    const b = node && node.closest ? node.closest("[data-chat-id]") : null;
    return b ? { id: b.dataset.chatId, text: b.dataset.chatText || "", dir: b.dataset.chatDir || "in", el: b, box: b.getBoundingClientRect() } : null;
  };
  const onPress = (x, y, target) => {
    const d = getBubbleData(target);
    if (!d || !d.id) return;
    pressEl = d.el; pressX = x; pressY = y;
    clearTimeout(pressTimer);
    pressTimer = setTimeout(() => showChatActionMenu(x, y, d.id, d.text, d.dir), 550);
  };
  const cancelPress = () => { clearTimeout(pressTimer); pressTimer = null; };
  chatMessagesEl.addEventListener("touchstart", (ev) => {
    const t = ev.touches[0]; if (t) onPress(t.clientX, t.clientY, ev.target);
  }, { passive: !0 });
  chatMessagesEl.addEventListener("touchend", cancelPress, { passive: !0 });
  chatMessagesEl.addEventListener("touchmove", cancelPress, { passive: !0 });
  chatMessagesEl.addEventListener("mousedown", (ev) => onPress(ev.clientX, ev.clientY, ev.target));
  chatMessagesEl.addEventListener("mouseup", cancelPress);
  chatMessagesEl.addEventListener("mouseleave", cancelPress);
  chatMessagesEl.addEventListener("contextmenu", (ev) => {
    const d = getBubbleData(ev.target);
    if (d && d.id) { ev.preventDefault(); showChatActionMenu(ev.clientX, ev.clientY, d.id, d.text, d.dir); }
  });
  // Menu actions
  chatActionMenu && chatActionMenu.querySelectorAll("[data-act]").forEach((b) => {
    b.addEventListener("click", () => {
      const id = pendingActionId, text = chatActionMenu.dataset.text || "", dir = chatActionMenu.dataset.dir;
      const act = b.getAttribute("data-act");
      const name = dir === "out" ? (config.myRole === "user1" ? "You" : "You") : (chatPartnerName && chatPartnerName.innerText.trim()) || "Friend";
      if (act === "reply") setReply(id, text, name);
      else if (act === "react") showReactionBar(pressX || 100, pressY || 200);
      else if (act === "forward") forwardMessage(id);
      else if (act === "delete") deleteMessage(id);
    });
  });
  chatReactionBar && chatReactionBar.querySelectorAll("[data-emoji]").forEach((b) => {
    b.addEventListener("click", () => reactToMessage(pendingActionId, b.getAttribute("data-emoji")));
  });
  // Dismiss on outside tap
  document.addEventListener("click", (ev) => {
    if (chatActionMenu && !chatActionMenu.classList.contains("hidden") && !chatActionMenu.contains(ev.target) && !(chatMessagesEl && chatMessagesEl.contains(ev.target))) hideChatActionMenu();
    if (chatReactionBar && !chatReactionBar.classList.contains("hidden") && !chatReactionBar.contains(ev.target)) hideChatActionMenu();
  });
  const rcancel = document.getElementById("chatReplyCancel");
  rcancel && rcancel.addEventListener("click", clearReply);
}
function setupWhatsAppUi() {
  const nav = document.getElementById("waNav");
  nav && nav.querySelectorAll("button[data-tab]").forEach((b) =>
    b.addEventListener("click", () => switchWaTab(b.getAttribute("data-tab"))));
  document.querySelectorAll("#waChips button").forEach((b) =>
    b.addEventListener("click", () => setWaChip(b.getAttribute("data-chip"))));
  const search = document.getElementById("waSearch"),
    clear = document.getElementById("waSearchClear");
  search && search.addEventListener("input", () => {
    clear && clear.classList.toggle("hidden", !search.value);
    renderWaChatList();
  });
  clear && clear.addEventListener("click", () => {
    if (!search) return;
    search.value = "";
    clear.classList.add("hidden");
    renderWaChatList();
  });
  document.getElementById("callBackToChatsBtn")?.addEventListener("click", () => switchWaTab("chats"));
  document.getElementById("callScreenBackBtn")?.addEventListener("click", backFromCallScreen);
  document.getElementById("waNewChatBtn")?.addEventListener("click", () => openWaChat("friend"));
  document.getElementById("waCameraBtn")?.addEventListener("click", () => {
    showActiveCall();
    try { openCameraTest(); } catch (e) {}
  });
  document.querySelectorAll("[data-callchip]").forEach((b) =>
    b.addEventListener("click", () => {
      waCallChip = b.getAttribute("data-callchip");
      document.querySelectorAll("[data-callchip]").forEach((x) =>
        x.classList.toggle("active", x === b));
      renderWaCalls();
    }));
  const csearch = document.getElementById("waCallsSearch");
  csearch && csearch.addEventListener("input", renderWaCalls);
  document.getElementById("waCallsFab")?.addEventListener("click", () => {
    if (!getTargetPeerId()) { showToast("Pehle friend se pair karo"); return; }
    showActiveCall();
    startCall(!1);
  });
  document.getElementById("waMusicCard")?.addEventListener("click", () => {
    try {
      openMusicRoom && openMusicRoom().catch(() => {});
    } catch (e) {}
  });
  document.getElementById("waCallsMenuBtn")?.addEventListener("click", () => switchWaTab("settings"));
  document.getElementById("waMenuBtn")?.addEventListener("click", () => switchWaTab("settings"));
  document.getElementById("waUpdatesSettingsBtn")?.addEventListener("click", () => switchWaTab("settings"));
  document.getElementById("waMoreClose")?.addEventListener("click", () => switchWaTab("chats"));
  const fwd = (id, target) => {
    const b = document.getElementById(id), t = document.getElementById(target);
    b && t && b.addEventListener("click", () => {
      const m = document.getElementById("waMore");
      if (m) m.style.display = "none";
      t.click();
    });
  };
  fwd("moreMusic", "musicTopBtn");
  fwd("moreHistory", "historyBtn");
  fwd("moreShare", "shareLinkBtn");
  fwd("moreSettings", "toggleSetupModal");
  // Call by number → Calls tab par le jao aur input focus karo
  document.getElementById("moreNumber")?.addEventListener("click", () => {
    if (waMore) { waMore.style.display = "none"; waMore.classList.add("hidden"); }
    switchWaTab("calls");
    setTimeout(() => { try { document.getElementById("dialNumberInput")?.focus(); } catch (e) {} }, 100);
  });
  fwd("moreDebug", "openDebugBtn");
  fwd("waRefreshBtn", "appRefreshBtn");
  const vc = document.getElementById("chatVideoCallBtn"),
    cc = document.getElementById("chatVoiceCallBtn");
  vc && vc.addEventListener("click", () => {
    if (waChatMode === "saved") return;
    showActiveCall();
    startCall(!0);
  });
  cc && cc.addEventListener("click", () => {
    if (waChatMode === "saved") return;
    showActiveCall();
    startCall(!1);
  });
  setupChatMessageActions();
  switchWaTab("chats");
}
/* ---- Hardware / swipe back: step back one screen, never exit the app ----
 * Called from MainActivity.onBackPressed via evaluateJavascript.
 * Returns true when a screen was closed (Java must NOT background the app),
 * false when we're already on the home screen (Java shows the double-back hint).
 */
window.DuoCallBack = function () {
  try {
    // 0) call screen open -> one step back to Calls tab (call keeps running)
    var callView = document.getElementById("callView");
    if (callView && "flex" === callView.style.display) { backFromCallScreen(); return !0; }
    // 1) message action menu / reaction picker / reply bar
    if (chatActionMenu && !chatActionMenu.classList.contains("hidden")) { hideChatActionMenu(); return !0; }
    if (chatReactionBar && !chatReactionBar.classList.contains("hidden")) { hideChatActionMenu(); return !0; }
    if (chatReplyBar && !chatReplyBar.classList.contains("hidden")) { clearReply(); return !0; }
    if (emojiPanel && !emojiPanel.classList.contains("hidden")) { emojiPanel.classList.add("hidden"); return !0; }
    // 2) chat screen open -> close chat, stay in Chats tab
    if (chatModal && "flex" === chatModal.style.display) { closeChat(); return !0; }
    // 3) music room open -> close it (already in a tab)
    if (musicRoom && "flex" === musicRoom.style.display && !musicRoom.classList.contains("music-room-minimized")) {
      closeMusicRoom(); return !0;
    }
    // 4) small modals
    var modals = ["setupModal", "historyModal", "effectsPanel", "debugModal"];
    for (var i = 0; i < modals.length; i++) {
      var el = document.getElementById(modals[i]);
      if (el && !el.classList.contains("hidden")) {
        el.classList.add("hidden");
        el.style.display = "none";
        return !0;
      }
    }
    // 5) Settings / Updates / Calls tab -> go back to Chats
    if (waTab && waTab !== "chats") { switchWaTab("chats"); return !0; }
  } catch (e) {}
  return !1;
};
/* Called from MainActivity.onResume when returning from background. Clears
 * stale call-only UI state and repaints the current tab so the screen never
 * comes back blank/stuck. */
window.DuoCallResume = function () {
  try {
    var ac = document.getElementById("activeControls"),
      nav = document.getElementById("waNav"),
      call = document.getElementById("callView");
    // A backgrounded call screen can leave wa-in-call / nav hidden behind.
    // If no call is actually active, restore the normal tab UI.
    var active = !!(ac && !ac.classList.contains("hidden")) || document.body.classList.contains("wa-in-call");
    // During a real call (incoming/connecting/connected/reconnecting) never
    // hide the call screen on resume — that left the app blank/white.
    if (callPhase !== "idle" && callPhase !== "ended") return !0;
    // Screen-off / PiP can pause the YouTube iframe while the Java service
    // stays alive. Resume it as soon as the app comes back.
    try {
      resumeMusicIfNeeded();
    } catch (e) {}
    if (!active && call && "flex" === call.style.display) {
      // Call screen was showing but no call is active -> restore Calls tab.
      backFromCallScreen();
      return !0;
    }
    if (!active && nav && (waTab === "chats" || waTab === "updates" || waTab === "settings")) {
      nav.classList.remove("hidden");
    }
    if (waTab === "calls") renderWaCalls();
    else if (waTab === "chats") renderWaChatList();
    else if (waTab === "updates") renderWaUpdates();
    try {
      window.DuoCallRefreshFullScreenStatus && window.DuoCallRefreshFullScreenStatus();
    } catch (e) {}
  } catch (e) {}
  return !0;
};
installDebugHooks();
setupMediaUi();
setupDebugUi();
setupWhatsAppUi();

function updatePushDiag() {
  const duo = window.DuoCallNative;
  if (!duo || typeof duo.pushDiag !== "function") return;
  if (pushDiagLine) {
    const extra =
      typeof duo.presenceDiag === "function" ? " · " + duo.presenceDiag() : "";
    pushDiagLine.innerHTML = "Push: " + duo.pushDiag() + extra;
  }
  if (bgStatusLine)
    bgStatusLine.innerHTML =
      "Background: " + (typeof duo.bgState === "function" ? duo.bgState() : "—");
}
setInterval(updatePushDiag, 2000);
updatePushDiag();

/* ================= Connection resilience: auto role + presence retry (v70) ================= */
var roleRecoveryTimer = null,
  roleRecoveryAttempt = 0,
  roleRecoveryGaveUp = !1,
  roleRecoverySwaps = 0,
  roleRecoveryLastSwappedAt = 0,
  peerRestartTimer = null,
  lastResumeCheckAt = 0;

function displayRoleName(e) {
  return "user1" === e ? "User 1 (Me)" : "User 2 (Friend)";
}
function markRoleSuccess() {
  (roleRecoveryTimer &&
    (clearTimeout(roleRecoveryTimer), (roleRecoveryTimer = null)),
    (roleRecoveryAttempt = 0),
    (roleRecoveryGaveUp = !1),
    (roleRecoveryLastSwappedAt = 0));
}
function resetRoleRecovery() {
  (markRoleSuccess(), (roleRecoverySwaps = 0));
}
function schedulePeerRestart(e) {
  (peerRestartTimer && clearTimeout(peerRestartTimer),
    (peerRestartTimer = setTimeout(() => {
      peerRestartTimer = null;
      try {
        initPeer();
      } catch (e) {}
    }, Math.max(50, Number(e) || 250))));
}
function handleRoleConflict(e) {
  // DIRECT-CALL: peer IDs are unique device IDs, so role collisions cannot
  // happen. Never run the old user1<->user2 auto-swap "search" loop again.
  if (e !== peer) return;
  if (peer === e) {
    try {
      e.destroy();
    } catch (err) {}
  }
  peer = null;
  peerReady = !1;
  p2pStatusDot && (p2pStatusDot.className = "w-2 h-2 rounded-full bg-amber-500 animate-pulse");
  p2pStatusText && (p2pStatusText.innerText = "Reconnecting...");
  schedulePeerRestart(1200);
  return;
  if (peerRestartTimer && (clearTimeout(peerRestartTimer), (peerRestartTimer = null)), !1 === config.autoRole)
    return (
      (peerReady = !1),
      (p2pStatusDot.className = "w-2 h-2 rounded-full bg-red-500"),
      (p2pStatusText.innerText = "ID already in use"),
      void showToast("ID already in use! Setup me doosra role chuno.")
    );
  if (roleRecoveryGaveUp) return;
  roleRecoveryAttempt += 1;
  const t = roleRecoveryAttempt;
  if (t > 6)
    return (
      (roleRecoveryGaveUp = !0),
      (p2pStatusDot.className = "w-2 h-2 rounded-full bg-red-500"),
      (p2pStatusText.innerText = "Role conflict — Setup kholo"),
      showToast("Dono phones par same role lag raha hai. Setup → role badlo."),
      setTimeout(() => {
        "visible" === document.visibilityState &&
          !peerReady &&
          (resetRoleRecovery(), schedulePeerRestart(300));
      }, 3e4),
      void 0
    );
  const a = [0, 2200, 600, 5e3, 1200, 8e3][Math.min(t, 5)] + Math.floor(400 * Math.random()),
    i = t % 2 == 0;
  (peer === e && ((peer = null), (peerReady = !1)),
    (() => {
      try {
        stopPartnerPresence();
      } catch (e) {}
    })(),
    (() => {
      try {
        e.destroy();
      } catch (e) {}
    })(),
    (p2pStatusDot.className = "w-2 h-2 rounded-full bg-amber-500 animate-pulse"),
    (p2pStatusText.innerText = i
      ? "Role adjust kar raha hoon..."
      : 1 === t
        ? "ID busy — purani session release ho rahi hai..."
        : "Registration retry..."),
    (roleRecoveryTimer = setTimeout(() => {
      roleRecoveryTimer = null;
      if (i) {
        const e = "user1" === config.myRole ? "user2" : "user1";
        ((config.myRole = e),
          (config.roleSource = "auto"),
          (roleRecoverySwaps += 1),
          (roleRecoveryLastSwappedAt = Date.now()));
        try {
          saveConfig();
        } catch (e) {}
        try {
          updateRoleUI();
        } catch (e) {}
        try {
          syncPushSubscription();
        } catch (e) {}
        showToast("🔁 Role auto-switched → " + displayRoleName(e));
      }
      try {
        initPeer();
      } catch (e) {}
    }, a)));
}
function hardResetConnection() {
  try {
    (showToast("🔄 Connection reset..."), resetRoleRecovery());
    try {
      stopPartnerPresence();
    } catch (e) {}
    if (peer) {
      try {
        peer.destroy();
      } catch (e) {}
    }
    ((peer = null), (peerReady = !1), schedulePeerRestart(150));
  } catch (e) {
    showToast("Reset fail");
  }
}
function manualPresenceRetry() {
  try {
    if (roleRecoveryTimer)
      return void showToast("Registration chal rahi hai — 2 sec ruko");
    if (!peer || peer.destroyed)
      return (
        resetRoleRecovery(),
        schedulePeerRestart(120),
        void showToast("🔄 Reconnecting...")
      );
    if (!peerReady) {
      (peer.disconnected && !peer.destroyed && peer.reconnect && peer.reconnect(),
        setTimeout(() => {
          peerReady || (resetRoleRecovery(), schedulePeerRestart(150));
        }, 1600),
        showToast("🔄 Reconnecting..."));
      return;
    }
    (stopPartnerPresence(),
      (presenceRetryMs = 1500),
      startPartnerPresence());
    try {
      const n = window.DuoCallNative;
      if (n && "function" == typeof n.presencePing) n.presencePing();
      refreshNativePresence();
    } catch (e) {}
    try {
      musicRoomActive() &&
        sendMusic({ ...musicHelloPayload(), request: !0, reason: "manual-retry" });
    } catch (e) {}
    showToast("🔄 Partner ko dobara dhoond raha hoon...");
  } catch (e) {
    showToast("Retry fail");
  }
}
function resumeConnectionCheck() {
  try {
    if ("visible" !== document.visibilityState) return;
    refreshNativePresence();
    if (Date.now() - lastResumeCheckAt < 4e3) return;
    lastResumeCheckAt = Date.now();
    if (!peer || peer.destroyed)
      return void (roleRecoveryTimer || (resetRoleRecovery(), schedulePeerRestart(300)));
    if (!peerReady && peer.disconnected && !peer.destroyed)
      try {
        peer.reconnect();
      } catch (e) {}
    if (!1 === presenceEnabled || hasOpenPresenceConn()) return;
    (presenceRetryMs = 1500, ensurePresenceConnection());
  } catch (e) {}
}
function sanitizeRadioPlaybackState() {
  try {
    let e = !1;
    radioState.station
      ? radioState.playing &&
        (!radioAudio || !radioAudio.currentSrc) &&
        ((radioState.playing = !1), (e = !0))
      : ((radioState.playing || radioState.loading) &&
          ((radioState.playing = !1), (radioState.loading = !1), (e = !0)));
    e && updateRadioUI();
  } catch (e) {}
}
function setupResilienceUi() {
  const e = document.getElementById("partnerStatusRow"),
    t = document.getElementById("autoRoleToggle"),
    a = document.getElementById("toggleSetupModal");
  (e && e.addEventListener("click", manualPresenceRetry),
    t && (t.checked = !1 !== config.autoRole),
    a &&
      a.addEventListener("click", () => {
        t && (t.checked = !1 !== config.autoRole);
      }));
  (document.addEventListener("visibilitychange", resumeConnectionCheck),
    window.addEventListener("pageshow", resumeConnectionCheck),
    window.addEventListener("online", () => {
      presenceRetryMs = 1500;
      resumeConnectionCheck();
    }),
    setInterval(() => {
      try {
        if ("visible" !== document.visibilityState) return;
        if (!presenceEnabled || !peer || !peerReady) return;
        if (hasOpenPresenceConn() || presenceProbeActive) return;
        if (Date.now() - presenceProbeAt < 8e3) return;
        ((presenceRetryMs = Math.min(presenceRetryMs, 3e3)),
          ensurePresenceConnection());
      } catch (e) {}
    }, 1e4),
    setTimeout(sanitizeRadioPlaybackState, 3e3),
    document.addEventListener("visibilitychange", () => {
      "visible" === document.visibilityState && sanitizeRadioPlaybackState();
    }));

    // कॉलर ने कैंसल बटन दबाए बिना टैब/ऐप बंद कर दिया या बैकग्राउंड में डाल दिया →
    // कैली के फ़ोन पर रिंगिंग चलती रहे। पेज छूटने या छिपने पर कैंसल पुश भेजें
    // ताकि रिंग तुरंत रुके।
    function sendOutgoingCancel() {
      if (isStartingCall && !currentCall && !callConnected && activeCallId) {
        try {
          notifyRemoteCancel(activeCallId);
        } catch (e) {}
      }
    }
    window.addEventListener("pagehide", sendOutgoingCancel);
    document.addEventListener("visibilitychange", () => {
      if ("hidden" === document.visibilityState) sendOutgoingCancel();
    });
}
setupResilienceUi();

/* ===== Lite mode switch (Settings) =====
   Removes shadows/gradients/animations to give scrolling a clean frame
   budget on weak devices. Off by default in a browser, on by default in the
   APK; the switch is remembered per device. */
(function () {
  var KEY = "duocall_lite_mode";
  var btn = document.getElementById("liteModeBtn");
  var isOn = function () {
    return document.documentElement.classList.contains("dc-lite");
  };
  var paint = function () {
    if (!btn) return;
    btn.innerHTML =
      '<i class="fa-solid fa-gauge-high mr-1"></i> Lite mode (fast scroll): ' +
      (isOn() ? "ON" : "OFF");
  };
  paint();
  if (!btn) return;
  btn.addEventListener("click", function () {
    var next = !isOn();
    document.documentElement.classList.toggle("dc-lite", next);
    try {
      localStorage.setItem(KEY, next ? "1" : "0");
    } catch (e) {}
    paint();
    try {
      window.dispatchEvent(new Event("duocall-lite-change"));
    } catch (e) {}
  });
})();

/* ===== Frame-time meter (Settings -> Show FPS) =====
   Two numbers decide everything:

   fps  = requestAnimationFrame callbacks per second. Low fps means the
          compositor/renderer is not producing frames.
   tick = setInterval(100ms) callbacks per second (10 = healthy). If tick stays
          at 10 while fps is 2, the JS thread is fine and the rendering side is
          stalled. If tick also collapses, JS itself is blocking.

   The second line shows devicePixelRatio, the viewport size and the document
   visibility, which is what a WebView reports when it is being throttled. */
(function () {
  var badge = document.getElementById("dcFps");
  var btn = document.getElementById("fpsBtn");
  var KEY = "duocall_show_fps";
  var on = false;
  try {
    on = localStorage.getItem(KEY) === "1";
  } catch (e) {}
  var frames = 0, ticks = 0, jank = 0, worst = 0, last = 0, startedAt = 0;

  var paint = function () {
    if (badge) badge.classList.toggle("hidden", !on);
    if (btn) {
      btn.innerHTML =
        '<i class="fa-solid fa-gauge mr-1"></i> Show FPS: ' + (on ? "ON" : "OFF");
    }
  };
  paint();

  if (btn) {
    btn.addEventListener("click", function () {
      on = !on;
      try {
        localStorage.setItem(KEY, on ? "1" : "0");
      } catch (e) {}
      last = startedAt = 0;
      frames = ticks = jank = worst = 0;
      paint();
    });
  }

  setInterval(function () {
    if (on) ticks++;
  }, 100);

  var loop = function (now) {
    requestAnimationFrame(loop);
    if (!on) return;
    if (!last) {
      last = startedAt = now;
      return;
    }
    var dt = now - last;
    last = now;
    frames++;
    if (dt > 33.4) jank++;
    if (dt > worst) worst = dt;
    if (now - startedAt < 1000) return;

    var fps = Math.round((frames * 1000) / (now - startedAt));
    var vv = window.visualViewport;
    if (badge) {
      badge.innerHTML =
        fps + "fps " + ticks + "t/s worst" + Math.round(worst) + "ms jank" + jank +
        "<br>dpr" + (window.devicePixelRatio || 1).toFixed(2) +
        " " + Math.round(window.innerWidth) + "x" + Math.round(window.innerHeight) +
        (vv ? " scale" + vv.scale.toFixed(2) : "") +
        " " + (document.hidden ? "HIDDEN" : "vis") +
        (document.documentElement.classList.contains("dc-lite") ? " lite" : " nolite") +
        (document.documentElement.classList.contains("duocall-apk") ? " apk" : " web");
    }
    frames = ticks = jank = 0;
    worst = 0;
    startedAt = now;
  };
  requestAnimationFrame(loop);
})();

/* ===== Scroll benchmark (Settings -> Scroll benchmark) =====
   Runs four short scroll tests and prints them in a panel on screen (not an
   alert: the APK never overrides onJsAlert, so alert() is silently dropped).

     A  the real Settings list
     B  the same list with every effect flattened
     C  a plain text list at the same size
     D  the same plain text list rasterised at half resolution

   D fast + C slow => the WebView is fill-rate bound and the fix is the
   rendering resolution, not CSS. C fast + A slow => the page paint is heavy.
   A/B/C/D all slow => the WebView itself cannot produce frames. */
(function () {
  var btn = document.getElementById("benchBtn");
  if (!btn) return;

  var style = document.createElement("style");
  style.id = "dcBenchStyle";
  style.textContent =
    'html.dc-bench-flat *,html.dc-bench-flat *::before,html.dc-bench-flat *::after{' +
    'background-image:none!important;box-shadow:none!important;text-shadow:none!important;' +
    'border-radius:0!important;filter:none!important;-webkit-backdrop-filter:none!important;' +
    'backdrop-filter:none!important;animation:none!important;transition:none!important;' +
    'outline:none!important}' +
    'html.dc-bench-flat,html.dc-bench-flat body,html.dc-bench-flat #setupModal,' +
    'html.dc-bench-flat #setupScroll,html.dc-bench-flat [class*="bg-"]{' +
    'background:#0b141a!important;background-image:none!important}' +
    'html.dc-bench-bare body > *:not(#dcBench):not(#dcBenchReport){display:none!important}';
  document.head.appendChild(style);

  var bench = null;
  var getBench = function () {
    if (bench) return bench;
    bench = document.createElement("div");
    bench.id = "dcBench";
    bench.setAttribute(
      "style",
      "position:fixed;inset:0;z-index:2147483000;display:none;overflow-y:auto;background:#0b141a;" +
        "color:#e5e7eb;font:14px/1.6 system-ui,sans-serif;padding:12px;" +
        "-webkit-overflow-scrolling:touch;transform-origin:top left"
    );
    var html = "";
    for (var i = 0; i < 300; i++) {
      html +=
        "<p>Benchmark row " + i +
        " — quick brown fox jumps over the lazy dog 0123456789.</p>";
    }
    bench.innerHTML = html;
    document.body.appendChild(bench);
    return bench;
  };

  var measure = function (scroller, ms) {
    return new Promise(function (resolve) {
      var frames = 0, start = 0, dir = 1;
      var step = function (now) {
        if (!start) start = now;
        frames++;
        var max = scroller.scrollHeight - scroller.clientHeight;
        if (scroller.scrollTop >= max - 2) dir = -1;
        else if (scroller.scrollTop <= 0) dir = 1;
        scroller.scrollTop = scroller.scrollTop + 45 * dir;
        if (now - start < ms) requestAnimationFrame(step);
        else resolve(Math.max(1, Math.round((frames * 1000) / (now - start))));
      };
      requestAnimationFrame(step);
    });
  };

  var wait = function (ms) {
    return new Promise(function (r) {
      setTimeout(r, ms);
    });
  };

  var panel = function (text) {
    var old = document.getElementById("dcBenchReport");
    if (old) old.parentNode.removeChild(old);
    var d = document.createElement("div");
    d.id = "dcBenchReport";
    d.setAttribute(
      "style",
      "position:fixed;inset:0;z-index:2147483646;background:#0b141a;color:#e5e7eb;" +
        "padding:18px;font:13px/1.55 ui-monospace,monospace;overflow:auto;" +
        "white-space:pre-wrap"
    );
    var pre = document.createElement("div");
    pre.textContent = text;
    var close = document.createElement("button");
    close.textContent = "Close";
    close.setAttribute(
      "style",
      "margin-top:16px;padding:10px 18px;border-radius:10px;border:1px solid #3f3f46;" +
        "background:#27272a;color:#e5e7eb;font:14px system-ui,sans-serif"
    );
    close.onclick = function () {
      d.parentNode.removeChild(d);
    };
    d.appendChild(pre);
    d.appendChild(close);
    document.body.appendChild(d);
  };

  btn.addEventListener("click", function () {
    if (btn.disabled) return;
    var scroller = document.getElementById("setupScroll");
    if (!scroller) return;
    btn.disabled = true;
    var label = btn.innerHTML;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin mr-1"></i> Benchmark…';
    var root = document.documentElement;
    var b = getBench();
    var res = {};
    var MS = 1500;

    var resetBench = function () {
      b.style.transform = "";
      b.style.width = "";
      b.style.height = "";
      b.scrollTop = 0;
    };

    var native = window.DuoCallNative;
    try {
      if (native && native.startProbe) native.startProbe();
      if (native && native.startWatch) native.startWatch();
    } catch (e) {}

    scroller.scrollTop = 0;
    wait(250)
      .then(function () {
        return measure(scroller, MS);
      })
      .then(function (fps) {
        res.a = fps;
        scroller.scrollTop = 0;
        root.classList.add("dc-bench-flat");
        return wait(250);
      })
      .then(function () {
        return measure(scroller, MS);
      })
      .then(function (fps) {
        res.b = fps;
        root.classList.remove("dc-bench-flat");
        root.classList.add("dc-bench-bare");
        b.style.display = "block";
        resetBench();
        return wait(250).then(function () {
          return measure(b, MS);
        });
      })
      .then(function (fps) {
        res.c = fps;
        b.style.transform = "scale(0.5)";
        b.style.width = "200%";
        b.style.height = "200%";
        b.scrollTop = 0;
        return wait(250).then(function () {
          return measure(b, MS);
        });
      })
      .then(function (fps) {
        res.d = fps;
        resetBench();
        b.style.display = "none";
        root.classList.remove("dc-bench-bare", "dc-bench-flat");
        var nativeLine = "native vsync: (no bridge)";
        var watchText = "";
        try {
          if (native && native.watch) watchText = String(native.watch());
        } catch (e) {}
        try {
          if (native && native.probe) {
            var f = String(native.probe()).split("|");
            nativeLine =
              "native vsync: " + (f[1] === "-1" || f[1] === "undefined" ? "n/a" : f[1] + " fps") +
              " · display " + f[2] + "Hz · hwAccel " + (f[3] === "1" ? "yes" : "NO") +
              " · lowRam " + (f[4] === "1" ? "yes" : "no") +
              " · powerSave " + (f[5] === "1" ? "YES" : "no");
            res.device = f[6] + " · Android " + f[7];
          }
        } catch (e) {}
        panel(
          "Scroll benchmark\n" +
            "dpr " + (window.devicePixelRatio || 1) +
            " · " + Math.round(window.innerWidth) + "x" + Math.round(window.innerHeight) +
            " · lite " + (root.classList.contains("dc-lite") ? "ON" : "off") +
            " · " + (root.classList.contains("duocall-apk") ? "APK" : "web") +
            " · DOM " + document.getElementsByTagName("*").length + " nodes\n\n" +
            "A  settings, as is        " + res.a + " fps\n" +
            "B  settings, no effects   " + res.b + " fps\n" +
            "C  plain text             " + res.c + " fps\n" +
            "D  plain text at 50%      " + res.d + " fps\n\n" +
            nativeLine + "\n" +
            (res.device ? res.device + "\n" : "") +
            (watchText ? "\n--- UI thread ---\n" + watchText + "\n" : "") +
            "\nIsi screen ka screenshot bhej dein."
        );
      })
      .catch(function (e) {
        root.classList.remove("dc-bench-flat", "dc-bench-bare");
        b.style.display = "none";
        panel("Benchmark error:\n" + e);
      })
      .then(function () {
        btn.disabled = false;
        btn.innerHTML = label;
      });
  });
})();
