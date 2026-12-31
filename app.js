import { KnowledgeGalaxy } from './galaxy.js';
import { PathTracerLab } from './raytracer.js';
import { DEMO_DATA, buildDemoGraph } from './demo-data.js';

const STORAGE_NOTES_KEY = 'nexus-demo-notes-v1';
const STORAGE_QUOTAS_KEY = 'nexus-demo-quotas-v1';
const STORAGE_THEME_KEY = 'nexus-theme';

const state = {
  demoMode: false,
  view: 'dashboard',
  overview: null,
  projects: [],
  families: [],
  expandedFamilies: new Set(),
  projectViewMode: 'family',
  bookmarks: [],
  notes: [],
  vaultNotes: [],
  notesSource: 'local',
  activeVaultRelPath: null,
  activeNoteId: null,
  notePinned: false,
  projectOrigin: 'all',
  projectStack: 'all',
  projectQuery: '',
  bookmarkCat: 'all',
  mcpConfig: null,
  paletteItems: [],
  paletteIdx: 0,
};

let galaxy = null;
let raytracer = null;
let toastTimer = null;

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(msg) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2300);
}

async function copyText(text, successMsg = '已复制到剪贴板') {
  try {
    await navigator.clipboard.writeText(text);
    showToast(successMsg);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    showToast(successMsg);
  }
}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `请求失败 (${res.status})`);
  return data;
}

function loadDemoNotes() {
  try {
    const raw = localStorage.getItem(STORAGE_NOTES_KEY);
    if (raw) return JSON.parse(raw);
  } catch { /* ignore */ }
  return JSON.parse(JSON.stringify(DEMO_DATA.notes));
}

function saveDemoNotes(notes) {
  try { localStorage.setItem(STORAGE_NOTES_KEY, JSON.stringify(notes)); } catch { /* ignore */ }
}

function loadDemoQuotas() {
  try {
    const raw = localStorage.getItem(STORAGE_QUOTAS_KEY);
    if (raw) return JSON.parse(raw);
  } catch { /* ignore */ }
  return JSON.parse(JSON.stringify(DEMO_DATA.quotas));
}

function saveDemoQuotas(q) {
  try { localStorage.setItem(STORAGE_QUOTAS_KEY, JSON.stringify(q)); } catch { /* ignore */ }
}

