import React, { useState, useRef, useEffect } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import SafeImage from "../../Component/Shared/SafeImage";
import EmojiPicker from "./EmojiPicker";
import CommentMediaPicker from "../../Component/Shared/CommentMediaPicker";
import ExpandableText from "../../Component/ExpandableText/ExpandableText";
import ReportPostModal from "./ReportPostModal";
// PhotoViewer: swipe/scroll viewer with per-photo like/comment/share/
// copy-link AND a per-photo ⋯ → Full screen menu.
import PhotoViewer from "./PhotoViewer";
// Generic content-report modal (contentType/contentId/contentTitle/
// contentOwner/onClose), same component used by Video.jsx and Reels.jsx.
// ReportPostModal above stays dedicated to post-level reports; this one is
// only used for individual comment reports (see the kebab menu below).
import ReportModal from "../../Component/Moderation/ReportModal";
// Connect button on each post's header — same "connections" table
// used by the Connect button on Video.jsx / Reels.jsx.
import { supabase } from "../../config/supabase";
// Shared sound arbiter — keeps sound to one thing at a time across
// the app. The attached song plays through a hidden <audio> in this card
// and is shown as a small 🎵 line in the header subtitle.
import { claimSound, releaseSound } from "../../utils/soundArbiter";
// hls.js gives adaptive-bitrate HLS playback in every browser that
// doesn't support it natively (i.e. everything except Safari/iOS).
// Install with: npm install hls.js
// If a post's video_url is a plain .mp4 (no .m3u8 manifest), this whole
// path is a no-op and playback falls back to plain <video src>.
import Hls from "hls.js";
// Tracks whether the visitor has interacted with the page yet — browsers
// only allow unmuted audio/video autoplay after a user gesture.
import { onUserInteract } from "../../utils/audioUnlock";
// When a post video ends, scroll to the next video / post video in the
// feed (its own autoplay-on-scroll then starts it).
import { advanceToNextFeedMedia } from "../../utils/autoAdvance";
// Facebook-style inline "Are you interested in this post?" card.
// Lives in the same folder as this file.
import InlineInterestPrompt from "./InlineInterestPrompt";
// i18n: t("key") follows the user's language preference (en / hi / mr / …).
import useT from "../../i18n";

const REACTIONS = [
  { key: "like", emoji: "👍", label: "Like", color: "#1877f2" },
  { key: "love", emoji: "❤️", label: "Love", color: "#e0245e" },
  { key: "haha", emoji: "😂", label: "Haha", color: "#f5a623" },
  { key: "wow", emoji: "😮", label: "Wow", color: "#f5a623" },
  { key: "sad", emoji: "😢", label: "Sad", color: "#f5a623" },
  { key: "angry", emoji: "😡", label: "Angry", color: "#e05e00" },
];

const PRIVACY_ICON = { public: "🌐", friends: "👥", only_me: "🔒" };
const PRIVACY_OPTIONS = [
  { value: "public", label: "Public", icon: "🌐" },
  { value: "friends", label: "Friends", icon: "👥" },
  { value: "only_me", label: "Only me", icon: "🔒" },
];

const timeAgo = (dateStr, t) => {
  const diff = (Date.now() - new Date(dateStr)) / 1000;
  if (diff < 60) return t("time.justNow");
  if (diff < 3600) return t("time.minutesAgo", { n: Math.floor(diff / 60) });
  if (diff < 86400) return t("time.hoursAgo", { n: Math.floor(diff / 3600) });
  return t("time.daysAgo", { n: Math.floor(diff / 86400) });
};

// ── View count formatting — mirrors formatViews() in homePage.js so
// posts, videos, and reels all display counts the same way. ──
const formatViews = (n, t) => {
  let shown;
  if (!n) shown = "0";
  else if (n >= 1000000) shown = (n / 1000000).toFixed(1) + "M";
  else if (n >= 1000) shown = (n / 1000).toFixed(1) + "K";
  else shown = String(n);
  return t("post.views", { n: shown });
};

// Compact count for the Facebook-style action pills and header meta line
// (1234 -> "1.2K", 3300000 -> "3.3M").
const formatCount = (n) => {
  if (!n) return "0";
  if (n >= 1000000) return (n / 1000000).toFixed(1).replace(/\.0$/, "") + "M";
  if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, "") + "K";
  return String(n);
};

