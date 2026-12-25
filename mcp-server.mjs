import readline from 'node:readline';
import {
  openDb,
  listNotes,
  getNote,
  createNote,
  updateNote,
  listProjects,
  listBookmarks,
  listQuotas,
  toggleQuota,
  searchAll,
  buildKnowledgeGraph,
} from './lib/db.mjs';
import { syncAll } from './lib/scanner.mjs';
import { getMonthKey } from './lib/config.mjs';

const db = openDb();
// 首次挂载 MCP 时若尚未同步项目台账，自动扫描一次本机目录
const projCount = db.prepare('SELECT COUNT(*) AS cnt FROM projects').get().cnt;
if (projCount === 0) {
  try { syncAll(db); } catch { /* 静默跳过 */ }
}

const TOOLS = [
  {
    name: 'nexus_search',
    description: '在星枢本地知识库、项目台账、成品汇总与 AI 工具书签中统一检索。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '检索关键词（留空则返回最近条目）' },
        type: {
          type: 'string',
          enum: ['all', 'project', 'note', 'bookmark', 'deliverable'],
          description: '限定条目类型，默认 all',
        },
        limit: { type: 'number', description: '返回条数上限（1-100，默认 20）' },
      },
      required: ['query'],
    },
  },
  {
    name: 'nexus_list_projects',
    description: '列出项目配置目录与总览台账中的所有项目及成品路径。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '按名称/简介/状态关键词筛选（可选）' },
        category: { type: 'string', description: '按分类目录筛选（可选，如 01-网页与应用）' },
      },
    },
  },
  {
    name: 'nexus_get_note',
    description: '按笔记 ID 或准确标题读取 Markdown 笔记全文、标签及正反向 [[双链]]。',
    inputSchema: {
      type: 'object',
      properties: {
        idOrTitle: { type: 'string', description: '笔记 ID（如 1）或精确标题' },
      },
      required: ['idOrTitle'],
    },
  },
  {
    name: 'nexus_create_note',
    description: '在星枢本地知识库新建一条 Markdown 笔记，自动解析 [[双向链接]] 并镜像到 data/notes/。',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '笔记标题' },
        content: { type: 'string', description: 'Markdown 正文（支持 [[其他笔记标题]] 双链）' },
        category: { type: 'string', description: '分类名（默认 知识笔记）' },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: '标签列表（可选）',
        },
        pinned: { type: 'boolean', description: '是否置顶' },
      },
      required: ['title', 'content'],
    },
  },
  {
    name: 'nexus_update_note',
    description: '按笔记 ID 更新星枢本地知识库中的笔记标题、正文、分类或标签。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'number', description: '笔记 ID' },
        title: { type: 'string', description: '新标题（可选）' },
        content: { type: 'string', description: '新 Markdown 正文（可选）' },
        category: { type: 'string', description: '新分类（可选）' },
        tags: { type: 'array', items: { type: 'string' }, description: '新标签数组（可选）' },
        pinned: { type: 'boolean', description: '是否置顶（可选）' },
      },
      required: ['id'],
    },
  },
  {
    name: 'nexus_list_bookmarks',
    description: '获取已收录的 AI 工具、网址书签与对应的常用口令模板。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '关键词筛选（可选）' },
        category: { type: 'string', description: '分类筛选（可选）' },
      },
    },
  },
  {
    name: 'nexus_toggle_quota',
    description: '查看或切换本月 Google AI Pro 权益回本打卡项状态（不传 itemKey 则仅查询本月进度）。',
    inputSchema: {
      type: 'object',
      properties: {
        itemKey: { type: 'string', description: '打卡项 key，如 flow-video / flow-music / colab-gpu / check-benefits' },
        checked: { type: 'boolean', description: '显式设置完成状态（省略则取反切换）' },
        month: { type: 'string', description: '账期月份 YYYY-MM（默认当前月）' },
      },
    },
  },
  {
    name: 'nexus_rescan_workspace',
    description: '重新扫描 data/config.local.json 中配置的全部本机项目目录，增量同步进星枢数据库。',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
];

