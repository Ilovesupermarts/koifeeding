import * as THREE from 'three';

/**
 * Total anatomical length of the unit Nishikigoi from lip tip (aSpine = 0)
 * to the forked caudal lobe tips (aSpine = 1), in world units at scale = 1.
 */
export const KOI_UNIT_LENGTH = 1.78;

/** aSpine where the fusiform body ends (slender caudal peduncle). */
export const KOI_BODY_SPINE_END = 0.69;

/**
 * Resting roll (radians) of the upright caudal fin about the body axis. A real koi tail is a
 * vertical fin (upper & lower lobe); seen straight from above it would be a line, so a gentle
 * roll (animated around this value in `KoiMaterial.ts`) lets the fork read as a narrow streamer.
 */
export const KOI_CAUDAL_ROLL = 0.6;

/** aSpine where the caudal fin root starts (tucked just inside the peduncle). */
const TAIL_SPINE_START = 0.655;

/**
 * `aFinSide` part tags read by `KoiMaterial.ts`:
 * - `0.0`  body / barbels (midline)
 * - `±1.0` pectoral fins, `±0.8` pelvic fins (paddling + fold-back)
 * - `0.25` dorsal crest, `0.5` caudal fin
 * - `2.0`  mouth opening disc (scaled by `uMouthOpen`)
 * - `3.0`  eyes (glossy, no scale bump)
 */
export const KOI_PART = {
  dorsal: 0.25,
  caudal: 0.5,
  pelvic: 0.8,
  pectoral: 1.0,
  mouth: 2.0,
  eye: 3.0,
} as const;

/**
 * Mouth disc pivot in the koi's local frame (x = right, y = up, z = forward at aSpine 0).
 * `KoiMaterial.ts` scales mouth vertices about this point by `uMouthOpen`.
 */
export const KOI_MOUTH_CENTER = { y: 0.012, z: 0.002 } as const;

/**
 * Small painted UV patches (inside the unused strip between body and fin bands, v in [0.722, 0.758])
 * shared with `KoiTextureGenerator.ts`.
 */
export const KOI_DETAIL_UV = {
  eye: { u: 40 / 1024, v: 758 / 1024, r: 15 / 1024 },
  mouth: { u: 92 / 1024, v: 758 / 1024, r: 15 / 1024 },
  barbel: { u: 136 / 1024, v: 758 / 1024 },
} as const;

/**
 * Monotone cubic (Fritsch–Carlson) interpolation across sorted [t, value] knots.
 * Unlike cosine easing it has no flat spot at each knot, so silhouettes stay smooth and continuous.
 */
function sampleMonotone(t: number, knots: readonly (readonly [number, number])[]): number {
  const n = knots.length;
  if (t <= knots[0][0]) return knots[0][1];
  if (t >= knots[n - 1][0]) return knots[n - 1][1];

  let k = 0;
  while (k < n - 2 && t > knots[k + 1][0]) k++;

  const slope = (i: number): number => {
    const d = (j: number) => (knots[j + 1][1] - knots[j][1]) / (knots[j + 1][0] - knots[j][0]);
    if (i === 0) return d(0);
    if (i === n - 1) return d(n - 2);
    const d0 = d(i - 1);
    const d1 = d(i);
    if (d0 * d1 <= 0) return 0;
    return (2 * d0 * d1) / (d0 + d1); // harmonic mean keeps it monotone
  };

  const [t0, v0] = knots[k];
  const [t1, v1] = knots[k + 1];
  const h = t1 - t0;
  const u = (t - t0) / h;
  const u2 = u * u;
  const u3 = u2 * u;
  const m0 = slope(k) * h;
  const m1 = slope(k + 1) * h;
  return (
    (2 * u3 - 3 * u2 + 1) * v0 +
    (u3 - 2 * u2 + u) * m0 +
    (-2 * u3 + 3 * u2) * v1 +
    (u3 - u2) * m1
  );
}

/**
 * Top-down half-width profile (world units at scale = 1) along body t in [0..1]
 * (aSpine in [0..0.69]): rounded protruding lips -> soft lip crease -> broad head with eyes ->
 * gill plates -> full shoulders behind the pectorals -> long taper to a slender peduncle.
 */
