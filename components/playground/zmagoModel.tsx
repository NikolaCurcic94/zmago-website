"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useRef } from "react";
import { Mesh, MeshPhysicalMaterial, MeshStandardMaterial, PMREMGenerator, Vector3, type BufferGeometry, type Camera, type DirectionalLight, type Material, type Object3D, type Scene, type WebGLRenderer } from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { mergeByJoint } from "./mergeByJoint";
import {
  applyExportPoseFixes,
  rigFingers,
  rigHead,
  rigJaws,
  rigNeck,
  rigPaws,
  rigTail,
  rigWings,
} from "./jawRig";

/**
 * Blender's default cube, left at the root of the export. It is hidden from the
 * view only; the GLB itself is untouched. Remove it in Blender to drop this.
 */
const EXPORT_LEFTOVERS = ["Cube"];

/**
 * Glossy LEGO ABS, after the hero video: true brick colours under a thin clear coat that carries the crisp
 * reflections, applied in the viewer only (the GLB and Blender stay as they are). Keyed by the LEGO colour in the
 * material's name; `env` scales the reflected room (white needs more of it, or its shaded sides read as grey).
 */
const PLASTICS: readonly { match: RegExp; color: string; roughness: number; env: number }[] = [
  { match: /pearl gold/i, color: "#e0a24a", roughness: 0.35, env: 1 },
  { match: /dark blue/i, color: "#0a3463", roughness: 0.08, env: 1 },
  { match: /blue/i, color: "#2f60c2", roughness: 0.08, env: 1 },
  { match: /white/i, color: "#ffffff", roughness: 0.08, env: 1.87 },
  { match: /red/i, color: "#b10f0f", roughness: 0.24, env: 1 },
  { match: /yellow/i, color: "#f2c31c", roughness: 0.24, env: 1 },
];
/** Textured slope tops are grainy on real bricks: a little more matte. */
const SLOPE_ROUGHNESS = 0.14;
const COAT_ROUGHNESS = 0.04;
/** A little above ABS's own 1.54: live, at screen size, true-to-life reflections read as too faint. */
const REFLECTANCE_IOR = 1.7;
/**
 * The least a surface may face the viewer, as the cosine of the angle. The bricks' slightly bulged normals (see
 * mergeByJoint) turn away from a camera level with a face; the coat would then mirror the dark floor of the room
 * instead of showing the brick's colour, and the face would go black.
 */
const LEAST_FACING = 0.2;

/** Bends normals that turn away from the viewer back to LEAST_FACING. */
function keepFacing(material: MeshPhysicalMaterial): void {
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <normal_fragment_maps>",
      /* glsl */ `#include <normal_fragment_maps>
      {
        vec3 toViewer = normalize(vViewPosition);
        float facing = dot(normal, toViewer);
        if (facing < ${LEAST_FACING.toFixed(2)}) {
          vec3 across = normalize(normal - facing * toViewer);
          normal = ${LEAST_FACING.toFixed(2)} * toViewer + ${Math.sqrt(1 - LEAST_FACING ** 2).toFixed(4)} * across;
          nonPerturbedNormal = normal; // the clear coat's
        }
      }`,
    );
  };
}

function toPlastic(source: Material): Material {
  const plastic = PLASTICS.find(({ match }) => match.test(source.name));
  if (!plastic || !(source instanceof MeshStandardMaterial)) return source.clone();
  const material = new MeshPhysicalMaterial({
    name: source.name,
    color: plastic.color,
    roughness: plastic.roughness + (/slope/i.test(source.name) ? SLOPE_ROUGHNESS : 0),
    metalness: 0,
    clearcoat: 1,
    clearcoatRoughness: COAT_ROUGHNESS,
    envMapIntensity: plastic.env,
    ior: REFLECTANCE_IOR,
    side: source.side,
  });
  keepFacing(material);
  return material;
}

/**
 * The rigged Zmago: a clone of the loaded GLB scene (geometry shared) with its own plastic copies of the
 * materials — so the cached GLB stays pristine — and every joint pivot built on it. Bricks that always move
 * together are merged, to draw in far fewer calls. Dispose `materials` and `geometries` when the model is dropped.
 */
