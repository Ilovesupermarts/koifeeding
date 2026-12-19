import * as THREE from 'three';

/**
 * Total anatomical length of the streamlined unit Nishikigoi from snout tip (aSpine = 0)
 * to forked caudal tail tip (aSpine = 1), in world units at scale = 1.
 */
export const KOI_UNIT_LENGTH = 1.62;

/**
 * Generates an anatomically streamlined, fusiform 3D Japanese Nishikigoi geometry built for
 * 12-joint world-space Catmull-Rom spline skinning (`KoiMaterial.ts`).
 *
 * Proportions follow classic top-down Gosanke koi hydrofoil lines:
 * - Tapered, smoothly rounded snout (never blunt/stubby)
 * - Sleek athletic shoulders peaking around 31% of body length (~0.21 width-to-body ratio)
 * - Long, graceful tapering tail peduncle flowing into a delicate forked caudal ribbon
 * - Swept-back teardrop pectoral fins tucked smoothly into the shoulder contour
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
  // 1. Streamlined Fusiform Nishikigoi Body (40 length rings x 20 radial segs)
  //    Spans aSpine in [0.0, 0.75] (snout to slender caudal peduncle)
  // =========================================================================
  const lengthSegments = 40;
  const radialSegments = 20;
  const bodySpineEnd = 0.75;

  /** Streamlined top-down koi half-width profile (tapered snout -> sleek shoulders -> long peduncle). */
  const bodyWidthAt = (t: number): number => {
    if (t <= 0) return 0.003;
    // Smooth tapered conical-rounded carp snout reaching full sleek shoulder width at t ≈ 0.31.
    const nose = Math.pow(Math.sin(Math.min(t / 0.32, 1) * Math.PI * 0.5), 0.90);
    // Long continuous hydrofoil taper from shoulders through muscular rear into slender peduncle.
    let rear = 1.0;
    if (t > 0.31) {
      const u = (t - 0.31) / 0.69;
      rear = Math.pow(1.0 - u * 0.89, 1.52);
    }
    return Math.max(0.016, 0.132 * nose * rear);
  };

  /** Dorsal (+Y) and ventral (-Y) height profile for plump yet sleek hydrofoil cross-section. */
  const bodyHeightAt = (t: number): { top: number; bottom: number } => {
    const nose = Math.pow(Math.sin(Math.min(t / 0.36, 1) * Math.PI * 0.5), 0.88);
    let rear = 1.0;
    if (t > 0.34) {
      const u = (t - 0.34) / 0.66;
      rear = Math.pow(1.0 - u * 0.84, 1.32);
    }
    return {
      top: Math.max(0.022, 0.124 * nose * rear),
      bottom: Math.max(0.018, 0.102 * nose * rear),
    };
  };

  const bodyStartIdx = 0;
  for (let i = 0; i <= lengthSegments; i++) {
    const t = i / lengthSegments;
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
      const nz = t < 0.10 ? 0.72 * (1 - t / 0.10) : t > 0.88 ? -0.18 : 0.0;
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

  // Sleek rounded snout tip cap.
  const snoutTip = pushVertex(0, -0.004, 0.016, 0, 0.14, 1, 0.5, 0.022, 0.0, 0.0, 0.0, 0.0);
  for (let j = 0; j < radialSegments; j++) {
    indices.push(snoutTip, bodyStartIdx + j, bodyStartIdx + j + 1);
  }

  // =========================================================================
  // 2. Sleek Swept-Back Pectoral Fins ("Tebire") & Subtle Tucked Pelvic Fins
  // =========================================================================
  const addLateralFin = (
    side: -1 | 1,
    anchorSpine: number,
    anchorX: number,
    anchorY: number,
    spanX: number,
    spineSweepBack: number,
    chordSpineLen: number,
    droopY: number,
  ) => {
    const segChord = 7;
    const segSpan = 8;
    const baseIdx = positions.length / 3;

    for (let iv = 0; iv <= segSpan; iv++) {
      const sv = iv / segSpan;
      // Sleek swept teardrop-fan profile: tapered tip curving smoothly backward along the flanks.
      const widthEnvelope = Math.sin(Math.pow(sv, 0.78) * Math.PI * 0.92 + 0.08);
      const lx = side * (anchorX + Math.pow(sv, 0.92) * spanX);

      for (let iu = 0; iu <= segChord; iu++) {
        const su = iu / segChord;
        const leadSpine = anchorSpine + spineSweepBack * Math.pow(sv, 1.18);
        const trailSpine =
          anchorSpine + chordSpineLen * (0.42 + 0.62 * widthEnvelope) + spineSweepBack * sv * 0.82;
        const spine = THREE.MathUtils.clamp(THREE.MathUtils.lerp(leadSpine, trailSpine, su), 0.14, 0.95);

        const camber = Math.sin(su * Math.PI) * 0.010 * sv;
        const ly = anchorY - sv * droopY + camber;

        const uvU = 0.06 + su * 0.88;
        const uvV = THREE.MathUtils.lerp(0.765, 0.99, sv);
        const finMask = 0.30 + 0.70 * sv;

        pushVertex(lx, ly, 0, side * 0.08, 0.99, 0, uvU, uvV, spine, finMask, side, sv);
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

  // Streamlined, gracefully swept-back pectoral fins hugging the shoulder contour cleanly.
  addLateralFin(-1, 0.23, 0.072, -0.022, 0.188, 0.145, 0.105, 0.024);
  addLateralFin(1, 0.23, 0.072, -0.022, 0.188, 0.145, 0.105, 0.024);

  // Subtle tucked pelvic fins barely peeking out during tight turns.
  addLateralFin(-1, 0.45, 0.040, -0.058, 0.068, 0.082, 0.058, 0.022);
  addLateralFin(1, 0.45, 0.040, -0.058, 0.068, 0.082, 0.058, 0.022);

  // =========================================================================
  // 3. Flowing Forked Caudal (Tail) Fin (aSpine in [0.73, 1.0])
  // =========================================================================
  const addCaudalFin = () => {
    const segLen = 12;
    const segSpread = 10;
    const baseIdx = positions.length / 3;
    const tailStart = 0.73;
    const tailSpan = 0.27;

    for (let il = 0; il <= segLen; il++) {
      const sl = il / segLen;
      for (let is = 0; is <= segSpread; is++) {
        const ss = (is / segSpread) * 2 - 1;
        const absS = Math.abs(ss);

        // Graceful streamlined forked koi tail notch with slender flowing lobes.
        const forkNotch = 1.0 - (1.0 - absS * absS) * 0.30 * Math.pow(sl, 1.25);
        const spine = THREE.MathUtils.clamp(tailStart + sl * tailSpan * forkNotch, tailStart, 1.0);

        const verticalFlare = 0.018 + Math.pow(sl, 0.88) * 0.105;
        const ribbonFlareX = Math.pow(sl, 1.02) * 0.112 * ss;

        const ly = ss * verticalFlare * 0.52;
        const lx = ribbonFlareX;

        const uvU = 0.06 + (is / segSpread) * 0.88;
        const uvV = THREE.MathUtils.lerp(0.765, 0.995, sl);
        const finMask = 0.28 + 0.72 * sl;

        pushVertex(lx, ly, 0, 0.12, 0.99, 0, uvU, uvV, spine, finMask, 0.0, sl);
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
  // 4. Translucent Dorsal Crest Ribbon (aSpine in [0.32, 0.59])
  // =========================================================================
  const addDorsalFin = () => {
    const segLen = 10;
    const segH = 4;
    const baseIdx = positions.length / 3;
    const startSpine = 0.32;
    const endSpine = 0.59;

    for (let il = 0; il <= segLen; il++) {
      const sl = il / segLen;
      const baseSpine = THREE.MathUtils.lerp(startSpine, endSpine, sl);
      const tBody = baseSpine / bodySpineEnd;
      const rootY = bodyHeightAt(THREE.MathUtils.clamp(tBody, 0, 1)).top * 0.94;
      const finH = 0.088 * Math.sin(Math.pow(sl, 0.78) * Math.PI * 0.92 + 0.08);

      for (let ih = 0; ih <= segH; ih++) {
        const sh = ih / segH;
        const ly = rootY + sh * finH;
        const lx = Math.sin(sl * Math.PI) * sh * 0.015;
        const spine = THREE.MathUtils.clamp(baseSpine + sh * 0.032, 0.30, 0.65);
        const uvU = 0.08 + sl * 0.84;
        const uvV = THREE.MathUtils.lerp(0.77, 0.98, sh);
        pushVertex(lx, ly, 0, 0.18, 0.98, 0, uvU, uvV, spine, 0.42 + 0.58 * sh, 0.0, sh);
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
  // 5. Delicate Mouth Barbels (Whiskers)
  // =========================================================================
  const addBarbel = (side: -1 | 1) => {
    const baseIdx = positions.length / 3;
    const segs = 4;
    for (let i = 0; i <= segs; i++) {
      const s = i / segs;
      const lx = side * (0.032 + s * 0.034);
      const ly = -0.014 - s * 0.008;
      const spine = 0.022 + s * 0.030;
      const w = 0.0045 * (1 - s * 0.65);
      pushVertex(lx, ly, w, 0, 1, 0, 0.5, 0.045, spine, 0.18, side, s);
      pushVertex(lx, ly, -w, 0, 1, 0, 0.5, 0.045, spine, 0.18, side, s);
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
 * Generates a streamlined curved pond-bed shadow ribbon sharing `aSpine`
 * so each koi's underwater shadow bends in exact synchrony with its flexible spine.
 */
export function createKoiShadowGeometry(): THREE.BufferGeometry {
  const segLen = 20;
  const positions: number[] = [];
  const uvs: number[] = [];
  const spines: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= segLen; i++) {
    const s = i / segLen;
    const bodyW =
      s < 0.31
        ? Math.pow(Math.sin((s / 0.31) * Math.PI * 0.5), 0.88) * 0.23
        : s < 0.75
          ? Math.max(0.04, 0.23 * Math.pow(1 - (s - 0.31) / 0.50, 1.38))
          : 0.06 + (s - 0.75) * 0.34;
    const pectoralBoost = Math.exp(-Math.pow((s - 0.29) / 0.11, 2)) * 0.11;
    const halfW = bodyW + pectoralBoost;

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
