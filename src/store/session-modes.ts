/**
 * 会话记忆档位存储:sessionId → MemoryMode 的持久化映射。
 * 热路径(捕获 turn/end、召回 pre-step、工具 execute)需要同步读取,
 * 因此 init() 一次性载入内存 Map,set() 写穿。
 * 存储失败只降级为内存态(warn 不崩),与插件的存储降级不变量一致。
 */
import * as path from 'node:path';
import type { MemoryLogger, MemoryMode } from '../types.js';
import { WING_CATALOG } from '../types.js';
import { isOutputLanguage, type OutputLanguage } from '../language.js';
import { errDetail } from '../util/filelog.js';
import { ensureDir, readJsonStrict, rmwJson } from '../util/io.js';
import { SESSION_MODES_FILE_VERSION, SESSION_MODES_FILE_VERSION_LEGACY } from './file-versions.js';

const MODES: readonly MemoryMode[] = ['auto', 'chat', 'work', 'off'];
const PRUNE_MS = 90 * 24 * 3600_000;
const MAX_ENTRIES = 500;

interface ModeEntry {
  mode: MemoryMode;
  /** 会话级注入覆盖(只写不读进档位语义):true/false = 强制开/关;缺省 = 跟随全局。
   *  只影响读侧三闸门(pre-step / 稳定区 / 工具),捕获与蒸馏零感知。 */
  recall?: boolean;
  /** 会话级域锁定(wing 八边形手动挡):角 id = 只召回该域(召回硬过滤);
   *  缺省/undefined = 中心(智能档,按域相关度软门禁)。与档位/注入正交,跨切档保留。
   *  写侧不收窄:蒸馏与打标零感知(标签只反映内容,无选中域偏向)。
   *  Phase 2 多选(R13):单值 `wing` 保留为磁盘兼容键(旧文件/单角时镜像),
   *  新多选写 `halls` 数组。 */
  hall?: string;
  /** 多选域锁定:命中任一锁定域即通过硬过滤;空/缺省 = 中心。 */
  halls?: string[];
  /** 锁定域时的边界开关:未打标记忆是否参与召回(默认包含——默认排除会静默丢掉一半语料)。 */
  hallIncludeUnlabeled?: boolean;
  /** 锁定域时跨域兜底 `general` 是否参与召回(默认不含——跨域与单主题相悖)。 */
  hallIncludeGeneral?: boolean;
  /**
   * 持久排除标记(与档位正交):true = 该会话数据**永不进入**蒸馏管线。
   *
   * 与 `mode === 'off'` 的区别正是本字段存在的理由:off 只是"现在不采"——
   * 切回 auto 后照常采集,rebuild 仍会按 sessionId 枚举事实源把它的历史重蒸一遍;
   * excluded 是面向未来的硬阻断:捕获层直接隐身、闲置扫描跳过、全量重建逐 chunk
   * 跳过、反刍不遍历。缺省/undefined = 不排除(向后兼容旧文件)。
   */
  excluded?: boolean;
  /** auto 模式下本会话粘住的输出语言；显式配置永远优先于它。 */
  outputLang?: OutputLanguage;
  updatedAt: number;
}

interface ModeFile {
  version: typeof SESSION_MODES_FILE_VERSION;
  sessions: Record<string, ModeEntry>;
}

export function isMemoryMode(v: unknown): v is MemoryMode {
  return typeof v === 'string' && (MODES as readonly string[]).includes(v);
}

/** 合法角 id 判定(锁域只认 8 角;general 是兜底值不是角,不可锁定)。 */
export function isWingCorner(v: unknown): v is string {
  return typeof v === 'string' && WING_CATALOG.some((h) => h.id === v);
}

