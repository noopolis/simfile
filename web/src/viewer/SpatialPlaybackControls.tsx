import { useEffect, useMemo, useRef, useState } from "react";

import { ActivityStrip, Icon, ReplayBar, SpeedMenu } from "../shell/index.js";
import { activityBuckets, bucketIndexAt, type ActivityItem } from "./activityModel.js";
import type { ViewerSpatialSample } from "./types.js";
import {
  publishPlaybackDiagnostics,
  recordPlaybackDiagnostics,
  type PlaybackDiagnosticsSnapshot,
  type PlaybackProbe,
} from "./playbackDiagnostics.js";
import {
  advanceLiveSpatialPlayback,
  createLiveSpatialPlaybackState,
  createSpatialPlaybackAnimationClock,
  createSpatialPlaybackState,
  reconcileLiveSpatialPlayback,
  reconcileSpatialPlaybackSamples,
  scrubSpatialPlayback,
  setSpatialPlaybackPlaying,
  spatialPlaybackSpeeds,
  stepSpatialPlaybackAnimationClock,
  type SpatialPlaybackAnimationClock,
  type SpatialPlaybackSpeed,
  type SpatialPlaybackState,
} from "./spatialPlayback.js";

interface SpatialPlaybackControlsProps {
  /** Recorded happenings on the world clock, drawn as the activity strip. */
  activity?: readonly ActivityItem[];
  live?: boolean;
  onTick: (tick: number) => void;
  runId: string;
  samples: readonly ViewerSpatialSample[];
  tickDurationMs: number;
}

const liveIdleDrainMs = 3_000;

const prefersReducedMotion = (): boolean =>
  typeof window !== "undefined"
  && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

