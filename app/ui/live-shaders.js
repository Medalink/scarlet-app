// GLSL ES 3.00 sources of the live Survey renderer (live.js). The look is the baked one of tools/terrain/relief.mjs
// (surveyTiles) evaluated per device pixel: the same lights, tones and colours, with contour and shore lines
// measured in screen pixels from the analytic slope of the height field instead of from a sheet's cells.

const HEAD = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
`;

const COMMON = `
uniform usampler2D uHeights;
uniform usampler2D uDepths;
uniform sampler2D uBlur;
uniform vec4 uView;
uniform vec2 uCanvas;
uniform vec2 uHeightScale;
uniform vec2 uTone;
uniform float uCell;
uniform float uYards;
uniform vec3 uBlurGrid;
uniform vec3 uLods;
uniform int uTop;
uniform float uFine;
uniform float uEmph;

const vec3 LAND = vec3(0.95, 0.98, 1.07);
const vec3 LINE = vec3(0.86, 0.89, 0.96);
const vec3 DEEP = vec3(0.022, 0.044, 0.066);
const vec3 SHALLOW = vec3(0.05, 0.135, 0.175);
const vec3 SHORE = vec3(0.34, 0.6, 0.68);

void weights(float t, out vec4 w, out vec4 d) {
  float t2 = t * t;
  float t3 = t2 * t;
  w = vec4(-t3 + 2.0 * t2 - t, 3.0 * t3 - 5.0 * t2 + 2.0, -3.0 * t3 + 4.0 * t2 + t, t3 - t2) * 0.5;
  d = vec4(-3.0 * t2 + 4.0 * t - 1.0, 9.0 * t2 - 10.0 * t, -9.0 * t2 + 8.0 * t + 1.0, 3.0 * t2 - 2.0 * t) * 0.5;
}

vec3 cubic(usampler2D s, vec2 t, int lod) {
  ivec2 top = textureSize(s, lod) - 1;
  vec2 f = floor(t);
  vec2 fr = t - f;
  ivec2 at = ivec2(f) - 1;
  vec4 wx, dx, wy, dy;
  weights(fr.x, wx, dx);
  weights(fr.y, wy, dy);
  vec4 a, b;
  for (int j = 0; j < 4; j++) {
    int y = clamp(at.y + j, 0, top.y);
    vec4 v = vec4(
      float(texelFetch(s, ivec2(clamp(at.x, 0, top.x), y), lod).r),
      float(texelFetch(s, ivec2(clamp(at.x + 1, 0, top.x), y), lod).r),
      float(texelFetch(s, ivec2(clamp(at.x + 2, 0, top.x), y), lod).r),
      float(texelFetch(s, ivec2(clamp(at.x + 3, 0, top.x), y), lod).r));
    a[j] = dot(wx, v);
    b[j] = dot(dx, v);
  }
  return vec3(dot(wy, a), dot(wy, b), dot(dy, a));
}

vec3 level(usampler2D s, vec2 cr, int l, int first, vec2 scale) {
  float k = exp2(float(l));
  vec3 v = cubic(s, (cr - (k - 1.0) * 0.5) / k, l - first);
  return vec3(scale.x + v.x * scale.y, v.yz * scale.y / (k * uCell));
}

vec3 sampleAt(usampler2D s, vec2 cr, float lod, int first, vec2 scale) {
  float l = floor(lod);
  float m = lod - l;
  vec3 v = level(s, cr, int(l), first, scale);
  if (m > 0.002) v = mix(v, level(s, cr, int(l) + 1, first, scale), m);
  return v;
}

vec3 terrain(vec2 cr, float lod) {
  return sampleAt(uHeights, cr, lod, 1, uHeightScale);
}

vec3 depthAt(vec2 cr, float lod) {
  vec3 v = sampleAt(uDepths, cr, lod, 0, vec2(-512.0, 1.0 / 64.0));
  return v;
}

vec2 blurAt(vec2 cr) {
  vec2 t = (cr + 0.5) / uBlurGrid.z - 0.5;
  ivec2 size = ivec2(uBlurGrid.xy);
  vec2 f = floor(t);
  vec2 fr = t - f;
  ivec2 i0 = clamp(ivec2(f), ivec2(0), size - 1);
  ivec2 i1 = clamp(ivec2(f) + 1, ivec2(0), size - 1);
  vec2 a = mix(texelFetch(uBlur, ivec2(i0.x, i0.y), 0).rg, texelFetch(uBlur, ivec2(i1.x, i0.y), 0).rg, fr.x);
  vec2 b = mix(texelFetch(uBlur, ivec2(i0.x, i1.y), 0).rg, texelFetch(uBlur, ivec2(i1.x, i1.y), 0).rg, fr.x);
  return mix(a, b, fr.y);
}