export class SessionModeStore {
  private readonly file: string;
  private readonly entries = new Map<string, ModeEntry>();
  private readonly loaded: MemoryMode;
  /** 新会话默认注入覆盖（undefined = 跟随全局）。由 applyBootMode 设置。 */
  private _defaultRecall: boolean | undefined;
  private persistFailed = false;
  /** 只读降级原因(undefined = 正常):非空时内存态照常生效,但停止回写。 */
  private degraded: string | undefined;
  private degradedLogged = false;
  /** 本进程上次成功写入的磁盘内容(紧凑 JSON);并发冲突判据:磁盘与它不同 = 别人写过。 */
  private lastPersisted: string | undefined;
  /** 档位切换回调(index.ts 装配 runner 的同步动作:切片落袋/挂起,ADR-0003)。 */
  private onModeChange?: (sessionId: string, oldMode: MemoryMode, newMode: MemoryMode) => void;
  /** 串行化持久化写(避免并发原子写撞临时文件名)。 */
  private writeChain: Promise<void> = Promise.resolve();

  constructor(
    dataDir: string,
    defaultMode: MemoryMode,
    private readonly logger?: MemoryLogger,
  ) {
    this.file = path.join(dataDir, 'session-modes.json');
    this._defaultMode = defaultMode;
    this.loaded = defaultMode;
  }

  /** 当前默认档（新会话未显式设置时的回落值）。 */
  get default(): MemoryMode { return this._defaultMode; }
  private _defaultMode: MemoryMode;
  /** 由 applyBootMode 调用：设置新会话默认档位。 */
  setDefaultMode(mode: MemoryMode): void { this._defaultMode = mode; }
  /** 由 applyBootMode 调用：设置新会话默认注入覆盖。 */
  setDefaultRecall(recall: boolean | undefined): void { this._defaultRecall = recall; }

  /**
   * 载入持久化映射(index.ts 启动时 await;失败降级内存态)。
   *
   * **读侧分类**(文件层加固 T2):缺失合法;损坏/不可读 → 告警 + 只读降级;
   * 未知版本 → **仍按当前形状读取**(本 store 无迁移路径,一律拒载会让档位在
   * 版本回退后全部失效)+ 只读降级(禁写)。
   */
  async init(): Promise<void> {
    // 版本双向兼容:v1(无 excluded)照常读,v2 才是当前写侧版本。
    // 只认单一版本会让升级当次把整份档位判成"未知版本"并只读降级。
    const r = await readJsonStrict<Partial<ModeFile>>(this.file, {
      expectedVersion: [SESSION_MODES_FILE_VERSION_LEGACY, SESSION_MODES_FILE_VERSION],
    });
    let data: Partial<ModeFile> | undefined;
    if (r.ok) {
      data = r.value;
    } else if (r.reason === 'missing') {
      return;
    } else {
      const lenient = await readJsonStrict<Partial<ModeFile>>(this.file);
      if (!lenient.ok) {
        this.degraded = lenient.reason;
        this.logger?.warn(
          `[memory] 会话档位文件${lenient.reason === 'corrupt' ? '损坏' : '不可读'}(${this.file}): ` +
            `按默认档起步且**不回写**,原文件已保留${lenient.detail ? ` — ${lenient.detail}` : ''}`,
        );
        return;
      }
      data = lenient.value;
      this.degraded = `未知版本(${lenient.version ?? '无 version 字段'})`;
      this.logger?.warn(`[memory] 会话档位文件版本未知(${lenient.version ?? '无'}):按当前形状读取并进入只读降级(不回写)`);
    }
    this.lastPersisted = JSON.stringify(data);
    if (!data?.sessions || typeof data.sessions !== 'object') return;
    const now = Date.now();
    let count = 0;
    for (const [sid, entry] of Object.entries(data.sessions)) {
      if (!isMemoryMode(entry?.mode)) continue;
      if (now - (entry.updatedAt ?? 0) > PRUNE_MS) continue;
      this.entries.set(sid, {
        mode: entry.mode,
        // 非布尔视为损坏丢弃(= 跟随全局);旧文件无此键同款兼容
        recall: typeof entry.recall === 'boolean' ? entry.recall : undefined,
        // 域锁定只认 8 角 id;非法/缺省 = 中心(智能档)。多选数组优先,单值键兜底
        hall: isWingCorner(entry.hall) ? entry.hall : undefined,
        halls: Array.isArray(entry.halls)
          ? Array.from(new Set(entry.halls.filter((x) => isWingCorner(x))))
          : isWingCorner(entry.hall)
            ? [entry.hall]
            : undefined,
        hallIncludeUnlabeled:
          typeof entry.hallIncludeUnlabeled === 'boolean' ? entry.hallIncludeUnlabeled : undefined,
        hallIncludeGeneral:
          typeof entry.hallIncludeGeneral === 'boolean' ? entry.hallIncludeGeneral : undefined,
        // 持久排除:非布尔视为损坏丢弃(= 不排除);旧文件无此键同款兼容
        excluded: typeof entry.excluded === 'boolean' ? entry.excluded : undefined,
        outputLang: isOutputLanguage(entry.outputLang) ? entry.outputLang : undefined,
        updatedAt: entry.updatedAt ?? now,
      });
      count++;
    }
    if (count > 0) this.logger?.info(`[memory] 会话档位载入 ${count} 条(默认档=${this._defaultMode})`);
  }

