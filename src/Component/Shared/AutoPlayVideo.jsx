import React, { useRef, useState, useEffect } from "react";

// ─────────────────────────────────────────────────────────────────────
// AutoPlayVideo — shared, "buffer-hiding" preview video for feed cards
// (VideoFeedCard, ReelsStrip). Save as:
//   src/Component/Shared/AutoPlayVideo.jsx
//
// What it does:
//   1. ONE element, kept mounted. The parent flips `active`, and we call
//      play()/pause() on the same element.
//   2. HIDES THE WAIT. If a poster/thumbnail is given, the video stays
//      invisible until the browser reports it is actually playing, then
//      cross-fades in over the thumbnail the parent renders underneath.
//
// CHANGED (buffering fix) — the old version attached the source with
// preload="auto" as soon as a card was within 400px, and never let go.
// In a feed with many video cards and a reels strip, that meant a dozen
// full video downloads fighting each other (and the clip actually
// playing), plus every clip scrolled past stayed loaded in memory and
// kept a hardware decoder busy. Now:
//
//   • Only the ACTIVE (playing) clip uses preload="auto".
//   • Clips that are merely near the screen load just metadata + the
//     first frame (preloadMode, default "metadata"), so they are ready
//     to start quickly without hogging bandwidth.
//   • Clips that are far away load nothing, and clips that scroll far
//     away are RELEASED (src removed, load() called), which frees the
//     network connection, memory and decoder. Phones only have a few
//     hardware decoders, so this matters a lot for smooth playback.
//
// Pass preloadMode="auto" only for a clip you KNOW plays next.
//
// Always muted (browsers block unmuted autoplay). Parent should render
// this inside a position:relative wrapper; it fills it absolutely and
// ignores pointer events so taps still hit the card underneath.
//
// Auto-advance: optional `onEnded` prop. When provided the clip does NOT
// loop; when it ends, `onEnded()` is called:
//   - return true  -> the parent handled it (e.g. scrolled to the next item)
//   - return false -> nothing to advance to, so the clip replays.
// Without `onEnded` the clip loops, as before.
// ─────────────────────────────────────────────────────────────────────

// How far outside the screen a clip may be and still count as "near".
// The same margin is used to attach AND to release, so a clip is only
// released once it is well out of sight.
const NEAR_MARGIN = "600px";

const AutoPlayVideo = ({
  src,
  poster,
  active,
  // What non-playing, near-screen clips fetch. "metadata" (default) is
  // the header + first frame only. Use "auto" for a clip that plays next.
  preloadMode = "metadata",
  onEnded,
  className = "",
  style,
}) => {
  const videoRef = useRef(null);
  const [near, setNear] = useState(false);
  const [playing, setPlaying] = useState(false);

  // Track "near the screen" continuously (not one-shot), so far-away
  // clips can be released again.
  useEffect(() => {
    const node = videoRef.current;
    if (!node) return;
    if (typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => setNear(entry.isIntersecting),
      { rootMargin: NEAR_MARGIN },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  // Release the network connection / memory / decoder of a clip that has
  // scrolled far away. React has already removed the src attribute
  // (src={near ? src : undefined}); load() is what actually tells the
  // browser to drop the old resource.
  useEffect(() => {
    const v = videoRef.current;
    if (!v || near || active) return;
    if (v.networkState !== 0 /* NETWORK_EMPTY */) {
      try {
        v.removeAttribute("src");
        v.load();
      } catch (_) {}
    }
    setPlaying(false);
  }, [near, active]);

  // Play / pause the SAME element as `active` changes. Only rewinds if
  // it was actually playing — an idle still-frame thumbnail (src with a
  // #t=0.5 fragment) must keep its chosen frame instead of being reset.
  const wasActiveRef = useRef(false);
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !near) return;
    if (active) {
      wasActiveRef.current = true;
      v.muted = true;
      const p = v.play();
      if (p && p.catch) p.catch(() => {});
    } else {
      if (wasActiveRef.current) {
        wasActiveRef.current = false;
        try {
          v.pause();
          v.currentTime = 0;
        } catch (_) {}
      }
      setPlaying(false);
    }
  }, [active, near]);

  // The clip reached its end (only fires when `loop` is off, i.e. when
  // an `onEnded` handler was supplied).
  const handleEnded = () => {
    const handled = onEnded ? onEnded() : false;
    if (handled === false) {
      const v = videoRef.current;
      if (!v) return;
      try {
        v.currentTime = 0;
        const p = v.play();
        if (p && p.catch) p.catch(() => {});
      } catch (_) {}
    }
  };

  const saveData =
    typeof navigator !== "undefined" && navigator.connection?.saveData;

  // Only the clip that is actually playing gets the full-buffer setting.
  const preload = !near
    ? "none"
    : active && !saveData
      ? "auto"
      : saveData
        ? "metadata"
        : preloadMode;

  const visible = !poster || (active && playing);

  return (
    <video
      ref={videoRef}
      src={near ? src : undefined}
      muted
      loop={!onEnded}
      playsInline
      preload={preload}
      className={className}
      aria-hidden="true"
      onPlaying={() => setPlaying(true)}
      onEnded={onEnded ? handleEnded : undefined}
      style={{
        position: "absolute",
        inset: 0,
        width: "100%",
        height: "100%",
        objectFit: "cover",
        opacity: visible ? 1 : 0,
        transition: "opacity 0.2s",
        pointerEvents: "none",
        ...style,
      }}
    />
  );
};

export default AutoPlayVideo;