const RESOURCES = [
  {
    uri: 'nexus://overview',
    name: '星枢总览',
    description: '实时汇总项目数、笔记数、书签数与本月权益打卡进度',
    mimeType: 'application/json',
  },
  {
    uri: 'nexus://notes/graph',
    name: '知识星系图谱',
    description: '星枢 3D 知识星系的节点与双链关系 JSON',
    mimeType: 'application/json',
  },
];

function callTool(name, args = {}) {
  switch (name) {
    case 'nexus_search':
      return searchAll(db, args.query ?? '', { type: args.type || 'all', limit: args.limit || 20 });
    case 'nexus_list_projects':
      return listProjects(db, { q: args.query || '', category: args.category || 'all' });
    case 'nexus_get_note': {
      const note = getNote(db, args.idOrTitle);
      if (!note) throw new Error(`未找到笔记: ${args.idOrTitle}`);
      return note;
    }
    case 'nexus_create_note':
      return createNote(db, {
        title: args.title,
        content: args.content,
        category: args.category || '知识笔记',
        tags: args.tags || [],
        pinned: Boolean(args.pinned),
      });
    case 'nexus_update_note': {
      const updated = updateNote(db, args.id, args);
      if (!updated) throw new Error(`未找到 ID 为 ${args.id} 的笔记`);
      return updated;
    }
    case 'nexus_list_bookmarks':
      return listBookmarks(db, { q: args.query || '', category: args.category || 'all' });
    case 'nexus_toggle_quota': {
      const month = args.month || getMonthKey();
      if (!args.itemKey) return listQuotas(db, month);
      const next = toggleQuota(db, args.itemKey, args.checked ?? null, month);
      if (!next) throw new Error(`未找到打卡项: ${args.itemKey}`);
      return next;
    }
    case 'nexus_rescan_workspace':
      return syncAll(db);
    default:
      throw new Error(`未知工具: ${name}`);
  }
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

function handleRequest(req) {
  const { id, method, params } = req;
  if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
    return;
  }

  try {
    if (method === 'initialize') {
      return send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: params?.protocolVersion || '2024-11-05',
          capabilities: {
            tools: {},
            resources: {},
          },
          serverInfo: {
            name: 'nexus-space',
            version: '1.0.0',
          },
        },
      });
    }

    if (method === 'ping') {
      return send({ jsonrpc: '2.0', id, result: {} });
    }

    if (method === 'tools/list') {
      return send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    }

    if (method === 'tools/call') {
      try {
        const out = callTool(params?.name, params?.arguments || {});
        return send({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(out, null, 2) }],
            isError: false,
          },
        });
      } catch (toolErr) {
        return send({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: toolErr?.message || String(toolErr) }],
            isError: true,
          },
        });
      }
    }

    if (method === 'resources/list') {
      return send({ jsonrpc: '2.0', id, result: { resources: RESOURCES } });
    }

    if (method === 'resources/read') {
      const uri = params?.uri;
      if (uri === 'nexus://overview') {
        const payload = {
          projects: listProjects(db).length,
          notes: listNotes(db).length,
          bookmarks: listBookmarks(db).length,
          quotas: listQuotas(db),
        };
        return send({
          jsonrpc: '2.0',
          id,
          result: {
            contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(payload, null, 2) }],
          },
        });
      }
      if (uri === 'nexus://notes/graph') {
        return send({
          jsonrpc: '2.0',
          id,
          result: {
            contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(buildKnowledgeGraph(db), null, 2) }],
          },
        });
      }
      return send({
        jsonrpc: '2.0',
        id,
        error: { code: -32002, message: `未知资源: ${uri}` },
      });
    }

    if (id !== undefined) {
      send({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `不支持的方法: ${method}` },
      });
    }
  } catch (err) {
    if (id !== undefined) {
      send({
        jsonrpc: '2.0',
        id,
        error: { code: -32603, message: err?.message || '内部错误' },
      });
    }
  }
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const parsed = JSON.parse(trimmed);
    handleRequest(parsed);
  } catch {
    send({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'JSON 解析失败' },
    });
  }
});