  /** 同步读取:未设置过的会话返回默认档。 */
  get(sessionId: string): MemoryMode {
    return this.entries.get(sessionId)?.mode ?? this._defaultMode;
  }

  /**
   * 该会话是否有**显式**档位条目(区别于 `get()` 的默认档回落)。
   *
   * 子代理档位继承(§A)靠它判断"这一层是否设过":未设过则继续沿父链上溯,
   * 而不是立刻吃默认档——后者正是"用户显式 off 被绕过"的成因。
   */
  hasEntry(sessionId: string): boolean {
    return this.entries.has(sessionId);
  }

  /**
   * 持久排除判定(同步热路径:capture/rebuild/ruminate 每处都要问)。
   *
   * 只认显式 true——缺省、损坏、旧文件无此键一律 = 不排除。
   * **与 `get(sid) === 'off'` 是两个独立判据**:排除态下即使档位是 auto 也必须
   * 阻断蒸馏;反之 off 档也不算排除(用户可能只是暂时静音)。
   */
  isExcluded(sessionId: string): boolean {
    return this.entries.get(sessionId)?.excluded === true;
  }

  /** 当前被持久排除的会话 id 列表(重建报告/面板计数用)。 */
  excludedSessions(): string[] {
    const out: string[] = [];
    for (const [sid, e] of this.entries) if (e.excluded === true) out.push(sid);
    return out;
  }

  /** 会话粘住的输出语言；未设置或磁盘值非法时返回 undefined。 */
  outputLangOf(sessionId: string): OutputLanguage | undefined {
    const v = this.entries.get(sessionId)?.outputLang;
    return isOutputLanguage(v) ? v : undefined;
  }

  /** 写入会话粘住的输出语言（非法值不写入，写穿持久化）。 */
  setOutputLang(sessionId: string, lang: OutputLanguage): void {
    if (!isOutputLanguage(lang)) return;
    const entry = this.entries.get(sessionId);
    this.entries.set(sessionId, {
      mode: entry?.mode ?? this._defaultMode,
      recall: entry?.recall,
      hall: entry?.hall,
      halls: entry?.halls,
      hallIncludeUnlabeled: entry?.hallIncludeUnlabeled,
      hallIncludeGeneral: entry?.hallIncludeGeneral,
      excluded: entry?.excluded,
      outputLang: lang,
      updatedAt: Date.now(),
    });
    this.writeChain = this.writeChain.then(() => this.persist());
  }

  /**
   * 设置持久排除标记(写穿持久化)。
   *
   * @param excluded `true` = 排除;`false` = 取消排除;`undefined` = **不动**
   *   (与 setWing 的"缺省不动"同模板——否则只想改别的字段的调用会把排除悄悄清掉)
   */
  setExcluded(sessionId: string, excluded: boolean | undefined): void {
    if (excluded === undefined) return;
    const entry = this.entries.get(sessionId);
    this.entries.set(sessionId, {
      mode: entry?.mode ?? this._defaultMode,
      recall: entry?.recall,
      hall: entry?.hall,
      halls: entry?.halls,
      hallIncludeUnlabeled: entry?.hallIncludeUnlabeled,
      hallIncludeGeneral: entry?.hallIncludeGeneral,
      // false 归一成 undefined:不排除即"无标记",别在文件里留 excluded:false 垃圾键
      excluded: excluded === true ? true : undefined,
      outputLang: entry?.outputLang,
      updatedAt: Date.now(),
    });
    this.writeChain = this.writeChain.then(() => this.persist());
  }

