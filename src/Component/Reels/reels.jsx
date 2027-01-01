import React, { useState, useRef, useEffect } from "react";
import ThumbUpOutlinedIcon from "@mui/icons-material/ThumbUpOutlined";
import ThumbDownAltOutlinedIcon from "@mui/icons-material/ThumbDownAltOutlined";
import ChatBubbleOutlineIcon from "@mui/icons-material/ChatBubbleOutline";
import ReplyIcon from "@mui/icons-material/Reply";
import VolumeUpIcon from "@mui/icons-material/VolumeUp";
import VolumeOffIcon from "@mui/icons-material/VolumeOff";
import MusicNoteIcon from "@mui/icons-material/MusicNote";
import PeopleAltOutlinedIcon from "@mui/icons-material/PeopleAltOutlined";
import GrassOutlinedIcon from "@mui/icons-material/GrassOutlined";
import ContentCutOutlinedIcon from "@mui/icons-material/ContentCutOutlined";
import MoreHorizIcon from "@mui/icons-material/MoreHoriz";
// The Connect button shows a plain text label ("Connect" / "Requested" /
// "✓ Connected"), same as PostCard.jsx and Video.jsx.
import "./reels.css";
import { Link, useLocation, useParams, useNavigate } from "react-router-dom";
import { supabase } from "../../config/supabase";
import useViewTracker from "./useViewTracker";
import ArrowBackIosNewIcon from "@mui/icons-material/ArrowBackIosNew";
import ReportModal from "../Moderation/ReportModal";
import useNetworkQuality from "../../hooks/useNetworkQuality";
import { getAdaptiveVideoSrc } from "../../utils/videoQuality";
import ExpandableText from "../ExpandableText/ExpandableText";
import CommentMediaPicker from "../Shared/CommentMediaPicker";
// The song shows only as the compact ticker in the top-left stack
// (see .reel_top_meta).
// hls.js gives adaptive-bitrate HLS playback in every browser that
// doesn't support it natively (i.e. everything except Safari/iOS).
// Install with: npm install hls.js
// If a reel's video_url is still a plain .mp4 (no .m3u8 manifest), this
// whole path is a no-op and playback falls back to the <source> tag.
import Hls from "hls.js";
// "Retry sound after the visitor's next interaction" gate used by the
// Posts tab and the Home cards — see utils/audioUnlock.js.
import { onUserInteract } from "../../utils/audioUnlock";
// Shared sound arbiter — the same one the Home feed cards and the
// hover-preview thumbnails use, so only one thing on the page has sound
// at a time. A reel claims it while it is genuinely audible (playing and
// unmuted), releases it the moment it is muted/paused/unmounted, and
// goes quiet (mutes itself, keeps playing) if something else claims it.
// `soundPrefs` is the shared mute preference.
import { claimSound, releaseSound, soundPrefs } from "../../utils/soundArbiter";
// Fresh random order for the reel feed on every load.
import { shuffleArray } from "../../utils/shuffleArray";
// Interested / Not interested for reels.
import useContentFeedback, { FeedbackToast } from "../../hooks/useContentFeedback";
// A small prompt appears when the visitor meets a NEW creator's reel
// after they've already gone through a few reels — see
// src/hooks/useFeedbackPrompt.jsx for the exact rules.
import useFeedbackPrompt, { FeedbackPrompt } from "../../hooks/useFeedbackPrompt";
// NOTE: notifyUser() is not used in this file. Like/comment notifications
// are owned by the notify_on_like / notify_on_comment DB triggers, and
// Connect requests/accepts by the notify_on_subscribe /
// notify_on_connect_accept DB triggers.
import DoubleTapHint from "../Shared/DoubleTapHint";

const getVideoType = (src) => {
  if (!src) return "video/mp4";
  if (src.includes(".mp4")) return "video/mp4";
  if (src.includes(".webm")) return "video/webm";
  if (src.includes(".mov")) return "video/quicktime";
  if (src.includes(".mkv")) return "video/x-matroska";
  if (src.includes(".avi")) return "video/x-msvideo";
  if (src.includes(".wmv")) return "video/x-ms-wmv";
  if (src.includes(".flv")) return "video/x-flv";
  return "video/mp4";
};

// HLS manifests are served as .m3u8. Everything else (mp4/webm/etc)
// keeps using the native <source> path.
const isHlsSource = (src) => !!src && /\.m3u8(\?.*)?$/i.test(src);

const fetchCount = async (contentId, contentType, reactionType) => {
  const { count } = await supabase
    .from("likes")
    .select("id", { count: "exact", head: true })
    .match({ content_id: String(contentId), content_type: contentType, reaction_type: reactionType });
  return Math.max(0, count ?? 0);
};

// The page-wide mute preference lives in the shared `soundPrefs`
// (utils/soundArbiter.js) so it's the same preference the hover
// previews use. Reading it through a function means a change made
// elsewhere is always picked up.
const muteListeners = new Set();
const isGloballyMuted = () => soundPrefs.muted;
const setGlobalMuted = (val) => {
  soundPrefs.muted = val;
  muteListeners.forEach((fn) => fn(val));
};

const QUALITY_LABELS = {
  low: "240p",
  medium: "360p",
  high: "720p HD",
};

// How many reels are rendered at first, and how many more are added each
// time the visitor scrolls near the end. (Rendering every reel in the
// database at once made the page slow and heavy.)
const INITIAL_RENDER_COUNT = 10;
const RENDER_BATCH = 10;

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

const VIEWED_KEY = "zixplon_viewed_reels";
const FRESH_KEY = "zixplon_fresh_reels";

const getViewedReels = () => {
  try { return JSON.parse(localStorage.getItem(VIEWED_KEY) || "[]"); }
  catch { return []; }
};

const getFreshReels = () => {
  try { return JSON.parse(sessionStorage.getItem(FRESH_KEY) || "[]"); }
  catch { return []; }
};

export const markReelFresh = (id) => {
  const fresh = getFreshReels();
  if (!fresh.includes(String(id))) {
    fresh.push(String(id));
    sessionStorage.setItem(FRESH_KEY, JSON.stringify(fresh));
  }
};

const markReelViewed = (id) => {
  const fresh = getFreshReels().filter((f) => f !== String(id));
  sessionStorage.setItem(FRESH_KEY, JSON.stringify(fresh));
  const viewed = getViewedReels();
  if (!viewed.includes(String(id))) {
    viewed.push(String(id));
    localStorage.setItem(VIEWED_KEY, JSON.stringify(viewed));
  }
};

const isNewReel = (reel) => {
  const id = String(reel.id);
  if (!id.startsWith("db_")) return false;
  if (getViewedReels().includes(id)) return false;
  if (getFreshReels().includes(id)) return true;
  if (reel.created_at) {
    const age = Date.now() - new Date(reel.created_at).getTime();
    return age <= 7 * 24 * 60 * 60 * 1000;
  }
  return false;
};

// ── Comment translate stub ─────────────────────────────────────────────
// NOT a real translation service — this is a placeholder swap of a
// handful of common English words to Hindi, purely so the "Translate to
// Hindi" affordance exists and does *something* visible. Swap this out
// for a real call (e.g. Google Cloud Translation API) when ready; the
// toggleTranslate() call site below doesn't need to change, just this
// function's implementation.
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
const ReelCommentRow = ({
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
    <div className={`reel_comment_item${isReply ? " reel_comment_item--reply" : ""}`}>
      <div className="reel_comment_item_header">
        <span className="reel_comment_user">{comment.user}</span>
        <div className="reel_comment_header_right">
          {comment.date && <span className="reel_comment_time">{timeAgo(comment.date)}</span>}
          <div className="reel_comment_menu_wrap">
            <span className="reel_comment_menu_btn" onClick={onToggleMenu}>⋯</span>
            {isMenuOpen && (
              <div className="reel_comment_dropdown">
                <div className="reel_comment_dropdown_item" onClick={onShare}>
                  ↪ Share
                </div>
                <div className="reel_comment_dropdown_item" onClick={onReport}>
                  🚩 Report
                </div>
                <div className="reel_comment_dropdown_item" onClick={onSave}>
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
          className={`reel_comment_media${comment.attachmentType === "sticker" ? " reel_comment_media--sticker" : ""}`}
        />
      )}
      {displayText && <span className="reel_comment_text">{displayText}</span>}
      <div className="reel_comment_action_row">
        <button
          className={`reel_comment_like_btn${iLiked ? " reel_comment_like_active" : ""}`}
          onClick={onLike}
        >
          👍{comment.likedBy.length > 0 ? ` ${comment.likedBy.length}` : ""}
        </button>
        <button
          className={`reel_comment_dislike_btn${iDisliked ? " reel_comment_dislike_active" : ""}`}
          onClick={onDislike}
        >
          👎{comment.dislikedBy.length > 0 ? ` ${comment.dislikedBy.length}` : ""}
        </button>
        {!isReply && (
          <button className="reel_comment_reply_btn" onClick={onReplyClick}>
            Reply
          </button>
        )}
        {displayText && (
          <button className="reel_comment_translate_btn" onClick={onToggleTranslate}>
            {isTranslated ? "Show original" : "Translate to Hindi"}
          </button>
        )}
      </div>
    </div>
  );
};

