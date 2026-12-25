const FULLSCREEN_VERT = `#version 300 es
precision highp float;
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const PATHTRACE_FRAG = `#version 300 es
precision highp float;

#define MAX_SPHERES 8
#define PI 3.14159265359

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uPrevFrame;
uniform vec2 uResolution;
uniform int uFrame;
uniform int uSceneMode; // 0: 光学星轨, 1: 康奈尔玻璃盒, 2: 星枢晶核, 3: 日落海面, 4: 双星棱镜
uniform int uMaxBounces;
uniform float uTime;
uniform float uLightAzimuth;
uniform float uEnvIntensity;
uniform float uCausticStrength;

uniform vec3 uCamPos;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform vec3 uCamFwd;
uniform float uFovRad;
uniform float uAperture;
uniform float uFocusDist;

uniform int uSphereCount;
uniform vec4 uSpherePosRad[MAX_SPHERES];
uniform vec4 uSphereColorMat[MAX_SPHERES];
uniform vec4 uSphereParams[MAX_SPHERES];
uniform int uSelectedIdx;
uniform int uLinearAccum;

uint rngState;
uint pcgHash(uint v) {
  uint state = v * 747796405u + 2891336453u;
  uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}

float rand() {
  rngState = pcgHash(rngState);
  return float(rngState) / 4294967296.0;
}

vec3 randomUnitVector() {
  float z = rand() * 2.0 - 1.0;
  float a = rand() * 2.0 * PI;
  float r = sqrt(max(0.0, 1.0 - z * z));
  return vec3(r * cos(a), r * sin(a), z);
}

vec2 randomInDisk() {
  float r = sqrt(rand());
  float a = rand() * 2.0 * PI;
  return vec2(cos(a), sin(a)) * r;
}

struct Hit {
  float t;
  vec3 pos;
  vec3 normal;
  bool frontFace;
  vec3 albedo;
  int matType;
  float roughness;
  float ior;
  float emission;
  int objIdx;
};

void setFaceNormal(inout Hit h, vec3 rd, vec3 outwardNormal) {
  h.frontFace = dot(rd, outwardNormal) < 0.0;
  h.normal = h.frontFace ? outwardNormal : -outwardNormal;
}

bool hitSphere(vec3 ro, vec3 rd, vec3 center, float radius, float tMin, float tMax, out float t, out vec3 outwardNormal) {
  vec3 oc = ro - center;
  float b = dot(oc, rd);
  float c = dot(oc, oc) - radius * radius;
  float disc = b * b - c;
  if (disc < 0.0) return false;
  float sq = sqrt(disc);
  float root = -b - sq;
  if (root < tMin || root > tMax) {
    root = -b + sq;
    if (root < tMin || root > tMax) return false;
  }
  t = root;
  outwardNormal = (ro + rd * t - center) / radius;
  return true;
}

float waveHeight(vec2 p) {
  return sin(p.x * 0.9 + uTime * 0.6) * 0.035 +
         cos(p.y * 1.15 - uTime * 0.4) * 0.03 +
         sin((p.x + p.y) * 1.8) * 0.015;
}

vec3 oceanNormal(vec2 p) {
  float e = 0.04;
  float hL = waveHeight(p - vec2(e, 0.0));
  float hR = waveHeight(p + vec2(e, 0.0));
  float hD = waveHeight(p - vec2(0.0, e));
  float hU = waveHeight(p + vec2(0.0, e));
  return normalize(vec3(hL - hR, 2.0 * e, hD - hU));
}

// 玻璃球投影焦散光斑近似（借鉴 THREE.js-PathTracing-Renderer 焦散视觉表现）
vec3 evalFloorCaustics(vec3 p) {
  if (uCausticStrength <= 0.001) return vec3(0.0);
  vec3 lightDir = normalize(vec3(cos(uLightAzimuth) * 0.72, 0.85, sin(uLightAzimuth) * 0.72));
  vec3 acc = vec3(0.0);
  for (int i = 0; i < MAX_SPHERES; i++) {
    if (i >= uSphereCount) break;
    int mat = int(uSphereColorMat[i].a + 0.5);
    if (mat != 2) continue;
    vec3 c = uSpherePosRad[i].xyz;
    float r = uSpherePosRad[i].w;
    float ior = uSphereParams[i].y;
    vec2 proj = c.xz - lightDir.xz * (c.y / max(lightDir.y, 0.2));
    float d = length(p.xz - proj) / max(r, 0.15);
    // 焦散外环与中心亮核 + 微色散偏移
    float focus = exp(-d * d * (3.6 + (ior - 1.3) * 4.0));
    float ringR = exp(-pow(d - 0.62, 2.0) * 14.0);
    float ringB = exp(-pow(d - 0.70, 2.0) * 14.0);
    vec3 disp = vec3(ringR * 0.95, focus * 0.9, ringB * 1.15);
    vec3 tint = mix(vec3(1.0), uSphereColorMat[i].rgb, 0.55);
    acc += tint * (focus * 1.45 + disp * 0.65) * uCausticStrength;
  }
  return acc;
}

