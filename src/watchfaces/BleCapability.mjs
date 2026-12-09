/**
 * BleCapability —— 「哪些机型到底能干什么」的**唯一真相源**（FX-426 / FX-427）。
 *
 * ⚠ 核心纪律（站长要求）：**四项能力互相独立，绝不塌缩成一个 `supported:true`**。
 *   一个机型"能编译出 BIN"和"能把 BIN 蓝牙推到手表上"是两件完全不同的事，
 *   混成一个布尔值就等于宣称"能编译 = 能装到手表"，那是最坏的谎言。
 *
 *   ① compile          能编译出该机型的 BIN（材料包编译器 + 本项目机型注册表都认可）
 *   ② formatValidate   产出的 BIN 能过 `encodeWatchfaceFile` 的四项格式校验
 *                      （最小/最大体积、len 字段、CRC16、faceId —— 这四项与 magic 无关）
 *   ③ bleProtocol      BLE 传输协议**已实现且该机型在协议层被接受**
 *                      —— **不再按单一 magic（旧 614A 特例）放行**，改为与 CorosLink
 *                      桌面版 `corosBleWatchfaceProtocol.encodeWatchfaceFile` 一致：
 *                      只要产物的 magic 落在「已知编译目标 magic 集合」内（即本项目
 *                      `WATCHFACE_TARGETS` 覆盖的 6 个 magic：614A/664A/093A/042R/062R/082R），
 *                      协议层就接受。Web 端 `src/web/components/ble-protocol.js` 的
 *                      `encodeWatchfaceFile` 本身就没有 magic 闸门，只做 4 项格式校验，
 *                      所以底层传输代码无需改动。
 *   ④ realWatchVerified **真机实测通过**（有一台真实手表被真正装上过）
 *
 *   ⚠ realWatchVerified 目前**全部为 false** —— 没有任何真机验证记录，不许编造。
 *     UI 必须明确区分「协议可用（bleProtocol）」与「未真机验证（realWatchVerified）」两档：
 *     蓝牙直装按钮可以亮（协议可用），但真机验证状态要单独、如实地显示出来。
 *
 * 本文件是服务端模块，但它的结论会**逐条随 BIN 清单下发到浏览器**
 * （`BinArtifactService.manifestFor`），浏览器**不再自己抄一份常量** ——
 * 抄了就是第二份真相，两边漂移时界面会撒谎。
 */
import { binTargets } from "./BinCompiler.mjs";

/** 四项能力，顺序即展示顺序。 */
export const BLE_CAPABILITY_KEYS = Object.freeze([
  "compile",
  "formatValidate",
  "bleProtocol",
  "realWatchVerified",
]);

export const BLE_CAPABILITY_LABEL = Object.freeze({
  compile: "可编译",
  formatValidate: "格式校验",
  bleProtocol: "蓝牙协议",
  realWatchVerified: "真机已验证",
});

/**
 * 参考 / 已真机对照的表（材料包 `isValidatedWatch()` 唯一返回 true 的型号）。
 * ⚠ 它**不再是协议放行闸门** —— 协议放行按 magic 集合（见下 `KNOWN_MAGICS`），
 *   此处仅用于 UI 标注「这是已真机对照的参考型号 / 已知参考固件」。
 */
export const BLE_PHASE1 = Object.freeze({
  model: "pace-pro",
  modelCode: "W332",
  resolution: "416x416",
  display: "amoled",
  magic: "614A",
  firmware: "3.2008.0",
  note: "唯一经材料包 isValidatedWatch() 真机对照的参考型号；不再作为协议放行闸门。",
});

/**
 * 已知编译目标 magic 集合（与 CorosLink 桌面 `watchfaceTargetsForMagic` 同义）。
 * 协议层接受「任意落在此集合内的 magic」，这正是 CorosLink 桌面
 * `encodeWatchfaceFile` 的真实行为（Web 端 `ble-protocol.js` 同函数本就无 magic 闸门）。
 *
 * ⚠ 这是显式登记，不是推断：集合源自 `WATCHFACE_TARGETS`（材料包权威注册表），
 *   绝不靠"magic 长得像 614A"或"分辨率一样"去放宽支持度。
 */
const KNOWN_MAGICS = Object.freeze(new Set(binTargets().map((t) => t.magic)));

/**
 * 机型 × 能力的显式登记（仅承载**无法从编译目标推导**的元数据，例如参考固件）。
 *
 * ⚠ 蓝牙协议放行**不在这里硬编码** —— 改为上面 `KNOWN_MAGICS` 集合校验，
 *   与 CorosLink 桌面一致。没有任何机型靠"magic 长得像 614A"或"分辨率一样"
 *   推断支持度（同一类推断错误本项目反复出事）；放行依据就是「该机型确有编译
 *   目标且其 magic 落在已知集合内」，这本身就是显式登记。
 */
