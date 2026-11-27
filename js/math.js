(function (global) {
  'use strict';

  const PrismMath = {};

  function cross2(ax, ay, bx, by) {
    return ax * by - ay * bx;
  }

  /**
   * Checks whether 4 points [TL, TR, BR, BL] form a strictly convex quad
   * (either CW or CCW) with non-zero area.
   */
  PrismMath.isConvexQuad = function (pts) {
    if (!pts || pts.length !== 4) return false;
    let sign = 0;
    for (let i = 0; i < 4; i++) {
      const p0 = pts[i];
      const p1 = pts[(i + 1) % 4];
      const p2 = pts[(i + 2) % 4];
      const c = cross2(p1.x - p0.x, p1.y - p0.y, p2.x - p1.x, p2.y - p1.y);
      if (Math.abs(c) < 1e-7) return false;
      const s = c > 0 ? 1 : -1;
      if (sign === 0) sign = s;
      else if (sign !== s) return false;
    }
    return true;
  };

  /**
   * Inverts a 3x3 matrix stored in row-major order [m0..m8].
   */
  PrismMath.invertMat3RowMajor = function (m) {
    const a00 = m[0], a01 = m[1], a02 = m[2];
    const a10 = m[3], a11 = m[4], a12 = m[5];
    const a20 = m[6], a21 = m[7], a22 = m[8];

    const b01 = a22 * a11 - a12 * a21;
    const b11 = -a22 * a10 + a12 * a20;
    const b21 = a21 * a10 - a11 * a20;

    const det = a00 * b01 + a01 * b11 + a02 * b21;
    if (Math.abs(det) < 1e-10) return null;

    const invDet = 1.0 / det;
    return [
      b01 * invDet,
      (-a22 * a01 + a02 * a21) * invDet,
      (a12 * a01 - a02 * a11) * invDet,
      b11 * invDet,
      (a22 * a00 - a02 * a20) * invDet,
      (-a12 * a00 + a02 * a10) * invDet,
      b21 * invDet,
      (-a21 * a00 + a01 * a20) * invDet,
      (a11 * a00 - a01 * a10) * invDet
    ];
  };

  /**
   * Converts row-major 3x3 array to column-major Float32Array for WebGL.
   */
  PrismMath.toColMajor3 = function (m) {
    return new Float32Array([
      m[0], m[3], m[6],
      m[1], m[4], m[7],
      m[2], m[5], m[8]
    ]);
  };

  /**
   * Computes exact projective homography H mapping unit square:
   * (0,0)->p0 (TL), (1,0)->p1 (TR), (1,1)->p2 (BR), (0,1)->p3 (BL)
   * Returns { H, invH, HCol, invHCol, valid, isConvex }
   */
  PrismMath.computeHomography = function (pts) {
    if (!pts || pts.length < 4) return { valid: false, isConvex: false };
    const p0 = pts[0], p1 = pts[1], p2 = pts[2], p3 = pts[3];
    const isConvex = PrismMath.isConvexQuad(pts);

    const dx1 = p1.x - p2.x;
    const dx2 = p3.x - p2.x;
    const sx = p0.x - p1.x + p2.x - p3.x;

    const dy1 = p1.y - p2.y;
    const dy2 = p3.y - p2.y;
    const sy = p0.y - p1.y + p2.y - p3.y;

    const det = dx1 * dy2 - dx2 * dy1;
    if (Math.abs(det) < 1e-8) {
      return { valid: false, isConvex: false };
    }

    const g = (sx * dy2 - dx2 * sy) / det;
    const h = (dx1 * sy - sx * dy1) / det;

    // Verify denominator w at all 4 corners remains strictly positive
    const w0 = 1;
    const w1 = g + 1;
    const w2 = g + h + 1;
    const w3 = h + 1;
    if (w0 <= 0.02 || w1 <= 0.02 || w2 <= 0.02 || w3 <= 0.02) {
      return { valid: false, isConvex };
    }

    const a = p1.x - p0.x + g * p1.x;
    const b = p3.x - p0.x + h * p3.x;
    const c = p0.x;
    const d = p1.y - p0.y + g * p1.y;
    const e = p3.y - p0.y + h * p3.y;
    const f = p0.y;

    const H = [a, b, c, d, e, f, g, h, 1];
    const invH = PrismMath.invertMat3RowMajor(H);
    if (!invH) {
      return { valid: false, isConvex };
    }

    return {
      H,
      invH,
      HCol: PrismMath.toColMajor3(H),
      invHCol: PrismMath.toColMajor3(invH),
      valid: true,
      isConvex
    };
  };

  PrismMath.projectPoint = function (H, u, v) {
    const x = H[0] * u + H[1] * v + H[2];
    const y = H[3] * u + H[4] * v + H[5];
    const w = H[6] * u + H[7] * v + H[8];
    if (Math.abs(w) < 1e-8) return { x: 0, y: 0 };
    return { x: x / w, y: y / w };
  };

  PrismMath.unprojectPoint = function (invH, x, y) {
    const u = invH[0] * x + invH[1] * y + invH[2];
    const v = invH[3] * x + invH[4] * y + invH[5];
    const w = invH[6] * x + invH[7] * y + invH[8];
    if (Math.abs(w) < 1e-8) return null;
    return { u: u / w, v: v / w };
  };

  /**
   * 1D Catmull-Rom spline basis at t in [0, 1]
   */
  function catmullRom1D(p0, p1, p2, p3, t) {
    const t2 = t * t;
    const t3 = t2 * t;
    return 0.5 * (
      (2 * p1) +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3
    );
  }

  function getGridPoint(points, cols, rows, c, r) {
    let cc = c, rr = r;
    // Extrapolate phantom boundary points linearly so edges stay natural
    if (cc < 0) {
      const p0 = getGridPoint(points, cols, rows, 0, rr);
      const p1 = getGridPoint(points, cols, rows, 1, rr);
      return { x: 2 * p0.x - p1.x, y: 2 * p0.y - p1.y };
    }
    if (cc >= cols) {
      const p0 = getGridPoint(points, cols, rows, cols - 1, rr);
      const p1 = getGridPoint(points, cols, rows, cols - 2, rr);
      return { x: 2 * p0.x - p1.x, y: 2 * p0.y - p1.y };
    }
    if (rr < 0) {
      const p0 = points[0 * cols + cc];
      const p1 = points[1 * cols + cc];
      return { x: 2 * p0.x - p1.x, y: 2 * p0.y - p1.y };
    }
    if (rr >= rows) {
      const p0 = points[(rows - 1) * cols + cc];
      const p1 = points[(rows - 2) * cols + cc];
      return { x: 2 * p0.x - p1.x, y: 2 * p0.y - p1.y };
    }
    return points[rr * cols + cc];
  }

  /**
   * Evaluates a smooth bicubic Catmull-Rom surface at (u, v) in [0, 1]^2
   */
  PrismMath.evaluateMeshPoint = function (points, cols, rows, u, v) {
    const cu = Math.max(0, Math.min(1, u)) * (cols - 1);
    const rv = Math.max(0, Math.min(1, v)) * (rows - 1);
    const c = Math.min(cols - 2, Math.floor(cu));
    const r = Math.min(rows - 2, Math.floor(rv));
    const tu = cu - c;
    const tv = rv - r;

    const rowPtsX = [0, 0, 0, 0];
    const rowPtsY = [0, 0, 0, 0];
    for (let j = -1; j <= 2; j++) {
      const p0 = getGridPoint(points, cols, rows, c - 1, r + j);
      const p1 = getGridPoint(points, cols, rows, c, r + j);
      const p2 = getGridPoint(points, cols, rows, c + 1, r + j);
      const p3 = getGridPoint(points, cols, rows, c + 2, r + j);
      rowPtsX[j + 1] = catmullRom1D(p0.x, p1.x, p2.x, p3.x, tu);
      rowPtsY[j + 1] = catmullRom1D(p0.y, p1.y, p2.y, p3.y, tu);
    }

    return {
      x: catmullRom1D(rowPtsX[0], rowPtsX[1], rowPtsX[2], rowPtsX[3], tv),
      y: catmullRom1D(rowPtsY[0], rowPtsY[1], rowPtsY[2], rowPtsY[3], tv)
    };
  };

  /**
   * Builds triangle vertex data (x, y, u, v) for a tessellated Mesh or fallback Bilinear Quad.
   */
  PrismMath.buildMeshTriangles = function (points, cols, rows, segsU, segsV, useSpline) {
    const nu = segsU || 24;
    const nv = segsV || 24;
    const grid = new Array((nv + 1) * (nu + 1));

    for (let j = 0; j <= nv; j++) {
      const v = j / nv;
      for (let i = 0; i <= nu; i++) {
        const u = i / nu;
        let pt;
        if (useSpline && cols >= 2 && rows >= 2) {
          pt = PrismMath.evaluateMeshPoint(points, cols, rows, u, v);
        } else {
          // Bilinear over 4 corners [TL, TR, BR, BL]
          const p0 = points[0], p1 = points[1], p2 = points[2], p3 = points[3];
          const topX = p0.x + (p1.x - p0.x) * u;
          const topY = p0.y + (p1.y - p0.y) * u;
          const botX = p3.x + (p2.x - p3.x) * u;
          const botY = p3.y + (p2.y - p3.y) * u;
          pt = {
            x: topX + (botX - topX) * v,
            y: topY + (botY - topY) * v
          };
        }
        grid[j * (nu + 1) + i] = { x: pt.x, y: pt.y, u, v };
      }
    }

    const verts = new Float32Array(nu * nv * 6 * 4);
    let idx = 0;
    for (let j = 0; j < nv; j++) {
      for (let i = 0; i < nu; i++) {
        const a = grid[j * (nu + 1) + i];
        const b = grid[j * (nu + 1) + (i + 1)];
        const c = grid[(j + 1) * (nu + 1) + (i + 1)];
        const d = grid[(j + 1) * (nu + 1) + i];
        // Triangle 1: a, b, c
        verts[idx++] = a.x; verts[idx++] = a.y; verts[idx++] = a.u; verts[idx++] = a.v;
        verts[idx++] = b.x; verts[idx++] = b.y; verts[idx++] = b.u; verts[idx++] = b.v;
        verts[idx++] = c.x; verts[idx++] = c.y; verts[idx++] = c.u; verts[idx++] = c.v;
        // Triangle 2: a, c, d
        verts[idx++] = a.x; verts[idx++] = a.y; verts[idx++] = a.u; verts[idx++] = a.v;
        verts[idx++] = c.x; verts[idx++] = c.y; verts[idx++] = c.u; verts[idx++] = c.v;
        verts[idx++] = d.x; verts[idx++] = d.y; verts[idx++] = d.u; verts[idx++] = d.v;
      }
    }
    return verts;
  };

  /**
   * Resamples a Quad (4 corner points) or Mesh (oldCols x oldRows) to a new grid (newCols x newRows)
   * preserving projective perspective when upgrading from a Quad!
   */
  PrismMath.resampleSurfacePoints = function (points, oldType, oldCols, oldRows, newCols, newRows) {
    const out = [];
    if (oldType === 'quad' || oldType === 'circle' || (oldCols === 2 && oldRows === 2)) {
      const h = PrismMath.computeHomography(points);
      for (let r = 0; r < newRows; r++) {
        const v = newRows > 1 ? r / (newRows - 1) : 0;
        for (let c = 0; c < newCols; c++) {
          const u = newCols > 1 ? c / (newCols - 1) : 0;
          if (h.valid) {
            out.push(PrismMath.projectPoint(h.H, u, v));
          } else {
            const p0 = points[0], p1 = points[1], p2 = points[2], p3 = points[3];
            const tx = p0.x + (p1.x - p0.x) * u;
            const ty = p0.y + (p1.y - p0.y) * u;
            const bx = p3.x + (p2.x - p3.x) * u;
            const by = p3.y + (p2.y - p3.y) * u;
            out.push({ x: tx + (bx - tx) * v, y: ty + (by - ty) * v });
          }
        }
      }
      return out;
    }

    for (let r = 0; r < newRows; r++) {
      const v = newRows > 1 ? r / (newRows - 1) : 0;
      for (let c = 0; c < newCols; c++) {
        const u = newCols > 1 ? c / (newCols - 1) : 0;
        out.push(PrismMath.evaluateMeshPoint(points, oldCols, oldRows, u, v));
      }
    }
    return out;
  };

  /**
   * Estimates the physical bounding aspect ratio of a quad/mesh surface on the output stage.
   */
  PrismMath.estimateSurfaceAspect = function (surface, stageAspect) {
    const pts = surface.points;
    if (!pts || pts.length < 3) return stageAspect || 16 / 9;
    let tl, tr, br, bl;
    if (surface.type === 'mesh') {
      const cols = surface.meshCols || 3;
      const rows = surface.meshRows || 3;
      tl = pts[0];
      tr = pts[cols - 1];
      br = pts[rows * cols - 1];
      bl = pts[(rows - 1) * cols];
    } else if (surface.type === 'triangle') {
      const top = pts[0], r = pts[1], l = pts[2];
      const w = Math.hypot((r.x - l.x) * stageAspect, r.y - l.y);
      const midX = (r.x + l.x) * 0.5;
      const midY = (r.y + l.y) * 0.5;
      const h = Math.hypot((top.x - midX) * stageAspect, top.y - midY);
      return h > 1e-5 ? w / h : 1;
    } else {
      tl = pts[0]; tr = pts[1]; br = pts[2]; bl = pts[3] || pts[2];
    }
    const topW = Math.hypot((tr.x - tl.x) * stageAspect, tr.y - tl.y);
    const botW = Math.hypot((br.x - bl.x) * stageAspect, br.y - bl.y);
    const leftH = Math.hypot((bl.x - tl.x) * stageAspect, bl.y - tl.y);
    const rightH = Math.hypot((br.x - tr.x) * stageAspect, br.y - tr.y);
    const avgW = (topW + botW) * 0.5;
    const avgH = (leftH + rightH) * 0.5;
    return avgH > 1e-5 ? avgW / avgH : 1;
  };

  /**
   * Gets outer perimeter polygon of any surface (for hit testing and outline wireframe).
   */
  PrismMath.getSurfaceBoundary = function (surface) {
    const pts = surface.points || [];
    if (surface.type !== 'mesh') return pts;
    const cols = surface.meshCols || 3;
    const rows = surface.meshRows || 3;
    if (pts.length < cols * rows) return pts;
    const poly = [];
    for (let c = 0; c < cols; c++) poly.push(pts[c]);
    for (let r = 1; r < rows; r++) poly.push(pts[r * cols + (cols - 1)]);
    for (let c = cols - 2; c >= 0; c--) poly.push(pts[(rows - 1) * cols + c]);
    for (let r = rows - 2; r >= 1; r--) poly.push(pts[r * cols]);
    return poly;
  };

  PrismMath.pointInPolygon = function (x, y, poly) {
    if (!poly || poly.length < 3) return false;
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i].x, yi = poly[i].y;
      const xj = poly[j].x, yj = poly[j].y;
      const intersect = ((yi > y) !== (yj > y)) &&
        (x < ((xj - xi) * (y - yi)) / ((yj - yi) || 1e-12) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  };

  PrismMath.pointInCircleSurface = function (x, y, pts) {
    const h = PrismMath.computeHomography(pts);
    if (h.valid) {
      const uv = PrismMath.unprojectPoint(h.invH, x, y);
      if (!uv) return false;
      const dx = (uv.u - 0.5) * 2;
      const dy = (uv.v - 0.5) * 2;
      return dx * dx + dy * dy <= 1.04;
    }
    return PrismMath.pointInPolygon(x, y, pts);
  };

  PrismMath.triangulatePolygon = function (poly) {
    // Simple ear-clipping triangulator for arbitrary masks/polygons
    const n = poly.length;
    if (n < 3) return [];
    const indices = [];
    for (let i = 0; i < n; i++) indices.push(i);

    let area = 0;
    for (let i = 0; i < n; i++) {
      const p1 = poly[i];
      const p2 = poly[(i + 1) % n];
      area += p1.x * p2.y - p2.x * p1.y;
    }
    const ccw = area >= 0;

    const tris = [];
    let guard = 0;
    while (indices.length > 3 && guard++ < n * n) {
      let clipped = false;
      for (let i = 0; i < indices.length; i++) {
        const i0 = indices[(i - 1 + indices.length) % indices.length];
        const i1 = indices[i];
        const i2 = indices[(i + 1) % indices.length];
        const a = poly[i0], b = poly[i1], c = poly[i2];
        const cr = cross2(b.x - a.x, b.y - a.y, c.x - a.x, c.y - a.y);
        if ((ccw && cr <= 1e-8) || (!ccw && cr >= -1e-8)) continue;

        let contains = false;
        for (let k = 0; k < indices.length; k++) {
          const ik = indices[k];
          if (ik === i0 || ik === i1 || ik === i2) continue;
          if (PrismMath.pointInPolygon(poly[ik].x, poly[ik].y, [a, b, c])) {
            contains = true;
            break;
          }
        }
        if (!contains) {
          tris.push(a, b, c);
          indices.splice(i, 1);
          clipped = true;
          break;
        }
      }
      if (!clipped) break;
    }
    if (indices.length === 3) {
      tris.push(poly[indices[0]], poly[indices[1]], poly[indices[2]]);
    }
    return tris;
  };

  PrismMath.clamp = function (v, min, max) {
    return v < min ? min : (v > max ? max : v);
  };

  global.PrismMath = PrismMath;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = PrismMath;
  }
})(typeof window !== 'undefined' ? window : globalThis);
