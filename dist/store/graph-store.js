/**
 * 图谱存储层(graph_nodes / graph_edges / graph_projection_jobs 三张域表 +
 * graph_job_records / graph_projected_records 两张 job 索引表)。
 *
 * 仿 CostLedger 的边界:与检索引擎零关系,唯一耦合是共享同一个 node:sqlite
 * 连接;但降级姿态强于 CostLedger 先例——GraphStore.init 独立 try/catch,初始化
 * 失败只让图谱域 no-op(检索返空/入队返 0/claim 返 null),绝不传染整库降级
 * (图谱是纯投影,不值得为此停捕获/蒸馏)。
 *
 * job 队列语义:
 * - 去重下推 SQL:in-flight 去重查 graph_job_records(PK record_id),已完成去重
 *   查 graph_projected_records——都是索引点查,不做全 job 扫描;
 * - 优先级不倒挂:新蒸馏=10000 > 存量补投影=100;claim 按 priority DESC 取;
 * - claim 只认当前 projectorVersion;attempts 在 claim 时 +1,≥3 的 job 不再被
 *   claim(fail 时转 dead 收尾);
 * - LLM 永不进事务:claim(置 running)与 complete(读 scope → 纯函数 apply →
 *   写回)是两个独立事务缝,complete 用 BEGIN IMMEDIATE 全程持写锁;
 * - 来源全缺失的 job 判 dead-不可重试,不向调用方抛错。
 */
import { randomBytes } from 'node:crypto';
import { applyGraphProjection } from '../graph/apply.js';
import { buildRelationTokenAdjacency, expandHitRecordIds, searchGraphConcepts, searchGraphNodes, warmNodeTokens } from '../graph/search.js';
import { sweepStockGraph } from '../graph/sweep.js';
import { buildFullView, buildGraphPreview } from '../graph/preview.js';
import { isWingId } from '../metadata-validators.js';
import { buildRecordLinks } from '../graph/record-links.js';
import { selectExplorerNodes } from '../graph/select.js';
import { GRAPH_JOB_BACKOFF_BASE_MS, GRAPH_JOB_BATCH, GRAPH_JOB_MAX_ATTEMPTS, GRAPH_JOB_TRANSIENT_MAX_ATTEMPTS, GRAPH_PRIORITY_BACKFILL, GRAPH_PRIORITY_NEW, GRAPH_PROJECTOR_VERSION, GRAPH_VEC_SEED_CAP, } from '../graph/types.js';
import { normPersistence, WING_CATALOG, WING_FALLBACK } from '../types.js';
import { classifyValidity, isExitedState, validToSourceOf } from './validity.js';
import { readSupersedeMarker } from './supersede.js';
import { isZeroVector, vecToBuffer } from './vec-utils.js';
const TAG = '[memory][graph]';
/** 坏 JSON 容忍解析:图谱表列损坏只损失该行派生信息,不抛。 */
function parseJsonSafe(raw, fallback) {
    if (!raw)
        return fallback;
    try {
        return JSON.parse(raw);
    }
    catch {
        return fallback;
    }
}
/** L1 行(MemoryDb 同款列)→ MemoryRecord;timestamp_str 逗号连接 ISO 契约与主库一致。 */
function rowToRecord(r) {
    const family = r.family;
    return {
        id: String(r.record_id),
        content: String(r.content),
        type: String(r.type ?? ''),
        priority: Number(r.priority ?? 50),
        scene_name: String(r.scene_name ?? ''),
        timestamps: String(r.timestamp_str ?? '')
            .split(',')
            .map((t) => Date.parse(t))
            .filter((t) => !Number.isNaN(t)),
        createdAt: Date.parse(String(r.created_time ?? '')) || 0,
        updatedAt: Date.parse(String(r.updated_time ?? '')) || 0,
        version: Number(r.version ?? 0),
        metadata: parseJsonSafe(r.metadata_json, {}),
        family: family === 'work' || family === 'chat' ? family : undefined,
        // 时间增强列(与主库同源):图谱时间锚优先取它们
        validFrom: r.valid_from ? Date.parse(String(r.valid_from)) || undefined : undefined,
        validTo: r.valid_to ? Date.parse(String(r.valid_to)) || undefined : undefined,
        persistence: normPersistence(r.persistence),
        // 真实会话归属:空值与历史默认占位 "default" 都不算归属(供图/L2 LLM 归属头)。
        ...(typeof r.session_id === 'string' && r.session_id !== '' && r.session_id !== 'default'
            ? { sessionId: r.session_id }
            : {}),
    };
}
/**
 * L1 列清单(基础列 + 按库的实际形状裁剪的时间增强列)。
 *
 * 时间增强列由 MemoryDb 的增量迁移补齐,但 GraphStore 也可能被挂到一个尚未迁移的
 * 库上(手建库/旧库/独立测试夹具)——此时写死列名会直接 `no such column` 让 claim 失败。
 * 故按 `PRAGMA table_info` 现查现拼,缺列就退回基础列(时间轴回落到 metadata.activity_*)。
 */
