/**
 * FX-106：发布链路的**唯一编排入口**（对应 COROS_PUBLISH_CHAIN_SPEC.md 第 6 节 10 步）。
 *
 * 背景（用户明确要求）：此前每条发布路径（导入 / 转换 / 改名 / 换封面 / 改型号 /
 * 混淆产物回传 / 分享链接重新发布）各自重复一遍「repack → extractMetadata → saveOrUpdateV2 →
 * createLink」，导致**有的路径做了分辨率自检、有的没做**，于是出现
 * 「续链能续、普通发布能发，偏偏转换分辨率之后发出来装不上/显示不支持」。
 *
 * 现在所有路径一律调用 `publishCanonical`，自检与顺序只在这里写一遍。
 */
import { repackArchive, extractMetadata, rewritePreviewApp, rewritePreviewAppData } from "./CorosPublishArchive.mjs";
import { sanitizeDeviceArchive, auditDeviceArchive } from "./DeviceArchive.mjs";
/* FX-469①：全局发布队列（串行 + 并发去重 + 背压）—— 只包住真正打 COROS 的那两步。 */
import { enqueuePublish } from "./PublishQueue.mjs";
/* FX-469②：已收口字节的登记处 —— 去掉"同一次发布里把同一份 ZIP 收口两遍"。 */
import { lookupPrepared, rememberPrepared } from "./PrepareCache.mjs";
import { createHash } from "node:crypto";
import fsp from "node:fs/promises";

/* FX-1495（#16-B 第 2/6 阶段）：文件化发布收口（按条目读/写，不整包 Buffer）。 */
import { preparePublishFileStrict } from "./PublishFileTransform.mjs";
/* FX-324（CorosLink 0.1.51 逐字移植）：发布前把 12 帧月份标签的编辑盒压成固件认的「点」，
   并把原盒子记在注释行里供编辑器还原。不做这一步，我们发出去的月份表盘在手表上会被
   拼成数字（十月 = 第 1 帧 + 第 0 帧），也就是上游 0.1.51 修掉的「JAN DEC 叠字」。 */
import { finalizeWatchfaceDeviceLayoutBytes } from "./CorosMonthLabels.mjs";
/* FX-332（P0 出表正确性）：装机 config 收口 + 息屏素材二值 alpha。
   两个模块都是上游逐字移植，落点必须在**唯一发布出口**，否则各条路径又会做一半。 */
import { finalizeCorosWatchfaceBarometerConfig, stripBlankCorosWatchfaceConfigKeys, repairStandaloneBatteryConfigOverrides } from "./CorosConfigGuards.mjs";
import { buildAodSafeSpriteFiles } from "./CorosAodPixels.mjs";
import { decodeConfigText, encodeConfigText } from "./EditorPack.mjs";
import { readZipEntries, writeZipDeflate } from "../backup/ZipReader.mjs";
import { parseCorosWatchfaceZip } from "../backup/CorosWatchfaceZipParser.mjs";
import { CorosAuthError } from "../coros/CorosAuth.mjs";

const CONFIG_ENTRY = /^(watchface_\d+x\d+)\/((?:AOD)?config)\.txt$/i;
const STUDIO_BATTERY = /^(watchface_\d+x\d+)\/cl_battery_icon\/.+/i;

