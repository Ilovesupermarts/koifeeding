import * as THREE from 'three';

/**
 * Total anatomical length of the unit koi mesh from snout tip (aSpine = 0)
 * to forked caudal tail tip (aSpine = 1), in world units at scale = 1.
 */
export const KOI_UNIT_LENGTH = 1.44;

/**
 * Generates a high-detail procedural 3D Nishikigoi geometry built specifically for
 * 12-joint world-space spline skinning (`KoiMaterial.ts`).
 *
 * Vertex layout contract:
 * - `position`: `(localX, localY, localZOffset)` where `localX` is lateral cross-section offset,
 *   `localY` is dorsal/ventral offset, and `localZOffset` is `0` for body vertices (longitudinal
 *   placement comes directly from `aSpine` evaluated along the 12-joint world spine curve).
 * - `aSpine`: `0.0` (snout tip) -> `1.0` (trailing tip of caudal tail fin)
 * - `aFinMask`: `0.0` (opaque scaled body) -> `1.0` (gossamer translucent fin membrane)
 * - `aFinSide`: `-1.0` (left pectoral/pelvic), `+1.0` (right pectoral/pelvic), `0.0` (midline/caudal/dorsal)
 * - `aFinSpan`: `0.0` (fin root) -> `1.0` (outer trailing fin edge; drives braking flare & drag lag)
 *
 * UV Layout (shared with `KoiTextureGenerator.ts`, `flipY = false`):
 * - Body: u in [0.04, 0.96] (u = 0.5 dorsal midline, belly seam hidden underneath), v in [0.03, 0.72]
 * - Fins: u in [0.06, 0.94], v in [0.76, 0.99] (0.76 root -> 0.99 gossamer edge)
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
  // 1. Sleek, Plump Nishikigoi Body (36 longitudinal rings x 20 radial segments)
  //    Spans aSpine in [0.0, 0.72] (snout to caudal peduncle)
  // =========================================================================
  const lengthSegments = 36;
  const radialSegments = 20;
  const bodySpineEnd = 0.72;

  /** Authentic top-down carp/koi half-width profile (broad graceful shoulders, long sleek taper). */
  const bodyWidthAt = (t: number): number => {
    if (t <= 0) return 0.004;
    // Rounded carp snout swelling smoothly to widest point at t ≈ 0.28, then sleek long taper.
    const front = Math.pow(Math.sin(Math.min(t / 0.29, 1) * Math.PI * 0.5), 0.68);
    const taper = t < 0.27 ? 1.0 : Math.pow(1.0 - (t - 0.27) / 0.77, 1.48);
    return Math.max(0.015, 0.152 * front * taper);
  };

  /** Dorsal (+Y) and ventral (-Y) height profile for plump 3D cylindrical volume. */
  const bodyHeightAt = (t: number): { top: number; bottom: number } => {
    const front = Math.pow(Math.sin(Math.min(t / 0.34, 1) * Math.PI * 0.5), 0.74);
    const taper = t < 0.31 ? 1.0 : Math.pow(1.0 - (t - 0.31) / 0.73, 1.32);
    return {
      top: Math.max(0.022, 0.132 * front * taper),
      bottom: Math.max(0.018, 0.108 * front * taper),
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
      // theta: -PI (belly left seam) -> 0 (dorsal spine ridge) -> +PI (belly right seam).
      const frac = j / radialSegments;
      const theta = (frac * 2 - 1) * Math.PI;
      const sinT = Math.sin(theta);
      const cosT = Math.cos(theta);

      const x = sinT * rx;
      const y = cosT >= 0 ? cosT * top : cosT * bottom;

      const nx = sinT / Math.max(rx, 0.02);
      const ny = cosT / Math.max(cosT >= 0 ? top : bottom, 0.02);
      const nz = t < 0.09 ? 0.65 * (1 - t / 0.09) : t > 0.88 ? -0.2 : 0.0;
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

  // Smooth rounded snout cap.
  const snoutTip = pushVertex(0, -0.004, 0.012, 0, 0.15, 1, 0.5, 0.025, 0.0, 0.0, 0.0, 0.0);
  for (let j = 0; j < radialSegments; j++) {
    indices.push(snoutTip, bodyStartIdx + j, bodyStartIdx + j + 1);
  }

  // =========================================================================
  // 2. Delicate Swept-Back Pectoral Fins ("Tebire") & Subtle Tucked Pelvic Fins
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
    const segChord = 7; // 0 = leading bony ray -> 1 = soft gossamer trailing edge
    const segSpan = 8;  // 0 = shoulder root -> 1 = rounded outer fan tip
    const baseIdx = positions.length / 3;

    for (let iv = 0; iv <= segSpan; iv++) {
      const sv = iv / segSpan;
      // Graceful botanical fan silhouette: leading edge arcs gently, outer edge rounds smoothly.
      const widthEnvelope = Math.sin(Math.pow(sv, 0.72) * Math.PI * 0.88 + 0.12);
      const lx = side * (anchorX + sv * spanX);

      for (let iu = 0; iu <= segChord; iu++) {
        const su = iu / segChord;
        const leadSpine = anchorSpine + spineSweepBack * Math.pow(sv, 1.25);
        const trailSpine =
          anchorSpine + chordSpineLen * (0.45 + 0.65 * widthEnvelope) + spineSweepBack * sv * 0.75;
        const spine = THREE.MathUtils.clamp(THREE.MathUtils.lerp(leadSpine, trailSpine, su), 0.12, 0.94);

        // Soft organic camber so light catches the delicate fin membrane cleanly.
        const camber = Math.sin(su * Math.PI) * 0.012 * sv;
        const ly = anchorY - sv * droopY + camber;

        const uvU = 0.06 + su * 0.88;
        const uvV = THREE.MathUtils.lerp(0.765, 0.99, sv);
        const finMask = 0.28 + 0.72 * sv;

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

  // Graceful, silky swept-back pectoral fins tucked seamlessly inside the shoulder line.
  addLateralFin(-1, 0.21, 0.088, -0.022, 0.215, 0.125, 0.115, 0.026);
  addLateralFin(1, 0.21, 0.088, -0.022, 0.215, 0.125, 0.115, 0.026);

  // Delicate, barely-peeking pelvic fins tucked beneath mid-flanks.
  addLateralFin(-1, 0.42, 0.048, -0.062, 0.082, 0.075, 0.065, 0.022);
  addLateralFin(1, 0.42, 0.048, -0.062, 0.082, 0.075, 0.065, 0.022);

  // =========================================================================
  // 3. Flowing Forked Caudal (Tail) Fin (aSpine in [0.69, 1.0])
  //    Multi-segmented silk ribbon that waves effortlessly behind the spine!
  // =========================================================================
  const addCaudalFin = () => {
    const segLen = 12;
    const segSpread = 10;
    const baseIdx = positions.length / 3;
    const tailStart = 0.69;
    const tailSpan = 0.31;

    for (let il = 0; il <= segLen; il++) {
      const sl = il / segLen; // 0 = peduncle root, 1 = forked trailing tips
      for (let is = 0; is <= segSpread; is++) {
        const ss = (is / segSpread) * 2 - 1; // -1..+1 across upper/lower lobes
        const absS = Math.abs(ss);

        // Graceful forked V-notch in the middle, soft rounded koi tail lobes on outside.
        const forkNotch = 1.0 - (1.0 - absS * absS) * 0.28 * Math.pow(sl, 1.3);
        const spine = THREE.MathUtils.clamp(tailStart + sl * tailSpan * forkNotch, tailStart, 1.0);

        // Flowing ribbon flare visible from top-down: naturally curves smoothly with lateral water sweep.
        const verticalFlare = 0.02 + Math.pow(sl, 0.85) * 0.115;
        const ribbonFlareX = Math.pow(sl, 0.95) * 0.125 * ss;

        const ly = ss * verticalFlare * 0.55;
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
  // 4. Translucent Dorsal Crest Ribbon (aSpine in [0.29, 0.56])
  // =========================================================================
  const addDorsalFin = () => {
    const segLen = 10;
    const segH = 4;
    const baseIdx = positions.length / 3;
    const startSpine = 0.29;
    const endSpine = 0.56;

    for (let il = 0; il <= segLen; il++) {
      const sl = il / segLen;
      const baseSpine = THREE.MathUtils.lerp(startSpine, endSpine, sl);
      const tBody = baseSpine / bodySpineEnd;
      const rootY = bodyHeightAt(THREE.MathUtils.clamp(tBody, 0, 1)).top * 0.94;
      const finH = 0.098 * Math.sin(Math.pow(sl, 0.78) * Math.PI * 0.92 + 0.08);

      for (let ih = 0; ih <= segH; ih++) {
        const sh = ih / segH;
        const ly = rootY + sh * finH;
        // Subtle gentle lean so dorsal ribbon catches grazing overhead shimmer as spine bends.
        const lx = Math.sin(sl * Math.PI) * sh * 0.018;
        const spine = THREE.MathUtils.clamp(baseSpine + sh * 0.032, 0.28, 0.62);
        const uvU = 0.08 + sl * 0.84;
        const uvV = THREE.MathUtils.lerp(0.77, 0.98, sh);
        pushVertex(lx, ly, 0, 0.18, 0.98, 0, uvU, uvV, spine, 0.4 + 0.6 * sh, 0.0, sh);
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
      const lx = side * (0.042 + s * 0.036);
      const ly = -0.016 - s * 0.008;
      const spine = 0.025 + s * 0.032;
      const w = 0.005 * (1 - s * 0.65);
      pushVertex(lx, ly, w, 0, 1, 0, 0.5, 0.05, spine, 0.15, side, s);
      pushVertex(lx, ly, -w, 0, 1, 0, 0.5, 0.05, spine, 0.15, side, s);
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
 * Generates a curved pond-bed shadow ribbon sharing the exact same `aSpine` parameter
 * so each koi's underwater shadow bends into the exact same fluid C-curve / S-curve!
 */
export function createKoiShadowGeometry(): THREE.BufferGeometry {
  const segLen = 18;
  const positions: number[] = [];
  const uvs: number[] = [];
  const spines: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= segLen; i++) {
    const s = i / segLen;
    // Soft shadow silhouette width matching koi body + subtle pectoral flare.
    const bodyW =
      s < 0.28
        ? Math.pow(Math.sin((s / 0.28) * Math.PI * 0.5), 0.7) * 0.28
        : s < 0.72
          ? Math.max(0.05, 0.28 * Math.pow(1 - (s - 0.28) / 0.52, 1.25))
          : 0.08 + (s - 0.72) * 0.36;
    const pectoralBoost = Math.exp(-Math.pow((s - 0.27) / 0.11, 2)) * 0.14;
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
