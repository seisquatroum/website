(function (global) {
  'use strict';

  const BANDS = [500, 1000, 2000, 4000];
  const PANEL_ABSORPTION = [0.85, 0.95, 0.95, 0.90];
  const WALL_ABSORPTION = [0.10, 0.08, 0.07, 0.07];
  const WALL_REFLECT_ENERGY = WALL_ABSORPTION.map(a => 1 - a);
  const PANEL_GAIN = PANEL_ABSORPTION.map((a, i) => (a - WALL_ABSORPTION[i]) / (1 - WALL_ABSORPTION[i]));
  const CLEARANCE = 0.04;
  const MAX_LISTENERS = 6;
  const DEG = Math.PI / 180;

  const DATA = global.STUDIO_DATA;
  const SURFACES = DATA.surfaces;
  const FLOOR = DATA.floor;
  const WALL_LENGTHS = DATA.wallLengths;
  const WALL_UNITS = DATA.wallUnits;
  const WALL_SURFACE_INDICES = SURFACES.filter(s => s.surfaceKind === 'wall').map(s => s.index);

  // Precompute surface projection axes (drop dominant normal axis) and coplanarity
  const SURFACE_PROJ = SURFACES.map(s => {
    const [nx, ny, nz] = s.normal;
    const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
    let uAxis = 0, vAxis = 1;
    if (ax >= ay && ax >= az) {
      uAxis = 1; vAxis = 2;
    } else if (ay >= ax && ay >= az) {
      uAxis = 0; vAxis = 2;
    } else {
      uAxis = 0; vAxis = 1;
    }
    return {
      uAxis,
      vAxis,
      poly2d: s.vertices.map(v => [v[uAxis], v[vAxis]])
    };
  });

  const COPLANAR = SURFACES.map((sa, i) =>
    SURFACES.map((sb, j) => {
      if (i === j) return true;
      const dotN = sa.normal[0] * sb.normal[0] + sa.normal[1] * sb.normal[1] + sa.normal[2] * sb.normal[2];
      if (Math.abs(dotN) < 0.9999) return false;
      const pa = sa.vertices[0], pb = sb.vertices[0];
      const dist = Math.abs(
        sa.normal[0] * (pb[0] - pa[0]) +
        sa.normal[1] * (pb[1] - pa[1]) +
        sa.normal[2] * (pb[2] - pa[2])
      );
      return dist < 1e-4;
    })
  );

  function dot3(a, b) {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  }

  function dist3(a, b) {
    return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  }

  function inPolygon2D(px, py, poly) {
    let inside = false;
    const n = poly.length;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const ax = poly[j][0], ay = poly[j][1];
      const bx = poly[i][0], by = poly[i][1];
      // Boundary check
      const ex = bx - ax, ey = by - ay;
      const dx = px - ax, dy = py - ay;
      const cross = ex * dy - ey * dx;
      const dot = dx * ex + dy * ey;
      const len2 = ex * ex + ey * ey;
      if (Math.abs(cross) < 1e-6 * Math.sqrt(len2 + 1e-12) && dot >= -1e-6 && dot <= len2 + 1e-6) {
        return true;
      }
      if ((ay > py) !== (by > py) && px < ax + (bx - ax) * (py - ay) / (by - ay)) {
        inside = !inside;
      }
    }
    return inside;
  }

  function insideFloor(x, y) {
    let inside = false;
    const n = FLOOR.length;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const ax = FLOOR[j][0], ay = FLOOR[j][1];
      const bx = FLOOR[i][0], by = FLOOR[i][1];
      if ((ay > y) !== (by > y) && x < ax + (bx - ax) * (y - ay) / (by - ay)) {
        inside = !inside;
      }
    }
    return inside;
  }

  function clampInsideFloor(x, y, prevX, prevY) {
    if (insideFloor(x, y)) return [x, y];
    if (!insideFloor(prevX, prevY)) return [prevX, prevY];
    let lo = 0, hi = 1;
    for (let k = 0; k < 18; k++) {
      const mid = (lo + hi) * 0.5;
      if (insideFloor(prevX + (x - prevX) * mid, prevY + (y - prevY) * mid)) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    return [prevX + (x - prevX) * lo * 0.98, prevY + (y - prevY) * lo * 0.98];
  }

  function ceilingHeight(x, y) {
    let best = Infinity;
    for (const cp of DATA.ceilingPlanes) {
      if (inPolygon2D(x, y, cp.polygon)) {
        const h = cp.plane[0] * x + cp.plane[1] * y + cp.plane[2];
        if (h < best) best = h;
      }
    }
    return Number.isFinite(best) ? best : 3.06;
  }

  function speakerBasis(point) {
    const yaw = point.yaw * DEG;
    const tilt = (point.tilt || 0) * DEG;
    const sy = Math.sin(yaw), cy = Math.cos(yaw);
    const st = Math.sin(tilt), ct = Math.cos(tilt);
    const forward = [sy * ct, -cy * ct, st];
    const right = [cy, sy, 0];
    // cross(forward, right)
    const up = [
      forward[1] * right[2] - forward[2] * right[1],
      forward[2] * right[0] - forward[0] * right[2],
      forward[0] * right[1] - forward[1] * right[0]
    ];
    return { forward, right, up };
  }

  function directionalPower(source, dir) {
    if (source.kind !== 'top') return [1, 1, 1, 1];
    const { forward, right, up } = speakerBasis(source);
    const f = dot3(dir, forward);
    const r = dot3(dir, right);
    const u = dot3(dir, up);
    let horn;
    if (f <= 0) {
      horn = 0.01;
    } else {
      const h = Math.atan2(r, f);
      const v = Math.atan2(u, Math.hypot(f, r));
      const power = (angle, halfWidth) => {
        const cosA = Math.cos(angle);
        if (cosA <= 0) return 0;
        const exp = Math.log(0.25) / Math.log(Math.cos(halfWidth * DEG));
        return Math.pow(cosA, exp);
      };
      horn = Math.max(0.01, power(h, 45) * power(v, 30));
    }
    const scale = [0.10, 0.45, 1.0, 1.0];
    return scale.map(s => 1 - s * (1 - horn));
  }

  function pointInSurface(pt, surfIdx) {
    const proj = SURFACE_PROJ[surfIdx];
    return inPolygon2D(pt[proj.uAxis], pt[proj.vAxis], proj.poly2d);
  }

  function mirrorPoint(pt, surfIdx) {
    const s = SURFACES[surfIdx];
    const v0 = s.vertices[0];
    const n = s.normal;
    const d = (pt[0] - v0[0]) * n[0] + (pt[1] - v0[1]) * n[1] + (pt[2] - v0[2]) * n[2];
    return [pt[0] - 2 * d * n[0], pt[1] - 2 * d * n[1], pt[2] - 2 * d * n[2]];
  }

  function signedPlaneDist(pt, surfIdx) {
    const s = SURFACES[surfIdx];
    const v0 = s.vertices[0];
    const n = s.normal;
    return (pt[0] - v0[0]) * n[0] + (pt[1] - v0[1]) * n[1] + (pt[2] - v0[2]) * n[2];
  }

  function intersectSegmentPlane(a, b, surfIdx) {
    const s = SURFACES[surfIdx];
    const v0 = s.vertices[0];
    const n = s.normal;
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
    const denom = dx * n[0] + dy * n[1] + dz * n[2];
    if (Math.abs(denom) < 1e-10) return null;
    const t = ((v0[0] - a[0]) * n[0] + (v0[1] - a[1]) * n[1] + (v0[2] - a[2]) * n[2]) / denom;
    if (t <= 1e-6 || t >= 1 - 1e-6) return null;
    return [a[0] + t * dx, a[1] + t * dy, a[2] + t * dz];
  }

  function segmentOccluded(a, b, skipA, skipB) {
    const minX = Math.min(a[0], b[0]) - 1e-4;
    const maxX = Math.max(a[0], b[0]) + 1e-4;
    const minY = Math.min(a[1], b[1]) - 1e-4;
    const maxY = Math.max(a[1], b[1]) + 1e-4;
    const minZ = Math.min(a[2], b[2]) - 1e-4;
    const maxZ = Math.max(a[2], b[2]) + 1e-4;
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];

    for (let idx = 0; idx < SURFACES.length; idx++) {
      if (idx === skipA || idx === skipB) continue;
      const s = SURFACES[idx];
      const box = s.aabb;
      if (maxX < box[0] || minX > box[3] ||
          maxY < box[1] || minY > box[4] ||
          maxZ < box[2] || minZ > box[5]) {
        continue;
      }
      const n = s.normal;
      const denom = dx * n[0] + dy * n[1] + dz * n[2];
      if (Math.abs(denom) < 1e-10) continue;
      const v0 = s.vertices[0];
      const t = ((v0[0] - a[0]) * n[0] + (v0[1] - a[1]) * n[1] + (v0[2] - a[2]) * n[2]) / denom;
      if (t <= 1e-4 || t >= 1 - 1e-4) continue;
      const hit = [a[0] + t * dx, a[1] + t * dy, a[2] + t * dz];
      if (pointInSurface(hit, idx)) return true;
    }
    return false;
  }

  function makeBounce(hit, surfIdx) {
    const wall = SURFACES[surfIdx].wallTag;
    let along = 0;
    if (wall >= 0) {
      along = (hit[0] - FLOOR[wall][0]) * WALL_UNITS[wall][0] +
              (hit[1] - FLOOR[wall][1]) * WALL_UNITS[wall][1];
    }
    return { wall, along, xyz: hit };
  }

  function samplePoints(pt, nearby) {
    const offsets = nearby ? [[0, 0], [0.23, 0], [-0.23, 0], [0, 0.23], [0, -0.23]] : [[0, 0]];
    const valid = [];
    for (const [dx, dy] of offsets) {
      const x = pt.x + dx, y = pt.y + dy;
      if (insideFloor(x, y)) {
        valid.push({ xyz: [x, y, pt.z], nominal: dx === 0 && dy === 0 });
      }
    }
    if (!valid.length && insideFloor(pt.x, pt.y)) {
      valid.push({ xyz: [pt.x, pt.y, pt.z], nominal: true });
    }
    return valid;
  }

  function simulateReflections(points) {
    const receivers = points.filter(p => p.kind === 'listener' && p.active !== false);
    const emitters = points.filter(p => (p.kind === 'top' || p.kind === 'drums') && p.active !== false);
    if (!receivers.length || !emitters.length) return [];

    const receiverSamples = [];
    for (const r of receivers) {
      const grp = samplePoints(r, true);
      const w = 1 / grp.length;
      for (const s of grp) receiverSamples.push({ xyz: s.xyz, nominal: s.nominal, weight: w });
    }

    const sourceSamples = [];
    for (const e of emitters) {
      const grp = samplePoints(e, e.kind === 'drums');
      const w = 1 / grp.length;
      for (const s of grp) sourceSamples.push({ point: e, xyz: s.xyz, nominal: s.nominal, weight: w });
    }

    const paths = [];
    const nWalls = WALL_SURFACE_INDICES.length;

    for (const src of sourceSamples) {
      const S = src.xyz;
      // Order 1 images
      const img1 = [];
      for (let k = 0; k < nWalls; k++) {
        const i = WALL_SURFACE_INDICES[k];
        if (signedPlaneDist(S, i) < -1e-6) {
          img1.push({ i, I1: mirrorPoint(S, i) });
        }
      }
      // Order 2 images
      const img2 = [];
      for (let a = 0; a < img1.length; a++) {
        const { i, I1 } = img1[a];
        for (let k = 0; k < nWalls; k++) {
          const j = WALL_SURFACE_INDICES[k];
          if (COPLANAR[i][j]) continue;
          if (signedPlaneDist(I1, j) < -1e-6) {
            img2.push({ i, j, I1, I2: mirrorPoint(I1, j) });
          }
        }
      }

      for (const rec of receiverSamples) {
        const R = rec.xyz;
        const direct = Math.max(0.35, dist3(R, S));

        // Order 1 paths
        for (let a = 0; a < img1.length; a++) {
          const { i, I1 } = img1[a];
          if (signedPlaneDist(R, i) >= -1e-6) continue;
          const H1 = intersectSegmentPlane(I1, R, i);
          if (!H1 || !pointInSurface(H1, i)) continue;
          const dist = dist3(I1, R);
          if (dist < 0.05) continue;
          if (segmentOccluded(S, H1, i, -1) || segmentOccluded(H1, R, i, -1)) continue;

          const firstLeg = [H1[0] - S[0], H1[1] - S[1], H1[2] - S[2]];
          const norm1 = Math.hypot(firstLeg[0], firstLeg[1], firstLeg[2]);
          if (norm1 < 1e-8) continue;
          const dirPower = directionalPower(src.point, [firstLeg[0] / norm1, firstLeg[1] / norm1, firstLeg[2] / norm1]);
          const factor = src.weight * rec.weight * (direct / dist) ** 2;
          const energy = [0, 1, 2, 3].map(b => WALL_REFLECT_ENERGY[b] * dirPower[b] * factor);
          paths.push({
            order: 1,
            source: S,
            receiver: R,
            bounces: [makeBounce(H1, i)],
            energy,
            totalEnergy: energy[0] + energy[1] + energy[2] + energy[3],
            nominal: src.nominal && rec.nominal
          });
        }

        // Order 2 paths
        for (let a = 0; a < img2.length; a++) {
          const { i, j, I1, I2 } = img2[a];
          if (signedPlaneDist(R, j) >= -1e-6) continue;
          const H2 = intersectSegmentPlane(I2, R, j);
          if (!H2 || !pointInSurface(H2, j)) continue;
          const H1 = intersectSegmentPlane(I1, H2, i);
          if (!H1 || !pointInSurface(H1, i)) continue;
          if (dist3(S, H1) < 1e-5 || dist3(H1, H2) < 1e-5 || dist3(H2, R) < 1e-5) continue;
          const dist = dist3(I2, R);
          if (dist < 0.05) continue;
          if (segmentOccluded(S, H1, i, -1) ||
              segmentOccluded(H1, H2, i, j) ||
              segmentOccluded(H2, R, j, -1)) {
            continue;
          }

          const firstLeg = [H1[0] - S[0], H1[1] - S[1], H1[2] - S[2]];
          const norm1 = Math.hypot(firstLeg[0], firstLeg[1], firstLeg[2]);
          if (norm1 < 1e-8) continue;
          const dirPower = directionalPower(src.point, [firstLeg[0] / norm1, firstLeg[1] / norm1, firstLeg[2] / norm1]);
          const factor = src.weight * rec.weight * (direct / dist) ** 2;
          const energy = [0, 1, 2, 3].map(b => (WALL_REFLECT_ENERGY[b] ** 2) * dirPower[b] * factor);
          paths.push({
            order: 2,
            source: S,
            receiver: R,
            bounces: [makeBounce(H1, i), makeBounce(H2, j)],
            energy,
            totalEnergy: energy[0] + energy[1] + energy[2] + energy[3],
            nominal: src.nominal && rec.nominal
          });
        }
      }
    }

    return paths;
  }

  function panelDimensions(kind, wool) {
    const width = (kind === 'Standard' ? 0.60 : 0.90) + (wool ? 0 : 0.04);
    const height = wool ? 1.35 : 1.39;
    return [width, height];
  }

  function panelBelowCeiling(panel) {
    const [w, h] = panelDimensions(panel.kind, false);
    const base = FLOOR[panel.wall];
    const unit = WALL_UNITS[panel.wall];
    const cx = base[0] + panel.along * unit[0];
    const cy = base[1] + panel.along * unit[1];
    const x1 = cx - (w * 0.5) * unit[0], y1 = cy - (w * 0.5) * unit[1];
    const x2 = cx + (w * 0.5) * unit[0], y2 = cy + (w * 0.5) * unit[1];
    const top = panel.height + h * 0.5;
    return top <= ceilingHeight(x1, y1) + 1e-7 && top <= ceilingHeight(x2, y2) + 1e-7;
  }

  function panelClearOfFixtures(panel) {
    const [w, h] = panelDimensions(panel.kind, false);
    for (const ex of DATA.mountingExclusions) {
      if (ex.wall !== panel.wall) continue;
      if (panel.along + w * 0.5 + CLEARANCE > ex.low &&
          panel.along - w * 0.5 - CLEARANCE < ex.high &&
          panel.height + h * 0.5 + CLEARANCE > ex.bottom &&
          panel.height - h * 0.5 - CLEARANCE < ex.top) {
        return false;
      }
    }
    return true;
  }

  function panelsOverlap(a, b) {
    if (a.wall !== b.wall) return false;
    const [aw, ah] = panelDimensions(a.kind, false);
    const [bw, bh] = panelDimensions(b.kind, false);
    return Math.abs(a.along - b.along) < (aw + bw) * 0.5 + CLEARANCE - 1e-7 &&
           Math.abs(a.height - b.height) < (ah + bh) * 0.5 + CLEARANCE - 1e-7;
  }

  function panelFits(panel, others) {
    if (!DATA.defaults.availableWalls[panel.wall]) return false;
    const [w, h] = panelDimensions(panel.kind, false);
    if (panel.along - w * 0.5 < CLEARANCE - 1e-7 ||
        panel.along + w * 0.5 > WALL_LENGTHS[panel.wall] - CLEARANCE + 1e-7 ||
        panel.height - h * 0.5 < 0.20 - 1e-7 ||
        panel.height + h * 0.5 > 3.25 + 1e-7) {
      return false;
    }
    if (!panelBelowCeiling(panel) || !panelClearOfFixtures(panel)) return false;
    if (others) {
      for (const other of others) {
        if (panelsOverlap(panel, other)) return false;
      }
    }
    return true;
  }

  function buildCandidates() {
    const heights = [0.60, 0.85, 1.10, 1.35, 1.60, 1.85, 2.10, 2.35, 2.60];
    const result = [];
    for (const kind of ['Standard', 'Wide']) {
      const [w, h] = panelDimensions(kind, false);
      for (let wall = 0; wall < FLOOR.length; wall++) {
        if (!DATA.defaults.availableWalls[wall]) continue;
        const start = w * 0.5 + CLEARANCE;
        const end = WALL_LENGTHS[wall] - w * 0.5 - CLEARANCE;
        if (start > end) continue;
        const steps = Math.max(1, Math.ceil((end - start) / 0.22) + 1);
        for (let si = 0; si < steps; si++) {
          const along = steps === 1 ? start : start + (end - start) * (si / (steps - 1));
          for (const height of heights) {
            if (height - h * 0.5 < 0.20 || height + h * 0.5 > 3.25) continue;
            const panel = { kind, wall, along, height, landscape: false };
            if (panelBelowCeiling(panel) && panelClearOfFixtures(panel)) {
              result.push(panel);
            }
          }
        }
      }
    }
    return result;
  }

  const CANDIDATES = buildCandidates();
  const CAND_WIDE = CANDIDATES.map(c => c.kind === 'Wide');
  const CAND_CONFLICTS = CANDIDATES.map((a, i) => {
    const list = [];
    for (let j = 0; j < CANDIDATES.length; j++) {
      if (i === j || panelsOverlap(a, CANDIDATES[j])) list.push(j);
    }
    return list;
  });

  function scoreLayout(panels, paths) {
    const nPaths = paths.length;
    if (!nPaths) {
      return {
        score: 0, order1Score: 0, order2Score: 0,
        totalPaths: 0, order1Paths: 0, order2Paths: 0,
        coveredFlags: []
      };
    }
    const woolDims = panels.map(p => panelDimensions(p.kind, true));
    let totalE = 0, absorbedE = 0;
    let o1Total = 0, o1Abs = 0, o1Count = 0;
    let o2Total = 0, o2Abs = 0, o2Count = 0;
    const coveredFlags = new Array(nPaths);

    for (let k = 0; k < nPaths; k++) {
      const path = paths[k];
      let strikes = 0;
      for (const b of path.bounces) {
        if (b.wall < 0) continue;
        for (let pi = 0; pi < panels.length; pi++) {
          const p = panels[pi];
          if (b.wall !== p.wall) continue;
          const [ww, wh] = woolDims[pi];
          if (Math.abs(b.along - p.along) <= ww * 0.5 && Math.abs(b.xyz[2] - p.height) <= wh * 0.5) {
            strikes++;
            break;
          }
        }
      }
      coveredFlags[k] = strikes > 0;
      let pe = 0, pa = 0;
      for (let b = 0; b < 4; b++) {
        const eb = path.energy[b];
        pe += eb;
        if (strikes > 0) {
          pa += eb * (1 - Math.pow(1 - PANEL_GAIN[b], strikes));
        }
      }
      totalE += pe;
      absorbedE += pa;
      if (path.order === 1) {
        o1Total += pe; o1Abs += pa; o1Count++;
      } else {
        o2Total += pe; o2Abs += pa; o2Count++;
      }
    }

    return {
      score: totalE > 0 ? absorbedE / totalE : 0,
      order1Score: o1Total > 0 ? o1Abs / o1Total : 0,
      order2Score: o2Total > 0 ? o2Abs / o2Total : 0,
      totalPaths: nPaths,
      order1Paths: o1Count,
      order2Paths: o2Count,
      coveredFlags
    };
  }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function optimizePanels(paths) {
    const nCands = CANDIDATES.length;
    const nPaths = paths.length;
    const inv = DATA.defaults.inventory;
    const totalNeeded = inv.standard + inv.wide;

    if (!nPaths || !nCands) {
      return { panels: [], metrics: scoreLayout([], paths) };
    }

    // Precompute marginal tier weights per path:
    // tier1[k] = absorbed energy on 1st strike, tier2[k] = additional absorbed energy on 2nd strike
    let totalEnergy = 0;
    const tier1 = new Float64Array(nPaths);
    const tier2 = new Float64Array(nPaths);
    for (let k = 0; k < nPaths; k++) {
      const e = paths[k].energy;
      let eSum = 0, t1 = 0, t2 = 0;
      for (let b = 0; b < 4; b++) {
        const g = PANEL_GAIN[b];
        eSum += e[b];
        t1 += e[b] * g;
        t2 += e[b] * g * (1 - g);
      }
      totalEnergy += eSum;
      tier1[k] = t1;
      tier2[k] = t2;
    }

    // For each candidate, store flat [pathIndex, hitCount] pairs
    const candHits = new Array(nCands);
    for (let ci = 0; ci < nCands; ci++) {
      const c = CANDIDATES[ci];
      const [ww, wh] = panelDimensions(c.kind, true);
      const pairs = [];
      for (let k = 0; k < nPaths; k++) {
        let count = 0;
        const bounces = paths[k].bounces;
        for (let bi = 0; bi < bounces.length; bi++) {
          const b = bounces[bi];
          if (b.wall === c.wall &&
              Math.abs(b.along - c.along) <= ww * 0.5 &&
              Math.abs(b.xyz[2] - c.height) <= wh * 0.5) {
            count++;
          }
        }
        if (count > 0) pairs.push(k, count);
      }
      candHits[ci] = pairs;
    }

    function marginalGain(ci, strikes) {
      const pairs = candHits[ci];
      let gain = 0;
      for (let p = 0; p < pairs.length; p += 2) {
        const k = pairs[p];
        const add = pairs[p + 1];
        const s0 = strikes[k];
        if (s0 >= 2) continue;
        const s1 = s0 + add >= 2 ? 2 : s0 + add;
        if (s0 === 0 && s1 === 1) gain += tier1[k];
        else if (s0 === 0 && s1 === 2) gain += tier1[k] + tier2[k];
        else if (s0 === 1 && s1 === 2) gain += tier2[k];
      }
      return gain;
    }

    function applyStrikes(ci, strikes, delta) {
      const pairs = candHits[ci];
      for (let p = 0; p < pairs.length; p += 2) {
        strikes[pairs[p]] += delta * pairs[p + 1];
      }
    }

    function totalAbsorbed(strikes) {
      let sum = 0;
      for (let k = 0; k < nPaths; k++) {
        const s = strikes[k];
        if (s === 1) sum += tier1[k];
        else if (s >= 2) sum += tier1[k] + tier2[k];
      }
      return sum;
    }

    const rng = mulberry32(641);
    let bestPicks = [];
    let bestVal = -1;
    const baseTypes = [];
    for (let i = 0; i < inv.wide; i++) baseTypes.push(true);
    for (let i = 0; i < inv.standard; i++) baseTypes.push(false);

    const blocked = new Uint8Array(nCands);
    const strikes = new Int16Array(nPaths);

    for (let attempt = 0; attempt < 24; attempt++) {
      blocked.fill(0);
      strikes.fill(0);
      const types = baseTypes.slice();
      if (attempt > 0) {
        for (let i = types.length - 1; i > 0; i--) {
          const j = Math.floor(rng() * (i + 1));
          const tmp = types[i]; types[i] = types[j]; types[j] = tmp;
        }
      }
      const picks = [];
      for (const wantWide of types) {
        let bestCi = -1;
        let bestRank = -Infinity;
        for (let ci = 0; ci < nCands; ci++) {
          if (CAND_WIDE[ci] !== wantWide || blocked[ci]) continue;
          let rank = marginalGain(ci, strikes);
          if (attempt > 0) rank += rng() * 0.008 * totalEnergy;
          if (rank > bestRank) {
            bestRank = rank;
            bestCi = ci;
          }
        }
        if (bestCi < 0) break;
        picks.push(bestCi);
        for (const conflict of CAND_CONFLICTS[bestCi]) blocked[conflict] = 1;
        applyStrikes(bestCi, strikes, 1);
      }
      const val = totalAbsorbed(strikes);
      if (picks.length > bestPicks.length || (picks.length === bestPicks.length && val > bestVal)) {
        bestPicks = picks;
        bestVal = val;
      }
    }

    // 1-swap local refinement (3 passes)
    if (bestPicks.length > 0) {
      strikes.fill(0);
      for (const ci of bestPicks) applyStrikes(ci, strikes, 1);
      for (let pass = 0; pass < 3; pass++) {
        let improved = false;
        for (let slot = 0; slot < bestPicks.length; slot++) {
          const oldCi = bestPicks[slot];
          const wantWide = CAND_WIDE[oldCi];
          applyStrikes(oldCi, strikes, -1);
          const oldGain = marginalGain(oldCi, strikes);

          blocked.fill(0);
          for (let s2 = 0; s2 < bestPicks.length; s2++) {
            if (s2 === slot) continue;
            for (const c of CAND_CONFLICTS[bestPicks[s2]]) blocked[c] = 1;
          }

          let bestReplacement = oldCi;
          let bestGain = oldGain;
          for (let ci = 0; ci < nCands; ci++) {
            if (CAND_WIDE[ci] !== wantWide || blocked[ci]) continue;
            const g = marginalGain(ci, strikes);
            if (g > bestGain + 1e-10) {
              bestGain = g;
              bestReplacement = ci;
            }
          }
          bestPicks[slot] = bestReplacement;
          applyStrikes(bestReplacement, strikes, 1);
          if (bestReplacement !== oldCi) improved = true;
        }
        if (!improved) break;
      }
    }

    const finalPanels = bestPicks
      .map(ci => ({ ...CANDIDATES[ci] }))
      .sort((a, b) => (a.wall - b.wall) || (a.along - b.along) || (a.height - b.height));

    const metrics = scoreLayout(finalPanels, paths);
    return { panels: finalPanels, metrics };
  }

  global.StudioAcoustics = {
    BANDS,
    MAX_LISTENERS,
    insideFloor,
    clampInsideFloor,
    ceilingHeight,
    speakerBasis,
    simulateReflections,
    panelDimensions,
    panelFits,
    scoreLayout,
    optimizePanels
  };
})(window);
