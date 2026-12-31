const KIND_COLORS = {
  core: { main: '#F4C17A', glow: 'rgba(230, 168, 92, 0.54)', ring: 'rgba(230, 168, 92, 0.36)' },
  hub: { main: '#82D4EE', glow: 'rgba(100, 200, 232, 0.42)', ring: 'rgba(100, 200, 232, 0.28)' },
  project: { main: '#E6A85C', glow: 'rgba(230, 168, 92, 0.38)', ring: 'rgba(230, 168, 92, 0.22)' },
  note: { main: '#64C8E8', glow: 'rgba(100, 200, 232, 0.36)', ring: 'rgba(100, 200, 232, 0.2)' },
  vault: { main: '#5EEAD4', glow: 'rgba(94, 234, 212, 0.38)', ring: 'rgba(94, 234, 212, 0.24)' },
  bookmark: { main: '#9AB9D9', glow: 'rgba(154, 185, 217, 0.30)', ring: 'rgba(154, 185, 217, 0.16)' },
  deliverable: { main: '#D4A872', glow: 'rgba(212, 168, 114, 0.32)', ring: 'rgba(212, 168, 114, 0.18)' },
};

const ORIGIN_COLORS = {
  Antigravity: { main: '#E6A85C', glow: 'rgba(230, 168, 92, 0.4)', ring: 'rgba(230, 168, 92, 0.24)' },
  Codex: { main: '#7CC7A8', glow: 'rgba(124, 199, 168, 0.38)', ring: 'rgba(124, 199, 168, 0.22)' },
  Gemini: { main: '#64C8E8', glow: 'rgba(100, 200, 232, 0.4)', ring: 'rgba(100, 200, 232, 0.24)' },
};

function hashSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

export class KnowledgeGalaxy {
  constructor(canvas, { onSelect } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onSelect = onSelect || (() => {});

    this.width = 800;
    this.height = 600;
    this.dpr = 1;

    this.active = false;
    this.rafId = null;
    this.lastTime = 0;
    this.elapsed = 0;

    // 轨道相机
    this.yaw = 0.55;
    this.pitch = 0.42;
    this.distance = 680;
    this.targetYaw = 0.55;
    this.targetPitch = 0.42;
    this.targetDist = 680;
    this.focus = { x: 0, y: 0, z: 0 };
    this.targetFocus = { x: 0, y: 0, z: 0 };
    this.autoRotate = true;

    // 布局与力导向参数（借鉴 3d-force-graph & Obsidian Graph View）
    this.layoutMode = 'orbit'; // 'orbit' | 'force'
    this.repulsion = 1400;
    this.linkDist = 110;
    this.simEnergy = 0;

    this.filterKind = 'all';
    this.filterOrigin = 'all';
    this.searchQuery = '';
    this.nodes = [];
    this.edges = [];
    this.neighborMap = new Map();
    this.projected = [];
    this.selectedId = null;
    this.hoveredId = null;

    this.stars = Array.from({ length: 260 }, (_, i) => ({
      x: (Math.sin(i * 12.9898) * 43758.5453) % 1,
      y: (Math.sin(i * 78.233) * 43758.5453) % 1,
      z: 0.25 + (Math.abs(Math.sin(i * 39.17)) % 1) * 0.75,
      r: 0.6 + (Math.abs(Math.cos(i * 19.3)) % 1) * 1.4,
      twinkle: (i * 0.7) % (Math.PI * 2),
    }));

    this.dragging = false;
    this.dragNode = null;
    this.dragMoved = false;
    this.lastPointer = { x: 0, y: 0 };

    this.bindEvents();
    this.resize();
  }