export function SpatialPlaybackControls({
  activity,
  live = false,
  onTick,
  runId,
  samples,
  tickDurationMs,
}: SpatialPlaybackControlsProps) {
  const reducedMotion = useMemo(prefersReducedMotion, []);
  const [playback, setPlayback] = useState<SpatialPlaybackState>(
    () => createSpatialPlaybackState(samples),
  );
  const [speed, setSpeed] = useState<SpatialPlaybackSpeed>(1);
  const [manualReplay, setManualReplay] = useState(false);
  const [manualPlayRequested, setManualPlayRequested] = useState(false);
  const [liveDrain, setLiveDrain] = useState(false);
  const [diagnostics, setDiagnostics] =
    useState<PlaybackDiagnosticsSnapshot | null>(null);
  const initializedRun = useRef("");
  const frontierTick = samples.at(-1)?.tick ?? 0;
  const animation = useRef<number | null>(null);
  const animationClock = useRef<SpatialPlaybackAnimationClock>(
    createSpatialPlaybackAnimationClock(),
  );
  const playbackRef = useRef(playback);
  const probeRef = useRef<PlaybackProbe | null>(null);
  const samplesRef = useRef(samples);
  const followingLive = live && !manualReplay;

  useEffect(() => {
    playbackRef.current = playback;
  }, [playback]);

  useEffect(() => {
    samplesRef.current = samples;
    const runKey = `${runId}:${live ? "live" : "replay"}`;
    if (initializedRun.current !== runKey) {
      initializedRun.current = runKey;
      setManualReplay(false);
      setManualPlayRequested(!live && !reducedMotion);
      setLiveDrain(false);
      setPlayback(live
        ? createLiveSpatialPlaybackState(samples, tickDurationMs, reducedMotion)
        : createSpatialPlaybackState(samples, !reducedMotion));
      return;
    }
    setPlayback((current) => {
      if (followingLive) {
        return reconcileLiveSpatialPlayback(
          current,
          samples,
          tickDurationMs,
          reducedMotion,
        );
      }
      return reconcileSpatialPlaybackSamples(
        current,
        samples,
        manualPlayRequested && !reducedMotion,
      );
    });
  }, [
    followingLive,
    frontierTick,
    live,
    manualPlayRequested,
    reducedMotion,
    runId,
    samples,
    tickDurationMs,
  ]);

  useEffect(() => {
    if (!followingLive || samples.length < 2) {
      setLiveDrain(false);
      return;
    }
    setLiveDrain(false);
    const timer = window.setTimeout(() => {
      setLiveDrain(true);
      setPlayback((current) => current.playing
        ? current
        : { ...current, ended: false, playing: true });
    }, liveIdleDrainMs);
    return () => window.clearTimeout(timer);
  }, [followingLive, frontierTick, runId, samples.length]);

  useEffect(() => {
    onTick(playback.tick);
  }, [onTick, playback.tick]);

  useEffect(() => {
    if (animation.current !== null) cancelAnimationFrame(animation.current);
    animation.current = null;
    animationClock.current = createSpatialPlaybackAnimationClock();
    probeRef.current = null;
    setDiagnostics(null);
    if (!playback.playing || samples.length < 2) return;
    const step = (now: number) => {
      const current = playbackRef.current;
      const priorTimestampMs = animationClock.current.priorTimestampMs;
      let next: SpatialPlaybackState;
      let elapsedMs: number;
      if (followingLive) {
        elapsedMs = priorTimestampMs === null ? 0 : Math.max(0, now - priorTimestampMs);
        animationClock.current = Object.freeze({
          anchorTick: null,
          priorTimestampMs: now,
          startedAtMs: null,
        });
        next = advanceLiveSpatialPlayback(
          current,
          samplesRef.current,
          elapsedMs,
          tickDurationMs,
          liveDrain,
        );
      } else {
        const stepped = stepSpatialPlaybackAnimationClock(
          animationClock.current,
          current,
          samplesRef.current,
          now,
          tickDurationMs,
          speed,
        );
        animationClock.current = stepped.clock;
        elapsedMs = stepped.elapsedMs;
        next = stepped.playback;
      }
      playbackRef.current = next;
      setPlayback(next);
      const published = recordPlaybackDiagnostics(
        probeRef,
        current,
        next,
        now,
        elapsedMs,
        tickDurationMs,
        followingLive ? 1 : speed,
      );
      if (published) {
        setDiagnostics(published);
        publishPlaybackDiagnostics();
      }
      animation.current = requestAnimationFrame(step);
    };
    animation.current = requestAnimationFrame(step);
    return () => {
      if (animation.current !== null) cancelAnimationFrame(animation.current);
      animation.current = null;
      animationClock.current = createSpatialPlaybackAnimationClock();
      probeRef.current = null;
    };
  }, [followingLive, liveDrain, playback.playing, speed, tickDurationMs]);

  const buckets = useMemo(() => activity
    ? activityBuckets(activity, samples[0]?.tick ?? 0, samples.at(-1)?.tick ?? 0)
    : [], [activity, samples]);

  if (samples.length === 0) return null;

  const goLive = () => {
    setManualReplay(false);
    setManualPlayRequested(false);
    setLiveDrain(false);
    setPlayback(
      createLiveSpatialPlaybackState(samples, tickDurationMs, reducedMotion),
    );
  };
  const toggle = () => {
    const playing = !(playback.playing || live && manualPlayRequested)
      && !reducedMotion;
    setManualPlayRequested(playing);
    setPlayback((current) =>
      setSpatialPlaybackPlaying(current, samples, playing));
  };
  const elapsedSeconds = Math.max(
    0,
    (playback.tick - (samples[0]?.tick ?? 0)) * tickDurationMs / 1_000,
  );

  const lastFrame = Math.max(0, samples.length - 1);
  const playing = playback.playing || live && manualPlayRequested;
  const scrubTo = (frame: number) => {
    setManualReplay(live);
    setManualPlayRequested(false);
    setPlayback(scrubSpatialPlayback(samples, Math.max(0, Math.min(lastFrame, frame))));
  };
  const status = [
    `${elapsedSeconds.toFixed(1)}s`,
    followingLive ? liveDrain ? "live drain" : "buffered live" : "",
    diagnostics ? `${diagnostics.observedSpeed.toFixed(2)}x · ${diagnostics.callbackFps.toFixed(0)} fps · draw ${diagnostics.mapDrawP95Ms.toFixed(1)}ms p95` : "",
  ].filter(Boolean).join(" · ");

  return (
    <ReplayBar
      activity={buckets.length > 0 ? (
        <ActivityStrip
          buckets={buckets}
          cursorIndex={bucketIndexAt(buckets, playback.tick)}
          onSeek={(bucket) => scrubTo(Math.max(0, samples.findLastIndex((sample) => sample.tick <= bucket.toTick)))}
        />
      ) : undefined}
      current={`tick ${formatTick(playback.tick)}`}
      end={`tick ${formatTick(samples[lastFrame]?.tick ?? 0)}`}
      label="Spatial replay controls"
      scrubber={(
        <input
          aria-label="Spatial replay frame"
          max={lastFrame}
          min={0}
          onChange={(event) => scrubTo(Number(event.target.value))}
          step={1}
          type="range"
          value={playback.frame}
        />
      )}
      speed={(
        <>
          {live ? (
            <button
              aria-label="Follow buffered live frontier"
              aria-pressed={followingLive}
              className="quiet-button"
              disabled={followingLive}
              onClick={goLive}
              type="button"
            >
              <Icon name="live" />
              Live
            </button>
          ) : null}
          <SpeedMenu
            disabled={followingLive}
            onChange={(next) => setSpeed(toSpatialSpeed(next))}
            value={speed}
          />
        </>
      )}
      status={status}
      transport={{
        atEnd: playback.frame >= lastFrame && !followingLive,
        atStart: playback.frame <= 0,
        onJumpEnd: () => (live ? goLive() : scrubTo(lastFrame)),
        onJumpStart: () => scrubTo(0),
        onStepBack: () => scrubTo(playback.frame - 1),
        onStepForward: () => scrubTo(playback.frame + 1),
        onTogglePlay: toggle,
        playDisabled: reducedMotion || samples.length < 2 || followingLive,
        ...(reducedMotion ? { playTitle: "Playback disabled: prefers-reduced-motion is set" } : {}),
        playing,
      }}
    />
  );
}

const formatTick = (tick: number): string => Number.isInteger(tick) ? String(tick) : tick.toFixed(1);

const toSpatialSpeed = (speed: number): SpatialPlaybackSpeed =>
  spatialPlaybackSpeeds.find((option) => option === speed) ?? 1;
