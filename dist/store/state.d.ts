import type { MemoryFamily, MemoryLogger } from '../types.js';
import type { OutputLanguage } from '../language.js';
export interface MemoryState {
    /** 上次 L1 抽取时间(epoch ms)。 */
    lastExtractAt: number;
    /** 上次 L1 抽取得到的最后一个情境名(情境连续性用)。 */
    lastSceneName: string;
    /** L1 累计抽取条数。 */
    totalExtracted: number;
    /** 自上次 L2 整合以来的新记忆数。 */
    newMemoriesSinceL2: number;
    /** 上次 L2 整合时间。 */
    lastL2At: number;
    /** 自上次 L3 蒸馏以来的新记忆数。 */
    memoriesSinceL3: number;
    /** 上次 L3 蒸馏时间。 */
    lastL3At: number;
    /** L3 是否已生成过(冷启动判定)。 */
    hasPersona: boolean;
    /** L2 输出请求的 L3 更新原因([PERSONA_UPDATE_REQUEST])。 */
    personaRequestedReason?: string;
    /**
     * 存量语言重蒸馏写回后的脏标：强制下一次常规管线重跑该族 L2 / L3，
     * 不受 minNewMemories / interval 阈值限制。成功消费后清除；失败保留待重试。
     */
    l2Dirty?: boolean;
    l3Dirty?: boolean;
    /** 触发脏标的目标语言（L2/L3 据此产出目标语言，不依赖配置为显式语言）。 */
    dirtyLanguage?: OutputLanguage;
}
export declare function defaultState(): MemoryState;
export declare class StateStore {
    private readonly file;
    private readonly logger?;
    private buckets;
    private migrated;
    /** 只读降级原因(非空 = 拒绝加载且禁止回写)。 */
    private degradedReason;
    private saveBlockedLogged;
    /** 本进程上次成功写入的磁盘内容(紧凑 JSON);并发冲突判据。 */
    private lastPersisted;
    constructor(file: string, logger?: MemoryLogger | undefined);
    /**
     * 只读降级原因(undefined = 正常)。
     *
     * 降级时 `forFamily` 仍返回默认空态——记忆功能继续可用(只是丢 checkpoint),
     * 但**绝不回写**,以免把用户磁盘上那份读不懂/已损坏的文件洗掉。
     */
    get degraded(): string | undefined;
    load(): Promise<void>;
    /** v1 → v2 迁移发生时为 true(调用方记日志/落盘)。 */
    get didMigrate(): boolean;
    /** 取某族的 checkpoint(活引用——改字段后 save 生效)。 */
    forFamily(family: MemoryFamily): MemoryState;
    /**
     * 重建用:两族 checkpoint 重置为默认值。
     * 必须原地突变(Object.assign)——runner.states 等处持有桶对象的活引用,
     * 换新对象会让引用指向已废弃的桶,后续计数写到内存孤儿上。
     */
    reset(): void;
    save(): Promise<void>;
    static pathFor(dataDir: string): string;
}