function extractLinksClient(content) {
  const set = new Set();
  const re = /\[\[([^[\]|#]+)(?:[|#][^[\]]*)?\]\]/g;
  let m;
  while ((m = re.exec(String(content || ''))) !== null) {
    if (m[1].trim()) set.add(m[1].trim());
  }
  return Array.from(set);
}

async function openLocalPath(targetPath) {
  if (state.demoMode || !targetPath) {
    showToast('本地文件夹启动仅在本地运行版可用');
    return;
  }
  try {
    await api('/api/open-path', { method: 'POST', body: JSON.stringify({ path: targetPath }) });
    showToast('已在资源管理器中打开');
  } catch (err) {
    showToast(err.message);
  }
}

// ===== 主题与时钟 =====
function applyTheme(theme) {
  const next = ['observatory', 'silver', 'forest'].includes(theme) ? theme : 'observatory';
  document.documentElement.setAttribute('data-theme', next);
  const sel = document.getElementById('theme-select');
  if (sel) sel.value = next;
  try { localStorage.setItem(STORAGE_THEME_KEY, next); } catch { /* ignore */ }
}

function startClock() {
  const el = document.getElementById('live-clock');
  const tick = () => {
    if (el) el.textContent = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  };
  tick();
  setInterval(tick, 1000);
}

// ===== 视图切换 =====
function switchView(name) {
  state.view = name;
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    const active = btn.dataset.view === name;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.view').forEach((sec) => {
    sec.classList.toggle('active', sec.id === `view-${name}`);
  });

  if (name === 'galaxy') {
    ensureGalaxy();
    galaxy.resize();
    loadGraph();
  } else if (name === 'raytracer') {
    ensureRaytracer();
    raytracer.resize();
    raytracer.setActive(true);
  } else if (name === 'notes') {
    loadNotes();
  } else if (name === 'mcp') {
    loadMcpConfig();
  }

  if (name !== 'raytracer' && raytracer) raytracer.setActive(false);
  if (name !== 'galaxy' && galaxy) galaxy.setActive(false);
  else if (name === 'galaxy' && galaxy) galaxy.setActive(true);
}

// ===== Markdown 安全渲染 =====
function renderMarkdownInto(container, md, { clickableWiki = false } = {}) {
  const tokens = [];
  const stash = (fragment) => {
    const id = `\u0000TOK${tokens.length}\u0000`;
    tokens.push(fragment);
    return id;
  };

  let html = esc(String(md || '').replace(/\r\n?/g, '\n'));
  html = html.replace(/```([\s\S]*?)```/g, (_, code) => stash(`<pre><code>${code.trim()}</code></pre>`));
  html = html.replace(/`([^`\n]+)`/g, (_, code) => stash(`<code>${code}</code>`));
  html = html.replace(/^### (.+)$/gm, '<h3>$1</h3>');
  html = html.replace(/^## (.+)$/gm, '<h2>$1</h2>');
  html = html.replace(/^# (.+)$/gm, '<h1>$1</h1>');
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/\[\[([^[\]|#]+)(?:[|#]([^[\]]*))?\]\]/g, (_, target, label) => {
    const display = (label || target.split('/').pop()).trim();
    return clickableWiki
      ? `<a class="wikilink" data-wiki="${target.trim()}">${display}</a>`
      : `<span class="wikilink">${display}</span>`;
  });

  const lines = html.split('\n');
  const out = [];
  let inList = false;
  for (const line of lines) {
    if (/^- (.+)$/.test(line)) {
      if (!inList) { out.push('<ul>'); inList = true; }
      out.push(`<li>${line.slice(2)}</li>`);
    } else if (/^\d+\. (.+)$/.test(line)) {
      if (!inList) { out.push('<ul>'); inList = true; }
      out.push(`<li>${line.replace(/^\d+\. /, '')}</li>`);
    } else {
      if (inList) { out.push('</ul>'); inList = false; }
      if (line.trim() === '') out.push('');
      else if (/^<(h\d|ul|\/ul)/.test(line) || /^\u0000TOK\d+\u0000$/.test(line.trim())) out.push(line);
      else out.push(`<p>${line}</p>`);
    }
  }
  if (inList) out.push('</ul>');
  container.innerHTML = out.join('\n').replace(/\u0000TOK(\d+)\u0000/g, (_, i) => tokens[Number(i)] || '');
}

// ===== 指挥台 =====
async function loadOverview() {
  if (state.demoMode) {
    const notes = loadDemoNotes();
    const quotas = loadDemoQuotas();
    state.overview = { counts: { ...DEMO_DATA.counts, notes: notes.length }, quotas, prompts: DEMO_DATA.prompts, meta: {} };
    document.getElementById('stat-projects').textContent = state.overview.counts.projects;
    document.getElementById('stat-notes').textContent = notes.length;
    document.getElementById('stat-bookmarks').textContent = state.overview.counts.bookmarks;
    document.getElementById('stat-deliverables').textContent = 0;
    document.getElementById('dash-sync-info').textContent = '静态演示网站模式 · 笔记与打卡保存在本地浏览器';
    document.getElementById('obsidian-status-text').textContent = '静态演示模式：克隆仓库并在本地运行后可自动接入你的 Obsidian Vault';
    document.getElementById('demo-banner').classList.remove('hidden');
    document.getElementById('btn-rescan').textContent = '演示模式';
    renderQuotas(quotas);
    renderPrompts(DEMO_DATA.prompts);
    return;
  }

  const data = await api('/api/overview');
  state.overview = data;
  document.getElementById('stat-projects').textContent = data.counts.projects;
  const totalNotes = (data.counts.vaultNotes || 0) + (data.counts.notes || 0);
  document.getElementById('stat-notes').textContent = totalNotes;
  document.getElementById('stat-notes-lbl').textContent = data.counts.vaultNotes
    ? `Obsidian ${data.counts.vaultNotes} + 速记 ${data.counts.notes}`
    : '本地笔记';
  document.getElementById('stat-bookmarks').textContent = data.counts.bookmarks;
  document.getElementById('stat-deliverables').textContent = data.counts.deliverables;

  const watchCount = data.meta.watch_roots_count || 0;
  const syncText = data.meta.last_sync_at
    ? `上次自动同步 ${new Date(data.meta.last_sync_at).toLocaleString('zh-CN')} · 正在监听 ${watchCount} 个项目根目录`
    : '已连接本地 SQLite 数据库';
  document.getElementById('dash-sync-info').textContent = syncText;
  document.getElementById('projects-subinfo').textContent =
    `已合并为 ${data.counts.families || data.counts.projects} 个项目系列（共 ${data.counts.projects} 个目录，蓝点代表已建 Git）`;

  const obsText = document.getElementById('obsidian-status-text');
  const obsOpen = document.getElementById('btn-open-obsidian-vault');
  if (data.obsidian?.enabled) {
    obsText.textContent = `已只读索引主库「${data.obsidian.vaultName}」：共 ${data.counts.vaultNotes || 0} 篇笔记（收集箱 ${data.counts.inboxCount || 0} 条 · 绝不碰 raw/）`;
    if (data.obsidian.openUri) {
      obsOpen.href = data.obsidian.openUri;
      obsOpen.classList.remove('hidden');
    }
  } else {
    obsText.textContent = '未配置 Obsidian Vault，可在 data/config.local.json 中填写 obsidianVaultPath';
    obsOpen.classList.add('hidden');
  }

  renderQuotas(data.quotas);
  renderPrompts(data.prompts || []);
}

async function loadFeeds() {
  const list = document.getElementById('feeds-list');
  const srcLabel = document.getElementById('feeds-source');
  if (state.demoMode) {
    srcLabel.textContent = '精选开源参考清单';
    renderFeeds(DEMO_DATA.feeds);
    return;
  }
  try {
    const data = await api('/api/feeds');
    srcLabel.textContent = data.source === 'live' ? 'Hacker News 实时热榜' : '离线推荐清单';
    renderFeeds(data.items || []);
  } catch {
    renderFeeds(DEMO_DATA.feeds);
  }
}

function renderFeeds(items) {
  const list = document.getElementById('feeds-list');
  list.innerHTML = items.slice(0, 6).map((item) => `
    <a class="feed-row" href="${esc(item.url)}" target="_blank" rel="noopener noreferrer">
      <span>${esc(item.title)}</span>
      <span class="feed-meta tabular">${item.points ? `${item.points >= 1000 ? (item.points / 1000).toFixed(0) + 'k' : item.points} ★` : '直达'}</span>
    </a>`).join('');
}

function renderQuotas(quotas) {
  const pct = quotas.total > 0 ? Math.round((quotas.done / quotas.total) * 100) : 0;
  document.getElementById('quota-summary').textContent = `${quotas.monthKey} 账期 · 已完成 ${quotas.done} / ${quotas.total}`;
  document.getElementById('quota-progress-fill').style.width = `${pct}%`;

  const grid = document.getElementById('quota-grid');
  grid.innerHTML = quotas.items.map((item) => `
    <label class="quota-item ${item.checked ? 'done' : ''}" data-key="${esc(item.item_key)}">
      <input type="checkbox" ${item.checked ? 'checked' : ''} />
      <div>
        <span class="quota-title">${esc(item.title)}</span>
        <span class="quota-hint">${esc(item.hint || '')}</span>
      </div>
    </label>`).join('');

  grid.querySelectorAll('.quota-item').forEach((label) => {
    const key = label.dataset.key;
    const cb = label.querySelector('input');
    cb.addEventListener('change', async () => {
      if (state.demoMode) {
        const q = loadDemoQuotas();
        const found = q.items.find((i) => i.item_key === key);
        if (found) found.checked = cb.checked;
        q.done = q.items.filter((i) => i.checked).length;
        saveDemoQuotas(q);
        renderQuotas(q);
        return;
      }
      try {
        const next = await api(`/api/quotas/${encodeURIComponent(key)}/toggle`, {
          method: 'POST',
          body: JSON.stringify({ checked: cb.checked }),
        });
        renderQuotas(next);
      } catch (err) {
        cb.checked = !cb.checked;
        showToast(err.message);
      }
    });
  });
}

async function loadProjects() {
  if (state.demoMode) {
    state.projects = DEMO_DATA.projects;
    state.families = DEMO_DATA.projects.map((p) => ({
      family: p.name,
      count: 1,
      latestDate: p.date,
      origins: [p.origin],
      latest: { ...p, isLatest: true },
      members: [{ ...p, isLatest: true }],
    }));
  } else {
    const [pRes, fRes] = await Promise.all([api('/api/projects'), api('/api/projects/families')]);
    state.projects = pRes.projects || [];
    state.families = fRes.families || [];
  }
  const stacks = new Set();
  for (const p of state.projects) {
    for (const s of String(p.stack || '').split('/').map((x) => x.trim()).filter(Boolean)) {
      stacks.add(s);
    }
  }
  const sel = document.getElementById('project-stack-filter');
  sel.innerHTML = `<option value="all">全部技术栈</option>` + Array.from(stacks).sort().map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join('');
  renderProjects();
}

function renderProjectRowHtml(p, { isChild = false, family = null } = {}) {
  const expandBtn =
    !isChild && family && family.count > 1
      ? `<button class="text-action accent-text" data-toggle-family="${esc(family.family)}" type="button">${state.expandedFamilies.has(family.family) ? '收起' : `展开 ${family.count} 版`}</button>`
      : '';
  return `
    <tr class="${isChild ? 'family-child-row' : ''}">
      <td class="tabular muted">${esc(p.date)}</td>
      <td>
        <div class="proj-name">
          ${p.has_git ? '<span class="git-dot" title="已建 Git 仓库"></span>' : ''}
          ${esc(p.name)}
          ${!isChild && family && family.count > 1 ? `<span class="latest-mark">最新</span><span class="family-meta">· ${esc(family.family)}</span>` : ''}
        </div>
        <div class="proj-summary">${esc(p.summary)}</div>
      </td>
      <td class="muted">${esc(p.origin || 'Antigravity')}</td>
      <td class="muted">${esc(p.stack || '综合')}</td>
      <td class="muted">${esc(p.status)}</td>
      <td>
        <div class="table-actions">
          ${expandBtn}
          ${p.readme_path ? `<button class="text-action" data-readme-id="${p.id}" type="button">README</button>` : ''}
          ${p.project_path ? `<button class="text-action" data-open="${esc(p.project_path)}" type="button">源码</button>` : ''}
          ${p.deliverable_path ? `<button class="text-action accent-text" data-open="${esc(p.deliverable_path)}" type="button">成品</button>` : ''}
        </div>
      </td>
    </tr>`;
}

function renderProjects() {
  const tbody = document.getElementById('projects-tbody');
  const q = state.projectQuery.trim().toLowerCase();
  const matches = (p) => {
    if (state.projectOrigin !== 'all' && (p.origin || 'Antigravity') !== state.projectOrigin) return false;
    if (state.projectStack !== 'all' && !(p.stack || '').includes(state.projectStack)) return false;
    if (q) {
      const hay = `${p.name} ${p.family || ''} ${p.summary} ${p.origin} ${p.stack} ${p.status}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  };

  if (state.projectViewMode === 'family') {
    const matchedFamilies = state.families
      .map((f) => ({ ...f, matchedMembers: f.members.filter(matches) }))
      .filter((f) => f.matchedMembers.length > 0);
    document.getElementById('projects-count-label').textContent =
      `显示 ${matchedFamilies.length} 个系列（共 ${matchedFamilies.reduce((s, f) => s + f.matchedMembers.length, 0)} / ${state.projects.length} 目录）`;
    if (!matchedFamilies.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="muted">没有匹配的项目</td></tr>';
      return;
    }
    const rows = [];
    for (const f of matchedFamilies) {
      rows.push(renderProjectRowHtml(f.matchedMembers[0], { family: { ...f, count: f.matchedMembers.length } }));
      if (f.matchedMembers.length > 1 && state.expandedFamilies.has(f.family)) {
        for (const child of f.matchedMembers.slice(1)) {
          rows.push(renderProjectRowHtml(child, { isChild: true }));
        }
      }
    }
    tbody.innerHTML = rows.join('');
  } else {
    const filtered = state.projects.filter(matches);
    document.getElementById('projects-count-label').textContent = `显示 ${filtered.length} / ${state.projects.length} 个项目`;
    if (!filtered.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="muted">没有匹配的项目</td></tr>';
      return;
    }
    tbody.innerHTML = filtered.map((p) => renderProjectRowHtml(p)).join('');
  }

  tbody.querySelectorAll('[data-toggle-family]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.toggleFamily;
      if (state.expandedFamilies.has(key)) state.expandedFamilies.delete(key);
      else state.expandedFamilies.add(key);
      renderProjects();
    });
  });
  tbody.querySelectorAll('[data-open]').forEach((btn) => {
    btn.addEventListener('click', () => openLocalPath(btn.dataset.open));
  });
  tbody.querySelectorAll('[data-readme-id]').forEach((btn) => {
    btn.addEventListener('click', () => openProjectReadme(btn.dataset.readmeId));
  });
}

