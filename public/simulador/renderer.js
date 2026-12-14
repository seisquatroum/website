(function (global) {
  'use strict';

  const DATA = global.STUDIO_DATA;
  const Acoustics = global.StudioAcoustics;
  const FLOOR = DATA.floor;
  const OUTSIDE = DATA.outside;
  const WALL_UNITS = DATA.wallUnits;
  const SURFACES = DATA.surfaces;
  const DEG = Math.PI / 180;
  const WALL_DISPLAY_TOP = 3.52;

  const POINT_COLORS = {
    top: '#f4c14d',
    sub: '#e8642a',
    drums: '#f4c14d',
    listener: '#f2c4d4'
  };

  function clipHeight(vertices, maxH) {
    const out = [];
    const n = vertices.length;
    for (let i = 0; i < n; i++) {
      const a = vertices[i];
      const b = vertices[(i + 1) % n];
      if (a[2] <= maxH + 1e-9) out.push(a);
      if ((a[2] < maxH && b[2] > maxH) || (b[2] < maxH && a[2] > maxH)) {
        const t = (maxH - a[2]) / (b[2] - a[2]);
        out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, maxH]);
      }
    }
    return out;
  }

  function makeProjection(width, height, camera) {
    const orbit = camera.mode === 'orbit';
    const yaw = orbit ? camera.yaw : 0;
    const elev = orbit ? camera.elevation : Math.PI / 2;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const si = Math.sin(elev), co = orbit ? Math.cos(elev) : 0;

    // Matrix rows:
    // X_screen = c * x - s * y
    // Y_screen = s*si * x + c*si * y - co * z
    // depth    = s*co * x + c*co * y + si * z
    const raw = (x, y, z) => [
      c * x - s * y,
      (s * x + c * y) * si - z * co,
      (s * x + c * y) * co + z * si
    ];

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    const sampleBound = (x, y, z) => {
      const [rx, ry] = raw(x, y, z);
      if (rx < minX) minX = rx;
      if (rx > maxX) maxX = rx;
      if (ry < minY) minY = ry;
      if (ry > maxY) maxY = ry;
    };

    for (const [x, y] of OUTSIDE) sampleBound(x, y, 0);
    for (const facet of DATA.ceilingFacets) {
      for (const [x, y, z] of facet) {
        sampleBound(x, y, Math.max(3.25, Math.min(WALL_DISPLAY_TOP, z)));
      }
    }

    const margin = Math.min(52, Math.min(width, height) * 0.11);
    const spanX = Math.max(0.01, maxX - minX);
    const spanY = Math.max(0.01, maxY - minY);
    const scale = Math.max(0.01, Math.min((width - 2 * margin) / spanX, (height - 2 * margin) / spanY)) * camera.zoom;
    const originX = width * 0.5 - (minX + maxX) * 0.5 * scale + camera.panX;
    const originY = height * 0.5 - (minY + maxY) * 0.5 * scale + camera.panY;

    const project = (pt) => {
      const z = pt.length > 2 ? pt[2] : 0;
      const [rx, ry, depth] = raw(pt[0], pt[1], z);
      return { x: originX + rx * scale, y: originY + ry * scale, depth };
    };

    // Inverse 2x2 for XY floor dragging:
    // dx_screen = scale * (c * dx - s * dy)
    // dy_screen = scale * (s*si * dx + c*si * dy)
    const det = scale * scale * si;
    const screenDeltaToFloorDelta = (dsx, dsy) => {
      if (Math.abs(det) < 1e-12) return [0, 0];
      const dx = (c * si * dsx + s * dsy) / (scale * si);
      const dy = (-s * si * dsx + c * dsy) / (scale * si);
      return [dx, dy];
    };

    const depthAxis = [s * co, c * co, si];
    return { project, scale, depthAxis, screenDeltaToFloorDelta, orbit, yaw };
  }

  function createRenderer(canvas) {
    const ctx = canvas.getContext('2d');
    let lastProjection = null;
    let lastPointHits = [];

    function render(state) {
      const box = canvas.getBoundingClientRect();
      const width = Math.max(1, Math.round(box.width));
      const height = Math.max(1, Math.round(box.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);

      if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Background radial gradient (seamless with #100d0f page)
      const bg = ctx.createRadialGradient(
        width * 0.54, height * 0.37, 10,
        width * 0.54, height * 0.37, Math.max(width, height) * 0.72
      );
      bg.addColorStop(0, '#1e171b');
      bg.addColorStop(1, '#100d0f');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, width, height);

      const proj = makeProjection(width, height, state.camera);
      lastProjection = proj;
      const { project, orbit, depthAxis } = proj;

      const drawPoly = (pts3d, fill, stroke, lineWidth = 1) => {
        if (pts3d.length < 3) return;
        ctx.beginPath();
        for (let i = 0; i < pts3d.length; i++) {
          const p = project(pts3d[i]);
          if (i === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }
        ctx.closePath();
        if (fill) {
          ctx.fillStyle = fill;
          ctx.fill();
        }
        if (stroke) {
          ctx.strokeStyle = stroke;
          ctx.lineWidth = lineWidth;
          ctx.stroke();
        }
      };

      const drawLine = (pts3d, color, lineWidth = 1, dashed = false) => {
        if (pts3d.length < 2) return;
        ctx.save();
        if (dashed) ctx.setLineDash([5, 4]);
        ctx.beginPath();
        for (let i = 0; i < pts3d.length; i++) {
          const p = project(pts3d[i]);
          if (i === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }
        ctx.strokeStyle = color;
        ctx.lineWidth = lineWidth;
        ctx.stroke();
        ctx.restore();
      };

      const drawCircle = (pt2d, r, fill, stroke, lw = 1.4) => {
        ctx.beginPath();
        ctx.arc(pt2d.x, pt2d.y, r, 0, Math.PI * 2);
        if (fill) {
          ctx.fillStyle = fill;
          ctx.fill();
        }
        if (stroke) {
          ctx.strokeStyle = stroke;
          ctx.lineWidth = lw;
          ctx.stroke();
        }
      };

      // Exterior survey grid
      for (let k = -10; k <= 10; k++) {
        const col = k % 5 === 0 ? '#32282e' : '#241c21';
        drawLine([[k, -10, 0], [k, 10, 0]], col, 0.7);
        drawLine([[-10, k, 0], [10, k, 0]], col, 0.7);
      }

      // Soft contact shadow
      ctx.beginPath();
      for (let i = 0; i < OUTSIDE.length; i++) {
        const p = project([OUTSIDE[i][0], OUTSIDE[i][1], 0]);
        if (i === 0) ctx.moveTo(p.x, p.y + 9);
        else ctx.lineTo(p.x, p.y + 9);
      }
      ctx.closePath();
      ctx.fillStyle = '#090708';
      ctx.fill();

      // Interior floor & clipped 0.5m grid
      const floor3d = FLOOR.map(([x, y]) => [x, y, 0]);
      ctx.save();
      ctx.beginPath();
      for (let i = 0; i < floor3d.length; i++) {
        const p = project(floor3d[i]);
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
      ctx.closePath();
      ctx.fillStyle = '#584e50';
      ctx.fill();
      ctx.clip();
      for (let k = -16; k <= 16; k++) {
        drawLine([[k * 0.5, -10, 0], [k * 0.5, 10, 0]], '#665b5e', 0.65);
        drawLine([[-10, k * 0.5, 0], [10, k * 0.5, 0]], '#665b5e', 0.65);
      }
      ctx.restore();
      drawPoly(floor3d, null, '#2b2427', 1);

      // Wall depth & near/far classification
      const wallsOrder = [];
      for (let i = 0; i < FLOOR.length; i++) {
        const j = (i + 1) % FLOOR.length;
        const a = FLOOR[i], b = FLOOR[j];
        const ex = b[0] - a[0], ey = b[1] - a[1];
        const facing = -ey * Math.sin(proj.yaw) + ex * Math.cos(proj.yaw);
        const near = orbit && facing < -1e-4;
        const depth = ((a[0] + b[0]) * 0.5) * depthAxis[0] + ((a[1] + b[1]) * 0.5) * depthAxis[1];
        wallsOrder.push({ index: i, near, depth });
      }
      wallsOrder.sort((u, v) => u.depth - v.depth);

      const drawWall = (index, near) => {
        const j = (index + 1) % FLOOR.length;
        const a = FLOOR[index], b = FLOOR[j];
        const oa = OUTSIDE[index], ob = OUTSIDE[j];
        if (!orbit) {
          drawPoly([[oa[0], oa[1], 0], [ob[0], ob[1], 0], [b[0], b[1], 0], [a[0], a[1], 0]], '#e8dec7', '#2b2427', 1);
          return;
        }
        const cut = near;
        const ex = b[0] - a[0], ey = b[1] - a[1];
        const edgeLen2 = ex * ex + ey * ey;
        const shade = (ex * depthAxis[0] + ey * depthAxis[1]) > 0 ? '#776c70' : '#8a7e82';
        const toOutside = (p) => {
          const t = ((p[0] - a[0]) * ex + (p[1] - a[1]) * ey) / edgeLen2;
          return [oa[0] + t * (ob[0] - oa[0]), oa[1] + t * (ob[1] - oa[1]), p[2]];
        };

        for (const s of SURFACES) {
          if (s.wallTag !== index) continue;
          const clipped = clipHeight(s.vertices, cut ? 0.48 : WALL_DISPLAY_TOP);
          if (clipped.length < 3) continue;
          if (near) {
            drawPoly(clipped.map(toOutside), '#5c5256', '#262023', 0.9);
          }
          drawPoly(clipped, shade, '#3f373a', 1);

          const topPts = clipped
            .filter(p => p[2] > 0.001)
            .sort((p, q) => ((p[0] - a[0]) * ex + (p[1] - a[1]) * ey) - ((q[0] - a[0]) * ex + (q[1] - a[1]) * ey));
          for (let k = 0; k + 1 < topPts.length; k++) {
            const p = topPts[k], q = topPts[k + 1];
            drawPoly([toOutside(p), toOutside(q), q, p], cut ? '#bdb3a0' : '#e8dec7', '#2b2427', 0.9);
          }
          if (cut) {
            const full = clipHeight(s.vertices, WALL_DISPLAY_TOP);
            const fullTop = full
              .filter(p => p[2] > 0.001)
              .sort((p, q) => ((p[0] - a[0]) * ex + (p[1] - a[1]) * ey) - ((q[0] - a[0]) * ex + (q[1] - a[1]) * ey));
            if (fullTop.length > 1) {
              drawLine(fullTop, '#6e6367', 0.9, true);
            }
          }
        }
      };

      // Far walls
      for (const w of wallsOrder) {
        if (!w.near) drawWall(w.index, false);
      }

      // Interior structure & CAD fixtures
      const primitives = [];
      for (const s of SURFACES) {
        if (s.wallTag === -1 && s.surfaceKind === 'wall') {
          primitives.push({ verts: s.vertices, fill: '#7c8471', stroke: '#4c5644' });
        }
      }
      if (DATA.beamCeiling && WALL_DISPLAY_TOP >= 3.06) {
        primitives.push({ verts: DATA.beamCeiling, fill: '#a2a68e', stroke: '#4c5644' });
      }
      for (const fixture of DATA.fixtures) {
        for (let i = 0; i < fixture.faces.length; i++) {
          let fill;
          if (fixture.name === 'Estore') {
            fill = i % 2 ? '#738375' : '#8c9b88';
          } else if (fixture.name.startsWith('Porta')) {
            fill = i % 2 ? '#7a705b' : '#948871';
          } else if (fixture.name === 'KLIPPAN_Sofa') {
            fill = i % 2 ? '#616c78' : '#737f8c';
          } else {
            fill = i % 2 ? '#6b7480' : '#7e8895';
          }
          primitives.push({ verts: fixture.faces[i], fill, stroke: '#4d5748' });
        }
      }

      primitives.sort((u, v) => {
        const cu = u.verts.reduce((acc, p) => [acc[0] + p[0], acc[1] + p[1], acc[2] + p[2]], [0, 0, 0]);
        const cv = v.verts.reduce((acc, p) => [acc[0] + p[0], acc[1] + p[1], acc[2] + p[2]], [0, 0, 0]);
        const du = (cu[0] * depthAxis[0] + cu[1] * depthAxis[1] + cu[2] * depthAxis[2]) / u.verts.length;
        const dv = (cv[0] * depthAxis[0] + cv[1] * depthAxis[1] + cv[2] * depthAxis[2]) / v.verts.length;
        return du - dv;
      });

      for (const prim of primitives) {
        const verts = orbit
          ? clipHeight(prim.verts, WALL_DISPLAY_TOP)
          : prim.verts.map(v => [v[0], v[1], 0]);
        if (verts.length >= 3) {
          drawPoly(verts, prim.fill, prim.stroke, 0.85);
        }
      }

      // Draw up to 48 strongest nominal reflection paths
      if (state.paths && state.paths.length) {
        const nominal = [];
        for (let k = 0; k < state.paths.length; k++) {
          if (state.paths[k].nominal) {
            nominal.push({
              path: state.paths[k],
              covered: Boolean(state.coveredFlags && state.coveredFlags[k])
            });
          }
        }
        nominal.sort((a, b) => b.path.totalEnergy - a.path.totalEnergy);
        const topPaths = nominal.slice(0, 48);
        const alpha = state.stale ? 0.25 : 0.72;

        for (const item of topPaths) {
          const pts = [item.path.source, ...item.path.bounces.map(b => b.xyz), item.path.receiver];
          const col = item.covered
            ? `rgba(79, 169, 181, ${alpha})`
            : `rgba(207, 93, 135, ${alpha})`;
          drawLine(pts, col, item.covered ? 1.2 : 1.05);
        }
      }

      // Placed acoustic panels
      const panelsWithDepth = state.panels.map((p, i) => {
        const base = FLOOR[p.wall];
        const unit = WALL_UNITS[p.wall];
        const cx = base[0] + p.along * unit[0];
        const cy = base[1] + p.along * unit[1];
        const depth = cx * depthAxis[0] + cy * depthAxis[1] + p.height * depthAxis[2];
        return { p, i, depth };
      });
      panelsWithDepth.sort((a, b) => a.depth - b.depth);

      for (const { p, i } of panelsWithDepth) {
        const [w, h] = Acoustics.panelDimensions(p.kind, false);
        const base = FLOOR[p.wall];
        const unit = WALL_UNITS[p.wall];
        const cx = base[0] + p.along * unit[0] - unit[1] * 0.025;
        const cy = base[1] + p.along * unit[1] + unit[0] * 0.025;
        const ax = cx - (w * 0.5) * unit[0], ay = cy - (w * 0.5) * unit[1];
        const bx = cx + (w * 0.5) * unit[0], by = cy + (w * 0.5) * unit[1];
        const selected = i === state.selectedPanel;
        const borderCol = selected ? '#f4c14d' : '#a8dde3';
        const fillCol = selected ? '#6ec2cd' : '#4fa9b5';

        if (orbit) {
          drawPoly(
            [
              [ax, ay, p.height - h * 0.5],
              [bx, by, p.height - h * 0.5],
              [bx, by, p.height + h * 0.5],
              [ax, ay, p.height + h * 0.5]
            ],
            fillCol,
            borderCol,
            selected ? 2.2 : 1.2
          );
          const mid = project([cx, cy, p.height]);
          ctx.font = '700 11px "Courier Prime", Consolas, monospace';
          ctx.fillStyle = '#100d0f';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(String(i + 1), mid.x, mid.y);
        } else {
          drawLine([[ax, ay, 0], [bx, by, 0]], borderCol, selected ? 7 : 5);
          const mid = project([cx - unit[1] * 0.22, cy + unit[0] * 0.22, 0]);
          ctx.font = '700 11px "Courier Prime", Consolas, monospace';
          ctx.fillStyle = selected ? '#f4c14d' : '#f4ecd6';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(String(i + 1), mid.x, mid.y);
        }
      }

      // Points (speakers, drums, musicians)
      const ptsIndexed = state.points.map((pt, idx) => ({
        pt,
        idx,
        depth: pt.x * depthAxis[0] + pt.y * depthAxis[1] + pt.z * depthAxis[2]
      }));
      ptsIndexed.sort((a, b) => a.depth - b.depth);

      lastPointHits = [];
      const labels = [];

      for (const { pt, idx } of ptsIndexed) {
        const selected = idx === state.selectedPoint;
        const color = POINT_COLORS[pt.kind] || '#a8d6ff';
        const loc = project([pt.x, pt.y, pt.z]);
        lastPointHits.push({ idx, x: loc.x, y: loc.y });

        if (orbit) {
          drawLine([[pt.x, pt.y, 0], [pt.x, pt.y, pt.z]], '#a1ad93', 0.85, true);
          drawCircle(project([pt.x, pt.y, 0]), 3, '#4d594b', '#9ca88e', 1);
        }

        if (pt.kind === 'top' || pt.kind === 'sub') {
          const { forward, right, up } = Acoustics.speakerBasis(pt);
          const len = pt.kind === 'sub' ? 0.42 : (selected ? 1.0 : 0.58);
          const head = [
            pt.x + forward[0] * len,
            pt.y + forward[1] * len,
            pt.z + forward[2] * len
          ];
          if (selected && pt.kind === 'top') {
            const hSpread = len * Math.tan(45 * DEG);
            const vSpread = len * Math.tan(30 * DEG);
            for (const side of [-1, 1]) {
              drawLine(
                [
                  [pt.x, pt.y, pt.z],
                  [head[0] + side * right[0] * hSpread, head[1] + side * right[1] * hSpread, head[2] + side * right[2] * hSpread]
                ],
                'rgba(255, 208, 139, 0.45)',
                1
              );
              if (orbit) {
                drawLine(
                  [
                    [pt.x, pt.y, pt.z],
                    [head[0] + side * up[0] * vSpread, head[1] + side * up[1] * vSpread, head[2] + side * up[2] * vSpread]
                  ],
                  'rgba(255, 208, 139, 0.35)',
                  1
                );
              }
            }
          }
          drawLine([[pt.x, pt.y, pt.z], head], color, selected ? 2.2 : 1.5);
          drawCircle(project(head), selected ? 2.8 : 2, color, null, 0);
        }

        if (selected) {
          drawCircle(loc, 9.5, null, '#f4c14d', 2);
        }
        drawCircle(loc, selected ? 6.5 : 5.2, color, '#100d0f', 1.6);
        labels.push({ x: loc.x, y: loc.y, name: pt.name, color, selected });
      }

      // Near walls drawn last in 3D orbit (cutaway at 0.48 m)
      for (const w of wallsOrder) {
        if (w.near) drawWall(w.index, true);
      }

      // Crisp labels with collision avoidance
      ctx.font = '700 11.5px "Courier Prime", Consolas, monospace';
      const placedBoxes = [];
      for (const lbl of labels) {
        const tw = ctx.measureText(lbl.name).width;
        const th = 14;
        const offsets = [
          [10, -10],
          [10, 14],
          [-tw - 10, -10],
          [-tw - 10, 14],
          [-tw * 0.5, -18],
          [-tw * 0.5, 20]
        ];
        let lx = lbl.x + 10, ly = lbl.y - 10;
        for (const [ox, oy] of offsets) {
          const cx = lbl.x + ox;
          const cy = lbl.y + oy;
          if (cx < 6 || cx + tw > width - 6 || cy - th < 6 || cy > height - 6) continue;
          const overlaps = placedBoxes.some(b =>
            cx < b.x + b.w + 4 && cx + tw + 4 > b.x &&
            cy - th < b.y + 4 && cy + 4 > b.y - th
          );
          if (!overlaps) {
            lx = cx;
            ly = cy;
            break;
          }
        }
        placedBoxes.push({ x: lx, y: ly, w: tw });
        ctx.fillStyle = 'rgba(16, 13, 15, 0.86)';
        ctx.fillRect(lx - 3, ly - 10, tw + 6, 14);
        ctx.fillStyle = lbl.selected ? '#f4c14d' : lbl.color;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(lbl.name, lx, ly - 3);
      }

      // Scale bar (1 m) at bottom-left
      const barPx = proj.scale;
      const bx = 14, by = height - 16;
      ctx.strokeStyle = '#f4ecd6';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(bx, by - 4);
      ctx.lineTo(bx, by);
      ctx.lineTo(bx + barPx, by);
      ctx.lineTo(bx + barPx, by - 4);
      ctx.stroke();
      ctx.font = '400 11px "Courier Prime", Consolas, monospace';
      ctx.fillStyle = '#f4ecd6';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText('1 m', bx + barPx + 7, by + 2);
    }

    function hitTestPoint(sx, sy) {
      let bestIdx = -1;
      let bestDist = 15;
      for (let i = lastPointHits.length - 1; i >= 0; i--) {
        const h = lastPointHits[i];
        const d = Math.hypot(h.x - sx, h.y - sy);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = h.idx;
        }
      }
      return bestIdx;
    }

    function screenDeltaToFloorDelta(dx, dy) {
      return lastProjection ? lastProjection.screenDeltaToFloorDelta(dx, dy) : [0, 0];
    }

    return { render, hitTestPoint, screenDeltaToFloorDelta };
  }

  global.StudioRenderer = { createRenderer };
})(window);
