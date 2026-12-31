/**
 * 重建事实源抽象（issue #14-B）。
 *
 * ## 为什么需要这一层
 *
 * 重建原先硬编码 `MemoryDb.listL0All()`：写入侧（capture）自 T8.4 起已把 L0 正文停写、
 * 历史面交给官方会话服务，读侧却仍只认本地那张**冻结表**。这层把「事实源」抽成可替换的
 * provider，让本地 L0（旧冻结存量）与官方会话库（0.4 默认）共用同一条重建管线。
 *
 * ## 两个刻意的设计约束
 *
 * 1. **`estimate()` 必须同步**：`RebuildController.start()` 是同步 RPC，要在返回前就
 *    给出体量与"能不能重建"的判定。官方会话库做不到同步报数，故 `FactEstimate.known=false`
 *    表示"未知"，调用方据此**跳过**同步前置门（改在 prepare 阶段用实际结果判定）。
 * 2. **`chunks()` 而不是"先全量再分组"**：`listL0All()` 在 3 万条量级上峰值约 88MB 且
 *    整个重建期常驻。按会话产出块，峰值降到单会话量级。`groupL0Sessions` 仍保留为
 *    纯函数（测试与本地实现的组装点），但生产路径按会话流式拉取。
 *
 * ## 不丢优先
 *
 * `snapshotIds()` 给 `planPreserve` 判 `post-watermark` 用。官方消息 id 统一为
 * `session:<sid>:<seq>`；旧域 id 不会命中集合，由 planPreserve 保守判为保留。
 */
import type { ConversationMessage, MemoryLogger } from '../types.js';
import { extractSessionRows, type OfficialSessionRow } from '../official/session.js';
import type { MemoryDb } from '../store/sqlite.js';

/** 重建分块：一个会话的全部消息（按时间升序）。 */
export interface RebuildChunk {
  sessionId: string;
  messages: ConversationMessage[];
}

/** 事实源侧的一条消息（与 `L0MessageRecord` 结构兼容，但不带 recordedAt/turn/step）。 */
export interface FactMessage {
  id: string;
  sessionId: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
}

/** 体量预估。`known=false` = 事实源无法同步报数（官方会话库），字段值不可作为判定依据。 */
export interface FactEstimate {
  sessions: number;
  messages: number;
  chars: number;
  known: boolean;
}

/** 事实源覆盖范围（面板"重建只覆盖到 X"的依据）。 */
export interface FactCoverage {
  /** 覆盖到的时刻（ISO）；null = 未知/无正文。 */
  untilIso: string | null;
  sessions: number;
}

export interface FactSourceProvider {
  readonly kind: 'l0-local' | 'official';
  /** 同步体量预估；`known=false` 时调用方不得据此做拒绝判定。 */
  estimate(): FactEstimate;
  /**
   * 异步精确预估 + 内部预取（这里一次性枚举会话，`chunks()` 复用缓存）。
   *
   * 与 `estimate()` 的分工：后者是同步门（`start()` 返回前就要有结论），
   * 前者是 prepare 阶段的真实体量（能发请求、能报准确会话数）。
   */
  prepare(): Promise<FactEstimate>;
  /** 消息级流（诊断/测试用；生产走 chunks）。 */
  snapshot(): AsyncIterable<FactMessage>;
  /** 会话级流 —— 生产路径：单会话内存，不驻留全量正文。 */
  chunks(): AsyncIterable<RebuildChunk>;
  /**
   * 本次事实源的**消息 id 集**，供 `post-watermark` 判据。
   * 空集 = "判不出来" ⇒ 所有有来源的记录都会被保守判为不可重蒸并保留。
   */
  snapshotIds(): Promise<ReadonlySet<string>>;
  coverage(): FactCoverage;
}

/** L0 记录 → 事实消息（角色/内容过滤与 `groupL0Sessions` 同口径）。 */
function factMessageOf(rec: {
  id?: unknown;
  sessionId?: unknown;
  role?: unknown;
  content?: unknown;
  timestamp?: unknown;
}): FactMessage | undefined {
  const id = typeof rec.id === 'string' ? rec.id : '';
  if (id === '') return undefined;
  const role = rec.role === 'user' || rec.role === 'assistant' ? rec.role : undefined;
  if (role === undefined) return undefined;
  const content = typeof rec.content === 'string' ? rec.content : '';
  if (content.trim() === '') return undefined;
  return {
    id,
    sessionId: typeof rec.sessionId === 'string' && rec.sessionId !== '' ? rec.sessionId : 'default',
    role,
    content,
    timestamp: typeof rec.timestamp === 'number' && Number.isFinite(rec.timestamp) ? rec.timestamp : 0,
  };
}