// m:ss formatter for the video progress bar's scrub label.
const formatTime = (s) => {
  if (!isFinite(s) || s < 0) return "0:00";
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m}:${String(sec).padStart(2, "0")}`;
};

// HLS manifests are served as .m3u8. Everything else (mp4/webm/etc)
// keeps using a plain <video src>.
const isHlsSource = (src) => !!src && /\.m3u8(\?.*)?$/i.test(src);

// ── Comment translate stub — same as Reels.jsx / Video.jsx. NOT a real
// translation service, just a small word-swap dictionary so "Translate
// to Hindi" does something visible. Swap the body of this function for
// a real API call later without touching any call sites.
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

/* ─────────────────────────────────────────
   POST VIDEO — feed-style scroll autoplay for uploaded post videos.
   A post video may have no separate thumbnail image — only `video_url` —
   so the video's own first frame is used as the thumbnail. Behavior
   (Instagram/TikTok-feed pattern):
     • Paused until the post is meaningfully on-screen (`inView`, driven
       by PostCard's IntersectionObserver below).
     • The moment it first enters view, it tries to autoplay WITH
       sound — some browsers allow this once the page has enough
       "media engagement". If the browser blocks it (the common case),
       it falls back to a muted autoplay instead.
     • Leaving the viewport pauses it; scrolling back in resumes
       playback (muted state carries over — no re-prompt).
     • Tapping the video, or the speaker icon, toggles sound on/off.
     • A full screen button sits next to the speaker icon. It
       fullscreens the wrapper (so the mute button keeps working), and
       falls back to the video element's native fullscreen on iOS
       Safari, which can't fullscreen a <div>.
     • A progress bar runs along the bottom edge. It shows played and
       buffered progress, supports click / drag (mouse + touch) to
       seek, and Left/Right arrow keys (±5s) when focused.
     • Auto-advance: the video doesn't loop. When it ends, `onEnded` is
       called; if that returns true the feed has scrolled to the next
       video, otherwise (no next item / off-screen / fullscreen) the
       video replays from the start.

   Until the first frame is ready the wrapper shows a dark shimmer +
   spinner instead of a plain black box, plain mp4/webm sources get
   "#t=0.001" appended so mobile browsers paint the first frame, and an
   optional `poster` image is shown while loading.

   HLS support — if `src` is an .m3u8 manifest, playback routes through
   hls.js (or native HLS on Safari) instead of setting the <video>'s
   src attribute directly. Plain mp4/webm sources are unaffected.

   PERF: (1) the progress bar is driven through refs + a CSS transform,
   so the ~4 timeupdate events per second no longer re-render this
   component; (2) hls.js no longer starts downloading segments the
   moment a post mounts — it waits until the post is actually on screen.
───────────────────────────────────────── */
const PostVideo = ({ src, inView, onEnded, poster }) => {
  const videoRef = useRef(null);
  // Wrapper ref — this is the element that actually goes fullscreen.
  const wrapRef = useRef(null);
  // Holds the active hls.js instance for this video, torn down on
  // unmount or whenever `src` changes.
  const hlsInstanceRef = useRef(null);
  // PERF: true once hls.js has been told to start loading segments.
  const hlsStartedRef = useRef(false);
  // PERF: latest `inView`, readable from effects that don't depend on it.
  const inViewRef = useRef(inView);
  inViewRef.current = inView;
  const usingHls = isHlsSource(src);
  const { t } = useT();

  // Plain mp4/webm sources get "#t=0.001" so mobile browsers paint
  // the first frame instead of leaving a black box. HLS sources are fed
  // to hls.js / Safari directly, so the src attribute stays unset.
  const mediaSrc = usingHls
    ? undefined
    : src && !src.includes("#")
      ? `${src}#t=0.001`
      : src;

  // True once the first frame has loaded (or playback has started).
  // While false, the wrapper shows a shimmer + spinner instead of black.
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setReady(false);
  }, [src]);

  // Muted by default; flips to false the moment an autoplay-with-sound
  // attempt succeeds, or the user taps to unmute.
  const [muted, setMuted] = useState(true);
  const [showMuteHint, setShowMuteHint] = useState(false);
  // Whether THIS video's wrapper is currently fullscreen.
  const [isFullscreen, setIsFullscreen] = useState(false);
  const muteHintTimeoutRef = useRef(null);
  // Only worth trying "autoplay with sound" the FIRST time this video
  // enters view — afterwards we just respect whatever mute state is
  // already in effect.
  const attemptedUnmutedRef = useRef(false);

  // Progress bar state.
  const trackRef = useRef(null);
  // PERF: played / buffered fills are updated through these refs.
  const playedRef = useRef(null);
  const bufferedRef = useRef(null);
  const barRef = useRef(null);
  const scrubbingRef = useRef(false);
  // PERF: `currentTime` state is only updated while scrubbing (for the
  // "0:12 / 0:30" label) — normal playback never re-renders.
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [scrubbing, setScrubbing] = useState(false);

  // ── Scroll-driven autoplay/pause ──
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid) return;

    if (!inView) {
      // Don't pause while the person is watching it fullscreen.
      const fsEl =
        document.fullscreenElement || document.webkitFullscreenElement;
      if (fsEl && fsEl === wrapRef.current) return;
      vid.pause();
      return;
    }

    if (!attemptedUnmutedRef.current) {
      attemptedUnmutedRef.current = true;
      vid.muted = false;
      vid
        .play()
        .then(() => setMuted(false))
        .catch(() => {
          // Autoplay-with-sound was blocked — fall back to a muted
          // autoplay; the speaker icon lets the user turn sound on. Also
          // register a one-time retry: the moment the visitor
          // interacts with the page ANYWHERE, browsers lift the
          // restriction, so try again then.
          vid.muted = true;
          setMuted(true);
          vid.play().catch(() => { });
          onUserInteract(() => {
            const el = videoRef.current;
            if (!el) return;
            el.muted = false;
            el.play()
              .then(() => setMuted(false))
              .catch(() => {
                el.muted = true;
              });
          });
        });
    } else {
      vid.muted = muted;
      vid.play().catch(() => { });
    }
    // Only `inView` should retrigger this — `muted` changes are handled
    // by the effect below so toggling sound doesn't re-run autoplay logic.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inView]);

  // Keeps the element's actual `muted` property in sync whenever the
  // user (or the fallback above) changes the `muted` state.
  useEffect(() => {
    if (videoRef.current) videoRef.current.muted = muted;
  }, [muted]);

  useEffect(() => {
    return () => clearTimeout(muteHintTimeoutRef.current);
  }, []);

  // Keep isFullscreen in sync, including when the person exits with
  // Esc / the browser's own controls rather than our button.
  useEffect(() => {
    const onChange = () => {
      const fsEl =
        document.fullscreenElement || document.webkitFullscreenElement;
      setIsFullscreen(!!fsEl && fsEl === wrapRef.current);
    };
    document.addEventListener("fullscreenchange", onChange);
    document.addEventListener("webkitfullscreenchange", onChange);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      document.removeEventListener("webkitfullscreenchange", onChange);
    };
  }, []);

  // Keep progress in sync with the <video> element.
  // PERF: played/buffered are written straight to the DOM (CSS transform);
  // only `duration` (which changes once per video) and, while scrubbing,
  // `currentTime` are React state.
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid) return;

    const syncDuration = () =>
      setDuration(isFinite(vid.duration) ? vid.duration : 0);

    const syncPlayed = () => {
      const d = vid.duration;
      if (!isFinite(d) || d <= 0) return;
      if (playedRef.current) {
        playedRef.current.style.transform = `scaleX(${Math.min(1, vid.currentTime / d)})`;
      }
      barRef.current?.setAttribute(
        "aria-valuenow",
        String(Math.round(vid.currentTime)),
      );
      if (scrubbingRef.current) setCurrentTime(vid.currentTime || 0);
    };

    const syncBuffered = () => {
      const d = vid.duration;
      const b = vid.buffered;
      if (!bufferedRef.current || !isFinite(d) || d <= 0) return;
      if (!b || b.length === 0) return;
      // Use the buffered range that contains the playhead.
      let end = b.end(b.length - 1);
      for (let i = 0; i < b.length; i++) {
        if (
          vid.currentTime >= b.start(i) &&
          vid.currentTime <= b.end(i) + 0.5
        ) {
          end = b.end(i);
          break;
        }
      }
      bufferedRef.current.style.transform = `scaleX(${Math.min(1, end / d)})`;
    };

    const onTimeUpdate = () => {
      syncPlayed();
      syncBuffered();
    };

    // New source: start the bar from zero.
    if (playedRef.current) playedRef.current.style.transform = "scaleX(0)";
    if (bufferedRef.current) bufferedRef.current.style.transform = "scaleX(0)";

    vid.addEventListener("loadedmetadata", syncDuration);
    vid.addEventListener("durationchange", syncDuration);
    vid.addEventListener("timeupdate", onTimeUpdate);
    vid.addEventListener("progress", syncBuffered);
    syncDuration();

    return () => {
      vid.removeEventListener("loadedmetadata", syncDuration);
      vid.removeEventListener("durationchange", syncDuration);
      vid.removeEventListener("timeupdate", onTimeUpdate);
      vid.removeEventListener("progress", syncBuffered);
    };
  }, [src]);

  const toggleMute = (e) => {
    e.stopPropagation();
    setMuted((m) => {
      const next = !m;
      if (!next && videoRef.current) {
        // Unmuting is itself a user gesture, so re-issue play() in
        // case the element had stalled while muted-and-paused.
        videoRef.current.play().catch(() => { });
      }
      return next;
    });
    setShowMuteHint(true);
    clearTimeout(muteHintTimeoutRef.current);
    muteHintTimeoutRef.current = setTimeout(() => setShowMuteHint(false), 1200);
  };

  // Enter/exit fullscreen. Fullscreens the wrapper so the mute button
  // stays available; falls back to the <video>'s own native fullscreen
  // on iPhone Safari.
  const toggleFullscreen = (e) => {
    e.stopPropagation();
    const wrap = wrapRef.current;
    const vid = videoRef.current;
    if (!wrap || !vid) return;

    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;

    if (fsEl) {
      (document.exitFullscreen || document.webkitExitFullscreen)?.call(
        document,
      );
      return;
    }

    const request = wrap.requestFullscreen || wrap.webkitRequestFullscreen;
    if (request) {
      Promise.resolve(request.call(wrap)).catch(() => {
        vid.webkitEnterFullscreen?.();
      });
    } else if (vid.webkitEnterFullscreen) {
      vid.webkitEnterFullscreen();
    }
  };

  // Auto-advance: the video reached its end. Ask the card to move on to
  // the next video; if it can't (nothing after it, the post is off
  // screen, or the person is watching fullscreen) replay from the start.
  const handleEnded = () => {
    const vid = videoRef.current;
    const advanced = inView && !isFullscreen && onEnded ? onEnded() : false;
    if (!advanced && vid) {
      vid.currentTime = 0;
      vid.play().catch(() => { });
    }
  };

  // ── Progress bar seeking ──
  const seekToClientX = (clientX) => {
    const vid = videoRef.current;
    const track = trackRef.current;
    if (!vid || !track || !duration) return;
    const rect = track.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    vid.currentTime = ratio * duration;
    setCurrentTime(ratio * duration);
    // PERF: move the fill immediately (no state needed).
    if (playedRef.current) {
      playedRef.current.style.transform = `scaleX(${ratio})`;
    }
  };

  const onBarPointerDown = (e) => {
    e.stopPropagation(); // don't trigger the wrapper's mute toggle
    e.currentTarget.setPointerCapture?.(e.pointerId);
    scrubbingRef.current = true;
    setScrubbing(true);
    seekToClientX(e.clientX);
  };
  const onBarPointerMove = (e) => {
    if (scrubbingRef.current) seekToClientX(e.clientX);
  };
  const onBarPointerUp = (e) => {
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    scrubbingRef.current = false;
    setScrubbing(false);
  };
  const onBarKeyDown = (e) => {
    const vid = videoRef.current;
    if (!vid || !duration) return;
    if (e.key === "ArrowRight") {
      vid.currentTime = Math.min(duration, vid.currentTime + 5);
      e.preventDefault();
    } else if (e.key === "ArrowLeft") {
      vid.currentTime = Math.max(0, vid.currentTime - 5);
      e.preventDefault();
    }
  };

  // ── HLS playback ──────────────────────────────────────────────────
  // For a plain mp4/webm `src`, this is a no-op — the <video src>
  // below handles it. For an .m3u8 manifest, hands the element to hls.js
  // (or lets Safari's native HLS take over) instead of setting `src`
  // directly, since browsers other than Safari can't play a raw .m3u8
  // URL as a video source.
  //
  // PERF: autoStartLoad is OFF, so the manifest is attached but no video
  // segments are downloaded until the post is on screen (see the effect
  // below). Forward buffer reduced from 30s to 10s.
  useEffect(() => {
    const vid = videoRef.current;

    if (hlsInstanceRef.current) {
      hlsInstanceRef.current.destroy();
      hlsInstanceRef.current = null;
    }
    hlsStartedRef.current = false;

    if (!vid || !usingHls) return;

    if (Hls.isSupported()) {
      const hls = new Hls({
        maxBufferLength: 10,
        enableWorker: true,
        autoStartLoad: false,
      });
      hls.loadSource(src);
      hls.attachMedia(vid);
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (data?.fatal) {
          console.error("hls.js fatal error (post video):", data);
        }
      });
      hlsInstanceRef.current = hls;

      // If the post is already on screen when the source is attached,
      // start right away.
      if (inViewRef.current) {
        hlsStartedRef.current = true;
        hls.startLoad();
      }
    } else if (vid.canPlayType("application/vnd.apple.mpegurl")) {
      vid.src = src;
    }

    return () => {
      hlsStartedRef.current = false;
      if (hlsInstanceRef.current) {
        hlsInstanceRef.current.destroy();
        hlsInstanceRef.current = null;
      }
    };
  }, [src, usingHls]);

  // PERF: start downloading HLS segments the first time the post is on
  // screen.
  useEffect(() => {
    if (inView && hlsInstanceRef.current && !hlsStartedRef.current) {
      hlsStartedRef.current = true;
      hlsInstanceRef.current.startLoad();
    }
  }, [inView]);

  return (
    <div
      className={`pf-card-video-wrap${ready ? "" : " pf-card-video-wrap--loading"}`}
      ref={wrapRef}
      onClick={toggleMute}
    >
      <video
        ref={videoRef}
        // For HLS sources the effect above sets the video's source via
        // hls.js (or vid.src on Safari) directly, so the src attribute
        // is left unset here to avoid the browser trying (and failing)
        // to fetch the raw .m3u8 as a video file. For plain files,
        // mediaSrc carries "#t=0.001" so the first frame is painted.
        src={mediaSrc}
        poster={poster || undefined}
        onLoadedData={() => setReady(true)}
        onPlaying={() => setReady(true)}
        muted={muted}
        // `loop` is removed so the "ended" event fires — handleEnded
        // replays the video itself when there is no next item.
        onEnded={handleEnded}
        playsInline
        preload="metadata"
        className="pf-card-video"
        controlsList="nodownload noplaybackrate"
        disablePictureInPicture
        onContextMenu={(e) => e.preventDefault()}
      />

      {/* Loading indicator shown until the first frame is ready. */}
      {!ready && (
        <div className="pf-card-video-loading" aria-hidden="true">
          <span className="pf-card-video-spinner" />
        </div>
      )}

      {/* Full screen button — sits just left of the mute button. */}
      <button
        type="button"
        className="pf-card-video-fs-btn"
        onClick={toggleFullscreen}
        aria-label={isFullscreen ? t("video.exitFullscreen") : t("video.fullscreen")}
        title={isFullscreen ? t("video.exitFullscreen") : t("video.fullscreen")}
      >
        {isFullscreen ? (
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />
          </svg>
        ) : (
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
          </svg>
        )}
      </button>
      <button
        type="button"
        className={`pf-card-video-mute-btn ${showMuteHint ? "pf-card-video-mute-btn--flash" : ""}`}
        onClick={toggleMute}
        aria-label={muted ? t("video.unmuteVideo") : t("video.muteVideo")}
        title={muted ? t("video.unmute") : t("video.mute")}
      >
        {muted ? "🔇" : "🔊"}
      </button>

      {/* Progress bar — only rendered once the duration is known. */}
      {duration > 0 && (
        <div
          ref={barRef}
          className={`pf-vp-bar${scrubbing ? " pf-vp-bar--scrubbing" : ""}`}
          onClick={(e) => e.stopPropagation()}
          onPointerDown={onBarPointerDown}
          onPointerMove={onBarPointerMove}
          onPointerUp={onBarPointerUp}
          onPointerCancel={onBarPointerUp}
          onKeyDown={onBarKeyDown}
          role="slider"
          tabIndex={0}
          aria-label={t("video.seek")}
          aria-valuemin={0}
          aria-valuemax={Math.round(duration)}
          aria-valuenow={Math.round(currentTime)}
        >
          {scrubbing && (
            <span className="pf-vp-time">
              {formatTime(currentTime)} / {formatTime(duration)}
            </span>
          )}
          <div className="pf-vp-track" ref={trackRef}>
            {/* PERF: no inline width — the fills are scaled with a CSS
                transform set through bufferedRef / playedRef. */}
            <div className="pf-vp-buffered" ref={bufferedRef} />
            <div className="pf-vp-played" ref={playedRef} />
          </div>
        </div>
      )}
    </div>
  );
};

