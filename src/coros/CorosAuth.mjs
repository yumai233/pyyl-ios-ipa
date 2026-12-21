import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const MOBILE_APP_KEY = "3475792298363620";
const MOBILE_LOGIN_IV = "weloop3_2015_03#";
const REGIONS = {
  us: "https://api.coros.com/coros",
  eu: "https://apieu.coros.com/coros",
  cn: "https://apicn.coros.com/coros"
};
const COUNTRY_MCC = { AU: "505", CA: "302", CN: "460", DE: "262", ES: "214", FR: "208", GB: "234", IT: "222", JP: "440", KR: "450", NZ: "530", US: "310" };

export class CorosAuthError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function encryptMobileLoginField(value) {
  const key = Buffer.from(MOBILE_APP_KEY, "utf8");
  const bytes = Buffer.from(value, "utf8");
  for (let index = 0; index < bytes.length; index += 1) bytes[index] ^= key[index % key.length];
  const cipher = crypto.createCipheriv("aes-128-cbc", key, Buffer.from(MOBILE_LOGIN_IV, "utf8"));
  return Buffer.concat([cipher.update(bytes), cipher.final()]).toString("base64");
}

export function buildLoginPayload(email, password, checkStatus) {
  if (!email || !password) throw new CorosAuthError("COROS_LOGIN_INPUT_INVALID", "COROS email and password are required.");
  const pwdHash = crypto.createHash("md5").update(password, "utf8").digest("hex");
  return {
    account: encryptMobileLoginField(email), accountType: 2, appKey: MOBILE_APP_KEY,
    checkStatus, clientType: 1, hasHrCalibrated: 0, kbValidity: 0,
    pwd: encryptMobileLoginField(pwdHash),
    region: buildMobileLoginRegion(),
    skipValidation: false
  };
}

/**
 * 规范 2.2：登录 body 的 region 是 **JSON 对象** `{"mcc":"460","mnc":"0","simMcc":"460"}`。
 * 这里曾用 Kotlin 数据类 toString 形式的 `DomainRegion(...)` 字符串 —— 与规范不一致，已按规范改为对象。
 * mcc 取本机区域推断的国家码，推断不出时回退规范示例的 460。
 */
function buildMobileLoginRegion() {
  const options = Intl.DateTimeFormat().resolvedOptions();
  const locale = options.locale ?? "en-US";
  const countryCode = locale.match(/[-_]([A-Z]{2})\b/)?.[1]?.toUpperCase() ?? "CN";
  const mcc = COUNTRY_MCC[countryCode] ?? "460";
  return { mcc, mnc: "0", simMcc: mcc };
}

function resultOf(envelope) { return String(envelope?.result ?? envelope?.apiCode ?? ""); }

/** Android 证据：登录成功判定接受 result=0000 / 0 / 200 三值。 */
export function isLoginResultSuccess(envelope) {
  return ["0000", "0", "200"].includes(resultOf(envelope));
}

/** 从**原始 JSON 文本**里取一个整数属性（不做 JSON.parse —— 19 位的 id 解析成 Number 会丢精度）。
 *  FX-1498：高驰登录响应里的 `userId` 可能是裸数字 `"userId":480…`，也可能是字符串
 *  `"userId":"480…"`（不同端/不同版本都见过）。以前只认裸数字 ⇒ 存下来的会话里没有 userId
 *  ⇒ `mobileHeaders()` 退回 `"userId":0` ⇒ 高驰一律回 "Access token is invalid"，
 *  而界面把它翻译成「会话已过期，请重新登录」，于是站长重登多少次都一样。
 *  这里两种写法都取，取出来**仍是字符串**（不丢精度）。 */
function extractIntegerJsonProperty(raw, property) {
  const escaped = property.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`"${escaped}"\\s*:\\s*"?([0-9]+)"?`).exec(raw)?.[1];
}

export class EncryptedSessionStore {
  constructor(filePath) { this.filePath = filePath; }