bool hitScene(vec3 ro, vec3 rd, float tMaxInit, out Hit rec) {
  bool hit = false;
  float closest = tMaxInit;

  for (int i = 0; i < MAX_SPHERES; i++) {
    if (i >= uSphereCount) break;
    vec4 sp = uSpherePosRad[i];
    float t;
    vec3 n;
    if (hitSphere(ro, rd, sp.xyz, sp.w, 0.001, closest, t, n)) {
      hit = true; closest = t; rec.t = t; rec.pos = ro + rd * t;
      setFaceNormal(rec, rd, n);
      rec.albedo = uSphereColorMat[i].rgb;
      rec.matType = int(uSphereColorMat[i].a + 0.5);
      rec.roughness = uSphereParams[i].x;
      rec.ior = uSphereParams[i].y;
      rec.emission = uSphereParams[i].z;
      rec.objIdx = i;
    }
  }

  if (uSceneMode == 1) {
    float t;
    if (abs(rd.y) > 1e-5) {
      t = -ro.y / rd.y;
      if (t > 0.001 && t < closest) {
        vec3 p = ro + rd * t;
        if (abs(p.x) <= 3.2 && abs(p.z) <= 3.2) {
          hit = true; closest = t; rec.t = t; rec.pos = p;
          setFaceNormal(rec, rd, vec3(0.0, 1.0, 0.0));
          rec.albedo = vec3(0.76, 0.77, 0.79);
          rec.matType = 0; rec.roughness = 0.25; rec.ior = 1.5; rec.emission = 0.0; rec.objIdx = -1;
        }
      }
      t = (5.2 - ro.y) / rd.y;
      if (t > 0.001 && t < closest) {
        vec3 p = ro + rd * t;
        if (abs(p.x) <= 3.2 && abs(p.z) <= 3.2) {
          hit = true; closest = t; rec.t = t; rec.pos = p;
          setFaceNormal(rec, rd, vec3(0.0, -1.0, 0.0));
          bool isLight = abs(p.x) < 1.35 && abs(p.z) < 1.35;
          rec.albedo = isLight ? vec3(1.0, 0.94, 0.85) : vec3(0.75, 0.75, 0.76);
          rec.matType = isLight ? 3 : 0; rec.roughness = 0.0; rec.ior = 1.5;
          rec.emission = isLight ? 7.5 : 0.0; rec.objIdx = -1;
        }
      }
    }
    if (abs(rd.z) > 1e-5) {
      t = (-3.2 - ro.z) / rd.z;
      if (t > 0.001 && t < closest) {
        vec3 p = ro + rd * t;
        if (abs(p.x) <= 3.2 && p.y >= 0.0 && p.y <= 5.2) {
          hit = true; closest = t; rec.t = t; rec.pos = p;
          setFaceNormal(rec, rd, vec3(0.0, 0.0, 1.0));
          rec.albedo = vec3(0.72, 0.74, 0.77);
          rec.matType = 0; rec.roughness = 0.0; rec.ior = 1.5; rec.emission = 0.0; rec.objIdx = -1;
        }
      }
    }
    if (abs(rd.x) > 1e-5) {
      t = (-3.2 - ro.x) / rd.x;
      if (t > 0.001 && t < closest) {
        vec3 p = ro + rd * t;
        if (p.y >= 0.0 && p.y <= 5.2 && abs(p.z) <= 3.2) {
          hit = true; closest = t; rec.t = t; rec.pos = p;
          setFaceNormal(rec, rd, vec3(1.0, 0.0, 0.0));
          rec.albedo = vec3(0.78, 0.34, 0.16);
          rec.matType = 0; rec.roughness = 0.0; rec.ior = 1.5; rec.emission = 0.0; rec.objIdx = -1;
        }
      }
      t = (3.2 - ro.x) / rd.x;
      if (t > 0.001 && t < closest) {
        vec3 p = ro + rd * t;
        if (p.y >= 0.0 && p.y <= 5.2 && abs(p.z) <= 3.2) {
          hit = true; closest = t; rec.t = t; rec.pos = p;
          setFaceNormal(rec, rd, vec3(-1.0, 0.0, 0.0));
          rec.albedo = vec3(0.14, 0.48, 0.62);
          rec.matType = 0; rec.roughness = 0.0; rec.ior = 1.5; rec.emission = 0.0; rec.objIdx = -1;
        }
      }
    }
  } else {
    if (rd.y < -1e-4) {
      float t = -ro.y / rd.y;
      if (t > 0.001 && t < closest) {
        vec3 p = ro + rd * t;
        if (length(p.xz) < 42.0) {
          hit = true; closest = t; rec.t = t; rec.pos = p;
          if (uSceneMode == 3) {
            setFaceNormal(rec, rd, oceanNormal(p.xz));
            rec.albedo = vec3(0.10, 0.24, 0.36);
            rec.matType = 1; rec.roughness = 0.08;
          } else {
            setFaceNormal(rec, rd, vec3(0.0, 1.0, 0.0));
            float checker = mod(floor(p.x * 1.1) + floor(p.z * 1.1), 2.0);
            float distFade = exp(-length(p.xz) * 0.065);
            vec3 cA = uSceneMode == 4 ? vec3(0.05, 0.07, 0.11) : uSceneMode == 2 ? vec3(0.06, 0.09, 0.14) : vec3(0.08, 0.11, 0.16);
            vec3 cB = uSceneMode == 4 ? vec3(0.11, 0.14, 0.20) : uSceneMode == 2 ? vec3(0.13, 0.19, 0.26) : vec3(0.15, 0.19, 0.26);
            rec.albedo = mix(vec3(0.04, 0.06, 0.09), mix(cA, cB, checker), distFade);
            rec.matType = 1;
            rec.roughness = uSceneMode == 4 ? 0.18 + checker * 0.12 : 0.28 + checker * 0.14;
          }
          rec.ior = 1.5; rec.emission = 0.0; rec.objIdx = -1;
        }
      }
    }
  }
  return hit;
}