/* ─────────────────────────────────────────
   IMAGE GRID — Facebook-style collage for image posts.
   Layout is driven by the .pf-img-grid / .pf-img-grid-1..4 CSS in
   PostFeed.css:
     1 photo  → full-width single tile (shown at its natural shape)
     2 photos → two tiles side by side
     3 photos → one large + two stacked small
     4 photos → 2x2 grid
     5+       → same 2x2 grid, with a "+N" overlay on the 4th tile
                showing how many more photos aren't shown here
   Tapping ANY tile opens the full-screen, swipeable PhotoViewer
   starting at that tile's actual index in the full image_urls array.
   There is no menu on the tiles themselves — each photo's ⋯ → Full
   screen option lives inside PhotoViewer. ── */
const ImageGrid = ({ images, onOpenViewer }) => {
  const count = images.length;
  const displayCount = Math.min(count, 4);
  const remaining = count - displayCount;

  return (
    <div className={`pf-img-grid pf-img-grid-${displayCount}`}>
      {images.slice(0, displayCount).map((url, i) => (
        <div
          className="pf-img-grid-item"
          key={i}
          onClick={() => onOpenViewer(i)}
        >
          {/* PERF: decoding="async" keeps image decoding off the main
              thread while scrolling; loading="lazy" defers off-screen
              tiles.
              NOTE: SafeImage must forward these props to its <img>. */}
          <SafeImage
            src={url}
            alt={`Image ${i + 1}`}
            loading="lazy"
            decoding="async"
            fallbackStyle={{ width: "100%", height: "100%" }}
          />
          {i === displayCount - 1 && remaining > 0 && (
            <div className="pf-img-grid-more">+{remaining}</div>
          )}
        </div>
      ))}
    </div>
  );
};

/* ─────────────────────────────────────────
   NEW: SHARED POST EMBED — the ORIGINAL post shown inside a share,
   Facebook-style (bordered box with the original author, text, photos /
   video and link). Reuses ImageGrid and PostVideo above. `original` is
   attached by PostFeed (attachOriginals); it is null when the original
   was deleted or isn't visible to this viewer.
───────────────────────────────────────── */
const SharedPostEmbed = ({ original, inView, onOpenPhotos, onEnded }) => {
  const { t } = useT();

  if (!original) {
    return (
      <div className="pf-shared-embed pf-shared-embed--gone">
        <p className="pf-card-empty">
          This content isn't available. It may have been deleted or its
          privacy changed.
        </p>
      </div>
    );
  }

  const photos =
    original.image_urls?.length > 0
      ? original.image_urls
      : original.image_url
        ? [original.image_url]
        : null;

  return (
    <div className="pf-shared-embed">
      <div className="pf-card-header">
        <Link
          to={`/user/${original.username}`}
          className="pf-avatar pf-avatar-green pf-avatar-link"
          title={t("post.viewProfile", { name: original.username })}
        >
          {(original.username || "?").slice(0, 2).toUpperCase()}
        </Link>
        <div className="pf-card-meta">
          <p className="pf-card-author">
            <Link to={`/user/${original.username}`} className="pf-author-link">
              {original.username}
            </Link>
            {original.feeling && (
              <span className="pf-card-feeling">
                {" "}— {t("post.feeling")} {original.feeling}
              </span>
            )}
            {original.location_name && (
              <span className="pf-card-feeling">
                {" "}— {t("post.at")} <b>{original.location_name}</b>
              </span>
            )}
          </p>
          <p className="pf-card-time">
            {timeAgo(original.created_at, t)}&nbsp;·&nbsp;
            {PRIVACY_ICON[original.privacy] || "🌐"}
          </p>
        </div>
      </div>

      {original.text && (
        <p className="pf-card-text pf-shared-text">
          <ExpandableText text={original.text} maxChars={220} />
        </p>
      )}

      {photos && (
        <ImageGrid
          images={photos}
          onOpenViewer={(i) => onOpenPhotos(photos, i, original)}
        />
      )}

      {!photos && original.video_url && (
        <PostVideo
          src={original.video_url}
          poster={original.thumbnail_url}
          inView={inView}
          onEnded={onEnded}
        />
      )}

      {original.link && (
        <a
          href={original.link.url}
          target="_blank"
          rel="noreferrer"
          className="pf-link-preview"
        >
          {original.link.image && (
            <SafeImage
              src={original.link.image}
              alt=""
              className="pf-link-image"
              hideOnFail
            />
          )}
          <div className="pf-link-bar" />
          <div className="pf-link-body">
            <p className="pf-link-domain">{original.link.domain}</p>
            <p className="pf-link-title">{original.link.title}</p>
            <p className="pf-link-desc">{original.link.desc}</p>
          </div>
        </a>
      )}
    </div>
  );
};

