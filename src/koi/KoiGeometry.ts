import * as THREE from 'three';

/**
 * Total anatomical length of the unit Nishikigoi from snout tip (aSpine = 0)
 * to forked caudal tail tip (aSpine = 1), in world units at scale = 1.
 */
export const KOI_UNIT_LENGTH = 1.62;

/**
 * Smooth cosine-interpolated lookup across sorted [t, value] control knots.
 * Guarantees C1-continuous organic silhouettes without kinks.
 */
function sampleSmoothKnots(t: number, knots: readonly (readonly [number, number])[]): number {
  if (t <= knots[0][0]) return knots[0][1];
  const last = knots.length - 1;
  if (t >= knots[last][0]) return knots[last][1];

  for (let i = 0; i < last; i++) {
    const [t0, v0] = knots[i];
    const [t1, v1] = knots[i + 1];
    if (t <= t1) {
      const u = (t - t0) / Math.max(t1 - t0, 1e-6);
      const s = 0.5 - 0.5 * Math.cos(u * Math.PI);
      return v0 + (v1 - v0) * s;
    }
  }
  return knots[last][1];
}

/**
 * Top-down half-width profile (world units at scale = 1) along body t in [0..1]
 * (aSpine in [0..0.775]), matched to classic stately Nishikigoi proportions:
 * rounded carp snout -> broad muscular shoulders (~0.232 * L) -> graceful taper to peduncle.
 */
const BODY_WIDTH_KNOTS: readonly (readonly [number, number])[] = [
  [0.0, 0.002],
  [0.03, 0.068],
  [0.075, 0.104],
  [0.14, 0.132],
  [0.24, 0.168],
  [0.36, 0.186],
  [0.48, 0.182],
  [0.62, 0.155],
  [0.76, 0.114],
  [0.89, 0.072],
  [1.0, 0.046],
];

const BODY_TOP_KNOTS: readonly (readonly [number, number])[] = [
  [0.0, 0.006],
  [0.04, 0.056],
  [0.12, 0.098],
  [0.24, 0.130],
  [0.38, 0.142],
  [0.56, 0.128],
  [0.78, 0.084],
  [1.0, 0.044],
];

const BODY_BOTTOM_KNOTS: readonly (readonly [number, number])[] = [
  [0.0, 0.005],
  [0.04, 0.044],
  [0.12, 0.078],
  [0.24, 0.102],
  [0.38, 0.110],
  [0.56, 0.098],
  [0.78, 0.064],
  [1.0, 0.038],
];