vec3 sampleSky(vec3 rd) {
  float t = clamp(rd.y * 0.5 + 0.5, 0.0, 1.0);
  if (uSceneMode == 1) return vec3(0.02, 0.03, 0.045) * uEnvIntensity;

  vec3 keyDir = normalize(vec3(cos(uLightAzimuth) * 0.78, 0.58, sin(uLightAzimuth) * 0.78));
  vec3 fillDir = normalize(vec3(-keyDir.x, 0.34, -keyDir.z));

  if (uSceneMode == 3) {
    vec3 sunDir = normalize(vec3(cos(uLightAzimuth) * 0.85, 0.16, -0.85));
    float sunDot = max(dot(rd, sunDir), 0.0);
    vec3 horizon = vec3(1.15, 0.55, 0.24);
    vec3 zenith = vec3(0.09, 0.18, 0.36);
    vec3 sky = mix(horizon, zenith, pow(clamp(rd.y, 0.0, 1.0), 0.55));
    sky += vec3(3.8, 2.2, 1.0) * pow(sunDot, 160.0);
    sky += vec3(0.75, 0.42, 0.2) * pow(sunDot, 14.0);
    return sky * uEnvIntensity;
  }

  vec3 base = mix(vec3(0.04, 0.06, 0.11), vec3(0.11, 0.18, 0.28), t);
  float key = pow(max(dot(rd, keyDir), 0.0), 26.0);
  float fill = pow(max(dot(rd, fillDir), 0.0), 12.0);
  return (base + vec3(2.9, 1.9, 0.98) * key + vec3(0.48, 1.4, 1.95) * fill) * uEnvIntensity;
}

float schlick(float cosine, float refIdx) {
  float r0 = (1.0 - refIdx) / (1.0 + refIdx);
  r0 = r0 * r0;
  return r0 + (1.0 - r0) * pow(1.0 - cosine, 5.0);
}

vec3 tracePath(vec3 ro, vec3 rd) {
  vec3 throughput = vec3(1.0);
  vec3 radiance = vec3(0.0);

  for (int bounce = 0; bounce < 8; bounce++) {
    if (bounce >= uMaxBounces) break;

    Hit h;
    if (!hitScene(ro, rd, 100.0, h)) {
      radiance += throughput * sampleSky(rd);
      break;
    }

    if (bounce == 0 && h.objIdx == uSelectedIdx) {
      float rim = pow(1.0 - max(dot(-rd, h.normal), 0.0), 3.0);
      radiance += throughput * vec3(0.95, 0.72, 0.36) * rim * 0.65;
    }

    // 在地面叠加透明玻璃投影焦散亮斑
    if (h.objIdx == -1 && h.pos.y < 0.02) {
      radiance += throughput * evalFloorCaustics(h.pos);
    }

    if (h.matType == 3) {
      radiance += throughput * h.albedo * h.emission;
      break;
    }

    if (h.matType == 0) {
      vec3 dir = h.normal + randomUnitVector();
      if (dot(dir, dir) < 1e-5) dir = h.normal;
      ro = h.pos + h.normal * 0.0015;
      rd = normalize(dir);
      throughput *= h.albedo;
    } else if (h.matType == 1) {
      vec3 refl = reflect(rd, h.normal);
      vec3 fuzzDir = normalize(refl + randomUnitVector() * (h.roughness * h.roughness));
      if (dot(fuzzDir, h.normal) <= 0.0) break;
      ro = h.pos + h.normal * 0.0015;
      rd = fuzzDir;
      throughput *= h.albedo;
    } else {
      if (!h.frontFace) {
        vec3 absorb = exp(-(vec3(1.0) - clamp(h.albedo, 0.02, 0.99)) * h.t * 0.85);
        throughput *= absorb;
      }
      float eta = h.frontFace ? (1.0 / h.ior) : h.ior;
      vec3 unitRd = normalize(rd);
      float cosTheta = min(dot(-unitRd, h.normal), 1.0);
      float sinTheta = sqrt(max(0.0, 1.0 - cosTheta * cosTheta));
      bool cannotRefract = eta * sinTheta > 1.0;

      vec3 scatter;
      if (cannotRefract || schlick(cosTheta, eta) > rand()) {
        scatter = reflect(unitRd, h.normal);
        ro = h.pos + h.normal * 0.002;
      } else {
        scatter = refract(unitRd, h.normal, eta);
        ro = h.pos - h.normal * 0.002;
      }
      rd = normalize(scatter + randomUnitVector() * (h.roughness * 0.06));
    }

    if (bounce >= 2) {
      float p = clamp(max(throughput.r, max(throughput.g, throughput.b)), 0.08, 0.95);
      if (rand() > p) break;
      throughput /= p;
    }
  }

  return min(max(radiance, vec3(0.0)), vec3(12.0));
}