/**
 * FX-332：发布前的装机收口（config 文本 + 息屏像素）。
 *
 * 做三件事，每件都对应一类"装得上但显示不对 / 根本装不上"：
 *  ① **气压分支校验**（上游 finalizeCorosWatchfaceBarometerConfig）：
 *     Static 与 Directional 混用、或声明了气压却缺键 → **直接阻断发布**并点名缺什么。
 *     上游记录早期这样的包在机上崩，所以这不是格式洁癖。
 *  ② **独立电池素材补引用**（repairStandaloneBatteryConfigOverrides）：
 *     包里有 `cl_battery_icon/` 素材、config 只有 `battery_icon_pos` 没有 `battery_icon_dir`
 *     → 补上目录，否则那套电池图一张都读不到。
 *  ③ **息屏素材二值 alpha**（buildAodSafeSpriteFiles）：固件 AOD 通道按二值渲染，
 *     带抗锯齿半透明边缘的息屏素材装上去就是毛刺。只动**仅被 AODconfig 引用**的素材，
 *     主面共享图一个字节都不碰（官方 800 模板的 AOD 常直接复用主面素材）。
 *
 * ⚠ 空键剥离（stripBlankCorosWatchfaceConfigKeys）默认**不开**：上游也是显式开关
 *   （`stripBlankConfigKeys === true`，service:4259），因为我方的「隐藏图层 / 语言过滤」
 *   目前就是用空值实现的 —— 在 FX-332 的隐形图标伴随素材接上之前默认剥离，
 *   会把整块读数一起关掉（正是 P0-2 那个坑）。要开就显式传 `{ blankKeys: "strip" }`。
 *
 * @param {Buffer} bytes 已过 repack 的归档
 * @param {{blankKeys?: "preserve"|"strip"}} [options]
 * @returns {{bytes: Buffer, report: {barometerChecked: string[], batteryRepaired: string[], strippedFiles: string[], aodSprites: string[], aodSkipped: object[]}}}
 */
export function applyCorosPublishGuards(bytes, options = {}) {
  const stripBlanks = options.blankKeys === "strip";
  /* FX-664：息屏二值 alpha 从「无条件执行」改为「显式开关」—— 默认不做。
     （用户实测：AOD 专用素材带渐变/半透明边缘时，无条件二值化 = 发布后黑底/渐变被抠掉。
     只有发布前设置/发布前加工里显式勾选「息屏素材优化」才执行，与 FX-663 背景抠图同一心智。） */
  const doAodAlpha = options.aodAlphaBinary === true;
  let entries;
  try { entries = readZipEntries(bytes); }
  catch (error) { throw new CorosAuthError("PUBLISH_ARCHIVE_INVALID", `表盘归档不是可读取的 ZIP：${error?.message || error}`); }
  const hasStudioBattery = new Set(
    entries.map((e) => STUDIO_BATTERY.exec(e.name)?.[1]).filter(Boolean)
  );
  const report = { barometerChecked: [], batteryRepaired: [], strippedFiles: [], aodSprites: [], aodSkipped: [] };
  const configFiles = entries.map((e) => {
    const at = CONFIG_ENTRY.exec(e.name);
    /* 逐字节保真优先：没有需要改的条目**原对象返回**，绝不做无谓的解码/重编码往返
       （FX-83 的 codec 探测与 FX-28/62 的"零失真"断言都建立在这个前提上）。 */
    if (!at) return { name: e.name, data: Buffer.from(e.data) };
    const dir = at[1];
    const { text, codec } = decodeConfigText(e.data);
    let next;
    try {
      next = finalizeCorosWatchfaceBarometerConfig(text);
    } catch (error) {
      throw new CorosAuthError(error?.code || "COROS_BAROMETER_INCOMPLETE",
        `${dir}/${at[2]}.txt：${error?.message || error}`);
    }
    if (next !== text) report.barometerChecked.push(`${dir}/${at[2]}.txt`);
    if (/^config$/i.test(at[2]) && hasStudioBattery.has(dir)) {
      const repaired = repairStandaloneBatteryConfigOverrides(next, {}, true);
      if (repaired.battery_icon_dir) {
        const { text: updated, added } = updateBatteryFolder(next, repaired.battery_icon_dir);
        if (added) report.batteryRepaired.push(`${dir}/config.txt`);
        next = updated;
      }
    }
    if (stripBlanks) {
      const stripped = stripBlankCorosWatchfaceConfigKeys(next);
      if (stripped !== next) report.strippedFiles.push(`${dir}/${at[2]}.txt`);
      next = stripped;
    }
    if (next === text) return { name: e.name, data: Buffer.from(e.data) };
    return { name: e.name, data: encodeConfigText(next, codec) };
  });
  /* 2026-10-28：去黑边跟着「息屏素材优化」一起走（一个勾做两件事：黑→透明 + 二值化）。
     显式传 aodBlackKey:false 可只做二值化。 */
  const aod = doAodAlpha
    ? buildAodSafeSpriteFiles(configFiles, { blackKey: options.aodBlackKey !== false })
    : { files: configFiles, changed: [], skipped: [] };
  report.aodSprites = aod.changed;
  report.aodSkipped = aod.skipped;
  const touched = report.barometerChecked.length + report.batteryRepaired.length
    + report.strippedFiles.length + aod.changed.length;
  /* 什么都没改 → 原字节返回：发布链路对"没动的包必须逐字节不变"是有约定的。 */
  if (!touched) return { bytes: Buffer.from(bytes), report };
  try {
    return { bytes: writeZipDeflate(aod.files), report };
  } catch (error) {
    throw new CorosAuthError("PUBLISH_ARCHIVE_INVALID", `发布前收口重新打包失败：${error?.message || error}`);
  }
}