async function openProjectReadme(id) {
  try {
    const data = await api(`/api/projects/${id}/readme`);
    document.getElementById('readme-title').textContent = `${data.project.name} · README`;
    renderMarkdownInto(document.getElementById('readme-body'), data.content);
    document.getElementById('readme-backdrop').classList.remove('hidden');
  } catch (err) {
    showToast(err.message);
  }
}

async function loadBookmarks() {
  if (state.demoMode) state.bookmarks = DEMO_DATA.bookmarks;
  else state.bookmarks = (await api('/api/bookmarks')).bookmarks || [];

  const cats = Array.from(new Set(state.bookmarks.map((b) => b.category)));
  const sel = document.getElementById('bookmark-cat-filter');
  const cur = sel.value || 'all';
  sel.innerHTML = `<option value="all">全部分类 (${state.bookmarks.length})</option>` + cats.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
  sel.value = cats.includes(cur) ? cur : 'all';
  state.bookmarkCat = sel.value;
  renderBookmarks();
}

function renderBookmarks() {
  const grid = document.getElementById('bookmarks-grid');
  const filtered = state.bookmarkCat === 'all' ? state.bookmarks : state.bookmarks.filter((b) => b.category === state.bookmarkCat);
  grid.innerHTML = filtered.map((b) => `
    <div class="bm-cell">
      <div>
        <div class="bm-cat">${esc(b.category)}</div>
        <h3 class="bm-title">${esc(b.title)}</h3>
        <p class="bm-desc">${esc(b.description || b.url)}</p>
      </div>
      <div class="bm-actions">
        <a class="bm-link" href="${esc(b.url)}" target="_blank" rel="noopener noreferrer">打开网页</a>
        ${b.prompt ? `<button class="text-action" data-copy-prompt="${esc(b.prompt)}" type="button">复制口令</button>` : ''}
      </div>
    </div>`).join('');
  grid.querySelectorAll('[data-copy-prompt]').forEach((btn) => {
    btn.addEventListener('click', () => copyText(btn.dataset.copyPrompt, '已复制专用口令'));
  });
}

function renderPrompts(prompts) {
  const grid = document.getElementById('prompts-grid');
  grid.innerHTML = prompts.map((p) => `
    <button class="prompt-row" data-prompt="${esc(p.prompt)}" type="button">
      <div><strong>${esc(p.title)}</strong><span>${esc(p.description)}</span></div>
      <span class="prompt-copy-hint">复制</span>
    </button>`).join('');
  grid.querySelectorAll('.prompt-row').forEach((btn) => {
    btn.addEventListener('click', () => copyText(btn.dataset.prompt, '已复制指令，直接粘贴发给 AI'));
  });
}

// ===== 3D 知识星系 =====
function ensureGalaxy() {
  if (galaxy) return galaxy;
  galaxy = new KnowledgeGalaxy(document.getElementById('galaxy-canvas'), {
    onSelect: (node) => renderInspector(node),
  });
  return galaxy;
}

async function loadGraph() {
  const data = state.demoMode ? buildDemoGraph(loadDemoNotes()) : await api('/api/graph');
  document.getElementById('galaxy-stats').textContent =
    `${data.stats.totalNodes} 节点 · ${data.stats.totalEdges} 连线 · ${data.stats.wikilinks} 双链`;
  ensureGalaxy().setData(data);
  if (raytracer && data.stats) raytracer.setNexusStats(data.stats);
}

function renderInspector(node) {
  const drawer = document.getElementById('galaxy-inspector');
  if (!node) { drawer.classList.add('hidden'); return; }
  const kindMap = { core: '核心星枢', hub: '星域中枢', project: '项目台账', note: '星枢速记', vault: 'Obsidian 笔记', bookmark: 'AI 工具', deliverable: '成品归档' };
  document.getElementById('insp-kind').textContent = kindMap[node.kind] || '节点';
  document.getElementById('insp-title').textContent = node.label;
  document.getElementById('insp-meta').textContent = [node.origin, node.group, node.stack, node.date, node.status].filter(Boolean).join(' · ');
  document.getElementById('insp-summary').textContent = node.summary || '暂无详细摘要';

  const actions = document.getElementById('insp-actions');
  const btns = [];
  if (node.kind === 'vault' && node.obsidian_uri) btns.push(`<a class="btn-primary" style="text-align:center;text-decoration:none" href="${esc(node.obsidian_uri)}">在 Obsidian 中打开</a>`);
  if (node.kind === 'vault' && node.rel_path && !state.demoMode) btns.push(`<button class="text-action accent-text" data-insp="open-vault-preview" type="button">在星枢中预览原文</button>`);
  if (node.kind === 'note' && node.rawId) btns.push(`<button class="btn-primary" data-insp="open-note" type="button">打开并编辑笔记</button>`);
  if (node.readme_path && !state.demoMode) btns.push(`<button class="text-action accent-text" data-insp="open-readme" type="button">预览 README</button>`);
  if (node.path && !state.demoMode) btns.push(`<button class="text-action" data-insp="open-path" type="button">在资源管理器打开</button>`);
  if (node.deliverable_path && !state.demoMode) btns.push(`<button class="text-action accent-text" data-insp="open-del" type="button">定位成品文件</button>`);
  if (node.url) btns.push(`<a class="btn-primary" style="text-align:center;text-decoration:none" href="${esc(node.url)}" target="_blank" rel="noopener noreferrer">打开网页</a>`);
  if (node.prompt) btns.push(`<button class="text-action" data-insp="copy-prompt" type="button">复制对应口令</button>`);
  actions.innerHTML = btns.join('');

  actions.querySelector('[data-insp="open-vault-preview"]')?.addEventListener('click', () => openVaultModal(node.rel_path));
  actions.querySelector('[data-insp="open-note"]')?.addEventListener('click', () => { switchView('notes'); openNoteById(node.rawId); });
  actions.querySelector('[data-insp="open-readme"]')?.addEventListener('click', () => openProjectReadme(node.rawId));
  actions.querySelector('[data-insp="open-path"]')?.addEventListener('click', () => openLocalPath(node.path));
  actions.querySelector('[data-insp="open-del"]')?.addEventListener('click', () => openLocalPath(node.deliverable_path));
  actions.querySelector('[data-insp="copy-prompt"]')?.addEventListener('click', () => copyText(node.prompt, '已复制口令'));
  drawer.classList.remove('hidden');
}

