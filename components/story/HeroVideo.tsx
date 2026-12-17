"use client";

import { useEffect, useRef } from "react";

/**
 * The hero's animation, played as video in two parts. The intro (once): the hero render itself, blue fire kindling
 * in the eyes, then blue flames over the whole body out of which the live model steps. The idle (looped): the
 * dragon breathing, looking from side to side and shifting its forearms over planted paws, the camera still (with no
 * floor in view, any camera move reads as the dragon floating) — a seamless 14 s loop. The intro ends on the idle's
 * frame at IDLE_ENTRY_SECONDS, so the idle, loaded and parked there meanwhile, takes over without a jump.
 * Video carries no transparency in Safari, so each file holds the picture twice, stacked: the colour on top
 * (already multiplied by its alpha) and the alpha below, as grey. A tiny WebGL shader puts the two back
 * together on a transparent canvas, so the hero's gradient, glow and particles show through as before.
 * Hardware-decoded video and one textured square per new video frame: far lighter than drawing the 3D model.
 * iOS (Safari, and Chrome there, which is Safari underneath) loads no more than a video's metadata until play() is
 * called, so nothing here may wait for "canplay" before calling it.
 */

type Variant = { intro: string; idle: string; type: string };

/** Where in the idle loop the intro leaves off (frame 150 at 60 fps). */
const IDLE_ENTRY_SECONDS = 2.5;

/** Per size, best first: AV1 (Chrome, Edge, Firefox, Android), HEVC (Safari), H.264 (anything else). */
const VARIANTS: Record<"small" | "large", Variant[]> = {
  small: [
    { intro: "/videos/hero-idle-intro-960.webm", idle: "/videos/hero-idle-loop-960.webm", type: 'video/webm; codecs="av01.0.08M.08"' },
    { intro: "/videos/hero-idle-intro-960-hevc.mp4", idle: "/videos/hero-idle-loop-960-hevc.mp4", type: 'video/mp4; codecs="hvc1.1.6.L123.90"' },
    { intro: "/videos/hero-idle-intro-960.mp4", idle: "/videos/hero-idle-loop-960.mp4", type: 'video/mp4; codecs="avc1.64002A"' },
  ],
  large: [
    { intro: "/videos/hero-idle-intro-1440.webm", idle: "/videos/hero-idle-loop-1440.webm", type: 'video/webm; codecs="av01.0.13M.08"' },
    { intro: "/videos/hero-idle-intro-1440-hevc.mp4", idle: "/videos/hero-idle-loop-1440-hevc.mp4", type: 'video/mp4; codecs="hvc1.1.6.L153.90"' },
    { intro: "/videos/hero-idle-intro-1440.mp4", idle: "/videos/hero-idle-loop-1440.mp4", type: 'video/mp4; codecs="avc1.640033"' },
  ],
};

/**
 * Device pixels the dragon's box spans from which the 1440 px file is worth its extra ~2.6 MB (high-density desktop
 * screens). Phones (up to ~1300 px across even at 3×) and tablets keep the 960 px one.
 */
const LARGE_FROM = 1400;

const VERTEX = `
attribute vec2 position;
varying vec2 uv;
void main() {
  uv = vec2(position.x * 0.5 + 0.5, 0.5 - position.y * 0.5);
  gl_Position = vec4(position, 0.0, 1.0);
}`;

// Top half: colour × alpha; bottom half: alpha. Output stays premultiplied, as the canvas expects.
const FRAGMENT = `
precision mediump float;
uniform sampler2D frame;
varying vec2 uv;
void main() {
  vec3 colour = texture2D(frame, vec2(uv.x, uv.y * 0.5)).rgb;
  float alpha = texture2D(frame, vec2(uv.x, 0.5 + uv.y * 0.5)).g;
  gl_FragColor = vec4(min(colour, vec3(alpha)), alpha);
}`;

/** iPhone and iPad, in any browser. */
const isIOS = () => CSS.supports("-webkit-touch-callout", "none");

/** The formats this browser says it plays, best first. iOS goes straight to its native HEVC, never to WebM. */
function playableVariants(boxWidth: number): Variant[] {
  const probe = document.createElement("video");
  const size = boxWidth * window.devicePixelRatio >= LARGE_FROM ? "large" : "small";
  const ios = isIOS();
  return VARIANTS[size].filter((variant) => !(ios && variant.type.startsWith("video/webm")) && probe.canPlayType(variant.type) !== "");
}

function compile(gl: WebGLRenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  return gl.getShaderParameter(shader, gl.COMPILE_STATUS) ? shader : null;
}

type HeroVideoProps = {
  /** The hero is on screen: play. Off screen the video is paused. */
  active: boolean;
  /** First frame drawn: the hero can cross-fade to it. */
  onReady: () => void;
  /** Cannot play here (no WebGL, no codec, load error): the still render stays. */
  onFail: () => void;
};