float shade(vec2 g, float az, float alt) {
  float a = radians(az);
  float e = radians(alt);
  vec2 n = -g * 3.0;
  return (n.x * sin(a) * cos(e) - n.y * cos(a) * cos(e) + sin(e)) / sqrt(dot(n, n) + 1.0);
}

float contourLine(float f, float slope, float interval, float width) {
  float grad = slope * uYards / interval + 1e-6;
  float q = f / interval;
  float d = abs(q - roundEven(q)) / grad;
  return clamp(width * 0.5 + 0.5 - d, 0.0, 1.0) * clamp(1.6 - grad * 1.3, 0.0, 1.0);
}

vec3 landTone(float h, vec2 g, vec3 calm, vec2 around, float cover) {
  float e = clamp((h - uTone.x) / (uTone.y - uTone.x), 0.0, 1.0);
  float ridge = clamp((h - around.x) / 14.0, -1.0, 1.0);
  float base = 0.62 * sin(radians(45.0)) + 0.38 * sin(radians(50.0));
  float light = 0.62 * shade(g, 315.0, 45.0) + 0.19 * shade(g, 15.0, 50.0) + 0.19 * shade(g, 255.0, 50.0) - base;
  float lum = 0.15 + 0.13 * pow(e, 0.8) + 0.5 * clamp(light, -0.34, 0.42) + 0.045 * ridge - 0.04 * clamp(length(g) * 1.2, 0.0, 1.0);
  lum += cover * (0.055 + 0.075 * clamp((h - around.y) / 22.0, -1.0, 1.0));
  lum = clamp(lum, 0.03, 0.75);
  float cs = length(calm.yz);
  float em = uEmph;
  float keep = 1.0 - 0.85 * cover;
  float keepMajor = 1.0 - 0.6 * cover;
  float casing = 1.4 + 1.4 * em;
  float aMinor = (0.2 + 0.16 * em) * keep;
  float aMajor = (0.5 + 0.35 * em) * keepMajor;
  float aFine = (0.14 + 0.34 * em) * keep * uFine;
  float minor = contourLine(calm.x, cs, 10.0, 0.9 + 0.5 * em) * aMinor;
  float major = contourLine(calm.x, cs, 50.0, 1.5 + 1.0 * em) * aMajor;
  float fine = contourLine(calm.x, cs, 2.0, 0.8 + 0.5 * em) * aFine;
  float dark = max(
    contourLine(calm.x, cs, 50.0, 1.5 + 1.0 * em + casing) * keepMajor * 0.7,
    contourLine(calm.x, cs, 10.0, 0.9 + 0.5 * em + casing) * keep * 0.4) * em;
  vec3 c = lum * LAND;
  c = mix(c, c * 0.22, dark);
  return mix(c, LINE, max(max(minor, major), fine));
}
`;

export const GROUND = {
  vertex: `${HEAD}
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`,
  fragment: `${HEAD}${COMMON}
out vec4 colour;

void main() {
  vec2 cr = vec2(uView.x + gl_FragCoord.x * uView.z, uView.y + (uCanvas.y - gl_FragCoord.y) * uView.w);
  vec3 shape = terrain(cr, uLods.x);
  vec3 calm = terrain(cr, uLods.y);
  vec2 around = blurAt(cr);
  vec3 v = landTone(shape.x, shape.yz, calm, around, 0.0);

  float wet = 0.0;
  float shore = 0.0;
  if (uTop > 0) {
    int l = int(floor(uLods.z));
    float k = exp2(float(l));
    vec2 t = (cr - (k - 1.0) * 0.5) / k;
    ivec2 top = textureSize(uDepths, l) - 1;
    ivec2 c0 = clamp(ivec2(floor(t)), ivec2(0), top);
    ivec2 c1 = clamp(ivec2(floor(t)) + 1, ivec2(0), top);
    float highest = max(
      max(float(texelFetch(uDepths, c0, l).r), float(texelFetch(uDepths, ivec2(c1.x, c0.y), l).r)),
      max(float(texelFetch(uDepths, ivec2(c0.x, c1.y), l).r), float(texelFetch(uDepths, c1, l).r)));
    if (highest > 32768.0 - 160.0) {
      vec3 d = depthAt(cr, uLods.z);
      float depth = d.x;
      float slope = max(length(d.yz), 1e-5);
      float dist = depth / (slope * uYards);
      wet = clamp(0.5 + dist, 0.0, 1.0);
      float sharp = 1.0 + 1.0 * uEmph;
      shore = max((0.47 - 0.17 * uEmph) * exp(-0.5 * dist * dist / 2.25), clamp(sharp * 0.5 + 0.5 - abs(dist), 0.0, 1.0) * (0.5 + 0.4 * uEmph) * uEmph);
      float depthTone = pow(clamp(depth / 26.0, 0.0, 1.0), 0.7);
      vec3 sea = mix(SHALLOW, DEEP, depthTone);
      float bath = contourLine(depth, slope, 5.0, 0.9) * (depth > 1.0 && depth < 29.0 ? 1.0 : 0.0);
      sea += bath * 0.045;
      v = mix(v, sea, wet);
      v = mix(v, SHORE, shore);
    }
  }
  colour = vec4(clamp(v, 0.0, 1.0), 1.0);
}`,
};

export const ROOF = {
  vertex: `${HEAD}