  /** 会话级注入覆盖原始值:undefined = 未覆盖,跟随全局。 */
  getRecall(sessionId: string): boolean | undefined {
    return this.entries.get(sessionId)?.recall;
  }

  /** 解析后的注入开关:会话覆盖 ?? 启动默认 ?? 全局运行时开关。 */
  resolvedRecall(sessionId: string, globalRecall: boolean): boolean {
    const entry = this.entries.get(sessionId);
    if (entry?.recall !== undefined) return entry.recall;
    if (this._defaultRecall !== undefined) return this._defaultRecall;
    return globalRecall;
  }

  /** 设置会话级注入覆盖(undefined = 清除覆盖跟随全局。写穿持久化)。 */
  setRecall(sessionId: string, recall: boolean | undefined): void {
    const entry = this.entries.get(sessionId);
    this.entries.set(sessionId, {
      mode: entry?.mode ?? this._defaultMode,
      recall,
      // 域锁定与注入正交:设置注入不动锁域(照抄"切档不动覆盖"模板)
      hall: entry?.hall,
      halls: entry?.halls,
      hallIncludeUnlabeled: entry?.hallIncludeUnlabeled,
      hallIncludeGeneral: entry?.hallIncludeGeneral,
      // 持久排除与注入正交:设置注入不动排除标记
      excluded: entry?.excluded,
      outputLang: entry?.outputLang,
      updatedAt: Date.now(),
    });
    this.writeChain = this.writeChain.then(() => this.persist());
  }

  /** 会话级域锁定(多选):空数组 = 中心(智能档,无锁域)。 */
  getWings(sessionId: string): string[] {
    const e = this.entries.get(sessionId);
    if (e?.halls && e.halls.length > 0) return e.halls;
    return e?.hall ? [e.hall] : [];
  }

  /** 兼容读取(单选口径,取第一个锁定域):undefined = 中心。 */
  getWing(sessionId: string): string | undefined {
    return this.getWings(sessionId)[0];
  }

  /** 锁定域边界开关:未打标是否包含(缺省 true)/ general 是否包含(缺省 false)。 */
  wingBoundaries(sessionId: string): { includeUnlabeled: boolean; includeGeneral: boolean } {
    const e = this.entries.get(sessionId);
    return {
      includeUnlabeled: e?.hallIncludeUnlabeled ?? true,
      includeGeneral: e?.hallIncludeGeneral ?? false,
    };
  }

  /** 设置会话级域锁定(多选:角 id 数组;`[]` = 明确回中心清除锁定。写穿持久化)。
   *  **`undefined` = 本轮不动锁域**(例如只更新边界开关,见 stats.ts)——不再把"没传"
   *  误当"回中心",否则只切边界开关会把已锁定的域悄悄清掉。
   *  单角时镜像写 `wing` 兼容键,多角时置空(旧读者按无锁域读)。 */
  setWing(
    sessionId: string,
    halls: readonly string[] | undefined,
    boundaries?: { includeUnlabeled?: boolean; includeGeneral?: boolean },
  ): void {
    const entry = this.entries.get(sessionId);
    // undefined = 不动锁域;[]/数组 = 按显式值归一(空 = 回中心)
    const locked =
      halls === undefined ? undefined : Array.from(new Set(halls.filter((x) => isWingCorner(x))));
    this.entries.set(sessionId, {
      mode: entry?.mode ?? this._defaultMode,
      recall: entry?.recall,
      hall: locked === undefined ? entry?.hall : locked.length === 1 ? locked[0] : undefined,
      halls: locked === undefined ? entry?.halls : locked.length > 0 ? locked : undefined,
      hallIncludeUnlabeled: boundaries?.includeUnlabeled ?? entry?.hallIncludeUnlabeled,
      hallIncludeGeneral: boundaries?.includeGeneral ?? entry?.hallIncludeGeneral,
      // 持久排除与锁域正交:改锁域不动排除标记
      excluded: entry?.excluded,
      outputLang: entry?.outputLang,
      updatedAt: Date.now(),
    });
    this.writeChain = this.writeChain.then(() => this.persist());
  }