// ===== WebGL2 光追实验室 =====
function ensureRaytracer() {
  if (raytracer) return raytracer;
  try {
    raytracer = new PathTracerLab(document.getElementById('rt-canvas'), {
      onTelemetry: (info) => {
        const cap = info.targetSpp > 0 ? ` / ${info.targetSpp}` : '';
        const status = info.converged ? ' · 已收敛' : '';
        document.getElementById('rt-telemetry').textContent =
          `SPP ${info.spp}${cap} · ${info.fps} FPS · ${info.width}×${info.height} · ${info.precision}${status}`;
        const pct = info.targetSpp > 0 ? Math.min(100, (info.spp / info.targetSpp) * 100) : 100;
        document.getElementById('rt-converge-fill').style.width = `${pct}%`;
      },
      onObjectsChange: (objects, selectedIndex) => syncRaytracerObjectControls(objects, selectedIndex),
    });
    if (state.overview) raytracer.setNexusStats(state.overview.counts);
    syncRaytracerObjectControls(raytracer.getObjects(), raytracer.getSelectedIndex());
  } catch {
    document.getElementById('rt-fallback').classList.remove('hidden');
  }
  return raytracer;
}

function syncRaytracerObjectControls(objects, selectedIndex) {
  const sel = document.getElementById('ctrl-obj-select');
  sel.innerHTML = objects.map((o, i) => `<option value="${i}" ${i === selectedIndex ? 'selected' : ''}>${esc(o.name)}</option>`).join('');
  const obj = objects[selectedIndex];
  if (!obj) return;
  document.getElementById('ctrl-mat-type').value = String(obj.matType);
  document.getElementById('ctrl-mat-color').value = obj.hexColor;
  document.getElementById('ctrl-rough').value = String(obj.roughness);
  document.getElementById('val-rough').textContent = obj.roughness.toFixed(2);
  document.getElementById('ctrl-ior').value = String(obj.ior);
  document.getElementById('val-ior').textContent = obj.ior.toFixed(2);
  document.getElementById('ctrl-emit').value = String(obj.emission);
  document.getElementById('val-emit').textContent = obj.emission.toFixed(1);
}

async function openVaultModal(relPath) {
  try {
    const data = await api(`/api/obsidian/note?relPath=${encodeURIComponent(relPath)}`);
    document.getElementById('readme-title').textContent = `Obsidian · ${data.title}`;
    renderMarkdownInto(document.getElementById('readme-body'), data.content);
    document.getElementById('readme-backdrop').classList.remove('hidden');
  } catch (err) {
    showToast(err.message);
  }
}

// ===== 知识库 =====
async function loadNotes(q = '') {
  const isObs = state.notesSource === 'obsidian';
  document.getElementById('btn-new-note').classList.toggle('hidden', isObs);
  document.getElementById('btn-note-pin').classList.toggle('hidden', isObs);
  document.getElementById('btn-note-delete').classList.toggle('hidden', isObs);
  document.getElementById('btn-note-save').classList.toggle('hidden', isObs);

  if (isObs) {
    if (state.demoMode) {
      state.vaultNotes = [];
    } else {
      state.vaultNotes = (await api(`/api/obsidian/notes${q ? `?q=${encodeURIComponent(q)}` : ''}`)).notes || [];
    }
    renderVaultNotesList();
    if (state.vaultNotes.length > 0 && (!state.activeVaultRelPath || !state.vaultNotes.some((v) => v.rel_path === state.activeVaultRelPath))) {
      openVaultNoteInPane(state.vaultNotes[0].rel_path);
    }
    return;
  }

  document.getElementById('btn-open-in-obsidian').classList.add('hidden');
  document.getElementById('note-content').readOnly = false;
  document.getElementById('note-title').readOnly = false;

  if (state.demoMode) {
    let notes = loadDemoNotes();
    if (q) {
      const nLow = q.toLowerCase();
      notes = notes.filter((n) => n.title.toLowerCase().includes(nLow) || n.content.toLowerCase().includes(nLow));
    }
    state.notes = notes;
  } else {
    state.notes = (await api(`/api/notes${q ? `?q=${encodeURIComponent(q)}` : ''}`)).notes || [];
  }
  renderNotesList();
  if (!state.activeNoteId && state.notes.length > 0) openNoteById(state.notes[0].id);
  else if (state.activeNoteId && !state.notes.some((n) => n.id === state.activeNoteId) && state.notes.length > 0) openNoteById(state.notes[0].id);
}

function renderVaultNotesList() {
  const list = document.getElementById('notes-list');
  if (!state.vaultNotes.length) {
    list.innerHTML = '<div style="padding:18px" class="muted">暂无匹配的 Obsidian 笔记</div>';
    return;
  }
  list.innerHTML = state.vaultNotes.map((v) => `
    <button class="note-list-item ${v.rel_path === state.activeVaultRelPath ? 'active' : ''}" data-rel="${esc(v.rel_path)}" type="button">
      <div class="note-list-title">${esc(v.title)}</div>
      <div class="note-list-meta">${esc(v.folder)} · ${esc(v.updated_at.slice(0, 10))}</div>
    </button>`).join('');
  list.querySelectorAll('.note-list-item').forEach((btn) => {
    btn.addEventListener('click', () => openVaultNoteInPane(btn.dataset.rel));
  });
}

async function openVaultNoteInPane(relPath) {
  try {
    const data = await api(`/api/obsidian/note?relPath=${encodeURIComponent(relPath)}`);
    state.activeVaultRelPath = relPath;
    document.getElementById('note-title').value = data.title;
    document.getElementById('note-title').readOnly = true;
    document.getElementById('note-category').value = relPath.split('/')[0] || '首页';
    document.getElementById('note-tags').value = (data.meta?.tags || []).join(', ');
    document.getElementById('note-content').value = data.content;
    document.getElementById('note-content').readOnly = true;
    document.getElementById('note-save-status').textContent = 'Obsidian 主库只读预览（防止双端冲突）';
    const obsLink = document.getElementById('btn-open-in-obsidian');
    obsLink.href = data.obsidian_uri || '#';
    obsLink.classList.toggle('hidden', !data.obsidian_uri);
    renderMarkdownInto(document.getElementById('note-preview'), data.content, { clickableWiki: false });
    document.getElementById('note-backlinks').innerHTML = `<span>来源路径：<code>${esc(relPath)}</code> · 如需编辑请点右上角「在 Obsidian 打开」</span>`;
    renderVaultNotesList();
  } catch (err) {
    showToast(err.message);
  }
}

