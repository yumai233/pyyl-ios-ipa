/**
 * follow-links.ts — 「关注我们」的跳转目标（微信 / 公众号 / 抖音）
 *
 * 先说结论（可核）：
 *   · 微信**没有公开的“关注某个公众号”深链**：`weixin://` 只能打开微信本身；
 *     官方曾用 `weixin://profile/<biz>` 打开资料页，但没有公开文档、各版本行为不一致；
 *   · 抖音有 scheme（`snssdk1128://user/profile/<数字 UID>`）——注意它要的是**数字 uid**，
 *     传 sec_uid（MS4wLjABAAAA…）会打开抖音但主页空白（2026-12-16 实测）；
 *     没装 App 时回落到网页 `https://www.douyin.com/user/<sec_uid>`（网页用 sec_uid）；
 *   · iOS 要能 canOpenURL 必须在 Info.plist 的 `LSApplicationQueriesSchemes` 里声明；
 *     Android 11+ 要在 manifest `<queries>` 里声明包名/意图。
 *
 * 因此这里做的是“**尽力跳转 + 明确降级**”，不是“强制关注”（应用商店也不允许强制）。
 * 每个目标都按「App 深链 → 网页」顺序尝试，并把每一步结果交给调用方展示。
 */
import {Linking} from 'react-native';

/** 站长 2026-12-09 提供的真实主页：抖音分享短链（打开会进 TA 的主页）。 */
export const DOUYIN_SHARE_URL = 'https://v.douyin.com/okx60jHTiJI/';
export const WECHAT_OA_NAME = '跑有引力';
/** 站长抖音主页的**数字 uid**（由分享短链解析的 from_user_id / social_author_id 得到；scheme 用这个）。 */
export const DOUYIN_UID = '7516013755056522299';
/** 从分享短链解析出来的真实 sec_uid（网页主页用这个）。 */
export const DOUYIN_SEC_UID = 'MS4wLjABAAAAZchG0jdZt8OxeogKLQfjhJSrFwF-Gfx9_LRvojH4j2mGo9DfMI7x-Y04PzhzG4ud';

export const DEFAULT_FOLLOW_CONFIG = {
  wechatName: WECHAT_OA_NAME,
  douyinUid: DOUYIN_UID,
  douyinUser: DOUYIN_SEC_UID,
  douyinShareUrl: DOUYIN_SHARE_URL,
} as const;

export type FollowConfig = {
  /** 抖音数字 UID（`snssdk1128://user/profile/<uid>` 只认数字 UID；秒传 sec_uid 会空白） */
  douyinUid?: string;
  /** 抖音分享短链（网页兜底） */
  douyinShareUrl?: string;
  /** 公众号名称（给用户搜索/扫码用；没有公开的关注深链） */
  wechatName?: string;
  /** 公众号 biz（形如 MzA...，只有拿到时才尝试 profile 深链） */
  wechatBiz?: string;
  /** 抖音主页 sec_uid（形如 MS4wLjABAAAA...；仅用于网页链接，不塞进 scheme） */
  douyinUser?: string;
  /** 抖音主页网页兜底 */
  douyinUrl?: string;
};

export type FollowAttempt = {url: string; kind: 'app' | 'profile' | 'web'};

export type FollowTargetId = 'wechat' | 'wechat-oa' | 'douyin';

/** 只做纯函数：给定配置，算出每个目标按顺序要尝试的 URL。测试直接调。 */
export function buildFollowAttempts(config: FollowConfig = {}): Record<FollowTargetId, FollowAttempt[]> {
  const biz = String(config.wechatBiz || '').trim();
  const douyinUidRaw = String(config.douyinUid || '').trim();
  const douyinUser = String(config.douyinUser || '').trim();
  /* scheme 只认数字 UID；sec_uid 走网页。若调用方把数字串放 douyinUser 也照数字处理。 */
  const numericUid = /^\d+$/.test(douyinUidRaw)
    ? douyinUidRaw
    : (/^\d+$/.test(douyinUser) ? douyinUser : '');
  const secUid = douyinUser && douyinUser !== numericUid ? douyinUser : '';
  const douyinShare = String(config.douyinShareUrl || '').trim();
  const douyinWeb = String(config.douyinUrl || '').trim()
    || (secUid ? `https://www.douyin.com/user/${secUid}` : numericUid ? `https://www.douyin.com/user/${numericUid}` : 'https://www.douyin.com/');
  const douyin: FollowAttempt[] = [];
  if (numericUid) {
    /* 已实测：user/profile/<sec_uid> 会打开抖音但主页空白；必须传数字 uid。 */
    douyin.push({url: `snssdk1128://user/profile/${encodeURIComponent(numericUid)}`, kind: 'profile'});
  }
  if (numericUid || secUid || douyinShare) {
    douyin.push({url: douyinWeb, kind: 'web'});
    if (douyinShare && douyinShare !== douyinWeb) douyin.push({url: douyinShare, kind: 'web'});
  }
  if (!douyin.length) {
    douyin.push({url: 'snssdk1128://', kind: 'app'}, {url: douyinWeb, kind: 'web'});
  }
  return {
    wechat: [{url: 'weixin://', kind: 'app'}, {url: 'https://weixin.qq.com/', kind: 'web'}],
    'wechat-oa': biz
      ? [
          {url: `weixin://profile/${encodeURIComponent(biz)}`, kind: 'profile'},
          {url: 'weixin://', kind: 'app'},
        ]
      : [{url: 'weixin://', kind: 'app'}],
    douyin,
  };
}

