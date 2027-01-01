import React, { useState, useRef, useEffect } from "react";
import "./video.css";
import ThumbUpOutlinedIcon from "@mui/icons-material/ThumbUpOutlined";
import ThumbDownAltOutlinedIcon from "@mui/icons-material/ThumbDownAltOutlined";
import ReplyIcon from "@mui/icons-material/Reply";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import FullscreenIcon from "@mui/icons-material/Fullscreen";
import FullscreenExitIcon from "@mui/icons-material/FullscreenExit";
import { Link, useParams, useNavigate, useLocation } from "react-router-dom";
import { supabase } from "../../config/supabase";
import useViewTracker from "../../Component/Reels/useViewTracker";
import { logHistory } from "../History/History";
import useNetworkQuality from "../../hooks/useNetworkQuality";
import { getAdaptiveVideoSrc } from "../../utils/videoQuality";
import ReportModal from "../../Component/Moderation/ReportModal";
import ExpandableText from "../../Component/ExpandableText/ExpandableText";
// PERF: AutoPlayVideo import removed — the suggestions list no longer
// mounts a <video> element per suggestion (see SuggestionThumb below).
import CommentMediaPicker from "../../Component/Shared/CommentMediaPicker";
// Attached-song mini player — shown when a video carries `song`
// ({ title, artist, cover, url }), same component used in PostCard.jsx /
// Reels.jsx / PostComposer.jsx / VideoUpload.jsx.
import SongAttachmentCard from "../../Component/Shared/SongAttachmentCard";
// Hover-to-preview wrapper for thumbnails — used in the suggestions
// sidebar below, same component the Home feed cards use.
import PreviewThumb from "../../Component/Shared/PreviewThumb";
// hls.js gives adaptive-bitrate HLS playback in every browser that
// doesn't support it natively (i.e. everything except Safari/iOS).
// Install with: npm install hls.js
// If your video_url values are still plain .mp4 (no .m3u8 manifest),
// this whole path is a no-op and playback falls back to the existing
// <source> tag exactly as before.
import Hls from "hls.js";
// "Retry sound after the visitor's next interaction" gate used by the
// Posts tab and the Home cards — see utils/audioUnlock.js.
import { onUserInteract } from "../../utils/audioUnlock";
// Shared sound arbiter — the same one the Home feed cards, the
// hover-preview thumbnails and the Reels page use, so only one thing on
// the page has sound at a time. The player claims it while it is
// genuinely audible (playing and unmuted), releases it the moment it is
// muted/paused/unmounted, and goes quiet (mutes itself, keeps playing)
// if something else claims it. `soundPrefs` is the shared mute
// preference.
import { claimSound, releaseSound, soundPrefs } from "../../utils/soundArbiter";
// Fresh random order for next/prev/suggestions on every load.
import { shuffleArray } from "../../utils/shuffleArray";
// Interested / Not interested for videos.
import useContentFeedback, { FeedbackToast } from "../../hooks/useContentFeedback";
// A small prompt appears when the visitor meets a NEW creator's video
// after they've already gone through a few videos — see
// src/hooks/useFeedbackPrompt.jsx for the exact rules.
import useFeedbackPrompt, { FeedbackPrompt } from "../../hooks/useFeedbackPrompt";
// NOTE: notifyUser() is not used in this file. Like/comment
// notifications are owned by the notify_on_like / notify_on_comment DB
// triggers, and Connect requests/accepts by the notify_on_subscribe /
// notify_on_connect_accept DB triggers — see
// connection_request_migration.sql.

// ── Relative-time formatter for comment/upload timestamps (e.g. "3h ago").
//
//    FIX: Supabase/Postgres `timestamp` (no timezone) columns come back
//    as strings like "2024-06-01 10:00:00" — no "T", no "Z", no offset.
//    `new Date(...)` parses a string in that shape as LOCAL time, not
//    UTC, which silently shifts every relative time by the browser's
//    UTC offset. If the string has no explicit timezone marker, we
//    treat it as UTC before parsing. Strings that already carry a "Z"
//    or a numeric offset pass through unchanged.
import DoubleTapHint from "../../Component/Shared/DoubleTapHint";

const timeAgo = (dateStr) => {
  if (!dateStr) return "";

  let normalized = dateStr;
  if (typeof normalized === "string" && !/[zZ]|[+-]\d\d:?\d\d$/.test(normalized)) {
    normalized = normalized.replace(" ", "T") + "Z";
  }

  const date = new Date(normalized);
  if (isNaN(date)) return dateStr;
  const diff = Math.floor((Date.now() - date.getTime()) / 1000);
  if (diff < 60) return "just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 2592000) return `${Math.floor(diff / 86400)}d ago`;
  if (diff < 31536000) return `${Math.floor(diff / 2592000)}mo ago`;
  return `${Math.floor(diff / 31536000)}y ago`;
};

// ── Comment translate stub — see the matching note in Reels.jsx. This
// is NOT a real translation service, just a small word-swap dictionary
// so "Translate to Hindi" does something visible. Swap the body of this
// function for a real API call later without touching any call sites.
const HINDI_STUB_DICT = {
  hello: "नमस्ते", hi: "नमस्ते", love: "प्यार", you: "तुम", beautiful: "खूबसूरत",
  nice: "अच्छा", good: "अच्छा", great: "शानदार", awesome: "बहुत बढ़िया",
  thanks: "धन्यवाद", thank: "धन्यवाद", amazing: "अद्भुत", wow: "वाह",
  song: "गाना", dance: "नृत्य", video: "वीडियो", congratulations: "बधाई हो",
  congrats: "बधाई हो", happy: "खुश", cute: "प्यारा", pretty: "सुंदर",
};
const stubTranslateToHindi = (text) => {
  if (!text) return text;
  const translated = text.replace(/[A-Za-z']+/g, (word) => {
    const hit = HINDI_STUB_DICT[word.toLowerCase()];
    return hit || word;
  });
  return translated === text ? `${text} (डेमो अनुवाद उपलब्ध नहीं)` : translated;
};