function renderNotesList() {
  const list = document.getElementById('notes-list');
  if (!state.notes.length) {
    list.innerHTML = '<div style="padding:18px" class="muted">没有匹配的笔记</div>';
    return;
  }
  list.innerHTML = state.notes.map((n) => `
    <button class="note-list-item ${n.id === state.activeNoteId ? 'active' : ''}" data-id="${n.id}" type="button">
      <div class="note-list-title">${n.pinned ? '★ ' : ''}${esc(n.title)}</div>
      <div class="note-list-meta">${esc(n.category)} · ${esc(n.updated_at.slice(0, 10))}</div>
    </button>`).join('');
  list.querySelectorAll('.note-list-item').forEach((btn) => {
    btn.addEventListener('click', () => openNoteById(Number(btn.dataset.id)));
  });
}

async function openNoteById(idOrTitle) {
  let n;
  if (state.demoMode) {
    const all = loadDemoNotes();
    const found = all.find((x) => x.id === Number(idOrTitle) || x.title.toLowerCase() === String(idOrTitle).toLowerCase());
    if (!found) return showToast('笔记不存在');
    n = { ...found, backlinks: all.filter((o) => o.id !== found.id && (o.links || []).some((l) => l.toLowerCase() === found.title.toLowerCase())).map((o) => ({ id: o.id, title: o.title })) };
  } else {
    try {
      n = (await api(`/api/notes/${encodeURIComponent(idOrTitle)}`)).note;
    } catch (err) {
      return showToast(err.message);
    }
  }
  state.activeNoteId = n.id;
  state.notePinned = Boolean(n.pinned);
  document.getElementById('note-title').value = n.title;
  document.getElementById('note-category').value = n.category;
  document.getElementById('note-tags').value = (n.tags || []).join(', ');
  document.getElementById('note-content').value = n.content;
  document.getElementById('btn-note-pin').textContent = n.pinned ? '已置顶' : '置顶';
  document.getElementById('note-save-status').textContent = `已加载 · ${n.updated_at.slice(11, 19)}`;
  renderNotePreview(n.content);
  renderBacklinks(n.backlinks || []);
  renderNotesList();
}

function renderBacklinks(backlinks) {
  const el = document.getElementById('note-backlinks');
  if (!backlinks.length) { el.innerHTML = '<span>反向链接：暂无其他笔记引用当前条目</span>'; return; }
  el.innerHTML = '<span>反向链接：</span>' + backlinks.map((b) => `<a class="wikilink" data-note-id="${b.id}">${esc(b.title)}</a>`).join('');
  el.querySelectorAll('[data-note-id]').forEach((a) => a.addEventListener('click', () => openNoteById(Number(a.dataset.noteId))));
}

function renderNotePreview(md) {
  const preview = document.getElementById('note-preview');
  renderMarkdownInto(preview, md, { clickableWiki: true });
  preview.querySelectorAll('.wikilink').forEach((link) => {
    link.addEventListener('click', async () => {
      const target = link.dataset.wiki;
      const found = state.notes.find((n) => n.title.toLowerCase() === target.toLowerCase());
      if (found) openNoteById(found.id);
      else if (confirm(`笔记「${target}」尚未创建，是否立即新建？`)) {
        if (state.demoMode) {
          const all = loadDemoNotes();
          const id = Math.max(0, ...all.map((x) => x.id)) + 1;
          all.unshift({ id, title: target, content: `# ${target}\n\n`, category: '知识笔记', tags: [], links: [], pinned: false, updated_at: new Date().toISOString() });
          saveDemoNotes(all);
          await loadNotes();
          openNoteById(id);
        } else {
          const created = await api('/api/notes', { method: 'POST', body: JSON.stringify({ title: target, content: `# ${target}\n\n`, category: '知识笔记' }) });
          await loadNotes();
          openNoteById(created.note.id);
        }
      }
    });
  });
}

async function saveActiveNote() {
  const title = document.getElementById('note-title').value.trim();
  const content = document.getElementById('note-content').value;
  const category = document.getElementById('note-category').value.trim() || '知识笔记';
  const tags = document.getElementById('note-tags').value;
  if (!title) return showToast('请先填写笔记标题');

  if (state.demoMode) {
    const all = loadDemoNotes();
    const tagArr = tags.split(/[,，\s]+/).filter(Boolean);
    const links = extractLinksClient(content);
    const now = new Date().toISOString();
    if (state.activeNoteId) {
      const item = all.find((x) => x.id === state.activeNoteId);
      if (item) Object.assign(item, { title, content, category, tags: tagArr, links, pinned: state.notePinned, updated_at: now });
    } else {
      const id = Math.max(0, ...all.map((x) => x.id)) + 1;
      all.unshift({ id, title, content, category, tags: tagArr, links, pinned: state.notePinned, updated_at: now });
      state.activeNoteId = id;
    }
    saveDemoNotes(all);
    showToast('已保存到浏览器本地');
    await loadNotes();
    loadOverview();
    return;
  }

  try {
    if (state.activeNoteId) {
      await api(`/api/notes/${state.activeNoteId}`, { method: 'PUT', body: JSON.stringify({ title, content, category, tags, pinned: state.notePinned }) });
    } else {
      const res = await api('/api/notes', { method: 'POST', body: JSON.stringify({ title, content, category, tags, pinned: state.notePinned }) });
      state.activeNoteId = res.note.id;
    }
    document.getElementById('note-save-status').textContent = `已保存 · ${new Date().toLocaleTimeString('zh-CN')}`;
    showToast('已保存并同步镜像文件');
    await loadNotes(document.getElementById('notes-search').value.trim());
    loadOverview();
  } catch (err) {
    showToast(err.message);
  }
}