export type FollowResult = {
  ok: boolean;
  target: FollowTargetId;
  openedUrl: string | null;
  attempts: {url: string; canOpen: boolean; opened: boolean; error?: string}[];
  hint: string;
};

async function canOpen(url: string): Promise<boolean> {
  try {
    return await Linking.canOpenURL(url);
  } catch {
    return false;
  }
}

/** FX-2682：把作者主页上的抖音链接映射成跳转配置。
 *  站长本人的规范主页 → 数字 UID 深链（snssdk1128://user/profile/<数字uid>）；
 *  别把站长的 uid 套到其他作者身上：未知作者只有 sec_uid 时仍走网页兜底。 */
export function douyinConfigFromUrl(url: string): FollowConfig | null {
  const raw = String(url || '').trim();
  const m = raw.match(/^https?:\/\/(?:www\.)?(?:douyin\.com|iesdouyin\.com)\/user\/([^/?#]+)/i);
  if (!m) return null;
  let id = m[1];
  try {
    id = decodeURIComponent(id);
  } catch {}
  if (!id) return null;
  if (id === DOUYIN_SEC_UID) return {...DEFAULT_FOLLOW_CONFIG, douyinUser: id, douyinUrl: raw};
  if (/^\d+$/.test(id)) return {douyinUid: id, douyinUser: id, douyinUrl: raw};
  return {douyinUser: id, douyinUrl: raw};
}

export async function openFollowTarget(
  target: FollowTargetId,
  config: FollowConfig = {},
): Promise<FollowResult> {
  const attempts = buildFollowAttempts(config)[target] ?? [];
  const log: FollowResult['attempts'] = [];
  let openedUrl: string | null = null;
  for (const attempt of attempts) {
    /* FX-2682：App 深链不先问 canOpenURL，直接 openURL。
       iOS 的 canOpenURL 对自定义 scheme 会偶发返回 false（白名单虽已声明），
       旧逻辑因此跳过 snssdk1128:// 降级到 https ⇒ 开 Safari，还要再点「打开」。
       直接 openURL：装上抖音就直达主页；没装会 reject，再继续走后面的网页兜底。 */
    if (attempt.kind !== 'web') {
      try {
        await Linking.openURL(attempt.url);
        log.push({url: attempt.url, canOpen: true, opened: true});
        openedUrl = attempt.url;
        break;
      } catch (error) {
        log.push({
          url: attempt.url,
          canOpen: await canOpen(attempt.url),
          opened: false,
          error: String((error as Error)?.message ?? error),
        });
        continue;
      }
    }
    const openable = await canOpen(attempt.url);
    if (!openable) {
      log.push({url: attempt.url, canOpen: false, opened: false});
      continue;
    }
    try {
      await Linking.openURL(attempt.url);
      log.push({url: attempt.url, canOpen: true, opened: true});
      openedUrl = attempt.url;
      break;
    } catch (error) {
      log.push({url: attempt.url, canOpen: true, opened: false, error: String((error as Error)?.message ?? error)});
    }
  }
  const hint =
    target === 'wechat-oa'
      ? `微信没有公开的“关注公众号”深链；已尽力打开微信${config.wechatName ? `，请在微信里搜索「${config.wechatName}」并关注` : ''}。`
      : target === 'douyin'
        ? openedUrl?.startsWith('snssdk1128')
          ? '已打开抖音个人主页。'
          : '没有直接打开抖音（未安装/未声明 scheme），已打开网页主页。'
        : openedUrl
          ? '已打开微信。'
          : '没有打开微信（未安装/未声明 scheme）。';
  return {ok: Boolean(openedUrl), target, openedUrl, attempts: log, hint};
}