/** 只在缺 `battery_icon_dir` 时补一行（追加到末尾 = 最上层，与固件按键名读取无关顺序）。 */
function updateBatteryFolder(text, folder) {
  const lines = String(text).split(/\r?\n/);
  const has = lines.some((l) => /^\s*\[battery_icon_dir\]\s*=/.test(l));
  if (has) return { text, added: false };
  const insertAt = lines.findIndex((l) => /^\s*\[battery_icon_pos\]\s*=/.test(l));
  const line = `[battery_icon_dir]=${folder}`;
  if (insertAt >= 0) lines.splice(insertAt + 1, 0, line);
  else lines.push(line);
  return { text: lines.join(/\r\n/.test(text) ? "\r\n" : "\n"), added: true };
}

/**
 * 规范 3.3 + 设备收口：发布前的安全重打包（唯一实现，server.mjs 不再各写一份）。
 *
 * FX-121：`sanitize` 透传给 sanitizeDeviceArchive 的收口策略。
 * 默认**一律保留**（preserve）—— 息屏配置与其素材不再被静默删除；
 * 只有调用方显式传 `{ aodPolicy:"strip", ... }`（且已经过用户确认）才会移除。
 * FX-332：最后一步做装机收口（气压校验 / 电池补引用 / 息屏二值 alpha）。
 */
export function preparePublishBytes(rawBytes, sanitize = {}) {
  return preparePublishBytesWithReport(rawBytes, sanitize).bytes;
}

/** 同 preparePublishBytes，但把 FX-332 收口报告一起带回（发布结果要能看见"动了什么"）。
    FX-469②：**这里是"已收口字节"的唯一登记点** —— 收口在哪儿发生（server.mjs 的 12 处调用点、
    还是 publishCanonical 内部），结果都会登记进来；调用链下游再拿同一份字节去收口时，
    内容哈希 + 选项都一致 ⇒ 直接复用，不再做第二遍整包 deflate 重打包。
    这条捷径**不可能**放走没做过收口/没做过 guards 的字节：命中要求 sha256 完全相等。 */
export function preparePublishBytesWithReport(rawBytes, sanitize = {}) {
  const sanitized = sanitizeDeviceArchive(rawBytes, sanitize).bytes;
  /* 发布底层硬规则：分享页/定制页入口始终指向 800 预览目录，
     这样加密800的整目录替换才能真正被 COROS 读取。 */
  /* FX-324：放在链路**最后一步** —— 收口/预览目录都定稿后再动 config，
     且该变换是幂等的（先撤销自己的标记再压点，点态 rect 不会被二次压缩）。 */
  const laid = finalizeWatchfaceDeviceLayoutBytes(repackArchive(rewritePreviewApp(sanitized)));
  /* FX-332 的校验必须在月份收口**之后**：那时 config 才是最终要发出去的文本。
     FX-664：息屏二值 alpha 默认关闭（sanitize.aodAlphaBinary !== true 不做），
     显式勾选才执行 —— 用户不勾 = 素材原样发布。 */
  const guarded = applyCorosPublishGuards(laid, { ...sanitize, aodAlphaBinary: sanitize.aodAlphaBinary === true });
  rememberPrepared(guarded.bytes, sanitize, guarded.report);
  return { bytes: guarded.bytes, guards: guarded.report };
}