// "Interested" / "Not interested" entries are only built when
// `onInterested` is passed. ReelItem doesn't pass them — those options
// come from the first-time-creator prompt instead — so the ⋮ menu is
// just Remix / Use Sound / Collab / Green Screen / Cut / Report. The
// code path is kept so the entries can be re-enabled by passing the
// props again.
const MoreDropdown = ({
  onRemix,
  onSound,
  onCollab,
  onGreenScreen,
  onCut,
  onReport,
  onClose,
  interested,
  onInterested,
  onNotInterested,
}) => {
  const ref = useRef(null);

  useEffect(() => {
    const handler = (e) => {
      if (ref.current && !ref.current.contains(e.target)) onClose();
    };
    const t = setTimeout(() => document.addEventListener("mousedown", handler), 50);
    return () => { clearTimeout(t); document.removeEventListener("mousedown", handler); };
  }, [onClose]);

  const items = [
    ...(onInterested
      ? [
        { icon: <span style={{ fontSize: 17 }}>👍</span>, label: interested ? "Interested ✓" : "Interested", color: "#3b82f6", onClick: onInterested },
        { icon: <span style={{ fontSize: 17 }}>🚫</span>, label: "Not interested", color: "#f43f5e", onClick: onNotInterested },
      ]
      : []),
    { icon: <MusicNoteIcon style={{ fontSize: 18 }} />, label: "Remix", color: "#a855f7", onClick: onRemix },
    { icon: <span style={{ fontSize: 17 }}>🎵</span>, label: "Use Sound", color: "#f97316", onClick: onSound },
    { icon: <PeopleAltOutlinedIcon style={{ fontSize: 18 }} />, label: "Collab", color: "#06b6d4", onClick: onCollab },
    { icon: <GrassOutlinedIcon style={{ fontSize: 18 }} />, label: "Green Screen", color: "#22c55e", onClick: onGreenScreen },
    { icon: <ContentCutOutlinedIcon style={{ fontSize: 18 }} />, label: "Cut Video", color: "#f43f5e", onClick: onCut },
    { icon: <span style={{ fontSize: 18 }}>🚩</span>, label: "Report", color: "#f43f5e", onClick: onReport },
  ];

  return (
    <div className="reel_more_dropdown" ref={ref}>
      {items.map((item) => (
        <div
          key={item.label}
          className="reel_more_dropdown_item"
          onClick={() => { onClose(); item.onClick(); }}
          style={{ "--item-color": item.color }}
        >
          <span className="reel_more_dropdown_icon" style={{ color: item.color }}>{item.icon}</span>
          <span className="reel_more_dropdown_label">{item.label}</span>
        </div>
      ))}
    </div>
  );
};

