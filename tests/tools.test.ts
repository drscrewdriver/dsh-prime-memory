/**
 * 工具层单元测试:五工具注册、档位过滤(off/只写/纯档/auto/fail-open)、
 * limit 钳制、memoryMutate 门与 add/delete 语义。
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { registerMemoryTools } from '../src/tools/index.js';
import { registerSkillTools } from '../src/tools/skills.js';
import { registerSlotTools } from '../src/tools/slots.js';
import { SlotStore } from '../src/store/slots.js';
import { MemoryDb } from '../src/store/sqlite.js';
import { L0Store } from '../src/store/l0.js';
import { L1Store } from '../src/store/l1.js';
import { SceneStore } from '../src/store/scenes.js';
import { PersonaStore } from '../src/store/persona.js';
import { SessionModeStore } from '../src/store/session-modes.js';
import type { LiveSettingsHandle } from '../src/settings.js';
import type { MemoryLiveSettings } from '../src/contract.js';
import type { MemoryConfig } from '../src/config.js';
import type { MemoryLogger } from '../src/types.js';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';

let dir: string;
const openDbs: MemoryDb[] = [];
async function tmp(): Promise<string> {
  if (!dir) dir = await mkdtemp(join(tmpdir(), 'dsh-tools-'));
  return dir;
}
afterAll(async () => {
  openDbs.forEach((db) => {
    try { db.close(); } catch { /* 已关 */ }
  });
  openDbs.length = 0;
  if (!dir) return;
  // Windows Defender 会短暂锁住刚写完的 memory.db,rm 重试 5 次兜底
  for (let i = 0; i < 5; i++) {
    try {
      await rm(dir, { recursive: true, force: true });
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }
  await rm(dir, { recursive: true, force: true });
});

const noopLogger: MemoryLogger = { info: () => {}, warn: () => {}, error: () => {} };

/** 技能工具注册只需注册面(execute 不被调用),故用最小桩。 */
const skillStub = {
  list: () => [],
  get: () => undefined,
  update: async () => false,
  archive: async () => false,
} as unknown as Parameters<typeof registerSkillTools>[1];

interface RegisteredTool {
  name: string;
  execute: (args: Record<string, unknown>, exec?: { agent?: { id?: string } }) => Promise<unknown>;
}

function harness(opts: { liveMutate?: boolean; sessionMode?: (sid: string) => string; captureEvents?: boolean; cfgSkillsEnabled?: boolean; liveSkillsEnabled?: boolean; liveLegacy?: boolean; liveGraphAdmin?: boolean; sealAllOptional?: boolean } = {}) {
  const events: Array<(paths: string[]) => void> = [];
  // 基线不含 conflictFreeze 键(留空 = 不覆盖,见 runner.ts 的 !== undefined 判定),故用断言;
  // 空数组按契约类型加宽(never[] 会让断言两侧失去重叠)
  const live = {
    enabled: true, capture: true, distill: true, recall: true,
    reasoningEffort: '', distillProvider: '', distillModel: '', distillChain: [] as MemoryLiveSettings['distillChain'],
    distillBudgets: { extract: 0, dedup: 0, l2: 0, l3: 0, graph: 0 }, distillMaxInputChars: 0,
    distillLayerChains: { l1: [], l2: [], l3: [] } as MemoryLiveSettings['distillLayerChains'],
    distillMode: '', directBaseURL: '', directApiKey: '',
    embedRemoteBaseURL: '', embedRemoteApiKey: '', embedRemoteModel: '', embedRemoteDimensions: 0, embedRemoteInputType: '',
    memoryMutate: opts.liveMutate ?? false,
    skillsEnabled: opts.liveSkillsEnabled === true,
    toolSkills: true,
    // v0.26.57 默认封印两组:基线按线上默认(false),测试按需开回验证兼容面
    toolGraphAdmin: opts.liveGraphAdmin === true,
    toolLegacy: opts.liveLegacy === true,
    ...(opts.sealAllOptional
      ? { toolRoom: false, toolGraph: true, toolRuminate: false, toolConflict: false, toolMutate: false, toolSkills: false }
      : {}),
  } as MemoryLiveSettings;
  const liveHandle: LiveSettingsHandle = { supported: true, get: () => live, update: async () => {} };
  const modes = new SessionModeStore('/nonexistent', 'auto');
  (modes as unknown as { entries: Map<string, unknown> }).entries.set(
    'work-sess', { mode: 'work', recall: undefined, updatedAt: Date.now() },
  );
  (modes as unknown as { entries: Map<string, unknown> }).entries.set(
    'off-sess', { mode: 'off', recall: undefined, updatedAt: Date.now() },
  );
  (modes as unknown as { entries: Map<string, unknown> }).entries.set(
    'wo-sess', { mode: 'chat', recall: false, updatedAt: Date.now() },
  );

  const registered: RegisteredTool[] = [];
  const ctx = {
    tools: {
      register: (t: ToolDefinition) => {
        registered.push(t as unknown as RegisteredTool);
        return () => {
          const i = registered.findIndex((x) => x.name === (t as unknown as RegisteredTool).name);
          if (i >= 0) registered.splice(i, 1);
        };
      },
    },
    ...(opts.captureEvents
      ? {
          on: (event: string, fn: (paths: string[]) => void) => {
            if (event === 'loader/volatile-update') events.push(fn);
            return () => {};
          },
        }
      : {}),
  } as unknown as Parameters<typeof registerMemoryTools>[0];

  const cfg = {
    tools: true,
    recall: { maxResults: 5 },
    skills: { enabled: opts.cfgSkillsEnabled === true },
  } as unknown as MemoryConfig;

  return { ctx, cfg, modes, liveHandle, registered, events };
}

