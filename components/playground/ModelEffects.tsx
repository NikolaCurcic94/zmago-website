"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { N8AOPass } from "n8ao";
import { useEffect, useLayoutEffect, useRef } from "react";
import { Box3, Color, DepthTexture, DoubleSide, MeshNormalMaterial, NoBlending, PerspectiveCamera, Vector3, WebGLRenderTarget, type Camera, type Scene, type WebGLRenderer } from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { SMAAPass } from "three/examples/jsm/postprocessing/SMAAPass.js";
import { BrickEdgesShader } from "./brickEdges";
import { keyLightFor } from "./zmagoModel";

/** AO reach as a share of the model's bounding-box diagonal. */
const AO_RADIUS_FRACTION = 0.015;

/** Width of the brick-edge line, CSS pixels (never under EDGE_MIN device pixels, where it would break up). */
const EDGE_WIDTH = 0.85;
const EDGE_MIN = 1.2;

/**
 * Keeping the motion smooth. Once SLOW_FRAMES drawn frames have taken longer than SLOW_FRAME_MS on average, this
 * device cannot keep up, and the picture steps down for good: first drawn smaller (at the screen's own size,
 * MAX_REDUCED_RATIO at most), then, if that was not enough, without the brick edges. Never back and forth: that
 * would show as flicker. Faster devices always get everything.
 */
const SLOW_FRAME_MS = 24;
const SLOW_FRAMES = 30;
/** One hiccup (loading, a background task) counts for no more than this. */
const LONGEST_FRAME_MS = 60;
const MAX_REDUCED_RATIO = 1.5;

type Pipeline = { composer: EffectComposer; edges: ShaderPass; normals: WebGLRenderTarget; normalMaterial: MeshNormalMaterial };

/**
 * Finishes the picture: soft contact shadows where LEGO parts meet (screen-space ambient occlusion, N8AO), then the
 * brick edges (brickEdges.ts).
 *
 * Takes over the canvas render: N8AO draws the scene once itself (replacing R3F's default render), then works on that
 * image at half resolution. The edges need the scene's normals and depth: one more, very cheap draw of the model.
 * SMAA replaces the hardware antialiasing AO can't use, and OutputPass applies the renderer's tone mapping, exposure
 * and sRGB output. With frameloop="demand" all of this only runs while the camera or a joint moves; a still view
 * costs nothing.
 *
 * Mount it inside the model's Suspense: it is built after commit, when the model is in the scene, so the AO radius
 * can be sized from the model's own bounds.
 */