  async save(session, passphrase) {
    if (!passphrase || passphrase.length < 12) throw new CorosAuthError("SESSION_PASSPHRASE_INVALID", "Use a session passphrase of at least 12 characters.");
    const salt = crypto.randomBytes(16);
    const key = crypto.scryptSync(passphrase, salt, 32);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(session), "utf8"), cipher.final()]);
    const payload = { version: 1, kdf: "scrypt", salt: salt.toString("base64"), iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), ciphertext: ciphertext.toString("base64") };
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    await fs.writeFile(this.filePath, JSON.stringify(payload), { encoding: "utf8", mode: 0o600 });
  }

  async load(passphrase) {
    let stored;
    try { stored = JSON.parse(await fs.readFile(this.filePath, "utf8")); }
    catch (error) {
      if (error?.code === "ENOENT") return null;
      throw new CorosAuthError("SESSION_STORE_UNREADABLE", "The encrypted COROS session cannot be read.");
    }
    try {
      const key = crypto.scryptSync(passphrase, Buffer.from(stored.salt, "base64"), 32);
      const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(stored.iv, "base64"));
      decipher.setAuthTag(Buffer.from(stored.tag, "base64"));
      const session = JSON.parse(Buffer.concat([decipher.update(Buffer.from(stored.ciphertext, "base64")), decipher.final()]).toString("utf8"));
      if (!session.accessToken || !session.region || !REGIONS[session.region]) throw new Error("invalid session");
      return session;
    } catch { throw new CorosAuthError("SESSION_DECRYPT_FAILED", "The COROS session passphrase is invalid or the session is corrupted."); }
  }
}

export class CorosAuth {
  constructor({ fetchImpl = fetch, installId = crypto.randomBytes(16).toString("hex") } = {}) { this.fetchImpl = fetchImpl; this.installId = installId; }

  /* 中国大陆本地发布：默认区域固定 CN（apicn.coros.com），不按英文/美国区域发。 */
  async login({ email, password, region = "cn" }) {
    if (!REGIONS[region]) throw new CorosAuthError("COROS_REGION_INVALID", "Region must be us, eu, or cn.");
    let response = await this.#postLogin(email, password, region, 1);
    // Android 证据：result=1115 时，将 checkStatus 改为 0 再重试一次。
    if (resultOf(response.envelope) === "1115") response = await this.#postLogin(email, password, region, 0);
    if (!isLoginResultSuccess(response.envelope)) throw new CorosAuthError("COROS_LOGIN_REJECTED", response.envelope?.message?.trim() || "COROS rejected the login.");
    const accessToken = response.envelope?.data?.accessToken?.trim();
    if (!accessToken) throw new CorosAuthError("COROS_LOGIN_TOKEN_MISSING", "COROS login succeeded without a usable session token.");
    return { accessToken, userId: extractIntegerJsonProperty(response.raw, "userId"), region };
  }

  async #postLogin(email, password, region, checkStatus) {
    let response;
    try {
      response = await this.fetchImpl(`${REGIONS[region]}/user/login`, { method: "POST", headers: { Accept: "application/json, text/plain, */*", "Content-Type": "application/json", "app-state": "foreground", "request-time": String(Date.now()) }, body: JSON.stringify(buildLoginPayload(email, password, checkStatus)), signal: AbortSignal.timeout(15_000) });
    } catch { throw new CorosAuthError("COROS_LOGIN_NETWORK_ERROR", "COROS login request failed."); }
    if (!response.ok) throw new CorosAuthError("COROS_LOGIN_HTTP_ERROR", `COROS login returned HTTP ${response.status}.`);
    const raw = await response.text();
    try { return { raw, envelope: JSON.parse(raw) }; }
    catch { throw new CorosAuthError("COROS_LOGIN_RESPONSE_INVALID", "COROS login returned unreadable JSON."); }
  }
}

export { REGIONS, extractIntegerJsonProperty };