const BODY_WIDTH_KNOTS: readonly (readonly [number, number])[] = [
  [0.05, 0.064],
  [0.075, 0.081],
  [0.1, 0.095],
  [0.15, 0.116],
  [0.22, 0.135],
  [0.33, 0.149],
  [0.45, 0.146],
  [0.58, 0.126],
  [0.72, 0.092],
  [0.86, 0.056],
  [0.95, 0.036],
  [1.0, 0.024],
];

const BODY_TOP_KNOTS: readonly (readonly [number, number])[] = [
  [0.05, 0.046],
  [0.07, 0.058],
  [0.12, 0.084],
  [0.24, 0.114],
  [0.38, 0.122],
  [0.56, 0.106],
  [0.78, 0.068],
  [0.94, 0.04],
  [1.0, 0.022],
];

const BODY_BOTTOM_KNOTS: readonly (readonly [number, number])[] = [
  [0.05, 0.04],
  [0.07, 0.05],
  [0.12, 0.068],
  [0.24, 0.09],
  [0.38, 0.096],
  [0.56, 0.084],
  [0.78, 0.052],
  [0.94, 0.032],
  [1.0, 0.018],
];

/** Length of the rounded mouth/lip cap in body-t units. */
const LIP_CAP_T = 0.05;

/** Virtual ellipse length: > LIP_CAP_T so the rounded lips meet the head with matching slope (no neck). */
const LIP_CAP_VIRTUAL_T = 0.066;
const LIP_CAP_NORM = Math.sqrt(1 - Math.pow(1 - LIP_CAP_T / LIP_CAP_VIRTUAL_T, 2));

function capRound(t: number): number {
  const u = THREE.MathUtils.clamp(t / LIP_CAP_VIRTUAL_T, 0, 1);
  return Math.sqrt(Math.max(0, 1 - (1 - u) * (1 - u))) / LIP_CAP_NORM;
}

export function koiBodyHalfWidth(t: number): number {
  if (t < LIP_CAP_T) return 0.004 + (BODY_WIDTH_KNOTS[0][1] - 0.004) * capRound(t);
  return sampleMonotone(t, BODY_WIDTH_KNOTS);
}

function bodyHeightAt(t: number): { top: number; bottom: number } {
  if (t < LIP_CAP_T) {
    const s = capRound(t);
    return {
      top: 0.004 + (BODY_TOP_KNOTS[0][1] - 0.004) * s,
      bottom: 0.004 + (BODY_BOTTOM_KNOTS[0][1] - 0.004) * s,
    };
  }
  return {
    top: sampleMonotone(t, BODY_TOP_KNOTS),
    bottom: sampleMonotone(t, BODY_BOTTOM_KNOTS),
  };
}

/**
 * Generates an authentic top-down 3D Japanese Nishikigoi geometry built for
 * 12-joint world-space Catmull-Rom spline skinning (`KoiMaterial.ts`).
 *
 * UV layout (`flipY = false`):
 * - `v in [0.03, 0.72]`: body dorsal & flanks (`u = 0.5` is dorsal spine; seam under belly)
 * - `v in [0.722, 0.758]`: tiny detail patches (eye, mouth interior, barbel) — see `KOI_DETAIL_UV`
 * - `v in [0.768, 0.982]`: dedicated per-fin bands (`v` runs fin root -> outer edge):
 *   - `u in [0.02, 0.32]`: pectoral fins ("tebire")
 *   - `u in [0.36, 0.64]`: forked caudal tail fin
 *   - `u in [0.68, 0.83]`: pelvic (ventral) fins
 *   - `u in [0.86, 0.98]`: dorsal crest fin
 */