  bindEvents() {
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => {
      const rect = c.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      this.dragging = true;
      this.dragMoved = false;
      this.lastPointer = { x: e.clientX, y: e.clientY };

      if (e.shiftKey) {
        const hit = this.pickNode(px, py);
        if (hit && hit.raw.kind !== 'core') {
          this.dragNode = hit.raw;
          this.dragNode.pinnedPos = true;
          this.simEnergy = 1.0;
        }
      }
      c.setPointerCapture(e.pointerId);
    });

    c.addEventListener('pointermove', (e) => {
      const rect = c.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;

      if (this.dragging) {
        const dx = e.clientX - this.lastPointer.x;
        const dy = e.clientY - this.lastPointer.y;
        if (Math.abs(dx) + Math.abs(dy) > 3) this.dragMoved = true;
        this.lastPointer = { x: e.clientX, y: e.clientY };

        if (this.dragNode) {
          const factor = this.distance / (Math.min(this.width, this.height) * 0.88);
          const cy = Math.cos(this.yaw);
          const sy = Math.sin(this.yaw);
          const cp = Math.cos(this.pitch);
          const sp = Math.sin(this.pitch);
          this.dragNode.x += (dx * cy + dy * sp * sy) * factor;
          this.dragNode.y += (-dy * cp) * factor;
          this.dragNode.z += (-dx * sy + dy * sp * cy) * factor;
          this.dragNode.baseX = this.dragNode.x;
          this.dragNode.baseY = this.dragNode.y;
          this.dragNode.baseZ = this.dragNode.z;
          this.dragNode.vx = 0; this.dragNode.vy = 0; this.dragNode.vz = 0;
          this.simEnergy = 1.0;
          return;
        }

        this.targetYaw -= dx * 0.0065;
        this.targetPitch = Math.max(-1.25, Math.min(1.25, this.targetPitch + dy * 0.0058));
        return;
      }

      const hit = this.pickNode(px, py);
      this.hoveredId = hit ? hit.id : null;
      c.style.cursor = hit ? 'pointer' : 'grab';
    });

    c.addEventListener('pointerup', (e) => {
      if (!this.dragging) return;
      this.dragging = false;
      this.dragNode = null;
      if (!this.dragMoved) {
        const rect = c.getBoundingClientRect();
        const hit = this.pickNode(e.clientX - rect.left, e.clientY - rect.top);
        this.selectedId = hit ? hit.id : null;
        this.onSelect(hit ? hit.raw : null);
      }
    });

    c.addEventListener('dblclick', (e) => {
      const rect = c.getBoundingClientRect();
      const hit = this.pickNode(e.clientX - rect.left, e.clientY - rect.top);
      if (hit) {
        this.targetFocus = { x: hit.raw.x, y: hit.raw.y, z: hit.raw.z };
        this.targetDist = Math.max(200, Math.min(340, this.targetDist * 0.62));
        this.selectedId = hit.id;
        this.onSelect(hit.raw);
      } else {
        this.resetCamera();
      }
    });

