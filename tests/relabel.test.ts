/**
 * 反刍重标定阶段(relabelPass)测试:机械校验(cogHall 派生补写 / 非法 wing 剥离)+
 * LLM 有界重标(wing 补标 / 涌现标签,注入桩)+ 门控与失败路径。
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { MemoryDb } from '../src/store/sqlite.js';
import { L1Store } from '../src/store/l1.js';
import { NoopEmbeddingService } from '../src/store/embedding.js';
import { relabelPass } from '../src/pipeline/relabel.js';
import { InProcMemoryBackend } from '../src/store/memory-backend.js';
import type { MemoryLogger } from '../src/types.js';
import type { MemoryConfig } from '../src/config.js';
import type { Context } from '@deepseek-ai/cordis';

let dir: string;
async function tmp(): Promise<string> {
  if (!dir) dir = await mkdtemp(join(tmpdir(), 'dsh-relabel-'));
  return dir;
}
afterAll(async () => {
  for (const db of dbs) db.close();
  if (!dir) return;
  // Windows 句柄释放有延迟:重试几次,最终失败也不算测试失败(临时目录留给系统清理)
  for (let i = 0; i < 3; i++) {
    try {
      await rm(dir, { recursive: true, force: true });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
});

const noopLogger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } as unknown as MemoryLogger;
const cfg = { hall: { enabled: ['work', 'relationships', 'learning', 'creative', 'home', 'health', 'finance', 'journey'] } } as unknown as MemoryConfig;
const ctx = {} as Context;

const dbs: MemoryDb[] = [];

async function mkL1(): Promise<L1Store> {
  const root = await tmp();
  const db = new MemoryDb(join(root, `m-${Math.random().toString(36).slice(2)}.db`), 0);
  db.init();
  dbs.push(db); // afterAll 显式关句柄:Windows 上不关会导致 tmp 清理 EBUSY
  return new L1Store(root, db, new NoopEmbeddingService());
}

const now = Date.now();
const base = { priority: 60, scene_name: 's', timestamps: [now], createdAt: now, updatedAt: now };

describe('relabelPass 机械校验(零 LLM 部分)', () => {
  it('cogHall 按 type 派生补写;非法 wing 剥离并转入 LLM 队列', async () => {
    const l1 = await mkL1();
    await l1.appendNew([
      { id: 'r1', content: '合法 wing', type: 'work_fact', ...base, metadata: { hall: 'work' } },
      { id: 'r2', content: '非法 wing', type: 'episodic', ...base, metadata: { hall: 'bogus-domain' } },
      { id: 'r3', content: '未打标', type: 'persona', ...base, metadata: {} },
    ]);
    const stats = await relabelPass(
      { ctx, cfg, backend: new InProcMemoryBackend(l1), logger: noopLogger },
      {
        wingLabeler: async (rec) => (rec.id === 'r3' ? 'creative' : null),
        tagger: async () => ['Riley-College', 'x_9', 'ok-tag'],
      },
    );
    expect(stats.checked).toBe(3);
    expect(stats.cogHallFixed).toBe(3); // 三条都可派生且原本缺失
    expect(stats.wingInvalidFixed).toBe(1);
    expect(stats.wingLabeled).toBe(1);
    // 旧断言写的是 1(「tags 只打在成功补上 wing 的记录池上」)——那正是 issue #58 根因 A:
    // 把缺陷锁成了契约。修后 r1(已有合法 wing、无 tags)也进 tags 池,故为 2;
    // r2 wing 未补上且 hall 为空,two 队列都不收,仍是 0 次标签产出。
    expect(stats.tagged).toBe(2); // 摘缺陷,非回归:r1 本来就该有 tags
    expect(stats.llmSkipped).toBe(1); // r2 在批里但桩未返回

    const byId = new Map(l1.all().map((r) => [r.id, r]));
    expect(byId.get('r1')?.metadata).toMatchObject({ hall: 'work', cogHall: 'facts' });
    // r1 已有合法 wing 但无 tags → 本轮由独立 tags 队列产标(issue #58 修点)
    expect(byId.get('r1')?.metadata?.tags).toEqual(['riley-college', 'ok-tag']);
    expect(byId.get('r2')?.metadata).toMatchObject({ cogHall: 'events' });
    expect(byId.get('r2')?.metadata?.hall).toBeUndefined(); // 非法值已剥离
    expect(byId.get('r3')?.metadata).toMatchObject({ hall: 'creative', cogHall: 'facts' });
    // slug 归一:大写转小写、下划线非法被剔除
    expect(byId.get('r3')?.metadata?.tags).toEqual(['riley-college', 'ok-tag']);
  });

  it('全部记录已有 wing 但无 tags → tags 仍产出(issue #58 回归)', async () => {
    const l1 = await mkL1();
    await l1.appendNew([
      { id: 'a1', content: 'a', type: 'work_fact', ...base, metadata: { hall: 'work' } },
      { id: 'a2', content: 'b', type: 'episodic', ...base, metadata: { hall: 'journey' } },
      { id: 'a3', content: 'c', type: 'persona', ...base, metadata: { hall: 'learning' } },
    ]);
    let wingCalls = 0;
    const tagCalledFor: string[] = [];
    const stats = await relabelPass(
      { ctx, cfg, backend: new InProcMemoryBackend(l1), logger: noopLogger },
      {
        wingLabeler: async () => { wingCalls++; return null; },
        tagger: async (rec) => { tagCalledFor.push(rec.id); return ['room-x']; },
      },
    );

    // wing 队列为空 → 不补水、不调 wing 标注器;但 tags 段必须照常跑
    expect(wingCalls).toBe(0);
    expect(stats.wingLabeled).toBe(0);
    expect(tagCalledFor.sort()).toEqual(['a1', 'a2', 'a3']);
    expect(stats.tagged).toBe(3);
    for (const r of l1.all()) expect(r.metadata?.tags).toEqual(['room-x']);
  });

  it('已有 tags 的记录不重复进 tags 池(不产生冗余 LLM 请求)', async () => {
    const l1 = await mkL1();
    await l1.appendNew([
      { id: 't1', content: 'a', type: 'work_fact', ...base, metadata: { hall: 'work', tags: ['old'] } },
      { id: 't2', content: 'b', type: 'episodic', ...base, metadata: { hall: 'home' } },
    ]);
    const tagCalledFor: string[] = [];
    const stats = await relabelPass(
      { ctx, cfg, backend: new InProcMemoryBackend(l1), logger: noopLogger },
      { wingLabeler: async () => null, tagger: async (rec) => { tagCalledFor.push(rec.id); return ['room-y']; } },
    );

    expect(tagCalledFor).toEqual(['t2']); // 只调 1 次:t1 已有 tags,不再进池
    expect(stats.tagged).toBe(1);
    const byId = new Map(l1.all().map((r) => [r.id, r]));
    expect(byId.get('t1')?.metadata?.tags).toEqual(['old']); // 既有标签不被覆盖
    expect(byId.get('t2')?.metadata?.tags).toEqual(['room-y']);
  });

  it('wing.enabled 为空:LLM 部分整体跳过,机械校验照常', async () => {
    const l1 = await mkL1();
    await l1.appendNew([{ id: 'u1', content: '未打标', type: 'episodic', ...base, metadata: {} }]);
    let llmCalled = false;
    let tagCalled = false;
    const stats = await relabelPass(
      { ctx, cfg: { hall: { enabled: [] } } as unknown as MemoryConfig, backend: new InProcMemoryBackend(l1), logger: noopLogger },
      { wingLabeler: async () => { llmCalled = true; return null; }, tagger: async () => { tagCalled = true; return null; } },
    );
    expect(llmCalled).toBe(false);
    // 门控未松动:tags 段与 wing 段共用 hall.enabled 总闸,开关关了两段都零 LLM
    expect(tagCalled).toBe(false);
    expect(stats.wingLabeled).toBe(0);
    expect(stats.cogHallFixed).toBe(1); // 机械部分不受 wing.enabled 影响
    expect(l1.all()[0]?.metadata?.cogHall).toBe('events');
  });

  it('空库:零巡检、零 LLM', async () => {
    const l1 = await mkL1();
    let llmCalled = false;
    const stats = await relabelPass(
      { ctx, cfg, backend: new InProcMemoryBackend(l1), logger: noopLogger },
      { wingLabeler: async () => { llmCalled = true; return null; }, tagger: async () => null },
    );
    expect(stats.checked).toBe(0);
    expect(llmCalled).toBe(false);
  });

  it('机械段必须产出子进度(否则面板在写回期间全空白)', async () => {
    const l1 = await mkL1();
    await l1.appendNew([
      { id: 'p1', content: 'a', type: 'work_fact', ...base, metadata: {} },
      { id: 'p2', content: 'b', type: 'episodic', ...base, metadata: {} },
    ]);
    const seen: Array<{ label?: string; done: number; total: number }> = [];
    await relabelPass(
      { ctx, cfg, backend: new InProcMemoryBackend(l1), logger: noopLogger },
      { wingLabeler: async () => null, tagger: async () => null },
      { progress: (_text, done, total, label) => seen.push({ label, done, total }) },
    );
    // 机械巡检是第一个上报的段,且必须带 label(面板靠它区分机械段与 LLM 段)
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[0].label).toBe('机械巡检');
    expect(seen[0].total).toBe(2);
    expect(seen[0].done).toBe(2);
  });
});