void main() {
  uint px = uint(gl_FragCoord.x);
  uint py = uint(gl_FragCoord.y);
  rngState = pcgHash(px * 1973u + py * 9277u + uint(uFrame + 1) * 26699u);

  vec2 jitter = vec2(rand() - 0.5, rand() - 0.5);
  vec2 uv = (gl_FragCoord.xy + jitter) / uResolution;
  vec2 ndc = uv * 2.0 - 1.0;
  float aspect = uResolution.x / max(uResolution.y, 1.0);
  float halfH = tan(uFovRad * 0.5);
  float halfW = aspect * halfH;

  vec3 rd = normalize(uCamFwd + ndc.x * halfW * uCamRight + ndc.y * halfH * uCamUp);
  vec3 ro = uCamPos;

  if (uAperture > 0.001) {
    vec2 lens = randomInDisk() * uAperture;
    vec3 focalPt = ro + rd * uFocusDist;
    ro += uCamRight * lens.x + uCamUp * lens.y;
    rd = normalize(focalPt - ro);
  }

  vec3 sampleCol = tracePath(ro, rd);
  if (uFrame <= 0) {
    fragColor = vec4(uLinearAccum == 1 ? sampleCol : clamp(sampleCol, 0.0, 1.0), 1.0);
    return;
  }

  vec3 prev = texture(uPrevFrame, vUv).rgb;
  float weight = 1.0 / float(uFrame + 1);
  vec3 blended = mix(prev, uLinearAccum == 1 ? sampleCol : clamp(sampleCol, 0.0, 1.0), weight);
  fragColor = vec4(blended, 1.0);
}
`;

const DISPLAY_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uAccum;
uniform float uExposure;

vec3 acesToneMap(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

void main() {
  vec3 col = texture(uAccum, vUv).rgb * uExposure;
  col = acesToneMap(col);
  vec2 centered = vUv - 0.5;
  col *= 1.0 - dot(centered, centered) * 0.25;
  col = pow(max(col, vec3(0.0)), vec3(1.0 / 2.2));
  fragColor = vec4(col, 1.0);
}
`;

