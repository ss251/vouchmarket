// Shaders and geometry for the orbit field. Colours arrive as sRGB triples from the page's CSS variables
// and are written out unchanged, so the WebGL field matches Juice's palette exactly.
import * as THREE from "./vendor/three.orbit.min.js";

export const rgb = (hex) => {
  let h = String(hex).trim().replace("#", "");
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  const n = parseInt(h, 16);
  return new THREE.Vector3(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
};

const VIEW_VERT = /* glsl */ `
varying vec3 vN;
varying vec3 vV;
varying vec3 vObj;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vN = normalize(normalMatrix * normal);
  vV = normalize(-mv.xyz);
  vObj = position;
  gl_Position = projectionMatrix * mv;
}`;

// The agent's body: Juice's flat disc of the agent's colour, with only enough shading to stay a body
// when the field is orbited; it dims to the delisted husk colour.
export function coreMaterial(color, dimColor) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: color.clone() },
      uDimColor: { value: dimColor.clone() },
      uDim: { value: 0 },
      uFlash: { value: 0 },
      uFlashColor: { value: color.clone() },
      uOpacity: { value: 1 },
    },
    vertexShader: VIEW_VERT,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; uniform vec3 uDimColor; uniform float uDim; uniform float uFlash; uniform vec3 uFlashColor; uniform float uOpacity;
      varying vec3 vN; varying vec3 vV;
      void main() {
        vec3 n = normalize(vN);
        vec3 L = normalize(vec3(-0.45, 0.78, 0.5));
        float diff = max(dot(n, L), 0.0);
        vec3 lit = uColor * (0.9 + 0.1 * diff);
        vec3 dim = uDimColor * (0.92 + 0.08 * diff);
        vec3 c = mix(lit, dim, uDim);
        c = mix(c, uFlashColor, uFlash);
        gl_FragColor = vec4(c, uOpacity);
      }`,
    transparent: true,
  });
}

// The charter shell: a glass sphere whose silhouette draws as a crisp ring (Juice's ring, now in 3D).
// A refusal lights an impact spot that ripples across it; a filled trade passes through as a soft pulse.
export function shellMaterial(color) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: color.clone() },
      uAlpha: { value: 1 },
      uHitDir: { value: new THREE.Vector3(0, 0, 1) },
      uHit: { value: 0 },
      uHitT: { value: 0 },
      uHitColor: { value: rgb("#ff5c6c") },
      uHalt: { value: 0 },
      uPulse: { value: 0 },
      uPulseColor: { value: color.clone() },
    },
    vertexShader: VIEW_VERT,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; uniform float uAlpha; uniform vec3 uHitDir; uniform float uHit; uniform float uHitT;
      uniform vec3 uHitColor; uniform float uHalt; uniform float uPulse; uniform vec3 uPulseColor;
      varying vec3 vN; varying vec3 vV; varying vec3 vObj;
      void main() {
        vec3 n = normalize(vN); vec3 v = normalize(vV);
        float ndv = abs(dot(n, v));
        float w = max(fwidth(ndv), 1e-4);
        float edge = 1.0 - smoothstep(w * 0.7, w * 2.4, ndv);
        float glass = pow(1.0 - ndv, 5.0) * 0.2;
        vec3 col = uColor;
        float a = (edge * 0.92 + glass) * uAlpha;

        float d = acos(clamp(dot(normalize(vObj), normalize(uHitDir)), -1.0, 1.0));
        float front = uHitT * 2.3;
        float ring = exp(-pow((d - front) / 0.17, 2.0)) * (1.0 - smoothstep(0.5, 1.0, uHitT));
        float spot = exp(-d * d / 0.06) * (1.0 - uHitT * 0.85);
        float hit = clamp(ring * 0.9 + spot + 0.16 * (1.0 - uHitT), 0.0, 1.0) * uHit;
        float halt = uHalt * (0.35 + glass * 2.5 + edge);
        float redMix = clamp(max(uHit * 1.4, uHalt * 1.2), 0.0, 1.0);
        col = mix(col, uHitColor, redMix);
        a = max(a, max(hit, halt)) + edge * max(uHit, uHalt) * 0.5;

        a += uPulse * (glass * 2.2 + edge * 0.6 + 0.08);
        col = mix(col, uPulseColor, clamp(uPulse * 1.5, 0.0, 1.0) * (1.0 - redMix));
        gl_FragColor = vec4(col, clamp(a, 0.0, 1.0));
      }`,
    transparent: true,
    depthWrite: false,
  });
}