// ── Single comment row — used for both top-level comments and their
//    (one level deep) replies. Renders the kebab menu (Share/Report/
//    Save), Like/Dislike with counts, a Reply button (top-level only),
//    the Translate-to-Hindi toggle, and an attached GIF/sticker image
//    when the comment has one (comment.attachmentUrl).
const VideoCommentRow = ({
  comment,
  currentUser,
  isReply,
  isTranslated,
  isMenuOpen,
  onToggleMenu,
  onLike,
  onDislike,
  onSave,
  onShare,
  onReport,
  onToggleTranslate,
  onReplyClick,
}) => {
  const iLiked = comment.likedBy.includes(currentUser);
  const iDisliked = comment.dislikedBy.includes(currentUser);
  const iSaved = comment.savedBy.includes(currentUser);
  const displayText = isTranslated ? stubTranslateToHindi(comment.text) : comment.text;

  return (
    <div className="youtubeSelfComment">
      <img
        className="video_youtubeSelfCommentProfile"
        src={`https://ui-avatars.com/api/?name=${encodeURIComponent(comment.user || "U")}&background=7c3aed&color=fff&size=42`}
        alt="commenter"
      />
      <div className={`others_commentSection${isReply ? " yt_comment_item--reply" : ""}`}>
        <div className="others_commentSectionHeader">
          <div className="channelName_comment">{comment.user}</div>
          <div className="yt_comment_header_right">
            {comment.date && <div className="commentTimingOthers">{timeAgo(comment.date)}</div>}
            <div className="yt_comment_menu_wrap">
              <span className="yt_comment_menu_btn" onClick={onToggleMenu}>⋯</span>
              {isMenuOpen && (
                <div className="yt_comment_dropdown">
                  <div className="yt_comment_dropdown_item" onClick={onShare}>↪ Share</div>
                  <div className="yt_comment_dropdown_item" onClick={onReport}>🚩 Report</div>
                  <div className="yt_comment_dropdown_item" onClick={onSave}>
                    {iSaved ? "🔖 Unsave" : "🔖 Save"}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
        {comment.attachmentUrl && (
          <img
            src={comment.attachmentUrl}
            alt={comment.attachmentType === "sticker" ? "sticker" : "GIF"}
            className={`video_comment_media${comment.attachmentType === "sticker" ? " video_comment_media--sticker" : ""}`}
          />
        )}
        {displayText && (
          <div className="otherCommentSectionComment">{displayText}</div>
        )}
        <div className="yt_comment_action_row">
          <button
            className={`yt_comment_like_btn${iLiked ? " yt_comment_like_active" : ""}`}
            onClick={onLike}
          >
            👍{comment.likedBy.length > 0 ? ` ${comment.likedBy.length}` : ""}
          </button>
          <button
            className={`yt_comment_dislike_btn${iDisliked ? " yt_comment_dislike_active" : ""}`}
            onClick={onDislike}
          >
            👎{comment.dislikedBy.length > 0 ? ` ${comment.dislikedBy.length}` : ""}
          </button>
          {!isReply && (
            <button className="yt_comment_reply_btn" onClick={onReplyClick}>Reply</button>
          )}
          {displayText && (
            <button className="yt_comment_translate_btn" onClick={onToggleTranslate}>
              {isTranslated ? "Show original" : "Translate to Hindi"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

const getCloudinaryThumbnail = (videoUrl) => {
  if (!videoUrl || !videoUrl.includes("cloudinary.com")) return null;
  return videoUrl
    .replace("/video/upload/", "/video/upload/so_0/")
    .replace(/\.(mp4|webm|mov|avi|mkv)(\?.*)?$/i, ".jpg");
};

const getVideoType = (src) => {
  if (!src) return "video/mp4";
  const ext = src.split(".").pop().split("?")[0].toLowerCase();
  const types = {
    mp4: "video/mp4",
    webm: "video/webm",
    mov: "video/quicktime",
    mkv: "video/x-matroska",
    avi: "video/x-msvideo",
    wmv: "video/x-ms-wmv",
    flv: "video/x-flv",
    ogg: "video/ogg",
    ogv: "video/ogg",
  };
  return types[ext] || "video/mp4";
};

const isUnsupportedFormat = (src) => {
  if (!src) return false;
  if (src.includes("cloudinary.com") || src.includes("supabase")) return false;
  const ext = src.split(".").pop().split("?")[0].toLowerCase();
  return ["avi", "wmv", "mkv", "flv"].includes(ext);
};

// HLS manifests are served as .m3u8. Everything else (mp4/webm/etc)
// keeps using the existing native <source> path untouched.
const isHlsSource = (src) => !!src && /\.m3u8(\?.*)?$/i.test(src);

const QUALITY_LABELS = {
  low: "240p",
  medium: "360p",
  high: "720p HD",
};

const scrollToTopInstant = () => {
  window.scrollTo(0, 0);
  document.documentElement.scrollTop = 0;
  document.body.scrollTop = 0;
  let el = document.getElementById("root");
  while (el) {
    el.scrollTop = 0;
    el = el.parentElement;
  }
};

const scrollToTopDeferred = () => {
  scrollToTopInstant();
  requestAnimationFrame(() => {
    scrollToTopInstant();
    setTimeout(scrollToTopInstant, 0);
    setTimeout(scrollToTopInstant, 100);
  });
};

const isMobileDevice = () =>
  typeof window !== "undefined" &&
  (window.matchMedia("(max-width: 768px)").matches ||
    "ontouchstart" in window ||
    navigator.maxTouchPoints > 0);

// Fallback avatar generator — used whenever a real avatar_url is missing or fails to load
const getFallbackAvatar = (name) =>
  `https://ui-avatars.com/api/?name=${encodeURIComponent(
    name || "U"
  )}&background=7c3aed&color=fff&size=42`;

// ─────────────────────────────────────────────────────────────────────────────
// Fullscreen API helpers — cross-browser (standard + webkit/moz/ms prefixes),
// plus the iOS Safari fallback (webkitEnterFullscreen/webkitExitFullscreen,
// which live on the <video> element itself rather than requestFullscreen on
// a wrapper, since iOS Safari doesn't support fullscreening arbitrary
// elements — only the video element's own native player chrome).
// ─────────────────────────────────────────────────────────────────────────────
const getFullscreenElement = () =>
  document.fullscreenElement ||
  document.webkitFullscreenElement ||
  document.mozFullScreenElement ||
  document.msFullscreenElement ||
  null;

const requestFullscreenOn = (el) => {
  if (!el) return;
  if (el.requestFullscreen) el.requestFullscreen();
  else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen();
  else if (el.webkitEnterFullscreen) el.webkitEnterFullscreen(); // iOS Safari <video>
  else if (el.mozRequestFullScreen) el.mozRequestFullScreen();
  else if (el.msRequestFullscreen) el.msRequestFullscreen();
};

// Checks whether an element actually supports being the fullscreen
// target (arbitrary-element fullscreen isn't available everywhere — e.g.
// iOS Safari only supports it on <video> itself), so we know whether to
// fullscreen our wrapper <div> (keeps our custom controls visible)
// or fall back to fullscreening the bare <video> (native controls only).
const supportsElementFullscreen = (el) =>
  !!(
    el &&
    (el.requestFullscreen ||
      el.webkitRequestFullscreen ||
      el.mozRequestFullScreen ||
      el.msRequestFullscreen)
  );

const exitFullscreen = () => {
  if (document.exitFullscreen) document.exitFullscreen();
  else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
  else if (document.mozCancelFullScreen) document.mozCancelFullScreen();
  else if (document.msExitFullscreen) document.msExitFullscreen();
};

// NEW: Picture in picture support check. False in browsers without the
// API (e.g. Firefox desktop), in which case the ⋮ menu item is hidden.
const isPipSupported = () =>
  typeof document !== "undefined" && !!document.pictureInPictureEnabled;

// Thumbnail for a suggestion card. Uses the stored thumbnail image
// when it loads; if the URL is missing or the image fails, it shows a
// plain placeholder.
//
// PERF: this used to fall back to mounting an <AutoPlayVideo> (a real
// <video> element fetching the file's first frame) for every suggestion
// without a thumbnail — i.e. dozens of extra video elements fetching and
// decoding while the main video was playing. The fallback is now a
// lightweight placeholder. To get real thumbnails for R2 videos, generate
// and store `thumbnail_url` when the video is uploaded.
const SuggestionThumb = ({ thumbnail, title }) => {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [thumbnail]);

  if (thumbnail && !imgFailed) {
    return (
      <img
        src={thumbnail}
        className="video_suggestion_thumbnail_img"
        alt={title}
        loading="lazy"
        onError={() => setImgFailed(true)}
      />
    );
  }

  return (
    <div className="video_suggestion_thumbnail_img video_suggestion_thumbnail_placeholder">
      ▶
    </div>
  );
};

const Video = ({ sideNavbar }) => {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();

  // Interested / Not interested for this video and for the suggestions
  // list.
  const fb = useContentFeedback();

  // ── Trending mode: if we arrived here via the homepage "Trending Now"
  //    strip, location.state carries the ID whitelist of trending items.
  //    We keep re-passing this same state on every Prev/Next/suggestion
  //    navigation so trending mode stays "sticky" while browsing.
  const fromTrending = location.state?.fromTrending || false;
  const trendingIds = location.state?.trendingIds || null;

  // Profile mode — if we arrived from a profile's Videos tab,
  // location.state carries `profileQueue` (that profile's videos in
  // UPLOAD SEQUENCE: oldest first, newest last). Next / Prev / autoplay /
  // the suggestions list then follow that same ascending order instead
  // of the shuffled catalogue. Re-passed on every navigation (like
  // trending mode) so it stays sticky while moving through the queue.
  const profileQueue = location.state?.profileQueue || null;
  const fromProfile = location.state?.fromProfile || null;

  const navState = fromTrending
    ? { trendingIds, fromTrending: true }
    : profileQueue && profileQueue.length > 0
      ? { profileQueue, fromProfile }
      : undefined;

  const [dbVideos, setDbVideos] = useState([]);
  const [dbLoading, setDbLoading] = useState(true);
  // connectionStatus: null | "pending" | "accepted", same three-state
  // model as PostCard.jsx / Reels.jsx.
  const [connectionStatus, setConnectionStatus] = useState(null);
  const [message, setMessage] = useState("");
  const [autoPlay, setAutoPlay] = useState(true);
  const [showControls, setShowControls] = useState(true);
  const [videoError, setVideoError] = useState(false);
  // Tracks whether THIS video has actually started playing in the
  // browser, independent of what its file extension suggests.
  // isUnsupportedFormat() below only guesses from the URL (e.g. ".mkv"),
  // which says nothing about whether the container's actual codec is
  // playable. Without this flag, the "format may not be supported"
  // banner stayed up forever even once playback had clearly succeeded.
  //
  // PERF: this flag is also what gates the next-video preload below, so
  // the next clip is only warmed up once THIS one is actually playing.
  const [hasPlayedSuccessfully, setHasPlayedSuccessfully] = useState(false);
  const [liked, setLiked] = useState(false);
  const [likeCount, setLikeCount] = useState(0);
  const [disliked, setDisliked] = useState(false);
  const [shareToast, setShareToast] = useState(false);
  const [allComments, setAllComments] = useState([]);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [viewCount, setViewCount] = useState(0);
  const [isVideoPlaying, setIsVideoPlaying] = useState(false);
  const [videoMeta, setVideoMeta] = useState(null);
  const [channelAvatar, setChannelAvatar] = useState(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  // NEW: true while the video is playing in the browser's Picture in
  // picture mini window.
  const [isPip, setIsPip] = useState(false);

  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showReportModal, setShowReportModal] = useState(false);
  const moreMenuRef = useRef(null);

  // Per-comment feature state — kebab menu, one-level replies, and the
  // translate-to-Hindi toggle (per comment id). Mirrors Reels.jsx.
  const [commentMenuOpenId, setCommentMenuOpenId] = useState(null);
  const [replyingToId, setReplyingToId] = useState(null);
  const [replyText, setReplyText] = useState("");
  const [translatedIds, setTranslatedIds] = useState(() => new Set());
  const [savedToast, setSavedToast] = useState(false);
  const [reportCommentTarget, setReportCommentTarget] = useState(null);

  // Emoji/GIF/Sticker picker open state — one for the main comment
  // box, one for whichever reply row is currently open. Both reset
  // whenever the reply target changes (see onReplyClick below).
  const [showCommentEmoji, setShowCommentEmoji] = useState(false);
  const [showReplyEmoji, setShowReplyEmoji] = useState(false);

  // Lets the person hide the controls row while in fullscreen
  // (toggled from the ⋮ "More" menu), so the video isn't partly covered.
  // The "More" button itself always stays visible so they can bring the
  // row back. Only meaningful in fullscreen — reset below whenever
  // fullscreen is exited so it doesn't carry over.
  const [fullscreenActionsHidden, setFullscreenActionsHidden] = useState(false);

  // True only while the video is muted because the browser BLOCKED
  // unmuted autoplay, or because another card took over the page's sound
  // (as opposed to the visitor muting it themselves). Drives the "Tap to
  // unmute" pill over the player.
  const [autoMuted, setAutoMuted] = useState(false);

  const quality = useNetworkQuality();

  const [isMobile, setIsMobile] = useState(false);
  const [mobileOverlayVisible, setMobileOverlayVisible] = useState(true);
  const mobileOverlayTimer = useRef(null);

  // ── Double-tap-to-like ──
  const [showHeartBurst, setShowHeartBurst] = useState(false);
  const [heartBurstPos, setHeartBurstPos] = useState({ x: 0, y: 0 });
  const [heartBurstKey, setHeartBurstKey] = useState(0);
  const lastClickRef = useRef({ time: 0, x: 0, y: 0 });
  const singleClickTimer = useRef(null);
  const heartBurstTimer = useRef(null);

  useEffect(() => {
    const check = () => setIsMobile(isMobileDevice());
    check();
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, []);

  const resetMobileOverlayTimer = () => {
    setMobileOverlayVisible(true);
    clearTimeout(mobileOverlayTimer.current);
    mobileOverlayTimer.current = setTimeout(
      () => setMobileOverlayVisible(false),
      3500,
    );
  };

  const handleVideoAreaTap = () => {
    if (!isMobile) return;
    resetMobileOverlayTimer();
  };

  useEffect(() => {
    if (isMobile) resetMobileOverlayTimer();
    return () => clearTimeout(mobileOverlayTimer.current);
  }, [isMobile]);

  useEffect(() => {
    return () => {
      clearTimeout(singleClickTimer.current);
      clearTimeout(heartBurstTimer.current);
    };
  }, []);

  const loggedInUser = localStorage.getItem("username") || "Guest";
  const controlsTimer = useRef(null);
  const videoRef = useRef(null);
  // Ref on the wrapper that contains the video stage AND the controls
  // row (Prev/Autoplay/Next + Like/Dislike/Share/Fullscreen/More) that
  // sits BELOW the video. Fullscreening THIS element instead of the bare
  // <video> is what keeps our custom controls available once fullscreen
  // — fullscreening the <video> alone only shows the video and native
  // chrome.
  const playerWrapperRef = useRef(null);
  // Holds the active hls.js instance so we can tear it down cleanly
  // whenever the video changes or the component unmounts — hls.js runs
  // its own internal buffering/worker threads that leak if left running.
  const hlsInstanceRef = useRef(null);
  // Holds the off-DOM <video> element used to prefetch the next clip in
  // the background (see the preloading effect below).
  const preloadVideoElRef = useRef(null);

  // Sound-first autoplay bookkeeping.
  //  - autoMutedRef mirrors the autoMuted state for use inside
  //    callbacks/listeners that outlive a render. It is true whenever
  //    the player is muted by US (blocked autoplay, or another card
  //    taking the sound) rather than by the visitor, which is also how
  //    the volumechange listener knows NOT to save such a mute as the
  //    visitor's preference.
  //  - unsubscribeInteractRef cancels a pending "retry with sound after
  //    the next interaction" registration (see utils/audioUnlock.js).
  //  - autoPausedRef is true only while the video is paused because the
  //    player scrolled out of view — so a pause the visitor chose
  //    themselves is never undone when they scroll back.
  const autoMutedRef = useRef(false);
  const unsubscribeInteractRef = useRef(null);
  const autoPausedRef = useRef(false);

  // This player's identity in the shared sound arbiter (a Symbol is
  // unique per instance).
  const arbiterIdRef = useRef(null);
  if (arbiterIdRef.current === null) arbiterIdRef.current = Symbol("video");

  // Hidden <audio> element for an attached song, kept in lockstep with
  // the video's own play/pause/mute state so it "autoplays along with"
  // the video rather than being a separate manual preview — see the
  // sync effect below.
  const songAudioRef = useRef(null);
  const [songPlaying, setSongPlaying] = useState(false);

  // Unique per-mount suffix for this page's connection-status realtime
  // channel (see the connection useEffect below). Supabase's client
  // REUSES a channel object whenever `.channel(name)` is called with a
  // name that's already subscribed elsewhere — this guards against the
  // same crash covered in PostCard.jsx / Reels.jsx.
  const channelInstanceIdRef = useRef(Math.random().toString(36).slice(2));

  useViewTracker({
    contentId: id,
    contentType: "video",
    isPlaying: isVideoPlaying,
  });

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target)) {
        setShowMoreMenu(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  // ── Track fullscreen state across all vendor-prefixed events, so the
  //    button icon (Fullscreen / FullscreenExit) always reflects reality —
  //    including when the user exits via Esc or the native video chrome
  //    instead of our button.
  useEffect(() => {
    const handleFullscreenChange = () => {
      const fsActive = !!getFullscreenElement();
      setIsFullscreen(fsActive);
      if (!fsActive) setFullscreenActionsHidden(false);

      // Force landscape while fullscreen on mobile — without this, the
      // browser's Fullscreen API just fills the screen in whatever
      // orientation the phone already is (usually portrait), instead of
      // rotating to widescreen like a native video player would.
      // Safari/iOS doesn't implement the Screen Orientation Lock API at
      // all (guarded below, so this simply no-ops there) — on iOS the
      // native fullscreen video player already rotates with the device
      // on its own. Some Android browsers can also reject the lock call.
      const screenOrientation = window.screen && window.screen.orientation;
      if (screenOrientation && typeof screenOrientation.lock === "function") {
        if (fsActive && isMobile) {
          screenOrientation.lock("landscape").catch(() => { });
        } else if (!fsActive) {
          try {
            screenOrientation.unlock();
          } catch { }
        }
      }
    };
    document.addEventListener("fullscreenchange", handleFullscreenChange);
    document.addEventListener("webkitfullscreenchange", handleFullscreenChange);
    document.addEventListener("mozfullscreenchange", handleFullscreenChange);
    document.addEventListener("MSFullscreenChange", handleFullscreenChange);
    return () => {
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
      document.removeEventListener("webkitfullscreenchange", handleFullscreenChange);
      document.removeEventListener("mozfullscreenchange", handleFullscreenChange);
      document.removeEventListener("MSFullscreenChange", handleFullscreenChange);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isMobile]);

  // Fullscreens the wrapper <div> (playerWrapperRef) instead of the
  // bare <video> element, so our custom controls row (Prev/Autoplay/Next +
  // Like/Dislike/Share/Fullscreen/More) stays mounted and available in
  // fullscreen — see video.css ".is-fullscreen" rules for the floating
  // pill layout applied while in this state. Falls back to fullscreening
  // the <video> itself only on browsers (iOS Safari) that don't support
  // arbitrary-element fullscreen at all.
  const handleFullscreenToggle = (e) => {
    e.stopPropagation();
    if (getFullscreenElement()) {
      exitFullscreen();
      return;
    }
    const wrapper = playerWrapperRef.current;
    if (supportsElementFullscreen(wrapper)) {
      requestFullscreenOn(wrapper);
    } else if (videoRef.current) {
      requestFullscreenOn(videoRef.current);
    }
  };

  // NEW: Picture in picture — moved out of the browser's own ⋮ menu into
  // OUR ⋮ menu (the browser's menu is hidden in video.css). Enters the
  // mini player, or leaves it if it is already open.
  const handlePictureInPicture = async () => {
    const vid = videoRef.current;
    setShowMoreMenu(false);
    if (!vid) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else if (document.pictureInPictureEnabled) {
        await vid.requestPictureInPicture();
      }
    } catch (err) {
      console.error("Picture in picture failed:", err);
    }
  };

  // NEW: keep `isPip` in sync with the video element (also when the
  // person closes the mini window with its own ✕ / "back to tab"
  // button). The <video> is re-created per video (key={video.id}), so
  // the listeners are re-attached whenever the video changes.
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid) return;
    const on = () => setIsPip(true);
    const off = () => setIsPip(false);
    vid.addEventListener("enterpictureinpicture", on);
    vid.addEventListener("leavepictureinpicture", off);
    setIsPip(document.pictureInPictureElement === vid);
    return () => {
      vid.removeEventListener("enterpictureinpicture", on);
      vid.removeEventListener("leavepictureinpicture", off);
    };
  }, [dbLoading, id]);

  useEffect(() => {
    const fetchDbVideos = async () => {
      setDbLoading(true);
      const { data, error } = await supabase
        .from("videos")
        .select("*")
        .order("created_at", { ascending: false });
      if (!error && data) {
        const mapped = data.map((v) => ({
          id: String(v.id),
          short_id: v.short_id, // alphanumeric alias used only for the share link
          src: v.video_url,
          thumbnail: v.thumbnail_url || getCloudinaryThumbnail(v.video_url),
          title: v.title,
          duration: v.duration || "00:00",
          channel: v.channel,
          username: v.username || v.channel?.toLowerCase() || "unknown",
          tags: [v.category || "All"],
          description: v.description || "",
          created_at: v.created_at,
          // Attached song ({ title, artist, cover, url }), location
          // name, feeling, and the creator's chosen mix between the
          // original clip's own audio and the attached song — requires:
          //   alter table videos add column song jsonb;
          //   alter table videos add column location_name text;
          //   alter table videos add column feeling text;
          //   alter table videos add column original_audio_volume numeric default 1;
          song: v.song || null,
          location_name: v.location_name || null,
          feeling: v.feeling || null,
          original_audio_volume: v.original_audio_volume ?? 1,
          isDb: true,
        }));
        // Shuffled ONCE per mount, so every fresh visit gets a
        // different Next/Prev order and suggestions list instead of the
        // same newest-first sequence. Navigating between videos while
        // this component stays mounted keeps the same shuffled order, so
        // Prev/Next remain consistent within a session.
        // (When opened from a profile, the shuffled order is ignored —
        // see the allVideos memo below, which re-orders by profileQueue.)
        setDbVideos(shuffleArray(mapped));
      }
      setDbLoading(false);
    };
    fetchDbVideos();
  }, []);

  useEffect(() => {
    const loadViewCount = async () => {
      const { count } = await supabase
        .from("views")
        .select("id", { count: "exact", head: true })
        .match({ content_id: String(id), content_type: "video" });
      setViewCount(count ?? 0);
    };
    loadViewCount();
  }, [id]);

  // ── Working pool of videos used for Prev / Next / autoplay / suggestions.
  //    1. Opened from a profile → ONLY that profile's videos, in upload
  //       sequence (oldest first, newest last), exactly as the profile
  //       grid shows them.
  //    2. Opened from "Trending Now" → restricted to the trending IDs
  //       (always keeping the current video included so it never 404s).
  //    3. Otherwise → the full uploaded catalogue (shuffled).
  const allVideos = React.useMemo(() => {
    if (profileQueue && profileQueue.length > 0) {
      const order = new Map(profileQueue.map((q, i) => [String(q.id), i]));
      const rank = (v) => (order.has(String(v.id)) ? order.get(String(v.id)) : 1e9);
      return dbVideos
        .filter((v) => order.has(String(v.id)) || String(v.id) === String(id))
        .sort((a, b) => rank(a) - rank(b));
    }
    if (fromTrending && trendingIds) {
      return dbVideos.filter(
        (v) => trendingIds.includes(String(v.id)) || String(v.id) === String(id),
      );
    }
    return dbVideos;
  }, [dbVideos, fromTrending, trendingIds, profileQueue, id]);

  const currentIndex = allVideos.findIndex((v) => String(v.id) === String(id));
  const video = allVideos[currentIndex];
  const nextVideo = allVideos[currentIndex + 1] || allVideos[0];
  const prevVideo =
    allVideos[currentIndex - 1] || allVideos[allVideos.length - 1];

  // Asks "Interested / Not interested?" only when the visitor meets a
  // NEW creator's video after already going through a few videos (rules
  // live in src/hooks/useFeedbackPrompt.jsx). Skipped on your own
  // videos, for guests, and when this video was already rated.
  // NOTE: this is a hook, so it must stay ABOVE the early returns below
  // (the loading / "Video not found" screens).
  const promptCreator = video?.username || video?.channel?.toLowerCase();
  const feedbackPrompt = useFeedbackPrompt({
    type: "video",
    itemId: id,
    creator: promptCreator,
    active: !!video,
    disabled:
      !fb.loaded ||
      loggedInUser === "Guest" ||
      loggedInUser === promptCreator ||
      !!fb.feedbackOf("video", id),
  });

  const handlePromptInterested = () => {
    feedbackPrompt.dismiss();
    fb.toggleInterested("video", id);
  };

  // "Not interested" hides this video from suggestions and moves on to the
  // next one.
  const handlePromptNotInterested = () => {
    feedbackPrompt.dismiss();
    fb.markNotInterested("video", id);
    if (nextVideo && String(nextVideo.id) !== String(id)) {
      navigate(`/video/${nextVideo.id}`, { state: navState });
    } else {
      navigate("/");
    }
  };

  useEffect(() => {
    if (!video?.isDb) {
      setVideoMeta(null);
      return;
    }
    supabase
      .from("videos")
      .select("description, created_at")
      .eq("id", video.id)
      .maybeSingle()
      .then(({ data }) => setVideoMeta(data || null));
  }, [video?.id, video?.isDb]);

  useEffect(() => {
    if (loggedInUser !== "Guest" && video?.isDb && video?.id) {
      logHistory(loggedInUser, video.id);
    }
  }, [video?.id, video?.isDb, loggedInUser]);

  // Reads `status` so the button can render its three states (Connect /
  // Requested / ✓ Connected) instead of just on/off.
  useEffect(() => {
    const userId = localStorage.getItem("userId");
    if (!userId || !video) return;
    const channelUsername = video.username || video.channel?.toLowerCase();
    if (!channelUsername) return;

    const loadConnection = async () => {
      // FIX: was .single(), which throws a Supabase error whenever zero
      // rows match — i.e. every time the viewer hasn't connected yet.
      // .maybeSingle() (what Reels.jsx already uses for this same check)
      // returns null instead of erroring, and we log any real error so
      // future issues here aren't silent.
      const { data, error } = await supabase
        .from("connections")
        .select("id, status")
        .match({ connector_id: userId, connected_to: channelUsername })
        .maybeSingle();
      if (error) console.error("loadConnection error:", error);
      setConnectionStatus(data?.status || null);
    };
    loadConnection();

    // FIX: keep connectionStatus in sync when the other person accepts
    // or declines from elsewhere (the bell dropdown or /notifications
    // page) while this page is already open. Previously this only ever
    // fetched once on mount/video-change, so the button stayed stuck on
    // "Requested" until a full page reload re-ran loadConnection.
    //
    // Realtime filters can only match a single column server-side, so
    // this subscribes on connector_id (always this viewer's own userId
    // — set at insert time in handleConnect below) and narrows to this
    // specific channel client-side.
    const channel = supabase
      .channel(
        `video-connection-${userId}-${channelUsername}-${channelInstanceIdRef.current}`,
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "connections",
          filter: `connector_id=eq.${userId}`,
        },
        (payload) => {
          const row = payload.eventType === "DELETE" ? payload.old : payload.new;
          if (row?.connected_to !== channelUsername) return;
          setConnectionStatus(
            payload.eventType === "DELETE" ? null : payload.new?.status || null,
          );
        },
      )
      .subscribe();

    return () => supabase.removeChannel(channel);
  }, [id, video?.username, video?.channel]);

  // ── Fetch the channel/uploader's real avatar from the profiles table.
  //    Falls back to null (handled at render time + onError) if missing or on error.
  useEffect(() => {
    const loadChannelAvatar = async () => {
      if (!video) return;
      const channelUsername = video.username || video.channel?.toLowerCase();
      if (!channelUsername) {
        setChannelAvatar(null);
        return;
      }

      const { data, error } = await supabase
        .from("profiles")
        .select("avatar_url")
        .eq("username", channelUsername) // change to .eq("id", channelUsername) if your key column is id
        .maybeSingle();

      if (!error && data?.avatar_url) {
        setChannelAvatar(data.avatar_url);
      } else {
        setChannelAvatar(null);
      }
    };
    loadChannelAvatar();
  }, [video?.id, video?.username, video?.channel]);

  // Same debounce/disable guard as PostCard.jsx and Reels.jsx.
  const [connectLoading, setConnectLoading] = useState(false);

  // ── Connect / Withdraw-Disconnect — wired identically to
  //    PostCard.jsx and Reels.jsx: dispatch "openLogin" instead of
  //    alert() when logged out, a self-connect guard, a connectLoading
  //    guard against double-fires, optimistic status transitions with
  //    rollback + console.error logging on failure. A fresh Connect
  //    click inserts as status: "pending" — the other person has to
  //    accept it (from the Notifications page) before the connection is
  //    "accepted". No notifyUser() call on insert — the
  //    notify_on_subscribe DB trigger owns that notification.
  const handleConnect = async () => {
    if (!localStorage.getItem("username")) {
      window.dispatchEvent(new CustomEvent("openLogin"));
      return;
    }
    const userId = localStorage.getItem("userId");
    if (!userId) {
      window.dispatchEvent(new CustomEvent("openLogin"));
      return;
    }
    const channelUsername = video.username || video.channel?.toLowerCase();
    if (userId === channelUsername) return; // self-connect guard
    if (connectLoading) return;

    const wasStatus = connectionStatus; // null | "pending" | "accepted"
    setConnectLoading(true);

    try {
      if (wasStatus) {
        // Withdraw a pending request, or disconnect an accepted one.
        setConnectionStatus(null);
        const { error } = await supabase
          .from("connections")
          .delete()
          .match({ connector_id: userId, connected_to: channelUsername });
        if (error) {
          console.error("handleConnect delete error:", error);
          setConnectionStatus(wasStatus); // rollback
        }
      } else {
        setConnectionStatus("pending");
        const { error } = await supabase.from("connections").insert({
          connector_id: userId,
          connector_username: localStorage.getItem("username"),
          connected_to: channelUsername,
          status: "pending",
        });
        if (error) {
          console.error("handleConnect insert error:", error);
          setConnectionStatus(null); // rollback
        }
      }
    } finally {
      setConnectLoading(false);
    }
  };

  const handleMouseMove = () => {
    if (isMobile) return;
    setShowControls(true);
    clearTimeout(controlsTimer.current);
    controlsTimer.current = setTimeout(() => setShowControls(false), 2500);
  };

  const handleVideoEnd = () => {
    if (autoPlay) navigate(`/video/${nextVideo.id}`, { state: navState });
  };
  const handleVideoError = () => setVideoError(true);

  // "Tap to unmute" pill — lifts a browser-forced (or other-card-forced)
  // mute right away (this click IS the user gesture the browser was
  // waiting for).
  const handleUnmuteClick = (e) => {
    e.stopPropagation();
    unsubscribeInteractRef.current?.();
    unsubscribeInteractRef.current = null;
    autoMutedRef.current = false;
    setAutoMuted(false);
    const vid = videoRef.current;
    if (vid) {
      vid.muted = false;
      vid.play().catch(() => { });
    }
  };

  const handleLike = async () => {
    const userId = localStorage.getItem("userId");
    if (!userId) {
      alert("Please login to like");
      return;
    }
    if (liked) {
      await supabase
        .from("likes")
        .delete()
        .match({
          user_id: userId,
          content_id: String(id),
          content_type: "video",
        });
      setLiked(false);
      setLikeCount((c) => c - 1);
    } else {
      await supabase
        .from("likes")
        .insert({
          user_id: userId,
          content_id: String(id),
          content_type: "video",
        });
      setLiked(true);
      setLikeCount((c) => c + 1);
      if (disliked) setDisliked(false);
      // Like notifications are handled by the notify_on_like DB trigger
      // on the likes table — no client-side notifyUser() call here.
    }
  };

  const handleDislike = () => {
    if (disliked) {
      setDisliked(false);
    } else {
      setDisliked(true);
      if (liked) {
        setLiked(false);
        setLikeCount((c) => c - 1);
      }
    }
  };

  // FIX: use the video's alphanumeric short_id in the shared link instead
  // of the raw numeric id, so links pasted into WhatsApp/etc. show
  // something like ?id=aB3xY9kLm2 instead of ?id=76. Falls back to the
  // numeric id if short_id isn't available for some reason (e.g. a row
  // created before the short_id migration ran), so this never breaks.
  const handleShare = async () => {
    const shareId = video?.short_id || id;
    const url = `https://www.zixplon.in/s/video/${encodeURIComponent(shareId)}`;

    if (navigator.share) {
      try {
        await navigator.share({
          title: video?.title || "Watch on Zixplon",
          text: `Watch "${video?.title}" on Zixplon`,
          url,
        });
        return;
      } catch (err) {
        if (err.name === "AbortError") return; // user closed the menu
      }
    }

    try {
      await navigator.clipboard.writeText(url);
      setShareToast(true);
      setTimeout(() => setShareToast(false), 2500);
    } catch (err) {
      console.error("Copy failed:", err);
    }
  };

  // Accepts an optional parentId — omitted (or null) for a fresh
  // top-level comment, or a top-level comment's id when posting a
  // reply. Reads from either `message` (top-level) or replyText (reply),
  // resetting the right one on success.
  //
  // Also accepts an optional `attachment` — { url, type } — for a
  // GIF/sticker picked from CommentMediaPicker. When present, the
  // comment posts immediately with that as its attachment_url/
  // attachment_type, independent of whatever's currently typed (mirrors
  // how picking a GIF/sticker sends instantly in the chat panels).
  const handleCommentSubmit = async (parentId = null, attachment = null) => {
    const text = parentId ? replyText : message;
    if (!text.trim() && !attachment) return;
    const userId = localStorage.getItem("userId");
    if (!userId) {
      alert("Please login to comment");
      return;
    }
    const { data, error } = await supabase
      .from("comments")
      .insert({
        user_id: userId,
        username: loggedInUser,
        content_id: String(id),
        content_type: "video",
        text: text.trim() || null,
        parent_comment_id: parentId,
        attachment_url: attachment?.url || null,
        attachment_type: attachment?.type || null,
      })
      .select()
      .single();
    if (!error && data) {
      setAllComments((prev) => [
        ...prev,
        {
          id: data.id,
          user: data.username,
          text: data.text,
          date: data.created_at,
          likedBy: [],
          dislikedBy: [],
          savedBy: [],
          parentId: data.parent_comment_id || null,
          attachmentUrl: data.attachment_url || null,
          attachmentType: data.attachment_type || null,
        },
      ]);
      // Comment notifications are handled by the notify_on_comment DB
      // trigger on the comments table — no client-side notifyUser()
      // call here.
    }
    if (parentId) {
      setReplyText("");
      setReplyingToId(null);
      setShowReplyEmoji(false);
    } else {
      setMessage("");
      setShowCommentEmoji(false);
    }
  };

  // Like / Dislike a single comment (top-level or reply) — same
  // mutually-exclusive toggle pattern as PostCard.jsx's
  // handleCommentReaction / Reels.jsx's toggleCommentReaction.
  const toggleCommentReaction = async (comment, type) => {
    const userId = localStorage.getItem("userId");
    if (!userId) { window.dispatchEvent(new CustomEvent("openLogin")); return; }

    const isLike = type === "like";
    const sameList = isLike ? comment.likedBy : comment.dislikedBy;
    const otherList = isLike ? comment.dislikedBy : comment.likedBy;
    const alreadyActive = sameList.includes(loggedInUser);

    const nextSameList = alreadyActive
      ? sameList.filter((u) => u !== loggedInUser)
      : [...sameList, loggedInUser];
    const nextOtherList = otherList.filter((u) => u !== loggedInUser);

    const nextLikedBy = isLike ? nextSameList : nextOtherList;
    const nextDislikedBy = isLike ? nextOtherList : nextSameList;

    setAllComments((prev) =>
      prev.map((c) =>
        c.id === comment.id ? { ...c, likedBy: nextLikedBy, dislikedBy: nextDislikedBy } : c,
      ),
    );

    const { error } = await supabase
      .from("comments")
      .update({ liked_by: nextLikedBy, disliked_by: nextDislikedBy })
      .eq("id", comment.id);

    if (error) {
      console.error("toggleCommentReaction error:", error);
      setAllComments((prev) =>
        prev.map((c) =>
          c.id === comment.id
            ? { ...c, likedBy: comment.likedBy, dislikedBy: comment.dislikedBy }
            : c,
        ),
      );
    }
  };

  // Kebab menu "Save" action — toggles the current user in the
  // comment's saved_by list.
  const toggleSaveComment = async (comment) => {
    const userId = localStorage.getItem("userId");
    if (!userId) { window.dispatchEvent(new CustomEvent("openLogin")); return; }
    const isSaved = comment.savedBy.includes(loggedInUser);
    const nextSavedBy = isSaved
      ? comment.savedBy.filter((u) => u !== loggedInUser)
      : [...comment.savedBy, loggedInUser];

    setAllComments((prev) =>
      prev.map((c) => (c.id === comment.id ? { ...c, savedBy: nextSavedBy } : c)),
    );
    setCommentMenuOpenId(null);
    if (!isSaved) {
      setSavedToast(true);
      setTimeout(() => setSavedToast(false), 1800);
    }

    const { error } = await supabase
      .from("comments")
      .update({ saved_by: nextSavedBy })
      .eq("id", comment.id);
    if (error) console.error("toggleSaveComment error:", error);
  };

  // Kebab menu "Share" action — copies a link back to this video with
  // the comment's id tagged on, same URL shape used for the video-level
  // Share button.
  const handleShareComment = (comment) => {
    const shareId = video?.short_id || id;
    const url = `https://www.zixplon.in/s/video/${encodeURIComponent(shareId)}?comment=${comment.id}`;
    navigator.clipboard.writeText(url).catch(() => { });
    setCommentMenuOpenId(null);
    setShareToast(true);
    setTimeout(() => setShareToast(false), 2500);
  };

  // Per-comment translate toggle, backed by the stub dictionary near the
  // top of this file.
  const toggleTranslate = (commentId) => {
    setTranslatedIds((prev) => {
      const next = new Set(prev);
      if (next.has(commentId)) next.delete(commentId);
      else next.add(commentId);
      return next;
    });
  };

  // ── Double-tap-to-like: fires a heart burst at the tap point and
  //    likes the video (never unlikes — matches IG/YT behavior). A
  //    single tap/click falls back to toggling play/pause, after a
  //    short delay so we can tell it apart from the first half of a
  //    double-tap.
  const triggerDoubleTapLike = async (x, y) => {
    setHeartBurstKey((k) => k + 1);
    setHeartBurstPos({ x, y });
    setShowHeartBurst(true);
    clearTimeout(heartBurstTimer.current);
    heartBurstTimer.current = setTimeout(() => setShowHeartBurst(false), 700);

    if (liked) return;

    const userId = localStorage.getItem("userId");
    if (!userId) {
      alert("Please login to like");
      return;
    }
    const { error } = await supabase.from("likes").insert({
      user_id: userId,
      content_id: String(id),
      content_type: "video",
    });
    if (!error) {
      setLiked(true);
      setLikeCount((c) => c + 1);
      if (disliked) setDisliked(false);
      // Like notifications are handled by the notify_on_like DB trigger
      // on the likes table — no client-side notifyUser() call here.
    }
  };

  const handleOverlayClick = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const now = Date.now();
    const { time: lastTime, x: lastX, y: lastY } = lastClickRef.current;

    const isDoubleTap =
      now - lastTime < 300 &&
      Math.abs(x - lastX) < 80 &&
      Math.abs(y - lastY) < 80;

    if (isDoubleTap) {
      clearTimeout(singleClickTimer.current);
      lastClickRef.current = { time: 0, x: 0, y: 0 };
      triggerDoubleTapLike(x, y);
    } else {
      lastClickRef.current = { time: now, x, y };
      clearTimeout(singleClickTimer.current);
      singleClickTimer.current = setTimeout(() => {
        const vid = videoRef.current;
        if (vid) {
          vid.paused ? vid.play().catch(() => { }) : vid.pause();
        }
      }, 260);
    }
  };

  useEffect(() => {
    const handleSpacebar = (e) => {
      const tag = document.activeElement?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea") return;
      if (e.code === "Space" || e.key === " ") {
        e.preventDefault();
        const vid = videoRef.current;
        if (!vid) return;
        vid.paused ? vid.play() : vid.pause();
      }
    };
    window.addEventListener("keydown", handleSpacebar);
    return () => window.removeEventListener("keydown", handleSpacebar);
  }, []);

  useEffect(() => {
    const loadLikes = async () => {
      const userId = localStorage.getItem("userId");
      const { count } = await supabase
        .from("likes")
        .select("*", { count: "exact", head: true })
        .match({ content_id: String(id), content_type: "video" });
      setLikeCount(count || 0);
      if (userId) {
        const { data } = await supabase
          .from("likes")
          .select("id")
          .match({
            user_id: userId,
            content_id: String(id),
            content_type: "video",
          })
          .single();
        setLiked(!!data);
      }
    };
    loadLikes();
  }, [id]);

  // Pulls liked_by / disliked_by / saved_by / parent_comment_id /
  // attachment_url / attachment_type (see comment_features_migration.sql
  // + the attachment_url/attachment_type migration for GIF/sticker
  // comments), and orders ascending so top-level comments and their
  // replies build into a proper thread — see the render below.
  useEffect(() => {
    const loadComments = async () => {
      setCommentsLoading(true);
      const { data } = await supabase
        .from("comments")
        .select("*")
        .match({ content_id: String(id), content_type: "video" })
        .order("created_at", { ascending: true });
      if (data && data.length > 0) {
        setAllComments(
          data.map((c) => ({
            id: c.id,
            user: c.username,
            text: c.text,
            date: c.created_at,
            likedBy: c.liked_by || [],
            dislikedBy: c.disliked_by || [],
            savedBy: c.saved_by || [],
            parentId: c.parent_comment_id || null,
            attachmentUrl: c.attachment_url || null,
            attachmentType: c.attachment_type || null,
          })),
        );
      } else {
        setAllComments([]);
      }
      setCommentsLoading(false);
    };
    loadComments();
  }, [id]);

  useEffect(() => {
    setDisliked(false);
    setVideoError(false);
    setIsVideoPlaying(false);
    setHasPlayedSuccessfully(false);
    setShowMoreMenu(false);
    autoPausedRef.current = false;
    scrollToTopDeferred();
  }, [id]);

  // Reset/restart the attached song whenever the video changes.
  // video.song is looked up fresh each render from `video`, so this
  // just needs to reset playback position and let the play/pause
  // listeners in the sync effect below take it from there.
  useEffect(() => {
    const audio = songAudioRef.current;
    if (!audio) return;
    audio.pause();
    audio.currentTime = 0;
    setSongPlaying(false);
  }, [id]);

  // Mirror the <video>'s play/pause/mute state onto the attached song's
  // <audio> element, so the two always start and stop together — the
  // song autoplays along with the video and pauses when it does.
  //
  // The video's volume is set to the creator's chosen mix
  // (video.original_audio_volume, picked at upload time via the slider
  // in VideoUpload.jsx) and the song always plays at full strength — so
  // turning that mix down actually lets the attached song come through
  // clearly. Only mute state is mirrored, since muting the player should
  // silence everything, mix setting notwithstanding.
  //
  // NOTE: during a blocked-autoplay fallback the video is muted, so the
  // song starts muted too (muted audio is always allowed to autoplay) —
  // and the volumechange listener below un-mutes it the instant the
  // video is unmuted, whether via the pill, native controls, or the
  // automatic retry.
  useEffect(() => {
    const vid = videoRef.current;
    const audio = songAudioRef.current;
    if (!vid || !audio || !video?.song) return;

    // Apply the creator's mix: the original clip's own audio is pulled
    // down (or left full) to whatever level they chose, while the song
    // itself always plays at full strength.
    vid.volume = video.original_audio_volume ?? 1;
    audio.volume = 1;

    const syncPlay = () => {
      audio.currentTime = 0;
      audio.muted = vid.muted;
      audio.play().catch(() => { });
      setSongPlaying(true);
    };
    const syncPause = () => {
      audio.pause();
      setSongPlaying(false);
    };
    const syncMute = () => {
      audio.muted = vid.muted;
    };
    const syncEnd = () => {
      audio.pause();
      audio.currentTime = 0;
      setSongPlaying(false);
    };
    const syncSeek = () => {
      audio.currentTime = 0;
    };

    vid.addEventListener("play", syncPlay);
    vid.addEventListener("pause", syncPause);
    vid.addEventListener("volumechange", syncMute);
    vid.addEventListener("ended", syncEnd);
    vid.addEventListener("seeked", syncSeek);

    // If the video is already playing by the time this effect attaches
    // (e.g. autoplay fired before the listener was registered), catch up.
    if (!vid.paused) syncPlay();

    return () => {
      vid.removeEventListener("play", syncPlay);
      vid.removeEventListener("pause", syncPause);
      vid.removeEventListener("volumechange", syncMute);
      vid.removeEventListener("ended", syncEnd);
      vid.removeEventListener("seeked", syncSeek);
      audio.pause();
    };
  }, [video?.id, video?.song, video?.original_audio_volume]);

  // ── HLS playback ────────────────────────────────────────────────────
  // Sets up hls.js (or hands off to native HLS on Safari) whenever the
  // current video's src is an .m3u8 source. For everything else (plain
  // mp4/webm/etc) this effect is a no-op and the existing <source> tag
  // below handles playback exactly as before.
  useEffect(() => {
    const vid = videoRef.current;

    // Always tear down any previous hls.js instance first — leaving one
    // running while a new source loads causes duplicate buffering and
    // memory growth.
    if (hlsInstanceRef.current) {
      hlsInstanceRef.current.destroy();
      hlsInstanceRef.current = null;
    }

    if (!vid || !video?.src || !isHlsSource(video.src)) return;

    const hlsUrl = video.src;

    if (Hls.isSupported()) {
      const hls = new Hls({
        maxBufferLength: 20,
        backBufferLength: 20,
        capLevelToPlayerSize: true,
        startLevel: 0,
        enableWorker: true,
      });
      hls.loadSource(hlsUrl);
      hls.attachMedia(vid);
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!data?.fatal) return;
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) hls.startLoad();
        else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
        else {
          console.error("hls.js fatal error:", data);
          setVideoError(true);
        }
      });
      hlsInstanceRef.current = hls;
    } else if (vid.canPlayType("application/vnd.apple.mpegurl")) {
      // Safari/iOS play HLS natively — no hls.js needed, just point the
      // <video> element straight at the manifest.
      vid.src = hlsUrl;
    } else {
      console.error("HLS is not supported in this browser and no fallback source was provided.");
      setVideoError(true);
    }

    return () => {
      if (hlsInstanceRef.current) {
        hlsInstanceRef.current.destroy();
        hlsInstanceRef.current = null;
      }
    };
  }, [video?.id, video?.src]);

  // ── Sound-first autoplay with fallback ───────────────────────────────
  // The <video> below carries the `autoPlay` attribute with sound, which
  // browsers refuse on a fresh load / direct link / refresh (before any
  // click) — leaving the player sitting paused on its poster with no
  // error. This effect steps in whenever that happens: try with sound;
  // if refused, fall back to a MUTED loop (always allowed) and retry
  // with sound the instant the visitor next interacts anywhere on the
  // page (see utils/audioUnlock.js). While muted this way, autoMuted
  // drives a "Tap to unmute" pill over the player.
  //
  // A tap directly on the video element itself (i.e. its native control
  // bar) is deliberately ignored by the retry — the visitor is using the
  // native mute button and shouldn't have it fight an automatic unmute.
  // Unmuting through any route clears the pill via the volumechange
  // listener.
  //
  // The visitor's mute choice is the shared `soundPrefs.muted`
  // (utils/soundArbiter.js). It is read when playback starts, and
  // written whenever the visitor mutes/unmutes through the native
  // controls — but never when WE mute (blocked autoplay, or another
  // card taking the sound), which is what autoMutedRef tells the
  // listener below.
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid || !video?.id) return;

    autoMutedRef.current = false;
    setAutoMuted(false);
    unsubscribeInteractRef.current?.();
    unsubscribeInteractRef.current = null;

    const handleVolumeChange = () => {
      // Save the visitor's own mute/unmute as the shared preference —
      // but skip a mute we applied ourselves.
      if (!vid.muted) soundPrefs.muted = false;
      else if (!autoMutedRef.current) soundPrefs.muted = true;

      if (!vid.muted && autoMutedRef.current) {
        autoMutedRef.current = false;
        setAutoMuted(false);
      }
    };
    vid.addEventListener("volumechange", handleVolumeChange);

    const attempt = () => {
      // The autoplay attribute already worked — nothing to do, except
      // honour a saved "muted" preference.
      if (!vid.paused) {
        if (soundPrefs.muted) vid.muted = true;
        return;
      }

      vid.muted = soundPrefs.muted;
      vid.play().catch(() => {
        vid.muted = true;
        autoMutedRef.current = true;
        setAutoMuted(true);
        vid.play().catch(() => { });

        unsubscribeInteractRef.current = onUserInteract((e) => {
          if (!autoMutedRef.current) return;
          if (e && e.target === vid) return;
          autoMutedRef.current = false;
          setAutoMuted(false);
          vid.muted = soundPrefs.muted;
        });
      });
    };

    // Wait for metadata so an HLS source that hasn't attached yet
    // doesn't reject the play() call for having no source.
    if (vid.readyState >= 1) attempt();
    else vid.addEventListener("loadedmetadata", attempt, { once: true });

    return () => {
      vid.removeEventListener("volumechange", handleVolumeChange);
      vid.removeEventListener("loadedmetadata", attempt);
      unsubscribeInteractRef.current?.();
      unsubscribeInteractRef.current = null;
    };
  }, [video?.id]);

  // Shared sound arbiter (utils/soundArbiter.js). The player claims the
  // sound only while it is genuinely audible — playing AND unmuted — and
  // releases the claim the moment it is paused, muted (by the visitor,
  // or by the blocked-autoplay fallback), ended, or unmounted. If
  // something else claims the sound, the player goes QUIET: it mutes
  // itself but keeps playing, and shows the "Tap to unmute" pill so the
  // visitor can take the sound back (which, in turn, quiets whoever had
  // it). Because this mute is flagged via autoMutedRef, it is NOT saved
  // as the visitor's mute preference.
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid || !video?.id) return;
    const arbiterId = arbiterIdRef.current;

    const goQuiet = () => {
      autoMutedRef.current = true;
      setAutoMuted(true);
      vid.muted = true; // fires "volumechange", which also quiets the song
    };

    const syncClaim = () => {
      if (!vid.paused && !vid.muted) claimSound(arbiterId, goQuiet);
      else releaseSound(arbiterId);
    };

    vid.addEventListener("play", syncClaim);
    vid.addEventListener("playing", syncClaim);
    vid.addEventListener("pause", syncClaim);
    vid.addEventListener("ended", syncClaim);
    vid.addEventListener("volumechange", syncClaim);
    syncClaim();

    return () => {
      vid.removeEventListener("play", syncClaim);
      vid.removeEventListener("playing", syncClaim);
      vid.removeEventListener("pause", syncClaim);
      vid.removeEventListener("ended", syncClaim);
      vid.removeEventListener("volumechange", syncClaim);
      releaseSound(arbiterId);
    };
  }, [video?.id]);

  // ── Scroll pause/resume ──────────────────────────────────────────────
  // Pauses the video once the player has mostly scrolled out of view and
  // resumes it when it's back — same "only what's on screen plays"
  // behavior as the feed pages. Only playback that WE paused is resumed
  // (autoPausedRef), so a pause the visitor chose is respected. Skipped
  // in fullscreen, and (NEW) while the video is playing in the Picture
  // in picture mini window — otherwise scrolling the page would pause
  // the mini player. Delete this effect if you'd rather the video keep
  // playing while people read comments.
  useEffect(() => {
    const wrapper = playerWrapperRef.current;
    if (!wrapper || !video?.id) return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        const vid = videoRef.current;
        if (!vid || getFullscreenElement()) return;
        if (document.pictureInPictureElement === vid) return; // NEW

        if (!entry.isIntersecting || entry.intersectionRatio < 0.25) {
          if (!vid.paused) {
            autoPausedRef.current = true;
            vid.pause();
          }
        } else if (autoPausedRef.current && entry.intersectionRatio >= 0.5) {
          autoPausedRef.current = false;
          vid.play().catch(() => { });
        }
      },
      { threshold: [0, 0.25, 0.5, 1] },
    );

    observer.observe(wrapper);
    return () => observer.disconnect();
  }, [video?.id]);

  // ── Next-video preloading ───────────────────────────────────────────
  // Warms the browser's cache for whatever comes next (respecting
  // autoplay / prev-next navigation) so the transition feels quicker.
  // - HLS sources: just prefetch the manifest itself (cheap — the actual
  //   segments stream in once hls.js takes over on navigation).
  // - Plain mp4/webm sources: spin up an off-DOM <video> element.
  //
  // PERF: this waits until the CURRENT video is actually playing
  // (hasPlayedSuccessfully) so the next clip never competes with the
  // current one for bandwidth while it is still starting up / buffering,
  // and preload is "metadata" (file header + first bytes only).
  useEffect(() => {
    if (!hasPlayedSuccessfully) return;
    if (!nextVideo?.src || nextVideo.id === video?.id) return;

    const nextSrc = getAdaptiveVideoSrc(
      nextVideo.src.includes("cloudinary.com")
        ? nextVideo.src.replace(/\.(webm|mov|avi|mkv)(\?.*)?$/i, ".mp4")
        : nextVideo.src,
      quality,
    );

    let cancelled = false;

    if (isHlsSource(nextSrc)) {
      fetch(nextSrc, { mode: "cors" }).catch(() => { });
    } else {
      const preloadEl = document.createElement("video");
      preloadEl.preload = "metadata";
      preloadEl.muted = true;
      preloadEl.style.display = "none";
      preloadEl.src = nextSrc;
      preloadEl.load();
      if (!cancelled) preloadVideoElRef.current = preloadEl;
    }

    return () => {
      cancelled = true;
      if (preloadVideoElRef.current) {
        preloadVideoElRef.current.src = "";
        preloadVideoElRef.current.removeAttribute("src");
        preloadVideoElRef.current.load();
        preloadVideoElRef.current = null;
      }
    };
  }, [nextVideo?.id, nextVideo?.src, video?.id, quality, hasPlayedSuccessfully]);

  useEffect(() => {
    const vid = videoRef.current;
    // Skip this reload-based quality switch for HLS sources — HLS
    // handles adaptive bitrate internally via hls.js, so forcing a full
    // vid.load() here would fight with it and cause visible stutter.
    if (!vid || !video?.src?.includes("cloudinary.com") || isHlsSource(video.src)) return;
    const wasPlaying = !vid.paused;
    const resumeTime = vid.currentTime;
    vid.load();
    vid.currentTime = resumeTime;
    if (wasPlaying) vid.play().catch(() => { });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quality]);

  if (dbLoading) {
    return (
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          height: "60vh",
          color: "white",
          flexDirection: "column",
          gap: "16px",
        }}
      >
        <div
          style={{
            width: "48px",
            height: "48px",
            border: "4px solid #333",
            borderTop: "4px solid #dc2626",
            borderRadius: "50%",
            animation: "spin 0.8s linear infinite",
          }}
        />
        <p style={{ color: "#aaa", fontSize: "14px" }}>Loading video...</p>
        <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
      </div>
    );
  }

  if (!video) {
    return (
      <div style={{ color: "white", padding: "40px", textAlign: "center" }}>
        <div style={{ fontSize: "48px", marginBottom: "16px" }}>📭</div>
        <p style={{ fontSize: "18px", marginBottom: "8px" }}>Video not found</p>
        <p style={{ color: "#aaa", fontSize: "14px" }}>
          This video may have been removed, not yet uploaded, or the link is
          incorrect.
        </p>
        <button
          onClick={() => navigate("/")}
          style={{
            marginTop: "20px",
            background: "#7c3aed",
            color: "white",
            border: "none",
            padding: "10px 24px",
            borderRadius: "8px",
            cursor: "pointer",
            fontSize: "14px",
          }}
        >
          ← Go Home
        </button>
      </div>
    );
  }

  // Videos marked "Not interested" no longer show up in the suggestions
  // list.
  const suggestions = allVideos.filter(
    (v) => String(v.id) !== String(id) && !fb.isHidden("video", v.id),
  );
  const formatName = video.src?.split(".").pop().split("?")[0].toUpperCase();
  const uploadedAt = videoMeta?.created_at || video.created_at || null;
  const description = videoMeta?.description || video.description || "";
  const channelUsername = video.username || video.channel?.toLowerCase();

  const overlayVisible = isMobile ? mobileOverlayVisible : showControls;
  // Drives whether the <source> child renders below — for HLS, the
  // effect above sets .src (or hands the element to hls.js) directly, so
  // no <source> child should be rendered at all.
  const usingHls = isHlsSource(video.src);

  const connectLabel =
    connectionStatus === "accepted"
      ? "✓ Connected"
      : connectionStatus === "pending"
        ? "Requested"
        : "Connect";

  const topLevelComments = [...allComments].filter((c) => !c.parentId).reverse();
  const repliesFor = (parentId) => allComments.filter((c) => c.parentId === parentId);

  // The controls row sits BELOW the video and is always visible in
  // normal mode. In fullscreen it becomes a floating pill over the video
  // that fades out when idle (fs-hidden) and can be collapsed to just the
  // ⋮ button via "Hide controls" (fs-collapsed). See video.css.
  const controlsRowClass = [
    "video_controls_row",
    isFullscreen ? (overlayVisible ? "fs-visible" : "fs-hidden") : "",
    isFullscreen && fullscreenActionsHidden ? "fs-collapsed" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className="video">
      <div className="videoPostSection">
        <div
          className={`video_player_wrapper${isFullscreen ? " is-fullscreen" : ""}`}
          ref={playerWrapperRef}
          onMouseMove={handleMouseMove}
          onMouseEnter={handleMouseMove}
          onTouchStart={handleVideoAreaTap}
        >
          {/* ── The video "stage": dark rounded box with the <video> and
              everything that genuinely belongs ON the picture (quality
              badge, errors, double-tap layer, heart, unmute pill,
              feedback prompt). ── */}
          <div className="video_stage">
            {video.src?.includes("cloudinary.com") && (
              <div
                style={{
                  position: "absolute",
                  top: "12px",
                  left: "12px",
                  background: "rgba(0,0,0,0.65)",
                  color: "#fff",
                  fontSize: "12px",
                  fontWeight: 700,
                  padding: "4px 10px",
                  borderRadius: "999px",
                  zIndex: 5,
                  opacity: overlayVisible ? 1 : 0,
                  transition: "opacity 0.3s ease",
                  pointerEvents: "none",
                  fontFamily: "'Nunito', sans-serif",
                  letterSpacing: "0.3px",
                }}
              >
                {QUALITY_LABELS[quality]}
              </div>
            )}

            {isUnsupportedFormat(video.src) && !videoError && !hasPlayedSuccessfully && (
              <div
                style={{
                  background: "#ff4444",
                  color: "white",
                  padding: "10px 16px",
                  borderRadius: "6px",
                  marginBottom: "8px",
                  fontSize: "14px",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <span>
                  ⚠️ <strong>{formatName}</strong> format may not be supported.
                </span>
                <button
                  onClick={() => setVideoError(false)}
                  style={{
                    background: "none",
                    border: "1px solid white",
                    color: "white",
                    cursor: "pointer",
                    borderRadius: "4px",
                    padding: "2px 10px",
                    marginLeft: "12px",
                  }}
                >
                  ✕
                </button>
              </div>
            )}

            {videoError && (
              <div
                style={{
                  background: "#ff8800",
                  color: "white",
                  padding: "10px 16px",
                  borderRadius: "6px",
                  marginBottom: "8px",
                  fontSize: "14px",
                }}
              >
                ⚠️ This video could not be played. Please try a different format.
              </div>
            )}

            <video
              ref={videoRef}
              key={video.id}
              controls
              autoPlay
              muted={false}
              playsInline
              // REMOVED: crossOrigin="anonymous" — this was forcing the
              // browser to fetch the video in CORS mode, which requires R2
              // to send a matching Access-Control-Allow-Origin header on
              // every GET request. R2 isn't configured for that the way
              // Cloudinary was, so every single video request was being
              // blocked before playback could even start — this is what
              // produced the universal "This video could not be played"
              // error across ALL videos, old and new. crossOrigin is only
              // needed for pixel-level access (e.g. drawing frames to a
              // <canvas>), which nothing in this component does — plain
              // <video controls> playback doesn't require it at all.
              //
              // CHANGED: the browser's own fullscreen button and ⋮ menu
              // are hidden in video.css, so only OUR buttons remain.
              // Picture in picture is NOT disabled — it is offered from
              // our ⋮ menu instead (handlePictureInPicture).
              // disableRemotePlayback removes the browser's "cast" entry.
              controlsList="nodownload noplaybackrate"
              disableRemotePlayback
              onContextMenu={(e) => e.preventDefault()}
              className="video_youtube_video"
              onPlay={() => setIsVideoPlaying(true)}
              onPause={() => setIsVideoPlaying(false)}
              // onPlaying fires only once the browser has actually
              // resumed/started rendering frames (not just attempted to,
              // like onPlay can) — the most reliable "this is genuinely
              // decoding" signal available, which is what clears the
              // extension-based format warning above.
              onPlaying={() => setHasPlayedSuccessfully(true)}
              onEnded={handleVideoEnd}
              onError={handleVideoError}
              preload={
                typeof navigator !== "undefined" && navigator.connection?.saveData
                  ? "metadata"
                  : "auto"
              }
              poster={video.thumbnail}
            >
              {/* For HLS sources, the effect above sets .src (or hands
                  the element to hls.js) directly — no <source> child is
                  rendered so it can't conflict with that. Non-HLS
                  sources keep working exactly as before. */}
              {!usingHls && (
                <source
                  src={getAdaptiveVideoSrc(
                    video.src && video.src.includes("cloudinary.com")
                      ? video.src.replace(/\.(webm|mov|avi|mkv)(\?.*)?$/i, ".mp4")
                      : video.src,
                    quality,
                  )}
                  type="video/mp4"
                />
              )}
              Your browser does not support the video tag.
            </video>

            {/* Hidden audio element for the attached song — playback is
                entirely driven by the sync effect above, so this element
                is never played/paused directly from JSX. */}
            {video.song && (
              <audio
                ref={songAudioRef}
                src={video.song.url}
                loop
                preload="auto"
                style={{ display: "none" }}
              />
            )}

            {/* Double-tap-to-like overlay — sits above the video, below the
                  unmute pill. A single tap/click toggles play/pause; a
                  double tap/click likes the video and pops a heart
                  animation at the tap point. */}
            <div className="video_tap_overlay" onClick={handleOverlayClick} />

            {showHeartBurst && (
              <div
                key={heartBurstKey}
                className="video_heart_burst"
                style={{ left: heartBurstPos.x, top: heartBurstPos.y }}
              >
                ❤️
              </div>
            )}
            <DoubleTapHint
              contentKey={id}
              active={hasPlayedSuccessfully && isVideoPlaying && !liked}
            />

            {/* Shown only while the video is muted because the browser
                blocked unmuted autoplay, or because another card took
                over the page's sound. Tapping it (a real user gesture)
                turns sound on. Also lifted automatically by the
                visitor's next tap/click elsewhere on the page when the
                cause was blocked autoplay. Styled inline so no CSS file
                change is needed.
                PERF: no backdrop blur on mobile. */}
            {autoMuted && (
              <button
                type="button"
                aria-label="Unmute"
                data-sound-toggle
                onClick={handleUnmuteClick}
                style={{
                  position: "absolute",
                  left: "12px",
                  bottom: isMobile ? "52px" : "56px",
                  zIndex: 31,
                  background: isMobile ? "rgba(12, 8, 35, 0.88)" : "rgba(12, 8, 35, 0.72)",
                  backdropFilter: isMobile ? "none" : "blur(12px)",
                  WebkitBackdropFilter: isMobile ? "none" : "blur(12px)",
                  color: "#fff",
                  border: "1px solid rgba(255,255,255,0.25)",
                  borderRadius: "999px",
                  padding: "7px 14px",
                  fontSize: "12px",
                  fontWeight: 800,
                  fontFamily: "'Nunito', sans-serif",
                  letterSpacing: "0.2px",
                  cursor: "pointer",
                  boxShadow: "0 6px 20px rgba(0,0,0,0.4)",
                }}
              >
                🔇 Tap to unmute
              </button>
            )}

            {/* Shown once when a NEW creator's video comes up after the
                visitor has already gone through a few videos. Sits above
                the "Tap to unmute" pill. The action buttons no longer
                float over the video, so it can use the full width. */}
            <FeedbackPrompt
              visible={feedbackPrompt.visible}
              kind="video"
              creator={video.channel || channelUsername}
              onDismiss={feedbackPrompt.dismiss}
              onInterested={handlePromptInterested}
              onNotInterested={handlePromptNotInterested}
              style={{
                left: 12,
                right: 12,
                bottom: isMobile ? 96 : 100,
              }}
            />
          </div>

          {/* ── CONTROLS ROW — BELOW the video (normal flow) ──
              Left/top : Prev | Autoplay | Next
              Right/bottom : Like, Dislike, Share, Fullscreen, ⋮ More
              In fullscreen this row floats over the video as a pill
              (see video.css ".is-fullscreen .video_controls_row"). */}
          <div className={controlsRowClass}>
            <div className="video_controls_bar">
              <button
                className="video_nav_btn"
                onClick={() => navigate(`/video/${prevVideo.id}`, { state: navState })}
              >
                ⏮ Prev
              </button>
              <div className="video_autoplay_toggle">
                <span>Autoplay</span>
                <div
                  className={`toggle_switch ${autoPlay ? "on" : "off"}`}
                  onClick={() => setAutoPlay(!autoPlay)}
                >
                  <div className="toggle_knob" />
                </div>
              </div>
              <button
                className="video_nav_btn"
                onClick={() => navigate(`/video/${nextVideo.id}`, { state: navState })}
              >
                Next ⏭
              </button>
            </div>

            <div className="video_frame_actions">
              {!(isFullscreen && fullscreenActionsHidden) && (
                <>
                  <div
                    className={`video_frame_btn video_like_btn ${liked ? "video_liked" : ""}`}
                    onClick={handleLike}
                    title="Like"
                  >
                    <span className="video_like_inner">
                      {/* Icon colour comes from CSS (inherits the
                          button's text colour), so it reads correctly on
                          the light bar below the video AND on the dark
                          fullscreen pill. */}
                      <ThumbUpOutlinedIcon fontSize="small" />
                      <span>{likeCount}</span>
                    </span>
                    <span className="video_like_emoji">😊</span>
                  </div>

                  <div
                    className={`video_frame_btn ${disliked ? "active" : ""}`}
                    onClick={handleDislike}
                    title="Dislike"
                  >
                    <ThumbDownAltOutlinedIcon fontSize="small" />
                  </div>

                  <div
                    className="video_frame_btn"
                    onClick={handleShare}
                    title="Share"
                  >
                    <ReplyIcon fontSize="small" style={{ transform: "scaleX(-1)" }} />
                    <span>Share</span>
                  </div>

                  <div
                    className={`video_frame_btn ${isFullscreen ? "active" : ""}`}
                    onClick={handleFullscreenToggle}
                    title={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
                  >
                    {isFullscreen ? (
                      <FullscreenExitIcon fontSize="small" />
                    ) : (
                      <FullscreenIcon fontSize="small" />
                    )}
                  </div>
                </>
              )}

              {/* The "More" (⋮) button always stays visible — even when the
                    rest of the row is hidden in fullscreen — so there's always
                    a way to bring the row back. */}
              <div
                className="video_frame_more_wrap"
                ref={moreMenuRef}
                onClick={(e) => e.stopPropagation()}
              >
                <div
                  className="video_frame_btn"
                  onClick={() => setShowMoreMenu((v) => !v)}
                  title="More"
                >
                  <MoreVertIcon fontSize="small" />
                </div>

                {showMoreMenu && (
                  <div className="video_more_dropdown">
                    {/* Only offered in fullscreen — lets the person hide
                          the controls so they don't sit over the video, keeping
                          only this ⋮ button around to bring them back. */}
                    {isFullscreen && (
                      <div
                        className="video_more_dropdown_item"
                        onClick={() => {
                          setFullscreenActionsHidden((v) => !v);
                          setShowMoreMenu(false);
                        }}
                      >
                        {fullscreenActionsHidden ? "👁 Show controls" : "🙈 Hide controls"}
                      </div>
                    )}

                    {/* NEW: Picture in picture — moved here from the
                        browser's own ⋮ menu. Hidden in browsers that
                        don't support the API. */}
                    {isPipSupported() && (
                      <div
                        className="video_more_dropdown_item"
                        onClick={handlePictureInPicture}
                      >
                        {isPip ? "🪟 Exit picture in picture" : "🪟 Picture in picture"}
                      </div>
                    )}

                    {/* Interested / Not interested are not in this menu —
                        they come from the first-time-creator prompt
                        (<FeedbackPrompt /> above). */}
                    <div
                      className="video_more_dropdown_item"
                      onClick={() => {
                        setShowMoreMenu(false);
                        setShowReportModal(true);
                      }}
                    >
                      🚩 Report
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        <div className="video_youtubeAbout">
          <div className="video_uTubeTitle">{video.title}</div>

          {/* Feeling + location line, shown right under the title —
              mirrors the "— feeling X / 📍 at Y" combo on PostCard.jsx. */}
          {(video.feeling || video.location_name) && (
            <div
              style={{
                color: "#8b84c4",
                fontSize: "12px",
                fontWeight: 700,
                marginTop: "4px",
                fontFamily: "'Nunito', sans-serif",
                display: "flex",
                gap: "10px",
                flexWrap: "wrap",
              }}
            >
              {video.feeling && <span>— feeling {video.feeling}</span>}
              {video.location_name && <span>📍 {video.location_name}</span>}
            </div>
          )}

          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "12px",
              marginTop: "6px",
              marginBottom: "8px",
            }}
          >
            <span
              style={{
                color: "#8b84c4",
                fontSize: "13px",
                fontWeight: "600",
                fontFamily: "'Nunito', sans-serif",
              }}
            >
              👁 {viewCount} {viewCount === 1 ? "view" : "views"}
            </span>
            {uploadedAt && (
              <span
                style={{
                  color: "#8b84c4",
                  fontSize: "13px",
                  fontWeight: "600",
                  fontFamily: "'Nunito', sans-serif",
                }}
              >
                · {timeAgo(uploadedAt)}
              </span>
            )}
          </div>

          <div className="youtube_video_ProfileBlock">
            <div className="youtube_video_ProfileBlock_left">
              <Link
                to={`/user/${channelUsername}`}
                className="youtube_video_ProfileBlock_left_img"
              >
                <img
                  className="youtube_video_ProfileBlock_left_image"
                  src={channelAvatar || getFallbackAvatar(video.channel || channelUsername)}
                  alt="profile"
                  onError={(e) => {
                    e.target.onerror = null;
                    e.target.src = getFallbackAvatar(video.channel || channelUsername);
                  }}
                />
              </Link>
              <div className="youtubeVideo_subsView">
                <Link
                  to={`/user/${channelUsername}`}
                  style={{ textDecoration: "none", color: "inherit" }}
                >
                  <div className="youtubePostProfileName">
                    {video.channel || video.username}
                  </div>
                </Link>
                <div className="youtubePostProfileSubs">
                  {uploadedAt ? timeAgo(uploadedAt) : ""}
                </div>
              </div>
              {/* A <button>, matching PostCard.jsx / Reels.jsx, disabled
                  while a request is in flight. Shows three states:
                  Connect / Requested / ✓ Connected. */}
              {loggedInUser !== channelUsername &&
                connectionStatus !== "accepted" && (
                  <button
                    className={`connectBtnYoutube ${connectionStatus === "accepted" ? "connectBtnYoutube--connected" : ""
                      } ${connectionStatus === "pending" ? "connectBtnYoutube--pending" : ""}`}
                    onClick={handleConnect}
                    disabled={connectLoading}
                  >
                    {connectLabel}
                  </button>
                )}
            </div>
          </div>

          {/* Attached song — synced to the video's own play/pause/mute
              state (see the sync effect above), so this card only
              reflects status; it has no independent play button. */}
          {video.song && (
            <SongAttachmentCard song={video.song} synced isPlaying={songPlaying} />
          )}

          {shareToast && (
            <div
              style={{
                position: "fixed",
                bottom: 24,
                left: "50%",
                transform: "translateX(-50%)",
                background: "#333",
                color: "#fff",
                padding: "8px 18px",
                borderRadius: "999px",
                fontSize: "13px",
                zIndex: 999,
              }}
            >
              🔗 Link copied! Share on WhatsApp to see thumbnail preview
            </div>
          )}

          {savedToast && (
            <div
              style={{
                position: "fixed",
                bottom: 24,
                left: "50%",
                transform: "translateX(-50%)",
                background: "#333",
                color: "#fff",
                padding: "8px 18px",
                borderRadius: "999px",
                fontSize: "13px",
                zIndex: 999,
              }}
            >
              🔖 Comment saved
            </div>
          )}

          {description ? (
            <div>
              <ExpandableText text={description} maxChars={200} />
            </div>
          ) : uploadedAt ? (
            <div className="youtube_video_About">
              <div
                style={{
                  fontSize: "12px",
                  color: "#8b84c4",
                  fontWeight: "700",
                  fontFamily: "'Nunito', sans-serif",
                }}
              >
                {new Date(uploadedAt).toLocaleDateString("en-IN", {
                  year: "numeric",
                  month: "long",
                  day: "numeric",
                })}
              </div>
              <div style={{ color: "#8b84c4", fontSize: "13px" }}>
                No description provided.
              </div>
            </div>
          ) : null}

          <div className="youtubeCommentSection">
            <div className="youtubeCommentSectionTitle">
              {allComments.length} Comments
            </div>
            <div className="youtubeSelfComment">
              <img
                className="video_youtubeSelfCommentProfile"
                src={
                  localStorage.getItem("profilePic") ||
                  getFallbackAvatar(loggedInUser)
                }
                alt="self"
                onError={(e) => {
                  e.target.onerror = null;
                  e.target.src = getFallbackAvatar(loggedInUser);
                }}
              />
              <div className="addAComment">
                <input
                  type="text"
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  className="addACommentInput"
                  placeholder="Add a comment"
                  onKeyDown={(e) => e.key === "Enter" && handleCommentSubmit()}
                />
                <div className="cancelSubmitComment">
                  <span className="yt_comment_emoji_wrap">
                    <button
                      type="button"
                      className="yt_comment_emoji_btn"
                      onClick={() => setShowCommentEmoji((v) => !v)}
                      aria-label="Emoji, GIFs and stickers"
                    >
                      🙂
                    </button>
                    {showCommentEmoji && (
                      <CommentMediaPicker
                        onEmojiSelect={(emoji) => setMessage((t) => t + emoji)}
                        onMediaSelect={({ url, type }) => {
                          setShowCommentEmoji(false);
                          handleCommentSubmit(null, { url, type });
                        }}
                        onClose={() => setShowCommentEmoji(false)}
                      />
                    )}
                  </span>
                  <div className="cancelcomment" onClick={() => setMessage("")}>
                    Cancel
                  </div>
                  <div className="cancelcomment" onClick={() => handleCommentSubmit()}>
                    Comment
                  </div>
                </div>
              </div>
            </div>
            <div className="youtubeothersComments">
              {commentsLoading ? (
                <p style={{ color: "#aaa", fontSize: "13px" }}>
                  Loading comments...
                </p>
              ) : topLevelComments.length === 0 ? (
                <p
                  style={{
                    color: "#8b84c4",
                    fontSize: "13px",
                    fontFamily: "'Nunito', sans-serif",
                    fontWeight: "600",
                  }}
                >
                  No comments yet. Be the first to comment!
                </p>
              ) : (
                topLevelComments.map((c) => (
                  <div key={c.id} className="yt_comment_thread">
                    <VideoCommentRow
                      comment={c}
                      currentUser={loggedInUser}
                      isReply={false}
                      isTranslated={translatedIds.has(c.id)}
                      isMenuOpen={commentMenuOpenId === c.id}
                      onToggleMenu={() => setCommentMenuOpenId((v) => (v === c.id ? null : c.id))}
                      onLike={() => toggleCommentReaction(c, "like")}
                      onDislike={() => toggleCommentReaction(c, "dislike")}
                      onSave={() => toggleSaveComment(c)}
                      onShare={() => handleShareComment(c)}
                      onReport={() => { setReportCommentTarget(c); setCommentMenuOpenId(null); }}
                      onToggleTranslate={() => toggleTranslate(c.id)}
                      onReplyClick={() => {
                        setReplyingToId((v) => (v === c.id ? null : c.id));
                        setShowReplyEmoji(false);
                      }}
                    />

                    {replyingToId === c.id && (
                      <div className="yt_reply_input_row">
                        <input
                          type="text"
                          value={replyText}
                          onChange={(e) => setReplyText(e.target.value)}
                          onKeyDown={(e) => e.key === "Enter" && handleCommentSubmit(c.id)}
                          placeholder={`Reply to ${c.user}...`}
                          className="addACommentInput"
                          autoFocus
                        />
                        <div className="cancelSubmitComment">
                          <span className="yt_comment_emoji_wrap">
                            <button
                              type="button"
                              className="yt_comment_emoji_btn"
                              onClick={() => setShowReplyEmoji((v) => !v)}
                              aria-label="Emoji, GIFs and stickers"
                            >
                              🙂
                            </button>
                            {showReplyEmoji && (
                              <CommentMediaPicker
                                onEmojiSelect={(emoji) => setReplyText((t) => t + emoji)}
                                onMediaSelect={({ url, type }) => {
                                  setShowReplyEmoji(false);
                                  handleCommentSubmit(c.id, { url, type });
                                }}
                                onClose={() => setShowReplyEmoji(false)}
                              />
                            )}
                          </span>
                          <div className="cancelcomment" onClick={() => setReplyingToId(null)}>Cancel</div>
                          <div className="cancelcomment" onClick={() => handleCommentSubmit(c.id)}>Reply</div>
                        </div>
                      </div>
                    )}

                    {repliesFor(c.id).map((r) => (
                      <VideoCommentRow
                        key={r.id}
                        comment={r}
                        currentUser={loggedInUser}
                        isReply
                        isTranslated={translatedIds.has(r.id)}
                        isMenuOpen={commentMenuOpenId === r.id}
                        onToggleMenu={() => setCommentMenuOpenId((v) => (v === r.id ? null : r.id))}
                        onLike={() => toggleCommentReaction(r, "like")}
                        onDislike={() => toggleCommentReaction(r, "dislike")}
                        onSave={() => toggleSaveComment(r)}
                        onShare={() => handleShareComment(r)}
                        onReport={() => { setReportCommentTarget(r); setCommentMenuOpenId(null); }}
                        onToggleTranslate={() => toggleTranslate(r.id)}
                        onReplyClick={() => {
                          setReplyingToId(c.id);
                          setShowReplyEmoji(false);
                        }}
                      />
                    ))}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>

      <div
        className="videoSuggestions"
        style={{ overflowY: "scroll", scrollbarWidth: "none" }}
      >
        {suggestions.map((suggestion) => (
          <Link
            to={`/video/${suggestion.id}`}
            key={suggestion.id}
            state={navState}
            className="videoSuggestionsBlock"
            style={{ textDecoration: "none", color: "inherit" }}
            onClick={scrollToTopDeferred}
          >
            {/* The thumbnail is wrapped in PreviewThumb so hovering it
                (after a short delay) plays the clip over the thumbnail,
                same as the Home feed cards. PreviewThumb puts
                `className` on its own wrapper div, so the existing
                .video_suggestion_thumbnail sizing/rounding still applies. */}
            <PreviewThumb
              id={suggestion.id}
              src={suggestion.src}
              song={suggestion.song}
              originalVolume={suggestion.original_audio_volume}
              className="video_suggestion_thumbnail"
            >
              <SuggestionThumb
                thumbnail={suggestion.thumbnail}
                title={suggestion.title}
              />
            </PreviewThumb>
            <div className="video_suggestions_About">
              <div className="video_suggestions_About_title">
                {suggestion.title}
              </div>
              <div className="video_suggestions_About_Profile">
                {suggestion.channel || suggestion.username}
              </div>
              <div className="video_suggestions_About_Profile">
                {suggestion.duration}
              </div>
            </div>
          </Link>
        ))}
      </div>

      {showReportModal && (
        <ReportModal
          contentType="video"
          contentId={id}
          contentTitle={video.title}
          contentOwner={channelUsername}
          onClose={() => setShowReportModal(false)}
        />
      )}

      {/* Reporting an individual comment — reuses the same generic
          ReportModal used for the video itself, just pointed at
          contentType "comment" instead. */}
      {reportCommentTarget && (
        <ReportModal
          contentType="comment"
          contentId={reportCommentTarget.id}
          contentTitle={reportCommentTarget.text?.slice(0, 80) || "Comment"}
          contentOwner={reportCommentTarget.user}
          onClose={() => setReportCommentTarget(null)}
        />
      )}

      {/* "Interested" / "Not interested" confirmation + Undo. */}
      <FeedbackToast fb={fb} />
    </div>
  );
};

export default Video;