/* ─────────────────────────────────────────
   COMMENT ROW — used for both top-level comments and their (one level
   deep) replies. Renders the kebab menu (Share/Report/Save), the
   Like/Dislike actions, a Reply button (top-level only), the
   Translate-to-Hindi toggle, and an attached GIF/sticker image when the
   comment has one (comment.attachment_url). Mirrors ReelCommentRow /
   VideoCommentRow in Reels.jsx / Video.jsx.
───────────────────────────────────────── */
const PostCommentRow = ({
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
  const likedBy = comment.liked_by || [];
  const dislikedBy = comment.disliked_by || [];
  const savedBy = comment.saved_by || [];
  const iLikedComment = likedBy.includes(currentUser);
  const iDislikedComment = dislikedBy.includes(currentUser);
  const iSaved = savedBy.includes(currentUser);
  const displayText = isTranslated
    ? stubTranslateToHindi(comment.text)
    : comment.text;
  const { t } = useT();

  return (
    <div className={`pf-comment${isReply ? " pf-comment--reply" : ""}`}>
      <Link
        to={`/user/${comment.username}`}
        className="pf-avatar pf-avatar-sm pf-avatar-amber pf-avatar-link"
        title={t("post.viewProfile", { name: comment.username })}
      >
        {(comment.username || "?").slice(0, 2).toUpperCase()}
      </Link>
      <div className="pf-comment-bubble">
        <div className="pf-comment-bubble-header">
          <Link
            to={`/user/${comment.username}`}
            className="pf-comment-author-link"
          >
            <p className="pf-comment-author">{comment.username}</p>
          </Link>
          <div className="pf-comment-header-right">
            {comment.created_at && (
              <span className="pf-comment-time">{timeAgo(comment.created_at, t)}</span>
            )}
            <div className="pf-comment-menu-wrap">
              <span className="pf-comment-menu-btn" onClick={onToggleMenu}>⋯</span>
              {isMenuOpen && (
                <div className="pf-comment-dropdown">
                  <div className="pf-comment-dropdown-item" onClick={onShare}>
                    ↪ {t("comment.share")}
                  </div>
                  <div className="pf-comment-dropdown-item" onClick={onReport}>
                    🚩 {t("comment.report")}
                  </div>
                  <div className="pf-comment-dropdown-item" onClick={onSave}>
                    {iSaved ? `🔖 ${t("comment.unsave")}` : `🔖 ${t("comment.save")}`}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {comment.attachment_url && (
          <SafeImage
            src={comment.attachment_url}
            alt={comment.attachment_type === "sticker" ? "sticker" : "GIF"}
            className={`pf-comment-media${comment.attachment_type === "sticker" ? " pf-comment-media--sticker" : ""}`}
            hideOnFail
          />
        )}
        {displayText && <p className="pf-comment-text">{displayText}</p>}

        {/* Like + Dislike actions with counts, plus Reply (top-level
            only) and the Translate toggle. */}
        <div className="pf-comment-actions">
          <button
            className={`pf-comment-like-btn ${iLikedComment ? "pf-comment-like-active" : ""
              }`}
            onClick={onLike}
          >
            👍 {t("comment.like")}
          </button>
          {likedBy.length > 0 && (
            <span className="pf-comment-like-count">{likedBy.length}</span>
          )}

          <button
            className={`pf-comment-dislike-btn ${iDislikedComment ? "pf-comment-dislike-active" : ""
              }`}
            onClick={onDislike}
          >
            👎 {t("comment.dislike")}
          </button>
          {dislikedBy.length > 0 && (
            <span className="pf-comment-like-count">{dislikedBy.length}</span>
          )}

          {!isReply && (
            <button className="pf-comment-reply-btn" onClick={onReplyClick}>
              {t("comment.reply")}
            </button>
          )}

          {displayText && (
            <button className="pf-comment-translate-btn" onClick={onToggleTranslate}>
              {isTranslated ? t("comment.showOriginal") : t("comment.translate")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

/* ─────────────────────────────────────────
   POST CARD
───────────────────────────────────────── */
const PostCard = ({
  post,
  currentUser,
  onReaction,
  onComment,
  onToggleComments,
  onShare,
  onDelete,
  onEdit,
  onReport,
  onLikeComment, // like/unlike a single comment
  onDislikeComment, // dislike/undislike a single comment
  onSaveComment, // (postId, commentId) => void — kebab menu "Save"
  viewCount = 0, // this post's total view count, from PostFeed's viewCounts map
  onView, // (postId) => void — called once per mount when the card scrolls into view
  // Inline "Are you interested in this post?" card (see PostFeed.jsx).
  // PERF: PostFeed passes the SAME function for every card, and the
  // card supplies its own author's username when calling them.
  interestPrompt = false, // true while THIS post should show the card
  onInterested, // (username) => void — "Interested" tapped
  onNotInterested, // (username) => void — "Not interested" tapped
  onInterestUndo, // (username) => void — Undo after answering "Interested"
  onInterestDismiss, // () => void — ✕ on the thank-you line
}) => {
  // NEW: a share stores only `shared_from`; the original post comes
  // attached as `post.original` (see PostFeed's attachOriginals).
  // Old-style shares saved the text as: Shared: "…" — hide that auto-text
  // (the original is embedded instead).
  const isShare = !!post.shared_from;
  const ownText =
    isShare && post.text?.startsWith('Shared: "') ? null : post.text;

  const [commentText, setCommentText] = useState("");
  const [showPicker, setShowPicker] = useState(false);
  const [showShareMenu, setShowShareMenu] = useState(false);
  // NEW: "Share to feed…" dialog (lets the user add their own text).
  const [shareDialogOpen, setShareDialogOpen] = useState(false);
  const [shareCaption, setShareCaption] = useState("");
  const [sharing, setSharing] = useState(false);
  const [showMenu, setShowMenu] = useState(false);
  const [copied, setCopied] = useState(false);
  // Drives PhotoViewer:
  // { images, startIndex, startFullscreen?, postId?, postUsername? } | null
  const [photoViewerData, setPhotoViewerData] = useState(null);
  const [showReportModal, setShowReportModal] = useState(false);

  const [isEditing, setIsEditing] = useState(false);
  const [editText, setEditText] = useState(ownText || "");
  const [editPrivacy, setEditPrivacy] = useState(post.privacy || "public");
  const [editImages, setEditImages] = useState(
    post.image_urls || (post.image_url ? [post.image_url] : []),
  );
  // Editable location while editing a post — song is intentionally NOT
  // re-pickable here (kept from creation), but the location can be
  // cleared, matching how a Facebook "check-in" can be removed.
  const [editLocation, setEditLocation] = useState(post.location_name || "");
  const [showEditEmoji, setShowEditEmoji] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);

  const [showCommentEmoji, setShowCommentEmoji] = useState(false);
  // Separate picker-open state for whichever reply row is currently active.
  const [showReplyEmoji, setShowReplyEmoji] = useState(false);

  // Per-comment feature state — kebab menu, one-level replies, and the
  // translate-to-Hindi toggle (per comment id).
  const [commentMenuOpenId, setCommentMenuOpenId] = useState(null);
  const [replyingToId, setReplyingToId] = useState(null);
  const [replyText, setReplyText] = useState("");
  const [translatedCommentIds, setTranslatedCommentIds] = useState(
    () => new Set(),
  );
  const [reportCommentTarget, setReportCommentTarget] = useState(null);
  const [commentShareToast, setCommentShareToast] = useState(false);
  const [commentSavedToast, setCommentSavedToast] = useState(false);

  // Connect button state — the same three-state flow used in Video.jsx
  // and Reels.jsx, against the same "connections" table.
  // connectionStatus is null (no relationship / never requested),
  // "pending" (a request is outstanding), or "accepted" (connected —
  // the Connect button is hidden in that case). The notify_on_subscribe /
  // notify_on_connect_accept DB triggers own the notifications, so this
  // component never calls notifyUser() for Connect.
  const [connectionStatus, setConnectionStatus] = useState(null);
  const [connectLoading, setConnectLoading] = useState(false);

  // ── Action bar animation state ──
  // likePopKey / burstKey: replayed via React key remount rather than
  // toggling classes, since remounting an element always restarts its
  // CSS animation cleanly.
  const [likePopKey, setLikePopKey] = useState(0);
  const [burstKey, setBurstKey] = useState(null);
  const [commentBounceKey, setCommentBounceKey] = useState(0);
  const [countPopKey, setCountPopKey] = useState(0);
  const prevReactionRef = useRef(post.myReaction);
  const prevTotalRef = useRef(0);

  const pickerRef = useRef();
  const shareRef = useRef();
  const menuRef = useRef();

  // Unique per-mount suffix for this card's connection-status realtime
  // channel (see the connection useEffect below). Supabase's client REUSES
  // a channel object whenever `.channel(name)` is called with a name
  // that's already subscribed elsewhere — so two posts from the same
  // author in the feed would otherwise crash with "cannot add
  // postgres_changes callbacks ... after subscribe()".
  const channelInstanceIdRef = useRef(Math.random().toString(36).slice(2));

  // Root card ref + one-shot guard for the view-count IntersectionObserver
  // below. Fires at most once per mount, once the card is at least 60%
  // visible.
  const cardRef = useRef(null);
  const viewFiredRef = useRef(false);

  // Feed-style autoplay visibility. Separate from the view-count observer
  // (that one fires once, purely for analytics); this one toggles
  // continuously and drives actual playback — the post's video (via
  // PostVideo's `inView` prop) and its attached song both play once the
  // post is meaningfully on-screen and pause the instant it isn't.
  const [mediaInView, setMediaInView] = useState(false);

  // PERF: becomes true the first time this card comes within ~400px of the
  // viewport and stays true. The connection lookup + its realtime channel
  // wait for this, so a long feed no longer opens one query and one
  // websocket subscription per post the moment it mounts.
  const [everNear, setEverNear] = useState(false);

  useEffect(() => {
    if (!cardRef.current) return;
    const observer = new IntersectionObserver(
      ([entry]) =>
        setMediaInView(entry.isIntersecting && entry.intersectionRatio >= 0.5),
      { threshold: [0, 0.5, 1] },
    );
    observer.observe(cardRef.current);
    return () => observer.disconnect();
  }, []);

  // PERF: one-shot "near the viewport" observer (see everNear above).
  useEffect(() => {
    const node = cardRef.current;
    if (!node || everNear) return;
    if (typeof IntersectionObserver === "undefined") {
      setEverNear(true);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setEverNear(true);
          observer.disconnect();
        }
      },
      { rootMargin: "400px 0px 400px 0px", threshold: 0 },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [everNear]);

  // Real playback for the attached song. Plays (with sound) while the
  // post is >=50% on screen, pauses when it isn't or while editing. If the
  // browser blocks sound it shows 🔇 in the header line and retries on the
  // visitor's next interaction anywhere on the page. Claims the shared
  // sound arbiter so only one card is audible at a time.
  const songAudioRef = useRef(null);
  const songUnsubscribeRef = useRef(null);
  const [songBlocked, setSongBlocked] = useState(false);
  const [songSoundId] = useState(() => Symbol("post-song"));

  useEffect(() => {
    if (!post.song?.url) return;
    const el = songAudioRef.current;
    if (!el) return;

    songUnsubscribeRef.current?.();
    songUnsubscribeRef.current = null;

    if (!mediaInView || isEditing) {
      el.pause();
      setSongBlocked(false);
      releaseSound(songSoundId);
      return;
    }

    // Another card took the sound: pause (audio has no useful "muted
    // but playing" state) and mark as blocked.
    const pauseForArbiter = () => {
      const cur = songAudioRef.current;
      if (cur) cur.pause();
      setSongBlocked(true);
    };

    el
      .play()
      .then(() => {
        setSongBlocked(false);
        claimSound(songSoundId, pauseForArbiter);
      })
      .catch(() => {
        setSongBlocked(true);
        songUnsubscribeRef.current = onUserInteract(() => {
          const cur = songAudioRef.current;
          if (!cur) return;
          cur
            .play()
            .then(() => {
              setSongBlocked(false);
              claimSound(songSoundId, pauseForArbiter);
            })
            .catch(() => { });
        });
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mediaInView, isEditing, post.song?.url]);

  useEffect(
    () => () => {
      songUnsubscribeRef.current?.();
      releaseSound(songSoundId);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const { t } = useT();

  const closePhotoViewer = () => setPhotoViewerData(null);

  const initials = (post.username || "?").slice(0, 2).toUpperCase();
  // Full date/time — shown inline on desktop, tooltip-only on phones.
  const fullDate = new Date(post.created_at).toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
  const totalReactions = Object.values(post.reactionCounts || {}).reduce(
    (a, b) => a + b,
    0,
  );
  const totalComments = post.comments?.length || 0;
  const myReact = REACTIONS.find((r) => r.key === post.myReaction);

  // Fire the like-burst + icon pop only when going from "no reaction" to
  // "reacted" — not on every reaction swap, so picking a different
  // reaction doesn't retrigger the burst repeatedly.
  useEffect(() => {
    const prev = prevReactionRef.current;
    prevReactionRef.current = post.myReaction;
    if (!prev && post.myReaction) {
      setLikePopKey((k) => k + 1);
      setBurstKey(Date.now());
    }
  }, [post.myReaction]);

  useEffect(() => {
    if (burstKey === null) return;
    const t = setTimeout(() => setBurstKey(null), 650);
    return () => clearTimeout(t);
  }, [burstKey]);

  // Small pop on the reaction count whenever it changes, in either
  // direction (someone else's like landing counts too, via realtime).
  useEffect(() => {
    if (prevTotalRef.current !== totalReactions) {
      setCountPopKey((k) => k + 1);
      prevTotalRef.current = totalReactions;
    }
  }, [totalReactions]);

  // View-count tracking. Same 60%-visible threshold used by ShortCard/
  // VideoCard on the homepage — counts a "view" once the post has
  // genuinely scrolled into the viewport. onView() itself (in PostFeed)
  // handles the 24h-per-user de-duplication.
  useEffect(() => {
    viewFiredRef.current = false;
    if (!cardRef.current || !onView) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (
          entry.isIntersecting &&
          entry.intersectionRatio >= 0.6 &&
          !viewFiredRef.current
        ) {
          viewFiredRef.current = true;
          onView(post.id);
        }
      },
      { threshold: 0.6 },
    );
    observer.observe(cardRef.current);
    return () => observer.disconnect();
  }, [post.id, onView]);

  useEffect(() => {
    const handler = (e) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target))
        setShowPicker(false);
      if (shareRef.current && !shareRef.current.contains(e.target))
        setShowShareMenu(false);
      if (menuRef.current && !menuRef.current.contains(e.target))
        setShowMenu(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  // Load whether the current user has a connection (of any status) with
  // this post's author. Skipped for the author's own posts, since the
  // button never renders there anyway.
  // PERF: waits for everNear — see the state comment above.
  useEffect(() => {
    if (!everNear) return;
    if (!post.username || post.username === currentUser) return;
    const userId = localStorage.getItem("userId");
    if (!userId) return;

    const loadConnection = async () => {
      const { data, error } = await supabase
        .from("connections")
        .select("id, status")
        .match({ connector_id: userId, connected_to: post.username })
        .maybeSingle();
      if (error) console.error("loadConnection error:", error);
      setConnectionStatus(data?.status || null);
    };
    loadConnection();

    // Keep connectionStatus in sync when the other person accepts or
    // declines from elsewhere (the bell dropdown or /notifications page)
    // while this card is already mounted.
    //
    // Realtime filters can only match a single column server-side, so
    // this subscribes on connector_id (always this viewer's own userId)
    // and then narrows to this specific post's author client-side.
    const channel = supabase
      .channel(
        `postcard-connection-${userId}-${post.username}-${channelInstanceIdRef.current}`,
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
          if (row?.connected_to !== post.username) return;
          setConnectionStatus(
            payload.eventType === "DELETE" ? null : payload.new?.status || null,
          );
        },
      )
      .subscribe();

    return () => supabase.removeChannel(channel);
  }, [post.username, currentUser, everNear]);

  // Connect / Withdraw-Disconnect — unified with Reels.jsx / Video.jsx:
  //   • self-connect guard
  //   • optimistic flip with rollback on failure
  //   • connector_username included on insert
  //   • inserts as status: "pending" — the other person must accept
  //   • clicking again while "pending" withdraws the request
  const handleConnect = async () => {
    if (!currentUser || currentUser === "anonymous") {
      window.dispatchEvent(new CustomEvent("openLogin"));
      return;
    }
    const userId = localStorage.getItem("userId");
    if (!userId) {
      window.dispatchEvent(new CustomEvent("openLogin"));
      return;
    }
    if (userId === post.username) return; // self-connect guard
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
          .match({ connector_id: userId, connected_to: post.username });
        if (error) {
          console.error("handleConnect delete error:", error);
          setConnectionStatus(wasStatus); // rollback
        }
      } else {
        setConnectionStatus("pending");
        const { error } = await supabase.from("connections").insert({
          connector_id: userId,
          connector_username: currentUser,
          connected_to: post.username,
          status: "pending",
        });
        if (error) {
          console.error("handleConnect insert error:", error);
          setConnectionStatus(null); // rollback
        }
        // No notifyUser() call here — the notify_on_subscribe DB
        // trigger sends the "wants to connect" notification on this
        // insert, so a client-side call would duplicate it.
      }
    } finally {
      setConnectLoading(false);
    }
  };

  const handleCommentSubmit = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (commentText.trim()) {
        onComment(post.id, commentText);
        setCommentText("");
      }
    }
  };

  // Submit a one-level-deep reply to a top-level comment. Same onComment
  // callback as a fresh comment, just with the parent's id as the third
  // argument (see PostFeed.jsx's handleComment).
  const handleReplySubmit = (parentId) => {
    if (!replyText.trim()) return;
    onComment(post.id, replyText, parentId);
    setReplyText("");
    setReplyingToId(null);
  };

  // A GIF/sticker picked from CommentMediaPicker posts immediately — text
  // stays empty, attachment carries the media.
  const sendCommentMedia = (url, type) => {
    onComment(post.id, "", null, { url, type });
  };
  const sendReplyMedia = (parentId, url, type) => {
    onComment(post.id, "", parentId, { url, type });
  };

  const handleCopyLink = () => {
    // Same short /s/<type>/<id> form that reel links use
    // (vercel.json rewrites it to /api/og).
    const shareUrl = `https://www.zixplon.in/s/post/${post.id}`;
    navigator.clipboard?.writeText(shareUrl).catch(() => { });
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
    setShowShareMenu(false);
  };

  // Kebab menu "Share" action for an individual comment — copies a link
  // back to this post with the comment's id tagged on.
  const handleShareComment = (comment) => {
    const shareUrl = `https://www.zixplon.in/s/post/${encodeURIComponent(post.id)}?comment=${comment.id}`;
    navigator.clipboard?.writeText(shareUrl).catch(() => { });
    setCommentMenuOpenId(null);
    setCommentShareToast(true);
    setTimeout(() => setCommentShareToast(false), 2000);
  };

  // Kebab menu "Save" action for an individual comment — delegates the
  // actual state update + Supabase write up to PostFeed via onSaveComment.
  const handleSaveCommentClick = (comment) => {
    if (!currentUser || currentUser === "anonymous") {
      window.dispatchEvent(new CustomEvent("openLogin"));
      return;
    }
    onSaveComment?.(post.id, comment.id);
    setCommentMenuOpenId(null);
    const isSaved = (comment.saved_by || []).includes(currentUser);
    if (!isSaved) {
      setCommentSavedToast(true);
      setTimeout(() => setCommentSavedToast(false), 1800);
    }
  };

  // Per-comment translate toggle, backed by the stub dictionary near the
  // top of this file.
  const toggleTranslate = (commentId) => {
    setTranslatedCommentIds((prev) => {
      const next = new Set(prev);
      if (next.has(commentId)) next.delete(commentId);
      else next.add(commentId);
      return next;
    });
  };

  const startEdit = () => {
    setEditText(ownText || "");
    setEditPrivacy(post.privacy || "public");
    setEditImages(post.image_urls || (post.image_url ? [post.image_url] : []));
    setEditLocation(post.location_name || "");
    setIsEditing(true);
    setShowMenu(false);
  };

  const cancelEdit = () => {
    setIsEditing(false);
    setShowEditEmoji(false);
  };

  const removeEditImage = (idx) => {
    setEditImages((prev) => prev.filter((_, i) => i !== idx));
  };

  const saveEdit = async () => {
    // A share may have an empty caption; a normal post needs text or photos.
    if (!isShare && !editText.trim() && editImages.length === 0) return;
    setSavingEdit(true);
    try {
      if (isShare) {
        // Only the caption and privacy can change on a share — the
        // embedded original is never touched.
        await onEdit(post.id, {
          text: editText.trim() || null,
          privacy: editPrivacy,
        });
      } else {
        await onEdit(post.id, {
          text: editText.trim() || null,
          privacy: editPrivacy,
          image_url: editImages[0] || null,
          image_urls: editImages.length > 0 ? editImages : null,
          location_name: editLocation || null,
        });
      }
      setIsEditing(false);
    } finally {
      setSavingEdit(false);
    }
  };

  const handleShareClick = () => {
    if (!currentUser || currentUser === "anonymous") {
      window.dispatchEvent(new CustomEvent("openLogin"));
      return;
    }
    setShowShareMenu((v) => !v);
  };

  // NEW: submit the "Share to feed…" dialog. PostFeed's handleShare
  // returns false when the share failed, so the dialog stays open and
  // the typed text isn't lost.
  const submitShare = async () => {
    if (sharing) return;
    setSharing(true);
    try {
      const ok = await onShare(post.id, shareCaption);
      if (ok !== false) {
        setShareDialogOpen(false);
        setShareCaption("");
      }
    } finally {
      setSharing(false);
    }
  };

  const handleReportClick = () => {
    if (!currentUser || currentUser === "anonymous") {
      window.dispatchEvent(new CustomEvent("openLogin"));
      setShowMenu(false);
      return;
    }
    setShowReportModal(true);
    setShowMenu(false);
  };

  // Like/dislike an individual comment. Guards against logged-out users
  // the same way every other interactive action on this card does, then
  // delegates the actual state update + Supabase write up to PostFeed via
  // the passed-in callback (onLikeComment or onDislikeComment).
  const handleCommentReactionClick = (commentId, callback) => {
    if (!currentUser || currentUser === "anonymous") {
      window.dispatchEvent(new CustomEvent("openLogin"));
      return;
    }
    callback(post.id, commentId);
  };

  // Kebab menu "Report" action for an individual comment.
  const handleReportCommentClick = (comment) => {
    if (!currentUser || currentUser === "anonymous") {
      window.dispatchEvent(new CustomEvent("openLogin"));
      setCommentMenuOpenId(null);
      return;
    }
    setReportCommentTarget(comment);
    setCommentMenuOpenId(null);
  };

  const connectLabel =
    connectionStatus === "accepted"
      ? `✓ ${t("post.connected")}`
      : connectionStatus === "pending"
        ? t("post.requested")
        : t("post.connect");

  // Build the top-level/reply comment tree. Top-level comments
  // (parent_comment_id null) are reversed for newest-first display; each
  // thread's replies stay in their natural chronological order
  // (post.comments is already sorted ascending in PostFeed's enrichPost).
  const allComments = post.comments || [];
  const topLevelComments = [...allComments]
    .filter((c) => !c.parent_comment_id)
    .reverse();
  const repliesFor = (parentId) =>
    allComments.filter((c) => c.parent_comment_id === parentId);

  // All photos on this post — image_urls, or the legacy single image_url.
  // A single photo goes through the same ImageGrid (shown at its
  // natural shape).
  const photos =
    post.image_urls && post.image_urls.length > 0
      ? post.image_urls
      : post.image_url
        ? [post.image_url]
        : null;

  // True when the post has anything to show in its body. Used below
  // to render a placeholder instead of a blank gap for empty posts.
  // A share always has a body (the embedded original, or its
  // "not available" box).
  const hasBody = !!(
    ownText ||
    photos ||
    post.video_url ||
    post.link ||
    isShare
  );

  return (
    <>
      {/* PhotoViewer — launched from ImageGrid taps. For a photo opened
          from a shared post's embed, likes / comments go to the ORIGINAL
          post (postId / postUsername overrides). */}
      {photoViewerData && (
        <PhotoViewer
          images={photoViewerData.images}
          startIndex={photoViewerData.startIndex}
          startFullscreen={!!photoViewerData.startFullscreen}
          postId={photoViewerData.postId ?? post.id}
          postUsername={photoViewerData.postUsername ?? post.username}
          currentUser={currentUser}
          onClose={closePhotoViewer}
        />
      )}

      {showReportModal && (
        <ReportPostModal
          post={post}
          onClose={() => setShowReportModal(false)}
          onReport={onReport}
        />
      )}

      {/* Reporting an individual comment — reuses the same generic
          ReportModal used by Video.jsx / Reels.jsx, pointed at
          contentType "comment". */}
      {reportCommentTarget && (
        <ReportModal
          contentType="comment"
          contentId={reportCommentTarget.id}
          contentTitle={reportCommentTarget.text?.slice(0, 80) || "Comment"}
          contentOwner={reportCommentTarget.username}
          onClose={() => setReportCommentTarget(null)}
        />
      )}

      <div className="pf-card" ref={cardRef}>
        {/* Hidden audio for the attached song — driven by the effect
            above (plays while the post is on screen). */}
        {post.song?.url && (
          <audio ref={songAudioRef} src={post.song.url} loop preload="none" />
        )}
        {/* ── Header ── */}
        <div className="pf-card-header">
          <Link
            to={`/user/${post.username}`}
            className="pf-avatar pf-avatar-green pf-avatar-link"
            title={t("post.viewProfile", { name: post.username })}
          >
            {initials}
          </Link>
          <div className="pf-card-meta">
            <p className="pf-card-author">
              <Link to={`/user/${post.username}`} className="pf-author-link">
                {post.username}
              </Link>
              {/* NEW: Facebook-style "shared a post" label. */}
              {isShare && (
                <span className="pf-card-feeling">
                  {" "}
                  {t("post.sharedAPost") === "post.sharedAPost"
                    ? "shared a post"
                    : t("post.sharedAPost")}
                </span>
              )}
              {post.feeling && (
                <span className="pf-card-feeling">
                  {" "}
                  — {t("post.feeling")} {post.feeling}
                </span>
              )}
              {/* Facebook-style "— at <place>" check-in, shown alongside
                  "— feeling X" in the author line. */}
              {post.location_name && (
                <span className="pf-card-feeling">
                  {" "}
                  — {t("post.at")} <b>{post.location_name}</b>
                </span>
              )}
            </p>
            {/* Facebook-style compact meta line — short relative time
                first (full date only on desktop), then the view count,
                then privacy. */}
            <p className="pf-card-time">
              <span title={fullDate}>{timeAgo(post.created_at, t)}</span>
              <span className="pf-time-full">&nbsp;·&nbsp;{fullDate}</span>
              &nbsp;·&nbsp;
              <span title={formatViews(viewCount, t)}>👁 {formatCount(viewCount)}</span>
              {/* Small 🎵 line. Shows 🔇 while the browser is blocking
                  sound; playback is driven by the hidden <audio> +
                  effect further up. */}
              {post.song && (
                <>
                  &nbsp;·&nbsp;
                  <span
                    className="pf-card-song"
                    title={
                      songBlocked
                        ? t("post.enableSound")
                        : `${post.song.title}${post.song.artist ? " · " + post.song.artist : ""}`
                    }
                  >
                    {songBlocked ? "🔇" : "🎵"} {post.song.title}
                    {post.song.artist ? ` · ${post.song.artist}` : ""}
                  </span>
                </>
              )}
              &nbsp;·&nbsp;{PRIVACY_ICON[post.privacy] || "🌐"}
              {post.updated_at && post.updated_at !== post.created_at && (
                <span> · {t("post.edited")}</span>
              )}
            </p>
          </div>

          {/* Connect button — hidden once the connection is accepted. */}
          {!isEditing &&
            post.username !== currentUser &&
            connectionStatus !== "accepted" && (
              <button
                className={`pf-connect-btn ${connectionStatus === "accepted" ? "pf-connect-btn--connected" : ""
                  } ${connectionStatus === "pending" ? "pf-connect-btn--pending" : ""}`}
                onClick={handleConnect}
                disabled={connectLoading}
              >
                {connectLabel}
              </button>
            )}

          {!isEditing && (
            <div className="pf-menu-wrap" ref={menuRef}>
              <button
                className="pf-icon-btn"
                onClick={() => setShowMenu((v) => !v)}
                aria-label={t("post.options")}
              >
                ⋯
              </button>
              {showMenu && (
                <div className="pf-dropdown">
                  {/* The Message action only shows once the connection
                      is accepted. MessagesPanel itself still allows
                      starting a fresh conversation as a message request
                      via its inbox search — this only gates the shortcut
                      on the post card. */}
                  {post.username !== currentUser &&
                    connectionStatus === "accepted" && (
                      <button
                        className="pf-dropdown-item"
                        onClick={() => {
                          window.dispatchEvent(
                            new CustomEvent("openMessages", {
                              detail: { username: post.username },
                            }),
                          );
                          setShowMenu(false);
                        }}
                      >
                        ✉️ {t("post.message", { name: post.username })}
                      </button>
                    )}
                  {post.username === currentUser && (
                    <button className="pf-dropdown-item" onClick={startEdit}>
                      ✏️ {t("post.edit")}
                    </button>
                  )}
                  {post.username === currentUser && (
                    <button
                      className="pf-dropdown-item pf-dropdown-danger"
                      onClick={() => {
                        onDelete(post.id);
                        setShowMenu(false);
                      }}
                    >
                      🗑️ {t("post.delete")}
                    </button>
                  )}
                  {post.username !== currentUser && (
                    <button
                      className="pf-dropdown-item pf-dropdown-danger"
                      onClick={handleReportClick}
                    >
                      🚩 {t("post.report")}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* ── Body / Edit mode ── */}
        {isEditing ? (
          <div className="pf-card-body">
            <div style={{ position: "relative" }}>
              <textarea
                className="pf-composer-input"
                value={editText}
                onChange={(e) => setEditText(e.target.value)}
                rows={3}
                placeholder={t("post.editPlaceholder")}
              />
              <div className="pf-attach-wrap" style={{ marginTop: "6px" }}>
                <button
                  type="button"
                  className="pf-attach-btn"
                  title={t("common.emoji")}
                  onClick={() => setShowEditEmoji((v) => !v)}
                >
                  🙂
                </button>
                {showEditEmoji && (
                  <EmojiPicker
                    onSelect={(emoji) => setEditText((t) => t + emoji)}
                    onClose={() => setShowEditEmoji(false)}
                  />
                )}
              </div>
            </div>

            {/* A share's own photos are never edited (the embedded
                original is shown instead). */}
            {!isShare && editImages.length > 0 && (
              <div className="pf-edit-images-grid">
                {editImages.map((url, idx) => (
                  <div className="pf-img-preview-wrap" key={idx}>
                    <img src={url} alt={`Image ${idx + 1}`} />
                    <button
                      className="pf-edit-image-remove"
                      onClick={() => removeEditImage(idx)}
                      aria-label={t("post.removeImage")}
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* Attached song shown read-only while editing — not
                re-pickable here. */}
            {post.song && (
              <p className="pf-feeling-badge" style={{ margin: "8px 0 0" }}>
                🎵 {post.song.title}
                {post.song.artist ? ` · ${post.song.artist}` : ""}
              </p>
            )}

            {/* Editable location — can be cleared during edit. */}
            {!isShare && editLocation && (
              <div
                style={{
                  marginTop: "8px",
                  display: "flex",
                  alignItems: "center",
                  gap: "6px",
                }}
              >
                <span className="pf-feeling-badge">📍 {t("post.at")} {editLocation}</span>
                <span
                  style={{ cursor: "pointer", color: "#b08585", fontSize: "12px" }}
                  onClick={() => setEditLocation("")}
                >
                  ✕ {t("common.remove")}
                </span>
              </div>
            )}

            <div style={{ marginTop: "10px" }}>
              <select
                className="pf-privacy-select"
                value={editPrivacy}
                onChange={(e) => setEditPrivacy(e.target.value)}
              >
                {PRIVACY_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.icon} {t("privacy." + o.value)}
                  </option>
                ))}
              </select>
            </div>

            <div className="pf-edit-actions">
              <button
                className="pf-edit-cancel-btn"
                onClick={cancelEdit}
                disabled={savingEdit}
              >
                {t("common.cancel")}
              </button>
              <button
                className="pf-post-btn"
                onClick={saveEdit}
                disabled={
                  savingEdit ||
                  (!isShare && !editText.trim() && editImages.length === 0)
                }
              >
                {savingEdit ? t("post.saving") : t("post.saveChanges")}
              </button>
            </div>
          </div>
        ) : (
          <div className="pf-card-body">

            {/* CHANGED: uses ownText, so the old auto-generated
                `Shared: "…"` caption is hidden on shares. */}
            {ownText && (
              <p className="pf-card-text">
                <ExpandableText text={ownText} maxChars={220} />
              </p>
            )}

            {/* NEW: a share renders the ORIGINAL post inside a bordered
                box instead of the share row's own media. Otherwise: photos
                — one OR many — render through ImageGrid; tapping a tile
                opens PhotoViewer at that photo (each photo there has its
                own ⋯ → Full screen option). */}
            {isShare ? (
              <SharedPostEmbed
                original={post.original}
                inView={mediaInView}
                onOpenPhotos={(images, startIndex, orig) =>
                  setPhotoViewerData({
                    images,
                    startIndex,
                    postId: orig.id,
                    postUsername: orig.username,
                  })
                }
                onEnded={() => advanceToNextFeedMedia(cardRef.current)}
              />
            ) : photos ? (
              <ImageGrid
                images={photos}
                onOpenViewer={(startIndex) =>
                  setPhotoViewerData({ images: photos, startIndex })
                }
              />
            ) : (
              // PostVideo receives `inView` (mediaInView) so it autoplays
              // the moment the post is on-screen and pauses the moment it
              // isn't. `onEnded` scrolls the feed to the next video /
              // post video once this one finishes.
              // `poster` shows an image while the video loads, if the
              // post has a thumbnail_url column (ignored when it doesn't).
              post.video_url && (
                <PostVideo
                  src={post.video_url}
                  poster={post.thumbnail_url}
                  inView={mediaInView}
                  onEnded={() => advanceToNextFeedMedia(cardRef.current)}
                />
              )
            )}

            {/* The share's own link is ignored — the original's link is
                shown inside the embed. */}
            {!isShare && post.link && (
              <a
                href={post.link.url}
                target="_blank"
                rel="noreferrer"
                className="pf-link-preview"
              >
                {post.link.image && (
                  <SafeImage src={post.link.image} alt="" className="pf-link-image" hideOnFail />
                )}
                <div className="pf-link-bar" />
                <div className="pf-link-body">
                  <p className="pf-link-domain">{post.link.domain}</p>
                  <p className="pf-link-title">{post.link.title}</p>
                  <p className="pf-link-desc">{post.link.desc}</p>
                </div>
              </a>
            )}

            {/* Placeholder for posts with no text, photo, video or
                link — avoids a blank gap between header and action bar.
                The ⋯ menu still lets the owner delete it / others report. */}
            {!hasBody && (
              <p className="pf-card-empty">
                ⚠️ This post's content is unavailable.
              </p>
            )}
          </div>
        )}

        {/* Facebook-style inline "Are you interested in this post?"
            card. A direct child of .pf-card (NOT inside .pf-card-body), so
            it sits between the post media and the action bar and picks up
            the card's --pf-card-pad side margin.
            PERF: the handlers are shared across all cards, so each call
            passes this post's author. */}
        {!isEditing && interestPrompt && (
          <InlineInterestPrompt
            onInterested={() => onInterested?.(post.username)}
            onNotInterested={() => onNotInterested?.(post.username)}
            onUndo={() => onInterestUndo?.(post.username)}
            onDismiss={onInterestDismiss}
          />
        )}

        {/* Like/comment counts live inside the action pills below
            (Facebook-style) and the view count is in the header. */}

        {/* ── Action bar ── */}
        {!isEditing && (
          <div className="pf-action-bar">
            {/* Like */}
            <div className="pf-action-wrap" ref={pickerRef}>
              <button
                className={`pf-action-btn ${post.myReaction ? "pf-action-active" : ""}`}
                style={myReact ? { color: myReact.color } : {}}
                onClick={() => {
                  if (!currentUser || currentUser === "anonymous") {
                    window.dispatchEvent(new CustomEvent("openLogin"));
                    return;
                  }
                  if (post.myReaction) onReaction(post.id, post.myReaction);
                  else {
                    onReaction(post.id, "like");
                  }
                }}
                onMouseEnter={() => {
                  if (currentUser && currentUser !== "anonymous")
                    setShowPicker(true);
                }}
              >
                <span className="pf-action-icon pf-icon-pop" key={likePopKey}>
                  {myReact ? myReact.emoji : "👍"}
                </span>
                <span className="pf-action-label">
                  {myReact ? t("react." + myReact.key) : t("post.like")}
                </span>
                {totalReactions > 0 && (
                  <span className="pf-action-count pf-count-pop" key={countPopKey}>
                    {formatCount(totalReactions)}
                  </span>
                )}
              </button>

              {/* A small particle burst radiating from the Like button
                  the instant a reaction lands. */}
              {burstKey !== null && (
                <span
                  className="pf-like-burst"
                  key={burstKey}
                  style={{ "--pf-burst-color": myReact?.color || "var(--zx-primary)" }}
                >
                  {Array.from({ length: 8 }).map((_, i) => (
                    <span key={i} />
                  ))}
                </span>
              )}

              {showPicker && (
                <div
                  className="pf-reaction-picker"
                  onMouseLeave={() => setShowPicker(false)}
                >
                  {REACTIONS.map((r) => (
                    <button
                      key={r.key}
                      className="pf-reaction-pick-btn"
                      title={t("react." + r.key)}
                      onClick={() => {
                        onReaction(post.id, r.key);
                        setShowPicker(false);
                      }}
                    >
                      {r.emoji}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Comment */}
            <button
              className="pf-action-btn"
              onClick={() => {
                // Opening the comments is allowed for guests; the input
                // itself is still disabled until they log in.
                setCommentBounceKey((k) => k + 1);
                onToggleComments(post.id);
              }}
            >
              <span className="pf-action-icon pf-comment-bounce" key={commentBounceKey}>
                💬
              </span>
              <span className="pf-action-label">{t("post.comment")}</span>
              {totalComments > 0 && (
                <span className="pf-action-count">{formatCount(totalComments)}</span>
              )}
            </button>

            {/* Share — "Share to feed" on a share re-shares the ORIGINAL
                post (handled in PostFeed's handleShare). */}
            <div className="pf-action-wrap" ref={shareRef}>
              <button className="pf-action-btn" onClick={handleShareClick}>
                <span className="pf-action-icon pf-share-icon">🔁</span>
                <span className="pf-action-label">{t("post.share")}</span>
              </button>
              {showShareMenu && (
                <div className="pf-dropdown pf-dropdown-up">
                  {/* Quick share — no text, like Facebook's "Share now". */}
                  <button
                    className="pf-dropdown-item"
                    onClick={() => {
                      onShare(post.id);
                      setShowShareMenu(false);
                    }}
                  >
                    ⚡ Share now
                  </button>
                  {/* Opens the dialog where the user can add their own text. */}
                  <button
                    className="pf-dropdown-item"
                    onClick={() => {
                      setShowShareMenu(false);
                      setShareDialogOpen(true);
                    }}
                  >
                    ✍️ Share to feed…
                  </button>
                  <button className="pf-dropdown-item" onClick={handleCopyLink}>
                    {copied ? `✅ ${t("post.copied")}` : `🔗 ${t("post.copyLink")}`}
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* ── Comments ── */}
        {!isEditing && post.showComments && (
          <div className="pf-comments-section">
            {commentShareToast && (
              <div className="pf-comment-toast">🔗 {t("comment.linkCopied")}</div>
            )}
            {commentSavedToast && (
              <div className="pf-comment-toast">🔖 {t("comment.saved")}</div>
            )}

            {topLevelComments.length === 0 ? (
              <p className="pf-comment-empty">{t("comment.none")}</p>
            ) : (
              topLevelComments.map((c) => (
                <div className="pf-comment-thread" key={c.id}>
                  <PostCommentRow
                    comment={c}
                    currentUser={currentUser}
                    isReply={false}
                    isTranslated={translatedCommentIds.has(c.id)}
                    isMenuOpen={commentMenuOpenId === c.id}
                    onToggleMenu={() =>
                      setCommentMenuOpenId((v) => (v === c.id ? null : c.id))
                    }
                    onLike={() => handleCommentReactionClick(c.id, onLikeComment)}
                    onDislike={() =>
                      handleCommentReactionClick(c.id, onDislikeComment)
                    }
                    onSave={() => handleSaveCommentClick(c)}
                    onShare={() => handleShareComment(c)}
                    onReport={() => handleReportCommentClick(c)}
                    onToggleTranslate={() => toggleTranslate(c.id)}
                    onReplyClick={() => {
                      setReplyingToId((v) => (v === c.id ? null : c.id));
                      setShowReplyEmoji(false);
                    }}
                  />

                  {replyingToId === c.id && (
                    <div className="pf-reply-input-row">
                      <div className="pf-avatar pf-avatar-sm">
                        {(currentUser || "?").slice(0, 2).toUpperCase()}
                      </div>
                      <input
                        className="pf-comment-input"
                        placeholder={t("comment.replyPlaceholder", { name: c.username })}
                        value={replyText}
                        onChange={(e) => setReplyText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !e.shiftKey) {
                            e.preventDefault();
                            handleReplySubmit(c.id);
                          }
                        }}
                        autoFocus
                      />
                      <div className="pf-attach-wrap">
                        <button
                          type="button"
                          className="pf-attach-btn"
                          title={t("common.emoji")}
                          data-cmp-trigger
                          onClick={() => setShowReplyEmoji((v) => !v)}
                        >
                          🙂
                        </button>
                        {showReplyEmoji && (
                          <CommentMediaPicker
                            anchor="right"
                            onEmojiSelect={(emoji) => setReplyText((t) => t + emoji)}
                            onMediaSelect={({ url, type }) => {
                              setShowReplyEmoji(false);
                              sendReplyMedia(c.id, url, type);
                            }}
                            onClose={() => setShowReplyEmoji(false)}
                          />
                        )}
                      </div>
                    </div>
                  )}

                  {repliesFor(c.id).map((r) => (
                    <PostCommentRow
                      key={r.id}
                      comment={r}
                      currentUser={currentUser}
                      isReply
                      isTranslated={translatedCommentIds.has(r.id)}
                      isMenuOpen={commentMenuOpenId === r.id}
                      onToggleMenu={() =>
                        setCommentMenuOpenId((v) => (v === r.id ? null : r.id))
                      }
                      onLike={() => handleCommentReactionClick(r.id, onLikeComment)}
                      onDislike={() =>
                        handleCommentReactionClick(r.id, onDislikeComment)
                      }
                      onSave={() => handleSaveCommentClick(r)}
                      onShare={() => handleShareComment(r)}
                      onReport={() => handleReportCommentClick(r)}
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

            <div className="pf-comment-input-row">
              <div className="pf-avatar pf-avatar-sm">
                {currentUser.slice(0, 2).toUpperCase()}
              </div>
              <input
                className="pf-comment-input"
                placeholder={
                  !currentUser || currentUser === "anonymous"
                    ? t("comment.loginPlaceholder")
                    : t("comment.placeholder")
                }
                value={commentText}
                onChange={(e) => setCommentText(e.target.value)}
                onKeyDown={handleCommentSubmit}
                disabled={!currentUser || currentUser === "anonymous"}
                style={
                  !currentUser || currentUser === "anonymous"
                    ? { opacity: 0.5, cursor: "not-allowed" }
                    : {}
                }
              />
              <div className="pf-attach-wrap">
                <button
                  type="button"
                  className="pf-attach-btn"
                  title={t("common.emoji")}
                  data-cmp-trigger
                  disabled={!currentUser || currentUser === "anonymous"}
                  onClick={() => setShowCommentEmoji((v) => !v)}
                >
                  🙂
                </button>
                {showCommentEmoji && (
                  <CommentMediaPicker
                    anchor="right"
                    onEmojiSelect={(emoji) => setCommentText((t) => t + emoji)}
                    onMediaSelect={({ url, type }) => {
                      setShowCommentEmoji(false);
                      sendCommentMedia(url, type);
                    }}
                    onClose={() => setShowCommentEmoji(false)}
                  />
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* NEW: "Share to feed…" dialog — add your own text before sharing.
          Rendered through a portal so the card's layout can't clip it. */}
      {shareDialogOpen &&
        createPortal(
          <div
            className="pf-modal-overlay open"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget && !sharing)
                setShareDialogOpen(false);
            }}
          >
            <div className="pf-modal-panel" role="dialog" aria-modal="true">
              <div className="pf-modal-header">
                <span className="pf-modal-title">Share post</span>
                <button
                  type="button"
                  className="pf-modal-close"
                  onClick={() => setShareDialogOpen(false)}
                  disabled={sharing}
                  aria-label="Close"
                >
                  ✕
                </button>
              </div>

              <div className="pf-share-dialog">
                <div className="pf-share-dialog-user">
                  <span className="pf-avatar pf-avatar-sm">
                    {(currentUser || "?").slice(0, 2).toUpperCase()}
                  </span>
                  <b>{currentUser}</b>
                </div>

                <textarea
                  className="pf-share-dialog-input"
                  placeholder="Say something about this…"
                  value={shareCaption}
                  onChange={(e) => setShareCaption(e.target.value)}
                  rows={3}
                  autoFocus
                />

                {/* Compact preview of what is being shared (the ORIGINAL
                    if this post is itself a share). */}
                {(() => {
                  const src = isShare ? post.original : post;
                  if (!src) return null;
                  const img = src.image_urls?.[0] || src.image_url;
                  return (
                    <div className="pf-share-dialog-preview">
                      {img && <SafeImage src={img} alt="" hideOnFail />}
                      <div>
                        <b>{src.username}</b>
                        {src.text && <p>{src.text.slice(0, 140)}</p>}
                      </div>
                    </div>
                  );
                })()}

                <button
                  type="button"
                  className="pf-post-btn"
                  onClick={submitShare}
                  disabled={sharing}
                >
                  {sharing ? "Sharing…" : "Share"}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
};

// PERF: memoised, so a change elsewhere in the feed (another post's
// reaction, a view-count tick, a new "N new" pill) no longer re-renders
// every post card. PostFeed passes stable callbacks for this to work.
export default React.memo(PostCard);