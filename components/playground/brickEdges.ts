import { Vector2, Vector3 } from "three";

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
    near: { value: 0.1 },
    far: { value: 100 },
    /** World up and the key light's direction, in view space. */
    upView: { value: new Vector3(0, 1, 0) },
    keyView: { value: new Vector3(0, 1, 0) },
    highlight: { value: 0.2 },
    seam: { value: 0.6 },
    concave: { value: 0.2 },
    /** Depth step, as a share of the distance, from which two parts count as separate. */
    depthStep: { value: 0.004 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
  `,
  fragmentShader: /* glsl */ `
    #include <packing>
    uniform sampler2D tDiffuse; uniform sampler2D tNormal; uniform sampler2D tDepth;
    uniform vec2 resolution; uniform float radius; uniform float near; uniform float far;
    uniform vec3 upView; uniform vec3 keyView;
    uniform float highlight; uniform float seam; uniform float concave; uniform float depthStep;
    varying vec2 vUv;

    float viewDistance(vec2 uv) { return -perspectiveDepthToViewZ(texture2D(tDepth, uv).x, near, far); }

    void main() {
      vec4 colour = texture2D(tDiffuse, vUv);
      vec4 here = texture2D(tNormal, vUv);
      if (here.a < 0.5) { gl_FragColor = colour; return; } // the page, not the model
      vec3 n0 = normalize(here.xyz * 2.0 - 1.0);
      float z0 = viewDistance(vUv);
      float convexSum = 0.0, concaveSum = 0.0, seamSum = 0.0;
      vec3 neighbours = vec3(0.0);
      for (int i = 0; i < 8; i++) {
        float a = float(i) * 0.78539816;
        vec2 dir = vec2(cos(a), sin(a));
        for (int s = 1; s <= 2; s++) {
          vec2 uv = vUv + dir * radius * float(s) * 0.5 / resolution;
          vec4 there = texture2D(tNormal, uv);
          if (there.a < 0.5) continue;
          float dz = (viewDistance(uv) - z0) / z0;
          if (dz > depthStep) { seamSum += 1.0; continue; } // a part behind: the gap between bricks
          if (dz < -depthStep) continue;                    // a part in front: its own edge handles it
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