export function buildZmago(scene: Object3D) {
  const clone = scene.clone();
  for (const name of EXPORT_LEFTOVERS) clone.getObjectByName(name)?.removeFromParent();

  const copies = new Map<Material, Material>();
  const plasticFor = (source: Material): Material => {
    let copy = copies.get(source);
    if (!copy) copies.set(source, (copy = toPlastic(source)));
    return copy;
  };
  clone.traverse((object) => {
    if (object instanceof Mesh) {
      object.material = Array.isArray(object.material) ? object.material.map(plasticFor) : plasticFor(object.material);
    }
  });
  // Neck, head and jaws back in the pose their limits were measured on (see EXPORT_POSE_FIXES).
  applyExportPoseFixes(clone);
  // Mouth pivots: jnt_jaw (lower jaw) and jnt_upper_jaw (upper head), each on its own hinge,
  // then jnt_head on the neck ball joint, carrying both.
  const jaws = rigJaws(clone);
  const head = rigHead(clone, jaws);
  // jnt_neck_lower on the trunk → neck hinge, carrying both vertebrae and jnt_head.
  const neck = rigNeck(clone, head);
  // One jnt_paw_<n> per paw, on its wrist ball.
  const paws = rigPaws(clone);
  // One pivot per finger, on its clip, under its paw.
  const fingers = rigFingers(clone, paws);
  // jnt_tail_1 … jnt_tail_9, one per tail ball joint, each nested under the previous.
  const tail = rigTail(clone);
  // jnt_wing_left / jnt_wing_right on the shoulder balls, each carrying its front leg's paw pivot.
  const wings = rigWings(clone, paws);
  const geometries: BufferGeometry[] = mergeByJoint(clone);
  return { model: clone, materials: [...copies.values()], geometries, jaws, head, neck, paws, fingers, tail, wings };
}

export type ZmagoRig = ReturnType<typeof buildZmago>;

/** Direction the camera looks from on first load (head-side three-quarter, slightly above); the lighting is set up for it. */
export const HOME_DIRECTION = new Vector3(-0.9, 0.5, 1).normalize();

/** Where the key light shines from, seen from the home side (the direction matters, not the distance). */
const KEY_LIGHT = new Vector3(-6, 9, 7);
const UP = new Vector3(0, 1, 0);
/** How strongly the room lights the model, next to the key light. */
const ROOM_INTENSITY = 0.65;
/** Blur of the prefiltered room, radians: soft panels, no hard-edged reflections. */
const ROOM_BLUR = 0.04;

/** How far the lighting is turned about the vertical axis for this camera: it keeps its place relative to the viewer. */
function lightingTurn(camera: Camera): number {
  const { x, z } = camera.getWorldDirection(new Vector3());
  return Math.atan2(-x, -z) - Math.atan2(HOME_DIRECTION.x, HOME_DIRECTION.z);
}

/** The key light's direction for this camera, world space. */
export function keyLightFor(camera: Camera, target: Vector3): Vector3 {
  return target.copy(KEY_LIGHT).applyAxisAngle(UP, lightingTurn(camera));
}

/**
 * Light after the hero video's: one warm key from above, and a lit room (three's procedural RoomEnvironment, no download)
 * that fills the shadows and is what the glossy bricks reflect. The room is drawn and prefiltered once, on mount.
 * Key and room turn with the camera, so the dragon is lit as in the video from every side, and the reflections
 * glide over the bricks as it turns.
 */
export function ZmagoLighting() {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera);
  const invalidate = useThree((s) => s.invalidate);
  const key = useRef<DirectionalLight>(null);
  useEffect(() => {
    const putOut = lightRoom(gl, scene);
    invalidate();
    return putOut;
  }, [gl, scene, invalidate]);
  // Before ModelEffects draws the frame (its priority is 1).
  useFrame(() => {
    if (key.current) keyLightFor(camera, key.current.position);
    turnRoom(scene, camera);
  });
  return (
    <>
      <directionalLight ref={key} position={KEY_LIGHT.toArray()} intensity={1.5} color="#fffaf2" />
      {/* Straight from below: lifts the belly and wing undersides only, which the video never shows. */}
      <directionalLight position={[0, -1, 0]} intensity={1.1} color="#e6e9f5" />
    </>
  );
}

function turnRoom(scene: Scene, camera: Camera): void {
  scene.environmentRotation.y = lightingTurn(camera);
}

/** Lights the scene with the room; returns its undo. */
function lightRoom(gl: WebGLRenderer, scene: Scene): () => void {
  const prefilter = new PMREMGenerator(gl);
  const room = new RoomEnvironment();
  const target = prefilter.fromScene(room, ROOM_BLUR);
  room.dispose();
  prefilter.dispose();
  scene.environment = target.texture;
  scene.environmentIntensity = ROOM_INTENSITY;
  return () => {
    scene.environment = null;
    target.dispose();
  };
}