export function createKoiGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const spineAttr: number[] = [];
  const finMaskAttr: number[] = [];
  const finSideAttr: number[] = [];
  const finSpanAttr: number[] = [];
  const indices: number[] = [];

  const pushVertex = (
    lx: number,
    ly: number,
    lz: number,
    nx: number,
    ny: number,
    nz: number,
    u: number,
    v: number,
    spine: number,
    finMask: number,
    finSide: number,
    finSpan: number,
  ): number => {
    const idx = positions.length / 3;
    positions.push(lx, ly, lz);
    normals.push(nx, ny, nz);
    uvs.push(u, v);
    spineAttr.push(spine);
    finMaskAttr.push(finMask);
    finSideAttr.push(finSide);
    finSpanAttr.push(finSpan);
    return idx;
  };

  // =========================================================================
  // 1. Fusiform Nishikigoi Body (60 length rings x 28 radial segs)
  //    Spans aSpine in [0.0, 0.69] (rounded lips to slender caudal peduncle)
  // =========================================================================
  const lengthSegments = 60;
  const radialSegments = 28;

  for (let i = 0; i <= lengthSegments; i++) {
    // Denser rings around the lips & head so the mouth and eye region stay velvety round.
    const rawT = i / lengthSegments;
    const t = rawT < 0.2 ? Math.pow(rawT / 0.2, 1.45) * 0.2 : rawT;
    const spine = t * KOI_BODY_SPINE_END;
    const rx = koiBodyHalfWidth(t);
    const { top, bottom } = bodyHeightAt(t);
    const v = THREE.MathUtils.lerp(0.03, 0.72, t);

    for (let j = 0; j <= radialSegments; j++) {
      const frac = j / radialSegments;
      const theta = (frac * 2 - 1) * Math.PI;
      const sinT = Math.sin(theta);
      const cosT = Math.cos(theta);
      // Slightly squared-off upper cross-section: koi have a broad, flat-topped back & forehead.
      const sx = Math.sign(sinT) * Math.pow(Math.abs(sinT), cosT >= 0 ? 0.86 : 1.0);
      const x = sx * rx;
      const y = cosT >= 0 ? cosT * top : cosT * bottom;
      const u = 0.04 + frac * 0.92;
      // Normals are computed from the real 3D surface below.
      pushVertex(x, y, 0, 0, 1, 0, u, v, spine, 0.0, 0.0, 0.0);
    }
  }

  const ringStride = radialSegments + 1;
  for (let i = 0; i < lengthSegments; i++) {
    for (let j = 0; j < radialSegments; j++) {
      const a = i * ringStride + j;
      const b = a + ringStride;
      const c = b + 1;
      const d = a + 1;
      indices.push(a, d, b);
      indices.push(b, d, c);
    }
  }

  // Soft rounded lip cap.
  const lipTip = pushVertex(0, 0.001, 0.0015, 0, 0, 1, 0.5, 0.028, 0.0, 0.0, 0.0, 0.0);
  for (let j = 0; j < radialSegments; j++) {
    indices.push(lipTip, j, j + 1);
  }
  const bodyVertexCount = positions.length / 3;
  const bodyIndexCount = indices.length;

  // Smooth outward normals computed from the true 3D body surface (z_local = lz - aSpine * L).
  {
    const acc = new Float32Array(bodyVertexCount * 3);
    const p = (idx: number) =>
      new THREE.Vector3(
        positions[idx * 3],
        positions[idx * 3 + 1],
        positions[idx * 3 + 2] - spineAttr[idx] * KOI_UNIT_LENGTH,
      );
    const e1 = new THREE.Vector3();
    const e2 = new THREE.Vector3();
    for (let k = 0; k < bodyIndexCount; k += 3) {
      const ia = indices[k];
      const ib = indices[k + 1];
      const ic = indices[k + 2];
      const pa = p(ia);
      e1.subVectors(p(ib), pa);
      e2.subVectors(p(ic), pa);
      const fn = new THREE.Vector3().crossVectors(e1, e2);
      for (const idx of [ia, ib, ic]) {
        acc[idx * 3] += fn.x;
        acc[idx * 3 + 1] += fn.y;
        acc[idx * 3 + 2] += fn.z;
      }
    }
    // Orient outward: the dorsal midline (u = 0.5) of a mid-body ring must point up.
    const probe = Math.floor(lengthSegments / 2) * ringStride + radialSegments / 2;
    const flip = acc[probe * 3 + 1] < 0 ? -1 : 1;
    for (let idx = 0; idx < bodyVertexCount; idx++) {
      const n = new THREE.Vector3(acc[idx * 3], acc[idx * 3 + 1], acc[idx * 3 + 2]);
      if (n.lengthSq() < 1e-12) n.set(0, 0, 1);
      n.normalize().multiplyScalar(flip);
      normals[idx * 3] = n.x;
      normals[idx * 3 + 1] = n.y;
      normals[idx * 3 + 2] = n.z;
    }
    // Seam rings share position: average their normals so the belly seam stays invisible.
    for (let i = 0; i <= lengthSegments; i++) {
      const a = i * ringStride;
      const b = a + radialSegments;
      for (let c = 0; c < 3; c++) {
        const avg = 0.5 * (normals[a * 3 + c] + normals[b * 3 + c]);
        normals[a * 3 + c] = avg;
        normals[b * 3 + c] = avg;
      }
    }
  }

  // =========================================================================
  // 2. Bead-like Side-set Eyes (protrude just past the head outline, visible from above)
  // =========================================================================
  const eyeT = 0.098;
  const eyeSpine = eyeT * KOI_BODY_SPINE_END;
  const eyeRadius = 0.021;
  const addEye = (side: -1 | 1) => {
    const headW = koiBodyHalfWidth(eyeT);
    const { top } = bodyHeightAt(eyeT);
    const cx = side * (headW - eyeRadius * 0.38);
    const cy = top * 0.34;
    // Gaze direction (outward, a little up & forward) defines where the pupil is painted.
    const gaze = new THREE.Vector3(side * 0.72, 0.62, 0.22).normalize();
    const g1 = new THREE.Vector3(0, 1, 0).cross(gaze).normalize();
    const g2 = new THREE.Vector3().crossVectors(gaze, g1).normalize();
    const { u: eu, v: ev, r: er } = KOI_DETAIL_UV.eye;

    const latSegs = 12;
    const lonSegs = 18;
    const base = positions.length / 3;
    for (let a = 0; a <= latSegs; a++) {
      const phi = (a / latSegs) * Math.PI;
      for (let b = 0; b <= lonSegs; b++) {
        const lam = (b / lonSegs) * Math.PI * 2;
        const n = new THREE.Vector3(Math.sin(phi) * Math.cos(lam), Math.cos(phi), Math.sin(phi) * Math.sin(lam));
        const lx = cx + n.x * eyeRadius;
        const ly = cy + n.y * eyeRadius;
        // Longitudinal offset expressed along the spine so the eye bends with the head.
        const spine = Math.max(0.0, eyeSpine - (n.z * eyeRadius) / KOI_UNIT_LENGTH);

        const along = THREE.MathUtils.clamp(n.dot(gaze), -1, 1);
        const ang = Math.acos(along) / (Math.PI * 0.55);
        const r = Math.min(1, ang);
        const tangent = n.clone().addScaledVector(gaze, -along);
        const tl = tangent.length();
        const du = tl > 1e-5 ? tangent.dot(g1) / tl : 0;
        const dv = tl > 1e-5 ? tangent.dot(g2) / tl : 0;
        pushVertex(
          lx,
          ly,
          0,
          n.x,
          n.y,
          n.z,
          eu + du * r * er,
          ev + dv * r * er,
          spine,
          0.0,
          KOI_PART.eye,
          0.0,
        );
      }
    }
    const stride = lonSegs + 1;
    for (let a = 0; a < latSegs; a++) {
      for (let b = 0; b < lonSegs; b++) {
        const i0 = base + a * stride + b;
        const i1 = i0 + stride;
        indices.push(i0, i1, i0 + 1);
        indices.push(i1, i1 + 1, i0 + 1);
      }
    }
  };
  addEye(-1);
  addEye(1);

  // =========================================================================
  // 3. Mouth Opening Disc (collapses to a point when closed; opens into a dark "O" when gulping)
  // =========================================================================
  {
    const segs = 16;
    const rx = 0.034;
    const ry = 0.028;
    const tilt = THREE.MathUtils.degToRad(58);
    const e2y = Math.cos(tilt);
    const e2z = -Math.sin(tilt);
    const nY = Math.sin(tilt);
    const nZ = Math.cos(tilt);
    const { u: mu, v: mv, r: mr } = KOI_DETAIL_UV.mouth;
    const center = pushVertex(
      0,
      KOI_MOUTH_CENTER.y,
      KOI_MOUTH_CENTER.z,
      0,
      nY,
      nZ,
      mu,
      mv,
      0.0,
      0.0,
      KOI_PART.mouth,
      0.0,
    );
    for (let k = 0; k <= segs; k++) {
      const a = (k / segs) * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      pushVertex(
        ca * rx,
        KOI_MOUTH_CENTER.y + sa * ry * e2y,
        KOI_MOUTH_CENTER.z + sa * ry * e2z,
        0,
        nY,
        nZ,
        mu + ca * mr,
        mv + sa * mr,
        0.0,
        0.0,
        KOI_PART.mouth,
        1.0,
      );
    }
    for (let k = 0; k < segs; k++) {
      indices.push(center, center + 1 + k, center + 2 + k);
    }
  }

  // =========================================================================
  // 4. Mouth Barbels (whiskers) sweeping forward-outward from the lip corners
  // =========================================================================
  const addBarbel = (side: -1 | 1) => {
    const baseIdx = positions.length / 3;
    const segs = 7;
    const startT = 0.03;
    const spine = startT * KOI_BODY_SPINE_END;
    const x0 = koiBodyHalfWidth(startT) * 0.86;
    const { u: bu, v: bv } = KOI_DETAIL_UV.barbel;
    for (let i = 0; i <= segs; i++) {
      const s = i / segs;
      // Curving whisker: starts forward-outward, then droops slightly back at the tip.
      const px = side * (x0 + 0.03 * s + 0.018 * s * s);
      const pz = 0.05 * s - 0.012 * s * s; // forward offset (lz)
      const py = -0.012 - 0.008 * s;
      const dx = side * (0.03 + 0.036 * s);
      const dz = 0.05 - 0.024 * s;
      const dl = Math.hypot(dx, dz) || 1;
      const w = 0.0052 * (1 - s * 0.72);
      const ox = (-dz / dl) * w;
      const oz = (dx / dl) * w;
      pushVertex(px + ox, py, pz + oz, 0, 1, 0, bu, bv, spine, 0.0, 0.0, s);
      pushVertex(px - ox, py, pz - oz, 0, 1, 0, bu, bv, spine, 0.0, 0.0, s);
    }
    for (let i = 0; i < segs; i++) {
      const a = baseIdx + i * 2;
      indices.push(a, a + 2, a + 1);
      indices.push(a + 1, a + 2, a + 3);
    }
  };
  addBarbel(-1);
  addBarbel(1);

  // =========================================================================
  // 5. Fan-shaped Pectoral ("Tebire") & Pelvic Fins with radiating rays
  // =========================================================================
  const addFanFin = (
    side: -1 | 1,
    anchorT: number,
    rootChord: number,
    span: number,
    angleLead: number,
    angleTrail: number,
    droopY: number,
    uvUMin: number,
    uvUMax: number,
    partTag: number,
  ) => {
    const segRays = 14;
    const segSpan = 12;
    const baseIdx = positions.length / 3;
    const anchorSpine = anchorT * KOI_BODY_SPINE_END;
    const anchorX = koiBodyHalfWidth(anchorT) * 0.72;
    const anchorY = -bodyHeightAt(anchorT).bottom * 0.42;

    for (let iv = 0; iv <= segSpan; iv++) {
      const sv = iv / segSpan; // 0 = root, 1 = outer edge
      for (let iu = 0; iu <= segRays; iu++) {
        const su = iu / segRays; // 0 = leading ray, 1 = trailing ray
        const theta = THREE.MathUtils.lerp(angleLead, angleTrail, su);
        // Broad, rounded fan edge: long leading rays, softly shortening trailing rays.
        const edge = (0.6 + 0.4 * Math.pow(Math.sin(Math.PI * (0.06 + 0.86 * su)), 0.75)) * (1.0 - 0.16 * su * su);
        const rayLen = span * edge * Math.pow(sv, 0.96);
        const rootBack = (su - 0.5) * rootChord * (1.0 - sv * 0.6);

        const lx = side * (anchorX + rayLen * Math.cos(theta));
        const back = rootBack + rayLen * Math.sin(theta);
        const spine = THREE.MathUtils.clamp(anchorSpine + back / KOI_UNIT_LENGTH, 0.04, 0.98);
        // Gentle cupped membrane so the fan catches light between its rays.
        const camber = Math.sin(su * Math.PI) * 0.010 * sv + Math.sin(su * Math.PI * 7.0) * 0.0018 * sv;
        const ly = anchorY - sv * droopY + camber;

        const uvU = THREE.MathUtils.lerp(uvUMin, uvUMax, su);
        const uvV = THREE.MathUtils.lerp(0.768, 0.982, sv);
        const finMask = 0.32 + 0.68 * sv;
        pushVertex(lx, ly, 0, side * 0.08, 0.99, 0, uvU, uvV, spine, finMask, side * partTag, sv);
      }
    }

    const stride = segRays + 1;
    for (let iv = 0; iv < segSpan; iv++) {
      for (let iu = 0; iu < segRays; iu++) {
        const a = baseIdx + iv * stride + iu;
        const b = a + stride;
        const c = b + 1;
        const d = a + 1;
        if (side > 0) {
          indices.push(a, b, d);
          indices.push(b, c, d);
        } else {
          indices.push(a, d, b);
          indices.push(b, d, c);
        }
      }
    }
  };

  // Large rounded pectoral fans splaying out right behind the gill plates.
  addFanFin(-1, 0.205, 0.05, 0.265, 0.42, 1.42, 0.012, 0.02, 0.32, KOI_PART.pectoral);
  addFanFin(1, 0.205, 0.05, 0.265, 0.42, 1.42, 0.012, 0.02, 0.32, KOI_PART.pectoral);

  // Smaller pelvic fans peeking out from the mid-body flanks.
  addFanFin(-1, 0.54, 0.03, 0.125, 0.55, 1.38, 0.010, 0.68, 0.83, KOI_PART.pelvic);
  addFanFin(1, 0.54, 0.03, 0.125, 0.55, 1.38, 0.010, 0.68, 0.83, KOI_PART.pelvic);

  // =========================================================================
  // 6. Long, Deeply Forked Flowing Caudal (Tail) Fin (aSpine in [0.655, 1.0])
  //    Built UPRIGHT: local y holds the signed vertical lobe height (+ upper lobe, - lower lobe).
  //    The shader rolls it about the body axis and adds the lagging flutter.
  // =========================================================================
  const addCaudalFin = () => {
    const segLen = 22;
    const segSpread = 28;
    const baseIdx = positions.length / 3;
    const tailSpan = 1.0 - TAIL_SPINE_START;

    for (let il = 0; il <= segLen; il++) {
      const sl = il / segLen;
      for (let is = 0; is <= segSpread; is++) {
        const ss = (is / segSpread) * 2 - 1; // -1 (lower lobe edge) .. +1 (upper lobe edge)
        const a = Math.abs(ss);

        // Trailing-edge profile: deep, gently curved V-notch rising to long, softly pointed lobes.
        let lengthFactor: number;
        if (a <= 0.8) {
          const s = a / 0.8;
          lengthFactor = 0.6 + 0.4 * (0.5 * Math.pow(s, 1.15) + 0.5 * (1 - Math.pow(1 - s, 2.0)));
        } else {
          const s = (a - 0.8) / 0.2;
          lengthFactor = 1.0 - 0.13 * s * s;
        }

        // Each column is a straight fin ray fanning out from the peduncle.
        const r = sl * lengthFactor;
        const spine = TAIL_SPINE_START + r * tailSpan;
        // Vertical half-height: slender at the peduncle, opening to tall swept-back lobes.
        const halfSpread = 0.03 + 0.17 * Math.pow(r, 0.85);
        // Lobes flare apart toward their tips like silk streamers.
        const flare = Math.sign(ss) * 0.026 * r * r * Math.pow(a, 1.5);
        const ly = ss * halfSpread + flare;
        // Slight lateral cup of the membrane (lobe edges curl the same way) so it catches light.
        const lx = a * a * r * 0.012;

        const uvU = THREE.MathUtils.lerp(0.36, 0.64, is / segSpread);
        const uvV = THREE.MathUtils.lerp(0.768, 0.982, sl);
        const finMask = 0.3 + 0.7 * sl;

        pushVertex(lx, ly, 0, 0.32, 0.95, 0, uvU, uvV, spine, finMask, KOI_PART.caudal, r);
      }
    }

    const stride = segSpread + 1;
    for (let il = 0; il < segLen; il++) {
      for (let is = 0; is < segSpread; is++) {
        const a = baseIdx + il * stride + is;
        const b = a + stride;
        const c = b + 1;
        const d = a + 1;
        indices.push(a, b, d);
        indices.push(b, c, d);
      }
    }
  };
  addCaudalFin();

  // =========================================================================
  // 7. Delicate Dorsal Crest Ribbon (body t in [0.40, 0.80])
  // =========================================================================
  const addDorsalFin = () => {
    const segLen = 14;
    const segH = 4;
    const baseIdx = positions.length / 3;
    const startT = 0.4;
    const endT = 0.8;

    for (let il = 0; il <= segLen; il++) {
      const sl = il / segLen;
      const tBody = THREE.MathUtils.lerp(startT, endT, sl);
      const baseSpine = tBody * KOI_BODY_SPINE_END;
      const rootY = bodyHeightAt(tBody).top * 0.95;
      const finEnv = Math.sin(Math.pow(sl, 0.8) * Math.PI * 0.94 + 0.06);
      const finH = 0.05 * finEnv;

      for (let ih = 0; ih <= segH; ih++) {
        const sh = ih / segH;
        const ly = rootY + sh * finH;
        // Subtle lateral lean so the translucent dorsal crest reads cleanly from top-down.
        const lx = finEnv * sh * 0.01;
        const spine = THREE.MathUtils.clamp(baseSpine + sh * 0.026, 0.25, 0.64);
        const uvU = THREE.MathUtils.lerp(0.86, 0.98, sl);
        const uvV = THREE.MathUtils.lerp(0.768, 0.982, sh);
        pushVertex(lx, ly, 0, 0.22, 0.97, 0, uvU, uvV, spine, 0.45 + 0.55 * sh, KOI_PART.dorsal, sh);
      }
    }

    const stride = segH + 1;
    for (let il = 0; il < segLen; il++) {
      for (let ih = 0; ih < segH; ih++) {
        const a = baseIdx + il * stride + ih;
        const b = a + stride;
        const c = b + 1;
        const d = a + 1;
        indices.push(a, b, d);
        indices.push(b, c, d);
      }
    }
  };
  addDorsalFin();

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('aSpine', new THREE.Float32BufferAttribute(spineAttr, 1));
  geometry.setAttribute('aFinMask', new THREE.Float32BufferAttribute(finMaskAttr, 1));
  geometry.setAttribute('aFinSide', new THREE.Float32BufferAttribute(finSideAttr, 1));
  geometry.setAttribute('aFinSpan', new THREE.Float32BufferAttribute(finSpanAttr, 1));
  geometry.setIndex(indices);

  return geometry;
}

