import { useEffect, useRef, useState } from "react";
import { Play } from "lucide-react";

interface MobileVideoPlayerProps {
  src: string;
  poster?: string;
  autoPlay?: boolean;
  className?: string;
}

export function MobileVideoPlayer({
  src,
  poster,
  autoPlay = false,
  className = "",
}: MobileVideoPlayerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    setPlaying(false);
    const el = videoRef.current;
    if (!el) return;
    el.setAttribute("playsinline", "true");
    el.setAttribute("webkit-playsinline", "true");
    el.setAttribute("x5-playsinline", "true");
  }, [src]);

  function handleOverlayPlay() {
    const el = videoRef.current;
    if (!el) return;
    const p = el.play();
    if (p && typeof p.catch === "function") {
      p.catch(() => {});
    }
  }

  return (
    <div
      className={`relative mx-auto w-full max-w-[280px] overflow-hidden rounded-2xl border border-white/10 bg-black touch-manipulation sm:max-w-full ${className}`}
    >
      <video
        ref={videoRef}
        src={src}
        poster={poster}
        controls
        playsInline
        autoPlay={autoPlay}
        preload="metadata"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        className="aspect-[9/16] max-h-[65dvh] w-full bg-black object-contain touch-manipulation sm:max-h-[70vh]"
      />
      {!playing && (
        <button
          type="button"
          onClick={handleOverlayPlay}
          aria-label="Putar video"
          className="absolute top-1/2 left-1/2 flex h-14 w-14 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-white/30 bg-black/60 text-white shadow-lg backdrop-blur-sm transition hover:scale-105 hover:bg-black/75 active:scale-95"
        >
          <Play className="ml-0.5 h-6 w-6 fill-white" />
        </button>
      )}
    </div>
  );
}