/**
 * Generates an authentic, stately top-down 3D Japanese Nishikigoi geometry built for
 * 12-joint world-space Catmull-Rom spline skinning (`KoiMaterial.ts`).
 *
 * UV layout (`flipY = false`):
 * - `v in [0.03, 0.72]`: body dorsal & flanks (`u = 0.5` is dorsal spine; seam under belly)
 * - `v in [0.765, 0.985]`: dedicated per-fin bands:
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
  // 1. Stately Fusiform Nishikigoi Body (48 length rings x 24 radial segs)
  //    Spans aSpine in [0.0, 0.775] (rounded snout to firm caudal peduncle)
  // =========================================================================
  const lengthSegments = 48;
  const radialSegments = 24;
  const bodySpineEnd = 0.775;

  const bodyWidthAt = (t: number): number => {
    if (t <= 0) return 0.002;
    if (t < 0.075) {
      // Silky semi-elliptical carp snout contour (zero pinched beak).
      const u = t / 0.075;
      return 0.002 + 0.102 * Math.sqrt(Math.max(0, 1.0 - (1.0 - u) * (1.0 - u)));
    }
    return sampleSmoothKnots(t, BODY_WIDTH_KNOTS);
  };

  const bodyHeightAt = (t: number): { top: number; bottom: number } => {
    if (t < 0.075) {
      const u = t / 0.075;
      const s = Math.sqrt(Math.max(0, 1.0 - (1.0 - u) * (1.0 - u)));
      return {
        top: 0.006 + 0.074 * s,
        bottom: 0.005 + 0.058 * s,
      };
    }
    return {
      top: sampleSmoothKnots(t, BODY_TOP_KNOTS),
      bottom: sampleSmoothKnots(t, BODY_BOTTOM_KNOTS),
    };
  };

  const bodyStartIdx = 0;
  for (let i = 0; i <= lengthSegments; i++) {
    // Slightly denser sampling right at the rounded snout nose for a velvety curve.
    const rawT = i / lengthSegments;
    const t = rawT < 0.15 ? Math.pow(rawT / 0.15, 1.25) * 0.15 : rawT;
    const spine = t * bodySpineEnd;
    const rx = bodyWidthAt(t);
    const { top, bottom } = bodyHeightAt(t);
    const v = THREE.MathUtils.lerp(0.03, 0.72, t);

    for (let j = 0; j <= radialSegments; j++) {
      const frac = j / radialSegments;
      const theta = (frac * 2 - 1) * Math.PI;
      const sinT = Math.sin(theta);
      const cosT = Math.cos(theta);

      const x = sinT * rx;
      const y = cosT >= 0 ? cosT * top : cosT * bottom;

      const nx = sinT / Math.max(rx, 0.02);
      const ny = cosT / Math.max(cosT >= 0 ? top : bottom, 0.02);
      const nz = t < 0.07 ? 0.62 * (1 - t / 0.07) : t > 0.90 ? -0.18 : 0.0;
      const nLen = Math.hypot(nx, ny, nz) || 1;

      const u = 0.04 + frac * 0.92;
      pushVertex(x, y, 0, nx / nLen, ny / nLen, nz / nLen, u, v, spine, 0.0, 0.0, 0.0);
    }
  }

  const ringStride = radialSegments + 1;
  for (let i = 0; i < lengthSegments; i++) {
    for (let j = 0; j < radialSegments; j++) {
      const a = bodyStartIdx + i * ringStride + j;
      const b = a + ringStride;
      const c = b + 1;
      const d = a + 1;
      indices.push(a, d, b);
      indices.push(b, d, c);
    }
  }

  // Flush rounded carp snout cap (no protruding tip bump).
  const snoutTip = pushVertex(0, -0.002, 0.004, 0, 0.25, 0.97, 0.5, 0.026, 0.0, 0.0, 0.0, 0.0);
  for (let j = 0; j < radialSegments; j++) {
    indices.push(snoutTip, bodyStartIdx + j, bodyStartIdx + j + 1);
  }

  // =========================================================================
  // 2. Broad Rounded Paddle Pectoral Fins ("Tebire") & Visible Pelvic Fins
  // =========================================================================
  const addPaddleFin = (
    side: -1 | 1,
    anchorSpine: number,
    anchorX: number,
    anchorY: number,
    spanX: number,
    spineSweepBack: number,
    chordSpineLen: number,
    droopY: number,
    uvUMin: number,
    uvUMax: number,
    isPectoral: boolean,
  ) => {
    const segChord = 10;
    const segSpan = 12;
    const baseIdx = positions.length / 3;

    for (let iv = 0; iv <= segSpan; iv++) {
      const sv = iv / segSpan;

      // Smooth teardrop-paddle width envelope: widens gently from shoulder root then rounds cleanly into a smooth oval tip!
      const tipAngle = sv * Math.PI;
      const widthEnv = Math.pow(Math.sin(tipAngle * 0.88 + 0.14), 0.72);
      const bladeChord = chordSpineLen * Math.max(0.10, widthEnv);

      const centerSpine =
        anchorSpine +
        chordSpineLen * 0.44 +
        spineSweepBack * Math.pow(sv, 1.18);

      for (let iu = 0; iu <= segChord; iu++) {
        const su = iu / segChord; // 0 = leading edge, 1 = trailing edge
        const centered = su * 2 - 1; // -1 .. +1
        // Smooth elliptical rounding of the outer paddle tip without angular corners.
        const tipCurve = Math.sqrt(Math.max(0.08, 1.0 - centered * centered * 0.82));
        const spanAtSu = Math.pow(sv, 0.92) * spanX * THREE.MathUtils.lerp(1.0, tipCurve, Math.pow(sv, 1.8) * 0.32);
        const lx = side * (anchorX + spanAtSu);

        const spine = THREE.MathUtils.clamp(
          centerSpine + (su - 0.44) * bladeChord,
          0.14,
          0.95,
        );

        const camber = Math.sin(su * Math.PI) * 0.011 * sv;
        const ly = anchorY - sv * droopY + camber;

        const uvU = THREE.MathUtils.lerp(uvUMin, uvUMax, su);
        const uvV = THREE.MathUtils.lerp(0.768, 0.982, sv);
        const finMask = 0.32 + 0.68 * sv;
        const finSideAttrVal = isPectoral ? side : 0.0;

        pushVertex(lx, ly, 0, side * 0.07, 0.99, 0, uvU, uvV, spine, finMask, finSideAttrVal, sv);
      }
    }

    const stride = segChord + 1;
    for (let iv = 0; iv < segSpan; iv++) {
      for (let iu = 0; iu < segChord; iu++) {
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

  // Broad rounded paddle pectoral fins extending gracefully out from behind the gills.
  addPaddleFin(-1, 0.23, 0.140, -0.014, 0.245, 0.088, 0.150, 0.016, 0.02, 0.32, true);
  addPaddleFin(1, 0.23, 0.140, -0.014, 0.245, 0.088, 0.150, 0.016, 0.02, 0.32, true);

  // Crisp, neatly visible rounded pelvic fins peeking symmetrically from mid-body flanks.
  addPaddleFin(-1, 0.495, 0.105, -0.028, 0.096, 0.068, 0.088, 0.012, 0.68, 0.83, false);
  addPaddleFin(1, 0.495, 0.105, -0.028, 0.096, 0.068, 0.088, 0.012, 0.68, 0.83, false);

  // =========================================================================
  // 3. Crisp Forked Caudal (Tail) Fin (aSpine in [0.755, 1.0])
  // =========================================================================
  const addCaudalFin = () => {
    const segLen = 14;
    const segSpread = 14;
    const baseIdx = positions.length / 3;
    const tailStart = 0.755;
    const tailSpan = 0.245;

    for (let il = 0; il <= segLen; il++) {
      const sl = il / segLen;
      for (let is = 0; is <= segSpread; is++) {
        const ss = (is / segSpread) * 2 - 1; // -1 (left outer lobe) .. +1 (right outer lobe)
        const absS = Math.abs(ss);

        // Classic graceful V-forked Nishikigoi tail with softly rounded outer lobe tips.
        const vNotch = (1.0 - Math.pow(absS, 1.45)) * 0.34;
        const outerTipRound = Math.pow(Math.max(0, absS - 0.72) / 0.28, 2.0) * 0.09;
        const lengthFactor = 1.0 - (vNotch + outerTipRound) * Math.pow(sl, 1.15);
        const spine = THREE.MathUtils.clamp(tailStart + sl * tailSpan * lengthFactor, tailStart, 1.0);

        const rootHalfW = 0.044;
        const tipHalfW = 0.175;
        const halfSpread = THREE.MathUtils.lerp(rootHalfW, tipHalfW, Math.pow(sl, 0.86));
        const lx = halfSpread * ss;

        // Gentle vertical ribbon cup so tail catches subtle 3D light while staying crisp top-down.
        const ly = ss * (0.012 + sl * 0.026);

        const uvU = THREE.MathUtils.lerp(0.36, 0.64, is / segSpread);
        const uvV = THREE.MathUtils.lerp(0.768, 0.982, sl);
        const finMask = 0.30 + 0.70 * sl;

        pushVertex(lx, ly, 0, 0.10, 0.99, 0, uvU, uvV, spine, finMask, 0.0, sl);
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
  // 4. Delicate Dorsal Crest Ribbon (aSpine in [0.36, 0.66])
  // =========================================================================
  const addDorsalFin = () => {
    const segLen = 12;
    const segH = 4;
    const baseIdx = positions.length / 3;
    const startSpine = 0.36;
    const endSpine = 0.66;

    for (let il = 0; il <= segLen; il++) {
      const sl = il / segLen;
      const baseSpine = THREE.MathUtils.lerp(startSpine, endSpine, sl);
      const tBody = THREE.MathUtils.clamp(baseSpine / bodySpineEnd, 0, 1);
      const rootY = bodyHeightAt(tBody).top * 0.95;
      const finEnv = Math.sin(Math.pow(sl, 0.80) * Math.PI * 0.94 + 0.06);
      const finH = 0.072 * finEnv;

      for (let ih = 0; ih <= segH; ih++) {
        const sh = ih / segH;
        const ly = rootY + sh * finH;
        // Subtle lateral lean so the translucent dorsal fin crest reads cleanly from top-down.
        const lx = finEnv * sh * 0.032;
        const spine = THREE.MathUtils.clamp(baseSpine + sh * 0.028, 0.34, 0.70);
        const uvU = THREE.MathUtils.lerp(0.86, 0.98, sl);
        const uvV = THREE.MathUtils.lerp(0.768, 0.982, sh);
        // Tag aFinSide = 0.25 so the shader can give the dorsal crest a gentle wave sway!
        pushVertex(lx, ly, 0, 0.22, 0.97, 0, uvU, uvV, spine, 0.45 + 0.55 * sh, 0.25, sh);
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

  // =========================================================================
  // 5. Crisp Delicate Mouth Barbels (Whiskers)
  // =========================================================================
  const addBarbel = (side: -1 | 1) => {
    const baseIdx = positions.length / 3;
    const segs = 5;
    for (let i = 0; i <= segs; i++) {
      const s = i / segs;
      const lx = side * (0.056 + Math.pow(s, 0.88) * 0.048);
      const ly = -0.008 - s * 0.006;
      const spine = 0.018 + s * 0.026;
      const w = 0.0065 * (1 - s * 0.72);
      const uvU = 0.5 + side * 0.14;
      pushVertex(lx, ly, w, 0, 1, 0, uvU, 0.038, spine, 0.0, 0.0, s);
      pushVertex(lx, ly, -w, 0, 1, 0, uvU, 0.038, spine, 0.0, 0.0, s);
    }
    for (let i = 0; i < segs; i++) {
      const a = baseIdx + i * 2;
      indices.push(a, a + 2, a + 1);
      indices.push(a + 1, a + 2, a + 3);
    }
  };
  addBarbel(-1);
  addBarbel(1);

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
  const segLen = 22;
  const positions: number[] = [];
  const uvs: number[] = [];
  const spines: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= segLen; i++) {
    const s = i / segLen;
    let bodyW: number;
    if (s <= 0.775) {
      const t = s / 0.775;
      bodyW = sampleSmoothKnots(t, BODY_WIDTH_KNOTS) * 1.48;
    } else {
      const sl = (s - 0.775) / 0.225;
      bodyW = THREE.MathUtils.lerp(0.072, 0.225, sl);
    }
    const pectoralBoost = Math.exp(-Math.pow((s - 0.31) / 0.095, 2)) * 0.165;
    const pelvicBoost = Math.exp(-Math.pow((s - 0.55) / 0.06, 2)) * 0.045;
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