export function HeroVideo({ active, onReady, onFail }: HeroVideoProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const activeRef = useRef(active);
  const callbacks = useRef({ onReady, onFail });
  const playback = useRef<{ start: () => void; stop: () => void } | null>(null);
  useEffect(() => {
    callbacks.current = { onReady, onFail };
  }, [onReady, onFail]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const fail = (reason?: unknown) => {
      if (process.env.NODE_ENV !== "production") console.warn("HeroVideo: falling back to the still render", reason);
      callbacks.current.onFail();
    };

    const variants = playableVariants(canvas.clientWidth);
    const gl = canvas.getContext("webgl", { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: "low-power" });
    if (!variants.length || !gl) return fail(gl ? "no playable video format" : "no WebGL");

    // A remount (React's development double run) gets the same context back: it must still be alive.
    if (gl.isContextLost()) return fail("context lost");
    const vertex = compile(gl, gl.VERTEX_SHADER, VERTEX);
    const fragment = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT);
    const program = gl.createProgram();
    if (!vertex || !fragment || !program) return fail("shader");
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return fail("shader link");
    gl.useProgram(program);

    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const position = gl.getAttribLocation(program, "position");
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);

    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    const makeVideo = (loop: boolean) => {
      const element = document.createElement("video");
      element.muted = true;
      element.defaultMuted = true;
      element.loop = loop;
      element.playsInline = true;
      element.setAttribute("playsinline", "");
      element.preload = "auto";
      // In the page, though unseen: iOS may not keep decoding a video that belongs to no document.
      element.style.cssText = "position:absolute;width:1px;height:1px;opacity:0;pointer-events:none";
      canvas.after(element);
      return element;
    };
    const intro = makeVideo(false);
    const idle = makeVideo(true);
    // Drawn and played: the intro first, then the idle. At the hand-over the idle plays while the intro's last frame is
    // still shown, until the idle has a moving frame to draw.
    let shown = intro;
    let playing = intro;

    let disposed = false;
    let drawn = false;
    let variantIndex = 0;
    let frameRequest = 0;
    let lastTime = -1;
    // Checked once per display frame; the texture is uploaded only when the video has moved on to a new frame.
    const tick = () => {
      frameRequest = requestAnimationFrame(tick);
      if (shown !== playing && playing.readyState >= 2 && !playing.seeking && playing.currentTime > IDLE_ENTRY_SECONDS) {
        shown = playing;
        lastTime = -1;
      }
      if (disposed || shown.readyState < 2 || (drawn && shown.currentTime === lastTime)) return;
      lastTime = shown.currentTime;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, shown);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      // Revealed once the video is really moving: the first frames iOS hands over can still be empty.
      if (!drawn && shown.currentTime > 0) {
        drawn = true;
        callbacks.current.onReady();
      }
    };

    const play = () => {
      if (disposed || !activeRef.current || document.hidden) return;
      playing.play().catch((error: DOMException) => {
        // Autoplay refused (iOS Low Power Mode): the still render stays until the first touch or key, then it plays.
        // Anything else is either a pause() that came before playback began, or a load error, handled by onError.
        if (!disposed && error.name === "NotAllowedError") waitForGesture();
      });
    };
    const onGesture = () => {
      stopWaiting();
      play();
    };
    const waitForGesture = () => {
      document.addEventListener("click", onGesture);
      document.addEventListener("touchend", onGesture);
      document.addEventListener("keydown", onGesture);
    };
    const stopWaiting = () => {
      document.removeEventListener("click", onGesture);
      document.removeEventListener("touchend", onGesture);
      document.removeEventListener("keydown", onGesture);
    };
    playback.current = {
      start: () => {
        if (!frameRequest) frameRequest = requestAnimationFrame(tick);
        play();
      },
      stop: () => {
        cancelAnimationFrame(frameRequest);
        frameRequest = 0;
        playing.pause();
      },
    };

    const onMetadata = () => {
      // The drawing buffer at the video's own size (one half of it); CSS scales it to the dragon's box.
      canvas.width = intro.videoWidth;
      canvas.height = intro.videoHeight / 2;
      gl.viewport(0, 0, canvas.width, canvas.height);
    };
    const onVisibility = () => (document.hidden ? playing.pause() : play());
    // The idle loads once the intro is playing (the intro comes first), then waits at the intro's last moment.
    const loadIdle = () => {
      idle.src = variants[variantIndex].idle;
    };
    const parkIdle = () => {
      idle.currentTime = IDLE_ENTRY_SECONDS;
      // iOS fetches the rest only once played: a moment's play, then back to the parking spot.
      if (!isIOS()) return;
      idle.play().then(
        () => {
          if (disposed || playing === idle) return;
          idle.pause();
          idle.currentTime = IDLE_ENTRY_SECONDS;
        },
        () => {},
      );
    };
    const toIdle = () => {
      playing = idle;
      play();
    };
    const onError = (event: Event) => {
      // A format the browser claimed but cannot play: on to the next one, as long as nothing is shown yet.
      if (!drawn && event.target === intro && variantIndex + 1 < variants.length) {
        variantIndex += 1;
        intro.src = variants[variantIndex].intro;
        play();
      } else fail(intro.error ?? idle.error);
    };

    intro.addEventListener("loadedmetadata", onMetadata);
    intro.addEventListener("playing", loadIdle, { once: true });
    intro.addEventListener("ended", toIdle, { once: true });
    idle.addEventListener("loadedmetadata", parkIdle, { once: true });
    intro.addEventListener("error", onError);
    idle.addEventListener("error", onError);
    canvas.addEventListener("webglcontextlost", fail);
    document.addEventListener("visibilitychange", onVisibility);
    intro.src = variants[variantIndex].intro;
    if (activeRef.current) playback.current.start();

    return () => {
      disposed = true;
      playback.current?.stop();
      playback.current = null;
      stopWaiting();
      document.removeEventListener("visibilitychange", onVisibility);
      canvas.removeEventListener("webglcontextlost", fail);
      for (const element of [intro, idle]) {
        element.removeEventListener("error", onError);
        element.pause();
        element.removeAttribute("src");
        element.load();
        element.remove();
      }
    };
  }, []);

  // On screen it plays, off screen it pauses (the last frame stays on the canvas).
  useEffect(() => {
    activeRef.current = active;
    if (active) playback.current?.start();
    else playback.current?.stop();
  }, [active]);

  return <canvas ref={canvasRef} style={{ display: "block", width: "100%", height: "100%" }} aria-hidden="true" />;
}
