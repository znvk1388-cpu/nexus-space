import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  HOST,
  PORT,
  PUBLIC_DIR,
  PROJECT_ROOT,
  DB_PATH,
  NOTES_MIRROR_DIR,
  LOCAL_CONFIG_PATH,
  loadLocalConfig,
  saveLocalConfig,
  getAllowedOpenRoots,
  getMonthKey,
} from './lib/config.mjs';
import {
  openDb,
  listNotes,
  getNote,
  createNote,
  updateNote,
  deleteNote,
  listProjects,
  listProjectFamilies,
  getProjectById,
  listVaultNotes,
  buildNotionDigest,
  listDeliverables,
  listBookmarks,
  upsertBookmark,
  deleteBookmark,
  listPrompts,
  listQuotas,
  toggleQuota,
  addCustomQuota,
  searchAll,
  buildKnowledgeGraph,
  getSyncMeta,
} from './lib/db.mjs';
import { syncAll } from './lib/scanner.mjs';
import { readVaultNoteContent, captureToObsidianInbox, scanObsidianVaultToDb } from './lib/obsidian.mjs';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.md': 'text/plain; charset=utf-8',
};

let feedCache = { ts: 0, items: [], source: 'offline' };

async function fetchTechFeeds() {
  const now = Date.now();
  if (feedCache.items.length > 0 && now - feedCache.ts < 30 * 60 * 1000) {
    return feedCache;
  }
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3500);
    const res = await fetch('https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=8', {
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    if (!res.ok) throw new Error('feed http error');
    const data = await res.json();
    const items = (data.hits || []).map((h) => ({
      title: h.title || 'Untitled',
      url: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`,
      points: h.points || 0,
      comments: h.num_comments || 0,
      author: h.author || '',
    }));
    feedCache = { ts: now, items, source: 'live' };
    return feedCache;
  } catch {
    return {
      ts: now,
      source: 'offline',
      items: [
        { title: 'codecrafters-io/build-your-own-x（经典造轮子清单）', url: 'https://github.com/codecrafters-io/build-your-own-x', points: 570000, comments: 0 },
        { title: 'awesome-selfhosted/awesome-selfhosted（自托管软件总库）', url: 'https://github.com/awesome-selfhosted/awesome-selfhosted', points: 348000, comments: 0 },
        { title: 'glanceapp/glance（轻量个人聚合仪表盘）', url: 'https://github.com/glanceapp/glance', points: 38500, comments: 0 },
        { title: 'erichlof/THREE.js-PathTracing-Renderer（实时路径追踪参考）', url: 'https://github.com/erichlof/THREE.js-PathTracing-Renderer', points: 0, comments: 0 },
        { title: 'vasturiano/3d-force-graph（3D 力导向图谱）', url: 'https://github.com/vasturiano/3d-force-graph', points: 0, comments: 0 },
        { title: 'Shubhamsaboo/awesome-llm-apps（AI Agent 实战模板）', url: 'https://github.com/Shubhamsaboo/awesome-llm-apps', points: 147000, comments: 0 },
      ],
    };
  }
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf-8').trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('JSON 格式错误'));
      }
    });
    req.on('error', reject);
  });
}

function isPathAllowed(targetPath) {
  if (!targetPath) return false;
  const resolved = path.resolve(targetPath);
  const low = resolved.toLowerCase();
  return getAllowedOpenRoots().some((root) => {
    const rLow = path.resolve(root).toLowerCase();
    return low === rLow || low.startsWith(rLow + path.sep);
  });
}

function openLocalPath(targetPath) {
  const resolved = path.resolve(String(targetPath || ''));
  if (!isPathAllowed(resolved)) throw new Error('路径不在安全白名单范围内');
  if (!fs.existsSync(resolved)) throw new Error(`目标不存在: ${resolved}`);
  const stat = fs.statSync(resolved);
  if (process.platform === 'win32') {
    const args = stat.isDirectory() ? [resolved] : ['/select,', resolved];
    const child = spawn('explorer.exe', args, { detached: true, stdio: 'ignore' });
    child.unref();
  }
  return { opened: resolved, isDirectory: stat.isDirectory() };
}

function setupDirectoryWatchers(db) {
  const watchers = [];
  const cfg = loadLocalConfig();
  let debounceTimer = null;
  const scheduleSync = () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      try { syncAll(db); } catch { /* 忽略瞬时读写占用 */ }
    }, 2500);
  };

  for (const rootCfg of cfg.scanRoots || []) {
    if (!rootCfg?.path || !fs.existsSync(rootCfg.path)) continue;
    try {
      const w = fs.watch(rootCfg.path, { persistent: false }, () => scheduleSync());
      w.on('error', () => {});
      watchers.push(w);
    } catch {
      // 个别目录不支持 watch 时依赖定时扫描
    }
  }
  if (cfg.obsidianVaultPath && fs.existsSync(cfg.obsidianVaultPath)) {
    try {
      const vw = fs.watch(cfg.obsidianVaultPath, { recursive: true, persistent: false }, (_evt, fn) => {
        if (!fn || /\.obsidian|99-系统[\\/]log\.md/i.test(String(fn))) return;
        scheduleSync();
      });
      vw.on('error', () => {});
      watchers.push(vw);
    } catch {
      // 忽略不支持递归监听的情况
    }
  }

  const interval = setInterval(() => {
    try { syncAll(db); } catch { /* ignore */ }
  }, 10 * 60 * 1000);
  interval.unref();

  return () => {
    clearTimeout(debounceTimer);
    clearInterval(interval);
    for (const w of watchers) {
      try { w.close(); } catch { /* ignore */ }
    }
  };
}

export function createNexusServer({ dbPath = null, skipInitialSync = false, enableWatchers = false } = {}) {
  const db = openDb(dbPath);
  if (!skipInitialSync) {
    syncAll(db);
  }
  const stopWatchers = enableWatchers ? setupDirectoryWatchers(db) : () => {};

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
    const pathname = decodeURIComponent(url.pathname);
    const method = (req.method || 'GET').toUpperCase();

    try {
      if (pathname === '/api/health' && method === 'GET') {
        return sendJson(res, 200, { ok: true, service: 'nexus-space', mode: 'local', time: new Date().toISOString() });
      }

      if (pathname === '/api/overview' && method === 'GET') {
        const projects = listProjects(db);
        const families = listProjectFamilies(db);
        const notes = listNotes(db);
        const vaultNotes = listVaultNotes(db, { limit: 300 });
        const bookmarks = listBookmarks(db);
        const deliverables = listDeliverables(db);
        const prompts = listPrompts(db);
        const quotas = listQuotas(db, getMonthKey());
        const meta = getSyncMeta(db);
        const cfg = loadLocalConfig();
        const origins = {};
        for (const p of projects) origins[p.origin || 'Antigravity'] = (origins[p.origin || 'Antigravity'] || 0) + 1;
        return sendJson(res, 200, {
          mode: 'local',
          counts: {
            projects: projects.length,
            families: families.length,
            notes: notes.length,
            vaultNotes: vaultNotes.length,
            inboxCount: vaultNotes.filter((v) => v.folder === '01-收集箱').length,
            bookmarks: bookmarks.length,
            deliverables: deliverables.length,
            prompts: prompts.length,
            origins,
          },
          obsidian: {
            enabled: Boolean(cfg.obsidianVaultPath && fs.existsSync(cfg.obsidianVaultPath)),
            vaultName: cfg.obsidianVaultName || (cfg.obsidianVaultPath ? path.basename(cfg.obsidianVaultPath) : ''),
            openUri: cfg.obsidianVaultName ? `obsidian://open?vault=${encodeURIComponent(cfg.obsidianVaultName)}` : '',
          },
          quotas,
          recentProjects: projects.slice(0, 6),
          recentNotes: notes.slice(0, 6),
          recentDeliverables: deliverables.slice(0, 6),
          prompts,
          meta,
        });
      }

      if (pathname === '/api/feeds' && method === 'GET') {
        return sendJson(res, 200, await fetchTechFeeds());
      }

      if (pathname === '/api/config' && method === 'GET') {
        return sendJson(res, 200, { configPath: LOCAL_CONFIG_PATH, config: loadLocalConfig() });
      }

      if (pathname === '/api/config' && method === 'PUT') {
        const body = await readJsonBody(req);
        const next = saveLocalConfig(body);
        const sync = syncAll(db);
        return sendJson(res, 200, { config: next, sync });
      }

      if (pathname === '/api/graph' && method === 'GET') {
        return sendJson(res, 200, buildKnowledgeGraph(db));
      }

      if (pathname === '/api/search' && method === 'GET') {
        const q = url.searchParams.get('q') || '';
        const type = url.searchParams.get('type') || 'all';
        const limit = Number(url.searchParams.get('limit') || 30);
        return sendJson(res, 200, { query: q, results: searchAll(db, q, { type, limit }) });
      }

      if (pathname === '/api/projects' && method === 'GET') {
        const q = url.searchParams.get('q') || '';
        const category = url.searchParams.get('category') || 'all';
        const origin = url.searchParams.get('origin') || 'all';
        const stack = url.searchParams.get('stack') || 'all';
        return sendJson(res, 200, { projects: listProjects(db, { q, category, origin, stack }) });
      }

      if (pathname === '/api/projects/families' && method === 'GET') {
        const q = url.searchParams.get('q') || '';
        const origin = url.searchParams.get('origin') || 'all';
        const stack = url.searchParams.get('stack') || 'all';
        return sendJson(res, 200, { families: listProjectFamilies(db, { q, origin, stack }) });
      }

      if (pathname === '/api/obsidian/notes' && method === 'GET') {
        const q = url.searchParams.get('q') || '';
        const folder = url.searchParams.get('folder') || 'all';
        const limit = Number(url.searchParams.get('limit') || 120);
        return sendJson(res, 200, { notes: listVaultNotes(db, { q, folder, limit }) });
      }

      if (pathname === '/api/obsidian/note' && method === 'GET') {
        const relPath = url.searchParams.get('relPath') || '';
        return sendJson(res, 200, readVaultNoteContent(loadLocalConfig(), relPath));
      }

      if (pathname === '/api/obsidian/inbox' && method === 'POST') {
        const body = await readJsonBody(req);
        const cfg = loadLocalConfig();
        const saved = captureToObsidianInbox(cfg, {
          title: body.title,
          content: body.content,
          source: body.source || '星枢速记',
          tags: body.tags || [],
          actor: body.actor || 'Antigravity',
        });
        scanObsidianVaultToDb(db, cfg);
        return sendJson(res, 201, { saved });
      }

      if (pathname === '/api/export/notion-digest' && method === 'GET') {
        return sendJson(res, 200, buildNotionDigest(db));
      }

      const readmeMatch = pathname.match(/^\/api\/projects\/(\d+)\/readme$/);
      if (readmeMatch && method === 'GET') {
        const proj = getProjectById(db, readmeMatch[1]);
        if (!proj) return sendJson(res, 404, { error: '项目不存在' });
        if (!proj.readme_path || !fs.existsSync(proj.readme_path)) {
          return sendJson(res, 404, { error: '该项目暂无 README 文档' });
        }
        const content = fs.readFileSync(proj.readme_path, 'utf-8').slice(0, 60000);
        return sendJson(res, 200, { project: proj, content });
      }

      if (pathname === '/api/deliverables' && method === 'GET') {
        return sendJson(res, 200, { deliverables: listDeliverables(db) });
      }

      if (pathname === '/api/notes' && method === 'GET') {
        const q = url.searchParams.get('q') || '';
        const category = url.searchParams.get('category') || 'all';
        const tag = url.searchParams.get('tag') || '';
        return sendJson(res, 200, { notes: listNotes(db, { q, category, tag }) });
      }

      if (pathname === '/api/notes' && method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 201, { note: createNote(db, body) });
      }

      const noteMatch = pathname.match(/^\/api\/notes\/([^/]+)$/);
      if (noteMatch) {
        const id = noteMatch[1];
        if (method === 'GET') {
          const note = getNote(db, id);
          if (!note) return sendJson(res, 404, { error: '笔记不存在' });
          return sendJson(res, 200, { note });
        }
        if (method === 'PUT' || method === 'PATCH') {
          const body = await readJsonBody(req);
          const note = updateNote(db, id, body);
          if (!note) return sendJson(res, 404, { error: '笔记不存在' });
          return sendJson(res, 200, { note });
        }
        if (method === 'DELETE') {
          const ok = deleteNote(db, id);
          if (!ok) return sendJson(res, 404, { error: '笔记不存在' });
          return sendJson(res, 200, { deleted: true });
        }
      }

      if (pathname === '/api/bookmarks' && method === 'GET') {
        const q = url.searchParams.get('q') || '';
        const category = url.searchParams.get('category') || 'all';
        return sendJson(res, 200, { bookmarks: listBookmarks(db, { q, category }) });
      }

      if (pathname === '/api/bookmarks' && method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 201, { bookmark: upsertBookmark(db, body) });
      }

      const bmMatch = pathname.match(/^\/api\/bookmarks\/(\d+)$/);
      if (bmMatch && method === 'DELETE') {
        const ok = deleteBookmark(db, bmMatch[1]);
        if (!ok) return sendJson(res, 404, { error: '书签不存在' });
        return sendJson(res, 200, { deleted: true });
      }

      if (pathname === '/api/quotas' && method === 'GET') {
        return sendJson(res, 200, listQuotas(db, url.searchParams.get('month') || getMonthKey()));
      }

      if (pathname === '/api/quotas' && method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 201, addCustomQuota(db, body));
      }

      const quotaToggleMatch = pathname.match(/^\/api\/quotas\/([^/]+)\/toggle$/);
      if (quotaToggleMatch && method === 'POST') {
        const body = await readJsonBody(req);
        const next = toggleQuota(db, quotaToggleMatch[1], body.checked ?? null, body.month || getMonthKey());
        if (!next) return sendJson(res, 404, { error: '打卡项不存在' });
        return sendJson(res, 200, next);
      }

      if (pathname === '/api/sync' && method === 'POST') {
        return sendJson(res, 200, syncAll(db));
      }

      if (pathname === '/api/open-path' && method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, openLocalPath(body.path));
      }

      if (pathname === '/api/mcp-config' && method === 'GET') {
        const mcpEntry = path.join(PROJECT_ROOT, 'mcp-server.mjs');
        const configObj = {
          mcpServers: {
            'nexus-space': {
              command: 'node',
              args: ['--no-warnings', mcpEntry],
            },
          },
        };
        return sendJson(res, 200, {
          projectRoot: PROJECT_ROOT,
          dbPath: dbPath || DB_PATH,
          notesMirrorDir: NOTES_MIRROR_DIR,
          mcpEntry,
          configJson: JSON.stringify(configObj, null, 2),
          tools: [
            { name: 'nexus_search', desc: '全局检索项目、Obsidian 笔记、成品与书签' },
            { name: 'nexus_list_projects', desc: '读取并筛选全部自动发现的项目台账' },
            { name: 'nexus_project_families', desc: '按系列归并同名项目并标出每个系列最新版' },
            { name: 'nexus_search_obsidian', desc: '只读检索 Obsidian 主库并返回 obsidian:// 跳转链接' },
            { name: 'nexus_capture_obsidian_inbox', desc: '按 AGENTS.md 规范写入 01-收集箱/ 并自动追加维护日志' },
            { name: 'nexus_get_note', desc: '按 ID 或标题读取本地笔记及正反向双链' },
            { name: 'nexus_create_note', desc: '创建本地 SQLite 笔记并解析 [[双链]]' },
            { name: 'nexus_update_note', desc: '更新笔记正文、标题、分类或标签' },
            { name: 'nexus_list_bookmarks', desc: '查询 AI 工具与收藏口令' },
            { name: 'nexus_toggle_quota', desc: '查看或切换本月权益回本打卡状态' },
            { name: 'nexus_rescan_workspace', desc: '重新扫描全部本机项目目录与 Obsidian 主库' },
          ],
        });
      }

      if (pathname.startsWith('/api/')) {
        return sendJson(res, 404, { error: '接口不存在' });
      }

      let relPath = pathname === '/' ? '/index.html' : pathname;
      if (relPath.includes('..')) {
        res.writeHead(403);
        return res.end('Forbidden');
      }
      const filePath = path.join(PUBLIC_DIR, relPath);
      if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        const fallback = path.join(PUBLIC_DIR, 'index.html');
        if (fs.existsSync(fallback)) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          return fs.createReadStream(fallback).pipe(res);
        }
        res.writeHead(404);
        return res.end('Not found');
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      return fs.createReadStream(filePath).pipe(res);
    } catch (err) {
      return sendJson(res, 400, { error: err?.message || '服务内部错误' });
    }
  });

  server.on('close', stopWatchers);
  return { server, db };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const { server } = createNexusServer({ enableWatchers: true });
  server.listen(PORT, HOST, () => {
    console.log(`星枢空间控制台已启动: http://${HOST}:${PORT}`);
  });
}