/**
 * 把一批事实消息按会话分组（纯函数）。
 *
 * 保留这个签名是因为它有两个真实用途：① 本地实现按"一次全量"路径时可复用；
 * ② 测试要能直接断言分组与排序语义而不必起 provider。生产路径用 `chunks()` 流式，
 * 不经过这里 —— 否则又把全量正文攒回内存了。
 *
 * **仍然做归一 + 过滤**（与迁移前同口径）：入参允许是原始 L0 行，非法行（id 空、
 * role 非 user/assistant、正文空）一律丢弃。过滤不能只留在 provider 里，
 * 否则任何直接调本函数的调用方（含测试夹具）都得自己重复一遍。
 */
export function groupL0Sessions(
  // 入参保持宽松：原始 L0 行（多带 recordedAt/turn/step）与 FactMessage 都能喂。
  records: Iterable<FactMessage | Readonly<Record<string, unknown>>>,
): RebuildChunk[] {
  const bySession = new Map<string, ConversationMessage[]>();
  for (const raw of records) {
    const msg = factMessageOf(raw as Parameters<typeof factMessageOf>[0]);
    if (msg === undefined) continue;
    const arr = bySession.get(msg.sessionId) ?? [];
    arr.push({ id: msg.id, role: msg.role, content: msg.content, timestamp: msg.timestamp });
    bySession.set(msg.sessionId, arr);
  }
  const chunks: RebuildChunk[] = [];
  for (const [sessionId, messages] of bySession) {
    messages.sort((a, b) => a.timestamp - b.timestamp);
    chunks.push({ sessionId, messages });
  }
  // 会话按首条消息时间升序:情境链按时间顺序衔接(与原始发生顺序一致)
  chunks.sort((a, b) => a.messages[0].timestamp - b.messages[0].timestamp);
  return chunks;
}

/** 本地 L0 事实源（默认）：已停写的冻结存量，读面走会话点查避免全量驻留。 */
export class LocalL0FactSource implements FactSourceProvider {
  readonly kind = 'l0-local' as const;

  constructor(
    private readonly db: MemoryDb,
    private readonly logger: MemoryLogger,
  ) {}

  estimate(): FactEstimate {
    const est = this.db.l0RebuildEstimate();
    return { ...est, known: true };
  }

  async prepare(): Promise<FactEstimate> {
    return this.estimate();
  }

  coverage(): FactCoverage {
    const wm = this.db.rebuildWatermark();
    return { untilIso: wm.l0Iso, sessions: wm.l0SessionCount };
  }

  async snapshotIds(): Promise<ReadonlySet<string>> {
    // 只读 record_id 列，不碰正文 —— 这是"不发 88MB 也要能判 post-watermark"的关键。
    return this.db.l0MessageIds();
  }

  async *snapshot(): AsyncIterable<FactMessage> {
    for (const sessionId of this.db.l0SessionIds()) {
      for (const rec of this.db.l0MessagesBySession(sessionId)) {
        const msg = factMessageOf({ ...rec, id: rec.id });
        if (msg !== undefined) yield msg;
      }
    }
  }

  async *chunks(): AsyncIterable<RebuildChunk> {
    const sessions = this.db.l0SessionIds();
    this.logger.debug?.(`[memory] 重建事实源：本地 L0，${sessions.length} 个会话（按会话流式读）`);
    for (const sessionId of sessions) {
      const messages: ConversationMessage[] = [];
      for (const rec of this.db.l0MessagesBySession(sessionId)) {
        const msg = factMessageOf({ ...rec, id: rec.id });
        if (msg !== undefined) messages.push({ id: msg.id, role: msg.role, content: msg.content, timestamp: msg.timestamp });
      }
      if (messages.length > 0) yield { sessionId, messages };
    }
  }
}

/**
 * 官方会话事实源（0.4 默认）：sessionQuery.listSessions() 枚举 → readSession() 逐会话流式读。
 *
 * - 消息 ID 统一为 `session:<sid>:<seq>`；snapshotIds() 只返回同域 id，未知旧域 id
 *   不会命中 → planPreserve 走「来源不在快照」保守保留分支。
 * - 会话按 createdAt 升序，上下文链与原始发生顺序一致；单会话内存，不驻留全量正文。
 * - 每条文本在 extractSessionRows 出口已脱敏。
 */
export class OfficialFactSource implements FactSourceProvider {
  readonly kind = 'official' as const;
  private sessionsCache: Array<{ id: string; createdAt: number }> | null = null;

  constructor(
    private readonly client: OfficialFactClient,
    private readonly logger: MemoryLogger,
  ) {}

