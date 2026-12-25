// 静态演示模式数据（部署到 GitHub Pages 时自动启用，不含任何本机隐私路径）
export const DEMO_DATA = {
  counts: {
    projects: 6,
    notes: 4,
    bookmarks: 6,
    deliverables: 4,
    prompts: 4,
    origins: { Antigravity: 3, Codex: 2, Gemini: 1 },
  },
  quotas: {
    monthKey: new Date().toISOString().slice(0, 7),
    total: 4,
    done: 1,
    items: [
      { item_key: 'demo-flow', title: '视频创作额度（示例）', hint: '先低消耗试镜，再导出高清', checked: true },
      { item_key: 'demo-music', title: '背景配乐额度（示例）', hint: '批量生成无版权 BGM', checked: false },
      { item_key: 'demo-gpu', title: '云端 GPU 计算单元（示例）', hint: '用完记得及时断开运行时', checked: false },
      { item_key: 'demo-mcp', title: '挂载星枢 MCP Server', hint: '本地运行后即可接入 AI 客户端', checked: false },
    ],
  },
  projects: [
    { id: 1, date: '2026-12-25', name: '星枢 · 3D 空间指挥台', category: '01-网页与应用', origin: 'Antigravity', stack: 'Node.js / WebGL2', status: '开源演示', summary: '零依赖个人空间指挥台：融合 3D 力导向知识星系、WebGL2 蒙特卡洛路径追踪实验室、双链 Markdown 知识库与 MCP Server。', project_path: '', deliverable_path: '', has_git: true },
    { id: 2, date: '2026-12-20', name: 'WebGL2 光学透镜实验', category: '03-3D与视觉设计', origin: 'Gemini', stack: 'Three.js / GLSL', status: '已完成', summary: '交互式玻璃折射、Beer-Lambert 色散吸收、微表面黄铜反射与薄透镜景深演示。', project_path: '', deliverable_path: '', has_git: true },
    { id: 3, date: '2026-12-18', name: '本地双链知识图谱引擎', category: '04-工具与脚本', origin: 'Codex', stack: 'Node.js / SQLite', status: '稳定运行', summary: '支持 [[双向链接]] 自动解析、反向链接检索与 Markdown 实时镜像。', project_path: '', deliverable_path: '', has_git: false },
    { id: 4, date: '2026-12-15', name: '程序化 3D 校园漫游', category: '03-3D与视觉设计', origin: 'Gemini', stack: 'Three.js', status: '已完成', summary: '纯前端程序化建模校园场景，支持第一人称漫游、昼夜光影与建筑标注。', project_path: '', deliverable_path: '', has_git: true },
    { id: 5, date: '2026-12-10', name: '音频空间化监听工具', category: '02-视频与剪辑', origin: 'Antigravity', stack: 'Python / 视频工程', status: '已完成', summary: '基于双耳 HRTF 的舞台监听分轨对比与时间轴字幕同步实验。', project_path: '', deliverable_path: '', has_git: false },
    { id: 6, date: '2026-12-05', name: '轻量跨端效率清单', category: '01-网页与应用', origin: 'Codex', stack: 'Web / 微信小程序', status: '持续迭代', summary: '本地优先的习惯打卡、番茄专注与 JSON 安全导出工具。', project_path: '', deliverable_path: '', has_git: true },
  ],
  bookmarks: [
    { id: 1, url: 'https://github.com/codecrafters-io/build-your-own-x', title: 'Build Your Own X', description: '从零造轮子神库：数据库、Git、渲染器与大模型实战指南。', category: '造轮子清单', prompt: '' },
    { id: 2, url: 'https://github.com/glanceapp/glance', title: 'Glance Dashboard', description: '极简高效的自托管聚合仪表盘设计参考。', category: '开源参考', prompt: '' },
    { id: 3, url: 'https://github.com/erichlof/THREE.js-PathTracing-Renderer', title: 'THREE.js PathTracing Renderer', description: 'WebGL 实时全局光照、HDRI 与玻璃焦散标杆项目。', category: '图形学', prompt: '' },
    { id: 4, url: 'https://github.com/vasturiano/3d-force-graph', title: '3D Force Graph', description: '高性能三维力导向图谱与交互控制库。', category: '图形学', prompt: '' },
    { id: 5, url: 'https://github.com/Shubhamsaboo/awesome-llm-apps', title: 'Awesome LLM Apps', description: '可运行的 AI Agent、RAG 与 MCP 实战模板集合。', category: 'AI 实战', prompt: '' },
    { id: 6, url: 'https://github.com/punkpeye/awesome-mcp-servers', title: 'Awesome MCP Servers', description: '社区 MCP 插件与本地自动化工具生态索引。', category: 'AI 实战', prompt: '' },
  ],
  prompts: [
    { title: '生成光追玻璃材质参数', description: '输出适合宝石/水晶/毛玻璃的 IOR 与粗糙度组合', prompt: '请给我 4 组适合 WebGL2 路径追踪的材质参数（含材质类型、主色 hex、粗糙度、折射率 IOR），风格偏向精密光学仪器。' },
    { title: '整理本周项目复盘笔记', description: '输出带 [[双链]] 的 Markdown 周报模板', prompt: '帮我把本周完成的开发任务整理成带 [[双向链接]] 的 Markdown 知识库复盘笔记。' },
    { title: '规划下一个开源小工具', description: '结合 build-your-own-x 制定 1 天 MVP 范围', prompt: '我想做一个既视觉炫技又每天真能用的开源小工具，帮我拆成 3 个可执行阶段。' },
    { title: '编写 MCP 自动化工作流', description: '设计把本地工具接进 AI 助手的 JSON-RPC 工具集', prompt: '帮我设计 5 个实用的 MCP Server 工具接口，用来自动化管理本地开发目录和笔记。' },
  ],
  notes: [
    {
      id: 1,
      title: '星枢使用指南',
      category: '系统文档',
      tags: ['星枢', '演示模式'],
      pinned: true,
      updated_at: '2026-12-25T09:00:00.000Z',
      links: ['WebGL2 路径追踪光学笔记', 'MCP Server 接入与工作流'],
      content: `# 星枢 · 空间指挥台（静态演示模式）

当前访问的是无需后端即可体验的**静态演示网站版本**，你的笔记编辑与打卡记录会自动保存在浏览器本地（\`localStorage\`）。

## 在本机运行完整版
克隆仓库后执行 \`node server.mjs\` 或双击 \`一键启动.bat\`，即可解锁：
- **自动全盘扫描与实时目录监听**（新增项目自动出现在星图与台账中）
- **SQLite WAL 持久化知识库** + \`data/notes/\` Markdown 镜像
- **一键打开本机文件夹 / 预览项目 README**
- **专属 8 工具 stdio MCP Server**

关联阅读：[[WebGL2 路径追踪光学笔记]]、[[MCP Server 接入与工作流]]。`,
    },
    {
      id: 2,
      title: 'WebGL2 路径追踪光学笔记',
      category: '图形学',
      tags: ['WebGL2', '光线追踪', '焦散'],
      pinned: false,
      updated_at: '2026-12-25T08:40:00.000Z',
      links: ['星枢使用指南'],
      content: `# WebGL2 路径追踪光学笔记

借鉴 \`erichlof/THREE.js-PathTracing-Renderer\`，星枢光追实验室采用逐帧渐进式蒙特卡洛积分：
- **Schlick 菲涅尔 + 斯涅尔折射 + 全内反射**
- **Beer-Lambert 色散吸收**
- **玻璃焦散光斑（Caustics）**：在地面与墙面实时投射聚焦色散亮斑
- **目标采样自动收敛**：达到设定 SPP（32 / 64 / 128 / 256）自动暂停护显卡

详见 [[星枢使用指南]]。`,
    },
    {
      id: 3,
      title: 'MCP Server 接入与工作流',
      category: '工程实践',
      tags: ['MCP', 'Node24', 'SQLite'],
      pinned: false,
      updated_at: '2026-12-25T08:20:00.000Z',
      links: ['星枢使用指南'],
      content: `# MCP Server 接入与工作流

本地版内置零依赖 stdio JSON-RPC 2.0 服务 \`mcp-server.mjs\`，共享同一个本地 SQLite 数据库。

支持检索项目、读写双链笔记、查询工具书签、打卡月度权益与触发本机目录重扫。详见 [[星枢使用指南]]。`,
    },
    {
      id: 4,
      title: '开源借鉴与演进路线',
      category: '灵感与规划',
      tags: ['设计', '架构'],
      pinned: false,
      updated_at: '2026-12-25T08:00:00.000Z',
      links: ['星枢使用指南', 'WebGL2 路径追踪光学笔记'],
      content: `# 开源借鉴与演进路线

- 借鉴 **Glance**：实时时钟、轻量技术热榜与清爽网格节奏
- 借鉴 **Dashy**：多主题切换（深海天文台 / 极地银灰 / 森林苔岩）与本地工作台入口
- 借鉴 **3D Force Graph / Obsidian**：轨道 vs 3D 引力物理双布局、节点拖拽钉住与 1-hop 邻域高亮
- 借鉴 **THREE.js-PathTracing-Renderer**：焦散光斑、主光方位角与自动收敛控制`,
    },
  ],
  feeds: [
    { title: 'codecrafters-io/build-your-own-x（经典造轮子清单）', url: 'https://github.com/codecrafters-io/build-your-own-x', points: 570000, comments: 0 },
    { title: 'awesome-selfhosted/awesome-selfhosted（自托管软件总库）', url: 'https://github.com/awesome-selfhosted/awesome-selfhosted', points: 348000, comments: 0 },
    { title: 'glanceapp/glance（轻量个人聚合仪表盘）', url: 'https://github.com/glanceapp/glance', points: 38500, comments: 0 },
    { title: 'erichlof/THREE.js-PathTracing-Renderer（实时路径追踪参考）', url: 'https://github.com/erichlof/THREE.js-PathTracing-Renderer', points: 0, comments: 0 },
    { title: 'vasturiano/3d-force-graph（3D 力导向图谱）', url: 'https://github.com/vasturiano/3d-force-graph', points: 0, comments: 0 },
  ],
};

