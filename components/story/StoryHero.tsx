"use client";

import Image from "next/image";
import { Component, useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { images } from "@/content/images";
import { IDEAS_URL } from "@/content/site";
import { ButtonLink } from "@/components/ui/ButtonLink";
import { useDisclaimer } from "@/components/layout/DisclaimerProvider";
import { HeroParticles } from "./HeroParticles";
import { HeroVideo } from "./HeroVideo";
import styles from "./StoryHero.module.scss";

/**
 * The animation (a video of the live model, see HeroVideo) is an enhancement on every screen: reduced motion,
 * Data Saver and browsers without WebGL keep the still render only.
 */
function wantsAnimation(): boolean {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return false;
  if ((navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) return false;
  try {
    const gl = document.createElement("canvas").getContext("webgl2") ?? document.createElement("canvas").getContext("webgl");
    // Hand the probe's context straight back: browsers allow only a few at a time.
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    return Boolean(gl);
  } catch {
    return false;
  }
}

let animated: boolean | undefined;
/** Asked once per page load. */
const getAnimated = () => (animated ??= wantsAnimation());
const subscribeNever = () => () => {};

const HERO_ALT = "Zmago the Dragon, LEGO model, three-quarter view";

export function StoryHero() {
  // The dragon arrives once the visitor has passed the disclaimer gate; its video loads behind the gate.
  const { entered } = useDisclaimer();
  const sectionRef = useRef<HTMLElement>(null);
  // null: not known yet (server render).
  const animate = useSyncExternalStore<boolean | null>(subscribeNever, getAnimated, () => null);
  // ready: the video is showing; delayed: it could not start in time, the still render stands in; failed: still render only.
  const [ready, setReady] = useState(false);
  const [delayed, setDelayed] = useState(false);
  const [failed, setFailed] = useState(false);
  const [visible, setVisible] = useState(true);
  const onReady = useCallback(() => setReady(true), []);
  const onDelay = useCallback(() => setDelayed(true), []);
  const onFail = useCallback(() => setFailed(true), []);
  const live = animate === true && !failed;

  // Off screen the video is paused.
  useEffect(() => {
    const section = sectionRef.current;
    if (!live || !section) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(section);
    return () => observer.disconnect();
  }, [live]);

  const showStill = entered && animate !== null && (!live || delayed);
  // Under the video, once it shows, the render holds its final frame and fades away. If the video fails, the render
  // takes over with its own approach.
  const dragonClass = [styles["story-hero__dragon"], ready && live && styles["story-hero__dragon--settled"], ready && live && styles["story-hero__dragon--hidden"]]
    .filter(Boolean)
    .join(" ");

  return (
    <section ref={sectionRef} className={styles["story-hero"]}>
      <HeroParticles />
      {showStill && (
        <Image
          src={images.hero.src}
          width={images.hero.width}
          height={images.hero.height}
          alt={HERO_ALT}
          className={dragonClass}
          sizes="(max-width: 699px) 100vw, (max-width: 1023px) 70vw, (max-width: 1272px) 68vw, 865px"
          loading="eager"
          fetchPriority="high"
        />
      )}
      {live && (
        <div className={styles["story-hero__live"]} {...(showStill ? { "aria-hidden": true } : { role: "img", "aria-label": HERO_ALT })}>
          <LiveBoundary onError={onFail}>
            <HeroVideo active={entered && visible} onReady={onReady} onDelay={onDelay} onFail={onFail} />
          </LiveBoundary>
        </div>
      )}
      <div className={styles["story-hero__shade"]} aria-hidden="true" />
      {(showStill || ready) && <div className={styles["story-hero__glow"]} aria-hidden="true" />}
      <div className={styles["story-hero__content"]}>
        <div className={styles["story-hero__kicker"]}>
          <span className={styles["story-hero__kicker-line"]} aria-hidden="true" />
          <span className={styles["story-hero__kicker-text"]}>LEGO Ideas submission</span>
        </div>
        <h1 className={styles["story-hero__title"]}>
          Zmago
          <br />
          <span className={styles["story-hero__title-muted"]}>the Dragon</span>
        </h1>
        <p className={styles["story-hero__lead"]}>A LEGO creation brought to life.</p>
        <div className={styles["story-hero__actions"]}>
          <ButtonLink href={IDEAS_URL} external>
            Support on LEGO Ideas
          </ButtonLink>
          <ButtonLink href="/playground" variant="secondary">
            Handle the model
          </ButtonLink>
        </div>
      </div>
    </section>
  );
}

/** If the animation fails unexpectedly, drop it quietly: the still render takes its place. */
class LiveBoundary extends Component<{ children: ReactNode; onError: () => void }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch() {
    this.props.onError();
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}