const REGISTRY = Object.freeze({
  W332: { firmware: "3.2008.0" }, // 参考固件：材料包 isValidatedWatch() 唯一真机对照
});

/**
 * 取某个机型目标的四项能力。
 * @param {string} modelCode 机型码（W332 / W337 / …）
 * @param {string} [magic]    该目标编译产物的 magic（用于交叉校验，防"登记与产物不符"）
 * @returns {{modelCode:string, label:string, resolution:string, display:string, magic:string,
 *            firmware:string, caps:Object, installViaBle:boolean, reason:string, unknown:boolean,
 *            magicMismatch:boolean}}
 */
export function bleCapabilityOf(modelCode, magic) {
  const code = String(modelCode || "").toUpperCase().trim();
  const target = binTargets().find((t) => String(t.modelCode).toUpperCase() === code) || null;
  const reg = REGISTRY[code] || null;
  const mg = String(magic || target?.magic || "");

  /* 没登记过（不在编译目标里）⇒ 四项里除了"能不能编译"，其余一律 false，且 reason 说清是"没登记"。 */
  const compile = !!target && target.known;

  /* 协议层放行：产物 magic 必须落在已知编译目标 magic 集合内（与 CorosLink 桌面一致）。 */
  const protocolAcceptable = compile && mg && KNOWN_MAGICS.has(mg);

  const caps = {
    compile: {
      ok: compile,
      evidence: compile ? "材料包目标 + 项目机型注册表均收录" : "该机型未被编译目标收录",
      ...(compile ? {} : { reason: "该机型没有可编译目标（未登记或不认可）。" }),
    },
    formatValidate: {
      ok: compile,
      evidence: compile
        ? "encodeWatchfaceFile 四项校验（体积/len/CRC16/faceId）与 magic 无关，可执行"
        : "先要有产物才谈得上校验",
      ...(compile ? {} : { reason: "没有产物可校验。" }),
    },
    bleProtocol: protocolAcceptable
      ? {
          ok: true,
          evidence: `协议层按 magic 集合放行（与 CorosLink 桌面 encodeWatchfaceFile / watchfaceTargetsForMagic 一致）：magic=${mg} 在已知 ${KNOWN_MAGICS.size} 个目标 magic（${[...KNOWN_MAGICS].join("/")}）内。`,
        }
      : {
          ok: false,
          reason: compile
            ? `产物 magic=${mg} 不在已知目标 magic 集合内，协议层无法接受。`
            : "该机型未被编译目标收录，无法判定协议支持。",
        },
    realWatchVerified: {
      ok: false,
      reason: "尚无真机实测记录（阶段一未做真机验证）。",
    },
  };

  /* 交叉校验：产物 magic 必须与该目标「应有」的 magic 一致。
     登记说支持、底层也认这个 magic，但若产物 magic 根本不是该目标该有的
     （例如把 W336 的 093A 当成 W332 的 614A 来装）⇒ 立刻降级并给真因。
     （防"改了目标配置但漏改能力登记"或"母版串了机型"这类静默漂移。） */
  let magicMismatch = false;
  if (compile && target && mg && target.magic && mg !== target.magic) {
    magicMismatch = true;
    caps.bleProtocol = {
      ok: false,
      reason: `产物 magic=${mg} 与该目标应有的 ${target.magic} 不符（登记/编译/母版漂移）。`,
    };
  }

  const installViaBle = !!(caps.compile.ok && caps.formatValidate.ok && caps.bleProtocol.ok);
  const firstReason = ["compile", "formatValidate", "bleProtocol"]
    .map((k) => caps[k].reason)
    .find((r) => !!r) || "";

  return {
    modelCode: code,
    label: target?.deviceName || target?.label || "",
    resolution: target?.resolution || "",
    display: target?.display || "",
    magic: mg,
    firmware: String(reg?.firmware || ""),
    caps,
    installViaBle,
    reason: installViaBle ? "" : firstReason,
    unknown: !target,
    magicMismatch,
  };
}

/** 全量能力清单（后台「蓝牙支持度」面板与测试共用）。 */
export function bleCapabilityList() {
  return binTargets().map((t) => bleCapabilityOf(t.modelCode, t.magic));
}

/** 浏览器/UI 用的环境判据文案 —— 服务端与前端共用同一套措辞，不许各写一份。 */
export const BLE_ENV_REASON = Object.freeze({
  NO_API: "此浏览器不支持 Web Bluetooth（需 Chrome / Edge / Android）。",
  NOT_SECURE: "蓝牙需要 HTTPS 安全环境，当前页面不是安全上下文。",
  EMBEDDED: "后台预览框里不能真的连蓝牙（预览只做展示）。",
});
