import { Matrix4, Vector2, Vector3 } from "three";

/**
 * Brick edges, drawn over the finished picture: real LEGO edges are slightly rounded, so they catch a thin line of
 * light, and a fine dark gap shows where two parts meet. The model's edges are perfectly sharp; this pass finds them
 * from the scene's normals and depth and adds both. For ShaderPass.
 */
export const BrickEdgesShader = {
  name: "BrickEdges",
  uniforms: {
    tDiffuse: { value: null },
    tNormal: { value: null },
    tDepth: { value: null },
    resolution: { value: new Vector2() },
    /** Width of the sampled ring, device pixels. */
    radius: { value: 2 },
    /** The camera's inverse projection: from screen and depth back to view space. */
    unproject: { value: new Matrix4() },
    /** World up and the key light's direction, in view space. */
    upView: { value: new Vector3(0, 1, 0) },
    keyView: { value: new Vector3(0, 1, 0) },
    highlight: { value: 0.2 },
    seam: { value: 0.4 },
    concave: { value: 0.15 },
    /** How far off this pixel's own surface, as a share of the distance, a neighbour counts as a separate part. */
    partStep: { value: 0.004 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse; uniform sampler2D tNormal; uniform sampler2D tDepth;
    uniform vec2 resolution; uniform float radius; uniform mat4 unproject;
    uniform vec3 upView; uniform vec3 keyView;
    uniform float highlight; uniform float seam; uniform float concave; uniform float partStep;
    varying vec2 vUv;

    vec3 viewPosition(vec2 uv, float depth) {
      vec4 p = unproject * vec4(vec3(uv, depth) * 2.0 - 1.0, 1.0);
      return p.xyz / p.w;
    }

    void main() {
      vec4 colour = texture2D(tDiffuse, vUv);
      vec4 here = texture2D(tNormal, vUv);
      if (here.a < 0.5) { gl_FragColor = colour; return; } // the page, not the model
      vec3 n0 = normalize(here.xyz * 2.0 - 1.0);
      float d0 = texture2D(tDepth, vUv).x;
      vec3 p0 = viewPosition(vUv, d0);
      float convexSum = 0.0, concaveSum = 0.0, seamSum = 0.0;
      vec3 neighbours = vec3(0.0);
      for (int i = 0; i < 8; i++) {
        float a = float(i) * 0.78539816;
        vec2 dir = vec2(cos(a), sin(a));
        for (int s = 1; s <= 2; s++) {
          vec2 offset = dir * radius * float(s) * 0.5 / resolution;
          vec2 uv = vUv + offset;
          vec4 there = texture2D(tNormal, uv);
          if (there.a < 0.5) continue;
          // Measured off the surface, not in plain depth: a face seen almost edge-on falls away fast
          // from the camera, yet is no gap (it would turn black).
          vec3 p1 = viewPosition(uv, texture2D(tDepth, uv).x);
          float off = dot(p1 - p0, n0) / -p0.z;
          if (off < -partStep) {
            // The bricks' normals are slightly bulged, so make sure: across a flat face the depth buffer is linear,
            // and the opposite neighbour tells where this one would be. Further back than that is a real gap.
            float flatDepth = 2.0 * d0 - texture2D(tDepth, vUv - offset).x;
            if ((viewPosition(uv, flatDepth).z - p1.z) / -p0.z > partStep) seamSum += 1.0;
            continue;
          }
          if (off > partStep) continue; // a part in front: its own edge handles it
          vec3 n1 = normalize(there.xyz * 2.0 - 1.0);
          float crease = clamp(1.0 - dot(n0, n1), 0.0, 1.0);
          if (crease < 0.05) continue;
          if (dot(n1 - n0, vec3(dir, 0.0)) > 0.0) { convexSum += crease; neighbours += n1; }
          else concaveSum += crease;
        }
      }
      convexSum = clamp(convexSum / 4.0, 0.0, 1.0);
      concaveSum = clamp(concaveSum / 4.0, 0.0, 1.0);
      seamSum = clamp(seamSum / 6.0, 0.0, 1.0);
      // The rounded edge faces halfway between its two sides: brighter where that meets the light.
      vec3 edgeNormal = normalize(n0 + (length(neighbours) > 0.0 ? normalize(neighbours) : n0));
      float lit = 0.35 + 0.4 * max(dot(edgeNormal, upView), 0.0) + 0.5 * max(dot(edgeNormal, keyView), 0.0);
      vec3 c = colour.rgb + vec3(highlight * convexSum * lit);
      c *= 1.0 - concave * concaveSum;
      c *= 1.0 - seam * seamSum;
      gl_FragColor = vec4(c, colour.a);
    }
  `,
};