// PERF: the component is wrapped in React.memo (see ReelItem below the
// component) so a change in the parent no longer re-renders every reel.
const ReelItemBase = ({ reel, fb }) => {
  const navigate = useNavigate();
  const videoRef = useRef(null);
  const containerRef = useRef(null);
  const isMounted = useRef(true);
  const observerRef = useRef(null);
  const iconTimeoutRef = useRef(null);
  const commentPanelRef = useRef(null);
  const commentBtnRef = useRef(null);
  const lastTapRef = useRef(0);
  const tapTimeoutRef = useRef(null);
  const muteBtnTimerRef = useRef(null);
  const progressBarRef = useRef(null);
  // PERF: the progress bar fill is updated directly through this ref
  // (a CSS transform) instead of React state, so the ~4 timeupdate
  // events per second no longer re-render the whole reel.
  const progressFillRef = useRef(null);
  // Holds the active hls.js instance for this reel, torn down on
  // unmount or whenever reel.id/reel.src changes.
  const hlsInstanceRef = useRef(null);

  // Sound-first autoplay bookkeeping.
  //  - isActiveRef: whether this reel is the one currently scrolled
  //    into view (guards async play() results that land after the reel
  //    has already scrolled away).
  //  - autoMutedRef: true only while this reel is muted because the
  //    browser BLOCKED unmuted autoplay — as opposed to the visitor
  //    choosing to mute. Only an auto-mute gets lifted by the retry.
  //  - unsubscribeInteractRef: cancels a pending "retry after the next
  //    interaction" registration (see utils/audioUnlock.js).
  const isActiveRef = useRef(false);
  const autoMutedRef = useRef(false);
  const unsubscribeInteractRef = useRef(null);

  // This reel's identity in the shared sound arbiter (a Symbol is
  // unique per instance, so two reels can never be confused).
  const arbiterIdRef = useRef(null);
  if (arbiterIdRef.current === null) arbiterIdRef.current = Symbol("reel");

  const loggedInUser = localStorage.getItem("username") || "Guest";

  // Unique per-mount suffix for this ReelItem's connection-status
  // realtime channel (see the useEffect below). Supabase's client
  // REUSES a channel object whenever `.channel(name)` is called with a
  // name that's already subscribed elsewhere — so without this, two
  // reels from the same uploader would build the identical channel
  // name, and Supabase throws "cannot add postgres_changes callbacks
  // ... after subscribe()". A random per-instance suffix guarantees
  // every mounted ReelItem gets its own channel.
  const channelInstanceIdRef = useRef(
    Math.random().toString(36).slice(2),
  );

  // connectionStatus: null | "pending" | "accepted", same three-state
  // model as PostCard.jsx / Video.jsx.
  const [connectionStatus, setConnectionStatus] = useState(null);
  // Same debounce/disable guard PostCard.jsx uses, so a double-click
  // can't fire two overlapping Supabase requests.
  const [connectLoading, setConnectLoading] = useState(false);
  const [liked, setLiked] = useState(false);
  const [disliked, setDisliked] = useState(false);
  const [likeCount, setLikeCount] = useState(0);
  const [dislikeCount, setDislikeCount] = useState(0);
  const [likeCountLoading, setLikeCountLoading] = useState(true);
  const [isActing, setIsActing] = useState(false);
  const [muted, setMuted] = useState(() => isGloballyMuted());
  const [isPlaying, setIsPlaying] = useState(false);
  const [showIcon, setShowIcon] = useState(false);
  const [showComments, setShowComments] = useState(false);
  const [commentText, setCommentText] = useState("");
  const [comments, setComments] = useState([]);
  const [shareToast, setShareToast] = useState(false);
  const [actionToast, setActionToast] = useState({ show: false, msg: "", type: "" });
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [viewCount, setViewCount] = useState(0);
  const [showHeartBurst, setShowHeartBurst] = useState(false);
  const [showMuteBtn, setShowMuteBtn] = useState(true);
  const [showNewBadge, setShowNewBadge] = useState(false);
  const [showReportModal, setShowReportModal] = useState(false);
  // True while this reel is within half a screen of the viewport.
  const [near, setNear] = useState(false);
  // CHANGED (buffering): true while this reel is the one directly BELOW
  // the screen (the one the visitor is about to swipe to). Only that
  // reel gets a full preload, so the next swipe starts instantly without
  // every neighbour downloading its whole file.
  const [nearBelow, setNearBelow] = useState(false);
  // PERF: becomes true the first time this reel comes near the viewport
  // and stays true. Reactions, view count, comments and the connection
  // channel are only loaded after that, so a page with many reels no
  // longer fires hundreds of requests and opens dozens of realtime
  // channels at mount.
  const [everNear, setEverNear] = useState(false);
  // State mirror of isActiveRef — true only while this reel is the one
  // scrolled into view. isActiveRef can't drive a hook's dependencies
  // (refs don't trigger re-renders), so the first-time-creator prompt
  // reads this instead.
  const [isActive, setIsActive] = useState(false);
  const hlsLoadStartedRef = useRef(false);

  // Per-comment feature state — kebab menu, one-level replies, and the
  // translate-to-Hindi toggle (per comment id).
  const [commentMenuOpenId, setCommentMenuOpenId] = useState(null);
  const [replyingToId, setReplyingToId] = useState(null);
  const [replyText, setReplyText] = useState("");
  const [translatedIds, setTranslatedIds] = useState(() => new Set());
  const [savedToast, setSavedToast] = useState(false);
  const [reportCommentTarget, setReportCommentTarget] = useState(null);

  // Emoji/GIF/Sticker picker open state — one for the main comment
  // box, one for whichever reply row is currently open.
  const [showCommentEmoji, setShowCommentEmoji] = useState(false);
  const [showReplyEmoji, setShowReplyEmoji] = useState(false);

  // Hidden <audio> element for an attached song, kept in lockstep with
  // the reel's own play/pause/mute state — see the sync effects below.
  const songAudioRef = useRef(null);
  // Only the setter is kept (the sync effect still calls it).
  const [, setSongPlaying] = useState(false);

  const quality = useNetworkQuality();

  useEffect(() => {
    setShowNewBadge(isNewReel(reel));
  }, [reel.id]);

  // Preload window — only reels within ~half a screen above/below the
  // viewport buffer; everything else stays idle (preload="none").
  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        setNear(entry.isIntersecting);
        if (entry.isIntersecting) setEverNear(true);
      },
      { rootMargin: "50% 0px 50% 0px", threshold: 0 },
    );
    observer.observe(node);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reel.src]);

  // CHANGED (buffering): "the reel directly below the screen" detector.
  // The margin extends only BELOW the viewport (by one screen height),
  // so the reel above never counts — and intersectionRatio > 0 ignores a
  // reel that merely touches the viewport edge.
  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      ([entry]) => setNearBelow(entry.intersectionRatio > 0),
      { rootMargin: "0px 0px 100% 0px", threshold: [0, 0.01] },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const showToast = (msg, type = "") => {
    setActionToast({ show: true, msg, type });
    setTimeout(() => setActionToast({ show: false, msg: "", type: "" }), 950);
  };

  const requireLogin = () => {
    if (!localStorage.getItem("username")) {
      window.dispatchEvent(new CustomEvent("openLogin"));
      return false;
    }
    return true;
  };

  const goToUpload = (state) => {
    if (videoRef.current) videoRef.current.pause();
    setTimeout(() => navigate("/763/upload", { state }), 900);
  };

  useEffect(() => {
    const listener = (val) => { setMuted(val); if (videoRef.current) videoRef.current.muted = val; };
    muteListeners.add(listener);
    return () => muteListeners.delete(listener);
  }, []);

  useEffect(() => {
    if (!showComments) return;
    const handleOutsideClick = (e) => {
      if (
        commentPanelRef.current &&
        !commentPanelRef.current.contains(e.target) &&
        commentBtnRef.current &&
        !commentBtnRef.current.contains(e.target)
      ) {
        setShowComments(false);
      }
    };
    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, [showComments]);

  // PERF: gated on everNear — see the state comment above.
  useEffect(() => {
    if (!everNear) return;
    const loadReactions = async () => {
      const userId = localStorage.getItem("userId");
      const lCount = await fetchCount(reel.id, "reel", "like");
      const dCount = await fetchCount(reel.id, "reel", "dislike");
      setLikeCount(lCount);
      setDislikeCount(dCount);
      setLikeCountLoading(false);
      if (!userId) return;
      const { data: likeData } = await supabase.from("likes").select("id").match({ user_id: userId, content_id: String(reel.id), content_type: "reel", reaction_type: "like" }).maybeSingle();
      setLiked(!!likeData);
      const { data: dislikeData } = await supabase.from("likes").select("id").match({ user_id: userId, content_id: String(reel.id), content_type: "reel", reaction_type: "dislike" }).maybeSingle();
      setDisliked(!!dislikeData);
    };
    loadReactions();
  }, [reel.id, everNear]);

  // PERF: gated on everNear.
  useEffect(() => {
    if (!everNear) return;
    const loadViewCount = async () => {
      const { count } = await supabase.from("views").select("id", { count: "exact", head: true }).match({ content_id: String(reel.id), content_type: "reel" });
      setViewCount(count ?? 0);
    };
    loadViewCount();
  }, [reel.id, everNear]);

  // Loads this viewer's connection status with the uploader and keeps it
  // in sync via realtime. Reads `status` so the button can render its
  // three states (Connect / Requested / ✓ Connected).
  // PERF: gated on everNear, so the realtime channel is only opened for
  // reels the visitor has actually come near.
  useEffect(() => {
    if (!everNear) return;
    const userId = localStorage.getItem("userId");
    if (!userId) return;

    const loadConnection = async () => {
      const { data, error } = await supabase
        .from("connections")
        .select("id, status")
        .match({ connector_id: userId, connected_to: reel.username })
        .maybeSingle();
      if (error) console.error("loadConnection error:", error);
      setConnectionStatus(data?.status || null);
    };
    loadConnection();

    // Keep connectionStatus in sync when the other person accepts or
    // declines from elsewhere (the bell dropdown or /notifications
    // page) while this reel is already mounted.
    //
    // Realtime filters can only match a single column server-side, so
    // this subscribes on connector_id (always this viewer's own userId)
    // and narrows to this specific reel's uploader client-side.
    const channel = supabase
      .channel(
        `reel-connection-${userId}-${reel.username}-${channelInstanceIdRef.current}`,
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
          if (row?.connected_to !== reel.username) return;
          setConnectionStatus(
            payload.eventType === "DELETE" ? null : payload.new?.status || null,
          );
        },
      )
      .subscribe();

    return () => supabase.removeChannel(channel);
  }, [reel.username, everNear]);

  // Pulls liked_by / disliked_by / saved_by / parent_comment_id /
  // attachment_url / attachment_type, ordered ascending so top-level
  // comments and their replies build into a proper thread — the render
  // below reverses only the top-level list for newest-first display
  // while keeping each thread's replies in chronological order.
  // PERF: gated on everNear.
  useEffect(() => {
    if (!everNear) return;
    const loadComments = async () => {
      const { data } = await supabase
        .from("comments")
        .select("*")
        .match({ content_id: String(reel.id), content_type: "reel" })
        .order("created_at", { ascending: true });
      if (data) {
        setComments(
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
      }
    };
    loadComments();
  }, [reel.id, everNear]);

  useViewTracker({ contentId: reel.id, contentType: "reel", isPlaying });

  // PERF: the progress bar is driven by a ref + CSS transform instead of
  // setProgress(), so timeupdate no longer triggers a React re-render.
  useEffect(() => {
    if (isYouTube(reel.src)) return;
    const video = videoRef.current;
    if (!video) return;

    const handleTimeUpdate = () => {
      const fill = progressFillRef.current;
      if (video.duration && fill) {
        fill.style.transform = `scaleX(${video.currentTime / video.duration})`;
      }
    };

    video.addEventListener("timeupdate", handleTimeUpdate);
    return () => video.removeEventListener("timeupdate", handleTimeUpdate);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reel.src]);

  // ── HLS playback ────────────────────────────────────────────────────
  // Sets up hls.js (or hands off to native HLS on Safari) whenever this
  // reel's src is an .m3u8 manifest. For everything else (plain
  // mp4/webm/etc) this effect is a no-op and the <source> tag below
  // handles playback. Skipped entirely for YouTube embeds.
  //
  // CHANGED (buffering): start on the lowest quality and let hls.js
  // climb (startLevel 0), never fetch a rendition bigger than the player
  // (capLevelToPlayerSize), drop already-watched data (backBufferLength),
  // and RECOVER from network / media errors instead of going quiet.
  useEffect(() => {
    if (isYouTube(reel.src)) return;
    const vid = videoRef.current;

    // Always tear down any previous hls.js instance first.
    if (hlsInstanceRef.current) {
      hlsInstanceRef.current.destroy();
      hlsInstanceRef.current = null;
    }
    hlsLoadStartedRef.current = false;

    if (!vid || !isHlsSource(reel.src)) return;

    if (Hls.isSupported()) {
      const hls = new Hls({
        // Reels are short and several can be near the viewport at once.
        maxBufferLength: 10,
        backBufferLength: 10,
        capLevelToPlayerSize: true,
        startLevel: 0,
        enableWorker: true,
        autoStartLoad: false, // started by the `near` effect below
      });
      hls.loadSource(reel.src);
      hls.attachMedia(vid);
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!data?.fatal) return;
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          hls.startLoad();
        } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          hls.recoverMediaError();
        } else {
          console.error("hls.js fatal error (reel):", data);
        }
      });
      hlsInstanceRef.current = hls;
    } else if (vid.canPlayType("application/vnd.apple.mpegurl")) {
      vid.src = reel.src;
    }

    return () => {
      hlsLoadStartedRef.current = false;
      if (hlsInstanceRef.current) {
        hlsInstanceRef.current.destroy();
        hlsInstanceRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reel.id, reel.src]);

  // Begin HLS segment loading only once the reel is near the viewport.
  // (A separate, top-level effect — NOT inside the one above.)
  useEffect(() => {
    if (near && hlsInstanceRef.current && !hlsLoadStartedRef.current) {
      hlsLoadStartedRef.current = true;
      hlsInstanceRef.current.startLoad();
    }
  }, [near, reel.id, reel.src]);

  // Mirror the reel video's isPlaying state onto the attached song's
  // <audio> element, so background music autoplays with the reel and
  // stops the instant the reel pauses (tap-to-pause, scrolling away,
  // etc. — all of those already flow through setIsPlaying elsewhere in
  // this component, which is what makes this single effect enough to
  // cover every play/pause path). The song always plays at full
  // strength (audio.volume = 1) — the reel's OWN volume is pulled down
  // separately by the mix effect below.
  //
  // NOTE: isPlaying only flips true once play() has genuinely succeeded
  // (see startPlayback below), and `muted` is true while a
  // blocked-autoplay fallback is active — muted audio is always allowed
  // to autoplay, so the song starts silently and becomes audible the
  // instant the retry lifts the mute.
  //
  // CHANGED (buffering): `everNear` is a dependency because the <audio>
  // element is now only mounted once the reel has come near the screen.
  useEffect(() => {
    const audio = songAudioRef.current;
    if (!audio || !reel.song) return;

    audio.volume = 1;

    if (isPlaying) {
      audio.muted = muted;
      audio.play().catch(() => { });
      setSongPlaying(true);
    } else {
      audio.pause();
      setSongPlaying(false);
    }
  }, [isPlaying, reel.song, muted, everNear]);

  // Apply the creator's chosen audio mix — pulls the reel's own video
  // volume down to whatever level was set at upload
  // (reel.original_audio_volume), so the attached song (which always
  // plays at full volume) comes through clearly. Only meaningful once a
  // song is attached.
  useEffect(() => {
    if (!videoRef.current || !reel.song) return;
    videoRef.current.volume = reel.original_audio_volume ?? 1;
  }, [reel.song, reel.original_audio_volume]);

  // Reset the song to the start whenever this reel pauses (scrolls out
  // of view, tapped to pause, etc.) — keeps the song from drifting out
  // of sync with the video across repeated views of the same reel.
  useEffect(() => {
    if (!isPlaying && songAudioRef.current) {
      songAudioRef.current.currentTime = 0;
    }
  }, [isPlaying]);

  // Shared sound arbiter (utils/soundArbiter.js). This reel claims the
  // sound only while it is genuinely audible — playing AND unmuted —
  // and releases the claim the moment it is paused, muted (by the
  // visitor, or by the blocked-autoplay fallback) or unmounted. If
  // something else claims the sound, this reel goes QUIET: it mutes its
  // video and song but keeps playing. That silence is temporary — it
  // does not touch the visitor's saved mute preference (soundPrefs), so
  // the next reel still starts with sound.
  useEffect(() => {
    const id = arbiterIdRef.current;
    if (isYouTube(reel.src)) return;

    if (isPlaying && !muted) {
      claimSound(id, () => {
        if (videoRef.current) videoRef.current.muted = true;
        if (songAudioRef.current) songAudioRef.current.muted = true;
        setMuted(true);
      });
    } else {
      releaseSound(id);
    }
  }, [isPlaying, muted, reel.src]);

  useEffect(() => {
    const id = arbiterIdRef.current;
    return () => releaseSound(id);
  }, []);

  // ── Connect / Withdraw-Disconnect — wired identically to
  //    PostCard.jsx and Video.jsx: dispatch "openLogin" instead of
  //    alert() when logged out, a self-connect guard, a connectLoading
  //    guard against double-fires, optimistic status transitions with
  //    rollback + console.error logging on failure. A fresh Connect
  //    click inserts as status: "pending" — the other person has to
  //    accept it (from the Notifications page) before the connection is
  //    "accepted". No notifyUser() call on insert — the
  //    notify_on_subscribe DB trigger owns that notification.
  const handleConnect = async (e) => {
    if (e) e.preventDefault();
    if (!localStorage.getItem("username")) {
      window.dispatchEvent(new CustomEvent("openLogin"));
      return;
    }
    const userId = localStorage.getItem("userId");
    if (!userId) {
      window.dispatchEvent(new CustomEvent("openLogin"));
      return;
    }
    if (userId === reel.username) return; // self-connect guard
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
          .match({ connector_id: userId, connected_to: reel.username });
        if (error) {
          console.error("handleConnect delete error:", error);
          setConnectionStatus(wasStatus); // rollback
        }
      } else {
        setConnectionStatus("pending");
        const { error } = await supabase.from("connections").insert({
          connector_id: userId,
          connector_username: loggedInUser,
          connected_to: reel.username,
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

  // Accepts an optional parentId — omitted (or null) for a fresh
  // top-level comment, or a top-level comment's id when posting a reply.
  // Reads from either commentText (top-level) or replyText (reply), and
  // resets the right one on success.
  //
  // Also accepts an optional `attachment` — { url, type } — for a
  // GIF/sticker picked from CommentMediaPicker, posting immediately with
  // that as its attachment_url/attachment_type regardless of whatever's
  // currently typed.
  const handleCommentSubmit = async (parentId = null, attachment = null) => {
    const text = parentId ? replyText : commentText;
    if (!text.trim() && !attachment) return;
    const userId = localStorage.getItem("userId");
    if (!userId) { alert("Please login to comment"); return; }
    const { data, error } = await supabase
      .from("comments")
      .insert({
        user_id: userId,
        username: loggedInUser,
        content_id: String(reel.id),
        content_type: "reel",
        text: text.trim() || null,
        parent_comment_id: parentId,
        attachment_url: attachment?.url || null,
        attachment_type: attachment?.type || null,
      })
      .select()
      .single();
    if (!error && data) {
      setComments((prev) => [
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
      setCommentText("");
      setShowCommentEmoji(false);
    }
  };

  // Like / Dislike a single comment (top-level or reply) — same
  // mutually-exclusive toggle pattern as PostCard.jsx's
  // handleCommentReaction, just against the "comments" table instead of
  // "post_comments".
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

    setComments((prev) =>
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
      setComments((prev) =>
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

    setComments((prev) =>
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

  // Kebab menu "Share" action — copies a link back to this reel with
  // the comment's id tagged on, same URL shape used for the reel-level
  // Share button.
  const handleShareComment = (comment) => {
    const isDbReel = String(reel.id).startsWith("db_");
    const shareId = reel.short_id || String(reel.id).replace("db_", "");
    const url = isDbReel
      ? `https://www.zixplon.in/s/reel/${encodeURIComponent(shareId)}?comment=${comment.id}`
      : `https://zixplon.in/reels/${reel.id}?comment=${comment.id}`;
    navigator.clipboard.writeText(url).catch(() => { });
    setCommentMenuOpenId(null);
    setShareToast(true);
    setTimeout(() => setShareToast(false), 2500);
  };

  // Per-comment translate toggle, backed by the stub dictionary near
  // the top of this file.
  const toggleTranslate = (commentId) => {
    setTranslatedIds((prev) => {
      const next = new Set(prev);
      if (next.has(commentId)) next.delete(commentId);
      else next.add(commentId);
      return next;
    });
  };

  const handleShare = () => {
    const isDbReel = String(reel.id).startsWith("db_");
    const shareId = reel.short_id || String(reel.id).replace("db_", "");
    const url = isDbReel
      ? `https://www.zixplon.in/s/reel/${encodeURIComponent(shareId)}`
      : `https://zixplon.in/reels/${reel.id}`;
    navigator.clipboard.writeText(url).catch(() => { });
    setShareToast(true);
    setTimeout(() => setShareToast(false), 2500);
  };

  const handleRemix = () => {
    if (!requireLogin()) return;
    const currentUser = localStorage.getItem("username");
    if (currentUser === reel.username) { alert("You cannot remix your own reel"); return; }
    showToast("🎬 Opening remix editor...", "remix");
    goToUpload({
      remixData: {
        remixed_from_id: String(reel.id).replace("db_", ""),
        remixed_from_username: reel.username,
        remixed_from_user: reel.user,
        remixed_from_title: reel.title,
        remixed_from_thumbnail: reel.thumbnail,
      },
    });
  };

  const handleUseSound = () => {
    if (!requireLogin()) return;
    showToast("🎵 Loading sound...", "sound");
    goToUpload({
      soundData: {
        sound_from_id: String(reel.id).replace("db_", ""),
        sound_from_username: reel.username,
        sound_from_title: reel.title,
        sound_from_thumbnail: reel.thumbnail,
        sound_video_url: reel.src,
      },
    });
  };

  const handleCollab = () => {
    if (!requireLogin()) return;
    const currentUser = localStorage.getItem("username");
    if (currentUser === reel.username) { alert("You cannot collab with yourself"); return; }
    showToast("🤝 Setting up collab...", "collab");
    goToUpload({
      collabData: {
        collab_with_id: String(reel.id).replace("db_", ""),
        collab_with_username: reel.username,
        collab_with_user: reel.user,
        collab_with_title: reel.title,
        collab_with_thumbnail: reel.thumbnail,
        collab_video_url: reel.src,
      },
    });
  };

  const handleGreenScreen = () => {
    if (!requireLogin()) return;
    showToast("💚 Opening green screen...", "greenscreen");
    goToUpload({
      greenScreenData: {
        bg_reel_id: String(reel.id).replace("db_", ""),
        bg_reel_username: reel.username,
        bg_reel_title: reel.title,
        bg_reel_thumbnail: reel.thumbnail,
        bg_video_url: reel.src,
      },
    });
  };

  const handleCut = () => {
    if (!requireLogin()) return;
    showToast("✂️ Opening cut editor...", "cut");
    goToUpload({
      cutData: {
        cut_from_id: String(reel.id).replace("db_", ""),
        cut_from_username: reel.username,
        cut_from_title: reel.title,
        cut_from_thumbnail: reel.thumbnail,
        cut_video_url: reel.src,
      },
    });
  };

  const handleReport = () => {
    if (!localStorage.getItem("username")) {
      window.dispatchEvent(new CustomEvent("openLogin"));
      return;
    }
    setShowReportModal(true);
  };

  // Content ids for reels are stored WITHOUT the "db_" prefix, so they
  // match the Reels strip on the Home feed (dbId).
  const reelKey = String(reel.id).replace(/^db_/, "");

  // Asks "Interested / Not interested?" only when the visitor meets a
  // NEW creator's reel after already going through a few reels (rules
  // live in src/hooks/useFeedbackPrompt.jsx). Skipped on your own reels,
  // for guests, and when this reel was already rated. `isActive` is
  // false for YouTube embeds (the observer effect never runs for them),
  // so they never trigger it.
  const feedbackPrompt = useFeedbackPrompt({
    type: "reel",
    itemId: reelKey,
    creator: reel.username,
    active: isActive,
    disabled:
      !fb ||
      !fb.loaded ||
      loggedInUser === "Guest" ||
      loggedInUser === reel.username ||
      !!fb.feedbackOf("reel", reelKey),
  });

  const handleInterested = () => {
    if (!requireLogin()) return;
    fb?.toggleInterested("reel", reelKey);
  };

  const handleNotInterested = () => {
    if (!requireLogin()) return;
    fb?.markNotInterested("reel", reelKey);
    // Move on to the next reel right away. The reel itself stays in the
    // list until the next load, so the page doesn't jump around.
    containerRef.current?.nextElementSibling?.scrollIntoView({ behavior: "smooth" });
  };

  const isYouTube = (url) => url && (url.includes("youtube.com") || url.includes("youtu.be"));
  const getEmbedUrl = (url) => {
    if (url.includes("youtube.com/shorts/")) { const id = url.split("/shorts/")[1].split("?")[0]; return `https://www.youtube.com/embed/${id}?autoplay=1&loop=1`; }
    if (url.includes("watch?v=")) { const id = url.split("watch?v=")[1].split("&")[0]; return `https://www.youtube.com/embed/${id}?autoplay=1&loop=1`; }
    if (url.includes("youtu.be/")) { const id = url.split("youtu.be/")[1].split("?")[0]; return `https://www.youtube.com/embed/${id}?autoplay=1&loop=1`; }
    return url;
  };

  useEffect(() => {
    if (isYouTube(reel.src)) return;
    isMounted.current = true;
    const video = videoRef.current;
    const container = containerRef.current;
    if (!video || !container) return;

    // Drop any pending "retry with sound after the next interaction"
    // registration.
    const clearPendingUnmute = () => {
      unsubscribeInteractRef.current?.();
      unsubscribeInteractRef.current = null;
    };

    // Sound-first autoplay: try with the visitor's own mute preference;
    // if that's refused, fall back to a MUTED loop (always allowed) and
    // retry with sound the instant the visitor next interacts anywhere
    // on the page. isPlaying only flips true once playback has genuinely
    // started.
    const startPlayback = () => {
      clearPendingUnmute();
      if (hlsInstanceRef.current && !hlsLoadStartedRef.current) {
        hlsLoadStartedRef.current = true;
        hlsInstanceRef.current.startLoad();
      }
      autoMutedRef.current = false;
      video.muted = isGloballyMuted();
      setMuted(isGloballyMuted());

      video
        .play()
        .then(() => {
          if (!isMounted.current || !isActiveRef.current) {
            video.pause();
            return;
          }
          setIsPlaying(true);
        })
        .catch(() => {
          // Ignore rejections from a play() that got interrupted
          // because this reel already scrolled away.
          if (!isMounted.current || !isActiveRef.current) return;

          video.muted = true;
          setMuted(true);
          autoMutedRef.current = true;

          video
            .play()
            .then(() => {
              if (!isMounted.current || !isActiveRef.current) {
                video.pause();
                return;
              }
              setIsPlaying(true);
            })
            .catch(() => { });

          unsubscribeInteractRef.current = onUserInteract(() => {
            // Only lift a browser-forced mute — never override a mute
            // the visitor chose themselves.
            if (!autoMutedRef.current || !isActiveRef.current) return;
            autoMutedRef.current = false;
            video.muted = isGloballyMuted();
            setMuted(isGloballyMuted());
          });
        });
    };

    observerRef.current = new IntersectionObserver(
      ([entry]) => {
        if (!isMounted.current) return;
        if (entry.isIntersecting) {
          isActiveRef.current = true;
          setIsActive(true);
          window.history.replaceState(null, "", `/reels/${reel.id}`);
          document.querySelectorAll("video").forEach((v) => { if (v !== video) v.pause(); });
          startPlayback();
          setShowMuteBtn(true);
          clearTimeout(muteBtnTimerRef.current);
          muteBtnTimerRef.current = setTimeout(() => setShowMuteBtn(false), 3000);
          setTimeout(() => {
            markReelViewed(reel.id);
            setShowNewBadge(false);
          }, 2000);
        } else {
          isActiveRef.current = false;
          setIsActive(false);
          clearPendingUnmute();
          autoMutedRef.current = false;
          video.pause();
          setIsPlaying(false);
        }
      },
      { threshold: 0.7 },
    );
    observerRef.current.observe(container);
    return () => {
      isMounted.current = false;
      isActiveRef.current = false;
      clearPendingUnmute();
      observerRef.current?.disconnect();
      clearTimeout(iconTimeoutRef.current);
      clearTimeout(tapTimeoutRef.current);
      clearTimeout(muteBtnTimerRef.current);
      if (videoRef.current) { videoRef.current.pause(); videoRef.current.src = ""; }
      if (songAudioRef.current) { songAudioRef.current.pause(); }
    };
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    // Skip this reload-based quality switch for HLS sources — HLS
    // handles adaptive bitrate internally via hls.js, so forcing a full
    // video.load() here would fight with it and cause visible stutter.
    if (!video || !reel.src?.includes("cloudinary.com") || isHlsSource(reel.src)) return;
    const wasPlaying = !video.paused;
    const resumeTime = video.currentTime;
    video.load();
    video.currentTime = resumeTime;
    video.muted = isGloballyMuted();
    if (wasPlaying) video.play().catch(() => { });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quality]);

  // Auto-advance: the reel reached its end (it no longer has `loop`, so
  // "ended" actually fires). Scroll to the next reel — the
  // IntersectionObserver above then starts it with the visitor's saved
  // mute preference and the muted fallback. If there is no next reel,
  // or this reel is no longer the active one, replay this reel instead.
  const handleReelEnded = () => {
    const video = videoRef.current;
    setIsPlaying(false); // also pauses + resets the attached song

    const next = containerRef.current?.nextElementSibling;
    const nextIsReel = next && /^reel-/.test(next.id || "");

    if (isActiveRef.current && nextIsReel) {
      next.scrollIntoView({ behavior: "smooth" });
      return;
    }

    if (isActiveRef.current && video) {
      video.currentTime = 0;
      video.play().then(() => setIsPlaying(true)).catch(() => { });
    }
  };

  const flashIcon = () => {
    setShowIcon(true);
    clearTimeout(iconTimeoutRef.current);
    iconTimeoutRef.current = setTimeout(() => setShowIcon(false), 800);
  };

  const triggerHeartBurst = () => {
    setShowHeartBurst(true);
    setTimeout(() => setShowHeartBurst(false), 1000);
  };

  const likeReel = async () => {
    const userId = localStorage.getItem("userId");
    if (!userId || liked || isActing) return;
    setIsActing(true);
    try {
      if (disliked) {
        await supabase.from("likes").delete().match({ user_id: userId, content_id: String(reel.id), content_type: "reel", reaction_type: "dislike" });
        setDisliked(false);
      }
      await supabase.from("likes").upsert({ user_id: userId, content_id: String(reel.id), content_type: "reel", reaction_type: "like" }, { onConflict: "user_id,content_id,content_type,reaction_type" });
      setLiked(true);
      setLikeCount(await fetchCount(reel.id, "reel", "like"));
      setDislikeCount(await fetchCount(reel.id, "reel", "dislike"));
      // Like notifications are handled by the notify_on_like DB trigger
      // on the likes table — no client-side notifyUser() call here.
    } finally { setIsActing(false); }
  };

  const handleVideoClick = () => {
    const now = Date.now();
    const isDoubleTap = now - lastTapRef.current < 300;
    lastTapRef.current = now;
    if (isDoubleTap) {
      clearTimeout(tapTimeoutRef.current);
      triggerHeartBurst();
      likeReel();
      return;
    }
    tapTimeoutRef.current = setTimeout(() => {
      const video = videoRef.current;
      if (!video) return;
      if (video.paused) { video.play().catch(() => { }); setIsPlaying(true); }
      else { video.pause(); setIsPlaying(false); }
      flashIcon();
    }, 250);
  };

  const handleToggleMute = (e) => {
    e.stopPropagation();
    // The visitor is now explicitly choosing — cancel any pending
    // automatic unmute so it can't fight this click.
    autoMutedRef.current = false;
    unsubscribeInteractRef.current?.();
    unsubscribeInteractRef.current = null;

    // Toggle from what the button is actually SHOWING (the local
    // `muted` state) rather than the global flag — during a
    // blocked-autoplay fallback (or after another card took over the
    // sound) the reel is muted locally while the saved preference is
    // still "unmuted", and toggling off the global flag would leave the
    // "Unmute" button unable to unmute anything.
    const newMuted = !muted;
    setGlobalMuted(newMuted);
    if (videoRef.current) videoRef.current.muted = newMuted;
    if (songAudioRef.current) songAudioRef.current.muted = newMuted;
    setShowMuteBtn(true);
    clearTimeout(muteBtnTimerRef.current);
    muteBtnTimerRef.current = setTimeout(() => setShowMuteBtn(false), 3000);
  };

  // Persistent Play/Pause button click handler — sits to the left of
  // the bottom button bar, mirrored on the right by the Mute button.
  // Does the same play/pause toggle as a single-tap on the video but is
  // always visible (while showMuteBtn is true). Also resets the same
  // auto-hide timer the mute button uses so both stay in sync.
  const handlePlayPauseClick = (e) => {
    e.stopPropagation();
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      video.play().catch(() => { });
      setIsPlaying(true);
    } else {
      video.pause();
      setIsPlaying(false);
    }
    setShowMuteBtn(true);
    clearTimeout(muteBtnTimerRef.current);
    muteBtnTimerRef.current = setTimeout(() => setShowMuteBtn(false), 3000);
  };

  const handleSeek = (e) => {
    e.stopPropagation();
    const bar = progressBarRef.current;
    const video = videoRef.current;
    if (!bar || !video || !video.duration) return;
    const rect = bar.getBoundingClientRect();
    const clickX = e.clientX - rect.left;
    const pct = Math.min(Math.max(clickX / rect.width, 0), 1);
    video.currentTime = pct * video.duration;
    // PERF: update the fill directly instead of via React state.
    if (progressFillRef.current) {
      progressFillRef.current.style.transform = `scaleX(${pct})`;
    }
  };

  const handleLike = async () => {
    const userId = localStorage.getItem("userId");
    if (!userId) { alert("Please login to like"); return; }
    if (isActing) return;
    setIsActing(true);
    try {
      if (liked) {
        await supabase.from("likes").delete().match({ user_id: userId, content_id: String(reel.id), content_type: "reel", reaction_type: "like" });
        setLiked(false);
      } else {
        if (disliked) {
          await supabase.from("likes").delete().match({ user_id: userId, content_id: String(reel.id), content_type: "reel", reaction_type: "dislike" });
          setDisliked(false);
        }
        await supabase.from("likes").upsert({ user_id: userId, content_id: String(reel.id), content_type: "reel", reaction_type: "like" }, { onConflict: "user_id,content_id,content_type,reaction_type" });
        setLiked(true);
        // Like notifications are handled by the notify_on_like DB
        // trigger on the likes table — no client-side notifyUser()
        // call here.
      }
      setLikeCount(await fetchCount(reel.id, "reel", "like"));
      setDislikeCount(await fetchCount(reel.id, "reel", "dislike"));
    } finally { setIsActing(false); }
  };

  const handleDislike = async () => {
    const userId = localStorage.getItem("userId");
    if (!userId) { alert("Please login to react"); return; }
    if (isActing) return;
    setIsActing(true);
    try {
      if (disliked) {
        await supabase.from("likes").delete().match({ user_id: userId, content_id: String(reel.id), content_type: "reel", reaction_type: "dislike" });
        setDisliked(false);
      } else {
        if (liked) {
          await supabase.from("likes").delete().match({ user_id: userId, content_id: String(reel.id), content_type: "reel", reaction_type: "like" });
          setLiked(false);
        }
        await supabase.from("likes").upsert({ user_id: userId, content_id: String(reel.id), content_type: "reel", reaction_type: "dislike" }, { onConflict: "user_id,content_id,content_type,reaction_type" });
        setDisliked(true);
      }
      setLikeCount(await fetchCount(reel.id, "reel", "like"));
      setDislikeCount(await fetchCount(reel.id, "reel", "dislike"));
    } finally { setIsActing(false); }
  };

  const connectLabel =
    connectionStatus === "accepted"
      ? "✓ Connected"
      : connectionStatus === "pending"
        ? "Requested"
        : "Connect";

  const topLevelComments = [...comments].filter((c) => !c.parentId).reverse();
  const repliesFor = (parentId) => comments.filter((c) => c.parentId === parentId);

  // Drives whether the <source> child renders below — for HLS, the
  // effect above sets .src (or hands the element to hls.js) directly,
  // so no <source> child should be rendered at all.
  const usingHls = isHlsSource(reel.src);

  // CHANGED (buffering): how much of the file each reel is allowed to
  // download.
  //   • the active reel          → "auto" (full buffer)
  //   • the reel just below      → "auto" (so the next swipe starts
  //                                 instantly)
  //   • other nearby reels       → "metadata" (first frame only)
  //   • everything else          → "none"
  // Data Saver always limits to "metadata".
  const saveData =
    typeof navigator !== "undefined" && navigator.connection?.saveData;
  const videoPreload = isActive
    ? (saveData ? "metadata" : "auto")
    : nearBelow && !saveData
      ? "auto"
      : near
        ? "metadata"
        : "none";

  // Whether the top-left stack has anything to show. The quality chip
  // and "New" badge live inside the same stack so nothing overlaps the
  // song / location / feeling chips.
  const showQualityChip =
    !isYouTube(reel.src) && reel.src?.includes("cloudinary.com");
  const hasTopMeta =
    reel.song || reel.location_name || reel.feeling || showNewBadge || showQualityChip;

  return (
    <div
      className={`reel_item${showComments ? " reel_item--comments-open" : ""}`}
      id={`reel-${reel.id}`}
      ref={containerRef}
    >
      <div
        className={`reel_video_wrapper${showComments ? " reel_video_wrapper--comments-open" : ""
          }`}
      >

        {isYouTube(reel.src) ? (
          <iframe className="reel_video" src={getEmbedUrl(reel.src)} frameBorder="0" allow="autoplay; fullscreen" allowFullScreen title={reel.title} />
        ) : (
          // `loop` is removed so "ended" fires — handleReelEnded moves
          // on to the next reel (or replays if there isn't one).
          <video ref={videoRef} className="reel_video" muted={muted} playsInline poster={reel.thumbnail || undefined} preload={videoPreload} controlsList="nodownload" onContextMenu={(e) => e.preventDefault()} onClick={handleVideoClick} onEnded={handleReelEnded}>
            {/* For HLS sources the effect above sets the video's source
                via hls.js (or vid.src on Safari) directly, so the
                <source> child is skipped to avoid the browser trying
                (and failing) to fetch the raw .m3u8 as a plain video
                file. Non-HLS sources keep working as before. */}
            {!usingHls && (
              <source src={getAdaptiveVideoSrc(reel.src, quality)} type={getVideoType(reel.src)} />
            )}
            Your browser does not support this video.
          </video>
        )}

        {/* Hidden audio element for the attached song — playback driven
            entirely by the isPlaying sync effect above, never
            played/paused directly from JSX here.
            CHANGED (buffering): only mounted once the reel has come near
            the screen, and only fully loaded while it is the active
            reel — previously every reel with a song downloaded its whole
            audio file as soon as the page loaded. */}
        {reel.song && everNear && (
          <audio
            ref={songAudioRef}
            src={reel.song.url}
            loop
            preload={isActive ? "auto" : "none"}
            style={{ display: "none" }}
          />
        )}

        {!isYouTube(reel.src) && showIcon && <div className="reel_play_icon">{isPlaying ? "▶" : "⏸"}</div>}
        {!isYouTube(reel.src) && showHeartBurst && <div className="reel_heart_burst">❤️</div>}
        {!isYouTube(reel.src) && (
          <DoubleTapHint
            contentKey={reel.id}
            active={isActive && isPlaying && !liked && !showComments}
          />
        )}

        {/* ONE top-left stack that holds everything that used to be
            scattered around the reel — the "✨ New" badge and quality
            chip (small badges row), the "now playing" song ticker, the
            📍 location, and the "feeling …" chip. The bottom-left only
            shows avatar + username + Connect + description. */}
        {hasTopMeta && (
          <div className="reel_top_meta" onClick={(e) => e.stopPropagation()}>
            {(showNewBadge || showQualityChip) && (
              <div className="reel_top_badges">
                {showNewBadge && <div className="reel_new_badge">✨ New</div>}
                {showQualityChip && (
                  <div
                    className="reel_quality_chip"
                    style={{ opacity: showMuteBtn ? 1 : 0 }}
                  >
                    {QUALITY_LABELS[quality]}
                  </div>
                )}
              </div>
            )}

            {reel.song && (
              <div className="map-song-ticker">
                {reel.song.cover ? (
                  <img src={reel.song.cover} className="map-song-ticker-cover" alt="" />
                ) : (
                  <span>🎵</span>
                )}
                <span className="map-song-ticker-text">
                  {reel.song.title} · {reel.song.artist}
                </span>
              </div>
            )}

            {reel.location_name && (
              <div className="reel_top_chip">📍 {reel.location_name}</div>
            )}

            {reel.feeling && (
              <div className="reel_top_chip">feeling {reel.feeling}</div>
            )}
          </div>
        )}

        {/* The two end buttons of the bottom button bar: Play/Pause on
            the left, Mute on the right (the Like/Dislike/Comment/Share/
            More bar sits between them — see .reel_actions below). */}
        {!isYouTube(reel.src) && (
          <button
            className="reel_playpause_btn"
            onClick={handlePlayPauseClick}
            aria-label={isPlaying ? "Pause" : "Play"}
          >
            <span className="reel_playpause_icon">{isPlaying ? "⏸" : "▶"}</span>
          </button>
        )}

        {!isYouTube(reel.src) && (
          <button
            key={muted ? "muted" : "unmuted"}
            className="reel_mute_btn"
            onClick={handleToggleMute}
            aria-label={muted ? "Unmute" : "Mute"}
            data-sound-toggle
          >
            {muted ? <VolumeOffIcon sx={{ fontSize: 20 }} /> : <VolumeUpIcon sx={{ fontSize: 20 }} />}
          </button>
        )}

        {reel.remixed_from_username && (
          <div className="reel_remix_origin_badge" onClick={() => navigate(`/reels/db_${reel.remixed_from_id}`)}>
            <MusicNoteIcon style={{ fontSize: "12px" }} />
            🎬 Remixed from @{reel.remixed_from_username}
          </div>
        )}

        {!isYouTube(reel.src) && (
          <div
            className="reel_progress_track"
            ref={progressBarRef}
            onClick={handleSeek}
          >
            {/* PERF: width is no longer set from state — the fill is
                scaled via progressFillRef (see reels.css). */}
            <div className="reel_progress_fill" ref={progressFillRef} />
          </div>
        )}

        {/* The action buttons are a horizontal row in the bottom section
            of the reel (between Play/Pause and Mute). There is no room
            for text labels in a row, so each button has a
            title/aria-label instead, and the like and comment counts are
            small badges on the corner of their button — only shown when
            above zero. */}
        <div className="reel_actions">

          <div
            className={`reel_action_btn reel_like_btn ${liked ? "reel_liked" : ""}`}
            onClick={handleLike}
            title="Like"
            aria-label="Like"
            style={{ opacity: isActing ? 0.6 : 1, pointerEvents: isActing ? "none" : "auto" }}
          >
            <span className="reel_like_inner">
              <ThumbUpOutlinedIcon style={{ color: liked ? "#ff0000" : "white" }} />
            </span>
            {!likeCountLoading && likeCount > 0 && (
              <span className="reel_like_count">{likeCount}</span>
            )}
            <span className="reel_like_emoji">😊</span>
          </div>

          <div
            className={`reel_action_btn ${disliked ? "reel_disliked" : ""}`}
            onClick={handleDislike}
            title="Dislike"
            aria-label="Dislike"
            style={{ opacity: isActing ? 0.6 : 1, pointerEvents: isActing ? "none" : "auto" }}
          >
            <ThumbDownAltOutlinedIcon style={{ color: disliked ? "#ff0000" : "white" }} />
          </div>

          <div
            ref={commentBtnRef}
            className="reel_action_btn"
            onClick={() => setShowComments((v) => !v)}
            title="Comments"
            aria-label="Comments"
          >
            <ChatBubbleOutlineIcon style={{ color: showComments ? "#ff0000" : "white" }} />
            {comments.length > 0 && (
              <span className="reel_action_count">{comments.length}</span>
            )}
          </div>

          <div
            className="reel_action_btn"
            onClick={handleShare}
            title="Share"
            aria-label="Share"
          >
            <ReplyIcon style={{ color: "white", transform: "scaleX(-1)" }} />
          </div>

          <div
            className={`reel_action_btn reel_more_btn ${showMoreMenu ? "reel_more_btn--open" : ""}`}
            onClick={(e) => { e.stopPropagation(); setShowMoreMenu((v) => !v); }}
            title="More"
            aria-label="More"
          >
            <MoreHorizIcon style={{ color: "white" }} />
            {showMoreMenu && (
              <MoreDropdown
                onRemix={handleRemix}
                onSound={handleUseSound}
                onCollab={handleCollab}
                onGreenScreen={handleGreenScreen}
                onCut={handleCut}
                onReport={handleReport}
                onClose={() => setShowMoreMenu(false)}
              // Interested / Not interested are not passed here — they
              // come from the first-time-creator prompt (see
              // <FeedbackPrompt /> below).
              />
            )}
          </div>

        </div>

        {showComments && (
          <div className="reel_comment_panel" ref={commentPanelRef}>
            <div className="reel_comment_panel_handle" />
            <div className="reel_comment_panel_title_row">
              <span className="reel_comment_panel_title">
                Comments {comments.length}
              </span>
              <span
                className="reel_comment_panel_close"
                onClick={() => setShowComments(false)}
              >
                ✕
              </span>
            </div>
            <div className="reel_comment_input_row">
              <input
                type="text"
                value={commentText}
                onChange={(e) => setCommentText(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleCommentSubmit()}
                placeholder="Add a comment..."
                className="reel_comment_input"
              />
              <span className="reel_comment_emoji_wrap">
                <button
                  type="button"
                  className="reel_comment_emoji_btn"
                  onClick={() => setShowCommentEmoji((v) => !v)}
                  aria-label="Emoji, GIFs and stickers"
                >
                  🙂
                </button>
                {showCommentEmoji && (
                  <CommentMediaPicker
                    anchor="right"
                    onEmojiSelect={(emoji) => setCommentText((t) => t + emoji)}
                    onMediaSelect={({ url, type }) => {
                      setShowCommentEmoji(false);
                      handleCommentSubmit(null, { url, type });
                    }}
                    onClose={() => setShowCommentEmoji(false)}
                  />
                )}
              </span>
              <button className="reel_comment_submit" onClick={() => handleCommentSubmit()}>Post</button>
            </div>
            <div className="reel_comment_list">
              {topLevelComments.length === 0 ? (
                <div className="reel_comment_item" style={{ color: "#aaa", fontSize: "13px" }}>No comments yet. Be the first!</div>
              ) : (
                topLevelComments.map((c) => (
                  <div key={c.id} className="reel_comment_thread">
                    <ReelCommentRow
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
                      <div className="reel_reply_input_row">
                        <input
                          type="text"
                          value={replyText}
                          onChange={(e) => setReplyText(e.target.value)}
                          onKeyDown={(e) => e.key === "Enter" && handleCommentSubmit(c.id)}
                          placeholder={`Reply to ${c.user}...`}
                          className="reel_comment_input"
                          autoFocus
                        />
                        <span className="reel_comment_emoji_wrap">
                          <button
                            type="button"
                            className="reel_comment_emoji_btn"
                            onClick={() => setShowReplyEmoji((v) => !v)}
                            aria-label="Emoji, GIFs and stickers"
                          >
                            🙂
                          </button>
                          {showReplyEmoji && (
                            <CommentMediaPicker
                              anchor="right"
                              onEmojiSelect={(emoji) => setReplyText((t) => t + emoji)}
                              onMediaSelect={({ url, type }) => {
                                setShowReplyEmoji(false);
                                handleCommentSubmit(c.id, { url, type });
                              }}
                              onClose={() => setShowReplyEmoji(false)}
                            />
                          )}
                        </span>
                        <button className="reel_comment_submit" onClick={() => handleCommentSubmit(c.id)}>Post</button>
                      </div>
                    )}

                    {repliesFor(c.id).map((r) => (
                      <ReelCommentRow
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
        )}

        {shareToast && <div className="reel_share_toast">Link copied to clipboard ✓</div>}
        {savedToast && <div className="reel_share_toast">🔖 Comment saved</div>}

        {actionToast.show && (
          <div className={`reel_share_toast reel_action_toast reel_action_toast--${actionToast.type}`}>
            {actionToast.msg}
          </div>
        )}

        {/* Shown once when a NEW creator's reel comes up after the
            visitor has already gone through a few reels. Hidden while
            the comment sheet is open so the two never overlap. The
            action rail is not on the right edge, so the prompt can use
            the full width. */}
        <FeedbackPrompt
          visible={feedbackPrompt.visible && !showComments}
          kind="reel"
          creator={reel.user || reel.username}
          onDismiss={feedbackPrompt.dismiss}
          onInterested={() => {
            feedbackPrompt.dismiss();
            handleInterested();
          }}
          onNotInterested={() => {
            feedbackPrompt.dismiss();
            handleNotInterested();
          }}
          style={{ left: 12, right: 12, bottom: 170 }}
        />

        {showReportModal && (
          <ReportModal
            contentType="reel"
            contentId={reel.id}
            contentTitle={reel.title}
            contentOwner={reel.username}
            onClose={() => setShowReportModal(false)}
          />
        )}

        {/* Reporting an individual comment — reuses the same generic
            ReportModal used for the reel itself, just pointed at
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

        {/* Bottom user info — avatar + username + Connect + description.
            It sits just above the bottom button bar. */}
        <div className="reel_info">
          <div className="reel_user">
            <Link to={`/user/${reel.username}`}>
              <img src={reel.profilePic} alt="profile" className="reel_profile_pic" />
            </Link>
            <Link to={`/user/${reel.username}`} style={{ textDecoration: "none", color: "white" }}>
              <span className="reel_username">{reel.user}</span>
            </Link>
            {/* Three-state label (Connect / Requested / ✓ Connected),
                same as PostCard.jsx and Video.jsx. */}
            {loggedInUser !== reel.username &&
              connectionStatus !== "accepted" && (
                <button
                  className={`reel_connect_btn ${connectionStatus === "accepted" ? "reel_connect_btn--connected" : ""
                    } ${connectionStatus === "pending" ? "reel_connect_btn--pending" : ""}`}
                  onClick={handleConnect}
                  disabled={connectLoading}
                >
                  {connectLabel}
                </button>
              )}
          </div>
          <div className="reel_description">
            <ExpandableText
              text={reel.description}
              maxChars={90}
              toggleClassName="reel_description_toggle"
              collapseSignal={!isActive}
              scrollWhenExpanded
            />
          </div>
        </div>

      </div>
    </div>
  );
};

// PERF: memoised so a parent re-render doesn't re-render every reel.
// (For this to fully pay off, useContentFeedback() should return a
// memoised `fb` object; otherwise reels still re-render when it changes.)
const ReelItem = React.memo(ReelItemBase);

const Reels = () => {
  const { id } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const [dbReels, setDbReels] = useState([]);
  const [dbLoading, setDbLoading] = useState(true);

  // One instance for the whole Reels page.
  const fb = useContentFeedback();

  // Reels hidden in earlier sessions are removed when the page loads. A
  // reel you mark "Not interested" while watching stays in place (we
  // just scroll past it), so the list doesn't jump under you.
  const hiddenAtLoadRef = useRef(null);
  if (fb.loaded && hiddenAtLoadRef.current === null) {
    hiddenAtLoadRef.current = fb.hiddenIds("reel");
  }

  const handleBack = () => {
    if (window.history.length > 2) navigate(-1);
    else navigate("/");
  };

  useEffect(() => {
    document.body.classList.add("reels-open");
    return () => { document.body.classList.remove("reels-open"); };
  }, []);

  useEffect(() => {
    const fetchDbReels = async () => {
      setDbLoading(true);
      // NOTE: select("*") pulls every column of every reel. To fetch
      // less, replace it with just the columns used below, e.g.:
      //   "id, short_id, video_url, thumbnail, title, duration, user,
      //    username, description, created_at, remixed_from_id,
      //    remixed_from_username, song, location_name, feeling,
      //    original_audio_volume"
      // (a wrong column name makes the whole query fail, so check them
      // against your table first).
      const { data, error } = await supabase.from("reels").select("*").order("created_at", { ascending: false });
      if (!error && data) {
        const mapped = data.map((r) => ({
          id: `db_${r.id}`,
          short_id: r.short_id,
          src: r.video_url,
          // CHANGED (buffering): no more external placeholder image
          // (picsum.photos) as the poster of every reel without a
          // thumbnail — it was an extra network request per reel and
          // showed a random picture.
          thumbnail: r.thumbnail || null,
          title: r.title || "Untitled",
          duration: r.duration || "00:00",
          user: r.user || r.username || "Unknown",
          username: r.username || "unknown",
          profilePic: `https://api.dicebear.com/7.x/initials/svg?seed=${r.username || "user"}`,
          description: r.description || "",
          likes: 0,
          created_at: r.created_at || null,
          remixed_from_id: r.remixed_from_id || null,
          remixed_from_username: r.remixed_from_username || null,
          // Attached song ({ title, artist, cover, url }), location
          // name, feeling, and the creator's chosen mix between the
          // reel's own audio and the attached song — requires:
          //   alter table reels add column song jsonb;
          //   alter table reels add column location_name text;
          //   alter table reels add column feeling text;
          //   alter table reels add column original_audio_volume numeric default 1;
          song: r.song || null,
          location_name: r.location_name || null,
          feeling: r.feeling || null,
          original_audio_volume: r.original_audio_volume ?? 1,
        }));
        // Shuffled ONCE per load so every refresh opens onto a
        // different mix of reels (the reel that was opened — via URL id
        // or a clicked card — is still pulled to the front by the
        // allReels memo below). New uploads arriving in realtime are
        // still prepended unshuffled, so they show up at the top.
        // (When opened from a profile, this shuffled list is ignored —
        // the allReels memo below plays the profile's own queue instead.)
        setDbReels(shuffleArray(mapped));
      }
      setDbLoading(false);
    };
    fetchDbReels();

    const reelsSub = supabase
      .channel("reels-page-channel")
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "reels" }, (payload) => {
        const r = payload.new;
        markReelFresh(`db_${r.id}`);
        setDbReels((prev) => [{
          id: `db_${r.id}`,
          short_id: r.short_id,
          src: r.video_url,
          thumbnail: r.thumbnail || null,
          title: r.title || "Untitled",
          duration: r.duration || "00:00",
          user: r.user || r.username || "Unknown",
          username: r.username || "unknown",
          profilePic: `https://api.dicebear.com/7.x/initials/svg?seed=${r.username || "user"}`,
          description: r.description || "",
          likes: 0,
          created_at: r.created_at || null,
          remixed_from_id: r.remixed_from_id || null,
          remixed_from_username: r.remixed_from_username || null,
          // Same song/location/feeling/mix fields, kept in sync for
          // realtime INSERTs (new reels posted while the Reels page is
          // open).
          song: r.song || null,
          location_name: r.location_name || null,
          feeling: r.feeling || null,
          original_audio_volume: r.original_audio_volume ?? 1,
        }, ...prev]);
      })
      .subscribe();

    return () => supabase.removeChannel(reelsSub);
  }, []);

  const baseReels = React.useMemo(() => dbReels, [dbReels]);

  const fromTrending = location.state?.fromTrending || false;
  const trendingIds = location.state?.trendingIds || null;

  // Profile mode — when a reel is opened from a profile's Reels tab,
  // location.state carries `profileQueue` (that profile's reels in
  // UPLOAD SEQUENCE: oldest first, newest last) and `queueIndex` (the
  // clicked reel's position in it).
  const profileQueue = location.state?.profileQueue || null;
  const profileQueueIndex = location.state?.queueIndex ?? 0;

  const normalizeReelId = (value) => {
    const str = String(value);
    return str.startsWith("db_") ? str : `db_${str}`;
  };

  const allReels = React.useMemo(() => {
    // Opened from a profile → play ONLY that profile's reels, in upload
    // order. The feed starts on the reel that was clicked, then
    // continues oldest → newest through the rest of the queue; reels
    // that were uploaded BEFORE the clicked one come after the newest
    // one (so scrolling down never runs out of reels).
    if (profileQueue && profileQueue.length > 0) {
      const start = Math.min(
        Math.max(Number(profileQueueIndex) || 0, 0),
        profileQueue.length - 1,
      );
      return [...profileQueue.slice(start), ...profileQueue.slice(0, start)];
    }

    let pool = baseReels;

    if (fromTrending && trendingIds) {
      const clickedId = location.state?.clickedReel?.id;
      pool = baseReels.filter(
        (r) =>
          trendingIds.includes(String(r.id)) ||
          String(r.id) === String(id) ||
          String(r.id) === String(clickedId),
      );
    }

    if (id) {
      const normalizedId = normalizeReelId(id);
      const target = pool.find(
        (r) => String(r.id) === String(id) || String(r.id) === normalizedId,
      );
      if (target) return [target, ...pool.filter((r) => String(r.id) !== String(target.id))];
    }
    const clickedReel = location.state?.clickedReel;
    if (clickedReel) {
      const rest = pool.filter((r) => String(r.id) !== String(clickedReel.id));
      return [clickedReel, ...rest];
    }
    return pool;
  }, [baseReels, id, location.state, fromTrending, trendingIds, profileQueue, profileQueueIndex]);

  // Drop reels hidden in earlier sessions, but never the one that was
  // explicitly opened via the URL.
  const visibleReels = React.useMemo(() => {
    const hidden = hiddenAtLoadRef.current;
    if (!hidden || hidden.size === 0) return allReels;
    const wanted = id ? String(id).replace(/^db_/, "") : null;
    return allReels.filter((r) => {
      const k = String(r.id).replace(/^db_/, "");
      return k === wanted || !hidden.has(k);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allReels, id, fb.loaded]);

  // CHANGED (buffering): only the first INITIAL_RENDER_COUNT reels are
  // rendered; another RENDER_BATCH is added each time the visitor
  // scrolls within ~3 screens of the end. (These hooks must stay ABOVE
  // the early returns below.)
  const [renderCount, setRenderCount] = useState(INITIAL_RENDER_COUNT);
  const [moreNode, setMoreNode] = useState(null);

  useEffect(() => {
    if (!moreNode) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setRenderCount((n) => n + RENDER_BATCH);
      },
      { rootMargin: "300% 0px" },
    );
    observer.observe(moreNode);
    return () => observer.disconnect();
  }, [moreNode]);

  const requestedReelMissing =
    Boolean(id) &&
    !location.state?.clickedReel &&
    !(profileQueue && profileQueue.length > 0) &&
    !baseReels.some(
      (r) => String(r.id) === String(id) || String(r.id) === normalizeReelId(id),
    );

  useEffect(() => { window.scrollTo({ top: 0, behavior: "instant" }); }, [id]);

  useEffect(() => {
    const handleKeyDown = (e) => {
      const tag = document.activeElement?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea") return;
      if (["Space", "ArrowUp", "ArrowDown"].includes(e.code)) { e.preventDefault(); e.stopPropagation(); }
      if (e.code === "ArrowDown") {
        const items = document.querySelectorAll(".reel_item");
        for (let i = 0; i < items.length; i++) { const r = items[i].getBoundingClientRect(); if (r.top >= 10) { items[i].scrollIntoView({ behavior: "smooth" }); break; } }
      }
      if (e.code === "ArrowUp") {
        const items = document.querySelectorAll(".reel_item");
        for (let i = items.length - 1; i >= 0; i--) { const r = items[i].getBoundingClientRect(); if (r.top < -10) { items[i].scrollIntoView({ behavior: "smooth" }); break; } }
      }
      if (e.code === "Space") {
        document.querySelectorAll(".reel_video").forEach((vid) => { const r = vid.getBoundingClientRect(); if (r.top >= 0 && r.bottom <= window.innerHeight) { vid.paused ? vid.play() : vid.pause(); } });
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  // Also wait for the user's feedback to load so hidden reels never
  // flash on screen.
  if (dbLoading || !fb.loaded) {
    return (
      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "60vh", color: "white", flexDirection: "column", gap: "16px" }}>
        <div style={{ width: "48px", height: "48px", border: "4px solid #333", borderTop: "4px solid #dc2626", borderRadius: "50%", animation: "spin 0.8s linear infinite" }} />
        <p style={{ color: "#aaa", fontSize: "14px" }}>Loading reels...</p>
        <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
      </div>
    );
  }

  if (requestedReelMissing) {
    return (
      <>
        <button className="reels_back_btn" onClick={handleBack} aria-label="Go back">
          <ArrowBackIosNewIcon style={{ fontSize: 18 }} />
        </button>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            height: "60vh",
            color: "#8b84c4",
            flexDirection: "column",
            gap: "10px",
          }}
        >
          <div style={{ fontSize: "40px" }}>🚫</div>
          <p style={{ fontSize: "15px", fontWeight: "600" }}>
            This reel isn't available
          </p>
          <p style={{ fontSize: "13px", color: "#c4bfdf" }}>
            It may have been deleted, or the link is incorrect.
          </p>
        </div>
      </>
    );
  }

  if (visibleReels.length === 0) {
    return (
      <>
        <button className="reels_back_btn" onClick={handleBack} aria-label="Go back">
          <ArrowBackIosNewIcon style={{ fontSize: 18 }} />
        </button>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            height: "60vh",
            color: "#8b84c4",
            flexDirection: "column",
            gap: "10px",
          }}
        >
          <div style={{ fontSize: "40px" }}>📱</div>
          <p style={{ fontSize: "15px", fontWeight: "600" }}>No reels uploaded yet</p>
        </div>
      </>
    );
  }

  return (
    <>
      <button className="reels_back_btn" onClick={handleBack} aria-label="Go back">
        <ArrowBackIosNewIcon style={{ fontSize: 18 }} />
      </button>

      <div className="reels_container">
        {/* CHANGED (buffering): render only the first `renderCount`
            reels; the 1px sentinel below adds more as the visitor
            nears the end. */}
        {visibleReels.slice(0, renderCount).map((reel) => (
          <ReelItem key={reel.id} reel={reel} fb={fb} />
        ))}
        {renderCount < visibleReels.length && (
          <div ref={setMoreNode} style={{ height: 1 }} aria-hidden="true" />
        )}
      </div>

      {/* Confirmation + Undo for Interested / Not interested. */}
      <FeedbackToast fb={fb} />
    </>
  );
};

export default Reels;