import { extractSessionRows } from '../official/session.js';
/** L0 记录 → 事实消息（角色/内容过滤与 `groupL0Sessions` 同口径）。 */
function factMessageOf(rec) {
    const id = typeof rec.id === 'string' ? rec.id : '';
    if (id === '')
        return undefined;
    const role = rec.role === 'user' || rec.role === 'assistant' ? rec.role : undefined;
    if (role === undefined)
        return undefined;
    const content = typeof rec.content === 'string' ? rec.content : '';
    if (content.trim() === '')
        return undefined;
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
records) {
    const bySession = new Map();
    for (const raw of records) {
        const msg = factMessageOf(raw);
        if (msg === undefined)
            continue;
        const arr = bySession.get(msg.sessionId) ?? [];
        arr.push({ id: msg.id, role: msg.role, content: msg.content, timestamp: msg.timestamp });
        bySession.set(msg.sessionId, arr);
    }
    const chunks = [];
    for (const [sessionId, messages] of bySession) {
        messages.sort((a, b) => a.timestamp - b.timestamp);
        chunks.push({ sessionId, messages });
    }
    // 会话按首条消息时间升序:情境链按时间顺序衔接(与原始发生顺序一致)
    chunks.sort((a, b) => a.messages[0].timestamp - b.messages[0].timestamp);
    return chunks;
}
/** 本地 L0 事实源（默认）：已停写的冻结存量，读面走会话点查避免全量驻留。 */
export class LocalL0FactSource {
    db;
    logger;
    kind = 'l0-local';
    constructor(db, logger) {
        this.db = db;
        this.logger = logger;
    }
    estimate() {
        const est = this.db.l0RebuildEstimate();
        return { ...est, known: true };
    }
    async prepare() {
        return this.estimate();
    }
    coverage() {
        const wm = this.db.rebuildWatermark();
        return { untilIso: wm.l0Iso, sessions: wm.l0SessionCount };
    }
    async snapshotIds() {
        // 只读 record_id 列，不碰正文 —— 这是"不发 88MB 也要能判 post-watermark"的关键。
        return this.db.l0MessageIds();
    }
    async *snapshot() {
        for (const sessionId of this.db.l0SessionIds()) {
            for (const rec of this.db.l0MessagesBySession(sessionId)) {
                const msg = factMessageOf({ ...rec, id: rec.id });
                if (msg !== undefined)
                    yield msg;
            }
        }
    }
    async *chunks() {
        const sessions = this.db.l0SessionIds();
        this.logger.debug?.(`[memory] 重建事实源：本地 L0，${sessions.length} 个会话（按会话流式读）`);
        for (const sessionId of sessions) {
            const messages = [];
            for (const rec of this.db.l0MessagesBySession(sessionId)) {
                const msg = factMessageOf({ ...rec, id: rec.id });
                if (msg !== undefined)
                    messages.push({ id: msg.id, role: msg.role, content: msg.content, timestamp: msg.timestamp });
            }
            if (messages.length > 0)
                yield { sessionId, messages };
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
export class OfficialFactSource {
    client;
    logger;
    kind = 'official';
    sessionsCache = null;
    constructor(client, logger) {
        this.client = client;
        this.logger = logger;
    }
    estimate() {
        // 同步拿不到（要发请求）。known=false 让调用方跳过同步前置门，真判定落在 prepare。
        return { sessions: 0, messages: 0, chars: 0, known: false };
    }
    async prepare() {
        this.sessionsCache = await this.listSummaries();
        return { sessions: this.sessionsCache.length, messages: 0, chars: 0, known: true };
    }
    coverage() {
        return { untilIso: null, sessions: this.sessionsCache?.length ?? 0 };
    }
    /** 只返回本次官方快照的消息 id；旧域 id 不在集合内，由 planPreserve 保守保留。 */
    async snapshotIds() {
        const ids = new Set();
        for (const s of await this.sessions()) {
            for (const row of await this.rowsOf(s.id))
                ids.add(factId(s.id, row.seq));
        }
        return ids;
    }
    async sessions() {
        if (this.sessionsCache !== null)
            return this.sessionsCache;
        this.sessionsCache = await this.listSummaries();
        return this.sessionsCache;
    }
    async listSummaries() {
        const client = this.client;
        let rows = [];
        if (typeof client.listSessionSummaries === 'function') {
            rows = await client.listSessionSummaries();
        }
        else if (typeof client.listSessions === 'function') {
            const raw = await client.listSessions();
            if (!Array.isArray(raw))
                return [];
            for (const item of raw) {
                if (typeof item !== 'object' || item === null)
                    continue;
                const rec = item;
                const id = typeof rec.header?.id === 'string' ? rec.header.id : typeof rec.id === 'string' ? rec.id : '';
                if (id === '')
                    continue;
                const created = typeof rec.header?.createdAt === 'number' ? rec.header.createdAt : typeof rec.createdAt === 'number' ? rec.createdAt : 0;
                rows.push({ id, createdAt: Number.isFinite(created) ? created : 0 });
            }
        }
        else {
            throw new Error('官方 sessionQuery.listSessions 不可用');
        }
        return rows.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
    }
    async rowsOf(sessionId) {
        const client = this.client;
        if (typeof client.readSession !== 'function') {
            throw new Error('官方 sessionQuery.readSession 不可用');
        }
        const raw = await client.readSession(sessionId);
        return Array.isArray(raw) ? raw : extractSessionRows(raw);
    }
    async *snapshot() {
        for (const s of await this.sessions()) {
            for (const row of await this.rowsOf(s.id)) {
                if (row.text.trim() === '')
                    continue;
                const role = row.role === 'user' || row.role === 'assistant' ? row.role : undefined;
                if (role === undefined)
                    continue;
                yield { id: factId(s.id, row.seq), sessionId: s.id, role, content: row.text, timestamp: row.time };
            }
        }
    }
    async *chunks() {
        const sessions = await this.sessions();
        this.logger.info(`[memory] 重建事实源：官方会话库，${sessions.length} 个会话（逐会话按需读取）`);
        for (const s of sessions) {
            const rows = await this.rowsOf(s.id);
            const messages = [];
            for (const row of rows) {
                if (row.text.trim() === '')
                    continue;
                const role = row.role === 'user' || row.role === 'assistant' ? row.role : undefined;
                if (role === undefined)
                    continue;
                const msg = {
                    id: factId(s.id, row.seq),
                    role,
                    content: row.text,
                    timestamp: row.time,
                };
                if (Number.isFinite(row.turn) && row.turn > 0) {
                    msg.anchor = { sessionId: s.id, turn: row.turn };
                    if (Number.isFinite(row.step) && row.step > 0)
                        msg.anchor.step = row.step;
                }
                messages.push(msg);
            }
            messages.sort((a, b) => a.timestamp - b.timestamp);
            if (messages.length > 0)
                yield { sessionId: s.id, messages };
        }
    }
}
function factId(sessionId, seq) {
    return `session:${sessionId}:${seq}`;
}