function hexToRgb(hex) {
  const s = String(hex || '#ffffff').replace('#', '');
  const n = parseInt(s.length === 3 ? s.split('').map((c) => c + c).join('') : s, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function makePresetObjects(name, nexusStats = null) {
  if (name === 'cornell') {
    return [
      { name: '主折射棱球', x: -0.95, y: 1.05, z: 0.45, r: 1.05, hexColor: '#b8eeff', matType: 2, roughness: 0.02, ior: 1.54, emission: 0 },
      { name: '拉丝黄铜球', x: 1.15, y: 0.9, z: -0.65, r: 0.9, hexColor: '#e6b267', matType: 1, roughness: 0.12, ior: 1.5, emission: 0 },
      { name: '哑光陶瓷球', x: 0.35, y: 0.46, z: 1.45, r: 0.46, hexColor: '#e8e4dc', matType: 0, roughness: 0.5, ior: 1.5, emission: 0 },
      { name: '悬浮微光球', x: -1.4, y: 2.85, z: -1.2, r: 0.34, hexColor: '#64c8e8', matType: 3, roughness: 0.0, ior: 1.5, emission: 6.5 },
    ];
  }
  if (name === 'nexus') {
    const pScale = nexusStats ? Math.min(0.4, (nexusStats.projects || 10) * 0.008) : 0.2;
    const nScale = nexusStats ? Math.min(0.35, (nexusStats.notes || 4) * 0.03) : 0.16;
    return [
      { name: '星枢核心晶球', x: 0, y: 1.28, z: 0, r: 1.15, hexColor: '#dff5ff', matType: 2, roughness: 0.02, ior: 1.58, emission: 0 },
      { name: '项目台账星体', x: -2.0, y: 0.72 + pScale * 0.5, z: 0.9, r: 0.62 + pScale * 0.6, hexColor: '#e6a85c', matType: 1, roughness: 0.15, ior: 1.5, emission: 0 },
      { name: '知识笔记星体', x: 2.0, y: 0.68 + nScale * 0.5, z: 0.75, r: 0.58 + nScale * 0.6, hexColor: '#64c8e8', matType: 2, roughness: 0.04, ior: 1.48, emission: 0 },
      { name: 'AI 工具光球', x: -1.05, y: 0.46, z: -1.75, r: 0.46, hexColor: '#ffd394', matType: 3, roughness: 0.0, ior: 1.5, emission: 5.2 },
      { name: '成品归档光球', x: 1.3, y: 0.48, z: -1.55, r: 0.48, hexColor: '#6ad9ff', matType: 3, roughness: 0.0, ior: 1.5, emission: 4.8 },
      { name: '顶部星轨灯珠', x: 0, y: 3.35, z: 0, r: 0.35, hexColor: '#fff0d6', matType: 3, roughness: 0.0, ior: 1.5, emission: 8.0 },
    ];
  }
  if (name === 'sunset') {
    return [
      { name: '海面透镜球', x: -0.65, y: 1.05, z: 0.2, r: 1.02, hexColor: '#cbeeff', matType: 2, roughness: 0.01, ior: 1.46, emission: 0 },
      { name: '镜面金铜球', x: 1.45, y: 0.74, z: -0.55, r: 0.74, hexColor: '#f2b86d', matType: 1, roughness: 0.06, ior: 1.5, emission: 0 },
      { name: '浮光灯球', x: -2.1, y: 0.42, z: -1.35, r: 0.36, hexColor: '#ffbf7a', matType: 3, roughness: 0.0, ior: 1.5, emission: 6.2 },
    ];
  }
  if (name === 'prism') {
    return [
      { name: '琥珀折射棱球', x: -1.05, y: 1.15, z: 0.25, r: 1.12, hexColor: '#ffd49b', matType: 2, roughness: 0.01, ior: 1.68, emission: 0 },
      { name: '冰晶折射棱球', x: 1.08, y: 1.05, z: -0.25, r: 1.02, hexColor: '#8ae3ff', matType: 2, roughness: 0.01, ior: 1.62, emission: 0 },
      { name: '水银镜面核', x: 0.0, y: 0.52, z: 1.35, r: 0.52, hexColor: '#eef4fa', matType: 1, roughness: 0.02, ior: 1.5, emission: 0 },
      { name: '暖色侧光源', x: -3.0, y: 2.6, z: 1.5, r: 0.48, hexColor: '#ffcf8a', matType: 3, roughness: 0.0, ior: 1.5, emission: 8.5 },
      { name: '冷青侧光源', x: 3.1, y: 2.4, z: -1.4, r: 0.48, hexColor: '#69d9ff', matType: 3, roughness: 0.0, ior: 1.5, emission: 8.2 },
    ];
  }
  return [
    { name: '主光学棱镜球', x: 0, y: 1.18, z: 0.2, r: 1.16, hexColor: '#d0f2ff', matType: 2, roughness: 0.02, ior: 1.52, emission: 0 },
    { name: '黄铜镜面球', x: -2.15, y: 0.85, z: -0.5, r: 0.85, hexColor: '#e6a85c', matType: 1, roughness: 0.09, ior: 1.5, emission: 0 },
    { name: '深海蓝玻璃球', x: 2.05, y: 0.78, z: 0.45, r: 0.78, hexColor: '#3eb8e5', matType: 2, roughness: 0.04, ior: 1.62, emission: 0 },
    { name: '暖琥珀主光源', x: -2.2, y: 3.1, z: 1.9, r: 0.52, hexColor: '#ffdfa8', matType: 3, roughness: 0.0, ior: 1.5, emission: 7.2 },
    { name: '冰青轮廓灯', x: 2.5, y: 2.15, z: -2.2, r: 0.42, hexColor: '#64c8e8', matType: 3, roughness: 0.0, ior: 1.5, emission: 6.0 },
  ];
}

export class PathTracerLab {
  constructor(canvas, { onTelemetry, onObjectsChange } = {}) {
    this.canvas = canvas;
    this.onTelemetry = onTelemetry || (() => {});
    this.onObjectsChange = onObjectsChange || (() => {});

    const gl = canvas.getContext('webgl2', { antialias: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    if (!gl) throw new Error('WebGL2 unavailable');
    this.gl = gl;

    const floatExt = gl.getExtension('EXT_color_buffer_float');
    const halfExt = gl.getExtension('EXT_color_buffer_half_float');
    if (floatExt) {
      this.internalFormat = gl.RGBA32F; this.texType = gl.FLOAT; this.linearAccum = 1; this.precisionLabel = 'RGBA32F';
    } else if (halfExt) {
      this.internalFormat = gl.RGBA16F; this.texType = gl.HALF_FLOAT; this.linearAccum = 1; this.precisionLabel = 'RGBA16F';
    } else {
      this.internalFormat = gl.RGBA8; this.texType = gl.UNSIGNED_BYTE; this.linearAccum = 0; this.precisionLabel = 'RGBA8';
    }

    this.active = false;
    this.paused = false;
    this.autoPaused = false;
    this.rafId = null;
    this.frameCount = 0;
    this.targetSpp = 128;
    this.lastFpsTime = performance.now();
    this.fpsCounter = 0;
    this.fps = 0;

    this.preset = 'orbit';
    this.sceneMode = 0;
    this.nexusStats = null;
    this.objects = makePresetObjects('orbit');
    this.selectedIdx = 0;

    this.yaw = 0.25; this.pitch = 0.22; this.dist = 6.6; this.target = [0, 1.05, 0];
    this.fov = 42; this.aperture = 0.08; this.focusDist = 6.2; this.exposure = 1.05; this.maxBounces = 5;
    this.lightAzimuth = 0.72; this.envIntensity = 1.0; this.causticStrength = 0.36;

    this.qualityScale = 0.72;
    this.interacting = false;
    this.dragMode = null;
    this.lastPt = { x: 0, y: 0 };
    this.renderWidth = 640; this.renderHeight = 360;
    this.fbos = [null, null]; this.textures = [null, null]; this.ping = 0;

    this.initPipeline();
    this.resize();
    this.bindEvents();
  }

  compileShader(type, src) {
    const gl = this.gl;
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh);
      gl.deleteShader(sh);
      throw new Error(`Shader error: ${log}`);
    }
    return sh;
  }

  createProgram(vsSrc, fsSrc) {
    const gl = this.gl;
    const prog = gl.createProgram();
    gl.attachShader(prog, this.compileShader(gl.VERTEX_SHADER, vsSrc));
    gl.attachShader(prog, this.compileShader(gl.FRAGMENT_SHADER, fsSrc));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(`Program link error: ${gl.getProgramInfoLog(prog)}`);
    return prog;
  }

  initPipeline() {
    const gl = this.gl;
    this.traceProg = this.createProgram(FULLSCREEN_VERT, PATHTRACE_FRAG);
    this.displayProg = this.createProgram(FULLSCREEN_VERT, DISPLAY_FRAG);

    const quad = new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]);
    this.vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);

    this.traceVao = gl.createVertexArray();
    gl.bindVertexArray(this.traceVao);
    const tLoc = gl.getAttribLocation(this.traceProg, 'aPos');
    gl.enableVertexAttribArray(tLoc);
    gl.vertexAttribPointer(tLoc, 2, gl.FLOAT, false, 0, 0);

    this.displayVao = gl.createVertexArray();
    gl.bindVertexArray(this.displayVao);
    const dLoc = gl.getAttribLocation(this.displayProg, 'aPos');
    gl.enableVertexAttribArray(dLoc);
    gl.vertexAttribPointer(dLoc, 2, gl.FLOAT, false, 0, 0);

    this.u = {
      prevFrame: gl.getUniformLocation(this.traceProg, 'uPrevFrame'),
      resolution: gl.getUniformLocation(this.traceProg, 'uResolution'),
      frame: gl.getUniformLocation(this.traceProg, 'uFrame'),
      sceneMode: gl.getUniformLocation(this.traceProg, 'uSceneMode'),
      maxBounces: gl.getUniformLocation(this.traceProg, 'uMaxBounces'),
      time: gl.getUniformLocation(this.traceProg, 'uTime'),
      lightAzimuth: gl.getUniformLocation(this.traceProg, 'uLightAzimuth'),
      envIntensity: gl.getUniformLocation(this.traceProg, 'uEnvIntensity'),
      causticStrength: gl.getUniformLocation(this.traceProg, 'uCausticStrength'),
      camPos: gl.getUniformLocation(this.traceProg, 'uCamPos'),
      camRight: gl.getUniformLocation(this.traceProg, 'uCamRight'),
      camUp: gl.getUniformLocation(this.traceProg, 'uCamUp'),
      camFwd: gl.getUniformLocation(this.traceProg, 'uCamFwd'),
      fovRad: gl.getUniformLocation(this.traceProg, 'uFovRad'),
      aperture: gl.getUniformLocation(this.traceProg, 'uAperture'),
      focusDist: gl.getUniformLocation(this.traceProg, 'uFocusDist'),
      sphereCount: gl.getUniformLocation(this.traceProg, 'uSphereCount'),
      spherePosRad: gl.getUniformLocation(this.traceProg, 'uSpherePosRad[0]'),
      sphereColorMat: gl.getUniformLocation(this.traceProg, 'uSphereColorMat[0]'),
      sphereParams: gl.getUniformLocation(this.traceProg, 'uSphereParams[0]'),
      selectedIdx: gl.getUniformLocation(this.traceProg, 'uSelectedIdx'),
      linearAccum: gl.getUniformLocation(this.traceProg, 'uLinearAccum'),
      accum: gl.getUniformLocation(this.displayProg, 'uAccum'),
      exposure: gl.getUniformLocation(this.displayProg, 'uExposure'),
    };
  }

  allocateBuffers(w, h) {
    const gl = this.gl;
    for (let i = 0; i < 2; i++) {
      if (this.fbos[i]) gl.deleteFramebuffer(this.fbos[i]);
      if (this.textures[i]) gl.deleteTexture(this.textures[i]);
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, this.internalFormat, w, h, 0, gl.RGBA, this.texType, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);

      if (i === 0 && gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE && this.internalFormat !== gl.RGBA8) {
        gl.deleteFramebuffer(fbo);
        gl.deleteTexture(tex);
        if (this.internalFormat === gl.RGBA32F) {
          this.internalFormat = gl.RGBA16F; this.texType = gl.HALF_FLOAT; this.precisionLabel = 'RGBA16F';
        } else {
          this.internalFormat = gl.RGBA8; this.texType = gl.UNSIGNED_BYTE; this.linearAccum = 0; this.precisionLabel = 'RGBA8';
        }
        return this.allocateBuffers(w, h);
      }

      this.textures[i] = tex;
      this.fbos[i] = fbo;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.renderWidth = w;
    this.renderHeight = h;
    this.frameCount = 0;
  }

  resize() {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const rect = parent.getBoundingClientRect();
    const scale = this.interacting ? Math.min(0.45, this.qualityScale * 0.65) : this.qualityScale;
    const w = Math.max(320, Math.round(rect.width * scale));
    const h = Math.max(200, Math.round(rect.height * scale));
    if (w !== this.renderWidth || h !== this.renderHeight || !this.fbos[0]) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.allocateBuffers(w, h);
    }
  }

  setQualityScale(scale) {
    this.qualityScale = Math.max(0.4, Math.min(1.5, Number(scale) || 0.72));
    this.resize();
    this.resetAccumulation();
  }

  getCameraBasis() {
    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch), cy = Math.cos(this.yaw), sy = Math.sin(this.yaw);
    const camPos = [this.target[0] + this.dist * cp * sy, Math.max(0.28, this.target[1] + this.dist * sp), this.target[2] + this.dist * cp * cy];
    const fx = this.target[0] - camPos[0], fy = this.target[1] - camPos[1], fz = this.target[2] - camPos[2];
    const fl = Math.hypot(fx, fy, fz) || 1;
    const fwd = [fx / fl, fy / fl, fz / fl];
    let rx = -fwd[2], rz = fwd[0];
    const rl = Math.hypot(rx, rz) || 1;
    const right = [rx / rl, 0, rz / rl];
    const up = [right[1] * fwd[2] - right[2] * fwd[1], right[2] * fwd[0] - right[0] * fwd[2], right[0] * fwd[1] - right[1] * fwd[0]];
    return { camPos, fwd, right, up };
  }

  pickSphere(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ny = (1 - (clientY - rect.top) / rect.height) * 2 - 1;
    const aspect = rect.width / Math.max(rect.height, 1);
    const halfH = Math.tan(((this.fov * Math.PI) / 180) * 0.5);
    const halfW = aspect * halfH;
    const { camPos, fwd, right, up } = this.getCameraBasis();

    let dx = fwd[0] + nx * halfW * right[0] + ny * halfH * up[0];
    let dy = fwd[1] + nx * halfW * right[1] + ny * halfH * up[1];
    let dz = fwd[2] + nx * halfW * right[2] + ny * halfH * up[2];
    const dl = Math.hypot(dx, dy, dz) || 1;
    dx /= dl; dy /= dl; dz /= dl;

    let bestIdx = -1, bestT = Infinity;
    this.objects.forEach((o, i) => {
      const ocx = camPos[0] - o.x, ocy = camPos[1] - o.y, ocz = camPos[2] - o.z;
      const b = ocx * dx + ocy * dy + ocz * dz;
      const c = ocx * ocx + ocy * ocy + ocz * ocz - o.r * o.r;
      const disc = b * b - c;
      if (disc < 0) return;
      const t = -b - Math.sqrt(disc);
      if (t > 0.05 && t < bestT) { bestT = t; bestIdx = i; }
    });
    return bestIdx;
  }

  bindEvents() {
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => {
      this.lastPt = { x: e.clientX, y: e.clientY };
      c.setPointerCapture(e.pointerId);
      if (e.shiftKey) {
        const hit = this.pickSphere(e.clientX, e.clientY);
        if (hit >= 0) {
          this.selectedIdx = hit;
          this.onObjectsChange(this.objects, this.selectedIdx);
          this.dragMode = 'object';
          this.interacting = true;
          this.resize();
          return;
        }
      }
      this.dragMode = 'orbit';
      this.interacting = true;
      this.resize();
    });

    c.addEventListener('pointermove', (e) => {
      if (!this.dragMode) return;
      const dx = e.clientX - this.lastPt.x;
      const dy = e.clientY - this.lastPt.y;
      this.lastPt = { x: e.clientX, y: e.clientY };

      if (this.dragMode === 'orbit') {
        this.yaw -= dx * 0.0075;
        this.pitch = Math.max(-0.08, Math.min(1.28, this.pitch + dy * 0.0068));
      } else if (this.dragMode === 'object') {
        const obj = this.objects[this.selectedIdx];
        if (obj) {
          const { right, up } = this.getCameraBasis();
          const scale = this.dist * 0.0018;
          obj.x += (right[0] * dx - up[0] * dy) * scale;
          obj.y = Math.max(obj.r, obj.y + (right[1] * dx - up[1] * dy) * scale);
          obj.z += (right[2] * dx - up[2] * dy) * scale;
        }
      }
      this.resetAccumulation();
    });

    const endDrag = () => {
      if (!this.dragMode) return;
      this.dragMode = null;
      this.interacting = false;
      this.resize();
      this.resetAccumulation();
    };
    c.addEventListener('pointerup', endDrag);
    c.addEventListener('pointercancel', endDrag);
    c.addEventListener('dblclick', () => this.loadPreset(this.preset));
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.dist = Math.max(2.6, Math.min(15.0, this.dist + e.deltaY * 0.006));
      this.resetAccumulation();
    }, { passive: false });
  }

  setNexusStats(stats) {
    this.nexusStats = stats;
    if (this.preset === 'nexus') this.loadPreset('nexus');
  }

  loadPreset(name) {
    this.preset = name;
    this.sceneMode = name === 'cornell' ? 1 : name === 'nexus' ? 2 : name === 'sunset' ? 3 : name === 'prism' ? 4 : 0;
    this.objects = makePresetObjects(name, this.nexusStats);
    this.selectedIdx = 0;

    if (name === 'cornell') {
      this.yaw = 0.02; this.pitch = 0.06; this.dist = 6.2; this.target = [0, 1.55, 0];
    } else if (name === 'sunset') {
      this.yaw = 0.14; this.pitch = 0.14; this.dist = 6.4; this.target = [0, 0.95, -0.3];
    } else if (name === 'nexus') {
      this.yaw = 0.42; this.pitch = 0.34; this.dist = 7.4; this.target = [0, 1.15, 0];
    } else if (name === 'prism') {
      this.yaw = 0.18; this.pitch = 0.24; this.dist = 6.3; this.target = [0, 1.05, 0];
    } else {
      this.yaw = 0.25; this.pitch = 0.22; this.dist = 6.6; this.target = [0, 1.05, 0];
    }
    this.onObjectsChange(this.objects, this.selectedIdx);
    this.resetAccumulation();
  }

  getObjects() { return this.objects; }
  getSelectedIndex() { return this.selectedIdx; }
  selectObject(idx) {
    this.selectedIdx = Math.max(0, Math.min(this.objects.length - 1, idx));
    this.onObjectsChange(this.objects, this.selectedIdx);
    this.resetAccumulation();
  }
  updateSelectedMaterial(patch) {
    const o = this.objects[this.selectedIdx];
    if (!o) return;
    Object.assign(o, patch);
    this.resetAccumulation();
  }
  setFov(v) { this.fov = v; this.resetAccumulation(); }
  setAperture(v) { this.aperture = v; this.resetAccumulation(); }
  setFocusDist(v) { this.focusDist = v; this.resetAccumulation(); }
  setExposure(v) { this.exposure = v; this.renderDisplay(); }
  setBounces(v) { this.maxBounces = Math.round(v); this.resetAccumulation(); }
  setLightAzimuth(deg) { this.lightAzimuth = (deg * Math.PI) / 180; this.resetAccumulation(); }
  setEnvIntensity(v) { this.envIntensity = v; this.resetAccumulation(); }
  setCausticStrength(v) { this.causticStrength = v; this.resetAccumulation(); }
  setTargetSpp(v) { this.targetSpp = Number(v) || 0; this.autoPaused = false; }

  resetAccumulation() {
    this.frameCount = 0;
    this.autoPaused = false;
  }

  togglePause() {
    this.paused = !this.paused;
    if (!this.paused) this.autoPaused = false;
    return this.paused;
  }

  setActive(active) {
    this.active = Boolean(active);
    if (this.active && !this.rafId) {
      this.lastFpsTime = performance.now();
      const loop = (now) => {
        if (!this.active) { this.rafId = null; return; }
        const hitCap = this.targetSpp > 0 && this.frameCount >= this.targetSpp;
        if (!this.paused && !hitCap) {
          this.step();
          this.autoPaused = false;
        } else if (hitCap && !this.autoPaused) {
          this.autoPaused = true;
          this.emitTelemetry();
        }
        this.fpsCounter += 1;
        if (now - this.lastFpsTime >= 420) {
          this.fps = Math.round((this.fpsCounter * 1000) / (now - this.lastFpsTime));
          this.fpsCounter = 0;
          this.lastFpsTime = now;
          this.emitTelemetry();
        }
        this.rafId = requestAnimationFrame(loop);
      };
      this.rafId = requestAnimationFrame(loop);
    } else if (!this.active && this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  emitTelemetry() {
    this.onTelemetry({
      spp: this.frameCount,
      targetSpp: this.targetSpp,
      converged: this.autoPaused,
      fps: this.fps,
      width: this.renderWidth,
      height: this.renderHeight,
      precision: this.precisionLabel,
    });
  }

  step() {
    const gl = this.gl;
    const readIdx = this.ping;
    const writeIdx = 1 - this.ping;
    const { camPos, fwd, right, up } = this.getCameraBasis();

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbos[writeIdx]);
    gl.viewport(0, 0, this.renderWidth, this.renderHeight);
    gl.useProgram(this.traceProg);
    gl.bindVertexArray(this.traceVao);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.textures[readIdx]);
    gl.uniform1i(this.u.prevFrame, 0);
    gl.uniform2f(this.u.resolution, this.renderWidth, this.renderHeight);
    gl.uniform1i(this.u.frame, this.frameCount);
    gl.uniform1i(this.u.sceneMode, this.sceneMode);
    gl.uniform1i(this.u.maxBounces, this.maxBounces);
    gl.uniform1f(this.u.time, 1.35);
    gl.uniform1f(this.u.lightAzimuth, this.lightAzimuth);
    gl.uniform1f(this.u.envIntensity, this.envIntensity);
    gl.uniform1f(this.u.causticStrength, this.causticStrength);
    gl.uniform3fv(this.u.camPos, camPos);
    gl.uniform3fv(this.u.camRight, right);
    gl.uniform3fv(this.u.camUp, up);
    gl.uniform3fv(this.u.camFwd, fwd);
    gl.uniform1f(this.u.fovRad, (this.fov * Math.PI) / 180);
    gl.uniform1f(this.u.aperture, this.aperture);
    gl.uniform1f(this.u.focusDist, this.focusDist);
    gl.uniform1i(this.u.sphereCount, this.objects.length);
    gl.uniform1i(this.u.selectedIdx, this.interacting ? this.selectedIdx : -1);
    gl.uniform1i(this.u.linearAccum, this.linearAccum);

    const posRad = new Float32Array(8 * 4);
    const colMat = new Float32Array(8 * 4);
    const params = new Float32Array(8 * 4);
    for (let i = 0; i < this.objects.length && i < 8; i++) {
      const o = this.objects[i];
      const [r, g, b] = hexToRgb(o.hexColor);
      posRad[i * 4 + 0] = o.x; posRad[i * 4 + 1] = o.y; posRad[i * 4 + 2] = o.z; posRad[i * 4 + 3] = o.r;
      colMat[i * 4 + 0] = r; colMat[i * 4 + 1] = g; colMat[i * 4 + 2] = b; colMat[i * 4 + 3] = o.matType;
      params[i * 4 + 0] = o.roughness; params[i * 4 + 1] = o.ior; params[i * 4 + 2] = o.emission; params[i * 4 + 3] = 0;
    }
    gl.uniform4fv(this.u.spherePosRad, posRad);
    gl.uniform4fv(this.u.sphereColorMat, colMat);
    gl.uniform4fv(this.u.sphereParams, params);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    this.ping = writeIdx;
    this.frameCount += 1;

    this.renderDisplay();
  }

  renderDisplay() {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.renderWidth, this.renderHeight);
    gl.useProgram(this.displayProg);
    gl.bindVertexArray(this.displayVao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.textures[this.ping]);
    gl.uniform1i(this.u.accum, 0);
    gl.uniform1f(this.u.exposure, this.exposure);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  exportPNG() {
    this.renderDisplay();
    const link = document.createElement('a');
    link.download = `nexus-pathtrace-${this.preset}-${this.frameCount}spp.png`;
    link.href = this.canvas.toDataURL('image/png');
    link.click();
  }

  getSnapshotMarkdown() {
    const o = this.objects[this.selectedIdx] || this.objects[0];
    return `# 光追实验快照（${this.preset}）

关联原理：[[WebGL2 路径追踪光学笔记]] · [[星枢使用指南]]

- **累计采样 SPP**：${this.frameCount}
- **渲染精度**：${this.precisionLabel}（${this.renderWidth}×${this.renderHeight}）
- **光影与焦散**：主光方位 ${Math.round((this.lightAzimuth * 180) / Math.PI)}° / 环境光 ${this.envIntensity} / 焦散 ${this.causticStrength}
- **镜头参数**：FOV ${this.fov}° / 光圈 ${this.aperture} / 对焦 ${this.focusDist} / 曝光 ${this.exposure} / 反弹 ${this.maxBounces} 次
- **焦点物体**：${o ? `${o.name}（材质 ${['漫反射', '金属', '玻璃', '发光'][o.matType]}，IOR ${o.ior}，粗糙度 ${o.roughness}，颜色 ${o.hexColor}）` : '无'}
`;
  }
}