export function buildDemoGraph(notes) {
  const nodes = [
    { id: 'core:nexus', kind: 'core', label: '星枢核心', group: '核心', origin: '核心', size: 2.3, summary: '在线静态演示星系' },
    { id: 'hub:Antigravity', kind: 'hub', label: 'Antigravity', group: 'Antigravity', origin: 'Antigravity', size: 1.4, summary: 'Antigravity 项目星域' },
    { id: 'hub:Codex', kind: 'hub', label: 'Codex 工程', group: 'Codex', origin: 'Codex', size: 1.35, summary: 'Codex 项目星域' },
    { id: 'hub:Gemini', kind: 'hub', label: 'Gemini 工作区', group: 'Gemini', origin: 'Gemini', size: 1.35, summary: 'Gemini 项目星域' },
    { id: 'hub:notes', kind: 'hub', label: '知识星域', group: 'notes', origin: '本地笔记', size: 1.4, summary: '双链笔记星域' },
    { id: 'hub:bookmarks', kind: 'hub', label: 'AI 工具星域', group: 'bookmarks', origin: 'AI 工具', size: 1.25, summary: '开源与工具星域' },
  ];
  const edges = [
    { source: 'core:nexus', target: 'hub:Antigravity', kind: 'orbit' },
    { source: 'core:nexus', target: 'hub:Codex', kind: 'orbit' },
    { source: 'core:nexus', target: 'hub:Gemini', kind: 'orbit' },
    { source: 'core:nexus', target: 'hub:notes', kind: 'orbit' },
    { source: 'core:nexus', target: 'hub:bookmarks', kind: 'orbit' },
  ];

  for (const p of DEMO_DATA.projects) {
    const id = `proj:${p.id}`;
    nodes.push({ id, kind: 'project', rawId: p.id, label: p.name, group: p.category, origin: p.origin, stack: p.stack, status: p.status, date: p.date, summary: p.summary, size: 1.02 });
    edges.push({ source: `hub:${p.origin}`, target: id, kind: 'category' });
  }
  const titleMap = new Map();
  for (const n of notes) {
    const id = `note:${n.id}`;
    titleMap.set(n.title.toLowerCase(), id);
    nodes.push({ id, kind: 'note', rawId: n.id, label: n.title, group: n.category, origin: '本地笔记', date: n.updated_at.slice(0, 10), summary: n.content.replace(/[#>*`]/g, '').slice(0, 140), size: n.pinned ? 1.15 : 0.94 });
    edges.push({ source: 'hub:notes', target: id, kind: 'category' });
  }
  for (const n of notes) {
    for (const l of n.links || []) {
      const target = titleMap.get(l.toLowerCase());
      if (target && target !== `note:${n.id}`) edges.push({ source: `note:${n.id}`, target, kind: 'wikilink' });
    }
  }
  for (const b of DEMO_DATA.bookmarks) {
    const id = `bm:${b.id}`;
    nodes.push({ id, kind: 'bookmark', rawId: b.id, label: b.title, group: b.category, origin: 'AI 工具', url: b.url, summary: b.description, size: 0.78 });
    edges.push({ source: 'hub:bookmarks', target: id, kind: 'category' });
  }

  return {
    stats: {
      projects: DEMO_DATA.projects.length,
      notes: notes.length,
      bookmarks: DEMO_DATA.bookmarks.length,
      deliverables: 0,
      wikilinks: edges.filter((e) => e.kind === 'wikilink').length,
      totalNodes: nodes.length,
      totalEdges: edges.length,
    },
    nodes,
    edges,
  };
}
