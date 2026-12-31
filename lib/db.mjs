import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DATA_DIR, DB_PATH, NOTES_MIRROR_DIR, getMonthKey, loadLocalConfig } from './config.mjs';

function ensureDirs() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(NOTES_MIRROR_DIR, { recursive: true });
}

function safeFilename(title) {
  return String(title || 'untitled')
    .replace(/[\\/:*?"<>|\r\n]+/g, '_')
    .trim()
    .slice(0, 64) || 'untitled';
}

export function extractWikilinks(content) {
  const set = new Set();
  const re = /\[\[([^[\]|#]+)(?:[|#][^[\]]*)?\]\]/g;
  let m;
  while ((m = re.exec(String(content || ''))) !== null) {
    const target = m[1].trim();
    if (target) set.add(target);
  }
  return Array.from(set);
}

export function parseTags(tags) {
  if (Array.isArray(tags)) {
    return Array.from(new Set(tags.map((t) => String(t).trim()).filter(Boolean)));
  }
  return Array.from(
    new Set(
      String(tags || '')
        .split(/[,，\s]+/)
        .map((t) => t.replace(/^#/, '').trim())
        .filter(Boolean)
    )
  );
}

function mirrorNoteToDisk(note) {
  try {
    fs.mkdirSync(NOTES_MIRROR_DIR, { recursive: true });
    const filename = `${String(note.id).padStart(3, '0')}_${safeFilename(note.title)}.md`;
    const filePath = path.join(NOTES_MIRROR_DIR, filename);
    const tagLine = note.tags.length ? `tags: [${note.tags.join(', ')}]\n` : '';
    const front = `---\nid: ${note.id}\ntitle: ${note.title}\ncategory: ${note.category}\n${tagLine}updated_at: ${note.updated_at}\n---\n\n`;
    fs.writeFileSync(filePath, front + note.content, 'utf-8');
    const prefix = `${String(note.id).padStart(3, '0')}_`;
    for (const f of fs.readdirSync(NOTES_MIRROR_DIR)) {
      if (f.startsWith(prefix) && f !== filename) {
        try { fs.unlinkSync(path.join(NOTES_MIRROR_DIR, f)); } catch { /* ignore */ }
      }
    }
  } catch { /* ignore */ }
}

function removeNoteMirror(id) {
  try {
    const prefix = `${String(id).padStart(3, '0')}_`;
    for (const f of fs.readdirSync(NOTES_MIRROR_DIR)) {
      if (f.startsWith(prefix)) fs.unlinkSync(path.join(NOTES_MIRROR_DIR, f));
    }
  } catch { /* ignore */ }
}

function formatNoteRow(row) {
  if (!row) return null;
  let tags = [];
  let links = [];
  try { tags = JSON.parse(row.tags_json || '[]'); } catch { tags = []; }
  try { links = JSON.parse(row.links_json || '[]'); } catch { links = []; }
  return {
    id: row.id,
    title: row.title,
    content: row.content,
    category: row.category,
    tags,
    links,
    pinned: Boolean(row.pinned),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function migrateProjectsColumns(db) {
  const cols = new Set(db.prepare('PRAGMA table_info(projects)').all().map((c) => c.name));
  const additions = [
    ['origin', "TEXT NOT NULL DEFAULT 'Antigravity'"],
    ['stack', "TEXT NOT NULL DEFAULT '综合'"],
    ['entry_path', "TEXT NOT NULL DEFAULT ''"],
    ['readme_path', "TEXT NOT NULL DEFAULT ''"],
    ['has_git', 'INTEGER NOT NULL DEFAULT 0'],
  ];
  for (const [col, def] of additions) {
    if (!cols.has(col)) {
      db.exec(`ALTER TABLE projects ADD COLUMN ${col} ${def};`);
    }
  }
}

export function openDb(customPath = null) {
  ensureDirs();
  const dbPath = customPath || DB_PATH;
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      content TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT '知识笔记',
      tags_json TEXT NOT NULL DEFAULT '[]',
      links_json TEXT NOT NULL DEFAULT '[]',
      pinned INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      external_key TEXT NOT NULL UNIQUE,
      date TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT '未分类',
      status TEXT NOT NULL DEFAULT '',
      project_path TEXT NOT NULL DEFAULT '',
      deliverable_path TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'overview',
      origin TEXT NOT NULL DEFAULT 'Antigravity',
      stack TEXT NOT NULL DEFAULT '综合',
      entry_path TEXT NOT NULL DEFAULT '',
      readme_path TEXT NOT NULL DEFAULT '',
      has_git INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS deliverables (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      full_path TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      modified_at TEXT NOT NULL DEFAULT '',
      ext TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS bookmarks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      url TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT '常用工具',
      prompt TEXT NOT NULL DEFAULT '',
      badge TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'manual',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS prompts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      prompt TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'local',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS quota_items (
      item_key TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      hint TEXT NOT NULL DEFAULT '',
      target_url TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS quota_checks (
      month_key TEXT NOT NULL,
      item_key TEXT NOT NULL,
      checked INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (month_key, item_key)
    );

    CREATE TABLE IF NOT EXISTS sync_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS vault_notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rel_path TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      folder TEXT NOT NULL DEFAULT '03-知识页',
      tags_json TEXT NOT NULL DEFAULT '[]',
      links_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT '',
      excerpt TEXT NOT NULL DEFAULT '',
      full_path TEXT NOT NULL DEFAULT '',
      obsidian_uri TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );
  `);

  migrateProjectsColumns(db);
  seedStarterNotesIfEmpty(db);
  return db;
}

function seedStarterNotesIfEmpty(db) {
  const row = db.prepare('SELECT COUNT(*) AS cnt FROM notes').get();
  if (row.cnt > 0) return;

  const starters = [
    {
      title: '星枢使用指南',
      category: '系统文档',
      tags: ['星枢', '导航', '快捷键'],
      pinned: 1,
      content: `# 星枢 · 空间指挥台使用指南

星枢把你的本机开发资产、本地知识库、**3D 知识星系**、**WebGL2 实时路径追踪实验室**和专属 **MCP Server** 合在同一个零依赖本地工作台里。

## 核心工作区
- **指挥台**：自动扫描并实时监听本机所有开发目录，汇总技术热榜、月度权益打卡与 AI 工具。
- **知识星系**：支持 **天文台轨道** 与 **3D 引力物理** 双布局切换，支持拖拽固定星体、来源过滤与邻域高亮。
- **光追实验室**：纯 WebGL2 蒙特卡洛路径追踪（玻璃折射、金属微表面、焦散光斑、景深 DoF、目标采样自动收敛与 PNG 导出）。
- **知识库**：支持 Markdown 排版与 \`[[双向链接]]\`，每次保存自动同步到 \`data/notes/\`。
- **MCP 接入**：直接让 Antigravity / Claude / Cursor 读取、检索并写入你的星枢知识库。

关联阅读：[[WebGL2 路径追踪光学笔记]]、[[MCP Server 接入与工作流]]、[[个人项目与额度规划]]。`,
    },
    {
      title: 'WebGL2 路径追踪光学笔记',
      category: '图形学',
      tags: ['WebGL2', '光线追踪', 'GLSL', '光学'],
      pinned: 0,
      content: `# WebGL2 路径追踪光学笔记

借鉴 \`erichlof/THREE.js-PathTracing-Renderer\` 等经典开源渲染器思路，采用逐帧渐进式蒙特卡洛路径追踪：

## 关键物理与渲染特性
1. **菲涅尔反射（Schlick 近似）** 与 **斯涅尔折射 + 全内反射**
2. **Beer-Lambert 有色玻璃吸收**：按光线穿过介质距离衰减 RGB 通道
3. **焦散光斑近似（Caustics）**：在地面与墙面为透明玻璃球投射聚焦色散亮斑
4. **目标采样自动收敛**：达到 32 / 64 / 128 / 256 SPP 自动暂停降噪省电

关联阅读：[[星枢使用指南]]。`,
    },
    {
      title: 'MCP Server 接入与工作流',
      category: '工程实践',
      tags: ['MCP', 'Node24', 'SQLite', '自动化'],
      pinned: 0,
      content: `# MCP Server 接入与工作流

星枢内置零依赖 stdio JSON-RPC 2.0 服务 \`mcp-server.mjs\`，共享同一个 \`data/nexus.db\`（WAL 模式）。

## 提供的 8 个专属工具
- \`nexus_search\`：统一检索项目、成品、笔记和书签
- \`nexus_list_projects\`：读取所有自动发现的项目台账
- \`nexus_get_note\` / \`nexus_create_note\` / \`nexus_update_note\`：读写本地知识库与双链
- \`nexus_list_bookmarks\`：提取 AI 工具与收藏口令
- \`nexus_toggle_quota\`：查询或勾选本月权益回本打卡
- \`nexus_rescan_workspace\`：立即重新扫描所有本机项目目录

详见 [[星枢使用指南]]。`,
    },
    {
      title: '个人项目与额度规划',
      category: '灵感与规划',
      tags: ['规划', 'AI额度', '开源'],
      pinned: 0,
      content: `# 个人项目与额度规划

把 AI 编程额度优先花在**「视觉能炫技、每天真能用」**的长期资产上：
- 持续迭代星枢，结合 [[WebGL2 路径追踪光学笔记]] 与 [[MCP Server 接入与工作流]] 打通日常开发闭环。
- 定期把无隐私的精品工具整理发布到 GitHub，沉淀个人作品集。`,
    },
  ];

  for (const s of starters) createNote(db, s);
}

// ===== Notes CRUD =====
export function listNotes(db, { q = '', category = '', tag = '' } = {}) {
  const rows = db.prepare('SELECT * FROM notes ORDER BY pinned DESC, updated_at DESC, id DESC').all();
  let items = rows.map(formatNoteRow);
  const needle = String(q || '').trim().toLowerCase();
  if (needle) {
    items = items.filter(
      (n) =>
        n.title.toLowerCase().includes(needle) ||
        n.content.toLowerCase().includes(needle) ||
        n.category.toLowerCase().includes(needle) ||
        n.tags.some((t) => t.toLowerCase().includes(needle))
    );
  }
  if (category && category !== 'all') items = items.filter((n) => n.category === category);
  if (tag) {
    const tLow = tag.toLowerCase();
    items = items.filter((n) => n.tags.some((t) => t.toLowerCase() === tLow));
  }
  return items;
}

export function getNote(db, idOrTitle) {
  let row = null;
  if (/^\d+$/.test(String(idOrTitle || '').trim())) {
    row = db.prepare('SELECT * FROM notes WHERE id = ?').get(Number(idOrTitle));
  }
  if (!row) {
    row = db.prepare('SELECT * FROM notes WHERE lower(title) = lower(?) LIMIT 1').get(String(idOrTitle || '').trim());
  }
  if (!row) return null;
  const note = formatNoteRow(row);
  const all = db.prepare('SELECT id, title, links_json FROM notes WHERE id != ?').all(note.id);
  const backlinks = [];
  for (const other of all) {
    let otherLinks = [];
    try { otherLinks = JSON.parse(other.links_json || '[]'); } catch { otherLinks = []; }
    if (otherLinks.some((l) => l.toLowerCase() === note.title.toLowerCase())) {
      backlinks.push({ id: other.id, title: other.title });
    }
  }
  return { ...note, backlinks };
}

export function createNote(db, { title, content = '', category = '知识笔记', tags = [], pinned = false }) {
  const cleanTitle = String(title || '').trim();
  if (!cleanTitle) throw new Error('笔记标题不能为空');
  const now = new Date().toISOString();
  const tagArr = parseTags(tags);
  const linkArr = extractWikilinks(content);
  const res = db
    .prepare(
      `INSERT INTO notes (title, content, category, tags_json, links_json, pinned, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(cleanTitle, String(content || ''), String(category || '知识笔记').trim() || '知识笔记', JSON.stringify(tagArr), JSON.stringify(linkArr), pinned ? 1 : 0, now, now);
  const note = formatNoteRow(db.prepare('SELECT * FROM notes WHERE id = ?').get(Number(res.lastInsertRowid)));
  mirrorNoteToDisk(note);
  return note;
}

export function updateNote(db, id, patch = {}) {
  const existing = db.prepare('SELECT * FROM notes WHERE id = ?').get(Number(id));
  if (!existing) return null;
  const nextTitle = patch.title !== undefined ? String(patch.title).trim() : existing.title;
  if (!nextTitle) throw new Error('笔记标题不能为空');
  const nextContent = patch.content !== undefined ? String(patch.content) : existing.content;
  const nextCategory = patch.category !== undefined ? (String(patch.category).trim() || '知识笔记') : existing.category;
  const nextTags = patch.tags !== undefined ? parseTags(patch.tags) : JSON.parse(existing.tags_json || '[]');
  const nextPinned = patch.pinned !== undefined ? (patch.pinned ? 1 : 0) : existing.pinned;
  const nextLinks = extractWikilinks(nextContent);
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE notes
     SET title = ?, content = ?, category = ?, tags_json = ?, links_json = ?, pinned = ?, updated_at = ?
     WHERE id = ?`
  ).run(nextTitle, nextContent, nextCategory, JSON.stringify(nextTags), JSON.stringify(nextLinks), nextPinned, now, Number(id));
  const updated = formatNoteRow(db.prepare('SELECT * FROM notes WHERE id = ?').get(Number(id)));
  mirrorNoteToDisk(updated);
  return updated;
}

export function deleteNote(db, id) {
  const res = db.prepare('DELETE FROM notes WHERE id = ?').run(Number(id));
  if (res.changes > 0) removeNoteMirror(Number(id));
  return res.changes > 0;
}

// ===== Projects & Deliverables =====
export function listProjects(db, { q = '', category = '', origin = '', stack = '' } = {}) {
  let rows = db.prepare('SELECT * FROM projects ORDER BY date DESC, id DESC').all();
  const needle = String(q || '').trim().toLowerCase();
  if (needle) {
    rows = rows.filter(
      (p) =>
        p.name.toLowerCase().includes(needle) ||
        p.summary.toLowerCase().includes(needle) ||
        p.category.toLowerCase().includes(needle) ||
        (p.origin || '').toLowerCase().includes(needle) ||
        (p.stack || '').toLowerCase().includes(needle) ||
        p.status.toLowerCase().includes(needle)
    );
  }
  if (category && category !== 'all') rows = rows.filter((p) => p.category === category);
  if (origin && origin !== 'all') rows = rows.filter((p) => (p.origin || 'Antigravity') === origin);
  if (stack && stack !== 'all') rows = rows.filter((p) => (p.stack || '').includes(stack));
  return rows.map((r) => ({ ...r, has_git: Boolean(r.has_git) }));
}

export function getProjectById(db, id) {
  const row = db.prepare('SELECT * FROM projects WHERE id = ?').get(Number(id));
  return row ? { ...row, has_git: Boolean(row.has_git) } : null;
}

// ===== Project Family Grouping =====
export function computeProjectFamilyName(name, aliases = {}) {
  const raw = String(name || '').trim();
  if (!raw) return '未命名';
  const low = raw.toLowerCase();

  // 先匹配用户本地配置的别名表（合并中英文同名项目）
  for (const [needle, family] of Object.entries(aliases || {})) {
    if (needle && low.includes(needle.toLowerCase())) return family;
  }

  // 通用归一化：去日期、版本号、修饰后缀
  let clean = raw
    .replace(/^20\d{2}-\d{2}-\d{2}[_-]/, '')
    .replace(/[-_]?20\d{2}-?\d{2}-?\d{2}$/, '')
    .replace(/[-_ ]?v\d+(?:\.\d+)*.*$/i, '')
    .replace(/(微信小程序|多端发行|宣传片|安卓版|魔法二开|人物动态版|模拟耳返.*|完善|修复|升级|二开|github-upgrade|polish|corrected|redone|completed|cloud-sync|habit-polish)$/i, '')
    .replace(/[-_.\s]+$/g, '')
    .trim();
  return clean || raw;
}

export function listProjectFamilies(db, opts = {}) {
  const aliases = loadLocalConfig().familyAliases || {};
  const projects = listProjects(db, opts);
  const groups = new Map();

  for (const p of projects) {
    const family = computeProjectFamilyName(p.name, aliases);
    if (!groups.has(family)) groups.set(family, []);
    groups.get(family).push({ ...p, family });
  }

  const families = [];
  for (const [family, items] of groups.entries()) {
    // 排序：日期最新 -> 有 git 优先 -> overview 优先 -> id 最新
    items.sort((a, b) => {
      const dCmp = String(b.date || '').localeCompare(String(a.date || ''));
      if (dCmp !== 0) return dCmp;
      if ((b.source === 'overview') !== (a.source === 'overview')) return b.source === 'overview' ? 1 : -1;
      if (Boolean(b.has_git) !== Boolean(a.has_git)) return b.has_git ? 1 : -1;
      return b.id - a.id;
    });
    const latest = items[0];
    families.push({
      family,
      count: items.length,
      latestDate: latest.date || '',
      origins: Array.from(new Set(items.map((i) => i.origin || 'Antigravity'))),
      latest: { ...latest, isLatest: true },
      members: items.map((item, idx) => ({ ...item, isLatest: idx === 0 })),
    });
  }

  families.sort((a, b) => String(b.latestDate).localeCompare(String(a.latestDate)) || b.count - a.count);
  return families;
}

// ===== Obsidian Vault Index (Read-Only Mirror) =====
function formatVaultRow(row) {
  if (!row) return null;
  let tags = [];
  let links = [];
  try { tags = JSON.parse(row.tags_json || '[]'); } catch { tags = []; }
  try { links = JSON.parse(row.links_json || '[]'); } catch { links = []; }
  return {
    id: row.id,
    rel_path: row.rel_path,
    title: row.title,
    folder: row.folder,
    tags,
    links,
    status: row.status,
    excerpt: row.excerpt,
    full_path: row.full_path,
    obsidian_uri: row.obsidian_uri,
    updated_at: row.updated_at,
  };
}

export function listVaultNotes(db, { q = '', folder = 'all', limit = 120 } = {}) {
  const rows = db.prepare('SELECT * FROM vault_notes ORDER BY updated_at DESC, id DESC').all();
  let items = rows.map(formatVaultRow);
  if (folder && folder !== 'all') items = items.filter((n) => n.folder === folder);
  const needle = String(q || '').trim().toLowerCase();
  if (needle) {
    items = items.filter(
      (n) =>
        n.title.toLowerCase().includes(needle) ||
        n.excerpt.toLowerCase().includes(needle) ||
        n.folder.toLowerCase().includes(needle) ||
        n.tags.some((t) => t.toLowerCase().includes(needle))
    );
  }
  return items.slice(0, Math.max(1, Math.min(500, Number(limit) || 120)));
}

export function buildNotionDigest(db) {
  const families = listProjectFamilies(db);
  const vaultNotes = listVaultNotes(db, { limit: 15 });
  const quotas = listQuotas(db);
  const dateStr = new Date().toISOString().slice(0, 10);

  const projRows = families.slice(0, 35).map((f) => {
    const p = f.latest;
    const verNote = f.count > 1 ? `（共 ${f.count} 版）` : '';
    const safeSummary = String(p.summary || '').replace(/\|/g, '/').replace(/\r?\n/g, ' ').slice(0, 60);
    return `| ${f.family}${verNote} | ${f.origins.join('/')} | ${p.stack || '综合'} | ${f.latestDate || p.date} | ${p.status || '归档'} | ${safeSummary} |`;
  });

  const noteBullets = vaultNotes.map((n) => `- **${n.title}**（${n.folder} · ${n.updated_at.slice(0, 10)}）：${n.excerpt.slice(0, 70)}`);

  const markdown = [
    `# 星枢项目总表与知识周报（${dateStr}）`,
    '',
    `> 汇总 ${families.length} 个项目系列（原始目录 ${families.reduce((s, f) => s + f.count, 0)} 个）· Obsidian 知识库 ${vaultNotes.length} 篇近期更新 · 本月权益打卡 ${quotas.done}/${quotas.total}`,
    '',
    '## 一、重点项目系列总表（仅保留各系列最新版）',
    '',
    '| 项目系列 | 来源 | 技术栈 | 最新日期 | 状态 | 简介 |',
    '| :--- | :--- | :--- | :--- | :--- | :--- |',
    ...projRows,
    '',
    '## 二、近期知识库沉淀（Obsidian 主库）',
    '',
    ...(noteBullets.length ? noteBullets : ['- 暂无索引到 Obsidian 知识页']),
    '',
    '> 提示：本表为单向精选导出，请勿反向覆写本地 Obsidian `02-原始资料/raw/`。',
  ].join('\n');

  return {
    generatedAt: new Date().toISOString(),
    familyCount: families.length,
    vaultNoteCount: vaultNotes.length,
    markdown,
  };
}

export function listDeliverables(db) {
  return db.prepare('SELECT * FROM deliverables ORDER BY modified_at DESC, name ASC').all();
}

// ===== Bookmarks & Prompts =====
export function listBookmarks(db, { q = '', category = '' } = {}) {
  let rows = db.prepare('SELECT * FROM bookmarks ORDER BY source DESC, id ASC').all();
  const needle = String(q || '').trim().toLowerCase();
  if (needle) {
    rows = rows.filter(
      (b) =>
        b.title.toLowerCase().includes(needle) ||
        b.description.toLowerCase().includes(needle) ||
        b.url.toLowerCase().includes(needle) ||
        b.category.toLowerCase().includes(needle)
    );
  }
  if (category && category !== 'all') rows = rows.filter((b) => b.category === category);
  return rows;
}

export function upsertBookmark(db, { url, title, description = '', category = '常用工具', prompt = '', badge = '', source = 'manual' }) {
  const cleanUrl = String(url || '').trim();
  const cleanTitle = String(title || '').trim();
  if (!cleanUrl || !cleanTitle) throw new Error('书签网址和标题不能为空');
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO bookmarks (url, title, description, category, prompt, badge, source, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(url) DO UPDATE SET
       title = excluded.title,
       description = excluded.description,
       category = excluded.category,
       prompt = CASE WHEN excluded.prompt != '' THEN excluded.prompt ELSE bookmarks.prompt END,
       badge = CASE WHEN excluded.badge != '' THEN excluded.badge ELSE bookmarks.badge END,
       updated_at = excluded.updated_at`
  ).run(cleanUrl, cleanTitle, description, category, prompt, badge, source, now);
  return db.prepare('SELECT * FROM bookmarks WHERE url = ?').get(cleanUrl);
}

export function deleteBookmark(db, id) {
  return db.prepare('DELETE FROM bookmarks WHERE id = ?').run(Number(id)).changes > 0;
}

export function listPrompts(db) {
  return db.prepare('SELECT * FROM prompts ORDER BY id ASC').all();
}

// ===== Quotas =====
export function listQuotas(db, monthKey = getMonthKey()) {
  const items = db
    .prepare(
      `SELECT q.item_key, q.title, q.hint, q.target_url, q.sort_order,
              COALESCE(c.checked, 0) AS checked, c.updated_at
       FROM quota_items q
       LEFT JOIN quota_checks c ON c.item_key = q.item_key AND c.month_key = ?
       ORDER BY q.sort_order ASC, q.item_key ASC`
    )
    .all(monthKey);
  const done = items.filter((i) => i.checked).length;
  return {
    monthKey,
    total: items.length,
    done,
    items: items.map((i) => ({ ...i, checked: Boolean(i.checked) })),
  };
}

export function toggleQuota(db, itemKey, checked = null, monthKey = getMonthKey()) {
  const item = db.prepare('SELECT * FROM quota_items WHERE item_key = ?').get(itemKey);
  if (!item) return null;
  const current = db.prepare('SELECT checked FROM quota_checks WHERE month_key = ? AND item_key = ?').get(monthKey, itemKey);
  const nextVal = checked === null ? (current && current.checked ? 0 : 1) : (checked ? 1 : 0);
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO quota_checks (month_key, item_key, checked, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(month_key, item_key) DO UPDATE SET checked = excluded.checked, updated_at = excluded.updated_at`
  ).run(monthKey, itemKey, nextVal, now);
  return listQuotas(db, monthKey);
}

export function addCustomQuota(db, { title, hint = '', target_url = '' }) {
  const cleanTitle = String(title || '').trim();
  if (!cleanTitle) throw new Error('打卡项名称不能为空');
  const itemKey = 'custom-' + Date.now().toString(36);
  const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM quota_items').get().m;
  db.prepare('INSERT INTO quota_items (item_key, title, hint, target_url, sort_order) VALUES (?, ?, ?, ?, ?)').run(
    itemKey, cleanTitle, String(hint || '').trim(), String(target_url || '').trim(), maxOrder + 1
  );
  return listQuotas(db);
}

// ===== Unified Search =====
export function searchAll(db, query, { type = 'all', limit = 30 } = {}) {
  const q = String(query || '').trim();
  const max = Math.max(1, Math.min(100, Number(limit) || 30));
  const results = [];

  if (type === 'all' || type === 'project') {
    for (const p of listProjects(db, { q })) {
      results.push({
        type: 'project',
        id: `proj:${p.id}`,
        projectId: p.id,
        title: p.name,
        subtitle: `${p.origin} · ${p.stack} · ${p.status}`,
        snippet: p.summary,
        date: p.date,
        path: p.project_path,
        deliverable_path: p.deliverable_path,
      });
    }
  }
  if (type === 'all' || type === 'note') {
    for (const n of listNotes(db, { q })) {
      results.push({
        type: 'note',
        id: `note:${n.id}`,
        noteId: n.id,
        title: n.title,
        subtitle: `${n.category}${n.tags.length ? ' · ' + n.tags.join(' / ') : ''}`,
        snippet: n.content.replace(/[#>*`]/g, '').slice(0, 140),
        date: n.updated_at.slice(0, 10),
      });
    }
  }
  if (type === 'all' || type === 'bookmark') {
    for (const b of listBookmarks(db, { q })) {
      results.push({
        type: 'bookmark',
        id: `bm:${b.id}`,
        title: b.title,
        subtitle: b.category,
        snippet: b.description || b.url,
        url: b.url,
        prompt: b.prompt,
      });
    }
  }
  if (type === 'all' || type === 'vault' || type === 'note') {
    for (const v of listVaultNotes(db, { q, limit: 40 })) {
      results.push({
        type: 'vault',
        id: `vault:${v.id}`,
        rel_path: v.rel_path,
        title: v.title,
        subtitle: `Obsidian · ${v.folder}${v.status ? ' · ' + v.status : ''}`,
        snippet: v.excerpt,
        date: v.updated_at.slice(0, 10),
        path: v.full_path,
        obsidian_uri: v.obsidian_uri,
      });
    }
  }
  if (type === 'all' || type === 'deliverable') {
    const qLow = q.toLowerCase();
    for (const d of listDeliverables(db)) {
      if (!qLow || d.name.toLowerCase().includes(qLow) || d.category.toLowerCase().includes(qLow)) {
        results.push({
          type: 'deliverable',
          id: `del:${d.id}`,
          title: d.name,
          subtitle: `${d.category} · ${formatBytes(d.size_bytes)}`,
          snippet: d.full_path,
          date: d.modified_at.slice(0, 10),
          path: d.full_path,
        });
      }
    }
  }
  return results.slice(0, max);
}

function formatBytes(bytes) {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

// ===== 3D Galaxy Graph Builder =====
export function buildKnowledgeGraph(db) {
  const projects = listProjects(db);
  const notes = listNotes(db);
  const vaultNotes = listVaultNotes(db, { limit: 120 });
  const bookmarks = listBookmarks(db);
  const deliverables = listDeliverables(db);

  const nodes = [];
  const edges = [];
  const nodeIds = new Set();

  const addNode = (node) => {
    if (nodeIds.has(node.id)) return;
    nodeIds.add(node.id);
    nodes.push(node);
  };

  addNode({
    id: 'core:nexus',
    kind: 'core',
    label: '星枢核心',
    group: '核心',
    origin: '核心',
    size: 2.3,
    summary: `全盘聚合 ${projects.length} 个项目、${vaultNotes.length} 篇 Obsidian 笔记、${notes.length} 条本地笔记、${bookmarks.length} 个工具与 ${deliverables.length} 份成品`,
  });

  const hubs = new Map();
  const ensureHub = (group, label, colorKey) => {
    const id = `hub:${group}`;
    if (!hubs.has(group)) {
      hubs.set(group, id);
      addNode({ id, kind: 'hub', label, group, origin: label, colorKey, size: 1.4, summary: `${label} 星域` });
      edges.push({ source: 'core:nexus', target: id, kind: 'orbit' });
    }
    return id;
  };

  const agHub = ensureHub('Antigravity', 'Antigravity', 'amber');
  const codexHub = ensureHub('Codex', 'Codex 工程', 'brass');
  const geminiHub = ensureHub('Gemini', 'Gemini 工作区', 'ice');
  const noteHub = ensureHub('notes', '知识星域', 'cyan');
  const toolHub = ensureHub('bookmarks', 'AI 工具星域', 'ice');
  const delHub = ensureHub('deliverables', '成品归档', 'brass');

  for (const p of projects.slice(0, 90)) {
    const id = `proj:${p.id}`;
    addNode({
      id,
      kind: 'project',
      rawId: p.id,
      label: p.name,
      group: p.category || '项目',
      origin: p.origin || 'Antigravity',
      stack: p.stack || '综合',
      status: p.status,
      date: p.date,
      path: p.project_path,
      deliverable_path: p.deliverable_path,
      readme_path: p.readme_path,
      entry_path: p.entry_path,
      summary: p.summary,
      size: p.source === 'overview' ? 1.05 : 0.86,
    });
    const hub = p.origin === 'Codex' ? codexHub : p.origin === 'Gemini' ? geminiHub : agHub;
    edges.push({ source: hub, target: id, kind: 'category' });
  }

  const noteTitleToId = new Map();
  for (const n of notes) {
    const id = `note:${n.id}`;
    noteTitleToId.set(n.title.toLowerCase(), id);
    addNode({
      id,
      kind: 'note',
      rawId: n.id,
      label: n.title,
      group: n.category || 'notes',
      origin: '本地笔记',
      tags: n.tags,
      pinned: n.pinned,
      date: n.updated_at.slice(0, 10),
      summary: n.content.replace(/[#>*`]/g, '').slice(0, 150),
      size: n.pinned ? 1.18 : 0.96,
    });
    edges.push({ source: noteHub, target: id, kind: 'category' });
  }

  for (const n of notes) {
    const sourceId = `note:${n.id}`;
    for (const targetTitle of n.links || []) {
      const targetId = noteTitleToId.get(targetTitle.toLowerCase());
      if (targetId && targetId !== sourceId) {
        edges.push({ source: sourceId, target: targetId, kind: 'wikilink' });
      }
    }
  }

  // Obsidian 主库笔记节点与双链解析（支持 [[文件夹/标题]] 与 [[标题]]）
  const vaultKeyToId = new Map();
  for (const v of vaultNotes) {
    const id = `vault:${v.id}`;
    vaultKeyToId.set(v.rel_path.replace(/\.md$/i, '').toLowerCase(), id);
    vaultKeyToId.set(v.title.toLowerCase(), id);
    addNode({
      id,
      kind: 'vault',
      rawId: v.id,
      rel_path: v.rel_path,
      label: v.title,
      group: v.folder,
      origin: 'Obsidian',
      status: v.status,
      tags: v.tags,
      date: v.updated_at.slice(0, 10),
      path: v.full_path,
      obsidian_uri: v.obsidian_uri,
      summary: v.excerpt || `Obsidian ${v.folder}`,
      size: v.folder === '首页' || v.title === '知识索引' ? 1.16 : 0.92,
    });
    edges.push({ source: noteHub, target: id, kind: 'category' });
  }
  for (const v of vaultNotes) {
    const srcId = `vault:${v.id}`;
    for (const rawLink of v.links || []) {
      const key = String(rawLink).replace(/\\/g, '/').replace(/\.md$/i, '').toLowerCase();
      const base = key.split('/').pop();
      const targetId = vaultKeyToId.get(key) || vaultKeyToId.get(base);
      if (targetId && targetId !== srcId) {
        edges.push({ source: srcId, target: targetId, kind: 'wikilink' });
      }
    }
  }

  for (const b of bookmarks.slice(0, 20)) {
    const id = `bm:${b.id}`;
    addNode({
      id,
      kind: 'bookmark',
      rawId: b.id,
      label: b.title.replace(/^[^\u4e00-\u9fa5A-Za-z0-9]+/, '').trim() || b.title,
      group: b.category,
      origin: 'AI 工具',
      url: b.url,
      prompt: b.prompt,
      summary: b.description || b.url,
      size: 0.72,
    });
    edges.push({ source: toolHub, target: id, kind: 'category' });
  }

  for (const d of deliverables.slice(0, 24)) {
    const id = `del:${d.id}`;
    addNode({
      id,
      kind: 'deliverable',
      rawId: d.id,
      label: d.name.replace(/\.[^.]+$/, ''),
      group: d.category,
      origin: '成品归档',
      path: d.full_path,
      sizeBytes: d.size_bytes,
      date: d.modified_at.slice(0, 10),
      summary: `${d.category} · ${formatBytes(d.size_bytes)}`,
      size: 0.68,
    });
    const matchedProj = projects.find(
      (p) => p.deliverable_path && (p.deliverable_path.includes(d.name) || d.full_path.includes(p.name.slice(0, 6)))
    );
    edges.push({ source: matchedProj ? `proj:${matchedProj.id}` : delHub, target: id, kind: matchedProj ? 'deliverable' : 'category' });
  }

  return {
    stats: {
      projects: projects.length,
      notes: notes.length,
      vaultNotes: vaultNotes.length,
      bookmarks: bookmarks.length,
      deliverables: deliverables.length,
      wikilinks: edges.filter((e) => e.kind === 'wikilink').length,
      totalNodes: nodes.length,
      totalEdges: edges.length,
    },
    nodes,
    edges,
  };
}

export function getSyncMeta(db) {
  const rows = db.prepare('SELECT key, value FROM sync_meta').all();
  const out = {};
  for (const r of rows) out[r.key] = r.value;
  return out;
}

export function setSyncMeta(db, key, value) {
  db.prepare('INSERT INTO sync_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
    key, String(value)
  );
}