/**
 * FX-1495（#16-B 第 2 阶段）：文件化收口。
 * 与 preparePublishBytes 语义相同，但第一段「安全重打包 + info.json 预览目录」走
 * FileZipArchive（按条目读写），不再在内存里同时持有整包。
 *
 * 仍保留一个整包读的边界：finalizeWatchfaceDeviceLayoutBytes / applyCorosPublishGuards
 * 目前是 Buffer API；第 3 阶段再把它们也改成按条目。
 *
 * @param {string} inputPath
 * @param {string} outputPath
 * @param {object} [sanitize]
 * @returns {Promise<{path:string, guards:object, mode:"file"|"buffer-fallback"}>}
 */
export async function preparePublishFile(inputPath, outputPath, sanitize = {}) {
  const needsStrip = sanitize.aodPolicy === "strip"
    || sanitize.orphanPolicy === "strip"
    || sanitize.recoveryPolicy === "strip";
  /* 需要删条目的策略先走原 Buffer 路径：删除口径只在 sanitizeDeviceArchive 一处，
     不在文件化路径里复制第二套（避免两套策略打架）。 */
  if (needsStrip) {
    const raw = await fsp.readFile(inputPath);
    const out = preparePublishBytesWithReport(raw, sanitize);
    await fsp.writeFile(outputPath, out.bytes);
    return { path: outputPath, guards: out.guards, mode: "buffer-fallback" };
  }
  /* 第 6 阶段：sanitize/preview/month/barometer/battery/strip/AOD 全部按条目处理。 */
  return await preparePublishFileStrict(inputPath, outputPath, sanitize);
}

/**
 * 规范第 6 节：repack → extractMetadata → srcTemplateId → name → 安装性自检
 * → publishWithSourceFallback → createLink。
 *
 * @param {object} input
 * @param {Buffer} input.rawBytes          原始归档字节（未经处理）
 * @param {string} input.firmwareType      目标固件代码（裸码即可，API 边界会自动加 COROS 前缀）
 * @param {string|null} [input.name]       用户输入名（优先级最高）
 * @param {string} [input.language]        发布语言（默认 zh-CN，中国大陆本地发布）
 * @param {number|null} [input.fallbackExpireTimestampMs] 续链/重发布时的旧到期时间（规范 5.3）
 * @param {number|null} [input.watchfaceVersion]
 * @param {object} input.publisher         CorosPublish 实例
 * @param {object} input.linkService       AutoLinkService 实例
 * @param {boolean} [input.enforceInstallable=true] 是否阻断「装得上但显示异常」的包
 */
