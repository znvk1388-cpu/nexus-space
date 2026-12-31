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
precision highp sampler3D;

#define MAX_SPHERES 8
#define VOX_N 8
#define PI 3.14159265359

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uPrevFrame;
uniform sampler3D uVoxelTex;
uniform vec2 uResolution;
uniform int uFrame;
uniform int uSceneMode;   // 0:光学星轨 1:康奈尔盒 2:星枢晶核 3:日落海面 4:双星棱镜 5:体素沙盒
uniform int uEnvPreset;   // 0:深海天文台 1:黄金工作室 2:极地冰原 3:暗室双灯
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

const vec3 VOX_MIN = vec3(-2.0, 0.0, -2.0);
const vec3 VOX_MAX = vec3(2.0, 4.0, 2.0);
const float VOX_STEP = 0.5;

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
  int matType; // 0 diff, 1 metal, 2 glass, 3 emissive
  float roughness;
  float ior;
  float emission;
  int objIdx;
  bool isVoxel;
};

void setFaceNormal(inout Hit h, vec3 rd, vec3 outwardNormal) {
  h.frontFace = dot(rd, outwardNormal) < 0.0;
  h.normal = h.frontFace ? outwardNormal : -outwardNormal;
}

void assignVoxelMaterial(int id, inout Hit rec) {
  rec.ior = 1.52;
  rec.emission = 0.0;
  if (id == 1) { // 石材
    rec.albedo = vec3(0.76, 0.72, 0.66);
    rec.matType = 0; rec.roughness = 0.45;
  } else if (id == 2) { // 黄铜
    rec.albedo = vec3(0.91, 0.69, 0.38);
    rec.matType = 1; rec.roughness = 0.14;
  } else if (id == 3) { // 冰晶玻璃
    rec.albedo = vec3(0.68, 0.92, 1.0);
    rec.matType = 2; rec.roughness = 0.02; rec.ior = 1.54;
  } else if (id == 4) { // 暖琥珀灯
    rec.albedo = vec3(1.0, 0.78, 0.46);
    rec.matType = 3; rec.roughness = 0.0; rec.emission = 6.2;
  } else if (id == 5) { // 冰青灯
    rec.albedo = vec3(0.45, 0.88, 1.0);
    rec.matType = 3; rec.roughness = 0.0; rec.emission = 6.2;
  } else { // 深青陶釉
    rec.albedo = vec3(0.18, 0.36, 0.46);
    rec.matType = 1; rec.roughness = 0.28;
  }
}

int sampleVoxelCell(ivec3 c) {
  if (c.x < 0 || c.y < 0 || c.z < 0 || c.x >= VOX_N || c.y >= VOX_N || c.z >= VOX_N) return 0;
  return int(texelFetch(uVoxelTex, c, 0).r * 255.0 + 0.5);
}

