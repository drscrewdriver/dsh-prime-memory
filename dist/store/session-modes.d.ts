import type { MemoryLogger, MemoryMode } from '../types.js';
import { type OutputLanguage } from '../language.js';
export declare function isMemoryMode(v: unknown): v is MemoryMode;
/** 合法角 id 判定(锁域只认 8 角;general 是兜底值不是角,不可锁定)。 */
export declare function isWingCorner(v: unknown): v is string;
export declare class SessionModeStore {
    private readonly logger?;
    private readonly file;
    private readonly entries;
    private readonly loaded;
    /** 新会话默认注入覆盖（undefined = 跟随全局）。由 applyBootMode 设置。 */
    private _defaultRecall;
    private persistFailed;
    /** 只读降级原因(undefined = 正常):非空时内存态照常生效,但停止回写。 */
    private degraded;
    private degradedLogged;
    /** 本进程上次成功写入的磁盘内容(紧凑 JSON);并发冲突判据:磁盘与它不同 = 别人写过。 */
    private lastPersisted;
    /** 档位切换回调(index.ts 装配 runner 的同步动作:切片落袋/挂起,ADR-0003)。 */
    private onModeChange?;
    /** 串行化持久化写(避免并发原子写撞临时文件名)。 */
    private writeChain;
    constructor(dataDir: string, defaultMode: MemoryMode, logger?: MemoryLogger | undefined);
    /** 当前默认档（新会话未显式设置时的回落值）。 */
    get default(): MemoryMode;
    private _defaultMode;
    /** 由 applyBootMode 调用：设置新会话默认档位。 */
    setDefaultMode(mode: MemoryMode): void;
    /** 由 applyBootMode 调用：设置新会话默认注入覆盖。 */
    setDefaultRecall(recall: boolean | undefined): void;
    /**
     * 载入持久化映射(index.ts 启动时 await;失败降级内存态)。
     *
     * **读侧分类**(文件层加固 T2):缺失合法;损坏/不可读 → 告警 + 只读降级;
     * 未知版本 → **仍按当前形状读取**(本 store 无迁移路径,一律拒载会让档位在
     * 版本回退后全部失效)+ 只读降级(禁写)。
     */
    init(): Promise<void>;
    /** 同步读取:未设置过的会话返回默认档。 */
    get(sessionId: string): MemoryMode;
    /**
     * 该会话是否有**显式**档位条目(区别于 `get()` 的默认档回落)。
     *
     * 子代理档位继承(§A)靠它判断"这一层是否设过":未设过则继续沿父链上溯,
     * 而不是立刻吃默认档——后者正是"用户显式 off 被绕过"的成因。
     */
    hasEntry(sessionId: string): boolean;
    /**
     * 持久排除判定(同步热路径:capture/rebuild/ruminate 每处都要问)。
     *
     * 只认显式 true——缺省、损坏、旧文件无此键一律 = 不排除。
     * **与 `get(sid) === 'off'` 是两个独立判据**:排除态下即使档位是 auto 也必须
     * 阻断蒸馏;反之 off 档也不算排除(用户可能只是暂时静音)。
     */
    isExcluded(sessionId: string): boolean;
    /** 当前被持久排除的会话 id 列表(重建报告/面板计数用)。 */
    excludedSessions(): string[];
    /** 会话粘住的输出语言；未设置或磁盘值非法时返回 undefined。 */
    outputLangOf(sessionId: string): OutputLanguage | undefined;
    /** 写入会话粘住的输出语言（非法值不写入，写穿持久化）。 */
    setOutputLang(sessionId: string, lang: OutputLanguage): void;
    /**
     * 设置持久排除标记(写穿持久化)。
     *
     * @param excluded `true` = 排除;`false` = 取消排除;`undefined` = **不动**
     *   (与 setWing 的"缺省不动"同模板——否则只想改别的字段的调用会把排除悄悄清掉)
     */
    setExcluded(sessionId: string, excluded: boolean | undefined): void;
    /** 会话级注入覆盖原始值:undefined = 未覆盖,跟随全局。 */
    getRecall(sessionId: string): boolean | undefined;
    /** 解析后的注入开关:会话覆盖 ?? 启动默认 ?? 全局运行时开关。 */
    resolvedRecall(sessionId: string, globalRecall: boolean): boolean;
    /** 设置会话级注入覆盖(undefined = 清除覆盖跟随全局。写穿持久化)。 */
    setRecall(sessionId: string, recall: boolean | undefined): void;
    /** 会话级域锁定(多选):空数组 = 中心(智能档,无锁域)。 */
    getWings(sessionId: string): string[];
    /** 兼容读取(单选口径,取第一个锁定域):undefined = 中心。 */
    getWing(sessionId: string): string | undefined;
    /** 锁定域边界开关:未打标是否包含(缺省 true)/ general 是否包含(缺省 false)。 */
    wingBoundaries(sessionId: string): {
        includeUnlabeled: boolean;
        includeGeneral: boolean;
    };
    /** 设置会话级域锁定(多选:角 id 数组;`[]` = 明确回中心清除锁定。写穿持久化)。
     *  **`undefined` = 本轮不动锁域**(例如只更新边界开关,见 stats.ts)——不再把"没传"
     *  误当"回中心",否则只切边界开关会把已锁定的域悄悄清掉。
     *  单角时镜像写 `wing` 兼容键,多角时置空(旧读者按无锁域读)。 */
    setWing(sessionId: string, halls: readonly string[] | undefined, boundaries?: {
        includeUnlabeled?: boolean;
        includeGeneral?: boolean;
    }): void;
    /** 注册档位切换回调(同步调用;回调异常只记日志不阻断写穿)。 */
    setModeChangeHandler(cb: (sessionId: string, oldMode: MemoryMode, newMode: MemoryMode) => void): void;
    /** 设置会话档位(写穿持久化;持久化失败保持内存态生效)。 */
    set(sessionId: string, mode: MemoryMode): void;
    /** 等待在途持久化写完成(测试/停机用)。 */
    flush(): Promise<void>;
    private persist;
    private serialize;
}