uniform vec4 uView;
uniform vec2 uCanvas;
uniform vec2 uRange;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec2 aGrad;
centroid out vec3 vPos;
flat out vec2 vGrad;
void main() {
  vec2 px = vec2((aPos.x - uView.x) / uView.z, (aPos.y - uView.y) / uView.w);
  float zn = (aPos.z - uRange.x) / (uRange.y - uRange.x);
  gl_Position = vec4(px.x / uCanvas.x * 2.0 - 1.0, 1.0 - px.y / uCanvas.y * 2.0, 1.0 - 2.0 * zn, 1.0);
  vPos = aPos;
  vGrad = aGrad;
}`,
  fragment: `${HEAD}${COMMON}
centroid in vec3 vPos;
flat in vec2 vGrad;
out vec4 colour;

void main() {
  vec2 cr = vPos.xy;
  vec3 ground = terrain(cr, uLods.y);
  if (ground.x > vPos.z + 0.05) discard;
  vec2 around = blurAt(cr);
  vec3 calm = vec3(vPos.z, vGrad);
  vec3 v = landTone(vPos.z, vGrad, calm, around, 1.0);
  colour = vec4(clamp(v, 0.0, 1.0), 1.0);
}`,
};

export const WALL_LINE = {
  vertex: `${HEAD}
uniform vec4 uView;
uniform vec2 uCanvas;
uniform vec2 uRange;
uniform float uHalf;
uniform float uEmph;
layout(location = 0) in vec3 aFrom;
layout(location = 1) in vec3 aTo;
out vec3 vPos;
out float vAcross;
void main() {
  int id = gl_VertexID;
  float end = float(id >> 1);
  float side = float(id & 1) * 2.0 - 1.0;
  vec3 a = aFrom;
  vec3 b = aTo;
  vec2 pa = vec2((a.x - uView.x) / uView.z, (a.y - uView.y) / uView.w);
  vec2 pb = vec2((b.x - uView.x) / uView.z, (b.y - uView.y) / uView.w);
  vec2 along = pb - pa;
  float len = max(length(along), 1e-4);
  vec2 dir = along / len;
  vec2 normal = vec2(-dir.y, dir.x);
  vec3 at = mix(a, b, end);
  vec2 p = mix(pa, pb, end) + normal * side * (uHalf + 1.0) + dir * (end * 2.0 - 1.0) * uHalf * (0.5 + 0.5 * uEmph);
  float zn = (at.z + 0.08 - uRange.x) / (uRange.y - uRange.x);
  gl_Position = vec4(p.x / uCanvas.x * 2.0 - 1.0, 1.0 - p.y / uCanvas.y * 2.0, 1.0 - 2.0 * zn, 1.0);
  vPos = at;
  vAcross = side * (uHalf + 1.0);
}`,
  fragment: `${HEAD}${COMMON}
in vec3 vPos;
in float vAcross;
uniform float uHalf;
uniform vec4 uTint;
out vec4 colour;

void main() {
  vec3 ground = terrain(vPos.xy, uLods.y);
  float rise = vPos.z - ground.x;
  float drop = mix(clamp((rise - 4.0) / 3.0, 0.0, 1.0), 0.65 + 0.35 * clamp((rise - 2.0) / 4.0, 0.0, 1.0), uEmph);
  float cover = clamp(uHalf + 0.5 - abs(vAcross), 0.0, 1.0);
  colour = vec4(uTint.rgb, uTint.a * drop * cover);
}`,
};