/**
 * Generates a matching curved pond-bed shadow ribbon sharing `aSpine`
 * so each koi's underwater shadow bends in exact synchrony with its flexible spine.
 */
export function createKoiShadowGeometry(): THREE.BufferGeometry {
  const segLen = 28;
  const positions: number[] = [];
  const uvs: number[] = [];
  const spines: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= segLen; i++) {
    const s = i / segLen;
    let bodyW: number;
    if (s <= KOI_BODY_SPINE_END) {
      bodyW = koiBodyHalfWidth(s / KOI_BODY_SPINE_END) * 1.4;
    } else {
      const sl = (s - KOI_BODY_SPINE_END) / (1 - KOI_BODY_SPINE_END);
      // Upright tail casts only a narrow streak of shadow that fades toward the forked tips.
      bodyW = THREE.MathUtils.lerp(0.05, 0.11, sl);
    }
    const pectoralBoost = Math.exp(-Math.pow((s - 0.2) / 0.07, 2)) * 0.17;
    const pelvicBoost = Math.exp(-Math.pow((s - 0.41) / 0.04, 2)) * 0.05;
    const halfW = bodyW + pectoralBoost + pelvicBoost;

    positions.push(-halfW, 0, 0);
    uvs.push(0, s);
    spines.push(s);

    positions.push(halfW, 0, 0);
    uvs.push(1, s);
    spines.push(s);
  }

  for (let i = 0; i < segLen; i++) {
    const a = i * 2;
    indices.push(a, a + 1, a + 2);
    indices.push(a + 1, a + 3, a + 2);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aSpine', new THREE.Float32BufferAttribute(spines, 1));
  geo.setIndex(indices);
  return geo;
}