// ===== MCP 接入 =====
async function loadMcpConfig() {
  if (state.mcpConfig) return;
  const fallback = {
    configJson: JSON.stringify({ mcpServers: { 'nexus-space': { command: 'node', args: ['--no-warnings', '<你的项目路径>/mcp-server.mjs'] } } }, null, 2),
    dbPath: 'data/nexus.db（仅本地版启用）',
    notesMirrorDir: 'data/notes/（仅本地版启用）',
    tools: [
      { name: 'nexus_search', desc: '全局检索项目、Obsidian 笔记、成品与书签' },
      { name: 'nexus_list_projects', desc: '读取并筛选全部自动发现的项目台账' },
      { name: 'nexus_project_families', desc: '按系列归并同名项目并标出最新版' },
      { name: 'nexus_search_obsidian', desc: '只读检索 Obsidian 主库并返回跳转链接' },
      { name: 'nexus_capture_obsidian_inbox', desc: '按 AGENTS.md 写入 01-收集箱/ 并自动记日志' },
      { name: 'nexus_get_note', desc: '按 ID 或标题读取笔记及正反向双链' },
      { name: 'nexus_create_note', desc: '创建本地 Markdown 笔记并解析 [[双链]]' },
      { name: 'nexus_update_note', desc: '更新笔记正文、标题、分类或标签' },
      { name: 'nexus_list_bookmarks', desc: '查询 AI 工具与收藏口令' },
      { name: 'nexus_toggle_quota', desc: '查看或切换本月权益回本打卡状态' },
      { name: 'nexus_rescan_workspace', desc: '重新扫描全部本机项目目录与 Obsidian 主库' },
    ],
  };
  const data = state.demoMode ? fallback : await api('/api/mcp-config');
  state.mcpConfig = data;
  document.getElementById('mcp-config-code').textContent = data.configJson;
  document.getElementById('mcp-paths').innerHTML = `<span>数据库：<code>${esc(data.dbPath)}</code></span><span>笔记镜像：<code>${esc(data.notesMirrorDir)}</code></span>`;
  document.getElementById('mcp-tools-tbody').innerHTML = data.tools.map((t) => `<tr><td><code>${esc(t.name)}</code></td><td class="muted">${esc(t.desc)}</td></tr>`).join('');
  const examples = [
    { title: '一键写入知识库', text: '用星枢帮我新建一条笔记，记录今天调好的 WebGL2 光追玻璃参数并关联 [[WebGL2 路径追踪光学笔记]]' },
    { title: '查本月未打卡权益', text: '调用星枢 MCP 检查本月还有哪些权益没打卡' },
    { title: '检索所有历史项目', text: '用星枢搜索我以前做过的所有 Three.js 或微信小程序项目' },
  ];
  document.getElementById('mcp-examples').innerHTML = examples.map((ex) => `
    <button class="prompt-row" data-prompt="${esc(ex.text)}" type="button">
      <div><strong>${esc(ex.title)}</strong><span>${esc(ex.text)}</span></div>
      <span class="prompt-copy-hint">复制</span>
    </button>`).join('');
  document.querySelectorAll('#mcp-examples .prompt-row').forEach((btn) => btn.addEventListener('click', () => copyText(btn.dataset.prompt, '已复制 MCP 指令')));
}

// ===== 命令面板 =====
function openPalette() {
  const bd = document.getElementById('palette-backdrop');
  const input = document.getElementById('palette-input');
  bd.classList.remove('hidden'); input.value = ''; input.focus();
  updatePalette('');
}
function closePalette() { document.getElementById('palette-backdrop').classList.add('hidden'); }

async function updatePalette(q) {
  const quickCmds = [
    { title: '前往：3D 知识星系', subtitle: '快捷视图', run: () => switchView('galaxy') },
    { title: '前往：WebGL2 光追实验室', subtitle: '快捷视图', run: () => switchView('raytracer') },
    { title: '前往：本地知识库', subtitle: '快捷视图', run: () => switchView('notes') },
    { title: '前往：MCP 接入配置', subtitle: '快捷视图', run: () => switchView('mcp') },
    { title: '切换主题：极地银灰（浅色）', subtitle: '外观', run: () => applyTheme('silver') },
    { title: '切换主题：深海天文台（默认）', subtitle: '外观', run: () => applyTheme('observatory') },
    { title: '切换主题：森林苔岩', subtitle: '外观', run: () => applyTheme('forest') },
    { title: '新建一条知识笔记', subtitle: '快捷操作', run: () => { switchView('notes'); startNewNote(); } },
  ].filter((c) => !q || c.title.toLowerCase().includes(q.toLowerCase()));

  let searchResults = [];
  if (!state.demoMode) {
    try {
      const res = await api(`/api/search?q=${encodeURIComponent(q)}&limit=12`);
      searchResults = (res.results || []).map((r) => ({
        title: r.title,
        subtitle: `${r.type === 'vault' ? 'Obsidian' : r.type === 'note' ? '速记' : r.type === 'project' ? '项目' : r.type === 'bookmark' ? '书签' : '成品'} · ${r.subtitle}`,
        run: () => {
          if (r.type === 'vault' && r.obsidian_uri) window.open(r.obsidian_uri, '_self');
          else if (r.type === 'note' && r.noteId) { state.notesSource = 'local'; switchView('notes'); openNoteById(r.noteId); }
          else if (r.type === 'bookmark' && r.url) window.open(r.url, '_blank', 'noopener,noreferrer');
          else if (r.path) openLocalPath(r.path);
        },
      }));
    } catch { /* ignore */ }
  }
  state.paletteItems = [...quickCmds, ...searchResults].slice(0, 14);
  state.paletteIdx = 0;
  renderPalette();
}

function renderPalette() {
  const box = document.getElementById('palette-results');
  if (!state.paletteItems.length) { box.innerHTML = '<div style="padding:18px" class="muted">没有匹配的结果</div>'; return; }
  box.innerHTML = state.paletteItems.map((item, i) => `
    <button class="palette-item ${i === state.paletteIdx ? 'selected' : ''}" data-idx="${i}" type="button">
      <div><strong>${esc(item.title)}</strong><span>${esc(item.subtitle)}</span></div>
    </button>`).join('');
  box.querySelectorAll('.palette-item').forEach((btn) => btn.addEventListener('click', () => {
    const chosen = state.paletteItems[Number(btn.dataset.idx)];
    closePalette();
    if (chosen) chosen.run();
  }));
}

function startNewNote() {
  state.activeNoteId = null; state.notePinned = false;
  document.getElementById('note-title').value = '';
  document.getElementById('note-category').value = '知识笔记';
  document.getElementById('note-tags').value = '';
  document.getElementById('note-content').value = '# 新笔记\n\n支持 [[星枢使用指南]] 双向链接。';
  document.getElementById('btn-note-pin').textContent = '置顶';
  document.getElementById('note-save-status').textContent = '未保存草稿';
  renderNotePreview(document.getElementById('note-content').value);
  renderBacklinks([]);
  document.getElementById('note-title').focus();
}

async function triggerRescan() {
  if (state.demoMode) return showToast('在线演示模式无需扫描本机目录');
  try {
    const res = await api('/api/sync', { method: 'POST' });
    showToast(`扫描完成：台账 ${res.overview.scanned} · 自动发现 ${res.autoProjects.discovered} · 成品 ${res.deliverables.scanned}`);
    await Promise.all([loadOverview(), loadProjects(), loadBookmarks()]);
    if (state.view === 'galaxy') loadGraph();
  } catch (err) {
    showToast(err.message);
  }
}

