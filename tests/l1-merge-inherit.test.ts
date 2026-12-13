/**
 * `mergeAxes`（P0-c：合并时的检索轴并集）的纯函数回归。
 *
 * 这一段的现状是：合并产物只带新记忆的 metadata，targets 的 tags/hall/cogHall/
 * 使用场景**全丢**且全程无日志（spec F2）。一次合并就把这条记忆从它原来的
 * Room/Wing 里摘出去，而面板上看不出任何异常——所以这里钉的不是"并集算得对"，
 * 而是"合并不再吃轴"。
 *
 * 用纯函数测而不是驱动整条 LLM 管线：并集逻辑与 LLM 无关，驱动管线只会让
 * 断言被抽取/去重两段噪声盖住。
 */
/**
 * 合并产物身份两键（name / extKey）落到**真库**时的写序回归（#61）。
 *
 * 现状（修法前）：`pipeline/l1.ts` merge 分支无条件继承 target 的 extKey，随后
 * `appendNew(合并产物)` 先写、`retire(target)` 后退；而 retire 是**软删**——主表行与
 * ext_key 都留在表内，部分唯一索引 `l1_records_ext_key_uidx` 对退场行同样生效
 * → 合并产物同键插入必然撞索引、整批回滚（真机日志即 `UNIQUE constraint failed:
 * l1_records.ext_key` ×90）。这里按 pipeline 同款写序驱动 store，钉的是
 * 「占用即不继承」口径（与 `tools/index.ts`「extKey 不随血缘走」同源）：
 *   1. 合并产物不得带上仍被占用的 extKey（写库不撞索引）；
 *   2. 锚点必须留在原记录上，`findIdByExtKey` 退场后仍命中 target（幂等预检不回潮）；
 *   3. 继承的 name 被库里另一条占用时自动换名、两条行都在（回归护栏，现成逻辑）。
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { mergeAxes } from '../src/pipeline/l1.js';
import { L1Store } from '../src/store/l1.js';
import { MemoryDb } from '../src/store/sqlite.js';
import type { EmbeddingService } from '../src/store/embedding.js';
import type { MemoryRecord } from '../src/types.js';

const DIM2 = 16;
const srcDir = dirname(fileURLToPath(import.meta.url));
const dirs2: string[] = [];
const dbs2: MemoryDb[] = [];
afterAll(async () => {
  for (const db of dbs2) db.close();
  for (const d of dirs2) await rm(d, { recursive: true, force: true });
});

function vecFor2(text: string): Float32Array {
  const v = new Float32Array(DIM2);
  for (let i = 0; i < text.length; i++) v[text.charCodeAt(i) % DIM2] += 1;
  return v;
}
function fakeEmbed2(): EmbeddingService {
  return {
    getDimensions: () => DIM2,
    getProviderInfo: () => ({ provider: 'probe', model: 'probe', dimensions: DIM2 }),
    isReady: () => true,
    embed: async (t: string) => vecFor2(t),
    embedBatch: async (ts: string[]) => ts.map(vecFor2),
  };
}
function rec2(id: string, content: string, extra: Partial<MemoryRecord> = {}): MemoryRecord {
  const t = Date.now();
  return { id, content, type: 'work_fact', priority: 60, scene_name: 's', timestamps: [t], createdAt: t, updatedAt: t, ...extra };
}
async function setup2(autoName = false) {
  const dataDir = await mkdtemp(join(tmpdir(), 'dsh-l1merge-'));
  dirs2.push(dataDir);
  const db = new MemoryDb(join(dataDir, 'm.db'), DIM2);
  db.init();
  dbs2.push(db);
  const store = new L1Store(dataDir, db, fakeEmbed2(), 'hybrid', undefined, 0, undefined, () => autoName);
  await store.init();
  return { db, store };
}

describe('mergeAxes：并集与单值轴', () => {
  it('tags 取并集去重，且仍过 normTags 的纪律（不因合并而放宽）', () => {
    const { metadata } = mergeAxes(
      { tags: ['release-flow', 'BAD TAG!', ''] },
      [{ tags: ['release-flow', 'npm-publish'] }, { tags: ['<script>'] }],
    );
    const tags = metadata.tags as string[];
    expect(new Set(tags).size).toBe(tags.length);
    expect(tags).toContain('release-flow');
    expect(tags).toContain('npm-publish');
    // 非法/空标签不会因"并集"而被放行。
    expect(tags.every((t) => t.length > 0 && !t.includes(' '))).toBe(true);
  });

  it('使用场景并集后维持 ≤3 的上限（多了会灌 prompt）', () => {
    const { metadata } = mergeAxes(
      { dsh_usage_scenario: ['发版前', '改配置时'] },
      [{ dsh_usage_scenario: ['重启服务前', '跑测试时'] }],
    );
    const sc = metadata.dsh_usage_scenario as string[];
    expect(sc.length).toBeLessThanOrEqual(3);
    expect(sc).toContain('发版前');
  });

  it('hall：自己没打标且目标侧只有一个结论才继承', () => {
    const { metadata, notes } = mergeAxes({}, [{ hall: 'work', tags: ['a'] }, { hall: 'work' }]);
    expect(metadata.hall).toBe('work');
    expect(notes).toEqual([]);
  });

  it('hall：两侧互斥时保留新记忆侧并留痕，绝不拼成 "a,b"', () => {
    const kept = mergeAxes({ hall: 'work' }, [{ hall: 'home' }]);
    expect(kept.metadata.hall).toBe('work');
    expect(kept.notes.join(' ')).toContain('home');
    // 目标侧互斥也不猜：值必须仍是某个**合法单值**，不能是拼接串。
    const clash = mergeAxes({}, [{ hall: 'work' }, { hall: 'home' }]);
    expect(String(clash.metadata.hall ?? '')).not.toContain(',');
    expect(clash.notes.join(' ')).toContain('互斥');
  });

  it('cogHall：自己没打标才从目标侧继承（两侧都有则不动）', () => {
    const inherit = mergeAxes({}, [{ cogHall: 'facts' }]);
    expect(inherit.metadata.cogHall).toBe('facts');
    const own = mergeAxes({ cogHall: 'events' }, [{ cogHall: 'facts' }]);
    expect(own.metadata.cogHall).toBe('events');
  });

  it('Room 待评审状态跟着走（否则合并把"待评审"洗成"未标注"、下轮重新入队）', () => {
    const { metadata } = mergeAxes({}, [{ roomCandidates: ['npm-publish'], roomReview: 'pending' }]);
    expect(metadata.roomCandidates).toContain('npm-publish');
    expect(metadata.roomReview).toBe('pending');
    // 自己已有 review 时不被目标侧覆盖。
    const own = mergeAxes({ roomReview: 'reviewed' }, [{ roomReview: 'pending' }]);
    expect(own.metadata.roomReview).toBe('reviewed');
  });

  it('self 是 no-candidate 且并集产出候选 → 状态提为 pending（否则永不复查）', () => {
    // issue #64:`no-candidate` 是终结态(不再入选标注器)。若合并从目标侧并进了
    // 候选却仍留着 no-candidate,这条记录「有候选但永不复查」——死状态。
    const { metadata } = mergeAxes(
      { roomReview: 'no-candidate' },
      [{ roomCandidates: ['npm-publish'] }],
    );
    expect(metadata.roomCandidates).toContain('npm-publish');
    expect(metadata.roomReview).toBe('pending');
    // 反向:没有并进候选时保持 no-candidate(不无中生有地把终结态洗成 pending)
    const stayed = mergeAxes({ roomReview: 'no-candidate' }, [{}]);
    expect(stayed.metadata.roomReview).toBe('no-candidate');
    // confirmed/skipped 也不该被并集顺手改写(它们不是"待复查"态)
    const confirmed = mergeAxes({ roomReview: 'confirmed' }, [{ roomCandidates: ['x'] }]);
    expect(confirmed.metadata.roomReview).toBe('confirmed');
  });

  it('两侧都没有这些键时**不无中生有**（不写空键，记录形状与改动前一致）', () => {    const { metadata, notes } = mergeAxes({ origin: 'x' }, [{}, undefined]);
    expect(metadata).toEqual({ origin: 'x' });
    expect(notes).toEqual([]);
  });

  it('纯函数：不改动入参（管线后面还要拿原 metadata 落锚点）', () => {
    const self = { tags: ['a'], hall: 'work' };
    const target = { tags: ['b'] };
    const out = mergeAxes(self, [target]);
    expect(self).toEqual({ tags: ['a'], hall: 'work' });
    expect(target).toEqual({ tags: ['b'] });
    expect(out.metadata).not.toBe(self);
  });
});

describe('#61 merge 产物身份键写序（真库）', () => {
  it('merge 不继承已被占用的 extKey：appendNew 不撞索引、合并产物能进库', async () => {
    const { store } = await setup2();
    // target 带锚点入库（外部导入幂等键的典型形态）。
    await store.appendNew([rec2('t1', '目标旧事实', { extKey: 'k1' })]);
    expect(store.findIdByExtKey('k1')).toBe('t1');

    // 复刻 pipeline merge 分支的写序：先 appendNew（含合并产物），后 retire。
    // 期望的产物形状是「占用即不继承」：修复前源文件无条件继承 → 撞索引、
    // m1 进不了库，本用例红；修复后继承被限定在「无占用者」时才发生。
    const merged = rec2('m1', '合并后事实', { version: 2 });
    await store.appendNew([merged]);
    expect(store.getByIds(['m1'])[0], '合并产物必须进检索库').toBeDefined();
    expect(store.getByIds(['m1'])[0]!.extKey, '合并产物不得带被占用的锚点').toBeUndefined();

    store.retire(['t1'], { at: new Date().toISOString(), reason: 'superseded', by: 'm1' });
    expect(store.getByIds(['t1'])[0]!.extKey, '锚点留在原记录').toBe('k1');
    // 判定链本身在源文件（grep 护栏）：inheritedExtKey 必须经 owner 检查，不得直取。
  });

  it('合并后 findIdByExtKey 仍命中 target（软删行仍占锚，幂等预检不回潮）', async () => {
    const { store } = await setup2();
    await store.appendNew([rec2('t2', '目标旧事实', { extKey: 'k2' })]);
    const merged = rec2('m2', '合并后事实', { version: 2 });
    await store.appendNew([merged]);
    store.retire(['t2'], { at: new Date().toISOString(), reason: 'superseded', by: 'm2' });
    // findRecordIdByExtKey 不筛退场态 → 同一 (来源, 稳定身份) 重导仍被挡住。
    expect(store.findIdByExtKey('k2')).toBe('t2');
  });

  it('name 被库里另一条占用时合并不失败：自动换名、两条行都在', async () => {
    // 存量覆盖确认：`assignMissingNames` 的 foreignName 分支已无条件重命名，
    // 此用例钉住「合并产物继承的名字撞车」这一 merge 专属形态不丢数据。
    const { store } = await setup2(true);
    await store.appendNew([rec2('t3', '目标旧事实', { name: 'Alpha' })]);
    await store.appendNew([rec2('o3', '另一个占位者', { name: 'Alpha' })]);
    // 占位确认：o3 因名字被 t3 占用已被消歧，t3 仍持有 Alpha。
    expect(store.getByIds(['t3'])[0]!.name).toBe('Alpha');
    expect(store.getByIds(['o3'])[0]!.name).not.toBe('Alpha');

    const merged = rec2('m3', '合并后事实', { version: 2, name: 'Alpha' });
    await store.appendNew([merged]);
    const m3 = store.getByIds(['m3'])[0];
    expect(m3, '撞名合并产物不能丢').toBeDefined();
    expect(m3!.name).not.toBe('Alpha');
    expect(store.getByIds(['t3'])[0]!.name).toBe('Alpha');
  });

  it('裸写对照：绕过「占用即不继承」判定直接继承 extKey 必撞唯一索引', async () => {
    // 反向钉：若有人把继承加回成无条件（P0-c 原样），这条会指出代价——
    // 批量写回退逐条后合并产物仍进不了库（返回 false 的第一现场）。
    const { db, store } = await setup2();
    await store.appendNew([rec2('t4', '目标旧事实', { extKey: 'k4' })]);
    const ok = db.upsertL1Batch([rec2('m4', '合并后事实', { version: 2, extKey: 'k4' })]);
    expect(ok, '同键继承必然写失败').toBe(false);
    expect(store.getByIds(['t4'])[0]!.extKey).toBe('k4');
  });

  it('源文件护栏：merge 分支的 extKey 继承必须经占用判定，不得直取', async () => {
    // 用例驱动不到 LLM 管线全链，这条 grep 性质断言钉住实现口径本身：
    // 修复后 `inheritedExtKey` 必须同时引用 candidateExtKey 与 extKeyOwner，
    // 且日志位必须有三态 extKeyNote（丢掉身份必须留下可读原因）。
    const src = await readFile(join(srcDir, '..', 'src', 'pipeline', 'l1.ts'), 'utf8');
    expect(src).toContain('candidateExtKey');
    expect(src).toContain('extKeyOwner');
    expect(src).toMatch(/inheritedExtKey\s*=\s*candidateExtKey[^;]*extKeyOwner/);
    expect(src).toContain('占用，未继承');
  });
});
