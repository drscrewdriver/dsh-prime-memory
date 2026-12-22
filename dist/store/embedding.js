/** 空实现:向量能力关闭/不可用时使用,一切调用安全返回。 */
export class NoopEmbeddingService {
    getDimensions() {
        return 0;
    }
    getProviderInfo() {
        return { provider: 'noop', model: 'disabled', dimensions: 0 };
    }
    isReady() {
        return false;
    }
    async embed() {
        return new Float32Array(0);
    }
    async embedBatch(texts) {
        return texts.map(() => new Float32Array(0));
    }
}
/** 计数信号量(嵌入调用并发受限;防批量抽取候选召回打爆上游)。 */
class Semaphore {
    limit;
    active = 0;
    waiters = [];
    constructor(limit) {
        this.limit = limit;
    }
    async acquire() {
        if (this.active < this.limit) {
            this.active++;
            return () => this.release();
        }
        return new Promise((resolve) => {
            this.waiters.push(() => {
                this.active++;
                resolve(() => this.release());
            });
        });
    }
    release() {
        this.active--;
        this.waiters.shift()?.();
    }
}
function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
}
/** 判定是否值得重试:网络层错误 / 5xx / 429;4xx 参数类错误立即失败。 */
function isRetryable(err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/HTTP 5\d\d|HTTP 429|fetch failed|terminated|ECONN|ETIMEDOUT|abort/i.test(msg))
        return true;
    return !/HTTP 4\d\d/.test(msg) && !/不匹配/.test(msg);
}
/** 服务商对单次 input 条数的 400(如 "batch size ... should not be larger than 10")。 */
function isBatchSizeError(err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!/HTTP 400/.test(msg))
        return false;
    return /batch\s*size|batch\s*limit|too many (?:inputs|items|texts|documents)|max(?:imum)?\s+(?:batch|inputs|items)|at most \d+\s+(?:inputs|items|texts)/i.test(msg);
}
const DEFAULT_REMOTE_BATCH_SIZE = 32;
/**
 * OpenAI 兼容远程 embedding:POST {baseUrl}/embeddings。
 * 向量在客户端做 L2 归一化(与余弦度量配套)。
 */