describe('memory tools', () => {
  async function setupStores() {
    const dataDir = join(await tmp(), `tools-${Date.now()}`);
    const db = new MemoryDb(join(dataDir, 'memory.db'), 0);
    db.init();
    openDbs.push(db);
    const l1 = new L1Store(dataDir, db, undefined, 'hybrid', noopLogger, 0);
    const l0 = new L0Store(db);
    await l1.init();
    const now = Date.now();
    await l1.appendNew([
      { id: 'r1', content: '用户喜欢手冲咖啡', type: 'preference', priority: 60, scene_name: '日常', timestamps: [now], createdAt: now, updatedAt: now },
      { id: 'r2', content: '团队用 GitLab CI', type: 'work_fact', priority: 50, scene_name: '基建', timestamps: [now], createdAt: now, updatedAt: now },
    ]);
    const scenes = {
      chat: new SceneStore(dataDir, 'chat'),
      work: new SceneStore(dataDir, 'work'),
    };
    await scenes.chat.init();
    await scenes.work.init();
    await scenes.chat.write('咖啡.md', '# 咖啡偏好');
    const persona = {
      chat: new PersonaStore(dataDir, 'chat'),
      work: new PersonaStore(dataDir, 'work'),
    };
    await persona.chat.init();
    await persona.work.init();
    await persona.chat.write('# 用户画像');
    return { db, l1, l0, scenes, persona };
  }

  it('registers the default tool surface (v0.26.57 consolidated writes; legacy/graphAdmin sealed)', async () => {
    const stores = await setupStores();
    const h = harness();
    registerMemoryTools(h.ctx, h.cfg, stores, noopLogger, h.modes, h.liveHandle);
    // 这份清单是**有意**穷举的:新增工具必须在此显式登记,避免"悄悄多了一个模型可见
    // 的能力"(§B 的 memory_receipts 即在此处被拦下一次,确认后才加入)。
    //
    // §C 的 memory_conflicts 则是反过来的一次:`memory_resolve_conflict` 的描述里
    // 早就写着"待裁决对可用 memory_conflicts 查看",而那个工具**一直不存在** ——
    // 模型照着描述调用只会拿到"工具不存在"。本次补上读出口,故在此登记。
    //
    // issue #52 登记 `memory_migrate_workspace_identity`(mutate 组):身份轴切换后的
    // 存量键迁移入口——缺省干跑零写,apply 吃 memoryMutate 高权限门,与 memory_write
    // 同组同规;sealAllOptional 部署面(toolMutate=false)不含它,常驻≤8 口径不变。
    expect(h.registered.map((t) => t.name).sort()).toEqual([
      'conversation_search', 'memory_conflicts', 'memory_conflicts_rejected', 'memory_expand_graph_node', 'memory_migrate_workspace_identity', 'memory_read_scene', 'memory_receipts', 'memory_redistill_language', 'memory_resolve_conflict', 'memory_room_admin', 'memory_room_review', 'memory_ruminate', 'memory_search', 'memory_search_graph', 'memory_write',
    ]);
    // 默认面**不含**:旧写四件 + 反刍 cancel/status(legacy 组)、
    // memory_reproject + memory_migrate_relation(graphAdmin 组)。
    expect(h.registered.map((t) => t.name)).not.toContain('memory_add');
    expect(h.registered.map((t) => t.name)).not.toContain('memory_reproject');
    expect(h.registered.filter((t) => t.name.startsWith('memory_'))).toHaveLength(14);
    // 部署口径(checklist「常驻 ≤ 8」):五组按线上 cordis.patch.yml 封印时,
    // 常驻 memory_* = 核心读 3(search/read_scene/receipts)+ graph 读 2 + 槽位 3 = 8。
    const hd = harness({ sealAllOptional: true });
    registerMemoryTools(hd.ctx, hd.cfg, stores, noopLogger, hd.modes, hd.liveHandle);
    const slotStore = new SlotStore(join(await tmp(), `slots-surface-${Date.now()}.json`), noopLogger);
    await slotStore.load();
    registerSlotTools(hd.ctx, hd.cfg, slotStore, noopLogger, hd.modes, hd.liveHandle, stores.l1);
    const resident = hd.registered.map((t) => t.name).filter((n) => n.startsWith('memory_'));
    expect(resident.sort()).toEqual([
      'memory_expand_graph_node', 'memory_read_scene', 'memory_receipts', 'memory_search', 'memory_search_graph', 'memory_slot_close', 'memory_slot_list', 'memory_slot_write',
    ]);
    expect(resident.length).toBeLessThanOrEqual(8);

    // 兼容面:toolLegacy / toolGraphAdmin 显式开回后旧名全部在位
    const hl = harness({ liveLegacy: true, liveGraphAdmin: true });
    registerMemoryTools(hl.ctx, hl.cfg, stores, noopLogger, hl.modes, hl.liveHandle);
    const names = hl.registered.map((t) => t.name);
    for (const legacyName of ['memory_add', 'memory_import', 'memory_delete', 'memory_update', 'memory_ruminate_cancel', 'memory_ruminate_status', 'memory_reproject', 'memory_migrate_relation', 'memory_graph_admin']) {
      expect(names, legacyName).toContain(legacyName);
    }
    stores.db.close();
  });

  it('ruminate tools degrade to a notice when no controller is assembled', async () => {
    // 回归护栏:工具 schema 必须始终能被 defineTool 编译通过(DSH 的 value schema DSL
    // 只认一组作者键,历史上 nullable 曾让整个插件树加载失败)。
    const stores = await setupStores();
    const h = harness();
    registerMemoryTools(h.ctx, h.cfg, stores, noopLogger, h.modes, h.liveHandle);
    const rum = h.registered.find((t) => t.name === 'memory_ruminate')!;
    const res = (await rum.execute({ action: 'status' })) as { notice: string; running: boolean };
    expect(res.notice).toContain('反刍未初始化');
    expect(res.running).toBe(false);
    const cancel = (await rum.execute({ action: 'cancel' })) as { notice: string; running: boolean };
    expect(cancel.notice).toContain('反刍未初始化');
    const bad = (await rum.execute({ action: 'nope' })) as { notice: string };
    expect(bad.notice).toContain('未知 action');
    stores.db.close();
  });

  it('memory_search: auto unfiltered, pure mode filters family, limit clamped 1-20', async () => {
    const stores = await setupStores();
    const h = harness();
    registerMemoryTools(h.ctx, h.cfg, stores, noopLogger, h.modes, h.liveHandle);
    const search = h.registered.find((t) => t.name === 'memory_search')!;
    const exec = (id?: string) => ({ agent: id === undefined ? undefined : { id } });

    const all = (await search.execute({ query: '咖啡 GitLab', limit: 50 }, exec('auto-sess'))) as { items: Array<{ id?: string; content: string }> };
    expect(all.items.length).toBe(2); // auto 不过滤族;limit 钳到 20 后全命中
    const workOnly = (await search.execute({ query: 'GitLab 咖啡', limit: 5 }, exec('work-sess'))) as { items: Array<{ content: string }> };
    expect(workOnly.items.length).toBe(1);
    expect(workOnly.items[0].content).toContain('GitLab');
    stores.db.close();
  });

  it('read gates: off / write-only / global recall off return distinct notices', async () => {
    const stores = await setupStores();
    const h = harness();
    registerMemoryTools(h.ctx, h.cfg, stores, noopLogger, h.modes, h.liveHandle);
    const search = h.registered.find((t) => t.name === 'memory_search')!;
    const off = (await search.execute({ query: 'x' }, { agent: { id: 'off-sess' } })) as { notice: string };
    expect(off.notice).toContain('完全隐身');
    const wo = (await search.execute({ query: 'x' }, { agent: { id: 'wo-sess' } })) as { notice: string };
    expect(wo.notice).toContain('只写模式');
    // fail-open:缺 agent 标识 → 全族放行
    const noAgent = (await search.execute({ query: '咖啡' }, {})) as { items: unknown[] };
    expect(noAgent.items.length).toBe(1);
    stores.db.close();
  });

  it('memory_read_scene resolves persona and cross-family scene files', async () => {
    const stores = await setupStores();
    const h = harness();
    registerMemoryTools(h.ctx, h.cfg, stores, noopLogger, h.modes, h.liveHandle);
    const read = h.registered.find((t) => t.name === 'memory_read_scene')!;
    const persona = (await read.execute({ path: 'persona-chat.md' }, { agent: { id: 'auto-sess' } })) as { content: string };
    expect(persona.content).toContain('用户画像');
    const scene = (await read.execute({ path: '咖啡.md' }, { agent: { id: 'work-sess' } })) as { content: string };
    expect(scene.content).toContain('咖啡偏好'); // work 会话查 chat 族场景(先本族后另一族)
    stores.db.close();
  });

  it('memory_add: gated by memoryMutate; defaults episodic/80/__manual__', async () => {
    const stores = await setupStores();
    const h = harness({ liveMutate: false });
    registerMemoryTools(h.ctx, h.cfg, stores, noopLogger, h.modes, h.liveHandle);
    const add = h.registered.find((t) => t.name === 'memory_write')!;
    const denied = (await add.execute({ action: 'add', content: '测试' }, {})) as { notice: string };
    expect(denied.notice).toContain('高权限');

    // 开门后写入
    const h2 = harness({ liveMutate: true });
    registerMemoryTools(h2.ctx, h2.cfg, stores, noopLogger, h2.modes, h2.liveHandle);
    const add2 = h2.registered.find((t) => t.name === 'memory_write')!;
    const ok = (await add2.execute({ action: 'add', content: '记得我明天要体检', type: 'work_task', hall: 'work' }, {})) as { id: string };
    expect(ok.id).toMatch(/^mem-/);
    const rec = stores.l1.getByIds([ok.id])[0];
    expect(rec.type).toBe('work_task');
    expect(rec.family).toBe('work');
    expect(rec.priority).toBe(80);
    expect(rec.scene_name).toBe('__manual__');
    expect(rec.metadata).toMatchObject({ hall: 'work', temporal: { st: '?', vf: null, vt: null } });
    // 写侧标注(task_3.2):工具路径落库时盖 dsh_validity 快照(validToSource 由汇流口补 'unknown')
    expect((rec.metadata as Record<string, unknown>).dsh_validity).toBeDefined();
    // 非法 type 缺省 episodic
    const fallback = (await add2.execute({ action: 'add', content: '随便记一条' }, {})) as { id: string };
    expect(stores.l1.getByIds([fallback.id])[0].type).toBe('episodic');
    stores.db.close();
  });

  it('memory_add: 时间轴三轴独立落库(有效期/持续性不与记录时间混用)', async () => {
    const stores = await setupStores();
    const h = harness({ liveMutate: true });
    registerMemoryTools(h.ctx, h.cfg, stores, noopLogger, h.modes, h.liveHandle);
    const add = h.registered.find((t) => t.name === 'memory_write')!;
    const res = (await add.execute(
      {
        action: 'add',
        content: '用户目前在做 dsh-prime-memory 的记忆时间轴改造',
        type: 'work_task',
        persistence: 'o',
        valid_from: '2026-09-01T00:00:00+08:00',
        created_at: '2026-09-10T09:00:00+08:00',
        origin: '.workbuddy/memory/2026-09-01.md#L48',
        conflict: true,
      },
      {},
    )) as { id: string };
    const rec = stores.l1.getByIds([res.id])[0];
    // 有效期起 = vf;记录时间 = created_at;两者是不同的轴,不得相等地互相顶替
    expect(rec.validFrom).toBe(Date.parse('2026-09-01T00:00:00+08:00'));
    expect(rec.createdAt).toBe(Date.parse('2026-09-10T09:00:00+08:00'));
    expect(rec.validTo).toBeUndefined(); // o 仍在持续 → 未闭合
    expect(rec.persistence).toBe('o');
    expect(rec.metadata).toMatchObject({
      origin: '.workbuddy/memory/2026-09-01.md#L48',
      conflict: true,
      temporal: { st: 'o', vf: '2026-08-31T16:00:00.000Z', vt: null },
    });
    // 持续性缺省 = 未判定,不参与取代判定
    const plain = (await add.execute({ action: 'add', content: '没有时间信息的普通事实' }, {})) as { id: string };
    const plainRec = stores.l1.getByIds([plain.id])[0];
    expect(plainRec.persistence).toBeUndefined();
    expect(plainRec.validFrom).toBeUndefined();
    stores.db.close();
  });

  it('memory_write action=import: 批量写入 + 批内重复拦截 + 上限拒绝 + 高权限门控', async () => {
    const stores = await setupStores();
    const deniedHarness = harness({ liveMutate: false });
    registerMemoryTools(deniedHarness.ctx, deniedHarness.cfg, stores, noopLogger, deniedHarness.modes, deniedHarness.liveHandle);
    const deniedTool = deniedHarness.registered.find((t) => t.name === 'memory_write')!;
    const denied = (await deniedTool.execute({ action: 'import', records: [{ content: '外部记忆' }] }, {})) as { written: number; notice: string };
    expect(denied.written).toBe(0);
    expect(denied.notice).toContain('高权限');

    const h = harness({ liveMutate: true });
    registerMemoryTools(h.ctx, h.cfg, stores, noopLogger, h.modes, h.liveHandle);
    const imp = h.registered.find((t) => t.name === 'memory_write')!;
    const res = (await imp.execute(
      {
        action: 'import',
        scene: '外部导入/trae',
        records: [
          {
            content: 'pnpm 首次交互确认可用 `pnpm --yes` 规避',
            type: 'instruction',
            persistence: 't',
            origin: '~/.trae/memories/rules.md#L2',
          },
          { content: 'pnpm 首次交互确认可用 `pnpm --yes` 规避', type: 'instruction' }, // 批内重复
          { content: '   ' }, // 空内容
          {
            content: 'dsh-perm-gate 的 lib/ 已被 .gitignore 忽略',
            type: 'work_artifact',
            persistence: 'o',
            valid_from: '2026-09-01',
            hall: 'work',
          },
        ],
      },
      {},
    )) as { written: number; ids: string[]; skipped: Array<{ index: number; reason: string }> };
    expect(res.written).toBe(2);
    expect(res.skipped.map((s) => s.index)).toEqual([1, 2]);
    const recs = stores.l1.getByIds(res.ids);
    expect(recs.every((r) => r.scene_name === '外部导入/trae')).toBe(true);
    const artifact = recs.find((r) => r.type === 'work_artifact')!;
    expect(artifact.persistence).toBe('o');
    expect(artifact.validFrom).toBe(Date.parse('2026-09-01'));

    // 上限拒绝:超过 MAX_IMPORT 不写入
    const over = (await imp.execute(
      { action: 'import', records: Array.from({ length: 201 }, (_, i) => ({ content: `批量记忆 ${i}` })) },
      {},
    )) as { written: number; notice: string };
    expect(over.written).toBe(0);
    expect(over.notice).toContain('上限');
    stores.db.close();
  });

  it('memory_write action=delete: gated, semantic search then **soft-delete**(可恢复)', async () => {
    const stores = await setupStores();
    const h2 = harness({ liveMutate: true });
    registerMemoryTools(h2.ctx, h2.cfg, stores, noopLogger, h2.modes, h2.liveHandle);
    const del = h2.registered.find((t) => t.name === 'memory_write')!;
    const noMatch = (await del.execute({ action: 'delete', query: '完全不存在的量子记忆' }, { agent: { id: 'auto-sess' } })) as { deleted: number; notice?: string };
    expect(noMatch.deleted).toBe(0);
    const ok = (await del.execute({ action: 'delete', query: '手冲咖啡', limit: 1 }, { agent: { id: 'auto-sess' } })) as { deleted: number; ids: string[] };
    expect(ok.deleted).toBe(1);
    // **软删**:主表仍在(可恢复的载体),但已退出检索面。
    // 门1 解耦:退场判据是 marker 单源，valid_to 不再被 retire 闭合。
    const [retired] = stores.l1.getByIds(ok.ids);
    expect(retired, '退场不该让记录消失').toBeDefined();
    expect(retired.metadata && (retired.metadata as Record<string, unknown>).dsh_superseded).toBeDefined();
    expect(stores.db.searchL1Fts('手冲咖啡', 5).map((h) => h.id)).not.toContain(ok.ids[0]);
    expect(stores.l1.listRetired({ limit: 10, offset: 0 }).items.map((r) => r.id)).toEqual(ok.ids);
    // 恢复闭环:回到检索面(marker 被清;valid_to 本就不再写,保持未闭合)
    expect((await stores.l1.restore(ok.ids)).restored).toBe(1);
    expect(stores.l1.getByIds(ok.ids)[0]?.validTo).toBeUndefined();
    // 关门拒绝
    const h1 = harness({ liveMutate: false });
    registerMemoryTools(h1.ctx, h1.cfg, stores, noopLogger, h1.modes, h1.liveHandle);
    const del1 = h1.registered.find((t) => t.name === 'memory_write')!;
    const denied = (await del1.execute({ action: 'delete', query: '咖啡' }, {})) as { notice: string };
    expect(denied.notice).toContain('高权限');
    stores.db.close();
  });

  it('memory_write action=delete: 默认只退场 1 条(复刻真实误删事故)', async () => {
    // 事故原样:调用方只想忘掉 1 条,默认 limit=3 却按语义邻近连带退场了 3 条
    // (memory.log 实测「高权限删除记忆 3 条(...)」其中 2 条与本意无关)。
    const stores = await setupStores();
    const h = harness({ liveMutate: true });
    registerMemoryTools(h.ctx, h.cfg, stores, noopLogger, h.modes, h.liveHandle);
    const del = h.registered.find((t) => t.name === 'memory_write')!;
    const r = (await del.execute({ action: 'delete', query: '手冲咖啡' }, { agent: { id: 'auto-sess' } })) as { deleted: number; ids: string[] };
    expect(r.deleted).toBe(1); // 默认 limit=1,不再是 3
    expect(r.ids).toHaveLength(1);
    expect(stores.l1.listRetired({ limit: 10, offset: 0 }).total).toBe(1);
    // 另一条记忆完全没被牵连
    expect(stores.l1.getByIds(['r2'])[0]?.validTo).toBeUndefined();
    stores.db.close();
  });

  it('memory_write action=delete: ids 精确路径**跳过**语义匹配', async () => {
    const stores = await setupStores();
    const h = harness({ liveMutate: true });
    registerMemoryTools(h.ctx, h.cfg, stores, noopLogger, h.modes, h.liveHandle);
    const del = h.registered.find((t) => t.name === 'memory_write')!;
    // query 故意与目标无关:精确路径不得受它影响
    const r = (await del.execute({ action: 'delete', ids: ['r2'], query: '手冲咖啡' }, { agent: { id: 'auto-sess' } })) as { deleted: number; ids: string[] };
    expect(r.ids).toEqual(['r2']);
    expect(r.deleted).toBe(1);
    // 门1 解耦:退场凭 marker 表达，不再拿 valid_to 当退场凭据。
    expect(stores.l1.getByIds(['r2'])[0]?.metadata?.dsh_superseded).toBeDefined();
    // 与 query 匹配的 r1 未被牵连(语义匹配根本没跑)
    expect(stores.l1.getByIds(['r1'])[0]?.validTo).toBeUndefined();
    stores.db.close();
  });

  it('graph tools: 拒读门 + 族过滤 + expand 悬挂/跨族 id 不解析', async () => {
    const stores = await setupStores();
    const h = harness();
    registerMemoryTools(h.ctx, h.cfg, { ...stores, graph: stores.db.graphStore }, noopLogger, h.modes, h.liveHandle);
    // 投影一条 chat 族节点(来源 r1 = 用户喜欢手冲咖啡)
    stores.db.graphStore.queueGraphProjection(['r1'], 10000);
    const claim = stores.db.graphStore.claimNext()!;
    stores.db.graphStore.complete(claim.job.id, {
      reason: '',
      nodes: [{ ref: 'a', name: '手冲咖啡', type: 'tool', sourceRecordIds: ['r1'], state: '用户的日常咖啡方式' }],
      edges: [],
    });
    const search = h.registered.find((t) => t.name === 'memory_search_graph')!;
    // auto 档:命中并返回紧凑卡(含 id 与匹配说明)
    const auto = (await search.execute({ query: '手冲咖啡' }, { agent: { id: 'auto-sess' } })) as {
      items: Array<{ id: string; name: string; match_reason: string }>;
    };
    expect(auto.items).toHaveLength(1);
    expect(auto.items[0]!.name).toBe('手冲咖啡');
    expect(auto.items[0]!.match_reason).toContain('命中');
    // 纯档 work 会话:节点族为 chat → 族过滤不可见
    const work = (await search.execute({ query: '手冲咖啡' }, { agent: { id: 'work-sess' } })) as { items: unknown[] };
    expect(work.items).toHaveLength(0);
    // off 档:拒读门
    const off = (await search.execute({ query: 'x' }, { agent: { id: 'off-sess' } })) as { notice: string };
    expect(off.notice).toContain('完全隐身');

    const expand = h.registered.find((t) => t.name === 'memory_expand_graph_node')!;
    // auto 会话展开:属性(含历史标注)与来源记忆 id
    const detail = (await expand.execute({ id: auto.items[0]!.id }, { agent: { id: 'auto-sess' } })) as { node: string };
    expect(detail.node).toContain('手冲咖啡');
    expect(detail.node).toContain('用户的日常咖啡方式');
    expect(detail.node).toContain('来源记忆: r1');
    // 悬挂 id / 跨族 id 一律不解析
    const missing = (await expand.execute({ id: 'no-such-node' }, { agent: { id: 'auto-sess' } })) as { notice: string };
    expect(missing.notice).toContain('不存在');
    const crossFamily = (await expand.execute({ id: auto.items[0]!.id }, { agent: { id: 'work-sess' } })) as { notice: string };
    expect(crossFamily.notice).toContain('不存在');
    stores.db.close();
  });
  // ── 工具分组封印 + mem_ 引用校验(v0.21.0)──
  it('封印组:volatile-update 后该组工具反注册,解封后重注册', async () => {
    const stores = await setupStores();
    const h = harness({ captureEvents: true });
    registerMemoryTools(h.ctx, h.cfg, stores, noopLogger, h.modes, h.liveHandle);
    const names = () => h.registered.map((t) => t.name);
    expect(names()).toContain('memory_room_admin');
    expect(names()).toContain('memory_search');

    (h.liveHandle.get() as { toolRoom?: boolean }).toolRoom = false;
    h.events.forEach((fn) => fn(['toolRoom']));
    expect(names()).not.toContain('memory_room_admin');
    expect(names()).toContain('memory_search'); // 核心读不受控

    (h.liveHandle.get() as { toolRoom?: boolean }).toolRoom = true;
    h.events.forEach((fn) => fn(['toolRoom']));
    expect(names()).toContain('memory_room_admin');
  });

  // ── 技能组并轨封印:功能开关与 toolSkills 都随 volatile 热更 ──
  it('技能组:功能关时零表面积,volatile 开启后注册', async () => {
    const stores = await setupStores();
    const h = harness({ captureEvents: true, cfgSkillsEnabled: false, liveSkillsEnabled: false });
    const seals = registerMemoryTools(h.ctx, h.cfg, stores, noopLogger, h.modes, h.liveHandle);
    registerSkillTools(h.ctx, skillStub, noopLogger, h.liveHandle, seals);
    const names = () => h.registered.map((t) => t.name);
    // 功能关(部署 cfg 与 live 皆关)⇒ 零表面积
    expect(names()).not.toContain('memory_skill_list');
    // live 开启 → volatile 热更 → 四件注册
    (h.liveHandle.get() as { skillsEnabled?: boolean }).skillsEnabled = true;
    h.events.forEach((fn) => fn(['skillsEnabled']));
    expect(names()).toContain('memory_skill_list');
    expect(names()).toContain('memory_skill_read');
    expect(names()).toContain('memory_skill_pin');
    expect(names()).toContain('memory_skill_archive');
  });

  it('技能组:toolSkills 封印反注册、解封重注册(volatile 热更)', async () => {
    const stores = await setupStores();
    const h = harness({ captureEvents: true, cfgSkillsEnabled: true });
    const seals = registerMemoryTools(h.ctx, h.cfg, stores, noopLogger, h.modes, h.liveHandle);
    registerSkillTools(h.ctx, skillStub, noopLogger, h.liveHandle, seals);
    const names = () => h.registered.map((t) => t.name);
    // 功能开 + toolSkills 未封 → 注册
    expect(names()).toContain('memory_skill_list');
    // 封印 → 反注册(核心读不受影响)
    (h.liveHandle.get() as { toolSkills?: boolean }).toolSkills = false;
    h.events.forEach((fn) => fn(['toolSkills']));
    expect(names()).not.toContain('memory_skill_list');
    expect(names()).toContain('memory_search');
    // 解封 → 重注册
    (h.liveHandle.get() as { toolSkills?: boolean }).toolSkills = true;
    h.events.forEach((fn) => fn(['toolSkills']));
    expect(names()).toContain('memory_skill_list');
  });

  it('slot 写入:mem_ 引用必须真实存在,幻觉 id 被拒且不落库', async () => {
    const stores = await setupStores();
    await stores.l1.appendNew([
      { id: 'mem_real1', content: '真实记忆', type: 'work_fact', priority: 50, scene_name: '基建', timestamps: [Date.now()], createdAt: Date.now(), updatedAt: Date.now() },
    ]);
    const h = harness({ liveMutate: true });
    const slots = new SlotStore(join(await tmp(), `slots-v21-${Date.now()}.json`), noopLogger);
    await slots.load();
    registerMemoryTools(h.ctx, h.cfg, stores, noopLogger, h.modes, h.liveHandle);
    registerSlotTools(h.ctx, h.cfg, slots, noopLogger, h.modes, h.liveHandle, stores.l1);
    const write = h.registered.find((t) => t.name === 'memory_slot_write');
    expect(write).toBeDefined();

    const bad = (await write!.execute({ title: '坏引用', kind: 'rule', pinned: true, refs: 'mem_ghost,notes/a.md' })) as { notice?: string };
    expect(bad.notice).toContain('写入被拒');
    expect(bad.notice).toContain('mem_ghost');
    expect(slots.list()).toHaveLength(0);

    const good = (await write!.execute({ title: '好引用', kind: 'rule', pinned: true, refs: 'mem_real1,notes/a.md' })) as { id?: string };
    expect(good.id).toMatch(/^slot_/);
    expect(slots.list()).toHaveLength(1);
    // 释放 sqlite 句柄,否则 Windows 下 afterAll 的 rm 会 EBUSY
    stores.db.close();
  });


// ── T8.4 读切(task_20):conversation_search → DrscClient search redact 臂 ──
describe('conversation_search 读切(DRSC redact 臂)', () => {
  function mockFetchFor(body: unknown, status = 200): { impl: typeof fetch; url: () => string } {
    let lastUrl = '';
    const impl = (async (input: string | URL | Request) => {
      lastUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
    return { impl, url: () => lastUrl };
  }

  it('命中映射:kind→role 过滤、snippet 为 content、请求带 redact=1', async () => {
    const stores = await setupStores();
    const h = harness();
    const { impl, url } = mockFetchFor({
      ok: true,
      query: '咖啡',
      hits: [
        { session_id: 's-a', seq: 2, kind: 'user/message', rank: -1, snippet: '用户喜欢手冲咖啡…', time: 1234, on_surface: 1, turn: 3 },
        { session_id: 's-b', seq: 5, kind: 'tool/result', rank: -2, snippet: '工具噪声', time: 1235, on_surface: 1, turn: 3 },
        { session_id: 's-c', seq: 9, kind: 'assistant/message', rank: -3, snippet: '咖啡因代谢…', time: 1236, on_surface: 0, turn: 4 },
      ],
    });
    const { DrscClient } = await import('../src/clients/drsc.js');
    registerMemoryTools(h.ctx, h.cfg, { ...stores, drsc: new DrscClient({ fetchImpl: impl }) } as never, noopLogger, h.modes, h.liveHandle);
    const search = h.registered.find((t) => t.name === 'conversation_search')!;
    const res = (await search.execute({ query: '咖啡', limit: 5 }, {})) as {
      items: Array<{ session_id: string; role: string; content: string; timestamp: number }>;
    };
    expect(url()).toContain('op=search');
    expect(url()).toContain('redact=1');
    expect(res.items).toHaveLength(2); // tool/result 不映射
    expect(res.items[0]).toEqual({ session_id: 's-a', role: 'user', content: '用户喜欢手冲咖啡…', timestamp: 1234 });
    expect(res.items[1]).toEqual({ session_id: 's-c', role: 'assistant', content: '咖啡因代谢…', timestamp: 1236 });
    stores.db.close();
  });

  it('collector 故障 → 显式报错 notice(与空结果口径分清),不抛穿', async () => {
    const stores = await setupStores();
    const h = harness();
    const impl = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    const { DrscClient } = await import('../src/clients/drsc.js');
    registerMemoryTools(h.ctx, h.cfg, { ...stores, drsc: new DrscClient({ fetchImpl: impl }) } as never, noopLogger, h.modes, h.liveHandle);
    const search = h.registered.find((t) => t.name === 'conversation_search')!;
    const res = (await search.execute({ query: '咖啡' }, {})) as { items: unknown[]; notice?: string };
    expect(res.items).toEqual([]);
    expect(res.notice).toContain('历史对话检索暂不可用');
    expect(res.notice).toContain('DRSC collector');
    stores.db.close();
  });

  it('drsc 未装配 → 显式报错 notice(无本地回退)', async () => {
    const stores = await setupStores();
    const h = harness();
    registerMemoryTools(h.ctx, h.cfg, stores as never, noopLogger, h.modes, h.liveHandle);
    const search = h.registered.find((t) => t.name === 'conversation_search')!;
    const res = (await search.execute({ query: '咖啡' }, {})) as { items: unknown[]; notice?: string };
    expect(res.items).toEqual([]);
    expect(res.notice).toContain('DRSC collector 未装配');
    stores.db.close();
  });

  it('超采样:limit=3 时向 collector 请求 limit=15,过滤后只留 limit 条消息', async () => {
    const stores = await setupStores();
    const h = harness();
    // 工具段排在前面（真实库里就是这样：rank 靠前的全是 tool/call、tool/result）
    const toolHits = Array.from({ length: 10 }, (_, i) => ({
      session_id: 's-t', seq: i, kind: 'tool/result', rank: -(i + 1), snippet: '工具噪声', time: 1000 + i, on_surface: 1, turn: 1,
    }));
    const msgHits = [
      { session_id: 's-a', seq: 1, kind: 'user/message', rank: -11, snippet: '用户提到 pnpm-lock.yaml…', time: 2001, on_surface: 1, turn: 2 },
      { session_id: 's-b', seq: 2, kind: 'assistant/message', rank: -12, snippet: '助手分析 pnpm-lock.yaml…', time: 2002, on_surface: 1, turn: 2 },
    ];
    const { impl, url } = mockFetchFor({ ok: true, query: 'pnpm-lock.yaml', hits: [...toolHits, ...msgHits] });
    const { DrscClient } = await import('../src/clients/drsc.js');
    registerMemoryTools(h.ctx, h.cfg, { ...stores, drsc: new DrscClient({ fetchImpl: impl }) } as never, noopLogger, h.modes, h.liveHandle);
    const search = h.registered.find((t) => t.name === 'conversation_search')!;
    const res = (await search.execute({ query: 'pnpm-lock.yaml', limit: 3 }, {})) as {
      items: Array<{ session_id: string; role: string }>;
      notice?: string;
    };
    expect(url()).toContain('limit=15'); // 3 × 5 超采样
    // 阶段二：类型过滤下推（先过滤后 LIMIT），旧 collector 忽略该参数即降级到阶段一
    expect(url()).toContain(`kinds=${encodeURIComponent('user/message,assistant/message')}`);
    expect(res.notice).toBeUndefined();
    expect(res.items).toHaveLength(2);
    expect(res.items.map((i) => i.role)).toEqual(['user', 'assistant']);
    stores.db.close();
  });

  it('双口径·命中被过滤光 → 返回 notice 说明候选窗口内全是工具段', async () => {
    const stores = await setupStores();
    const h = harness();
    const { impl } = mockFetchFor({
      ok: true,
      query: 'git',
      hits: [
        { session_id: 's-t', seq: 1, kind: 'tool/call', rank: -1, snippet: 'git status', time: 1, on_surface: 1, turn: 1 },
        { session_id: 's-t', seq: 2, kind: 'tool/result', rank: -2, snippet: 'On branch main', time: 2, on_surface: 1, turn: 1 },
        { session_id: 's-t', seq: 3, kind: 'tool/result', rank: -3, snippet: 'nothing to commit', time: 3, on_surface: 1, turn: 1 },
      ],
    });
    const { DrscClient } = await import('../src/clients/drsc.js');
    registerMemoryTools(h.ctx, h.cfg, { ...stores, drsc: new DrscClient({ fetchImpl: impl }) } as never, noopLogger, h.modes, h.liveHandle);
    const search = h.registered.find((t) => t.name === 'conversation_search')!;
    const res = (await search.execute({ query: 'git', limit: 5 }, {})) as { items: unknown[]; notice?: string };
    expect(res.items).toEqual([]);
    expect(res.notice).toContain('3 条命中');
    expect(res.notice).toContain('全是工具段');
    stores.db.close();
  });

  it('双口径·真无命中 → 不加 notice,走「没有找到相关对话」', async () => {
    const stores = await setupStores();
    const h = harness();
    const { impl } = mockFetchFor({ ok: true, query: '不存在的东西', hits: [] });
    const { DrscClient } = await import('../src/clients/drsc.js');
    registerMemoryTools(h.ctx, h.cfg, { ...stores, drsc: new DrscClient({ fetchImpl: impl }) } as never, noopLogger, h.modes, h.liveHandle);
    const search = h.registered.find((t) => t.name === 'conversation_search')!;
    const res = (await search.execute({ query: '不存在的东西' }, {})) as { items: unknown[]; notice?: string };
    expect(res.items).toEqual([]);
    expect(res.notice).toBeUndefined();
    stores.db.close();
  });
});
});