  /** 注册档位切换回调(同步调用;回调异常只记日志不阻断写穿)。 */
  setModeChangeHandler(cb: (sessionId: string, oldMode: MemoryMode, newMode: MemoryMode) => void): void {
    this.onModeChange = cb;
  }

  /** 设置会话档位(写穿持久化;持久化失败保持内存态生效)。 */
  set(sessionId: string, mode: MemoryMode): void {
    const old = this.get(sessionId);
    // 已有注入覆盖跨切档保留(档位与注入正交,切档不动覆盖);
    // 域锁定同语义:跨切档保留
    const entry = this.entries.get(sessionId);
    this.entries.set(sessionId, {
      mode,
      recall: entry?.recall,
      hall: entry?.hall,
      halls: entry?.halls,
      hallIncludeUnlabeled: entry?.hallIncludeUnlabeled,
      hallIncludeGeneral: entry?.hallIncludeGeneral,
      // 持久排除跨切档保留(与档位正交:排除态下切档只改"将来按哪族蒸")
      excluded: entry?.excluded,
      outputLang: entry?.outputLang,
      updatedAt: Date.now(),
    });
    this.writeChain = this.writeChain.then(() => this.persist());
    if (old !== mode && this.onModeChange) {
      try {
        this.onModeChange(sessionId, old, mode);
      } catch (err) {
        this.logger?.warn(`[memory] 档位切换回调失败: ${errDetail(err)}`);
      }
    }
  }

  /** 等待在途持久化写完成(测试/停机用)。 */
  flush(): Promise<void> {
    return this.writeChain;
  }

  private async persist(): Promise<void> {
    if (this.degraded !== undefined) {
      // 只读降级:内存态照常生效(切档在本次会话内有效),但不落盘
      if (!this.degradedLogged) {
        this.degradedLogged = true;
        this.logger?.warn(`[memory] 会话档位处于只读降级(${this.degraded}),已停止回写(磁盘文件保持不变)`);
      }
      return;
    }
    try {
      await ensureDir(path.dirname(this.file));
      await rmwJson<ModeFile, void>(
        this.file,
        async (cur) => {
          const diskRaw = cur.ok ? JSON.stringify(cur.value) : undefined;
          if (this.lastPersisted !== undefined && diskRaw !== undefined && diskRaw !== this.lastPersisted) {
            throw new Error(`会话档位文件已被其它进程更新,本次写入已取消以避免覆盖;请重试该操作`);
          }
          const next = this.serialize();
          this.lastPersisted = JSON.stringify(next);
          return { next, result: undefined };
        },
        { logger: this.logger, purpose: 'session-modes-rmw' },
      );
      this.persistFailed = false;
    } catch (err) {
      if (!this.persistFailed) {
        this.persistFailed = true;
        this.logger?.warn(`[memory] 会话档位持久化失败(降级内存态): ${errDetail(err)}`);
      }
    }
  }

  private serialize(): ModeFile {
    const now = Date.now();
    // 超期清理 + 条数上限(按 updatedAt 淘汰最旧)
    for (const [sid, e] of this.entries) {
      if (now - e.updatedAt > PRUNE_MS) this.entries.delete(sid);
    }
    while (this.entries.size > MAX_ENTRIES) {
      let oldest: string | undefined;
      let oldestAt = Infinity;
      for (const [sid, e] of this.entries) {
        if (e.updatedAt < oldestAt) {
          oldest = sid;
          oldestAt = e.updatedAt;
        }
      }
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    const sessions: Record<string, ModeEntry> = {};
    for (const [sid, e] of this.entries) sessions[sid] = e;
    return { version: SESSION_MODES_FILE_VERSION, sessions };
  }
}