// Premium glow: Juice's radial gradient, camera-facing. The quad spans HALO_REACH body radii; the colour
// fades linearly from 0.2 radii out to the edge, and uIntensity plays the part of Juice's globalAlpha.
export const HALO_REACH = 2.1;
export function haloMaterial(color) {
  return new THREE.ShaderMaterial({
    uniforms: { uColor: { value: color.clone() }, uIntensity: { value: 0.3 } },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; uniform float uIntensity; varying vec2 vUv;
      void main() {
        float r = length(vUv * 2.0 - 1.0);
        if (r > 1.0) discard;
        float inner = 0.2 / ${HALO_REACH.toFixed(2)};
        float g = 1.0 - clamp((r - inner) / (1.0 - inner), 0.0, 1.0);
        gl_FragColor = vec4(uColor, g * uIntensity);
      }`,
    transparent: true,
    depthWrite: false,
  });
}

// A flat disc on the S&P 500 plane under each body: a soft contact glow that reads the height.
export function footMaterial(color) {
  return new THREE.ShaderMaterial({
    uniforms: { uColor: { value: color.clone() }, uIntensity: { value: 0.2 }, uRing: { value: 0 } },
    vertexShader: /* glsl */ `
      varying vec2 vP;
      void main() { vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; uniform float uIntensity; uniform float uRing; varying vec2 vP;
      void main() {
        float r = length(vP);
        if (r > 1.0) discard;
        float g = pow(1.0 - r, 2.2);
        float w = max(fwidth(r), 1e-4);
        float ring = (1.0 - smoothstep(w * 0.5, w * 1.8, abs(r - 0.62))) * uRing;
        gl_FragColor = vec4(uColor, g * uIntensity + ring * 0.55);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
}

// An expanding ring in the body's horizontal plane: a filled trade leaving the treasury.
export function ringMaterial(color) {
  return new THREE.ShaderMaterial({
    uniforms: { uColor: { value: color.clone() }, uR: { value: 0.3 }, uAlpha: { value: 0 }, uWidth: { value: 0.012 }, uTrail: { value: 0.22 } },
    vertexShader: /* glsl */ `
      varying vec2 vP;
      void main() { vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; uniform float uR; uniform float uAlpha; uniform float uWidth; uniform float uTrail; varying vec2 vP;
      void main() {
        float r = length(vP);
        if (r > 1.0) discard;
        float w = max(fwidth(r), 1e-4);
        float line = 1.0 - smoothstep(uWidth * 0.5, uWidth * 0.5 + w * 1.6, abs(r - uR));
        float trail = smoothstep(uR - 0.28, uR, r) * step(r, uR) * uTrail;
        gl_FragColor = vec4(uColor, (line + trail) * uAlpha);
      }`,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
  });
}

// The S&P 500 horizon: Juice's 55-unit grid, drawn with pixel-exact anti-aliased lines that fade at the corners.
export function gridMaterial(color, alpha) {
  return new THREE.ShaderMaterial({
    uniforms: { uColor: { value: color.clone() }, uAlpha: { value: alpha }, uCell: { value: 55 }, uHalf: { value: 220 } },
    vertexShader: /* glsl */ `
      varying vec2 vXZ;
      void main() { vec4 w = modelMatrix * vec4(position, 1.0); vXZ = w.xz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; uniform float uAlpha; uniform float uCell; uniform float uHalf; varying vec2 vXZ;
      void main() {
        vec2 p = vXZ;
        if (abs(p.x) > uHalf + 2.0 || abs(p.y) > uHalf + 2.0) discard;
        vec2 g = abs(fract(p / uCell + 0.5) - 0.5) * uCell;
        vec2 fw = max(fwidth(p), vec2(1e-4));
        vec2 l = 1.0 - smoothstep(fw * 0.35, fw * 1.25, g);
        float line = max(l.x, l.y);
        float r = length(p) / uHalf;
        float fade = 1.0 - smoothstep(0.86, 1.4, r);
        gl_FragColor = vec4(uColor, line * uAlpha * fade);
      }`,
    transparent: true,
    depthWrite: false,
  });
}

// Particles: soft discs sized in screen pixels, for the delisting's mass flowing out to holders.
export function pointsMaterial(color, dpr) {
  return new THREE.ShaderMaterial({
    uniforms: { uColor: { value: color.clone() }, uSize: { value: 5 * dpr } },
    vertexShader: /* glsl */ `
      attribute float aAlpha; uniform float uSize; varying float vAlpha;
      void main() { vAlpha = aAlpha; vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mv; gl_PointSize = uSize; }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; varying float vAlpha;
      void main() {
        float r = length(gl_PointCoord * 2.0 - 1.0);
        if (r > 1.0) discard;
        float g = pow(1.0 - r, 1.6);
        gl_FragColor = vec4(uColor, g * vAlpha);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
}

// Screen-space lines: every segment is a quad expanded to a fixed pixel width, optionally dashed in pixels.
// Used for the drop lines (dashed, as Juice draws them), the height scale, NAV trails and the lineage arc.
export class LineBatch {
  constructor(capacity, resolution, dpr) {
    this.capacity = capacity;
    this.count = 0;
    const n = capacity * 4;
    this.a = new Float32Array(n * 3);
    this.b = new Float32Array(n * 3);
    this.side = new Float32Array(n);
    this.end = new Float32Array(n);
    this.color = new Float32Array(n * 4);
    this.style = new Float32Array(n * 2);
    for (let i = 0; i < capacity; i++) {
      const o = i * 4;
      this.side.set([-1, 1, -1, 1], o);
      this.end.set([0, 0, 1, 1], o);
    }
    const index = new Uint32Array(capacity * 6);
    for (let i = 0; i < capacity; i++) index.set([i * 4, i * 4 + 2, i * 4 + 1, i * 4 + 1, i * 4 + 2, i * 4 + 3], i * 6);
    const geo = new THREE.BufferGeometry();
    this.attrs = {
      aA: new THREE.BufferAttribute(this.a, 3),
      aB: new THREE.BufferAttribute(this.b, 3),
      aSide: new THREE.BufferAttribute(this.side, 1),
      aEnd: new THREE.BufferAttribute(this.end, 1),
      aColor: new THREE.BufferAttribute(this.color, 4),
      aStyle: new THREE.BufferAttribute(this.style, 2),
    };
    for (const [k, v] of Object.entries(this.attrs)) {
      if (k !== "aSide" && k !== "aEnd") v.setUsage(35048);
      geo.setAttribute(k, v);
    }
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    geo.setIndex(new THREE.BufferAttribute(index, 1));
    geo.setDrawRange(0, 0);
    this.geometry = geo;
    this.material = new THREE.ShaderMaterial({
      uniforms: { uRes: { value: resolution }, uDpr: { value: dpr } },
      vertexShader: /* glsl */ `
        attribute vec3 aA; attribute vec3 aB; attribute float aSide; attribute float aEnd; attribute vec4 aColor; attribute vec2 aStyle;
        uniform vec2 uRes; uniform float uDpr;
        varying vec4 vColor; varying float vDist; varying float vSide; varying float vDash; varying float vWidth;
        void main() {
          vec4 ca = projectionMatrix * viewMatrix * vec4(aA, 1.0);
          vec4 cb = projectionMatrix * viewMatrix * vec4(aB, 1.0);
          vec2 sa = (ca.xy / ca.w) * 0.5 * uRes;
          vec2 sb = (cb.xy / cb.w) * 0.5 * uRes;
          vec2 dir = sb - sa;
          float len = length(dir);
          dir = len > 1e-5 ? dir / len : vec2(1.0, 0.0);
          vec2 nrm = vec2(-dir.y, dir.x);
          float width = aStyle.x * uDpr + 1.5;
          vec4 c = mix(ca, cb, aEnd);
          vec2 off = nrm * aSide * width * 0.5;
          c.xy += off / (0.5 * uRes) * c.w;
          gl_Position = c;
          vColor = aColor;
          vDist = aEnd * len / uDpr;
          vSide = aSide * width * 0.5;
          vDash = aStyle.y;
          vWidth = aStyle.x * uDpr;
        }`,
      fragmentShader: /* glsl */ `
        varying vec4 vColor; varying float vDist; varying float vSide; varying float vDash; varying float vWidth;
        void main() {
          if (vDash > 0.0 && mod(vDist, vDash * 2.0) > vDash) discard;
          float edge = clamp(vWidth * 0.5 + 0.75 - abs(vSide), 0.0, 1.0);
          gl_FragColor = vec4(vColor.rgb, vColor.a * edge);
        }`,
      transparent: true,
      depthWrite: false,
    });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false;
  }
  reset() {
    this.count = 0;
  }
  push(ax, ay, az, bx, by, bz, r, g, b, alpha, width = 1, dash = 0) {
    if (this.count >= this.capacity || alpha <= 0.001) return;
    const i = this.count++;
    for (let k = 0; k < 4; k++) {
      const v = i * 4 + k;
      this.a[v * 3] = ax; this.a[v * 3 + 1] = ay; this.a[v * 3 + 2] = az;
      this.b[v * 3] = bx; this.b[v * 3 + 1] = by; this.b[v * 3 + 2] = bz;
      this.color[v * 4] = r; this.color[v * 4 + 1] = g; this.color[v * 4 + 2] = b; this.color[v * 4 + 3] = alpha;
      this.style[v * 2] = width; this.style[v * 2 + 1] = dash;
    }
  }
  commit() {
    for (const k of ["aA", "aB", "aColor", "aStyle"]) this.attrs[k].needsUpdate = true;
    this.geometry.setDrawRange(0, this.count * 6);
  }
}