export class RemoteEmbeddingService {
    opts;
    sem;
    /** 当前已知的请求批上限:只在服务商拒绝 batch size 时向下收缩(并发调用只会收敛到更小值)。 */
    batchLimit;
    constructor(opts) {
        this.opts = { maxInputChars: 5000, timeoutMs: 10_000, maxRetries: 2, concurrency: 4, maxBatchSize: DEFAULT_REMOTE_BATCH_SIZE, ...opts };
        this.sem = new Semaphore(Math.max(1, this.opts.concurrency));
        this.batchLimit = Math.max(1, Math.floor(this.opts.maxBatchSize));
    }
    getDimensions() {
        return this.opts.dimensions;
    }
    getProviderInfo() {
        return { provider: 'remote', model: this.opts.model, dimensions: this.opts.dimensions };
    }
    isReady() {
        return true;
    }
    async embed(text, callOpts) {
        const [vec] = await this.embedBatch([text], callOpts);
        return vec;
    }
    async embedBatch(texts, callOpts) {
        if (texts.length === 0)
            return [];
        const release = await this.sem.acquire();
        try {
            const out = [];
            let offset = 0;
            while (offset < texts.length) {
                const size = Math.min(this.batchLimit, texts.length - offset);
                const part = texts.slice(offset, offset + size);
                try {
                    const rows = await this.callWithRetry(part, callOpts);
                    for (const row of rows)
                        out.push(row);
                    offset += size;
                }
                catch (err) {
                    // 只对「批太大」造成的 400 拆小;鉴权/模型/维度等其它 400 仍是立即失败。
                    // 减半后继续同一 offset,本次整套输入仍按原顺序返回。
                    if (part.length <= 1 || !isBatchSizeError(err))
                        throw err;
                    this.batchLimit = Math.max(1, Math.floor(part.length / 2));
                }
            }
            return out;
        }
        finally {
            release();
        }
    }
    async callWithRetry(texts, callOpts) {
        const maxRetries = Math.max(0, this.opts.maxRetries);
        let lastErr;
        for (let attempt = 0; attempt <= maxRetries; attempt++) {
            try {
                return await this.callOnce(texts, callOpts);
            }
            catch (err) {
                lastErr = err;
                if (attempt === maxRetries || !isRetryable(err))
                    break;
                // 指数退避带抖动:250ms → 500ms → …,±25% 抖动防同刻重试踩踏
                const base = 250 * 2 ** attempt;
                await sleep(Math.round(base * (0.75 + Math.random() * 0.5)));
            }
        }
        throw lastErr;
    }
    async callOnce(texts, callOpts) {
        const input = texts.map((t) => t.slice(0, this.opts.maxInputChars));
        const base = this.opts.baseUrl.replace(/\/+$/, '');
        // 内层钳制只缩短不放大:召回路径传短超时,给 FTS 降级留时间
        const timeoutMs = Math.min(this.opts.timeoutMs, callOpts?.timeoutMs ?? this.opts.timeoutMs);
        const headers = { 'content-type': 'application/json' };
        // 免 key 自托管不设鉴权头(空 Bearer 会被部分服务拒绝)
        if (this.opts.apiKey)
            headers.authorization = `Bearer ${this.opts.apiKey}`;
        const res = await fetch(`${base}/embeddings`, {
            method: 'POST',
            headers,
            // #62:inputType 空值不发送——保持存量请求体逐字不变(零漂移)
            body: JSON.stringify({
                model: this.opts.model,
                input,
                ...(this.opts.inputType ? { input_type: this.opts.inputType } : {}),
            }),
            signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) {
            const body = await res.text().catch(() => '');
            throw new Error(`embeddings HTTP ${res.status}: ${body.slice(0, 200)}`);
        }
        const json = (await res.json());
        const data = json.data ?? [];
        if (data.length !== texts.length) {
            throw new Error(`embeddings 返回数量不匹配:期望 ${texts.length},得到 ${data.length}`);
        }
        // 按 index 还原顺序(部分服务商不保序)
        const byIndex = new Map();
        for (const d of data)
            byIndex.set(d.index, d.embedding);
        return input.map((_, i) => {
            const raw = byIndex.get(i);
            if (!raw || raw.length !== this.opts.dimensions) {
                throw new Error(`embedding 维度不匹配:期望 ${this.opts.dimensions},得到 ${raw?.length ?? 0}`);
            }
            return sanitizeAndNormalize(raw);
        });
    }
}
/** 清洗 NaN/Inf 并 L2 归一化(零向量原样返回,写入侧会跳过)。 */
function sanitizeAndNormalize(vec) {
    const arr = Array.from(vec).map((v) => (Number.isFinite(v) ? v : 0));
    const magnitude = Math.sqrt(arr.reduce((sum, v) => sum + v * v, 0));
    if (magnitude < 1e-10)
        return new Float32Array(arr);
    return new Float32Array(arr.map((v) => v / magnitude));
}
/**
 * 嵌入调用降级助手(L0/L1 Store 共用):查询向量失败 → undefined(调用方降级 FTS);
 * 批量嵌入失败 → 全 undefined(跳过向量写入,由周期性 backfill 补齐)。
 * 同类失败只告警一次,避免刷屏。
 */
export class EmbedHelper {
    embed;
    logger;
    warned = false;
    // ── 慢调用断路器(背压):本地 embedding 卡顿/远端变慢时快速降级 FTS-only,
    //    不让每条写入都干等一次慢嵌入。熔断期间 query/batch 直接 undefined,
    //    冷却后半开探测一次;恢复即回常态。所有调用方本就有 undefined 降级路径。
    emaMs = null;
    failStreak = 0;
    openUntil = 0;
    openWarned = false;
    constructor(embed, logger) {
        this.embed = embed;
        this.logger = logger;
    }
    static SLOW_MS = 5_000;
    static COOLDOWN_MS = 60_000;
    static EMA_ALPHA = 0.3;
    observe(ms, ok) {
        if (ok) {
            this.failStreak = 0;
            this.emaMs = this.emaMs == null ? ms : Math.round(this.emaMs * (1 - EmbedHelper.EMA_ALPHA) + ms * EmbedHelper.EMA_ALPHA);
        }
        else {
            this.failStreak++;
        }
        const slow = ok && this.emaMs != null && this.emaMs > EmbedHelper.SLOW_MS;
        if ((!ok && this.failStreak >= 2) || slow) {
            this.openUntil = Date.now() + EmbedHelper.COOLDOWN_MS;
            if (!this.openWarned) {
                this.openWarned = true;
                this.logger?.warn(`[memory] 嵌入${slow ? `持续过慢(EMA ${this.emaMs}ms)` : '连续失败'},熔断 ${EmbedHelper.COOLDOWN_MS / 1000}s 降级 FTS-only(后台 backfill 会补向量)`);
            }
        }
    }
    get tripped() {
        if (Date.now() >= this.openUntil) {
            if (this.openWarned && this.openUntil !== 0) {
                this.openWarned = false; // 冷却结束,半开:放行一次探测,失败会再次熔断
                this.openUntil = 0;
            }
            return false;
        }
        return true;
    }
    /** 活切换嵌入源:换掉底层服务并复位一次性告警(新服务重新获得告警机会)。 */
    setService(svc) {
        this.embed = svc;
        this.warned = false;
        this.emaMs = null;
        this.failStreak = 0;
        this.openUntil = 0;
        this.openWarned = false;
    }
    vectorReady() {
        return this.embed.isReady();
    }
    /** 查询向量;失败或空向量返回 undefined(调用方降级 FTS)。
     *  timeoutMs 为内层钳制(仅缩短服务超时),召回路径使用。 */
    async query(text, timeoutMs) {
        if (this.tripped)
            return undefined; // 熔断中:FTS-only,不让召回干等慢嵌入
        const t0 = Date.now();
        try {
            const vec = await this.embed.embed(text, timeoutMs != null ? { timeoutMs } : undefined);
            this.observe(Date.now() - t0, true);
            return vec.length > 0 ? vec : undefined;
        }
        catch (err) {
            this.observe(Date.now() - t0, false);
            this.warn(`查询向量计算失败,降级 FTS: ${errMsg(err)}`);
            return undefined;
        }
    }
    /** 批量嵌入;服务未就绪或失败时返回全 undefined(不阻断元数据/FTS 写入)。 */
    async batch(texts) {
        if (!this.embed.isReady())
            return texts.map(() => undefined);
        if (this.tripped)
            return texts.map(() => undefined); // 熔断中:只写元数据/FTS
        const t0 = Date.now();
        try {
            const rows = await this.embed.embedBatch(texts);
            this.observe(Date.now() - t0, true);
            return rows;
        }
        catch (err) {
            this.observe(Date.now() - t0, false);
            this.warn(`批量嵌入失败,本批暂不写向量(后台 backfill 会补齐): ${errMsg(err)}`);
            return texts.map(() => undefined);
        }
    }
    warn(msg) {
        if (this.warned)
            return;
        this.warned = true;
        this.logger?.warn(`[memory] ${msg}`);
    }
}
function errMsg(err) {
    return err instanceof Error ? err.message : String(err);
}