bool hitVoxelGrid(vec3 ro, vec3 rd, float closest, out Hit rec) {
  vec3 safeRd = vec3(
    abs(rd.x) < 1e-6 ? (rd.x >= 0.0 ? 1e-6 : -1e-6) : rd.x,
    abs(rd.y) < 1e-6 ? (rd.y >= 0.0 ? 1e-6 : -1e-6) : rd.y,
    abs(rd.z) < 1e-6 ? (rd.z >= 0.0 ? 1e-6 : -1e-6) : rd.z
  );
  vec3 invRd = 1.0 / safeRd;
  vec3 t0 = (VOX_MIN - ro) * invRd;
  vec3 t1 = (VOX_MAX - ro) * invRd;
  vec3 tMinV = min(t0, t1);
  vec3 tMaxV = max(t0, t1);
  float tEnter = max(max(tMinV.x, tMinV.y), tMinV.z);
  float tExit = min(min(tMaxV.x, tMaxV.y), tMaxV.z);
  if (tExit < 0.001 || tEnter > tExit || tEnter > closest) return false;

  float tStart = max(tEnter, 0.0) + 0.0008;
  vec3 pStart = ro + rd * tStart;
  ivec3 cell = clamp(ivec3(floor((pStart - VOX_MIN) / VOX_STEP)), ivec3(0), ivec3(VOX_N - 1));
  int startMat = sampleVoxelCell(cell);
  bool insideGlass = startMat == 3;

  ivec3 stepDir = ivec3(safeRd.x >= 0.0 ? 1 : -1, safeRd.y >= 0.0 ? 1 : -1, safeRd.z >= 0.0 ? 1 : -1);
  vec3 nextBound = VOX_MIN + (vec3(cell) + vec3(stepDir.x > 0 ? 1.0 : 0.0, stepDir.y > 0 ? 1.0 : 0.0, stepDir.z > 0 ? 1.0 : 0.0)) * VOX_STEP;
  vec3 tMax = (nextBound - ro) * invRd;
  vec3 tDelta = abs(VOX_STEP * invRd);

  vec3 lastNormal = vec3(0.0, 1.0, 0.0);
  if (tEnter > 0.0) {
    if (tMinV.x >= tMinV.y && tMinV.x >= tMinV.z) lastNormal = vec3(-float(stepDir.x), 0.0, 0.0);
    else if (tMinV.y >= tMinV.z) lastNormal = vec3(0.0, -float(stepDir.y), 0.0);
    else lastNormal = vec3(0.0, 0.0, -float(stepDir.z));
  }

  float tCur = tStart;
  for (int i = 0; i < 28; i++) {
    int id = sampleVoxelCell(cell);
    if (!insideGlass && id != 0) {
      if (tCur >= closest) return false;
      rec.t = tCur;
      rec.pos = ro + rd * tCur;
      setFaceNormal(rec, rd, lastNormal);
      assignVoxelMaterial(id, rec);
      rec.objIdx = -2;
      rec.isVoxel = true;
      return true;
    }
    if (insideGlass && id != 3) {
      if (tCur >= closest) return false;
      rec.t = tCur;
      rec.pos = ro + rd * tCur;
      rec.frontFace = false;
      rec.normal = -lastNormal;
      assignVoxelMaterial(3, rec);
      rec.objIdx = -2;
      rec.isVoxel = true;
      return true;
    }

    if (tMax.x < tMax.y && tMax.x < tMax.z) {
      tCur = tMax.x; tMax.x += tDelta.x; cell.x += stepDir.x; lastNormal = vec3(-float(stepDir.x), 0.0, 0.0);
    } else if (tMax.y < tMax.z) {
      tCur = tMax.y; tMax.y += tDelta.y; cell.y += stepDir.y; lastNormal = vec3(0.0, -float(stepDir.y), 0.0);
    } else {
      tCur = tMax.z; tMax.z += tDelta.z; cell.z += stepDir.z; lastNormal = vec3(0.0, 0.0, -float(stepDir.z));
    }
    if (tCur > tExit || tCur > closest) break;
    if (cell.x < 0 || cell.y < 0 || cell.z < 0 || cell.x >= VOX_N || cell.y >= VOX_N || cell.z >= VOX_N) {
      if (insideGlass) {
        rec.t = tCur;
        rec.pos = ro + rd * tCur;
        rec.frontFace = false;
        rec.normal = -lastNormal;
        assignVoxelMaterial(3, rec);
        rec.objIdx = -2;
        rec.isVoxel = true;
        return true;
      }
      break;
    }
  }
  return false;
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

vec3 evalFloorCaustics(vec3 p) {
  if (uCausticStrength <= 0.001 || uSceneMode == 5) return vec3(0.0);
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
  rec.isVoxel = false;

  if (uSceneMode == 5) {
    Hit vHit;
    if (hitVoxelGrid(ro, rd, closest, vHit)) {
      hit = true; closest = vHit.t; rec = vHit;
    }
  } else {
    for (int i = 0; i < MAX_SPHERES; i++) {
      if (i >= uSphereCount) break;
      vec4 sp = uSpherePosRad[i];
      float t; vec3 n;
      if (hitSphere(ro, rd, sp.xyz, sp.w, 0.001, closest, t, n)) {
        hit = true; closest = t; rec.t = t; rec.pos = ro + rd * t;
        setFaceNormal(rec, rd, n);
        rec.albedo = uSphereColorMat[i].rgb;
        rec.matType = int(uSphereColorMat[i].a + 0.5);
        rec.roughness = uSphereParams[i].x;
        rec.ior = uSphereParams[i].y;
        rec.emission = uSphereParams[i].z;
        rec.objIdx = i; rec.isVoxel = false;
      }
    }
  }

  if (uSceneMode == 1) {
    float t;
    if (abs(rd.y) > 1e-5) {
      t = -ro.y / rd.y;
      if (t > 0.001 && t < closest) {
        vec3 p = ro + rd * t;
        if (abs(p.x) <= 3.2 && abs(p.z) <= 3.2) {
          hit = true; closest = t; rec.t = t; rec.pos = p; setFaceNormal(rec, rd, vec3(0.0, 1.0, 0.0));
          rec.albedo = vec3(0.76, 0.77, 0.79); rec.matType = 0; rec.roughness = 0.25; rec.ior = 1.5; rec.emission = 0.0; rec.objIdx = -1; rec.isVoxel = false;
        }
      }
      t = (5.2 - ro.y) / rd.y;
      if (t > 0.001 && t < closest) {
        vec3 p = ro + rd * t;
        if (abs(p.x) <= 3.2 && abs(p.z) <= 3.2) {
          hit = true; closest = t; rec.t = t; rec.pos = p; setFaceNormal(rec, rd, vec3(0.0, -1.0, 0.0));
          bool isLight = abs(p.x) < 1.35 && abs(p.z) < 1.35;
          rec.albedo = isLight ? vec3(1.0, 0.94, 0.85) : vec3(0.75, 0.75, 0.76);
          rec.matType = isLight ? 3 : 0; rec.roughness = 0.0; rec.ior = 1.5; rec.emission = isLight ? 7.5 : 0.0; rec.objIdx = -1; rec.isVoxel = false;
        }
      }
    }
    if (abs(rd.z) > 1e-5) {
      t = (-3.2 - ro.z) / rd.z;
      if (t > 0.001 && t < closest) {
        vec3 p = ro + rd * t;
        if (abs(p.x) <= 3.2 && p.y >= 0.0 && p.y <= 5.2) {
          hit = true; closest = t; rec.t = t; rec.pos = p; setFaceNormal(rec, rd, vec3(0.0, 0.0, 1.0));
          rec.albedo = vec3(0.72, 0.74, 0.77); rec.matType = 0; rec.roughness = 0.0; rec.ior = 1.5; rec.emission = 0.0; rec.objIdx = -1; rec.isVoxel = false;
        }
      }
    }
    if (abs(rd.x) > 1e-5) {
      t = (-3.2 - ro.x) / rd.x;
      if (t > 0.001 && t < closest) {
        vec3 p = ro + rd * t;
        if (p.y >= 0.0 && p.y <= 5.2 && abs(p.z) <= 3.2) {
          hit = true; closest = t; rec.t = t; rec.pos = p; setFaceNormal(rec, rd, vec3(1.0, 0.0, 0.0));
          rec.albedo = vec3(0.78, 0.34, 0.16); rec.matType = 0; rec.roughness = 0.0; rec.ior = 1.5; rec.emission = 0.0; rec.objIdx = -1; rec.isVoxel = false;
        }
      }
      t = (3.2 - ro.x) / rd.x;
      if (t > 0.001 && t < closest) {
        vec3 p = ro + rd * t;
        if (p.y >= 0.0 && p.y <= 5.2 && abs(p.z) <= 3.2) {
          hit = true; closest = t; rec.t = t; rec.pos = p; setFaceNormal(rec, rd, vec3(-1.0, 0.0, 0.0));
          rec.albedo = vec3(0.14, 0.48, 0.62); rec.matType = 0; rec.roughness = 0.0; rec.ior = 1.5; rec.emission = 0.0; rec.objIdx = -1; rec.isVoxel = false;
        }
      }
    }
  } else {
    if (rd.y < -1e-4) {
      float t = -ro.y / rd.y;
      if (t > 0.001 && t < closest) {
        vec3 p = ro + rd * t;
        if (length(p.xz) < 42.0) {
          hit = true; closest = t; rec.t = t; rec.pos = p; rec.isVoxel = false;
          if (uSceneMode == 3) {
            setFaceNormal(rec, rd, oceanNormal(p.xz));
            rec.albedo = vec3(0.10, 0.24, 0.36); rec.matType = 1; rec.roughness = 0.08;
          } else {
            setFaceNormal(rec, rd, vec3(0.0, 1.0, 0.0));
            float checker = mod(floor(p.x * (uSceneMode == 5 ? 2.0 : 1.1)) + floor(p.z * (uSceneMode == 5 ? 2.0 : 1.1)), 2.0);
            float distFade = exp(-length(p.xz) * 0.068);
            vec3 cA = uEnvPreset == 2 ? vec3(0.45, 0.54, 0.64) : vec3(0.06, 0.09, 0.14);
            vec3 cB = uEnvPreset == 2 ? vec3(0.62, 0.72, 0.80) : vec3(0.13, 0.18, 0.25);
            rec.albedo = mix(uEnvPreset == 2 ? vec3(0.32, 0.42, 0.52) : vec3(0.04, 0.06, 0.09), mix(cA, cB, checker), distFade);
            rec.matType = 1;
            rec.roughness = uSceneMode == 4 ? 0.18 + checker * 0.12 : uSceneMode == 5 ? 0.34 + checker * 0.12 : 0.28 + checker * 0.14;
          }
          rec.ior = 1.5; rec.emission = 0.0; rec.objIdx = -1;
        }
      }
    }
  }
  return hit;
}

// 4 套程序化 HDRI 环境贴图（直接影响天空背景、金属反射与玻璃折射高光）
vec3 sampleSky(vec3 rd) {
  float t = clamp(rd.y * 0.5 + 0.5, 0.0, 1.0);
  if (uSceneMode == 1) return vec3(0.02, 0.03, 0.045) * uEnvIntensity;

  float az = uLightAzimuth;
  float ca = cos(az), sa = sin(az);
  // 将光线方向绕 Y 轴旋到环境坐标
  vec3 erd = vec3(rd.x * ca - rd.z * sa, rd.y, rd.x * sa + rd.z * ca);

  if (uSceneMode == 3) {
    vec3 sunDir = normalize(vec3(ca * 0.85, 0.16, -0.85));
    float sunDot = max(dot(rd, sunDir), 0.0);
    vec3 horizon = vec3(1.15, 0.55, 0.24);
    vec3 zenith = vec3(0.09, 0.18, 0.36);
    vec3 sky = mix(horizon, zenith, pow(clamp(rd.y, 0.0, 1.0), 0.55));
    sky += vec3(3.8, 2.2, 1.0) * pow(sunDot, 160.0) + vec3(0.75, 0.42, 0.2) * pow(sunDot, 14.0);
    return sky * uEnvIntensity;
  }

  if (uEnvPreset == 1) {
    // 黄金摄影棚 HDRI：顶灯条 + 左右冷暖矩形柔光箱
    vec3 studio = mix(vec3(0.05, 0.055, 0.065), vec3(0.14, 0.14, 0.16), t);
    float topStrip = smoothstep(0.62, 0.72, erd.y) * smoothstep(0.32, 0.18, abs(erd.z));
    float warmBox = smoothstep(0.56, 0.66, erd.x) * smoothstep(0.45, 0.2, abs(erd.y - 0.22)) * smoothstep(0.45, 0.2, abs(erd.z));
    float coolBox = smoothstep(0.56, 0.66, -erd.x) * smoothstep(0.45, 0.2, abs(erd.y - 0.18)) * smoothstep(0.45, 0.2, abs(erd.z));
    studio += vec3(3.4, 3.3, 3.1) * topStrip;
    studio += vec3(3.6, 2.35, 1.2) * warmBox;
    studio += vec3(1.2, 2.3, 3.3) * coolBox;
    return studio * uEnvIntensity;
  }

  if (uEnvPreset == 2) {
    // 极地冰原 HDRI：明亮清冽天穹 + 锐利高海拔太阳盘
    vec3 sunDir = normalize(vec3(0.55, 0.42, 0.62));
    float sunDot = max(dot(erd, sunDir), 0.0);
    vec3 horizon = vec3(0.78, 0.88, 0.96);
    vec3 zenith = vec3(0.14, 0.34, 0.68);
    vec3 sky = mix(horizon, zenith, pow(clamp(erd.y, 0.0, 1.0), 0.6));
    sky += vec3(5.2, 4.9, 4.4) * pow(sunDot, 240.0) + vec3(0.55, 0.68, 0.86) * pow(sunDot, 12.0);
    return sky * uEnvIntensity;
  }

  if (uEnvPreset == 3) {
    // 暗室双灯 HDRI：高反差暗棚 + 冷暖窄角轮廓光束
    vec3 dark = vec3(0.015, 0.02, 0.03);
    float keySpot = pow(max(dot(erd, normalize(vec3(0.8, 0.5, 0.4))), 0.0), 48.0);
    float rimSpot = pow(max(dot(erd, normalize(vec3(-0.8, 0.35, -0.5))), 0.0), 42.0);
    return (dark + vec3(5.2, 3.2, 1.45) * keySpot + vec3(0.75, 2.8, 4.2) * rimSpot) * uEnvIntensity;
  }

  // 默认 0：深海天文台
  vec3 base = mix(vec3(0.04, 0.06, 0.11), vec3(0.12, 0.19, 0.30), t);
  float key = pow(max(dot(erd, normalize(vec3(0.58, 0.62, 0.46))), 0.0), 26.0);
  float fill = pow(max(dot(erd, normalize(vec3(-0.7, 0.35, -0.5))), 0.0), 12.0);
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

    if (bounce == 0 && h.objIdx == uSelectedIdx && !h.isVoxel) {
      float rim = pow(1.0 - max(dot(-rd, h.normal), 0.0), 3.0);
      radiance += throughput * vec3(0.95, 0.72, 0.36) * rim * 0.65;
    }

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
      ro = h.pos + h.normal * 0.0018;
      rd = normalize(dir);
      throughput *= h.albedo;
    } else if (h.matType == 1) {
      vec3 refl = reflect(rd, h.normal);
      vec3 fuzzDir = normalize(refl + randomUnitVector() * (h.roughness * h.roughness));
      if (dot(fuzzDir, h.normal) <= 0.0) break;
      ro = h.pos + h.normal * 0.0018;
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
        ro = h.pos + h.normal * 0.0025;
      } else {
        scatter = refract(unitRd, h.normal, eta);
        ro = h.pos - h.normal * 0.0025;
      }
      rd = normalize(scatter + randomUnitVector() * (h.roughness * 0.05));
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

const VOX_N = 8;
const VOX_MIN = [-2.0, 0.0, -2.0];
const VOX_STEP = 0.5;
const STORAGE_VOXEL_KEY = 'nexus-voxels-v1';

function hexToRgb(hex) {
  const s = String(hex || '#ffffff').replace('#', '');
  const n = parseInt(s.length === 3 ? s.split('').map((c) => c + c).join('') : s, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function vIdx(x, y, z) {
  return x + y * VOX_N + z * VOX_N * VOX_N;
}

function buildVoxelPreset(name) {
  const g = new Uint8Array(VOX_N * VOX_N * VOX_N);
  const set = (x, y, z, m) => {
    if (x >= 0 && x < VOX_N && y >= 0 && y < VOX_N && z >= 0 && z < VOX_N) g[vIdx(x, y, z)] = m;
  };
  if (name === 'empty') {
    for (let x = 1; x <= 6; x++) for (let z = 1; z <= 6; z++) set(x, 0, z, (x + z) % 2 === 0 ? 1 : 6);
    set(4, 1, 4, 3);
    return g;
  }
  if (name === 'pyramid') {
    for (let y = 0; y < 4; y++) {
      const min = y;
      const max = VOX_N - 1 - y;
      for (let x = min; x <= max; x++) {
        for (let z = min; z <= max; z++) {
          const edge = x === min || x === max || z === min || z === max;
          if (y === 0) set(x, y, z, edge ? 2 : 1);
          else if (edge) set(x, y, z, y === 2 ? 3 : 1);
        }
      }
    }
    set(3, 1, 3, 4); set(4, 1, 4, 5); set(3, 2, 4, 3); set(4, 2, 3, 3);
    set(3, 4, 3, 2); set(4, 4, 3, 2); set(3, 4, 4, 2); set(4, 4, 4, 2);
    set(3, 5, 3, 4); set(4, 5, 4, 5);
    return g;
  }
  // 默认：天文拱门塔
  for (let x = 1; x <= 6; x++) {
    for (let z = 1; z <= 6; z++) set(x, 0, z, (x === 1 || x === 6 || z === 1 || z === 6) ? 6 : 1);
  }
  // 四根黄铜拱柱
  for (let y = 1; y <= 4; y++) {
    set(1, y, 1, 2); set(6, y, 1, 2); set(1, y, 6, 2); set(6, y, 6, 2);
  }
  // 顶部横梁与玻璃穹顶
  for (let x = 1; x <= 6; x++) { set(x, 4, 1, 1); set(x, 4, 6, 1); }
  for (let z = 2; z <= 5; z++) { set(1, 4, z, 1); set(6, 4, z, 1); }
  for (let x = 2; x <= 5; x++) for (let z = 2; z <= 5; z++) set(x, 5, z, 3);
  // 中央琥珀与冰青灯芯
  set(3, 1, 3, 4); set(4, 1, 4, 5);
  set(3, 2, 4, 3); set(4, 2, 3, 3);
  set(3, 3, 3, 2); set(4, 3, 4, 2);
  // 顶冠灯珠
  set(3, 6, 3, 4); set(4, 6, 4, 5);
  return g;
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
    const pScale = nexusStats ? Math.min(0.4, (nexusStats.projects || 10) * 0.006) : 0.2;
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
  if (name === 'voxel') {
    return [{ name: '体素场景（用体素工具栏编辑）', x: 0, y: 2.0, z: 0, r: 0.5, hexColor: '#64c8e8', matType: 2, roughness: 0.02, ior: 1.54, emission: 0 }];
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

    this.active = false; this.paused = false; this.autoPaused = false;
    this.rafId = null; this.frameCount = 0; this.targetSpp = 128;
    this.lastFpsTime = performance.now(); this.fpsCounter = 0; this.fps = 0;

    this.preset = 'orbit';
    this.sceneMode = 0;
    this.envPreset = 0;
    this.nexusStats = null;
    this.objects = makePresetObjects('orbit');
    this.selectedIdx = 0;

    // 体素数据与工具状态
    this.voxels = this.loadSavedVoxels() || buildVoxelPreset('arch');
    this.voxelTool = 'orbit'; // 'orbit' | 'place' | 'erase'
    this.voxelMat = 3;        // 默认放置冰晶玻璃

    this.yaw = 0.25; this.pitch = 0.22; this.dist = 6.6; this.target = [0, 1.05, 0];
    this.fov = 42; this.aperture = 0.08; this.focusDist = 6.2; this.exposure = 1.05; this.maxBounces = 5;
    this.lightAzimuth = 0.72; this.envIntensity = 1.0; this.causticStrength = 0.36;

    this.qualityScale = 0.72;
    this.interacting = false; this.dragMode = null; this.lastPt = { x: 0, y: 0 };
    this.renderWidth = 640; this.renderHeight = 360;
    this.fbos = [null, null]; this.textures = [null, null]; this.ping = 0;

    this.initPipeline();
    this.uploadVoxels();
    this.resize();
    this.bindEvents();
  }

  loadSavedVoxels() {
    try {
      const raw = localStorage.getItem(STORAGE_VOXEL_KEY);
      if (!raw) return null;
      const arr = JSON.parse(raw);
      if (Array.isArray(arr) && arr.length === VOX_N * VOX_N * VOX_N) return new Uint8Array(arr);
    } catch { /* ignore */ }
    return null;
  }

  saveVoxels() {
    try { localStorage.setItem(STORAGE_VOXEL_KEY, JSON.stringify(Array.from(this.voxels))); } catch { /* ignore */ }
  }

  uploadVoxels() {
    const gl = this.gl;
    const rgba = new Uint8Array(VOX_N * VOX_N * VOX_N * 4);
    for (let i = 0; i < this.voxels.length; i++) rgba[i * 4] = this.voxels[i];
    if (!this.voxelTex) {
      this.voxelTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_3D, this.voxelTex);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
    } else {
      gl.bindTexture(gl.TEXTURE_3D, this.voxelTex);
    }
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, VOX_N, VOX_N, VOX_N, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
  }

  compileShader(type, src) {
    const gl = this.gl;
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh); gl.deleteShader(sh);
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
      voxelTex: gl.getUniformLocation(this.traceProg, 'uVoxelTex'),
      resolution: gl.getUniformLocation(this.traceProg, 'uResolution'),
      frame: gl.getUniformLocation(this.traceProg, 'uFrame'),
      sceneMode: gl.getUniformLocation(this.traceProg, 'uSceneMode'),
      envPreset: gl.getUniformLocation(this.traceProg, 'uEnvPreset'),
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
        gl.deleteFramebuffer(fbo); gl.deleteTexture(tex);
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
    this.renderWidth = w; this.renderHeight = h; this.frameCount = 0;
  }

  resize() {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const rect = parent.getBoundingClientRect();
    const scale = this.interacting ? Math.min(0.45, this.qualityScale * 0.65) : this.qualityScale;
    const w = Math.max(320, Math.round(rect.width * scale));
    const h = Math.max(200, Math.round(rect.height * scale));
    if (w !== this.renderWidth || h !== this.renderHeight || !this.fbos[0]) {
      this.canvas.width = w; this.canvas.height = h;
      this.allocateBuffers(w, h);
    }
  }

  setQualityScale(scale) { this.qualityScale = Math.max(0.4, Math.min(1.5, Number(scale) || 0.72)); this.resize(); this.resetAccumulation(); }
  setEnvPreset(p) { this.envPreset = Number(p) || 0; this.resetAccumulation(); }
  setVoxelTool(t) { this.voxelTool = t; }
  setVoxelMat(m) { this.voxelMat = Number(m) || 1; }
  applyVoxelPreset(name) {
    this.voxels = buildVoxelPreset(name);
    this.uploadVoxels();
    this.saveVoxels();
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

  rayFromClient(clientX, clientY) {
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
    return { ro: camPos, rd: [dx / dl, dy / dl, dz / dl] };
  }

  pickVoxel(clientX, clientY) {
    const { ro, rd } = this.rayFromClient(clientX, clientY);
    const maxV = [VOX_MIN[0] + VOX_N * VOX_STEP, VOX_MIN[1] + VOX_N * VOX_STEP, VOX_MIN[2] + VOX_N * VOX_STEP];
    const sRd = rd.map((v) => (Math.abs(v) < 1e-6 ? (v >= 0 ? 1e-6 : -1e-6) : v));
    const inv = sRd.map((v) => 1 / v);
    const t0 = [0, 1, 2].map((i) => (VOX_MIN[i] - ro[i]) * inv[i]);
    const t1 = [0, 1, 2].map((i) => (maxV[i] - ro[i]) * inv[i]);
    const tMinV = [0, 1, 2].map((i) => Math.min(t0[i], t1[i]));
    const tMaxV = [0, 1, 2].map((i) => Math.max(t0[i], t1[i]));
    const tEnter = Math.max(tMinV[0], tMinV[1], tMinV[2]);
    const tExit = Math.min(tMaxV[0], tMaxV[1], tMaxV[2]);
    if (tExit < 0.001 || tEnter > tExit) return null;

    const tStart = Math.max(tEnter, 0) + 0.001;
    const cell = [0, 1, 2].map((i) => Math.max(0, Math.min(VOX_N - 1, Math.floor((ro[i] + rd[i] * tStart - VOX_MIN[i]) / VOX_STEP))));
    const step = sRd.map((v) => (v >= 0 ? 1 : -1));
    const tMax = [0, 1, 2].map((i) => (VOX_MIN[i] + (cell[i] + (step[i] > 0 ? 1 : 0)) * VOX_STEP - ro[i]) * inv[i]);
    const tDelta = inv.map((v) => Math.abs(VOX_STEP * v));
    let normal = [0, 1, 0];
    if (tEnter > 0) {
      if (tMinV[0] >= tMinV[1] && tMinV[0] >= tMinV[2]) normal = [-step[0], 0, 0];
      else if (tMinV[1] >= tMinV[2]) normal = [0, -step[1], 0];
      else normal = [0, 0, -step[2]];
    }

    for (let k = 0; k < 28; k++) {
      if (cell[0] < 0 || cell[1] < 0 || cell[2] < 0 || cell[0] >= VOX_N || cell[1] >= VOX_N || cell[2] >= VOX_N) break;
      if (this.voxels[vIdx(cell[0], cell[1], cell[2])] !== 0) {
        return { cell: [...cell], normal };
      }
      if (tMax[0] < tMax[1] && tMax[0] < tMax[2]) {
        tMax[0] += tDelta[0]; cell[0] += step[0]; normal = [-step[0], 0, 0];
      } else if (tMax[1] < tMax[2]) {
        tMax[1] += tDelta[1]; cell[1] += step[1]; normal = [0, -step[1], 0];
      } else {
        tMax[2] += tDelta[2]; cell[2] += step[2]; normal = [0, 0, -step[2]];
      }
    }
    return null;
  }

  pickSphere(clientX, clientY) {
    const { ro, rd } = this.rayFromClient(clientX, clientY);
    let bestIdx = -1, bestT = Infinity;
    this.objects.forEach((o, i) => {
      const ocx = ro[0] - o.x, ocy = ro[1] - o.y, ocz = ro[2] - o.z;
      const b = ocx * rd[0] + ocy * rd[1] + ocz * rd[2];
      const c = ocx * ocx + ocy * ocy + ocz * ocz - o.r * o.r;
      const disc = b * b - c;
      if (disc < 0) return;
      const t = -b - Math.sqrt(disc);
      if (t > 0.05 && t < bestT) { bestT = t; bestIdx = i; }
    });
    return bestIdx;
  }

  editVoxelAt(clientX, clientY, mode) {
    const hit = this.pickVoxel(clientX, clientY);
    if (!hit) return false;
    if (mode === 'erase') {
      this.voxels[vIdx(hit.cell[0], hit.cell[1], hit.cell[2])] = 0;
    } else {
      const nx = hit.cell[0] + hit.normal[0];
      const ny = hit.cell[1] + hit.normal[1];
      const nz = hit.cell[2] + hit.normal[2];
      if (nx < 0 || ny < 0 || nz < 0 || nx >= VOX_N || ny >= VOX_N || nz >= VOX_N) return false;
      this.voxels[vIdx(nx, ny, nz)] = this.voxelMat;
    }
    this.uploadVoxels();
    this.saveVoxels();
    this.resetAccumulation();
    return true;
  }

  bindEvents() {
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => {
      this.lastPt = { x: e.clientX, y: e.clientY };
      if (this.sceneMode === 5) {
        if (this.voxelTool === 'place' || e.altKey) {
          if (this.editVoxelAt(e.clientX, e.clientY, 'place')) return;
        } else if (this.voxelTool === 'erase' || e.shiftKey) {
          if (this.editVoxelAt(e.clientX, e.clientY, 'erase')) return;
        }
      } else if (e.shiftKey) {
        const hit = this.pickSphere(e.clientX, e.clientY);
        if (hit >= 0) {
          this.selectedIdx = hit;
          this.onObjectsChange(this.objects, this.selectedIdx);
          this.dragMode = 'object';
          this.interacting = true;
          c.setPointerCapture(e.pointerId);
          this.resize();
          return;
        }
      }
      c.setPointerCapture(e.pointerId);
      this.dragMode = 'orbit';
      this.interacting = true;
      this.resize();
    });

    c.addEventListener('pointermove', (e) => {
      if (!this.dragMode) return;
      const dx = e.clientX - this.lastPt.x, dy = e.clientY - this.lastPt.y;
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
      this.dragMode = null; this.interacting = false;
      this.resize(); this.resetAccumulation();
    };
    c.addEventListener('pointerup', endDrag);
    c.addEventListener('pointercancel', endDrag);
    c.addEventListener('dblclick', () => this.loadPreset(this.preset));
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.dist = Math.max(2.6, Math.min(16.0, this.dist + e.deltaY * 0.006));
      this.resetAccumulation();
    }, { passive: false });
  }

  setNexusStats(stats) { this.nexusStats = stats; if (this.preset === 'nexus') this.loadPreset('nexus'); }

  loadPreset(name) {
    this.preset = name;
    this.sceneMode = name === 'cornell' ? 1 : name === 'nexus' ? 2 : name === 'sunset' ? 3 : name === 'prism' ? 4 : name === 'voxel' ? 5 : 0;
    this.objects = makePresetObjects(name, this.nexusStats);
    this.selectedIdx = 0;

    if (name === 'cornell') { this.yaw = 0.02; this.pitch = 0.06; this.dist = 6.2; this.target = [0, 1.55, 0]; }
    else if (name === 'sunset') { this.yaw = 0.14; this.pitch = 0.14; this.dist = 6.4; this.target = [0, 0.95, -0.3]; }
    else if (name === 'nexus') { this.yaw = 0.42; this.pitch = 0.34; this.dist = 7.4; this.target = [0, 1.15, 0]; }
    else if (name === 'prism') { this.yaw = 0.18; this.pitch = 0.24; this.dist = 6.3; this.target = [0, 1.05, 0]; }
    else if (name === 'voxel') { this.yaw = 0.68; this.pitch = 0.44; this.dist = 6.9; this.target = [0, 1.45, 0]; }
    else { this.yaw = 0.25; this.pitch = 0.22; this.dist = 6.6; this.target = [0, 1.05, 0]; }
    this.onObjectsChange(this.objects, this.selectedIdx);
    this.resetAccumulation();
  }

  getObjects() { return this.objects; }
  getSelectedIndex() { return this.selectedIdx; }
  selectObject(idx) { this.selectedIdx = Math.max(0, Math.min(this.objects.length - 1, idx)); this.onObjectsChange(this.objects, this.selectedIdx); this.resetAccumulation(); }
  updateSelectedMaterial(patch) { const o = this.objects[this.selectedIdx]; if (!o) return; Object.assign(o, patch); this.resetAccumulation(); }
  setFov(v) { this.fov = v; this.resetAccumulation(); }
  setAperture(v) { this.aperture = v; this.resetAccumulation(); }
  setFocusDist(v) { this.focusDist = v; this.resetAccumulation(); }
  setExposure(v) { this.exposure = v; this.renderDisplay(); }
  setBounces(v) { this.maxBounces = Math.round(v); this.resetAccumulation(); }
  setLightAzimuth(deg) { this.lightAzimuth = (deg * Math.PI) / 180; this.resetAccumulation(); }
  setEnvIntensity(v) { this.envIntensity = v; this.resetAccumulation(); }
  setCausticStrength(v) { this.causticStrength = v; this.resetAccumulation(); }
  setTargetSpp(v) { this.targetSpp = Number(v) || 0; this.autoPaused = false; }
  resetAccumulation() { this.frameCount = 0; this.autoPaused = false; }
  togglePause() { this.paused = !this.paused; if (!this.paused) this.autoPaused = false; return this.paused; }

  setActive(active) {
    this.active = Boolean(active);
    if (this.active && !this.rafId) {
      this.lastFpsTime = performance.now();
      const loop = (now) => {
        if (!this.active) { this.rafId = null; return; }
        const hitCap = this.targetSpp > 0 && this.frameCount >= this.targetSpp;
        if (!this.paused && !hitCap) { this.step(); this.autoPaused = false; }
        else if (hitCap && !this.autoPaused) { this.autoPaused = true; this.emitTelemetry(); }
        this.fpsCounter += 1;
        if (now - this.lastFpsTime >= 420) {
          this.fps = Math.round((this.fpsCounter * 1000) / (now - this.lastFpsTime));
          this.fpsCounter = 0; this.lastFpsTime = now;
          this.emitTelemetry();
        }
        this.rafId = requestAnimationFrame(loop);
      };
      this.rafId = requestAnimationFrame(loop);
    } else if (!this.active && this.rafId) {
      cancelAnimationFrame(this.rafId); this.rafId = null;
    }
  }

  emitTelemetry() {
    this.onTelemetry({
      spp: this.frameCount, targetSpp: this.targetSpp, converged: this.autoPaused,
      fps: this.fps, width: this.renderWidth, height: this.renderHeight, precision: this.precisionLabel,
    });
  }

  step() {
    const gl = this.gl;
    const readIdx = this.ping, writeIdx = 1 - this.ping;
    const { camPos, fwd, right, up } = this.getCameraBasis();

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbos[writeIdx]);
    gl.viewport(0, 0, this.renderWidth, this.renderHeight);
    gl.useProgram(this.traceProg);
    gl.bindVertexArray(this.traceVao);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.textures[readIdx]);
    gl.uniform1i(this.u.prevFrame, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, this.voxelTex);
    gl.uniform1i(this.u.voxelTex, 1);

    gl.uniform2f(this.u.resolution, this.renderWidth, this.renderHeight);
    gl.uniform1i(this.u.frame, this.frameCount);
    gl.uniform1i(this.u.sceneMode, this.sceneMode);
    gl.uniform1i(this.u.envPreset, this.envPreset);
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
    const envNames = ['深海天文台', '黄金工作室', '极地冰原', '暗室双灯'];
    const o = this.objects[this.selectedIdx] || this.objects[0];
    return `# 光追实验快照（${this.preset}）

关联原理：[[WebGL2 路径追踪光学笔记]] · [[星枢使用指南]]

- **累计采样 SPP**：${this.frameCount}
- **渲染精度**：${this.precisionLabel}（${this.renderWidth}×${this.renderHeight}）
- **HDR 环境贴图**：${envNames[this.envPreset] || '默认'}（强度 ${this.envIntensity} / 主光方位 ${Math.round((this.lightAzimuth * 180) / Math.PI)}° / 焦散 ${this.causticStrength}）
- **镜头参数**：FOV ${this.fov}° / 光圈 ${this.aperture} / 对焦 ${this.focusDist} / 曝光 ${this.exposure} / 反弹 ${this.maxBounces} 次
- **焦点物体**：${o ? `${o.name}` : '无'}
`;
  }
}