    c.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.targetDist = Math.max(160, Math.min(1500, this.targetDist + e.deltaY * 0.52));
      },
      { passive: false }
    );
  }

  resize() {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const rect = parent.getBoundingClientRect();
    this.width = Math.max(300, Math.round(rect.width));
    this.height = Math.max(260, Math.round(rect.height));
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = this.width * this.dpr;
    this.canvas.height = this.height * this.dpr;
  }

  setData(graph) {
    const rawNodes = graph?.nodes || [];
    const rawEdges = graph?.edges || [];

    const hubAngles = {
      Antigravity: 0.15,
      Codex: Math.PI * 0.52,
      Gemini: Math.PI * 0.9,
      notes: Math.PI * 1.25,
      bookmarks: Math.PI * 1.56,
      deliverables: Math.PI * 1.84,
    };

    const hubCenters = {};
    const countByDomain = {};

    const placed = rawNodes.map((n) => {
      const seed = hashSeed(n.id);
      const seed2 = hashSeed(n.id + '::b');
      let x = 0, y = 0, z = 0;

      if (n.kind === 'core') {
        x = 0; y = 0; z = 0;
      } else if (n.kind === 'hub') {
        const ang = hubAngles[n.group] ?? seed * Math.PI * 2;
        const rad = 185;
        x = Math.cos(ang) * rad;
        z = Math.sin(ang) * rad;
        y = (seed - 0.5) * 48;
        hubCenters[n.group] = { x, y, z, ang };
      } else {
        const domain =
          n.kind === 'project' ? (n.origin || 'Antigravity')
            : (n.kind === 'note' || n.kind === 'vault') ? 'notes'
              : n.kind === 'bookmark' ? 'bookmarks'
                : 'deliverables';
        countByDomain[domain] = (countByDomain[domain] || 0) + 1;
        const idx = countByDomain[domain];
        const center = hubCenters[domain] || { x: 0, y: 0, z: 0, ang: seed * Math.PI * 2 };
        const ringStep = Math.floor(idx / 8);
        const orbitR = 78 + ringStep * 52 + (idx % 3) * 18;
        const theta = center.ang + idx * 0.92 + seed * 0.4;
        const elev = (seed2 - 0.5) * 110 + Math.sin(idx * 0.8) * 35;
        x = center.x + Math.cos(theta) * orbitR;
        z = center.z + Math.sin(theta) * orbitR;
        y = center.y + elev;
      }

      return {
        ...n,
        x, y, z,
        baseX: x, baseY: y, baseZ: z,
        vx: 0, vy: 0, vz: 0,
        pinnedPos: false,
        phase: seed * Math.PI * 2,
      };
    });

    this.nodes = placed;
    const byId = new Map(placed.map((n) => [n.id, n]));
    this.edges = rawEdges
      .map((e, i) => ({ ...e, src: byId.get(e.source), dst: byId.get(e.target), seed: (i * 0.37) % 1 }))
      .filter((e) => e.src && e.dst);

    // 构建 1-hop 邻域表用于高亮聚焦
    this.neighborMap = new Map();
    for (const n of placed) this.neighborMap.set(n.id, new Set([n.id]));
    for (const e of this.edges) {
      this.neighborMap.get(e.src.id)?.add(e.dst.id);
      this.neighborMap.get(e.dst.id)?.add(e.src.id);
    }
    this.simEnergy = this.layoutMode === 'force' ? 1.0 : 0;
  }

  setLayoutMode(mode) {
    this.layoutMode = mode === 'force' ? 'force' : 'orbit';
    if (this.layoutMode === 'force') {
      this.simEnergy = 1.0;
    } else {
      for (const n of this.nodes) {
        if (!n.pinnedPos) {
          n.vx = 0; n.vy = 0; n.vz = 0;
        }
      }
    }
  }

  setPhysicsParams({ repulsion, linkDist }) {
    if (Number.isFinite(repulsion)) this.repulsion = repulsion;
    if (Number.isFinite(linkDist)) this.linkDist = linkDist;
    if (this.layoutMode === 'force') this.simEnergy = 1.0;
  }

  setFilterKind(kind) { this.filterKind = kind || 'all'; }
  setFilterOrigin(origin) { this.filterOrigin = origin || 'all'; }
  setSearchQuery(q) { this.searchQuery = String(q || '').trim().toLowerCase(); }
  toggleAutoRotate() { this.autoRotate = !this.autoRotate; return this.autoRotate; }

  resetCamera() {
    this.targetYaw = 0.55;
    this.targetPitch = 0.42;
    this.targetDist = 680;
    this.targetFocus = { x: 0, y: 0, z: 0 };
    for (const n of this.nodes) n.pinnedPos = false;
  }

  setActive(active) {
    this.active = Boolean(active);
    if (this.active && !this.rafId) {
      this.lastTime = performance.now();
      const tick = (now) => {
        if (!this.active) { this.rafId = null; return; }
        const dt = Math.min(0.05, (now - this.lastTime) / 1000);
        this.lastTime = now;
        this.update(dt);
        this.render();
        this.rafId = requestAnimationFrame(tick);
      };
      this.rafId = requestAnimationFrame(tick);
    } else if (!this.active && this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  nodeMatchesFilter(n) {
    if (n.kind === 'core' || n.kind === 'hub') return true;
    if (this.filterKind !== 'all' && n.kind !== this.filterKind) return false;
    if (this.filterOrigin !== 'all' && (n.origin || '') !== this.filterOrigin) return false;
    return true;
  }

  nodeMatchesSearch(n) {
    if (!this.searchQuery) return true;
    return (
      n.label.toLowerCase().includes(this.searchQuery) ||
      (n.group || '').toLowerCase().includes(this.searchQuery) ||
      (n.origin || '').toLowerCase().includes(this.searchQuery) ||
      (n.stack || '').toLowerCase().includes(this.searchQuery) ||
      (n.summary || '').toLowerCase().includes(this.searchQuery)
    );
  }

  stepForcePhysics(dt) {
    const nodes = this.nodes;
    const nLen = nodes.length;
    if (!nLen || this.simEnergy <= 0.01) return;

    const kRepel = this.repulsion * 0.14;
    const step = Math.min(0.032, dt) * 1.4;

    // 1. 库仑排斥力
    for (let i = 0; i < nLen; i++) {
      const a = nodes[i];
      if (a.kind === 'core' || a.pinnedPos) continue;
      for (let j = i + 1; j < nLen; j++) {
        const b = nodes[j];
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        let dz = a.z - b.z;
        const d2 = dx * dx + dy * dy + dz * dz + 120;
        const f = kRepel / d2;
        const invD = 1 / Math.sqrt(d2);
        dx *= invD; dy *= invD; dz *= invD;
        a.vx += dx * f; a.vy += dy * f; a.vz += dz * f;
        if (b.kind !== 'core' && !b.pinnedPos) {
          b.vx -= dx * f; b.vy -= dy * f; b.vz -= dz * f;
        }
      }
    }

    // 2. 胡克弹簧连线拉力
    for (const e of this.edges) {
      const a = e.src;
      const b = e.dst;
      let dx = b.x - a.x;
      let dy = b.y - a.y;
      let dz = b.z - a.z;
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
      const rest = e.kind === 'orbit' ? this.linkDist * 1.75 : e.kind === 'wikilink' ? this.linkDist * 0.95 : this.linkDist;
      const stiff = e.kind === 'wikilink' ? 0.045 : 0.025;
      const pull = (dist - rest) * stiff;
      dx /= dist; dy /= dist; dz /= dist;
      if (a.kind !== 'core' && !a.pinnedPos) {
        a.vx += dx * pull; a.vy += dy * pull; a.vz += dz * pull;
      }
      if (b.kind !== 'core' && !b.pinnedPos) {
        b.vx -= dx * pull; b.vy -= dy * pull; b.vz -= dz * pull;
      }
    }

    // 3. 中心引力与速度阻尼积分
    let totalSpeed = 0;
    for (const n of nodes) {
      if (n.kind === 'core' || n.pinnedPos) continue;
      n.vx -= n.x * 0.008;
      n.vy -= n.y * 0.011;
      n.vz -= n.z * 0.008;
      n.vx *= 0.84; n.vy *= 0.84; n.vz *= 0.84;
      n.x += n.vx * step * 6;
      n.y += n.vy * step * 6;
      n.z += n.vz * step * 6;
      totalSpeed += Math.abs(n.vx) + Math.abs(n.vy) + Math.abs(n.vz);
    }
    if (totalSpeed < 0.8 && !this.dragNode) this.simEnergy *= 0.96;
  }

  update(dt) {
    this.elapsed += dt;
    if (this.autoRotate && !this.dragging) this.targetYaw += dt * 0.07;

    const damp = 1 - Math.exp(-dt * 8.5);
    this.yaw += (this.targetYaw - this.yaw) * damp;
    this.pitch += (this.targetPitch - this.pitch) * damp;
    this.distance += (this.targetDist - this.distance) * damp;
    this.focus.x += (this.targetFocus.x - this.focus.x) * damp;
    this.focus.y += (this.targetFocus.y - this.focus.y) * damp;
    this.focus.z += (this.targetFocus.z - this.focus.z) * damp;

    if (this.layoutMode === 'force') {
      this.stepForcePhysics(dt);
    } else {
      for (const n of this.nodes) {
        if (n.kind === 'core' || n.pinnedPos) continue;
        n.x += (n.baseX - n.x) * damp * 0.6;
        n.z += (n.baseZ - n.z) * damp * 0.6;
        n.y += (n.baseY + Math.sin(this.elapsed * 0.7 + n.phase) * 5 - n.y) * damp * 0.7;
      }
    }
  }

  project(x, y, z) {
    const dx = x - this.focus.x;
    const dy = y - this.focus.y;
    const dz = z - this.focus.z;

    const cy = Math.cos(this.yaw);
    const sy = Math.sin(this.yaw);
    const rx = dx * cy - dz * sy;
    const rz1 = dx * sy + dz * cy;

    const cp = Math.cos(this.pitch);
    const sp = Math.sin(this.pitch);
    const ry = dy * cp - rz1 * sp;
    const rz = dy * sp + rz1 * cp + this.distance;

    if (rz < 35) return null;
    const fov = Math.min(this.width, this.height) * 0.88;
    const scale = fov / rz;
    return { x: this.width * 0.5 + rx * scale, y: this.height * 0.5 - ry * scale, z: rz, scale };
  }

  pickNode(px, py) {
    let best = null;
    let bestDist = Infinity;
    for (let i = this.projected.length - 1; i >= 0; i--) {
      const p = this.projected[i];
      if (!p.visible) continue;
      const r = Math.max(11, p.radius + 7);
      const d = Math.hypot(px - p.x, py - p.y);
      if (d <= r && d < bestDist) { best = p; bestDist = d; }
    }
    return best;
  }

  getNodePalette(raw) {
    if (raw.kind === 'project' && ORIGIN_COLORS[raw.origin]) return ORIGIN_COLORS[raw.origin];
    return KIND_COLORS[raw.kind] || KIND_COLORS.bookmark;
  }

  render() {
    const ctx = this.ctx;
    ctx.save();
    ctx.scale(this.dpr, this.dpr);

    const bg = ctx.createRadialGradient(
      this.width * 0.5, this.height * 0.45, 20,
      this.width * 0.5, this.height * 0.5, Math.max(this.width, this.height) * 0.72
    );
    bg.addColorStop(0, '#0E1929');
    bg.addColorStop(0.55, '#070D17');
    bg.addColorStop(1, '#03060B');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, this.width, this.height);

    // 视差星尘
    for (const s of this.stars) {
      const sx = ((s.x * this.width - this.yaw * 110 * s.z) % this.width + this.width) % this.width;
      const sy = ((s.y * this.height + this.pitch * 90 * s.z) % this.height + this.height) % this.height;
      const alpha = (0.18 + 0.3 * s.z) * (0.72 + 0.28 * Math.sin(this.elapsed * 1.4 + s.twinkle));
      ctx.fillStyle = `rgba(210, 228, 250, ${alpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(sx, sy, s.r * s.z, 0, Math.PI * 2);
      ctx.fill();
    }

    // 轨道参考环
    if (this.layoutMode === 'orbit') {
      for (const ringR of [185, 310, 440]) {
        ctx.strokeStyle = ringR === 185 ? 'rgba(230, 168, 92, 0.14)' : 'rgba(130, 175, 220, 0.07)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        let started = false;
        for (let i = 0; i <= 72; i++) {
          const a = (i / 72) * Math.PI * 2;
          const p = this.project(Math.cos(a) * ringR, 0, Math.sin(a) * ringR);
          if (!p) { started = false; continue; }
          if (!started) { ctx.moveTo(p.x, p.y); started = true; }
          else ctx.lineTo(p.x, p.y);
        }
        ctx.stroke();
      }
    }

    const activeFocusId = this.hoveredId || this.selectedId;
    const activeNeighbors = activeFocusId ? this.neighborMap.get(activeFocusId) : null;

    const projMap = new Map();
    const list = [];
    for (const n of this.nodes) {
      const p = this.project(n.x, n.y, n.z);
      if (!p) continue;
      const visible = this.nodeMatchesFilter(n);
      const matched = this.nodeMatchesSearch(n);
      const radius = Math.max(3, Math.min(24, (n.size || 1) * 9.2 * p.scale));
      const item = { id: n.id, raw: n, x: p.x, y: p.y, z: p.z, scale: p.scale, radius, visible, matched };
      projMap.set(n.id, item);
      list.push(item);
    }

    list.sort((a, b) => b.z - a.z);
    this.projected = list;

    // 连线绘制 + 1-hop 邻域高亮
    for (const e of this.edges) {
      const a = projMap.get(e.src.id);
      const b = projMap.get(e.dst.id);
      if (!a || !b || !a.visible || !b.visible) continue;
      const focusEdge = activeFocusId && (a.id === activeFocusId || b.id === activeFocusId);
      const dim = (this.searchQuery && (!a.matched || !b.matched) && !focusEdge) || (activeFocusId && !focusEdge);
      const mx = (a.x + b.x) * 0.5;
      const my = (a.y + b.y) * 0.5 - (e.kind === 'wikilink' ? 28 : 10);

      if (e.kind === 'wikilink') {
        ctx.strokeStyle = focusEdge ? 'rgba(100, 200, 232, 0.95)' : dim ? 'rgba(100, 200, 232, 0.06)' : 'rgba(100, 200, 232, 0.45)';
        ctx.lineWidth = focusEdge ? 2.1 : 1.3;
      } else if (e.kind === 'orbit') {
        ctx.strokeStyle = focusEdge ? 'rgba(230, 168, 92, 0.72)' : dim ? 'rgba(230, 168, 92, 0.05)' : 'rgba(230, 168, 92, 0.22)';
        ctx.lineWidth = focusEdge ? 1.8 : 1.2;
      } else {
        ctx.strokeStyle = focusEdge ? 'rgba(230, 168, 92, 0.62)' : dim ? 'rgba(155, 185, 215, 0.03)' : 'rgba(155, 185, 215, 0.11)';
        ctx.lineWidth = focusEdge ? 1.5 : 0.8;
      }

      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.quadraticCurveTo(mx, my, b.x, b.y);
      ctx.stroke();

      if (e.kind === 'wikilink' || focusEdge) {
        const t = (this.elapsed * 0.36 + e.seed) % 1;
        const it = 1 - t;
        const px = it * it * a.x + 2 * it * t * mx + t * t * b.x;
        const py = it * it * a.y + 2 * it * t * my + t * t * b.y;
        ctx.fillStyle = e.kind === 'wikilink' ? '#9BE4FB' : '#F4C17A';
        ctx.beginPath();
        ctx.arc(px, py, focusEdge ? 2.6 : 1.8, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 绘制星体与防碰撞中文标签
    const placedBoxes = [];
    const collides = (x1, y1, x2, y2) => placedBoxes.some((b) => !(x2 < b[0] || x1 > b[2] || y2 < b[1] || y1 > b[3]));
    const labelQueue = [];

    for (const p of list) {
      if (!p.visible) continue;
      const col = this.getNodePalette(p.raw);
      const isSelected = p.id === this.selectedId;
      const isHovered = p.id === this.hoveredId;
      const isNeighbor = activeNeighbors ? activeNeighbors.has(p.id) : true;
      const searchDim = this.searchQuery && !p.matched && !isSelected && !isHovered;
      const alpha = searchDim ? 0.14 : activeFocusId && !isNeighbor ? 0.2 : 1;

      ctx.globalAlpha = alpha;
      const glowR = p.radius * (p.raw.kind === 'core' ? 4.2 : isSelected || isHovered ? 3.6 : 2.5);
      const grad = ctx.createRadialGradient(p.x, p.y, p.radius * 0.2, p.x, p.y, glowR);
      grad.addColorStop(0, col.glow);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(p.x, p.y, glowR, 0, Math.PI * 2);
      ctx.fill();

      if (isSelected || isHovered || p.raw.pinnedPos || p.raw.kind === 'core' || p.raw.kind === 'hub') {
        ctx.strokeStyle = isSelected || p.raw.pinnedPos ? '#F7D096' : col.ring;
        ctx.lineWidth = isSelected ? 1.8 : 1;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius + 5, 0, Math.PI * 2);
        ctx.stroke();
      }

      const bodyGrad = ctx.createRadialGradient(
        p.x - p.radius * 0.32, p.y - p.radius * 0.34, p.radius * 0.1,
        p.x, p.y, p.radius
      );
      bodyGrad.addColorStop(0, '#FFFFFF');
      bodyGrad.addColorStop(0.45, col.main);
      bodyGrad.addColorStop(1, '#102032');
      ctx.fillStyle = bodyGrad;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
      ctx.fill();

      const wantLabel =
        isSelected ||
        isHovered ||
        p.raw.kind === 'core' ||
        p.raw.kind === 'hub' ||
        (activeFocusId && isNeighbor) ||
        (this.searchQuery && p.matched) ||
        ((p.raw.kind === 'note' || p.raw.kind === 'vault') && p.scale > 0.72) ||
        p.scale > 1.3;

      if (wantLabel) {
        const priority = isSelected || isHovered ? 3 : p.raw.kind === 'core' ? 2 : p.raw.kind === 'hub' ? 1 : 0;
        labelQueue.push({ p, priority, alpha, isSelected, isHovered });
      }
      ctx.globalAlpha = 1;
    }

    ctx.textBaseline = 'middle';
    labelQueue.sort((a, b) => b.priority - a.priority || b.p.scale - a.p.scale);
    for (const item of labelQueue) {
      const { p, priority, alpha, isSelected, isHovered } = item;
      const fontSize = p.raw.kind === 'core' ? 14 : p.raw.kind === 'hub' ? 13 : 12;
      ctx.font = `${isSelected || p.raw.kind === 'core' ? '600' : '500'} ${fontSize}px "Segoe UI Variable Text", "Microsoft YaHei UI", sans-serif`;
      const text = p.raw.label.length > 16 ? p.raw.label.slice(0, 15) + '…' : p.raw.label;
      const tw = ctx.measureText(text).width;
      const tx = p.x + p.radius + 8;
      const ty = p.y;
      const bx1 = tx - 5;
      const by1 = ty - fontSize * 0.68;
      const bx2 = tx + tw + 5;
      const by2 = ty + fontSize * 0.68;
      if (priority < 2 && collides(bx1, by1, bx2, by2)) continue;
      placedBoxes.push([bx1, by1, bx2, by2]);
      ctx.globalAlpha = Math.max(0.28, alpha);
      ctx.fillStyle = 'rgba(4, 8, 14, 0.82)';
      ctx.fillRect(bx1, by1, bx2 - bx1, by2 - by1);
      ctx.fillStyle = isSelected || isHovered ? '#FFFFFF' : '#E2EAF4';
      ctx.fillText(text, tx, ty);
    }
    ctx.globalAlpha = 1;
    ctx.restore();
  }
}