function l1SelectCols(db) {
    const base = 'record_id, content, type, priority, scene_name, version, timestamp_str, created_time, updated_time, metadata_json, family, session_id';
    try {
        const cols = new Set(db.prepare('PRAGMA table_info(l1_records)').all().map((r) => r.name));
        const extra = ['valid_from', 'valid_to', 'persistence'].filter((c) => cols.has(c));
        return extra.length > 0 ? `${base}, ${extra.join(', ')}` : base;
    }
    catch {
        return base;
    }
}
function rowToNode(r) {
    return {
        id: String(r.node_id),
        name: String(r.name),
        type: r.type,
        aliases: parseJsonSafe(r.aliases_json, []),
        tags: parseJsonSafe(r.tags_json, []),
        currentState: String(r.current_state ?? ''),
        facts: parseJsonSafe(r.facts_json, []),
        status: r.status,
        confidence: Number(r.confidence ?? 0.8),
        sourceRecordIds: parseJsonSafe(r.source_record_ids_json, []),
        families: parseJsonSafe(r.families_json, []),
        createdAt: String(r.created_time ?? ''),
        updatedAt: String(r.updated_time ?? ''),
    };
}
function rowToConcept(r) {
    return {
        id: String(r.concept_id),
        name: String(r.name),
        category: r.category ?? 'other',
        aliases: parseJsonSafe(r.aliases_json, []),
        definition: String(r.definition ?? ''),
        facts: parseJsonSafe(r.facts_json, []),
        status: r.status,
        confidence: Number(r.confidence ?? 0.8),
        sourceRecordIds: parseJsonSafe(r.source_record_ids_json, []),
        families: parseJsonSafe(r.families_json, []),
        createdAt: String(r.created_time ?? ''),
        updatedAt: String(r.updated_time ?? ''),
    };
}
function rowToEdge(r) {
    return {
        id: String(r.edge_id),
        fromNodeId: String(r.from_node_id),
        toNodeId: String(r.to_node_id),
        relation: String(r.relation ?? ''),
        status: r.status,
        validFrom: r.valid_from || undefined,
        validTo: r.valid_to || undefined,
        confidence: Number(r.confidence ?? 0.8),
        sourceRecordIds: parseJsonSafe(r.source_record_ids_json, []),
        createdAt: String(r.created_time ?? ''),
        updatedAt: String(r.updated_time ?? ''),
    };
}
function rowToJob(r) {
    return {
        id: r.job_id,
        sourceRecordIds: parseJsonSafe(r.source_record_ids_json, []),
        ...(r.session_id ? { sessionId: r.session_id } : {}),
        priority: r.priority,
        projectorVersion: r.projector_version,
        status: r.status,
        attempts: r.attempts,
        nextAttemptAt: r.next_attempt_at,
        ...(r.error ? { error: r.error } : {}),
        createdAt: r.created_time,
        updatedAt: r.updated_time,
    };
}
/** 分块 IN 点查(沿用主库 chunkIds 的保守上限)。 */
function chunkOf(ids, size = 900) {
    const out = [];
    for (let i = 0; i < ids.length; i += size)
        out.push(ids.slice(i, i + size));
    return out;
}
/** COUNT(*) 取数容错:行缺失或非数值一律回零(诊断口径,不参与控制流)。 */
function numberOr(row) {
    const n = row?.n;
    return typeof n === 'number' && Number.isFinite(n) ? n : 0;
}
export class GraphStore {
    db = null;
    logger;
    stmtInsertNode;
    stmtInsertEdge;
    stmtInsertConcept;
    /**
     * §F 图谱节点向量列（vec0）。**结构性可选**：维度未定或 vec0 不可用时这三个
     * 语句就是 `undefined`，该路整体 no-op——既不影响图谱的词法检索，也不向上抛。
     */
    stmtInsertNodeVec;
    stmtDeleteNodeVec;
    stmtSearchNodeVec;
    // 概念向量三件套(task_13):与节点向量**同模式不同表**——嵌入形态不同
    // (definition 面),共表会让两侧检索互相污染。
    stmtInsertConceptVec;
    stmtDeleteConceptVec;
    stmtSearchConceptVec;
    /**
     * 全图读缓存（2026-11-09 召回延迟修复，PR #34 吸收）：召回路径每轮都调 loadGraph()，
     * 4764 节点 + 12026 边的全量行 + JSON 解析实测 ~0.33s，重复解析同一份数据是纯浪费。
     *
     * 失效条件（两条，缺一不可）：
     *  ① 写侧主动失效：所有写事务经 tx() 提交，COMMIT 后无条件置空（不依赖任何脏标记）；
     *  ② 读侧兜底指纹：命中缓存前比对两表 (COUNT(*), MAX(updated_time))，
     *     防"绕过 tx 的写入"造成永久陈旧。
     * 已知窗口与兜底：updated_time 是 ISO 毫秒串，同一毫秒内的第二次写不会抬高 MAX——
     * 该毫秒级竞态由 ① 覆盖（本进程内的写一律走 tx）。跨进程写入另由 SQLite 的
     * PRAGMA data_version 兜底（别的连接提交事务即递增；本连接写入不变），
     * 所以"外部连接把 updated_time 写成与 MAX 相同"也不会 stale（审查用 stale-probe 实测）。
     * 前置条件仍是 dataDir 单写者（同一记忆库只允许一个 daemon 实例）。
     * 缓存值只读消费：searchGraphNodes / expandHitRecordIds / buildPreview 均不改写节点/边对象。
     */
    graphCache = null;
    /** init 是否就绪(未就绪 = 图谱域整体 no-op,不抛错不传染)。 */
    get ready() {
        return this.db !== null;
    }
    /**
     * 建表 + 语句缓存(MemoryDb.initSchema 内调用)。任何一步失败都只告警并保持
     * 未就绪——图谱域整体降级 no-op,检索主链路(L0/L1/FTS/向量)不受影响。
     *
     * @param vec §F 节点向量列的维度(来自 MemoryDb 的**既有**能力探测结果;
     *   缺省/0 = 部署未启用向量 → 该路结构性不存在,不建表也不报错)。
     */
    init(db, logger, vec) {
        this.logger = logger;
        try {
            db.exec(`
        CREATE TABLE IF NOT EXISTS graph_nodes (
          node_id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          type TEXT NOT NULL,
          aliases_json TEXT NOT NULL DEFAULT '[]',
          tags_json TEXT NOT NULL DEFAULT '[]',
          current_state TEXT NOT NULL DEFAULT '',
          facts_json TEXT NOT NULL DEFAULT '[]',
          status TEXT NOT NULL DEFAULT 'active',
          confidence REAL NOT NULL DEFAULT 0.8,
          source_record_ids_json TEXT NOT NULL DEFAULT '[]',
          families_json TEXT NOT NULL DEFAULT '[]',
          created_time TEXT NOT NULL DEFAULT '',
          updated_time TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_graph_nodes_status ON graph_nodes(status);
        CREATE INDEX IF NOT EXISTS idx_graph_nodes_updated ON graph_nodes(updated_time);
        CREATE TABLE IF NOT EXISTS graph_edges (
          edge_id TEXT PRIMARY KEY,
          from_node_id TEXT NOT NULL,
          to_node_id TEXT NOT NULL,
          relation TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'active',
          valid_from TEXT DEFAULT '',
          valid_to TEXT DEFAULT '',
          confidence REAL NOT NULL DEFAULT 0.8,
          source_record_ids_json TEXT NOT NULL DEFAULT '[]',
          created_time TEXT NOT NULL DEFAULT '',
          updated_time TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_graph_edges_from ON graph_edges(from_node_id);
        CREATE INDEX IF NOT EXISTS idx_graph_edges_status ON graph_edges(status);
        CREATE TABLE IF NOT EXISTS graph_projection_jobs (
          job_id TEXT PRIMARY KEY,
          source_record_ids_json TEXT NOT NULL DEFAULT '[]',
          session_id TEXT,
          priority INTEGER NOT NULL DEFAULT 0,
          projector_version INTEGER NOT NULL DEFAULT 1,
          status TEXT NOT NULL DEFAULT 'pending',
          attempts INTEGER NOT NULL DEFAULT 0,
          next_attempt_at INTEGER,
          error TEXT,
          created_time TEXT NOT NULL DEFAULT '',
          updated_time TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_graph_jobs_pick ON graph_projection_jobs(status, priority);
        CREATE TABLE IF NOT EXISTS graph_job_records (
          record_id TEXT PRIMARY KEY,
          job_id TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS graph_projected_records (
          record_id TEXT PRIMARY KEY,
          projector_version INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_graph_projected_version ON graph_projected_records(projector_version);
        CREATE TABLE IF NOT EXISTS graph_concepts (
          concept_id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          category TEXT NOT NULL DEFAULT 'other',
          aliases_json TEXT NOT NULL DEFAULT '[]',
          definition TEXT NOT NULL DEFAULT '',
          facts_json TEXT NOT NULL DEFAULT '[]',
          status TEXT NOT NULL DEFAULT 'active',
          confidence REAL NOT NULL DEFAULT 0.8,
          source_record_ids_json TEXT NOT NULL DEFAULT '[]',
          families_json TEXT NOT NULL DEFAULT '[]',
          created_time TEXT NOT NULL DEFAULT '',
          updated_time TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_graph_concepts_category ON graph_concepts(category, status);
      `);
            // 旧库增量迁移:作业归属列是后加的,CREATE TABLE IF NOT EXISTS 不会补列。
            const jobCols = new Set(db.prepare('PRAGMA table_info(graph_projection_jobs)').all().map((r) => r.name));
            if (!jobCols.has('session_id')) {
                db.exec('ALTER TABLE graph_projection_jobs ADD COLUMN session_id TEXT');
                logger?.info(`${TAG} 图谱作业表迁移: 增列 session_id`);
            }
            this.stmtInsertNode = db.prepare(`
        INSERT INTO graph_nodes (
          node_id, name, type, aliases_json, tags_json, current_state, facts_json,
          status, confidence, source_record_ids_json, families_json, created_time, updated_time
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(node_id) DO UPDATE SET
          name=excluded.name, type=excluded.type, aliases_json=excluded.aliases_json,
          tags_json=excluded.tags_json, current_state=excluded.current_state,
          facts_json=excluded.facts_json, status=excluded.status, confidence=excluded.confidence,
          source_record_ids_json=excluded.source_record_ids_json, families_json=excluded.families_json,
          updated_time=excluded.updated_time
      `);
            this.stmtInsertEdge = db.prepare(`
        INSERT INTO graph_edges (
          edge_id, from_node_id, to_node_id, relation, status, valid_from, valid_to,
          confidence, source_record_ids_json, created_time, updated_time
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(edge_id) DO UPDATE SET
          from_node_id=excluded.from_node_id, to_node_id=excluded.to_node_id,
          relation=excluded.relation, status=excluded.status, valid_from=excluded.valid_from,
          valid_to=excluded.valid_to, confidence=excluded.confidence,
          source_record_ids_json=excluded.source_record_ids_json, updated_time=excluded.updated_time
      `);
            this.stmtInsertConcept = db.prepare(`
        INSERT INTO graph_concepts (
          concept_id, name, category, aliases_json, definition, facts_json,
          status, confidence, source_record_ids_json, families_json, created_time, updated_time
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(concept_id) DO UPDATE SET
          name=excluded.name, category=excluded.category, aliases_json=excluded.aliases_json,
          definition=excluded.definition, facts_json=excluded.facts_json, status=excluded.status,
          confidence=excluded.confidence, source_record_ids_json=excluded.source_record_ids_json,
          families_json=excluded.families_json, updated_time=excluded.updated_time
      `);
            this.db = db;
            this.prepareNodeVec(db, logger, vec);
            this.prepareConceptVec(db, logger, vec);
            logger?.info(`${TAG} 图谱表就绪(6 表,projectorVersion=${GRAPH_PROJECTOR_VERSION})`);
        }
        catch (err) {
            // 独立降级:图谱域 no-op,不向上抛(强于 costLedger 的冒泡语义——图谱无检索主链路关键)
            this.db = null;
            logger?.warn(`${TAG} 图谱表初始化失败,图谱功能停用(主存储不受影响): ${err instanceof Error ? err.message : String(err)}`);
        }
    }
    /**
     * §F 图谱节点向量列：与 `l1_vec` **同模式**的 vec0 虚拟表——同一个 `vec-utils`
     * 编码、同一种 `float[N] distance_metric=cosine` 声明。
     *
     * **内层 try/catch 是刻意的**（task_34）：vec0 扩展缺失时 `CREATE VIRTUAL TABLE`
     * 会抛。若让它冒到外层，图谱会从"向量路不可用"退化成"**整个图谱域不可用**"——
     * 词法检索、投影、裁决全部陪葬。外层那层 catch 是给"图谱表建不起来"用的，
     * 不该被一个**可选**的向量列触发。
     */
    prepareNodeVec(db, logger, vec) {
        const dimensions = vec?.dimensions ?? 0;
        this.stmtInsertNodeVec = undefined;
        this.stmtDeleteNodeVec = undefined;
        this.stmtSearchNodeVec = undefined;
        // 部署未启用向量（或探测未通过）→ 该路**结构性不存在**：不建表、不告警、不抛。
        // 这与"建了空表却永远查不到东西"是两回事——前者可断言，后者不可。
        if (dimensions <= 0)
            return;
        try {
            // #80：换嵌入模型/维度后旧 vec0 表仍是 float[旧维度]——CREATE IF NOT EXISTS 不会改列，
            // 后续 upsert/search 因维度不匹配整体失效。建表前比对物理 DDL 的 float[N]，不一致就
            // DROP 后按配置维度重建（向量是可重建投影，重建后由回填/投影收尾补齐）。
            const physicalDims = this.vecDimsOf(db, 'graph_node_vec');
            if (physicalDims !== null && physicalDims !== dimensions) {
                db.exec('DROP TABLE IF EXISTS graph_node_vec');
                logger?.info(`${TAG} 图谱节点向量表维度不匹配(物理 ${physicalDims} ≠ 配置 ${dimensions}),重建`);
            }
            db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS graph_node_vec USING vec0(
          node_id TEXT PRIMARY KEY,
          embedding float[${dimensions}] distance_metric=cosine,
          updated_time TEXT DEFAULT ''
        )
      `);
            this.stmtInsertNodeVec = db.prepare('INSERT INTO graph_node_vec (node_id, embedding, updated_time) VALUES (?, ?, ?)');
            this.stmtDeleteNodeVec = db.prepare('DELETE FROM graph_node_vec WHERE node_id = ?');
            this.stmtSearchNodeVec = db.prepare(`
        SELECT node_id, distance
        FROM graph_node_vec
        WHERE embedding MATCH ? AND k = ?
        ORDER BY distance
      `);
            logger?.info(`${TAG} 图谱节点向量表就绪(dim=${dimensions})`);
        }
        catch (err) {
            logger?.warn(`${TAG} 图谱节点向量表不可用,向量路停用(图谱词法检索不受影响): ${err instanceof Error ? err.message : String(err)}`);
        }
    }
    /** 节点向量路是否可用。未就绪时下方两个方法的调用方**无需分支**——它们自身 no-op。 */
    get nodeVecReady() {
        return this.stmtSearchNodeVec !== undefined;
    }
    /**
     * 写入/覆盖节点向量(先删后插:vec0 不支持 ON CONFLICT)。
     * 未就绪 / 零向量 / 单条失败 → **静默跳过**,绝不抛。
     * @returns 实际写入条数(供调用方记账,不用于控制流)。
     */
    upsertNodeVectors(rows) {
        const stmtInsert = this.stmtInsertNodeVec;
        const stmtDelete = this.stmtDeleteNodeVec;
        if (!this.db || !stmtInsert || !stmtDelete)
            return 0;
        let written = 0;
        for (const row of rows) {
            if (isZeroVector(row.embedding))
                continue; // cosine 未定义,不入表
            try {
                stmtDelete.run(row.nodeId);
                stmtInsert.run(row.nodeId, vecToBuffer(row.embedding), row.updatedAt ?? '');
                written++;
            }
            catch (err) {
                this.logger?.warn(`${TAG} 节点向量写入失败(跳过该条): ${err instanceof Error ? err.message : String(err)}`);
            }
        }
        return written;
    }
    /** 删除节点向量(节点删/合并时用)。未就绪 no-op。 */
    deleteNodeVectors(nodeIds) {
        const stmtDelete = this.stmtDeleteNodeVec;
        if (!this.db || !stmtDelete)
            return;
        try {
            for (const id of nodeIds)
                stmtDelete.run(id);
        }
        catch (err) {
            this.logger?.warn(`${TAG} 节点向量删除失败: ${err instanceof Error ? err.message : String(err)}`);
        }
    }
    /**
     * 向量表里现存的节点 id(供清扫做「全表归档残留」清理)。
     * vec0 是虚表、没有 rowid,但 node_id 列可直接 SELECT;未就绪或查询失败一律回空数组
     * ——这条路径只在运维清扫里走,失败不该影响主流程。
     */
    listNodeVectorIds() {
        if (!this.db || !this.stmtDeleteNodeVec)
            return [];
        try {
            return this.db.prepare('SELECT node_id FROM graph_node_vec').all()
                .map((r) => String(r.node_id ?? ''))
                .filter((s) => s !== '');
        }
        catch (err) {
            this.logger?.warn(`${TAG} 节点向量 id 列举失败(按无残留处理): ${err instanceof Error ? err.message : String(err)}`);
            return [];
        }
    }
    /**
     * §F 概念向量列(task_13):与 `graph_node_vec` 同模式(vec0 + cosine)、同维度探测、
     * 同一内层 try/catch 纪律——概念向量列失败绝不能把图谱域整体拖停。
     * 表名 graph_concept_vec,主键 concept_id。
     */
    prepareConceptVec(db, logger, vec) {
        const dimensions = vec?.dimensions ?? 0;
        this.stmtInsertConceptVec = undefined;
        this.stmtDeleteConceptVec = undefined;
        this.stmtSearchConceptVec = undefined;
        if (dimensions <= 0)
            return; // 部署未启用向量:该路结构性不存在
        try {
            const physicalDims = this.vecDimsOf(db, 'graph_concept_vec');
            if (physicalDims !== null && physicalDims !== dimensions) {
                db.exec('DROP TABLE IF EXISTS graph_concept_vec');
                logger?.info(`${TAG} 图谱概念向量表维度不匹配(物理 ${physicalDims} ≠ 配置 ${dimensions}),重建`);
            }
            db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS graph_concept_vec USING vec0(
          concept_id TEXT PRIMARY KEY,
          embedding float[${dimensions}] distance_metric=cosine,
          updated_time TEXT DEFAULT ''
        )
      `);
            this.stmtInsertConceptVec = db.prepare('INSERT INTO graph_concept_vec (concept_id, embedding, updated_time) VALUES (?, ?, ?)');
            this.stmtDeleteConceptVec = db.prepare('DELETE FROM graph_concept_vec WHERE concept_id = ?');
            this.stmtSearchConceptVec = db.prepare(`
        SELECT concept_id, distance
        FROM graph_concept_vec
        WHERE embedding MATCH ? AND k = ?
        ORDER BY distance
      `);
            logger?.info(`${TAG} 图谱概念向量表就绪(dim=${dimensions})`);
        }
        catch (err) {
            logger?.warn(`${TAG} 图谱概念向量表不可用,概念向量路停用(概念词法检索不受影响): ${err instanceof Error ? err.message : String(err)}`);
        }
    }
    /** 概念向量路是否可用(未就绪时下列方法自身 no-op,调用方无需分支)。 */
    get conceptVecReady() {
        return this.stmtSearchConceptVec !== undefined;
    }
    /** 物理向量表的维度(sqlite_master DDL 里的 float[N]);表不存在返回 null。 */
    vecDimsOf(db, table) {
        try {
            const row = db
                .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?")
                .get(table);
            if (!row?.sql)
                return null;
            const m = /float\[(\d+)\]/.exec(row.sql);
            return m ? Number(m[1]) : 0;
        }
        catch {
            return null;
        }
    }
    /**
     * 活切换嵌入源后按新维度重建两张图谱向量表(#80)。与 l1/l0 的 dropVectorTables 同步调用：
     * swapProvider 里 l1_vec 已按新维度重建，图谱表若仍留旧维度，首次向量读写即抛维度不匹配。
     */
    resetVecTables(dimensions) {
        const db = this.db;
        if (!db)
            return;
        try {
            db.exec('DROP TABLE IF EXISTS graph_node_vec');
            db.exec('DROP TABLE IF EXISTS graph_concept_vec');
        }
        catch (err) {
            this.logger?.warn(`${TAG} 图谱向量表清理失败: ${err instanceof Error ? err.message : String(err)}`);
        }
        this.prepareNodeVec(db, this.logger, { dimensions });
        this.prepareConceptVec(db, this.logger, { dimensions });
    }
    /**
     * 图谱向量覆盖缺口(active/disputed 节点/概念应有行数 vs 向量表实有行数)。
     * 供周期补齐判据：表刚重建/上次嵌入失败时 missing > 0，回填即可补齐。
     */
    vecCoverage() {
        const none = () => ({ expected: 0, actual: 0, missing: 0 });
        if (!this.db)
            return { nodes: none(), concepts: none() };
        const count = (sql) => {
            try {
                return numberOr(this.db.prepare(sql).get());
            }
            catch {
                return 0;
            }
        };
        const nodesExpected = count("SELECT COUNT(*) AS n FROM graph_nodes WHERE status IN ('active','disputed')");
        const conceptsExpected = count("SELECT COUNT(*) AS n FROM graph_concepts WHERE status IN ('active','disputed')");
        const nodesActual = this.stmtInsertNodeVec ? count('SELECT COUNT(*) AS n FROM graph_node_vec') : 0;
        const conceptsActual = this.stmtInsertConceptVec ? count('SELECT COUNT(*) AS n FROM graph_concept_vec') : 0;
        return {
            nodes: { expected: nodesExpected, actual: nodesActual, missing: Math.max(0, nodesExpected - nodesActual) },
            concepts: { expected: conceptsExpected, actual: conceptsActual, missing: Math.max(0, conceptsExpected - conceptsActual) },
        };
    }
    /** 写入/覆盖概念向量(先删后插;未就绪/零向量/单条失败静默跳过,绝不抛)。 */
    upsertConceptVectors(rows) {
        const stmtInsert = this.stmtInsertConceptVec;
        const stmtDelete = this.stmtDeleteConceptVec;
        if (!this.db || !stmtInsert || !stmtDelete)
            return 0;
        let written = 0;
        for (const row of rows) {
            if (isZeroVector(row.embedding))
                continue;
            try {
                stmtDelete.run(row.conceptId);
                stmtInsert.run(row.conceptId, vecToBuffer(row.embedding), row.updatedAt ?? '');
                written++;
            }
            catch (err) {
                this.logger?.warn(`${TAG} 概念向量写入失败(跳过该条): ${err instanceof Error ? err.message : String(err)}`);
            }
        }
        return written;
    }
    /** 删除概念向量(概念删/归档时用;未就绪 no-op)。 */
    deleteConceptVectors(conceptIds) {
        const stmtDelete = this.stmtDeleteConceptVec;
        if (!this.db || !stmtDelete)
            return;
        try {
            for (const id of conceptIds)
                stmtDelete.run(id);
        }
        catch (err) {
            this.logger?.warn(`${TAG} 概念向量删除失败: ${err instanceof Error ? err.message : String(err)}`);
        }
    }
    /** 向量检索概念(cosine 距离升序,score = 1 - distance;未就绪返回空数组)。 */
    searchConceptsByVector(embedding, topK) {
        const stmtSearch = this.stmtSearchConceptVec;
        if (!this.db || !stmtSearch || topK <= 0)
            return [];
        try {
            const rows = stmtSearch.all(vecToBuffer(embedding), topK);
            const out = [];
            for (const { concept_id, distance } of rows) {
                if (distance == null || Number.isNaN(distance))
                    continue;
                const concept = this.getConcept(concept_id);
                if (!concept)
                    continue;
                if (concept.status !== 'active' && concept.status !== 'disputed')
                    continue; // 状态闸,与节点路同口径
                out.push({ concept, score: 1 - distance });
            }
            return out;
        }
        catch (err) {
            this.logger?.warn(`${TAG} 概念向量检索失败(返回空): ${err instanceof Error ? err.message : String(err)}`);
            return [];
        }
    }
    /**
     * 向量检索节点(按 cosine 距离升序,score = 1 - distance,与 L1 向量路同口径)。
     * 未就绪返回**空数组**——调用方无需判断 `nodeVecReady`,降级是内建的。
     */
    searchNodesByVector(embedding, topK) {
        const stmtSearch = this.stmtSearchNodeVec;
        if (!this.db || !stmtSearch || topK <= 0)
            return [];
        try {
            const rows = stmtSearch.all(vecToBuffer(embedding), topK);
            const out = [];
            for (const { node_id, distance } of rows) {
                if (distance == null || Number.isNaN(distance))
                    continue;
                const node = this.getNode(node_id);
                if (!node)
                    continue;
                // 状态闸(与 searchConceptsByVector 同口径,v0.26.58 补):vec0 KNN 命中不校验
                // 节点生命周期,归档/退场节点会被召回注入捞回来——清扫与墓碑的退场在此断掉。
                if (node.status !== 'active' && node.status !== 'disputed')
                    continue;
                out.push({ node, score: 1 - distance });
            }
            return out;
        }
        catch (err) {
            this.logger?.warn(`${TAG} 节点向量检索失败(返回空): ${err instanceof Error ? err.message : String(err)}`);
            return [];
        }
    }
    /** 插件停机时清空连接引用(dispose 序调用,防悬空引用)。 */
    close() {
        this.db = null;
    }
    /** 统一事务边界(immediate 供 complete 全程持写锁)。 */
    tx(fn, immediate = false) {
        const db = this.db;
        db.exec(immediate ? 'BEGIN IMMEDIATE' : 'BEGIN');
        try {
            const result = fn();
            db.exec('COMMIT');
            // 图是派生投影：任何写事务提交后读侧缓存立即作废（主失效路径；指纹只是兜底）。
            // 刻意不区分「是否真写了图」：job-only 事务也清，代价是蒸馏入队后多一次 ~0.3–0.5s 重载，
            // 换来「任何写路径漏标记都不会 stale」的确定性（脏标记方案曾因漏置位而更差，已回退）。
            this.graphCache = null;
            return result;
        }
        catch (err) {
            try {
                db.exec('ROLLBACK');
            }
            catch {
                /* ignore */
            }
            throw err;
        }
    }
    /** 事务内的 upsert 体(upsertTouched 与 complete 共用;调用方负责事务)。 */
    upsertTouchedInTx(nodes, edges, concepts = []) {
        const now = new Date().toISOString();
        for (const n of nodes) {
            this.stmtInsertNode.run(n.id, n.name, n.type, JSON.stringify(n.aliases), JSON.stringify(n.tags ?? []), n.currentState, JSON.stringify(n.facts), n.status, n.confidence, JSON.stringify(n.sourceRecordIds), JSON.stringify(n.families), n.createdAt || now, n.updatedAt || now);
        }
        for (const e of edges) {
            this.stmtInsertEdge.run(e.id, e.fromNodeId, e.toNodeId, e.relation, e.status, e.validFrom ?? '', e.validTo ?? '', e.confidence, JSON.stringify(e.sourceRecordIds), e.createdAt || now, e.updatedAt || now);
        }
        for (const c of concepts) {
            this.stmtInsertConcept.run(c.id, c.name, c.category, JSON.stringify(c.aliases), c.definition, JSON.stringify(c.facts), c.status, c.confidence, JSON.stringify(c.sourceRecordIds), JSON.stringify(c.families), c.createdAt || now, c.updatedAt || now);
        }
    }
    /** 全量读图谱(apply scope 与检索的统一入口;图谱量级为可重建投影,百~千级)。 */
    loadGraph() {
        if (!this.db)
            return { nodes: [], edges: [], concepts: [] };
        try {
            const fp = this.graphFingerprint();
            if (this.graphCache !== null && this.graphCache.fp === fp)
                return this.graphCache.value;
            const value = this.loadGraphInTx();
            this.graphCache = { fp, value };
            return value;
        }
        catch (err) {
            this.logger?.warn(`${TAG} 图谱读取失败(返回空): ${err instanceof Error ? err.message : String(err)}`);
            return { nodes: [], edges: [], concepts: [] };
        }
    }
    /** 事务内的全图读取(complete 用;调用方负责事务)。 */
    loadGraphInTx() {
        const db = this.db;
        const nodes = db.prepare('SELECT * FROM graph_nodes').all().map(rowToNode);
        const edges = db.prepare('SELECT * FROM graph_edges').all().map(rowToEdge);
        const concepts = db.prepare('SELECT * FROM graph_concepts').all().map(rowToConcept);
        return { nodes, edges, concepts };
    }
    /** 单概念详情(独立表点查;未就绪/不存在返 null)。 */
    getConcept(id) {
        if (!this.db)
            return null;
        try {
            const row = this.db.prepare('SELECT * FROM graph_concepts WHERE concept_id = ?').get(id);
            return row ? rowToConcept(row) : null;
        }
        catch {
            return null;
        }
    }
    /** 列出 active 概念(可按 category 过滤;prompt 装配与面板用)。 */
    listConcepts(category, limit = 200) {
        if (!this.db)
            return [];
        try {
            const rows = (category && category !== 'other'
                ? this.db.prepare("SELECT * FROM graph_concepts WHERE status = 'active' AND category = ? ORDER BY updated_time DESC LIMIT ?")
                    .all(category, limit)
                : this.db.prepare("SELECT * FROM graph_concepts WHERE status = 'active' ORDER BY updated_time DESC LIMIT ?")
                    .all(limit));
            return rows.map(rowToConcept);
        }
        catch {
            return [];
        }
    }
    /** 概念词法检索(纯函数 searchGraphConcepts 的存储缝;降级返空不抛)。 */
    searchConcepts(query, limit = 10) {
        if (!this.db)
            return [];
        try {
            return searchGraphConcepts(this.listConcepts(undefined, 2000), query, limit);
        }
        catch {
            return [];
        }
    }
    /**
     * 图谱指纹（缓存失效判据）：两表行数 + 最新 updated_time。
     * 实测 2.3ms/次（4764 节点 / 12026 边），换掉 ~330ms 的全量解析。
     * 可靠性依据：upsert 语句一律写 excluded.updated_time，归档/恢复/状态变更也都带
     * updated_time = now，删行改变 COUNT；故任何内容变更都会改变指纹（同毫秒竞态见
     * graphCache 注释，由写事务置空覆盖）。
     */
    graphFingerprint() {
        const n = this.db.prepare('SELECT COUNT(*) AS c, MAX(updated_time) AS m FROM graph_nodes').get();
        const e = this.db.prepare('SELECT COUNT(*) AS c, MAX(updated_time) AS m FROM graph_edges').get();
        // concepts 表随本体论(0.26.57)进入 loadGraph 返回值,指纹必须同覆盖三表——
        // 否则概念经绕过 tx 的路径写入时,读侧兜底失效(PR #34 吸收时补)
        const c = this.db.prepare('SELECT COUNT(*) AS c, MAX(updated_time) AS m FROM graph_concepts').get();
        // data_version：别的连接提交事务即递增、本连接写入不变——防"外部写但 updated_time 与 MAX 相同"的 stale
        const dv = this.db.prepare('PRAGMA data_version').get();
        return `${n.c}|${n.m}|${e.c}|${e.m}|${c.c}|${c.m}|${dv?.data_version ?? 0}`;
    }
    /**
     * 关系词邻接表复用：默认路径(asOf 缺省)缓存到 graphCache 上一次装载结果里；
     * asOf 回放路径每次都按当时成立的边重建（回放组合不固定，缓存没有收益）。
     */
    relationAdjacency(edges, asOf) {
        if (asOf !== undefined)
            return buildRelationTokenAdjacency(edges, asOf);
        if (this.graphCache !== null && this.graphCache.adjacency !== undefined)
            return this.graphCache.adjacency;
        const adjacency = buildRelationTokenAdjacency(edges);
        // 只在"真有边"时缓存：空边可能来自 loadGraph 的瞬时失败路径（返回空图），
        // 把它写进已缓存的图会让关系字段永久失效（审查 adjacency-probe 场景）。
        if (this.graphCache !== null && edges.length > 0)
            this.graphCache.adjacency = adjacency;
        return adjacency;
    }
    /**
     * 读路缓存预热（可选加速；中断/异常都不影响正确性——冷路径照常现场分词）。
     *
     * 为什么需要：fresh 进程第一次召回要现场分词全图（4764 节点 × 6 字段 + 12026 边，
     * 实测 ~2.9s）。这里**后台分片**预填分词缓存与关系词邻接表。
     *
     * 时序契约（issue #39，0.26.67 起）：
     * - 入口无条件先让出一个宏任务——本方法即使被调用方在 `apply()` 同步段直接起跑，
     *   也不会抢跑（loadGraph/邻接表/分词全部位于首个宏任务让出之后），这是 store 层不变量。
     * - 节点分词按**时间预算切片**（budgetMs，默认 16ms），逐节点动态截止——节点 facts 体积
     *   不均，固定节点数切片实测长尾单片 1,050ms（0.26.66，128 节点/片）。
     * - 片间用 `setTimeout(gapMs)`（宏任务，定时器/I/O/宿主事件可穿插）而**非 setImmediate**——
     *   检查相位紧贴贴跑会饿死定时器，正是 issue #39 的阻塞机制之一。
     * 注意：切片之间能处理宿主事件，但**不能消除抢占**——首条消息若落在预热期间，
     * turn→step 最多排队一个预算片（≤~16ms 级，改前 2.5–3.1s）。
     * 与检索语义零关系：查询侧仍逐节点按内容签名校验，预热只填缓存。
     * 已知残留上界：单节点 nodeTokenEntry（jieba 同步分词）超预算不可切片，极端大节点
     * 单片仍可能超 16ms——较 0.26.66 已收敛一个量级。
     */
    async warmSearchCache(aborted = () => false, opts = {}) {
        if (!this.db)
            return { nodes: 0, edges: 0 };
        // 入口无条件让出一个宏任务：保证调用方 apply() 同步段零预热工作（store 层不变量）。
        await new Promise((resolve) => setTimeout(resolve, 0));
        const { nodes, edges } = this.loadGraph();
        // loadGraph（三表全读 + JSON.parse）与邻接表建表之间再让出一次，宿主事件可穿插。
        await new Promise((resolve) => setTimeout(resolve, 0));
        this.relationAdjacency(edges);
        const budgetMs = Math.max(1, opts.budgetMs ?? 16); // 钳 ≥1ms:0 预算会让切片 while 零迭代死循环
        const gapMs = opts.gapMs ?? 0;
        let warmed = 0;
        for (let i = 0; i < nodes.length;) {
            if (aborted())
                break;
            const sliceStart = Date.now();
            // 逐节点建分词，单片按时间预算动态截止（节点 facts 体积不均，固定片长长尾 1s+）。
            while (i < nodes.length && Date.now() - sliceStart < budgetMs) {
                // 只累计**实际建了分词**的节点数（archived/superseded 被状态闸跳过，不计入）
                warmed += warmNodeTokens(nodes, i, i + 1);
                i++;
            }
            // setTimeout 让定时器/I/O/宿主事件穿插；setImmediate 检查相位贴跑会饿死定时器（issue #39）。
            await new Promise((resolve) => setTimeout(resolve, gapMs));
        }
        return { nodes: warmed, edges: edges.length };
    }
    /** 事务内按 id 装载 L1 记录(claim 与 complete 共用;调用方负责事务)。 */
    loadRecordsInTx(ids) {
        const db = this.db;
        const records = [];
        const cols = l1SelectCols(db);
        for (const chunk of chunkOf(ids)) {
            const ph = chunk.map(() => '?').join(',');
            for (const r of db
                .prepare(`SELECT ${cols} FROM l1_records WHERE record_id IN (${ph})`)
                .all(...chunk)) {
                records.push(rowToRecord(r));
            }
        }
        return records;
    }
    /** 单节点详情(expand 用;不存在/未就绪返回 null)。 */
    getNode(id) {
        if (!this.db)
            return null;
        try {
            const row = this.db.prepare('SELECT * FROM graph_nodes WHERE node_id = ?').get(id);
            return row ? rowToNode(row) : null;
        }
        catch {
            return null;
        }
    }
    /** 与某节点相连的 active 边(expand 用;悬挂 id 返回空数组,不解析不抛)。 */
    edgesOf(nodeId) {
        if (!this.db)
            return [];
        try {
            const rows = this.db
                .prepare("SELECT * FROM graph_edges WHERE (from_node_id = ? OR to_node_id = ?) AND status = 'active'")
                .all(nodeId, nodeId);
            return rows.map(rowToEdge);
        }
        catch {
            return [];
        }
    }
    /**
     * 图谱检索(纯函数 searchGraphNodes 的存储缝;可选族过滤)。
     * families 非空时只返回本族衍生的节点(档位隔离;无族信息节点一律不可见——
     * 宁可漏不可串)。降级/异常返回空数组。
     */
    searchNodes(query, limit, families) {
        if (!this.db)
            return [];
        const { nodes, edges } = this.loadGraph();
        const filtered = families && families.length > 0
            ? nodes.filter((n) => n.families.some((f) => families.includes(f)))
            : nodes;
        return searchGraphNodes(filtered, edges, query, limit, { adjacency: this.relationAdjacency(edges) });
    }
    /**
     * §D 第 3 路存储缝(回链记录 id 序;graphLane 直接消费):词法命中 ∪ 路内向量种子
     * → 1-hop 边扩展 → 保序去重的 L1 记录 id 序列。
     *
     * - **向量种子是路内并集、不是新路**:embedding 由调用方传入(装配层惰性查
     *   l1.embedText;未就绪/失败传 undefined = 纯词法路,与旧 searchNodes+直连回链
     *   逐位一致);并集不占 RRF 路数名额,"未接线 = 恰为 2 路"不变量不动;
     * - **种子序**:词法命中在前、向量种子追加在后(RRF 用 rank,顺序即权重),
     *   同节点去重;向量种子同样过 visible 族集与 active|disputed 状态闸(宁可漏不可串);
     * - **1-hop 邻居不按族预筛**:来源记录的跨族由 graphLane 尾部记录级 family/scope
     *   双闸兜底(与本路既有纪律同源);
     * - 降级(db 未就绪/空图)返回空数组,不抛。
     *
     * 返回记录 id 而非 hits 是刻意的:回链/扩展属于读路径细节,路侧只需排名序列。
     */
    searchLaneRecords(query, embedding, limit, families) {
        if (!this.db)
            return [];
        const { nodes, edges } = this.loadGraph();
        const visible = families && families.length > 0
            ? nodes.filter((n) => n.families.some((f) => families.includes(f)))
            : nodes;
        const lexical = searchGraphNodes(visible, edges, query, limit, { adjacency: this.relationAdjacency(edges) });
        let hits = lexical;
        if (embedding && embedding.length > 0) {
            const visibleIds = new Set(visible.map((n) => n.id));
            const seenNodes = new Set(lexical.map((h) => h.node.id));
            const extra = [];
            for (const v of this.searchNodesByVector(embedding, GRAPH_VEC_SEED_CAP)) {
                if (seenNodes.has(v.node.id) || !visibleIds.has(v.node.id))
                    continue;
                if (v.node.status !== 'active' && v.node.status !== 'disputed')
                    continue;
                seenNodes.add(v.node.id);
                extra.push({ node: v.node, score: v.score, matchedFields: ['name'], matchReason: '向量种子命中' });
            }
            if (extra.length > 0)
                hits = [...lexical, ...extra];
        }
        return expandHitRecordIds(hits, nodes, edges);
    }
    /**
     * 面板图谱预览存储缝(契约 `dsh-memory/graph-preview` 的数据源):
     * loadGraph 一次 + job 计数(pending/running/failed 未定项与全量分母)传入纯函数。
     * 降级(db 未就绪)返**全零结构**不抛——预览是展示面,永不拖垮端点。
     * mode==='full' 时响应附 `full` 轻量块;**缺省时该键缺席**(可选键零漂移纪律,
     * 不是 undefined 占位——消费方 `'full' in res` 与 JSON 形状双判据都干净)。
     * `agingOf`/`sourceOf` 仅在 mode==='full' 时生效(星图亮度与出处通道):本层不认识 L1,
     * 由端点层查来源记录后注入判据(nodeId → aging | null / 场景名 | null)。
     * `fullCaps` 同为 full 块专用:请求侧上限(2D 力导 500/1200)递到 buildFullView,
     * 缺省一律沿用 GRAPH_PREVIEW_FULL_*——端点层已钳过范围,本层不重复裁决。
     */
    buildPreview(seedId, mode, agingOf, sourceOf, hallOf, fullCaps) {
        const zero = { seeds: [], stats: { nodes: 0, edges: 0, causalEdges: 0, pendingJobs: 0, jobsTotal: 0 } };
        if (!this.db)
            return mode === 'full' ? { ...zero, full: { nodes: [], edges: [], truncated: false } } : zero;
        const { nodes, edges } = this.loadGraph();
        const { pendingJobs, jobsTotal, deadJobs } = this.jobCounts();
        const r = buildGraphPreview(nodes, edges, { seedId, pendingJobs, jobsTotal, deadJobs, missing: this.countMissing() });
        if (mode === 'full')
            return { ...r, full: buildFullView(nodes, edges, { agingOf, sourceOf, hallOf, ...fullCaps }) };
        return r;
    }
    /**
     * 节点 → 存活来源记录的最新时间 + 主场景标签 + Wing（生活域）归属。
     * `graph-preview(mode:'full')` 老化/出处/hall 三条展示通道的数据源（一次扫描供三通道）：
     *   - `ms`：最新存活来源的 `updated_time`（老化属于记录不属于投影节点，端点层据此算 agingWeight）；
     *   - `scene`：来源记录中出现最多的非空 `scene_name`（provenance fallback：人物实体靠场景回溯“在哪提到的”，
     *     如“字节Code M岗位”；无场景则 null，不猜）。B 方案（投影期落库 context）上线后本项退为兜底。
     *   - `hall`：来源记录 `metadata.hall` 的**众数**（单值口径，实测 1591 节点仅 6.4% 跨 hall）；
     *     同票按 `WING_CATALOG` 词表序取先（确定性 tie-break），非法值（不在八维 + general 内）不计票
     *     （`isWingId` 校验，`metadata-validators.ts`）；无合法票则 null。
     * 入表判据：ms / scene / hall **任一有值**即入表（hall 通道引入无时间戳但有归属的行）；
     * 全空不入表。降级返空表不抛。
     */
    sourceMeta() {
        const out = new Map();
        if (!this.db)
            return out;
        try {
            const { nodes } = this.loadGraph();
            const sources = new Set();
            for (const n of nodes)
                for (const id of n.sourceRecordIds)
                    sources.add(id);
            if (sources.size === 0)
                return out;
            const updatedById = new Map();
            const sceneById = new Map();
            const hallById = new Map();
            for (const chunk of chunkOf([...sources])) {
                const ph = chunk.map(() => '?').join(',');
                for (const row of this.db
                    .prepare(`SELECT record_id, updated_time, scene_name, json_extract(metadata_json,'$.hall') AS hall FROM l1_records WHERE record_id IN (${ph})`)
                    .all(...chunk)) {
                    const ms = Date.parse(String(row.updated_time ?? ''));
                    if (Number.isFinite(ms))
                        updatedById.set(row.record_id, ms);
                    const sc = String(row.scene_name ?? '').trim();
                    if (sc)
                        sceneById.set(row.record_id, sc);
                    const h = row.hall;
                    if (typeof h === 'string' && isWingId(h))
                        hallById.set(row.record_id, h);
                }
            }
            // hall 同票 tie-break 用词表序：八维按 WING_CATALOG 序，general 殿后（WING_FALLBACK）。
            const wingRank = new Map([...WING_CATALOG.map((w) => w.id), WING_FALLBACK].map((id, i) => [id, i]));
            for (const n of nodes) {
                let latest = -1;
                const tally = new Map();
                const hallTally = new Map();
                for (const id of n.sourceRecordIds) {
                    const ms = updatedById.get(id);
                    if (ms != null)
                        latest = Math.max(latest, ms);
                    const sc = sceneById.get(id);
                    if (sc)
                        tally.set(sc, (tally.get(sc) ?? 0) + 1);
                    const h = hallById.get(id);
                    if (h)
                        hallTally.set(h, (hallTally.get(h) ?? 0) + 1);
                }
                let scene = null;
                let best = 0;
                for (const [s, c] of tally)
                    if (c > best) {
                        best = c;
                        scene = s;
                    }
                // hall 众数：票数最高者当选；同票按词表序取先（确定性）。
                let hall = null;
                let hallBest = 0;
                for (const [h, c] of hallTally) {
                    if (c > hallBest || (c === hallBest && hall != null && (wingRank.get(h) ?? 999) < (wingRank.get(hall) ?? 999))) {
                        hallBest = c;
                        hall = h;
                    }
                }
                // 任一通道有值即入表；全空不入表。
                if (latest < 0 && scene == null && hall == null)
                    continue;
                out.set(n.id, { ms: latest < 0 ? null : latest, scene, hall });
            }
            return out;
        }
        catch (err) {
            this.logger?.warn(`${TAG} 来源元信息读取失败(老化/出处/hall 通道整轮缺省): ${err instanceof Error ? err.message : String(err)}`);
            return new Map();
        }
    }
    /**
     * 投影作业三档计数(预览与记忆库视图共用同一分母)。
     * db 未就绪或计数失败一律回零并 warn——计数是展示面,不值得拖垮端点。
     */
    jobCounts() {
        const db = this.db;
        if (!db)
            return { pendingJobs: 0, jobsTotal: 0, deadJobs: 0 };
        try {
            const count = (where) => db.prepare(`SELECT COUNT(1) AS c FROM graph_projection_jobs${where}`).get().c;
            return {
                pendingJobs: count(` WHERE status IN ('pending','running','failed')`),
                jobsTotal: count(''),
                deadJobs: count(` WHERE status = 'dead'`),
            };
        }
        catch (err) {
            this.logger?.warn(`${TAG} job 计数失败(计数回零): ${err instanceof Error ? err.message : String(err)}`);
            return { pendingJobs: 0, jobsTotal: 0, deadJobs: 0 };
        }
    }
    /**
     * 记忆库视图存储缝(契约 `dsh-memory/record-links` 的图侧数据源)。
     *
     * **一次 `loadGraph()` 供三算**(种子榜 / 元素选择 / 关联反查):三者必须看到
     * 同一份图,否则会出现“画布上有这个节点、关联清单里查不到”或反之——那比慢
     * 一点严重点。记录侧(UiRecord 装配与取代链)在 stats 端点层做,本方法不碰 l1 表。
     */
    buildExplorer(recordId, opts = {}) {
        const emptyStats = { nodes: 0, edges: 0, causalEdges: 0, pendingJobs: 0, jobsTotal: 0 };
        if (!this.db) {
            return {
                preview: { seeds: [], stats: emptyStats },
                view: {
                    nodes: [], edges: [], truncated: false,
                    counts: { skeleton: 0, fresh: 0, tail: 0 }, totalVisible: 0, totalEdges: 0,
                },
                links: { entities: [], neighbors: [], neighborRecordIds: [], truncated: false },
            };
        }
        const { nodes, edges } = this.loadGraph();
        const jc = this.jobCounts();
        return {
            preview: buildGraphPreview(nodes, edges, {
                pendingJobs: jc.pendingJobs, jobsTotal: jc.jobsTotal, deadJobs: jc.deadJobs, missing: this.countMissing(),
            }),
            view: selectExplorerNodes(nodes, edges),
            links: buildRecordLinks(nodes, edges, recordId ?? '', opts),
        };
    }
    /**
     * 清理历史 dead 作业行（纯审计痕迹删除，不影响已重入队的记录）。
     * olderThanMs: 只删早于 now-olderThanMs 的；缺省删全部 dead。
     */
    cleanupDead(olderThanMs) {
        if (!this.db)
            return 0;
        try {
            const cutoff = olderThanMs != null && olderThanMs > 0
                ? new Date(Date.now() - olderThanMs).toISOString()
                : undefined;
            const result = cutoff
                ? this.db.prepare("DELETE FROM graph_projection_jobs WHERE status = 'dead' AND updated_time < ?").run(cutoff)
                : this.db.prepare("DELETE FROM graph_projection_jobs WHERE status = 'dead'").run();
            return Number(result.changes ?? 0);
        }
        catch (err) {
            this.logger?.warn(`${TAG} cleanupDead 失败(忽略): ${err instanceof Error ? err.message : String(err)}`);
            return 0;
        }
    }
    // ============================
    // 投影 job 队列
    // ============================
    newJobId() {
        return `gjob_${Date.now()}_${randomBytes(3).toString('hex')}`;
    }
    /**
     * 投影入队(按 GRAPH_JOB_BATCH 分片成多个 job;去重下推 SQL):
     * 已有在途 mapping(pending/running/failed 退避中)或已按当前版本完成投影的
     * 记录跳过。返回实际新建的 job 数。
     */
    queueGraphProjection(recordIds, priority, sessionId) {
        return this.queueGraphProjectionDetailed(recordIds, priority, sessionId).created;
    }
    /**
     * 入队的详细形态(与 `queueGraphProjection` 同一实现,只是把新建 job id 也交出来):
     * `memory_reproject` 工具面需要 `{queued, jobIds}` 回报,而既有调用方只数 created——
     * 两个返回形状共享一份去重/分片逻辑,不漂移。
     */
    queueGraphProjectionDetailed(recordIds, priority, sessionId) {
        if (!this.db || recordIds.length === 0)
            return { created: 0, jobIds: [] };
        try {
            const db = this.db;
            const ids = [...new Set(recordIds)];
            // 下推去重:在途 mapping ∪ 已完成投影,都是索引点查
            const blocked = new Set();
            for (const chunk of chunkOf(ids)) {
                const ph = chunk.map(() => '?').join(',');
                for (const row of db.prepare(`SELECT record_id FROM graph_job_records WHERE record_id IN (${ph})`).all(...chunk)) {
                    blocked.add(row.record_id);
                }
                for (const row of db
                    .prepare(`SELECT record_id FROM graph_projected_records WHERE record_id IN (${ph}) AND projector_version = ?`)
                    .all(...chunk, GRAPH_PROJECTOR_VERSION)) {
                    blocked.add(row.record_id);
                }
            }
            const fresh = ids.filter((id) => !blocked.has(id));
            if (fresh.length === 0)
                return { created: 0, jobIds: [] };
            const now = new Date().toISOString();
            return this.tx(() => {
                const jobIds = [];
                for (let i = 0; i < fresh.length; i += GRAPH_JOB_BATCH) {
                    const batch = fresh.slice(i, i + GRAPH_JOB_BATCH);
                    const jobId = this.newJobId();
                    db.prepare(`INSERT INTO graph_projection_jobs (job_id, source_record_ids_json, priority, projector_version, status, attempts, created_time, updated_time, session_id)
             VALUES (?, ?, ?, ?, 'pending', 0, ?, ?, ?)`).run(jobId, JSON.stringify(batch), priority, GRAPH_PROJECTOR_VERSION, now, now, sessionId ?? null);
                    for (const id of batch) {
                        db.prepare('INSERT OR REPLACE INTO graph_job_records (record_id, job_id) VALUES (?, ?)').run(id, jobId);
                    }
                    jobIds.push(jobId);
                }
                return { created: jobIds.length, jobIds };
            });
        }
        catch (err) {
            this.logger?.warn(`${TAG} 投影入队失败(忽略): ${err instanceof Error ? err.message : String(err)}`);
            return { created: 0, jobIds: [] };
        }
    }
    /**
     * 强制重投(计划 expiry-tiering R10 冻结契约 · 先行刀):
     * 抹掉 `graph_projected_records` 里这些记录的"已按当前版本投过"凭证,再按
     * 新蒸馏优先级入队——绕开 `projector_version` 的永久跳过,让"改了 L1 → 图谱跟随"
     * 有一条不依赖重启/周期 sweep 的纠正通道。
     *
     * **不动在途 `graph_job_records` 映射**(与上游 task_7.5 字面的一处刻意偏差,
     * 理由记入写面计划 findings):claim 在认领时才现读 L1 记录,在途 job 天然投的是
     * **改后**内容;若把映射一并删掉,同一次调用稍后再来一次就会绕过 PK 去重,
     * 堆出内容重叠的双 job——保留映射才是"重复调用不堆重 job"的构造性保证。
     *
     * 幂等:在途有 job → blocked 集吸收,`created=0`;job 已完成 → 凭证刚被
     * `complete` 写回,本方法再删再投,是合法的新重投而非堆积。
     */
    forceReprojectRecord(recordIds, sessionId) {
        if (!this.db || recordIds.length === 0)
            return { queued: 0, jobIds: [] };
        const ids = [...new Set(recordIds)];
        try {
            this.tx(() => {
                for (const chunk of chunkOf(ids)) {
                    const ph = chunk.map(() => '?').join(',');
                    this.db.prepare(`DELETE FROM graph_projected_records WHERE record_id IN (${ph})`).run(...chunk);
                }
            });
            const r = this.queueGraphProjectionDetailed(ids, GRAPH_PRIORITY_NEW, sessionId);
            return { queued: r.created, jobIds: r.jobIds };
        }
        catch (err) {
            this.logger?.warn(`${TAG} 强制重投入队失败(忽略): ${err instanceof Error ? err.message : String(err)}`);
            return { queued: 0, jobIds: [] };
        }
    }
    /**
     * 只抹“已投影”凭证，**不排队**（issue #16 关闭期防护）。
     *
     * 关闭期写路径不入队，但记录内容已经变了；而 `graph_projected_records` 只按
     * `record_id + projector_version` 记账、**不记内容版本** —— 不抹掉的话，重开后
     * `queueMissing` 会认为“这条投过了”而永不补，图谱就永久陈旧（只能靠人工
     * `memory_reproject`）。
     *
     * 不在这里入队：关闭期入队会造成“投了永不泵”的陈旧队列（与 `reprojectGraph`
     * 关闭时回零同源），重开时由 `queueMissing` 统一补。
     */
    invalidateProjected(recordIds) {
        if (!this.db || recordIds.length === 0)
            return;
        const ids = [...new Set(recordIds)];
        try {
            this.tx(() => {
                for (const chunk of chunkOf(ids)) {
                    const ph = chunk.map(() => '?').join(',');
                    this.db.prepare(`DELETE FROM graph_projected_records WHERE record_id IN (${ph})`).run(...chunk);
                }
            });
        }
        catch (err) {
            this.logger?.warn(`${TAG} 投影凭证失效失败(忽略): ${err instanceof Error ? err.message : String(err)}`);
        }
    }
    /**
     * 确定性边提案落库面(graph-write-plane R4 兜底支路):把"工具传入的显式边提案"
     * 当作一次确定性投影输入,经 `applyGraphProjection` **纯函数**校验后在同一事务内
     * 写回——不是裸 UPDATE graph_edges:validSources 硬校验、同 (from,relation) 换目标
     * 闭旧边的确定性支路、来源并集封顶,全部复用既有守门代码(R5 不变量由它保证)。
     *
     * 提案形态:两端节点按现有 name/type 重提(消歧合并会命中现有节点,不新铸实体),
     * 边 (from → to, relation) 携调用方给的 sourceRecordIds。claim 同款现读 L1:
     * allowedRecordIds = 命中的来源记录集,未命中的 id 会被纯函数整条拒掉(返回
     * ok:false, reason='dropped')——工具面传的"非现存 L1"在这里撞上硬校验,而非静默落库。
     */
    applyRelationProposal(opts) {
        const fail = (reason) => ({ ok: false, reason, closedEdgeIds: [], edgeIds: [], touchedNodeIds: [] });
        if (!this.db)
            return fail('graph-not-ready');
        const relation = String(opts.relation ?? '').trim();
        const sourceIds = [...new Set((opts.sourceRecordIds ?? []).map((s) => String(s).trim()).filter((s) => s.length > 0))];
        if (!opts.fromNodeId || !opts.toNodeId || opts.fromNodeId === opts.toNodeId)
            return fail('bad-nodes');
        if (!relation || sourceIds.length === 0)
            return fail('empty-relation-or-sources');
        try {
            return this.tx(() => {
                const { nodes, edges, concepts } = this.loadGraphInTx();
                const fromN = nodes.find((n) => n.id === opts.fromNodeId);
                const toN = nodes.find((n) => n.id === opts.toNodeId);
                const fromC = concepts.find((c) => c.id === opts.fromNodeId);
                const toC = concepts.find((c) => c.id === opts.toNodeId);
                const from = fromN ?? fromC;
                const to = toN ?? toC;
                if (!from || !to)
                    return fail('nodes-not-found');
                const records = this.loadRecordsInTx(sourceIds);
                if (records.length === 0)
                    return fail('sources-not-in-l1');
                const now = opts.now ?? new Date().toISOString();
                const idFactory = (prefix) => `${prefix}_${Date.now()}_${randomBytes(3).toString('hex')}`;
                // 端点重述:节点提案回述实体(保留其类型);概念端点回述进 concepts(定义原样带回)
                const result = {
                    reason: 'tool-explicit-proposal',
                    nodes: [
                        ...(fromN ? [{ ref: 'from', name: fromN.name, type: fromN.type, sourceRecordIds: sourceIds, status: 'active' }] : []),
                        ...(toN ? [{ ref: 'to', name: toN.name, type: toN.type, sourceRecordIds: sourceIds, status: 'active' }] : []),
                    ],
                    concepts: [
                        ...(fromC ? [{ ref: 'from', name: fromC.name, definition: fromC.definition, sourceRecordIds: sourceIds, status: 'active' }] : []),
                        ...(toC ? [{ ref: 'to', name: toC.name, definition: toC.definition, sourceRecordIds: sourceIds, status: 'active' }] : []),
                    ],
                    edges: [{ fromRef: 'from', toRef: 'to', relation, sourceRecordIds: sourceIds, status: 'active' }],
                };
                const statusBefore = new Map(edges.map((e) => [e.id, e.status]));
                const outcome = applyGraphProjection({
                    nodes,
                    edges,
                    records,
                    result,
                    allowedRecordIds: new Set(records.map((r) => r.id)),
                    now,
                    idFactory,
                });
                if (outcome.edgeIds.length === 0)
                    return fail('proposal-dropped-by-validator');
                const touchedNodes = nodes.filter((n) => outcome.nodeIds.includes(n.id));
                const touchedEdges = edges.filter((e) => outcome.edgeIds.includes(e.id));
                const touchedConcepts = concepts.filter((c) => outcome.conceptIds.includes(c.id));
                this.upsertTouchedInTx(touchedNodes, touchedEdges, touchedConcepts);
                const closedEdgeIds = touchedEdges
                    .filter((e) => e.status === 'superseded' && statusBefore.get(e.id) !== 'superseded')
                    .map((e) => e.id);
                const newEdgeIds = touchedEdges.filter((e) => e.status === 'active' && e.relation === relation).map((e) => e.id);
                this.logger?.info(`${TAG} 确定性边提案落库:${newEdgeIds.length} 边 active,${closedEdgeIds.length} 旧边 superseded(来源 ${sourceIds.length} 条,校验丢弃 ${outcome.dropped} 项)`);
                return {
                    ok: true,
                    closedEdgeIds,
                    edgeIds: newEdgeIds,
                    touchedNodeIds: touchedNodes.map((n) => n.id),
                };
            }, true);
        }
        catch (err) {
            this.logger?.warn(`${TAG} 确定性边提案失败(整体回滚): ${err instanceof Error ? err.message : String(err)}`);
            return fail('tx-error');
        }
    }
    /**
     * 记录被物理删除后，把两张**索引表**里指向它的行一并抹掉。
     *
     * 为什么必需（F19）：`graph_projected_records` 之前全仓**只增不减**。记录行删了而投影行还在，
     * 就留下两类静默问题：① 投影进度表里挂着一批查不到主人的 record_id；② 从快照**恢复**回来的
     * 记录因为投影行已存在而被当成“已投影”，**永远不会重投影**（检索图里就这么缺一条，不报错）。
     *
     * 只删索引行，**不动图节点/边**：节点是跨记录聚合出来的事实，归图自己的生命周期管。
     * 失败只 warn 并返回已删数——清理的既成事实不应被旁路索引拖挂。
     *
     * @param ids - 已被物理删除的记录 id。
     * @returns 从投影表删掉的行数。
     */
    forgetRecords(ids) {
        if (!this.db || ids.length === 0)
            return 0;
        const db = this.db;
        let removed = 0;
        try {
            // 分批：IN 列表不能无限长（与入队/去重查询同一个口径）
            for (let i = 0; i < ids.length; i += 500) {
                const chunk = ids.slice(i, i + 500);
                const ph = chunk.map(() => '?').join(',');
                db.prepare(`DELETE FROM graph_projected_records WHERE record_id IN (${ph})`).run(...chunk);
                const jobInfo = db.prepare(`DELETE FROM graph_job_records WHERE record_id IN (${ph})`).run(...chunk);
                removed += chunk.length;
                void jobInfo;
            }
            return removed;
        }
        catch (err) {
            this.logger?.warn(`${TAG} 图索引遗录清理失败(忽略): ${err instanceof Error ? err.message : String(err)}`);
            return removed;
        }
    }
    /**
     * 取下一个可执行 job 并置 running(attempts +1):只认当前 projectorVersion,
     * attempts 封顶与退避窗口在 WHERE 里过滤;来源全缺失 → job 判 dead 返 null
     * (不可重试不抛)。部分缺失时 job 收缩到真实存在的记录子集。
     */
    claimNext() {
        if (!this.db)
            return null;
        try {
            const db = this.db;
            const nowMs = Date.now();
            const nowIso = new Date(nowMs).toISOString();
            return this.tx(() => {
                const row = db
                    .prepare(`SELECT * FROM graph_projection_jobs
             WHERE projector_version = ? AND attempts < ?
               AND status IN ('pending', 'failed')
               AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
             ORDER BY priority DESC, created_time ASC LIMIT 1`)
                    .get(GRAPH_PROJECTOR_VERSION, GRAPH_JOB_TRANSIENT_MAX_ATTEMPTS, nowMs);
                if (!row)
                    return null;
                db.prepare(`UPDATE graph_projection_jobs SET status = 'running', attempts = attempts + 1, error = NULL, updated_time = ? WHERE job_id = ?`).run(nowIso, row.job_id);
                const job = rowToJob({ ...row, status: 'running', attempts: row.attempts + 1, error: null });
                const records = this.loadRecordsInTx(job.sourceRecordIds);
                if (records.length === 0) {
                    // 来源全缺失:判 dead-不可重试,放掉 mapping 占位(不抛错)
                    db.prepare(`UPDATE graph_projection_jobs SET status = 'dead', error = ?, updated_time = ? WHERE job_id = ?`).run('来源记录已全部删除', nowIso, row.job_id);
                    db.prepare('DELETE FROM graph_job_records WHERE job_id = ?').run(row.job_id);
                    return null;
                }
                if (records.length < job.sourceRecordIds.length) {
                    // 部分缺失:job 收缩到真实存在的来源(缺失部分无法回溯,不参与校验)
                    const keep = new Set(records.map((r) => r.id));
                    job.sourceRecordIds = job.sourceRecordIds.filter((id) => keep.has(id));
                    db.prepare('UPDATE graph_projection_jobs SET source_record_ids_json = ?, updated_time = ? WHERE job_id = ?').run(JSON.stringify(job.sourceRecordIds), nowIso, row.job_id);
                }
                return { job, records };
            });
        }
        catch (err) {
            this.logger?.warn(`${TAG} claim 投影任务失败(本轮跳过): ${err instanceof Error ? err.message : String(err)}`);
            return null;
        }
    }
    /**
     * 下一次图谱泵应该被唤醒的时刻(#81):与 `claimNext()` 同一 WHERE。
     * - 有可立即认领的行(pending,或 failed 且 next_attempt_at IS NULL/<=now)→ 返回 `now`;
     * - 否则只剩 failed 退避中的行 → 返回 `MIN(next_attempt_at)`;
     * - 无候选行(空队列 / 仅 dead / attempts 已封顶)→ `null`。
     * 只读,不改状态;查询失败按无候选(null)处理,不影响主流程。
     */
    nextWakeAt(now = Date.now()) {
        if (!this.db)
            return null;
        try {
            const db = this.db;
            const ready = db
                .prepare(`SELECT 1 AS ok FROM graph_projection_jobs
           WHERE projector_version = ? AND attempts < ?
             AND status IN ('pending', 'failed')
             AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
           LIMIT 1`)
                .get(GRAPH_PROJECTOR_VERSION, GRAPH_JOB_TRANSIENT_MAX_ATTEMPTS, now);
            if (ready)
                return now;
            const row = db
                .prepare(`SELECT MIN(next_attempt_at) AS at FROM graph_projection_jobs
           WHERE projector_version = ? AND attempts < ?
             AND status IN ('pending', 'failed')`)
                .get(GRAPH_PROJECTOR_VERSION, GRAPH_JOB_TRANSIENT_MAX_ATTEMPTS);
            return typeof row?.at === 'number' && Number.isFinite(row.at) ? row.at : null;
        }
        catch (err) {
            this.logger?.warn(`${TAG} nextWakeAt 查询失败(本轮不排唤醒): ${err instanceof Error ? err.message : String(err)}`);
            return null;
        }
    }
    /**
     * 提交投影结果(单事务,BEGIN IMMEDIATE):读全图 scope → 纯函数 apply(硬
     * 校验)→ 写回 touched 行 → job 置 completed + 登记已投影记录 + 放掉 mapping。
     * job 非 running 态(已完成/已 dead/已回收)一律幂等 no-op;任何一步抛错整体
     * 回滚,不留半写。
     *
     * 返回 touched 节点中 active/disputed 的那批(写面向量收尾的输入,G-vec 缺陷修):
     * 调用方只关心"哪些节点刚被写活",向量补算失败不回滚投影——返回值不参与控制流。
     */
    complete(jobId, result, opts) {
        if (!this.db)
            return { nodes: [], concepts: [] };
        let touchedVec = { nodes: [], concepts: [] };
        try {
            const db = this.db;
            const now = opts?.now ?? new Date().toISOString();
            const idFactory = opts?.idFactory ?? ((prefix) => `${prefix}_${Date.now()}_${randomBytes(3).toString('hex')}`);
            this.tx(() => {
                const row = db.prepare('SELECT * FROM graph_projection_jobs WHERE job_id = ?').get(jobId);
                if (!row)
                    return;
                if (row.status !== 'running')
                    return; // 幂等:completed/dead/回收中的重复提交无害跳过
                const wanted = parseJsonSafe(row.source_record_ids_json, []);
                const records = this.loadRecordsInTx(wanted);
                const { nodes, edges, concepts } = this.loadGraphInTx();
                const outcome = applyGraphProjection({
                    nodes,
                    edges,
                    concepts,
                    records,
                    result,
                    allowedRecordIds: new Set(records.map((r) => r.id)),
                    now,
                    idFactory,
                });
                const touchedNodes = nodes.filter((n) => outcome.nodeIds.includes(n.id));
                const touchedEdges = edges.filter((e) => outcome.edgeIds.includes(e.id));
                const touchedConcepts = concepts.filter((c) => outcome.conceptIds.includes(c.id));
                this.upsertTouchedInTx(touchedNodes, touchedEdges, touchedConcepts);
                // 写面收尾的输入(只递交落库后的 active/disputed 行):墓碑不需要向量,
                // 读侧向量检索本就按状态闸过滤陈旧向量行。概念与节点同理(task_13)。
                touchedVec = {
                    nodes: touchedNodes.filter((n) => n.status === 'active' || n.status === 'disputed'),
                    concepts: touchedConcepts.filter((c) => c.status === 'active' || c.status === 'disputed'),
                };
                db.prepare(`UPDATE graph_projection_jobs SET status = 'completed', error = NULL, updated_time = ? WHERE job_id = ?`).run(now, jobId);
                for (const id of wanted) {
                    db.prepare('INSERT OR REPLACE INTO graph_projected_records (record_id, projector_version) VALUES (?, ?)').run(id, GRAPH_PROJECTOR_VERSION);
                }
                db.prepare('DELETE FROM graph_job_records WHERE job_id = ?').run(jobId);
                if (outcome.dropped > 0) {
                    this.logger?.warn(`${TAG} 投影校验丢弃 ${outcome.dropped} 条无来源/非法提案(job=${jobId})`);
                }
                this.logger?.info(`${TAG} 投影完成(job=${jobId},来源 ${wanted.length} 条 → 节点 ${touchedNodes.length} / 边 ${touchedEdges.length} / 概念 ${touchedConcepts.length})`);
            }, true);
        }
        catch (err) {
            // 提交失败:job 仍在 running 态,下次启动 recoverRunning 回收重投
            this.logger?.warn(`${TAG} 投影提交失败(待启动回收重投): ${err instanceof Error ? err.message : String(err)}`);
        }
        return touchedVec;
    }
    /**
     * 投影失败收尾:attempts 已在 claim 时 +1——根据错误分类选不同封顶:
     * - 永久错误(校验/解析):attempts >= GRAPH_JOB_MAX_ATTEMPTS(3) → dead
     * - 瞬态错误(aborted/timeout/网络):attempts >= GRAPH_JOB_TRANSIENT_MAX_ATTEMPTS(6) → dead
     * dead 放掉 mapping(允许下次 backfill 重新入队);未封顶转 failed + 指数退避。
     */
    fail(jobId, error, opts) {
        if (!this.db)
            return;
        try {
            const db = this.db;
            const nowMs = Date.now();
            const nowIso = new Date(nowMs).toISOString();
            const cap = opts?.transient ? GRAPH_JOB_TRANSIENT_MAX_ATTEMPTS : GRAPH_JOB_MAX_ATTEMPTS;
            this.tx(() => {
                const row = db.prepare('SELECT attempts FROM graph_projection_jobs WHERE job_id = ?').get(jobId);
                if (!row)
                    return;
                if (row.attempts >= cap) {
                    db.prepare(`UPDATE graph_projection_jobs SET status = 'dead', error = ?, updated_time = ? WHERE job_id = ?`).run(error.slice(0, 500), nowIso, jobId);
                    db.prepare('DELETE FROM graph_job_records WHERE job_id = ?').run(jobId);
                    this.logger?.warn(`${TAG} 投影任务达重试上限(${opts?.transient ? '瞬态' : '永久'}cap=${cap}),标记 dead(job=${jobId}): ${error.slice(0, 200)}`);
                }
                else {
                    const backoffMs = GRAPH_JOB_BACKOFF_BASE_MS * 2 ** (row.attempts - 1);
                    db.prepare(`UPDATE graph_projection_jobs SET status = 'failed', error = ?, next_attempt_at = ?, updated_time = ? WHERE job_id = ?`).run(error.slice(0, 500), nowMs + backoffMs, nowIso, jobId);
                }
            });
        }
        catch (err) {
            this.logger?.warn(`${TAG} 投影失败收尾异常(忽略): ${err instanceof Error ? err.message : String(err)}`);
        }
    }
    /** 启动回收:上次进程退出时卡在 running 的 job 放回 pending(dispose 缝不永久卡批)。 */
    recoverRunning() {
        if (!this.db)
            return 0;
        try {
            const r = this.db
                .prepare(`UPDATE graph_projection_jobs SET status = 'pending', updated_time = ? WHERE status = 'running'`)
                .run(new Date().toISOString());
            const n = Number(r.changes ?? 0);
            if (n > 0)
                this.logger?.info(`${TAG} 启动回收 ${n} 个 running 投影任务 → pending`);
            return n;
        }
        catch {
            return 0;
        }
    }
    /** 最近 job 列表(诊断/面板用;未就绪返回空)。 */
    listJobs(limit = 50) {
        if (!this.db)
            return [];
        try {
            return this.db
                .prepare('SELECT * FROM graph_projection_jobs ORDER BY created_time DESC LIMIT ?')
                .all(limit).map(rowToJob);
        }
        catch {
            return [];
        }
    }
    /**
     * 存量补投影:从未投影(当前版本)且无在途 mapping 的 L1 记录里按创建时间
     * 升序取最多 limit 条分片入队(优先级 GRAPH_PRIORITY_BACKFILL,恒低于新蒸馏)。
     * 返回新建 job 数。
     */
    queueMissing(limit) {
        if (!this.db || limit <= 0)
            return 0;
        try {
            const rows = this.db
                .prepare(`SELECT r.record_id FROM l1_records r
           WHERE NOT EXISTS (SELECT 1 FROM graph_projected_records p WHERE p.record_id = r.record_id AND p.projector_version = ?)
             AND NOT EXISTS (SELECT 1 FROM graph_job_records m WHERE m.record_id = r.record_id)
           ORDER BY r.created_time ASC LIMIT ?`)
                .all(GRAPH_PROJECTOR_VERSION, Math.min(limit, 9000));
            return this.queueGraphProjection(rows.map((r) => r.record_id), GRAPH_PRIORITY_BACKFILL);
        }
        catch (err) {
            this.logger?.warn(`${TAG} 存量补投影扫描失败(本轮跳过): ${err instanceof Error ? err.message : String(err)}`);
            return 0;
        }
    }
    /**
     * 尚未投影（当前版本）且无在途 mapping 的 L1 条数。
     *
     * 面板“首次开启投影大概要花多少”的分母（issue #16）：本方法必须与 `queueMissing`
     * 用**同一段 WHERE** —— 两处口径一旦分叉，面板报的数字就不是实际会被拉起的量。
     * 只读聚合，不写库。
     */
    countMissing() {
        if (!this.db)
            return 0;
        try {
            const row = this.db
                .prepare(`SELECT COUNT(*) AS n FROM l1_records r
           WHERE NOT EXISTS (SELECT 1 FROM graph_projected_records p WHERE p.record_id = r.record_id AND p.projector_version = ?)
             AND NOT EXISTS (SELECT 1 FROM graph_job_records m WHERE m.record_id = r.record_id)`)
                .get(GRAPH_PROJECTOR_VERSION);
            return Number(row?.n ?? 0);
        }
        catch {
            return 0;
        }
    }
    // ============================
    // 删除传播(B10)
    // ============================
    /**
     * 删除传播(L1 批量删除后的惰性墓碑):来源在 L1 已全部不存在的 active/disputed
     * 节点与边标 archived(保留行,expand 可见墓碑)。挂在 MemoryDb.deleteL1Batch
     * 之后;按 L1 存活集判定(而非本次删除集合),跨多次删除与历史孤儿一并收敛。
     */
    markSourcesDeleted(deletedIds) {
        if (!this.db || deletedIds.length === 0)
            return;
        try {
            const { nodes, edges, concepts } = this.loadGraph();
            // 候选来源全集 → L1 存活点查(chunked IN):有任一来源存活即不标
            const sourceIds = new Set();
            for (const n of nodes)
                for (const id of n.sourceRecordIds)
                    sourceIds.add(id);
            for (const e of edges)
                for (const id of e.sourceRecordIds)
                    sourceIds.add(id);
            for (const c of concepts)
                for (const id of c.sourceRecordIds)
                    sourceIds.add(id);
            if (sourceIds.size === 0)
                return;
            const alive = new Set();
            for (const chunk of chunkOf([...sourceIds])) {
                const ph = chunk.map(() => '?').join(',');
                for (const row of this.db
                    .prepare(`SELECT record_id FROM l1_records WHERE record_id IN (${ph})`)
                    .all(...chunk)) {
                    alive.add(row.record_id);
                }
            }
            const dead = (ids) => ids.length > 0 && ids.every((id) => !alive.has(id));
            const now = new Date().toISOString();
            const deadNodes = nodes.filter((n) => (n.status === 'active' || n.status === 'disputed') && dead(n.sourceRecordIds));
            const deadEdges = edges.filter((e) => (e.status === 'active' || e.status === 'disputed') && dead(e.sourceRecordIds));
            const deadConcepts = concepts.filter((c) => (c.status === 'active' || c.status === 'disputed') && dead(c.sourceRecordIds));
            if (deadNodes.length === 0 && deadEdges.length === 0 && deadConcepts.length === 0)
                return;
            this.tx(() => {
                for (const n of deadNodes) {
                    this.db.prepare(`UPDATE graph_nodes SET status = 'archived', updated_time = ? WHERE node_id = ?`).run(now, n.id);
                }
                for (const e of deadEdges) {
                    this.db.prepare(`UPDATE graph_edges SET status = 'archived', updated_time = ? WHERE edge_id = ?`).run(now, e.id);
                }
                for (const c of deadConcepts) {
                    this.db.prepare(`UPDATE graph_concepts SET status = 'archived', updated_time = ? WHERE concept_id = ?`).run(now, c.id);
                }
            });
            this.logger?.info(`${TAG} 删除传播:${deadNodes.length} 节点 / ${deadEdges.length} 边 / ${deadConcepts.length} 概念来源已全部删除,标 archived`);
        }
        catch (err) {
            this.logger?.warn(`${TAG} 删除传播失败(忽略): ${err instanceof Error ? err.message : String(err)}`);
        }
    }
    /**
     * 退场传播(计划 expiry-tiering R9 冻结契约 · 先行刀):软删/取代后的图谱
     * 来源活性重算清扫。
     *
     * 与 `markSourcesDeleted` 的分野:那边判"来源 row 是否还活着",对软删(主表行
     * 一直在)结构性失效;这边判"来源是否全部处于**退场态**"——即
     * `classifyValidity` ∈ {superseded, retired}。退场判据单源在 validity 层,
     * 本方不再自写一份 valid_to/marker 比较(写面计划约束 §4)。
     *
     * 重算式 sweep(不是逐条事件改写):每次按当前 L1 全量判定候选节点/边,
     * 双向收敛——
     * - active/disputed 且来源全部退场(含 row 消失)→ `archived` 墓碑(保留行,
     *   expand 可见,与物理删传播同落库形态);
     * - archived 且来源全部复活(row 存在且非退场态)→ 回 `active`(restore 的回药;
     *   被物理删清空来源的永不满 足此条,不会误复活)。
     *
     * `changedIds` 只作早退与诊断日志的口径,不参与判定(判定面 = 全图来源集)。
     */
    markSourcesRetired(changedIds) {
        if (!this.db || changedIds.length === 0)
            return;
        try {
            const { nodes, edges, concepts } = this.loadGraph();
            const sourceIds = new Set();
            for (const n of nodes)
                for (const id of n.sourceRecordIds)
                    sourceIds.add(id);
            for (const e of edges)
                for (const id of e.sourceRecordIds)
                    sourceIds.add(id);
            for (const c of concepts)
                for (const id of c.sourceRecordIds)
                    sourceIds.add(id);
            if (sourceIds.size === 0)
                return;
            // 现读 L1 行(含已退场软删行——主表行一直在,差别在 marker);
            // 列形状按 l1SelectCols 同款容缺(独立测试夹具/旧库可能没有时间增强列)。
            const now = Date.now();
            const byId = new Map();
            for (const chunk of chunkOf([...sourceIds])) {
                const ph = chunk.map(() => '?').join(',');
                for (const r of this.db
                    .prepare(`SELECT ${l1SelectCols(this.db)} FROM l1_records WHERE record_id IN (${ph})`)
                    .all(...chunk)) {
                    byId.set(String(r.record_id), rowToRecord(r));
                }
            }
            /** 单条来源是否处于退场态:row 消失也算(与物理删传播同口径,宁保守勿复活)。 */
            const exited = (id) => {
                const rec = byId.get(id);
                if (!rec)
                    return true;
                const state = classifyValidity({
                    marker: readSupersedeMarker(rec.metadata),
                    persistence: rec.persistence,
                    validTo: rec.validTo,
                    validToSource: validToSourceOf(rec.metadata),
                    now,
                });
                return isExitedState(state);
            };
            const allExited = (ids) => ids.length > 0 && ids.every(exited);
            const allRevived = (ids) => ids.length > 0 && ids.every((id) => byId.has(id) && !exited(id));
            const toArchive = nodes.filter((n) => (n.status === 'active' || n.status === 'disputed') && allExited(n.sourceRecordIds));
            const toArchiveEdges = edges.filter((e) => (e.status === 'active' || e.status === 'disputed') && allExited(e.sourceRecordIds));
            const toArchiveConcepts = concepts.filter((c) => (c.status === 'active' || c.status === 'disputed') && allExited(c.sourceRecordIds));
            const toRevive = nodes.filter((n) => n.status === 'archived' && allRevived(n.sourceRecordIds));
            const toReviveEdges = edges.filter((e) => e.status === 'archived' && allRevived(e.sourceRecordIds));
            const toReviveConcepts = concepts.filter((c) => c.status === 'archived' && allRevived(c.sourceRecordIds));
            if (toArchive.length + toArchiveEdges.length + toArchiveConcepts.length +
                toRevive.length + toReviveEdges.length + toReviveConcepts.length ===
                0)
                return;
            const nowIso = new Date(now).toISOString();
            this.tx(() => {
                for (const n of toArchive) {
                    this.db.prepare(`UPDATE graph_nodes SET status = 'archived', updated_time = ? WHERE node_id = ?`).run(nowIso, n.id);
                }
                for (const e of toArchiveEdges) {
                    this.db.prepare(`UPDATE graph_edges SET status = 'archived', updated_time = ? WHERE edge_id = ?`).run(nowIso, e.id);
                }
                for (const c of toArchiveConcepts) {
                    this.db.prepare(`UPDATE graph_concepts SET status = 'archived', updated_time = ? WHERE concept_id = ?`).run(nowIso, c.id);
                }
                for (const n of toRevive) {
                    this.db.prepare(`UPDATE graph_nodes SET status = 'active', updated_time = ? WHERE node_id = ?`).run(nowIso, n.id);
                }
                for (const e of toReviveEdges) {
                    this.db.prepare(`UPDATE graph_edges SET status = 'active', updated_time = ? WHERE edge_id = ?`).run(nowIso, e.id);
                }
                for (const c of toReviveConcepts) {
                    this.db.prepare(`UPDATE graph_concepts SET status = 'active', updated_time = ? WHERE concept_id = ?`).run(nowIso, c.id);
                }
            });
            this.logger?.info(`${TAG} 退场传播(重算清扫):${toArchive.length + toArchiveEdges.length + toArchiveConcepts.length} 项标 archived,` +
                `${toRevive.length + toReviveEdges.length + toReviveConcepts.length} 项复活(触发记录 ${changedIds.length} 条)`);
        }
        catch (err) {
            this.logger?.warn(`${TAG} 退场传播失败(忽略): ${err instanceof Error ? err.message : String(err)}`);
        }
    }
    /**
     * §C 矛盾冻结:把图谱的 `disputed` 状态**同步**到给定冲突集。
     *
     * 为什么是"同步"而不是"标记":裁决会**撤销**争议。只做单向标记的话,
     * 一对已被人工裁决的对,其节点会永远停在 `disputed`——那是**派生投影在说谎**。
     * 图谱是本仓库反复确认的 L1 **派生投影**,派生字段就必须**由当前事实重算**,
     * 而不是靠一串增量事件累积(后者一旦漏一次就永久跑偏)。
     *
     * 判据(与 {@link markSourcesDeleted} 方向相反:那边问"来源是否**全部**消失",
     * 这边问"来源是否**命中**冲突集",命中一条即存疑):
     * - `active` 且来源命中冲突集 → `disputed`
     * - `disputed` 且来源**不**命中冲突集 → 复原为 `active`
     * - `archived` 墓碑两边都不动(墓碑是删除传播的产物,与争议无关)
     *
     * @returns 本次标记 / 复原的节点数。
     */
    syncDisputed(disputedRecordIds) {
        if (!this.db)
            return { marked: 0, cleared: 0 };
        try {
            const hit = new Set(disputedRecordIds);
            const now = new Date().toISOString();
            const graph = this.loadGraph();
            const nodes = graph.nodes;
            const concepts = graph.concepts;
            const toMark = nodes.filter((n) => n.status === 'active' && n.sourceRecordIds.some((id) => hit.has(id)));
            // 冲突集为空 = 队列里没有未裁决对 → 所有 disputed 都该复原
            const toClear = nodes.filter((n) => n.status === 'disputed' && !n.sourceRecordIds.some((id) => hit.has(id)));
            // 概念与节点同口径:派生投影说谎是一视同仁的(task_13)
            const toMarkConcepts = concepts.filter((c) => c.status === 'active' && c.sourceRecordIds.some((id) => hit.has(id)));
            const toClearConcepts = concepts.filter((c) => c.status === 'disputed' && !c.sourceRecordIds.some((id) => hit.has(id)));
            if (toMark.length === 0 && toClear.length === 0 && toMarkConcepts.length === 0 && toClearConcepts.length === 0)
                return { marked: 0, cleared: 0 };
            this.tx(() => {
                for (const n of toMark) {
                    this.db.prepare(`UPDATE graph_nodes SET status = 'disputed', updated_time = ? WHERE node_id = ?`).run(now, n.id);
                }
                for (const n of toClear) {
                    this.db.prepare(`UPDATE graph_nodes SET status = 'active', updated_time = ? WHERE node_id = ?`).run(now, n.id);
                }
                for (const c of toMarkConcepts) {
                    this.db.prepare(`UPDATE graph_concepts SET status = 'disputed', updated_time = ? WHERE concept_id = ?`).run(now, c.id);
                }
                for (const c of toClearConcepts) {
                    this.db.prepare(`UPDATE graph_concepts SET status = 'active', updated_time = ? WHERE concept_id = ?`).run(now, c.id);
                }
            });
            this.logger?.info(`${TAG} 矛盾冻结同步:${toMark.length} 节点标 disputed,${toClear.length} 节点复原 active`);
            return { marked: toMark.length, cleared: toClear.length };
        }
        catch (err) {
            this.logger?.warn(`${TAG} 冻结状态同步失败(忽略): ${err instanceof Error ? err.message : String(err)}`);
            return { marked: 0, cleared: 0 };
        }
    }
    /**
     * 重建前的规模读数(v0.26.58 A 刀的 `rebuild_preview`:只读,供人确认要清掉多少)。
     * 六表行数一次取齐;表缺失/异常各自回零,不影响其余。
     */
    countsForRebuild() {
        const zero = { nodes: 0, edges: 0, concepts: 0, jobs: 0, projected: 0 };
        if (!this.db)
            return zero;
        const db = this.db;
        const one = (sql) => {
            try {
                return numberOr(db.prepare(sql).get());
            }
            catch {
                return 0;
            }
        };
        return {
            nodes: one('SELECT COUNT(*) n FROM graph_nodes'),
            edges: one('SELECT COUNT(*) n FROM graph_edges'),
            concepts: one('SELECT COUNT(*) n FROM graph_concepts'),
            jobs: one('SELECT COUNT(*) n FROM graph_projection_jobs'),
            projected: one('SELECT COUNT(*) n FROM graph_projected_records'),
        };
    }
    /**
     * 存量清扫的存储缝(v0.26.58 B 刀):单事务内 load 全图 → 纯函数
     * {@link sweepStockGraph} → 写回 touched/archived 行,并删掉归档节点的向量行。
     *
     * 为什么必须删向量:`searchNodesByVector` 走 vec0 KNN 命中后**只查节点存在、不看
     * 状态**(概念路 `searchConceptsByVector` 有状态闸,节点路缺——两路口径分叉的真缺陷,
     * 见 v0.26.58 修复),留着向量行,归档节点仍会被召回注入捞回来,清扫就白做。
     *
     * 与 complete() 同规:LLM 与嵌入永不进事务缝;本方法纯 SQL,幂等(再跑一次无命中)。
     *
     * @param dryRun - 只算不改(默认 true):返回同一份报告供人先看规模,确认后再落库。
     * @param now - ISO 时间戳,缺省取当前时间。
     * @returns 清扫报告(节点/概念计数与 id 清单)。
     */
    sweepStock(opts = {}) {
        const reportOf = (nodes, concepts) => sweepStockGraph({ nodes, concepts, now: opts.now ?? new Date().toISOString() });
        if (!this.db)
            return reportOf([], []);
        if (opts.dryRun !== false) {
            // 只读预演:loadGraph 的副本被纯函数就地变异,但不写回——副本随作用域丢弃。
            const { nodes, concepts } = this.loadGraph();
            return reportOf(nodes, concepts);
        }
        let result = reportOf([], []);
        try {
            this.tx(() => {
                const { nodes, concepts } = this.loadGraphInTx();
                result = reportOf(nodes, concepts);
                const touched = new Set(result.touchedIds);
                const archived = new Set(result.archivedIds);
                const touchedConcepts = new Set(result.touchedConceptIds);
                this.upsertTouchedInTx(nodes.filter((n) => touched.has(n.id) || archived.has(n.id)), [], concepts.filter((c) => touchedConcepts.has(c.id)));
                // 归档节点退出向量表。**必须按全表 archived 清,而不是只删本轮新归档的**:
                // 线上实测 430 个归档节点里 222 个仍躺着向量行——它们是历史 delete/merge/旧版
                // 归档留下的,只删本轮那 16 个等于漏掉 93%。语义要闭合:看不见的人不该留在索引里。
                const archivedAll = nodes.filter((n) => n.status === 'archived').map((n) => n.id);
                if (archivedAll.length > 0) {
                    const inVec = new Set(this.listNodeVectorIds());
                    const stale = archivedAll.filter((id) => inVec.has(id));
                    if (stale.length > 0) {
                        this.deleteNodeVectors(stale);
                        result.vecRowsPruned = stale.length;
                    }
                }
            });
            this.logger?.info(`${TAG} 存量清扫落库:归档 ${result.bareRoleArchived} / place 改名 ${result.placeRenamed}` +
                `(改不动 ${result.placeUnrenamed}) / 别名剔除 ${result.aliasesPruned} / key 归一 ${result.factsRenamed}` +
                ` / 状态重建 ${result.statesRebuilt}(扫 ${result.scanned} 节点,概念重复组 ${result.conceptDups})` +
                (result.vecRowsPruned ? ` / 顺带清掉归档向量残留 ${result.vecRowsPruned} 行` : ''));
        }
        catch (err) {
            this.logger?.warn(`${TAG} 存量清扫失败(整体回滚): ${err instanceof Error ? err.message : String(err)}`);
            return reportOf([], []);
        }
        return result;
    }
    /**
     * 图谱级重置(v0.26.58 A 刀):六张图谱域表 + 两张向量表清空,再由调用方
     * 走 `queueMissing` 从 L1 全量重投。**只作废派生投影,不碰 l1_records**。
     *
     * 为什么需要单独一个方法:`resetAll()` 的既有语义是「L1 全库重建时顺带作废」,
     * 调用点只有 `clearL1()`;图谱侧需要一条不动事实源的重建通道(spec §G「图谱可
     * drop 重造」的操作化)。向量表也在这里清:rebuild 后逐批投影会经
     * `writeNodeVectorsAfterComplete` 补回,留着旧行反而会让归档/消失的 id 被召回。
     *
     * @returns 清理前各表的行数(诊断留痕;失败返回全零并已 warn)。
     */
    resetGraphOnly() {
        const zero = { nodes: 0, edges: 0, concepts: 0, jobs: 0, projected: 0 };
        if (!this.db)
            return zero;
        const db = this.db;
        try {
            const counts = () => ({
                nodes: numberOr(db.prepare('SELECT COUNT(*) n FROM graph_nodes').get()),
                edges: numberOr(db.prepare('SELECT COUNT(*) n FROM graph_edges').get()),
                concepts: numberOr(db.prepare('SELECT COUNT(*) n FROM graph_concepts').get()),
                jobs: numberOr(db.prepare('SELECT COUNT(*) n FROM graph_projection_jobs').get()),
                projected: numberOr(db.prepare('SELECT COUNT(*) n FROM graph_projected_records').get()),
            });
            const before = counts();
            this.tx(() => {
                for (const table of ['graph_nodes', 'graph_edges', 'graph_concepts', 'graph_projection_jobs', 'graph_job_records', 'graph_projected_records']) {
                    db.exec(`DELETE FROM ${table}`);
                }
                // 向量表可选:未就绪(vec0 缺失)时不存在,吞掉不影响主清理
                for (const table of ['graph_node_vec', 'graph_concept_vec']) {
                    try {
                        db.exec(`DELETE FROM ${table}`);
                    }
                    catch {
                        /* 向量表缺席 = 向量路本就停用 */
                    }
                }
            });
            this.logger?.info(`${TAG} 图谱级重置完成(凭证与派生行全清,等待从 L1 重投):${JSON.stringify(before)}`);
            return before;
        }
        catch (err) {
            this.logger?.warn(`${TAG} 图谱级重置失败(未清理): ${err instanceof Error ? err.message : String(err)}`);
            return zero;
        }
    }
    /** 清空全部图谱数据(L1 重建时调用——图谱是 L1 的投影,记录清空即图谱作废)。 */
    resetAll() {
        if (!this.db)
            return;
        try {
            this.tx(() => {
                for (const table of ['graph_nodes', 'graph_edges', 'graph_concepts', 'graph_projection_jobs', 'graph_job_records', 'graph_projected_records']) {
                    this.db.exec(`DELETE FROM ${table}`);
                }
            });
        }
        catch (err) {
            this.logger?.warn(`${TAG} 图谱清空失败(忽略): ${err instanceof Error ? err.message : String(err)}`);
        }
    }
}