export async function publishCanonical(input) {
  const {
    rawBytes, firmwareType, name = null, language = "zh-CN", fallbackExpireTimestampMs = null,
    watchfaceVersion = null, publisher, linkService, enforceInstallable = true,
    /* FX-1495：已由 preparePublishFile 收口好的文件；有了它就不再整包重跑收口。 */
    preparedPath = null, preparedBytes = null, preparedGuards = null,
    /* FX-121：收口策略透传（默认保留全部元素，含息屏） */
    sanitize = {},
  } = input;
  if (!publisher || !linkService) throw new CorosAuthError("PUBLISH_INPUT_INVALID", "发布需要 publisher 与 linkService。");
  if (!preparedPath && !rawBytes) throw new CorosAuthError("PUBLISH_INPUT_INVALID", "发布需要 rawBytes 或 preparedPath。");

  // 1. repackArchive（含设备收口）+ FX-332 装机收口（报告一并带回，界面上要说清动了什么）
  /* FX-469②：**先查"这份字节是不是刚收口过"**。
     调用链上 12 处都是「先自己 preparePublishBytes，再把结果当 rawBytes 传进来」，
     第二遍是逐字节空转（幂等性有判据：test/publish-pipeline.test.mjs:143）。
     命中条件是"内容 sha256 + sanitize 选项都一致"，任何一处不同都会照常跑完整流水线，
     所以这条捷径**不可能**放走一份没做过收口/没做过 guards 的字节。 */
  const cached = preparedPath ? null : lookupPrepared(rawBytes, sanitize);
  const prepared = preparedPath
    ? { bytes: preparedBytes ? Buffer.from(preparedBytes) : await fsp.readFile(preparedPath), guards: preparedGuards || {} }
    : (cached ? { bytes: cached.bytes, guards: cached.report } : preparePublishBytesWithReport(rawBytes, sanitize));
  const bytes = prepared.bytes;
  // 2. extractMetadata（严格校验：info.json / watchface_customize.png / o_template_id / o_diy_version）
  const metadata = extractMetadata(bytes);
  // 3. srcTemplateId
  if (!metadata.sourceTemplateId) throw new CorosAuthError("PUBLISH_METADATA_INVALID", "归档缺少合法源模板 ID（info.json 的 o_template_id）。");
  const parsed = parseCorosWatchfaceZip(bytes);
  // 4. name 优先级：用户输入 > ZIP 内 name > 报错（规范 6.4，绝不发占位名）
  const resolvedName = String(name ?? "").trim() || String(metadata.watchFaceTemplateName ?? "").trim() || String(parsed?.watchface?.name ?? "").trim();
  if (!resolvedName) throw new CorosAuthError("PUBLISH_NAME_INVALID", "无法确定表盘名称（用户输入、info.json、归档解析都没有），已停止发布。");
  // 规范 4.3：name 1-100 字符 —— 在编排层就拦下，别浪费一次真实的 COROS 上传。
  if (resolvedName.length > 100) throw new CorosAuthError("PUBLISH_NAME_INVALID", `表盘名称必须 1-100 字符，当前 ${resolvedName.length} 字符。`);
  const resolvedFirmware = String(firmwareType ?? "").trim() || String(parsed?.watchface?.firmwareType ?? "").trim();

  // 5. 发布前安装性自检（FX-106b）：缺分辨率目录 / 缺 config.txt / 引用资源不存在 → 阻断
  const audit = auditDeviceArchive(bytes, resolvedFirmware);
  if (enforceInstallable && !audit.ok) {
    throw new CorosAuthError("WATCHFACE_NOT_INSTALLABLE", `发布前自检未通过，已停止发布（避免生成装不上或显示异常的表盘）：${audit.problems.join("；")}`);
  }

  // 6. buildJsonParameter → publishWithSourceFallback（含 1031 改写重试）
  /* FX-469①：**真正打 COROS 的两步一起进全局发布队列**。
     为什么是这两步一起：单独串行"创建模板"而放开"建链接"会让同一份请求并发跑出两条链接；
     一起包住才能保证"同一时刻只有一个 COROS 发布在飞"。
     去重键取**成品字节 + 机型 + 名字 + 源模板 + 语言 + 版本** —— 完全相同的并发请求
     （重复点击 / 多标签页撞在一起）只会发一次，后到的拿回同一份结果。
     ⚠ 队列**不重试**：失败与超时原样抛给调用方（超时=结果不明，自动重发可能重复创建上游资源）。 */
  const dedupeKey = [
    "pub",
    createHash("sha256").update(bytes).digest("hex").slice(0, 32),
    resolvedFirmware || "-", resolvedName, metadata.sourceTemplateId, language,
    String(watchfaceVersion ?? metadata.watchfaceVersion ?? "-"),
  ].join("|");
  const { published, link } = await enqueuePublish(dedupeKey, async () => {
    const pub = await publisher.publishWithSourceFallback({
      ...(preparedPath ? { zipPath: preparedPath, skipRepack: true } : { zipBytes: bytes }),
      template: {
        srcWatchFaceTemplateId: metadata.sourceTemplateId,
        firmwareType: resolvedFirmware,
        watchFaceTemplateName: resolvedName,
        backgroundImageId: metadata.backgroundImageId,
        watchfaceVersion: watchfaceVersion ?? metadata.watchfaceVersion,
        language,
      },
    });
    // 7. createLink
    /* FX-151：language 必须一起传给 createLink —— 分享链接的 lang/region 由此决定
       （过去只传给了 saveOrUpdateV2，createLink 侧一直是 en-US 请求头 → 英文分享页）。 */
    const { link: lk } = await linkService.createLinkForTemplate({ ...pub, fallbackExpireTimestampMs, language });
    return { published: pub, link: lk };
  });
  return { published, link, bytes, metadata, parsed, audit, guards: prepared.guards, name: resolvedName, firmwareType: resolvedFirmware };
}