  estimate(): FactEstimate {
    // 同步拿不到（要发请求）。known=false 让调用方跳过同步前置门，真判定落在 prepare。
    return { sessions: 0, messages: 0, chars: 0, known: false };
  }

  async prepare(): Promise<FactEstimate> {
    this.sessionsCache = await this.listSummaries();
    return { sessions: this.sessionsCache.length, messages: 0, chars: 0, known: true };
  }

  coverage(): FactCoverage {
    return { untilIso: null, sessions: this.sessionsCache?.length ?? 0 };
  }

  /** 只返回本次官方快照的消息 id；旧域 id 不在集合内，由 planPreserve 保守保留。 */
  async snapshotIds(): Promise<ReadonlySet<string>> {
    const ids = new Set<string>();
    for (const s of await this.sessions()) {
      for (const row of await this.rowsOf(s.id)) ids.add(factId(s.id, row.seq));
    }
    return ids;
  }

  private async sessions(): Promise<Array<{ id: string; createdAt: number }>> {
    if (this.sessionsCache !== null) return this.sessionsCache;
    this.sessionsCache = await this.listSummaries();
    return this.sessionsCache;
  }

  private async listSummaries(): Promise<Array<{ id: string; createdAt: number }>> {
    const client = this.client;
    let rows: Array<{ id: string; createdAt: number }> = [];
    if (typeof client.listSessionSummaries === 'function') {
      rows = await client.listSessionSummaries();
    } else if (typeof client.listSessions === 'function') {
      const raw = await client.listSessions();
      if (!Array.isArray(raw)) return [];
      for (const item of raw) {
        if (typeof item !== 'object' || item === null) continue;
        const rec = item as { header?: { id?: unknown; createdAt?: unknown }; id?: unknown; createdAt?: unknown };
        const id = typeof rec.header?.id === 'string' ? rec.header.id : typeof rec.id === 'string' ? rec.id : '';
        if (id === '') continue;
        const created = typeof rec.header?.createdAt === 'number' ? rec.header.createdAt : typeof rec.createdAt === 'number' ? rec.createdAt : 0;
        rows.push({ id, createdAt: Number.isFinite(created) ? created : 0 });
      }
    } else {
      throw new Error('官方 sessionQuery.listSessions 不可用');
    }
    return rows.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  }

  private async rowsOf(sessionId: string): Promise<OfficialSessionRow[]> {
    const client = this.client;
    if (typeof client.readSession !== 'function') {
      throw new Error('官方 sessionQuery.readSession 不可用');
    }
    const raw = await client.readSession(sessionId);
    return Array.isArray(raw) ? (raw as OfficialSessionRow[]) : extractSessionRows(raw);
  }

  async *snapshot(): AsyncIterable<FactMessage> {
    for (const s of await this.sessions()) {
      for (const row of await this.rowsOf(s.id)) {
        if (row.text.trim() === '') continue;
        const role = row.role === 'user' || row.role === 'assistant' ? row.role : undefined;
        if (role === undefined) continue;
        yield { id: factId(s.id, row.seq), sessionId: s.id, role, content: row.text, timestamp: row.time };
      }
    }
  }

  async *chunks(): AsyncIterable<RebuildChunk> {
    const sessions = await this.sessions();
    this.logger.info(`[memory] 重建事实源：官方会话库，${sessions.length} 个会话（逐会话按需读取）`);
    for (const s of sessions) {
      const rows = await this.rowsOf(s.id);
      const messages: ConversationMessage[] = [];
      for (const row of rows) {
        if (row.text.trim() === '') continue;
        const role = row.role === 'user' || row.role === 'assistant' ? row.role : undefined;
        if (role === undefined) continue;
        const msg: ConversationMessage = {
          id: factId(s.id, row.seq),
          role,
          content: row.text,
          timestamp: row.time,
        };
        if (Number.isFinite(row.turn) && row.turn > 0) {
          msg.anchor = { sessionId: s.id, turn: row.turn };
          if (Number.isFinite(row.step) && row.step > 0) msg.anchor.step = row.step;
        }
        messages.push(msg);
      }
      messages.sort((a, b) => a.timestamp - b.timestamp);
      if (messages.length > 0) yield { sessionId: s.id, messages };
    }
  }
}

/** 官方会话事实源可接受的读面（网关或裸 sessionQuery 形状）。 */
export interface OfficialFactClient {
  listSessions?(): Promise<unknown>;
  readSession?(sessionId: string): Promise<unknown>;
  listSessionSummaries?(): Promise<Array<{ id: string; createdAt: number }>>;
}

function factId(sessionId: string, seq: number): string {
  return `session:${sessionId}:${seq}`;
}