function bindEvents() {
  document.querySelector('[data-action="go-dashboard"]').addEventListener('click', () => switchView('dashboard'));
  document.querySelectorAll('.nav-tab').forEach((btn) => btn.addEventListener('click', () => switchView(btn.dataset.view)));
  document.getElementById('theme-select').addEventListener('change', (e) => applyTheme(e.target.value));
  document.querySelectorAll('.metric-item').forEach((item) => item.addEventListener('click', () => {
    const target = item.dataset.jump;
    if (target === 'notes' || target === 'galaxy') switchView(target);
    else document.getElementById(target)?.scrollIntoView({ behavior: 'smooth' });
  }));

  document.getElementById('btn-rescan').addEventListener('click', triggerRescan);
  document.getElementById('btn-copy-notion-digest').addEventListener('click', async () => {
    if (state.demoMode) {
      const md = '# 星枢项目总表（演示模式）\n\n克隆仓库本地运行后即可一键导出全部项目系列与 Obsidian 近期知识库汇总。';
      return copyText(md, '已复制 Notion 模板（演示模式）');
    }
    try {
      const data = await api('/api/export/notion-digest');
      copyText(data.markdown, `已复制 ${data.familyCount} 个项目系列的 Notion 总表`);
    } catch (err) {
      showToast(err.message);
    }
  });
  document.getElementById('obsidian-inbox-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = document.getElementById('obs-inbox-title').value.trim();
    const content = document.getElementById('obs-inbox-content').value.trim();
    if (!content) return;
    if (state.demoMode) return showToast('在线演示模式无法写入本地 Obsidian 收集箱');
    try {
      const res = await api('/api/obsidian/inbox', {
        method: 'POST',
        body: JSON.stringify({ title, content, source: '星枢指挥台', tags: ['速记'], actor: '用户速记' }),
      });
      e.target.reset();
      showToast(`已投递 ${res.saved.rel_path} 并记录维护日志`);
      loadOverview();
      if (state.view === 'galaxy') loadGraph();
    } catch (err) {
      showToast(err.message);
    }
  });
  document.querySelectorAll('#project-view-mode .seg-btn').forEach((btn) => btn.addEventListener('click', () => {
    document.querySelectorAll('#project-view-mode .seg-btn').forEach((b) => {
      b.classList.toggle('active', b === btn);
      b.setAttribute('aria-selected', String(b === btn));
    });
    state.projectViewMode = btn.dataset.mode;
    renderProjects();
  }));
  document.querySelectorAll('#notes-source-toggle .seg-btn').forEach((btn) => btn.addEventListener('click', () => {
    document.querySelectorAll('#notes-source-toggle .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
    state.notesSource = btn.dataset.src;
    loadNotes(document.getElementById('notes-search').value.trim());
  }));
  document.getElementById('btn-refresh-feeds').addEventListener('click', loadFeeds);
  document.getElementById('btn-toggle-quota-form').addEventListener('click', () => document.getElementById('quota-add-form').classList.toggle('hidden'));
  document.getElementById('quota-add-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = document.getElementById('quota-new-title').value.trim();
    const hint = document.getElementById('quota-new-hint').value.trim();
    if (!title) return;
    if (state.demoMode) {
      const q = loadDemoQuotas();
      q.items.push({ item_key: 'demo-' + Date.now(), title, hint, checked: false });
      q.total = q.items.length; saveDemoQuotas(q); renderQuotas(q);
    } else {
      renderQuotas(await api('/api/quotas', { method: 'POST', body: JSON.stringify({ title, hint }) }));
    }
    e.target.reset(); e.target.classList.add('hidden');
  });

  document.querySelectorAll('#project-origin-filter .seg-btn').forEach((btn) => btn.addEventListener('click', () => {
    document.querySelectorAll('#project-origin-filter .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
    state.projectOrigin = btn.dataset.origin;
    renderProjects();
  }));
  document.getElementById('project-stack-filter').addEventListener('change', (e) => { state.projectStack = e.target.value; renderProjects(); });
  document.getElementById('project-search').addEventListener('input', (e) => { state.projectQuery = e.target.value; renderProjects(); });
  document.getElementById('bookmark-cat-filter').addEventListener('change', (e) => { state.bookmarkCat = e.target.value; renderBookmarks(); });
  document.getElementById('btn-toggle-bm-form').addEventListener('click', () => document.getElementById('bookmark-add-form').classList.toggle('hidden'));
  document.getElementById('bookmark-add-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (state.demoMode) return showToast('演示模式暂不支持持久化新增书签');
    await api('/api/bookmarks', { method: 'POST', body: JSON.stringify({ title: document.getElementById('bm-new-title').value.trim(), url: document.getElementById('bm-new-url').value.trim(), category: document.getElementById('bm-new-cat').value.trim() || '常用工具' }) });
    e.target.reset(); e.target.classList.add('hidden');
    await Promise.all([loadBookmarks(), loadOverview()]);
    showToast('已保存书签');
  });

  // 知识星系
  document.querySelectorAll('#galaxy-layout .seg-btn').forEach((btn) => btn.addEventListener('click', () => {
    document.querySelectorAll('#galaxy-layout .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
    const isForce = btn.dataset.layout === 'force';
    document.getElementById('galaxy-physics-bar').classList.toggle('hidden', !isForce);
    ensureGalaxy().setLayoutMode(btn.dataset.layout);
  }));
  document.getElementById('ctrl-repulsion').addEventListener('input', (e) => ensureGalaxy().setPhysicsParams({ repulsion: Number(e.target.value) }));
  document.getElementById('ctrl-linkdist').addEventListener('input', (e) => ensureGalaxy().setPhysicsParams({ linkDist: Number(e.target.value) }));
  document.querySelectorAll('#galaxy-filter .seg-btn').forEach((btn) => btn.addEventListener('click', () => {
    document.querySelectorAll('#galaxy-filter .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
    ensureGalaxy().setFilterKind(btn.dataset.kind);
  }));
  document.getElementById('galaxy-origin-filter').addEventListener('change', (e) => ensureGalaxy().setFilterOrigin(e.target.value));
  document.getElementById('galaxy-search').addEventListener('input', (e) => ensureGalaxy().setSearchQuery(e.target.value));
  document.getElementById('btn-galaxy-rotate').addEventListener('click', (e) => { e.target.textContent = ensureGalaxy().toggleAutoRotate() ? '暂停自转' : '恢复自转'; });
  document.getElementById('btn-galaxy-reset').addEventListener('click', () => ensureGalaxy().resetCamera());
  document.getElementById('btn-galaxy-to-rt').addEventListener('click', () => {
    switchView('raytracer');
    document.querySelectorAll('#rt-presets .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.preset === 'nexus'));
    ensureRaytracer()?.loadPreset('nexus');
  });
  document.getElementById('btn-insp-close').addEventListener('click', () => renderInspector(null));

  // 光追实验室
  document.querySelectorAll('#rt-presets .seg-btn').forEach((btn) => btn.addEventListener('click', () => {
    document.querySelectorAll('#rt-presets .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
    document.getElementById('rt-voxel-group').classList.toggle('hidden', btn.dataset.preset !== 'voxel');
    ensureRaytracer()?.loadPreset(btn.dataset.preset);
  }));
  document.getElementById('ctrl-env-preset').addEventListener('change', (e) => ensureRaytracer()?.setEnvPreset(Number(e.target.value)));
  document.querySelectorAll('#voxel-tool-toggle .seg-btn').forEach((btn) => btn.addEventListener('click', () => {
    document.querySelectorAll('#voxel-tool-toggle .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
    ensureRaytracer()?.setVoxelTool(btn.dataset.tool);
  }));
  document.getElementById('ctrl-voxel-mat').addEventListener('change', (e) => ensureRaytracer()?.setVoxelMat(Number(e.target.value)));
  document.querySelectorAll('[data-vox-preset]').forEach((btn) => btn.addEventListener('click', () => {
    ensureRaytracer()?.applyVoxelPreset(btn.dataset.voxPreset);
    showToast(`已载入体素模板：${btn.textContent}`);
  }));
  document.querySelectorAll('#rt-quality .seg-btn').forEach((btn) => btn.addEventListener('click', () => {
    document.querySelectorAll('#rt-quality .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
    ensureRaytracer()?.setQualityScale(Number(btn.dataset.scale));
  }));
  document.getElementById('ctrl-target-spp').addEventListener('change', (e) => ensureRaytracer()?.setTargetSpp(Number(e.target.value)));
  document.getElementById('btn-rt-toggle-panel').addEventListener('click', (e) => {
    const panel = document.getElementById('rt-panel');
    panel.classList.toggle('collapsed');
    e.target.textContent = panel.classList.contains('collapsed') ? '展开面板' : '收起面板';
  });
  document.getElementById('btn-rt-export').addEventListener('click', () => { ensureRaytracer()?.exportPNG(); showToast('已导出无损 PNG 光追渲染图'); });
  document.getElementById('btn-rt-pause').addEventListener('click', (e) => { e.target.textContent = ensureRaytracer()?.togglePause() ? '继续' : '暂停'; });
  document.getElementById('btn-rt-reset').addEventListener('click', () => ensureRaytracer()?.resetAccumulation());
  document.getElementById('btn-rt-save-note').addEventListener('click', async () => {
    const rt = ensureRaytracer(); if (!rt) return;
    const snap = rt.getSnapshotMarkdown();
    if (state.demoMode) {
      const all = loadDemoNotes();
      const id = Math.max(0, ...all.map((x) => x.id)) + 1;
      all.unshift({ id, title: `光追实验快照 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`, category: '图形学', tags: ['WebGL2', '焦散'], links: extractLinksClient(snap), pinned: false, updated_at: new Date().toISOString(), content: snap });
      saveDemoNotes(all);
      switchView('notes'); openNoteById(id); return;
    }
    const res = await api('/api/notes', { method: 'POST', body: JSON.stringify({ title: `光追实验快照 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`, category: '图形学', tags: ['WebGL2', '光线追踪', '实验快照'], content: snap }) });
    showToast('已保存到知识库'); loadOverview(); switchView('notes'); openNoteById(res.note.id);
  });

  const bindRange = (id, labelId, fmt, fn) => {
    document.getElementById(id).addEventListener('input', (e) => {
      const val = Number(e.target.value);
      document.getElementById(labelId).textContent = fmt(val);
      ensureRaytracer()?.[fn](val);
    });
  };
  bindRange('ctrl-azimuth', 'val-azimuth', (v) => `${v}°`, 'setLightAzimuth');
  bindRange('ctrl-env', 'val-env', (v) => v.toFixed(2), 'setEnvIntensity');
  bindRange('ctrl-caustic', 'val-caustic', (v) => v.toFixed(2), 'setCausticStrength');
  bindRange('ctrl-fov', 'val-fov', (v) => `${v}°`, 'setFov');
  bindRange('ctrl-aperture', 'val-aperture', (v) => v.toFixed(2), 'setAperture');
  bindRange('ctrl-focus', 'val-focus', (v) => v.toFixed(1), 'setFocusDist');
  bindRange('ctrl-exposure', 'val-exposure', (v) => v.toFixed(2), 'setExposure');
  bindRange('ctrl-bounces', 'val-bounces', (v) => String(v), 'setBounces');

  document.getElementById('ctrl-obj-select').addEventListener('change', (e) => ensureRaytracer()?.selectObject(Number(e.target.value)));
  document.getElementById('ctrl-mat-type').addEventListener('change', (e) => ensureRaytracer()?.updateSelectedMaterial({ matType: Number(e.target.value) }));
  document.getElementById('ctrl-mat-color').addEventListener('input', (e) => ensureRaytracer()?.updateSelectedMaterial({ hexColor: e.target.value }));
  document.getElementById('ctrl-rough').addEventListener('input', (e) => { const v = Number(e.target.value); document.getElementById('val-rough').textContent = v.toFixed(2); ensureRaytracer()?.updateSelectedMaterial({ roughness: v }); });
  document.getElementById('ctrl-ior').addEventListener('input', (e) => { const v = Number(e.target.value); document.getElementById('val-ior').textContent = v.toFixed(2); ensureRaytracer()?.updateSelectedMaterial({ ior: v }); });
  document.getElementById('ctrl-emit').addEventListener('input', (e) => { const v = Number(e.target.value); document.getElementById('val-emit').textContent = v.toFixed(1); ensureRaytracer()?.updateSelectedMaterial({ emission: v }); });

  // 知识库
  document.getElementById('notes-search').addEventListener('input', (e) => loadNotes(e.target.value.trim()));
  document.getElementById('btn-new-note').addEventListener('click', startNewNote);
  document.getElementById('btn-note-save').addEventListener('click', saveActiveNote);
  document.getElementById('btn-note-pin').addEventListener('click', () => {
    state.notePinned = !state.notePinned;
    document.getElementById('btn-note-pin').textContent = state.notePinned ? '已置顶' : '置顶';
    if (state.activeNoteId) saveActiveNote();
  });
  document.getElementById('btn-note-delete').addEventListener('click', async () => {
    if (!state.activeNoteId || !confirm('确认删除当前笔记？')) return;
    if (state.demoMode) {
      saveDemoNotes(loadDemoNotes().filter((x) => x.id !== state.activeNoteId));
    } else {
      await api(`/api/notes/${state.activeNoteId}`, { method: 'DELETE' });
    }
    state.activeNoteId = null; showToast('已删除笔记'); await Promise.all([loadNotes(), loadOverview()]);
  });
  document.getElementById('note-content').addEventListener('input', (e) => {
    renderNotePreview(e.target.value);
    document.getElementById('note-save-status').textContent = '有未保存更改';
  });
  document.querySelectorAll('#note-mode-toggle .seg-btn').forEach((btn) => btn.addEventListener('click', () => {
    document.querySelectorAll('#note-mode-toggle .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
    const ws = document.getElementById('notes-workspace');
    ws.classList.remove('mode-split', 'mode-edit', 'mode-preview');
    ws.classList.add(`mode-${btn.dataset.mode}`);
  }));

  document.getElementById('btn-copy-mcp-config').addEventListener('click', () => { if (state.mcpConfig) copyText(state.mcpConfig.configJson, '已复制 MCP JSON 配置'); });
  document.getElementById('btn-readme-close').addEventListener('click', () => document.getElementById('readme-backdrop').classList.add('hidden'));
  document.getElementById('readme-backdrop').addEventListener('click', (e) => { if (e.target.id === 'readme-backdrop') document.getElementById('readme-backdrop').classList.add('hidden'); });

  document.getElementById('btn-open-palette').addEventListener('click', openPalette);
  document.getElementById('palette-backdrop').addEventListener('click', (e) => { if (e.target.id === 'palette-backdrop') closePalette(); });
  document.getElementById('palette-input').addEventListener('input', (e) => updatePalette(e.target.value.trim()));
  document.getElementById('palette-input').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closePalette();
    else if (e.key === 'ArrowDown') { e.preventDefault(); state.paletteIdx = (state.paletteIdx + 1) % Math.max(1, state.paletteItems.length); renderPalette(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); state.paletteIdx = (state.paletteIdx - 1 + Math.max(1, state.paletteItems.length)) % Math.max(1, state.paletteItems.length); renderPalette(); }
    else if (e.key === 'Enter') { e.preventDefault(); const chosen = state.paletteItems[state.paletteIdx]; closePalette(); if (chosen) chosen.run(); }
  });

  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (document.getElementById('palette-backdrop').classList.contains('hidden')) openPalette();
      else closePalette();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && state.view === 'notes') {
      e.preventDefault(); saveActiveNote();
    } else if (e.key === 'Escape') {
      closePalette();
      document.getElementById('readme-backdrop').classList.add('hidden');
    }
  });

  window.addEventListener('resize', () => {
    if (state.view === 'galaxy' && galaxy) galaxy.resize();
    if (state.view === 'raytracer' && raytracer) raytracer.resize();
  });
}

async function init() {
  applyTheme(localStorage.getItem(STORAGE_THEME_KEY) || 'observatory');
  startClock();
  bindEvents();
  try {
    await api('/api/health');
    state.demoMode = false;
  } catch {
    state.demoMode = true;
  }
  await Promise.all([loadOverview(), loadProjects(), loadBookmarks(), loadFeeds()]);
}

init();