export function ModelEffects() {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera);
  const size = useThree((s) => s.size);
  const ratio = useThree((s) => s.viewport.dpr);
  const setDpr = useThree((s) => s.setDpr);
  const invalidate = useThree((s) => s.invalidate);
  const pipelineRef = useRef<Pipeline | null>(null);
  const pace = useRef({ probe: 0, total: 0, frames: 0, stepDown: false });

  useLayoutEffect(() => {
    const ao = new N8AOPass(scene, camera);
    ao.setQualityMode("Low"); // 16 AO samples, 4 denoise samples: stable, mobile-friendly
    ao.configuration.halfRes = true;
    // Scale-aware: a small share of the model's diagonal reaches into seams and under
    // overlapping plates without haloing whole wings.
    const diagonal = new Box3().setFromObject(scene).getSize(new Vector3()).length();
    ao.configuration.aoRadius = (diagonal || 1) * AO_RADIUS_FRACTION;
    ao.configuration.distanceFalloff = 1;
    ao.configuration.intensity = 1.5; // soft contact shadows: more turns hollows black at low angles
    ao.configuration.color = new Color("#0f1019"); // the stage's own deep ink, not pure black
    ao.configuration.gammaCorrection = false; // OutputPass does colour space once, at the end

    const normals = new WebGLRenderTarget(1, 1, { depthTexture: new DepthTexture(1, 1) });
    const normalMaterial = new MeshNormalMaterial({ blending: NoBlending, side: DoubleSide });
    const edges = new ShaderPass(BrickEdgesShader);
    edges.uniforms.tNormal.value = normals.texture;
    edges.uniforms.tDepth.value = normals.depthTexture;

    const composer = new EffectComposer(gl);
    composer.addPass(ao);
    composer.addPass(edges);
    composer.addPass(new SMAAPass());
    composer.addPass(new OutputPass());
    pipelineRef.current = { composer, edges, normals, normalMaterial };
    invalidate();

    const { current: timing } = pace;
    return () => {
      cancelAnimationFrame(timing.probe);
      timing.probe = 0;
      pipelineRef.current = null;
      for (const pass of composer.passes) pass.dispose();
      composer.dispose();
      normals.depthTexture?.dispose();
      normals.dispose();
      normalMaterial.dispose();
    };
  }, [gl, scene, camera, invalidate]);

  useEffect(() => {
    const pipeline = pipelineRef.current;
    if (!pipeline) return;
    resize(pipeline, size.width, size.height, ratio);
    invalidate();
  }, [ratio, size.width, size.height, invalidate]);

  // Priority 1: R3F skips its own render and lets the composer draw the frame.
  useFrame(() => {
    const pipeline = pipelineRef.current;
    if (!pipeline || !(camera instanceof PerspectiveCamera)) return gl.render(scene, camera);
    const { composer, edges } = pipeline;

    const timing = pace.current;
    if (timing.stepDown) {
      timing.stepDown = false;
      const reduced = Math.max(1, Math.min(MAX_REDUCED_RATIO, window.devicePixelRatio));
      if (ratio > reduced) {
        // Resizing clears the canvas: all of it within this frame, so nothing blank is ever shown.
        setDpr(reduced);
        resize(pipeline, size.width, size.height, reduced);
      } else edges.enabled = false;
    }
    // How long this frame takes: until the browser is ready for the next one. (Not the time between two drawn frames:
    // with frameloop="demand" that is mostly waiting for the next move of a slider.)
    if (!timing.probe) {
      const start = performance.now();
      timing.probe = requestAnimationFrame(() => {
        timing.probe = 0;
        timing.total += Math.min(LONGEST_FRAME_MS, performance.now() - start);
        if (++timing.frames < SLOW_FRAMES) return;
        timing.stepDown = timing.total / SLOW_FRAMES > SLOW_FRAME_MS;
        timing.total = timing.frames = 0;
      });
    }

    if (edges.enabled) {
      drawNormals(gl, scene, camera, pipeline);
      const { uniforms } = edges;
      uniforms.unproject.value.copy(camera.projectionMatrixInverse);
      uniforms.upView.value.set(0, 1, 0).transformDirection(camera.matrixWorldInverse);
      keyLightFor(camera, uniforms.keyView.value).transformDirection(camera.matrixWorldInverse);
    }
    composer.render();
  }, 1);

  return null;
}

function resize({ composer, edges, normals }: Pipeline, width: number, height: number, ratio: number): void {
  composer.setPixelRatio(ratio);
  composer.setSize(width, height);
  const w = Math.floor(width * ratio);
  const h = Math.floor(height * ratio);
  normals.setSize(w, h);
  edges.uniforms.resolution.value.set(w, h);
  edges.uniforms.radius.value = Math.max(EDGE_MIN, EDGE_WIDTH * ratio);
}

/** The scene's view-space normals (alpha 1 where there is model) and depth, for the edges. */
function drawNormals(gl: WebGLRenderer, scene: Scene, camera: Camera, { normals, normalMaterial }: Pipeline): void {
  const clearAlpha = gl.getClearAlpha();
  scene.overrideMaterial = normalMaterial;
  gl.setClearAlpha(0);
  gl.setRenderTarget(normals);
  gl.clear();
  gl.render(scene, camera);
  gl.setRenderTarget(null);
  gl.setClearAlpha(clearAlpha);
  scene.overrideMaterial = null;
}
