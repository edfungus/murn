/** Shared GLSL chunks. Concatenated into the engine shaders. */

/** Ashima/Gustavson 2D simplex noise — the standard WebGL implementation. */
export const NOISE = `
vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec2 mod289(vec2 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec3 permute(vec3 x) { return mod289(((x * 34.0) + 1.0) * x); }

float snoise(vec2 v) {
  const vec4 C = vec4(0.211324865405187, 0.366025403784439,
                     -0.577350269189626, 0.024390243902439);
  vec2 i  = floor(v + dot(v, C.yy));
  vec2 x0 = v - i + dot(i, C.xx);
  vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  vec4 x12 = x0.xyxy + C.xxzz;
  x12.xy -= i1;
  i = mod289(i);
  vec3 p = permute(permute(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));
  vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.0);
  m = m * m; m = m * m;
  vec3 x = 2.0 * fract(p * C.www) - 1.0;
  vec3 h = abs(x) - 0.5;
  vec3 ox = floor(x + 0.5);
  vec3 a0 = x - ox;
  m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);
  vec3 g;
  g.x  = a0.x  * x0.x  + h.x  * x0.y;
  g.yz = a0.yz * x12.xz + h.yz * x12.yw;
  return 130.0 * dot(m, g);
}

float fbm(vec2 p, int octaves, float lacunarity, float gain) {
  float sum = 0.0, amp = 1.0, norm = 0.0;
  for (int i = 0; i < 8; i++) {
    if (i >= octaves) break;
    sum += amp * snoise(p);
    norm += amp;
    amp *= gain;
    p *= lacunarity;
  }
  return sum / norm;
}

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
`;

/**
 * Palette lookup + the grain/vignette finish that every engine shares.
 * The finish is part of the house style — see palette.ts.
 */
export const PALETTE = `
uniform vec3 uPalette[5];

vec3 paletteAt(float t) {
  t = clamp(t, 0.0, 1.0) * 4.0;
  int i = int(floor(t));
  float f = fract(t);
  // Smoothstep between stops keeps bands from showing as hard edges.
  f = f * f * (3.0 - 2.0 * f);
  if (i >= 4) return uPalette[4];
  return mix(uPalette[i], uPalette[i + 1], f);
}

// Film grain, applied last. Ties the engines together and stops flat areas banding.
vec3 finish(vec3 col, vec2 uv, float seed, float amount) {
  float g = hash21(uv * 1024.0 + seed) - 0.5;
  col += g * amount;
  float d = length(uv - 0.5) * 2.0;
  col *= 1.0 - smoothstep(0.55, 1.25, d) * 0.35; // gentle vignette toward the rim
  return clamp(col, 0.0, 1.0);
}
`;

export const HEADER = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;
`;
