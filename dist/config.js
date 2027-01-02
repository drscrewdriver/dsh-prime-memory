/**
 * 插件配置:Schemastery schema + 类型。
 *
 * 默认数据目录:$DSH_HOME/memory(用官方 dshHomePath 解析,DSH_HOME 缺省 ~/.dsh)。
 * 键名/默认值/取值范围是部署面契约(patch.yml 按"整行替换,不深合并"覆盖),不可更名。
 */
import Schema from '@deepseek-ai/schemastery';
import { dshHomePath } from '@deepseek-ai/dsh-home-paths';
import { WING_DEFAULT_ENABLED, WING_FALLBACK } from './types.js';
import { OUTPUT_LANGUAGES } from './language.js';
/**
 * 蒸馏思考档位全词汇表(唯一事实源):'' = 自动(模型默认档 → high),
 * 其余为各适配器通用档位词汇(deepseek 认 'off',OpenAI 系是 'none')。
 * schema(config/settings)、运行时解析与 RPC 写入门共用,勿在别处再抄字面量表。
 */
export const EFFORT_CHOICES = ['', 'off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
/**
 * 运行时开关节(0.1.7 声明式设置面的唯一事实源)。
 *
 * **整个对象一个 `.volatile()`**:宿主把它投影成设置表单,运行时变更只提交引用
 * (不 remount 插件),读侧用 `config.live.get()` 取冻结快照。键集与默认值是
 * v0.9.0 契约(含远程嵌入覆盖四键 embedRemote* 与写删门 memoryMutate,自 dist
 * 逆向补全——缺一个键 = 用户已存值被静默丢弃,红线,contract-keys.test.ts 守卫)。
 *
 * ⚠️ 不得在节内再标 `.volatile()`(volatile 嵌套 volatile 会被宿主拒绝)。
 */
export function liveSettingsSchema() {
    const budget = () => Schema.number().min(0).max(1_000_000).default(0);
    // 层链条目形状与 distillChain 相同(档位必填、'' = 跟随);写入校验另在
    // settings-set 门做逐层 requireExplicitHead(schema 层只管形状默认,语义门在 host)
    const chainEntry = () => Schema.object({
        provider: Schema.string().default(''),
        model: Schema.string().default(''),
        reasoningEffort: Schema.union([...EFFORT_CHOICES]).default(''),
    });
    const node = Schema.object({
        // 启动挡位拆两轴：注入(recall)与提取(capture+distill)各一。
        // 出厂默认 'last'（跟随上次）——新安装无历史时 fallthrough 到 recall/capture/distill=true，
        // 即记忆开箱即用；用户显式选 'off' 后下次启动才强制关。
        injectBootMode: Schema.union(['on', 'off', 'last']).default('last'),
        extractBootMode: Schema.union(['on', 'off', 'last']).default('last'),
        enabled: Schema.boolean().default(true),
        capture: Schema.boolean().default(true),
        distill: Schema.boolean().default(true),
        recall: Schema.boolean().default(true),
        reasoningEffort: Schema.union([...EFFORT_CHOICES]).default(''),
        distillProvider: Schema.string().default(''),
        distillModel: Schema.string().default(''),
        distillChain: Schema.array(chainEntry()).default([]),
        distillLayerChains: Schema.object({
            l1: Schema.array(chainEntry()).default([]),
            l2: Schema.array(chainEntry()).default([]),
            l3: Schema.array(chainEntry()).default([]),
        }).default({ l1: [], l2: [], l3: [] }),
        distillBudgets: Schema.object({
            extract: budget(),
            dedup: budget(),
            l2: budget(),
            l3: budget(),
            // 图谱投影输出预算(投影 job 单批 ≤8 条记录,默认 8000)
            graph: budget(),
        }).default({ extract: 0, dedup: 0, l2: 0, l3: 0, graph: 0 }),
        distillMaxInputChars: Schema.number().min(0).max(256_000).default(0),
        /**
         * 蒸馏采样温度运行时覆盖：`-1` = 跟随部署配置 `llm.temperature`（默认 0）；
         * `0~2` = 覆盖。
         *
         * 为什么用 -1 而不是 0 当"跟随"哨兵：`0` 是合法温度（贪心解码），
         * 拿它当哨兵就再也表达不出"我要 0"。同理不能写成可选键——schemastery
         * 的可选键在设置表单里会退化成"空 = 未设置"，0 又被吃掉。
         *
         * 为什么必须可热更：退化端点上温度就是生死线——同一模型 0.3 输出满屏
         * "照样照样照样"、JSON 解析必失败，0 输出正常 JSON。改这一格不该要求重启宿主。
         */
        distillTemperature: Schema.number().min(-1).max(2).default(-1),
        // R10 蒸馏超时运行时覆盖(ms):0 = 跟随静态 llm.timeoutMs;上限与部署 schema 同(600s)
        distillTimeoutMs: Schema.number().min(0).max(600_000).default(0),
        // 蒸馏通道运行时覆盖:'' = 跟随部署 config / 'host' = 复用宿主 / 'direct' = 原生直连
        distillMode: Schema.union(['', 'host', 'direct']).default(''),
        directBaseURL: Schema.string().default(''),
        // 直连 apiKey 属机密:schema 只接受字符串,不回读到 UI、不落日志
        directApiKey: Schema.string().default(''),
        // 远程嵌入连接运行时覆盖(设置 UI 可编辑,替代部署 YAML;dimension 上限与部署 schema 一致)
        embedRemoteBaseURL: Schema.string().default(''),
        embedRemoteApiKey: Schema.string().default(''),
        embedRemoteModel: Schema.string().default(''),
        embedRemoteDimensions: Schema.number().min(0).max(8192).default(0),
        // #62 非对称检索 input_type:'' = 不发送该字段(存量请求逐字不变)
        embedRemoteInputType: Schema.union(['', 'query', 'document']).default(''),
        // 记忆写删权限门:默认 false(模型写删风险高,须显式在面板开启高权限模式)
        memoryMutate: Schema.boolean().default(false),
        // 外部同步运行时开关(T4.2 后补):档位 '' = 跟随部署 ext_memory.syncMode;
        // 三个布尔为安装面热闸(与部署配置的 push/pull/allowHardDelete 双闸任一关即停)。
        extSyncMode: Schema.union(['', 'shadow-read', 'push-only', 'two-way']).default(''),
        extPushEnabled: Schema.boolean().default(false),
        extPullEnabled: Schema.boolean().default(false),
        extAllowHardDelete: Schema.boolean().default(false),
        /**
         * 污染隔离闸（计划 ext-to-l1-import）：true = 反刍/重建取数时排除外源导入条目。
         *
         * 本仓第一个**默认开**的 live 闸，与其余“默认关 + 取或追加开”的惯例相反：
         * 它防的是污染（灌 N 条外源会把本地记忆的蒸馏窗口占满），默认应防；
         * 且判据是“排除”不是“追加”，所以归一用 `!== false`（异常值视为开）。见 settings.ts 归一点。
         */
        extImportIsolate: Schema.boolean().default(true),
        /**
         * md 投射/后缀收敛的**单次文件更新预算**运行时覆盖（`0` = 跟随启动配置 `memExport.maxRecords`）。
         * 面板上就叫这个名字（设置页入口在 `client/src/tabs/ArchiveSection.tsx`）。
         *
         * 为什么要有这个键：投射面的量级随库增长（真机 1210 条），而它住在启动 YAML 里
         * 就要人改 `cordis.patch.yml` + 重启才能调大——一个只在“回填历史”时用一下的旋钮
         * 不该要求重启。生效路径在 `effectiveCfg`（与其他 live 键同一覆盖链）。
         */
        mdExportMaxRecords: Schema.number().min(0).max(10_000).default(0),
        // §C 人工冲突裁决总开关:默认 false(冻结消耗注意力,不可默认全开)
        conflictFreeze: Schema.boolean().default(false),
        // 轨2 技能结晶总开关(看板可拨):默认 false。开=注册 memory_skill_* 工具 + 注入 active 技能 + skills-* 端点可用。
        skillsEnabled: Schema.boolean().default(false),
        /**
         * 知识图谱**投影**开关（issue #16，概览区可拨）。默认 false。
         *
         * 与部署 `graph.enabled` **取或**（照 keywordEnabled / validityTiering 先例）：
         * 部署可强制开，面板只能追加开。
         *
         * 为什么它必须在 live：投影是**写侧派生**，关了只是不入队、不丢数据；
         * 而它的入口以前只住 YAML，用户根本找不到（面板上那个“图谱投影”其实是蒸馏预算的
         * 分层标签，点它改的是 token 预算）。
         */
        graphEnabled: Schema.boolean().default(false),
        // 存量回填/进阶功能的启用开关（概览「存量回填与整形」区可拨）：默认 false，
        // 与部署 cfg.<x>.enabled 取或（经 effectiveCfg）——部署可强制开，live 只能追加开。
        // 存在的理由：这些面都有对应按钮/端点，若开关只住 YAML，用户点了只会报“未开启”却没处翻。
        keywordEnabled: Schema.boolean().default(false),
        redistillEnabled: Schema.boolean().default(false),
        mdSyncEnabled: Schema.boolean().default(false),
        memportEnabled: Schema.boolean().default(false),
        /** 时效分级门2 面板开关:与部署 cfg.validity.tieringEnabled 取或(任一为真即启用
         *  注入侧 expired 过滤)。默认关;先面板验证再翻部署默认(照 keywordEnabled 先例)。 */
        validityTiering: Schema.boolean().default(false),
        /**
         * 记忆库侧栏入口开关（概览页可拨）：默认**开**（与其余进阶项默认关不同）。
         * 必须在 live schema 里有名：schema 外的键写入会被丢弃，重启后读不回，
         * 面板上拨了等于白拨（真机踩过的缺写点）。
         */
        explorerEnabled: Schema.boolean().default(true),
        /**
         * 存量回填（keyword / redistill）LLM 批调用的**运行时并行度**覆盖：
         * `0` = 跟随部署 `cfg.backfill.concurrency`；1–8 = 直接覆盖。
         *
         * 为什么要是 live 而不是只住 YAML：真机出过“3 并发把每请求拖过超时线、13 批全 abort”，
         * 排查时需要的恰好是“立刻降到 1 串行再看一遍”——为此改 YAML + 重启不现实。
         * 概览页 0–8 滑块写的就是它（0 = 跟随部署，默认部署值是 1 串行）。
         */
        backfillConcurrency: Schema.number().min(0).max(8).default(0),
        // 工具分组封印(v0.21.0):false = 该组工具不注册,从模型工具列表消失。
        // 核心读(memory_search/read_scene/receipts/conversation_search)与槽位三件不受控。
        toolRoom: Schema.boolean().default(true),
        toolGraph: Schema.boolean().default(true),
        toolRuminate: Schema.boolean().default(true),
        toolConflict: Schema.boolean().default(true),
        toolMutate: Schema.boolean().default(true),
        // 技能工具组封印:false = memory_skill_* 不注册。与功能总开关 skillsEnabled 取 AND——
        // 功能关或本键 false 都不注册；两者都随 volatile 热更。
        toolSkills: Schema.boolean().default(true),
        // v0.26.57:管理组与旧名兼容组默认 false(= 封印),显式 true 才注册。
        toolGraphAdmin: Schema.boolean().default(false),
        toolLegacy: Schema.boolean().default(false),
    });
    // 探测后再标：`Schema.object(...).volatile()` 只在新版 schemastery 上有（格内实测：
    // cordis/schemastery 4.0.4 有、0.1.5-rc.3 解析到的 4.0.2 没有）。直接调用会让**整插件**
    // 在老线 load-failure——不是降级，是起不来。未标时读侧走 readLiveRef 的兜底路径：
    // 开关仍然生效（取宿主注入的冻结值），只是改值需要重启而不是热更。
    const maybe = node;
    return (typeof maybe.volatile === 'function' ? maybe.volatile() : node);
}
/**
 * 节级 volatile 标记(带能力探测),照 `liveSettingsSchema` 的实测先例：
 * 旧 schemastery(4.0.2)无 `.volatile()`，直接调用会让**整插件 load-failure**。
 *
 * 为什么 `extMemory` 必须标 volatile：真机实测发现宿主拒写未标的节
 * （`Config field "extMemory" is not volatile`），而面板的驱动接入写入口就写这一节——
 * 不标则「新增驱动」在真宿主上永远失败（本仓库集成测用 fake forms 测不出这一条）。
 */
function volatileSection(node) {
    const maybe = node;
    return (typeof maybe.volatile === 'function' ? maybe.volatile() : node);
}
/**
 * 读 `extMemory`：兼容两形（已标 volatile → 宿主给引用；能力缺席/老线 → 给冻结值）。
 * 不兼容这一形就是在老线报 `ref.get is not a function`（把加载期崩换成运行期崩）。 */
export function readExtMemory(ref) {
    if (ref === undefined || ref === null)
        return undefined;
    const maybe = ref;
    if (typeof maybe.get === 'function') {
        try {
            return maybe.get();
        }
        catch {
            return undefined;
        }
    }
    return ref;
}
export const memorySchema = Schema.object({
    dataDir: Schema.string().default(''),
    family: Schema.union(['auto', 'chat', 'work']).default('auto'),
    // §E 可见范围:默认 global(既有部署不传该键 = 行为与改动前逐字一致)。
    // **实测**(schemastery):`Schema.union` 对非法值**抛错**——`$.x expected "a" | "b" but got "bogus"`;
    // `Schema.string()` 则原样透传。ADR-0008 条 4 要求「解析失败不阻断启动」
    // (历史上 `nullable` 崩溃整棵插件树的教训在案),故此处用 string + 消费侧 `normScope` 归一。
    // ⚠️ 既有 `family` 仍是 union,存在同款风险(传 'bogus' 会抛)——已登记 findings §17,不在本波修。
    scope: Schema.string().default('global'),
    // issue #52 工作区身份轴:同上条 string+消费侧归一的纪律(union 对非法值抛错,
    // 违反 ADR-0008 条 4;先例注释见上)。默认 'cwd' = 既有部署零漂移,切 'git-common' 必须显式。
    workspaceIdentity: Schema.string().default('cwd'),
    capture: Schema.object({
        enabled: Schema.boolean().default(true),
        stripCodeBlocks: Schema.boolean().default(true),
        maxMessageChars: Schema.number().min(200).max(200_000).default(4000),
        // §C 默认开启:本地存储也不落明文密钥(决策记录见计划 spec §C)
        redactSecrets: Schema.boolean().default(true),
        // issue #97 会话来源准入。默认只排除带子代理标记的会话；自动化/headless 无稳定
        // 来源标记 → 不猜测，只按显式 agentPreset 名单排除（默认空 = 不误伤）。
        sources: Schema.object({
            subagent: Schema.union(['exclude', 'inherit']).default('exclude'),
            excludeAgentPresets: Schema.array(Schema.string()).default([]),
        }),
    }),
    trace: Schema.object({
        enabled: Schema.boolean().default(true),
        retentionDays: Schema.number().min(0).max(365).default(14),
        captureContent: Schema.boolean().default(false),
    }),
    extract: Schema.object({
        enabled: Schema.boolean().default(true),
        minMessages: Schema.number().min(1).max(100).default(6),
        idleSeconds: Schema.number().min(0).max(86_400).default(300),
        backgroundMessages: Schema.number().min(0).max(50).default(10),
        candidatePool: Schema.number().min(1).max(20).default(5),
        dedupRetryCap: Schema.number().min(1).max(20).default(5),
        extractCheckpoint: Schema.boolean().default(true),
        // 批内自去重（#同会话碎片收拢）：默认开；关闭即回到 0.26.30 前的行为。
        intraBatchDedupe: Schema.boolean().default(true),
        // 宽外壁（0–10）只为防溢出输入；有效区间 0.85–0.99 在代码内 clamp+warn，
        // 不用 min/max 卡窄区间——schemastery 越界会抛，故障半径是整个配置树。
        intraBatchCosine: Schema.number().min(0).max(10).default(0.92),
    }),
    l2: Schema.object({
        enabled: Schema.boolean().default(true),
        minNewMemories: Schema.number().min(1).max(100).default(5),
        maxScenes: Schema.number().min(1).max(100).default(12),
        sceneContextLimit: Schema.number().min(0).max(20).default(3),
        consecutiveFailCap: Schema.number().min(1).max(20).default(3),
    }),
    l3: Schema.object({
        enabled: Schema.boolean().default(true),
        interval: Schema.number().min(1).max(200).default(20),
    }),
    // 知识图谱投影:默认关(新功能默认关,用户显式开启;开启后受运行时蒸馏门约束)
    graph: Schema.object({
        enabled: Schema.boolean().default(false),
    }),
    // 时效分级门2 灰度闸:默认关(关=注入行为与改前逐字一致)。验后翻默认为 true 的
    // 发版决策记在计划 findings(task_8.6)。
    validity: Schema.object({
        tieringEnabled: Schema.boolean().default(false),
    }),
    // §C 矛盾冻结:默认关。开启后去重决策词表多出 conflict 动作,冲突对停放待人工裁决。
    conflictFreeze: Schema.object({
        enabled: Schema.boolean().default(false),
        // 上限给"人会看"留出余量:100 条待裁决 ≈ 连续 5~20 轮蒸馏全在冲突,
        // 远超正常使用强度;真达到说明该调 prompt 而不是加容量。
        maxPending: Schema.number().min(0).max(10_000).default(100),
        // 30 天:足够跨过假期与项目间歇,又不至于让互相矛盾的两条记忆长期并列召回。
        timeoutDays: Schema.number().min(0).max(3650).default(30),
    }),
    // 外部记忆驱动(计划 T0.5):默认全关(新功能默认关铁律)。本段只建配置形状与
    // 零漂移地基,驱动实现/同步引擎在 Phase 1+;全部扁平键,禁 union/禁嵌套覆盖面。
    extMemory: volatileSection(Schema.object({
        enabled: Schema.boolean().default(false),
        // string + 消费侧 normSyncMode 归一(与 scope 同先例):非法值不抛、回默认档。
        syncMode: Schema.string().default('shadow-read'),
        drivers: Schema.array(Schema.object({
            id: Schema.string().default(''),
            type: Schema.string().default(''),
            enabled: Schema.boolean().default(true),
            endpoint: Schema.string().default(''),
            apiKey: Schema.string().default(''),
            space: Schema.string().default(''),
            extra: Schema.string().default(''),
        })).default([]),
        lane: Schema.object({
            maxItemsPerDriver: Schema.number().min(1).max(50).default(10),
        }),
        push: Schema.object({
            // 双闸中的推送闸:默认关(写外流必须显式 opt-in)。
            enabled: Schema.boolean().default(false),
            maxItems: Schema.number().min(1).max(5000).default(200),
            timeBudgetMs: Schema.number().min(1000).max(3_600_000).default(120_000),
            settleTimeoutMs: Schema.number().min(10_000).max(86_400_000).default(180_000),
            // Phase 2 硬闸:hard-delete 驱动的不可逆传导要等 Phase 3。
            allowHardDelete: Schema.boolean().default(false),
            families: Schema.string().default('work'),
            maxAttempts: Schema.number().min(1).max(20).default(3),
            backoffMs: Schema.string().default('1000,3000,10000'),
            settleScanLimit: Schema.number().min(10).max(1000).default(100),
        }),
        pull: Schema.object({
            // 入站拉取闸(Phase 3):双向的两个方向各自显式开(默认关)。
            enabled: Schema.boolean().default(false),
            intervalMs: Schema.number().min(0).max(86_400_000).default(900_000),
            maxItems: Schema.number().min(1).max(50_000).default(2000),
            timeBudgetMs: Schema.number().min(1000).max(3_600_000).default(120_000),
            // 回灌族白名单(Comma列,消费侧归一;空串 = 全量)。
            families: Schema.string().default('work'),
        }),
        requestTimeoutMs: Schema.number().min(1000).max(120_000).default(15_000),
        health: Schema.object({
            cacheMs: Schema.number().min(0).max(3_600_000).default(60_000),
            failureThreshold: Schema.number().min(1).max(20).default(3),
            openMs: Schema.number().min(0).max(3_600_000).default(300_000),
        }),
    })),
    // 轨3 memport Connect:默认关(新功能默认关)。scan 为**只读预览**，写库仍走 memory_import。
    memport: Schema.object({
        enabled: Schema.boolean().default(false),
        // 单源扫描上限（防极端大包在事件循环里阻塞 RPC；scan 是手动触发，仍留护栏）。
        scanMaxRecords: Schema.number().min(0).max(20_000).default(5000),
    }),
    // 重建事实源(issue #14-B)：默认 local（行为与改前一致）；drsc 需显式选，
    // 且 collector 缺席时**报错中止**（不清库）——不静默回退本地，避免“以为用了新源其实还是旧表”。
    rebuild: Schema.object({
        /**
         * 'local' = 本地 l0_conversations；'drsc' = reference-session-collector 投影。
         *
         * drsc 路径恒带 `redact=1`（collector 的 session 缺省是原文臂，而 capture 是写前脱敏）。
         */
        factSource: Schema.union(['local', 'drsc']).default('local'),
    }),
    // 轨2 技能结晶：默认关 + allowPromote 关（先只计数不晋升）。
    skills: Schema.object({
        enabled: Schema.boolean().default(false),
        inject: Schema.boolean().default(true),
        allowPromote: Schema.boolean().default(false),
        minSessions: Schema.number().min(1).max(100).default(3),
        minEvidence: Schema.number().min(1).max(1000).default(5),
        maxPerTurnBytes: Schema.number().min(0).max(8192).default(600),
        maxSkillCatalogBytes: Schema.number().min(0).max(8192).default(2048),
        excerptChars: Schema.number().min(0).max(4000).default(240),
        idleArchiveDays: Schema.number().min(0).max(3650).default(90),
    }),
    // wing/keyword/redistill 回填护栏。maxRecords 是“一轮处理多少条”，timeBudgetMs 是“本轮不跑飞”，
    // callTimeoutMs 是“单次请求（含回退链）不撞线”；逐条形状下每请求只装 1 条（不是 20 条一批）。
    // maxRecords 不得低于真实队列量级：真机活跃集里待整形真目标 251 条，砍到 40 就等于“点一次只动 40”。
    backfill: Schema.object({
        maxRecords: Schema.number().min(1).max(10_000).default(300),
        timeBudgetMs: Schema.number().min(1000).max(1_800_000).default(1_800_000),
        concurrency: Schema.number().min(1).max(8).default(1),
        callTimeoutMs: Schema.number().min(1000).max(1_800_000).default(240_000),
        // 中止宽限：到期强杀在飞请求——没有它，“中止”最坏要等满 callTimeoutMs(240s) 才生效。
        // 硬界：中止必须 30s 内强停（运行时仍会再钳一次，见各批扫模块的 cancelGraceMs 钳位）。
        cancelGraceMs: Schema.number().min(0).max(30_000).default(15_000),
    }),
    /**
     * 内容路由：默认**开**（用户口径：谈到本仓/dsh 生态的记忆要归到本仓 workspace，
     * 而不是全托底到 `<dataDir>/memories`）。
     *
     * ⚠️ **默认路由表为空**（issue #13）。此前默认值写死了作者本机的 `E:\test\rewrite-agently`
     * 与 `E:\test\agent-no-dsh`：装好即生效，凡正文含 `dsh`/`cordis`/`prime-memory` 等词的记忆
     * 都被写上了别人机器上的路径。别人的机器没这个盘，于是
     *  - `targetFor` 的护栏判定目录不存在 → 投射落点静默退回单根（日志一条 warn 而已）；
     *  - 更严重的是 `scope: workspace` 时这些记录在**真实工作区**里按 workspace 过滤不可见，
     *    表现为"记忆莫名其妙丢了"，而根源是默认值指向别人的机器。
     *
     * 默认值属于**可移植性契约**：不得含任何具体主机的绝对路径。要么由用户显式配置路由、
     * 要么用 `$workspace` 之类的占位（由调用方在运行期替换为当前会话工作区），
     * 要么不路由（`routes: []` → 全部落单根，行为与 `enabled:false` 等价但语义更诚实）。
     * 想恢复旧的按内容归类，请在配置里自行写下自己的两条规则。
     */
    workspaceSource: Schema.object({
        enabled: Schema.boolean().default(true),
        routes: Schema.array(Schema.object({
            /**
             * 归到哪个 workspace（**workspace 根**，绝对路径；写入前过 normalizeWorkspacePath）。
             *
             * 存的不包含 `.agents/memory`：投射落点由 `targetFor` 算，它会在本值后拼上
             * `WORKSPACE_SUBDIR = ['.agents','memory']`。旧默认值曾把它写成
             * `E:\test\rewrite-agently\.agents`，于是落点变成 `.agents\.agents\memory\`——
             * 而 `.agents` 目录确实存在，"目录不存在则退回单根"的护栏救不了这种形状，
             * 等于在仓里挂一棵没人认领的孤儿树。有用例钉住这个不变式。
             */
            path: Schema.string().default(''),
            /** 命中任一关键词即归此路（小写子串匹配，已 NFKC 归一）。 */
            anyOf: Schema.array(Schema.string()).default([]),
            /** 出现任一排除词则此路不命中（用于「无 dsh 才算非 dsh 项目」）。 */
            noneOf: Schema.array(Schema.string()).default([]),
        })).default([]),
        maxRecords: Schema.number().min(1).max(10_000).default(300),
        timeBudgetMs: Schema.number().min(1000).max(1_800_000).default(120_000),
    }),
    // md 投射与外部存档：**默认开**（写盘不影响检索，关掉只会让人看不到任何投影文件）。root 空串 = 用默认根（<dataDir>/memories），形状校验在投射器里做。
    memExport: Schema.object({
        enabled: Schema.boolean().default(true),
        root: Schema.string().default(''),
        maxRecords: Schema.number().min(1).max(10_000).default(2000),
        timeBudgetMs: Schema.number().min(1000).max(1_800_000).default(120_000),
    }),
    // P2 反向同步：默认关。文件数护栏比导出的条数护栏宽一些——一次目录扫描的代价
    // 低于一次全库渲染，但时间预算照同一口径（面板不能被卡住）。
    mdSync: Schema.object({
        enabled: Schema.boolean().default(false),
        maxFiles: Schema.number().min(1).max(20_000).default(2_000),
        timeBudgetMs: Schema.number().min(1000).max(1_800_000).default(120_000),
    }),
    // 使用场景（G1）：默认关；开时抽取 prompt 追加 usageScenario 指令（off 逐字不变）。
    usageScenario: Schema.object({
        enabled: Schema.boolean().default(false),
    }),
    // 蒸馏输出语言：静态配置（不进 live）；auto 跟随用户主语言，显式十语锁定。
    language: Schema.object({
        output: Schema.union(['auto', ...OUTPUT_LANGUAGES]).default('auto'),
    }),
    // 人格泄露审计（persona-leak-guardrails 模块 B）：默认开、只报告不删。
    // 关时定时器空转（tick 内判），审计报告与状态文件都不产出。
    audit: Schema.object({
        enabled: Schema.boolean().default(true),
        intervalMs: Schema.number().min(60_000).max(604_800_000).default(86_400_000),
        windowDays: Schema.number().min(1).max(90).default(7),
        autoRetire: Schema.boolean().default(false),
    }),
    // 关键词蒸馏回填：默认关（关时不回填、不产 dsh_keywords、FTS 逐字不变）；护栏复用 backfill。
    keyword: Schema.object({
        enabled: Schema.boolean().default(false),
    }),
    // 存量记忆重蒸馏整形：默认关（关时不整形、content/FTS/投射逐字不变）；护栏复用 backfill。
    redistill: Schema.object({
        enabled: Schema.boolean().default(false),
    }),
    // 类型叙述模板（G2）：默认**开**；开时抽取 prompt 追加分类型 content 骨架（关时仍逐字不变）。
    // 默认值从关改开的理由写在上方接口注释：只给定义实测骨架齐备 0/23，
    // 而"没前因后果就不算可用"是用户定的判据，所以默认值要按可用性定而不是按保守定。
    narrativeTemplates: Schema.object({
        enabled: Schema.boolean().default(true),
    }),
    // 名称蒸馏（Phase 3）。两个开关的默认值都来自 A/B 实测，不是审美偏好：
    // `ab-distill.mjs`（真会话）+0.703 骨架齐备 → 默认开；`ab-naming.mjs`（存量改名）
    // −0.113 → 证明示例不能跨任务复用，所以抽取提示里的那段不注入命名脚本。
    naming: Schema.object({
        enabled: Schema.boolean().default(true),
        fewShot: Schema.boolean().default(true),
    }),
    // 召回相关度反馈：默认开（只新增写端点与播报，不改任何既有产物；播报需用户显式打 -1）。
    recallFeedback: Schema.object({
        enabled: Schema.boolean().default(true),
        announce: Schema.boolean().default(true),
        // 低分沉底/高分上浮默认开（这是打分的常规出口）；0 分硬剔除默认关。
        affectRank: Schema.boolean().default(true),
        excludeZero: Schema.boolean().default(false),
    }),
    recall: Schema.object({
        enabled: Schema.boolean().default(true),
        maxResults: Schema.number().min(1).max(20).default(5),
        // 截断是引流——工具路径返回全文(注入形态契约见 ADR-0001)
        maxCharsPerMemory: Schema.number().min(0).max(100_000).default(500),
        maxTotalRecallChars: Schema.number().min(0).max(100_000).default(2000),
        timeoutMs: Schema.number().min(0).max(60_000).default(5000),
        graphWarmupDelayMs: Schema.number().min(0).max(600_000).default(3000),
        includePersona: Schema.boolean().default(true),
        includeSceneNav: Schema.boolean().default(true),
        strategy: Schema.union(['keyword', 'embedding', 'hybrid']).default('hybrid'),
        scoreThreshold: Schema.number().min(0).max(1).default(0.3),
        // 时效衰减:乘法软加权 + 地板 0.5;0=关(bench 基线可比性可 pin 0)
        decayHalfLifeDays: Schema.number().min(0).max(3650).default(30),
        // 召回触发来源:缺省只认 'user'(零漂移);空数组同缺省,关召回请用 enabled
        sources: Schema.array(Schema.string()).default(['user']),
        // repo 软围栏(治理 W1):默认关=零漂移。开启也只是软减权非硬排除(P0-7:
        // cross-project 绝不围栏,四象限不塌缩)
        scopeFence: Schema.object({
            enabled: Schema.boolean().default(false),
            crossRepoMultiplier: Schema.number().min(0).max(1).default(0.2),
        }),
    }),
    embedding: Schema.object({
        enabled: Schema.boolean().default(false),
        baseUrl: Schema.string().default(''),
        apiKey: Schema.string().default(''),
        model: Schema.string().default(''),
        // 0 = 纯 FTS 模式(合法值,勿设 min>0)
        dimensions: Schema.number().min(0).max(8192).default(0),
        maxInputChars: Schema.number().min(100).max(100_000).default(5000),
        // 12-13 个已有 fixture 用 maxInputChars;本键**只增不改**(schemastery 实测未知键静默透传,
        // 改名会让已部署 YAML 无声失效),且**不收窄边界**(越界值抛错的故障半径是整个配置树)。
        // 上限交由 deriveTokenBudget 按模型窗口 clamp,这里给宽松外壁仅为防溢出输入。
        maxInputTokens: Schema.number().min(0).max(100_000).default(0),
        timeoutMs: Schema.number().min(1000).max(300_000).default(10_000),
        allowLocalModels: Schema.boolean().default(true),
        // #22 机理刀:只增不改。**默认开**有界自愈(重 fork ≤2/60s + ack 断点续试一次),
        // 有意翻转 0.26.25「不做自愈」公告;关键即回旧语义(崩一次停摆到重启)。
        respawnOnCrash: Schema.boolean().default(true),
        mirror: Schema.string().default('https://hf-mirror.com'),
        proxy: Schema.string().default(''),
        // #62:非对称检索 input_type。空串 = 不发送(保持存量请求逐字不变);
        // 非法值由 schemastery 抛错(与 llm.mode 同款写法)。
        inputType: Schema.union(['', 'query', 'document']).default(''),
    }),
    llm: Schema.object({
        provider: Schema.string().default(''),
        model: Schema.string().default(''),
        // 压缩通道:'host' 复用宿主(默认);'direct' 插件原生直连,失败回退宿主路由
        mode: Schema.union(['host', 'direct']).default('host'),
        baseURL: Schema.string().default(''),
        apiKey: Schema.string().default(''),
        // 回退链:每条路由各享全额 timeoutMs(慢 TTFT 模型的回退位要留足首包时间);
        // 条目档位经能力钳制后发送
        fallbacks: Schema.array(Schema.object({
            provider: Schema.string().default(''),
            model: Schema.string().default(''),
            reasoningEffort: Schema.union([...EFFORT_CHOICES]).default(''),
        })).default([]),
        // 按层静态路由链:每层一条完整链(头行须双显式——启动侧只做形状默认,
        // 语义校验在解析侧防御 + 设置页写入门;空数组 = 该层跟随全局)
        layerRoutes: Schema.object({
            l1: Schema.array(Schema.object({
                provider: Schema.string().default(''),
                model: Schema.string().default(''),
                reasoningEffort: Schema.union([...EFFORT_CHOICES]).default(''),
            })).default([]),
            l2: Schema.array(Schema.object({
                provider: Schema.string().default(''),
                model: Schema.string().default(''),
                reasoningEffort: Schema.union([...EFFORT_CHOICES]).default(''),
            })).default([]),
            l3: Schema.array(Schema.object({
                provider: Schema.string().default(''),
                model: Schema.string().default(''),
                reasoningEffort: Schema.union([...EFFORT_CHOICES]).default(''),
            })).default([]),
        }).default({ l1: [], l2: [], l3: [] }),
        // 推理模型的 reasoning 计入输出预算:各蒸馏层显式传分层预算,本值为未分层调用的兜底总闸
        maxTokens: Schema.number().min(1024).max(1_000_000).default(65_536),
        // 蒸馏思考档位:'' = 自动(按模型能力解析);显式值仅在该模型声明支持时发送。
        // 旧默认 'off' 在非 deepseek 模型上必炸(400/本地拒绝)
        reasoningEffort: Schema.union([...EFFORT_CHOICES]).default(''),
        // 蒸馏采样温度:默认 0(贪心)。理由是可复现性优先——蒸馏是结构化抽取任务
        // (L1 抽记忆 / L2 归纳 / 去重裁决),要的是同样输入给同样 JSON,不是文采。
        // 旧默认 0.3 在退化端点上会输出重复坍缩文本,JSON 解析必失败(实测日志
        // "Unexpected token 'a'" / 满屏换行)。需要创意的场合在设置页调高即可。
        temperature: Schema.number().min(0).max(2).default(0),
        // 单次调用输入闸门默认压到本地模型可参与区间(200k,可再降);上限 256k(<256 KiB)。
        // 旧 700k 为盲值、远超本地/免费路由窗口 → 大调用撞模型硬限。抽取/L2 分块另有 24k 硬顶，不受此影响。
        maxInputChars: Schema.number().min(1000).max(256_000).default(200_000),
        timeoutMs: Schema.number().min(1000).max(600_000).default(120_000),
        // R5 整轮抽取墙钟预算(ms):0=不限(旧行为);>0 超预算把剩余块留 pending 下轮续
        extractTimeBudgetMs: Schema.number().min(0).max(3_600_000).default(0),
        // 二线蒸馏模型(大容量兜底):输入 ≥ triggerChars 才启用;provider/model 空=该档不可用
        secondary: Schema.object({
            provider: Schema.string().default(''),
            model: Schema.string().default(''),
            reasoningEffort: Schema.union([...EFFORT_CHOICES]).default(''),
            triggerChars: Schema.number().min(1000).max(1_000_000).default(20_000),
        }).default({ provider: '', model: '', reasoningEffort: '', triggerChars: 20_000 }),
        // 蒸馏模型真实输入上限(0=未声明,回退旧口径 min(24k, maxInputChars-42k))
        modelMaxInputChars: Schema.number().min(0).max(1_000_000).default(0),
        chunkShrinkFactor: Schema.number().min(0.1).max(0.95).default(0.6),
        chunkShrinkMaxSteps: Schema.number().min(0).max(8).default(4),
        adaptiveChunk: Schema.object({ enabled: Schema.boolean().default(true) }).default({ enabled: true }),
        // 灰度默认 false:翻 true 后蒸馏须显式配路由(不蹭宿主默认模型),配 NoDistillRouteError
        requireExplicitRoute: Schema.boolean().default(false),
    }),
    hall: Schema.object({
        enabled: Schema.array(Schema.string()).default([...WING_DEFAULT_ENABLED]),
    }),
    // token_cost 明细保留期(写入时滚动清理;0 = 永久保留)。成本看板「近 N 天」窗口上限同源
    tokenCost: Schema.object({
        retentionDays: Schema.number().min(0).max(3650).default(365),
    }),
    // 激活槽位(active slot):默认开(读/注入),但写路径受 live.memoryMutate 门控。
    // 全部 boolean/number,禁用 union —— 对齐 ADR-0008 条 4(解析失败不阻断启动);
    // 非法值不抛错(实测 Schema.union 对非法值抛错,会拖垮整棵插件树)。
    slots: Schema.object({
        enabled: Schema.boolean().default(true),
        inject: Schema.boolean().default(true),
        maxSlots: Schema.number().min(1).max(32).default(8),
        maxAlwaysOnBytes: Schema.number().min(128).max(16_384).default(2048),
        maxBodyChars: Schema.number().min(32).max(2048).default(512),
        // 旧 slot 语义迁移：默认关（不自动碰用户手动 pin 的常驻约定）。
        migrateLegacy: Schema.boolean().default(false),
    }),
    tools: Schema.boolean().default(true),
    benchControl: Schema.boolean().default(false),
    // 运行时开关:整个 volatile 节,设置页自动成表(0.1.7 起,见 liveSettingsSchema)
    live: liveSettingsSchema(),
});
export function resolveDataDir(cfg) {
    if (cfg.dataDir)
        return cfg.dataDir;
    return dshHomePath('memory');
}
/**
 * `wing.enabled` 归一化(R14 三条规则,唯一实现点):
 * ① **空数组保持为空** = 关闭 wing 打标(既有语义,`pipeline/l1.ts` 据此整段省略打标指令)
 *    ——不得被归一化补全吃掉,否则用户显式关闭的意图被静默撤销;
 * ② **含退休 id `general` → 补全 8 角全集**:含 `general` 的配置必然是旧默认
 *    (v0.12 词表),按子集解读会被静默缩到 2 角,故补全而非过滤;
 * ③ **不含 `general` 的其他子集原样保留**(尊重显式配置,不悄悄扩写)。
 */
export function normWingEnabled(raw) {
    const ids = Array.isArray(raw)
        ? raw.filter((x) => typeof x === 'string' && x.trim() !== '').map((x) => x.trim())
        : [];
    if (ids.length === 0)
        return [];
    if (ids.includes(WING_FALLBACK))
        return [...WING_DEFAULT_ENABLED];
    return ids;
}
