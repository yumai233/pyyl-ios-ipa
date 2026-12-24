import React, {useCallback, useState} from 'react';
import {Linking, NativeModules, ScrollView, StyleSheet, View} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {PageHeader} from '../../ui/PageHeader';
import {Button} from '../../ui/Button';
import {Text} from '../../ui/Text';
import {colors, radius, space} from '../../design/tokens';

/**
 * 开发者模式专用：微信公众号（跑有引力）跳转逐项真机测试。
 * - 每个按钮独立执行，不自动降级、不串联方案；成功/失败均显示原始 canOpenURL / openURL 结果与错误信息。
 * - 仅从设置 → 开发者模式进入，普通用户不可见，也不改动任何现有正式跳转逻辑。
 */
const OA_NAME = '跑有引力';
const OA_GH_ID = 'gh_7d148dd3bc04';
const QR_URL = 'http://weixin.qq.com/r/mp/OBFyatLEkI-vrZYJ90Qq';
const PROFILE_SCHEME_URL = `weixin://profile/${OA_GH_ID}`;
const ARTICLE_URL = 'https://mp.weixin.qq.com/s/uXw78YekwR4eXtv8lem3jA';

type TestKey = 'sdk' | 'profile' | 'qr' | 'profileExt' | 'article' | 'other';

type TestResult = {
  ok: boolean;
  ranAt: string;
  lines: string[];
};

type CaseDef = {
  key: TestKey;
  title: string;
  desc: string;
  url?: string;
  buttonLabel: string;
};

const CASES: CaseDef[] = [
  {
    key: 'sdk',
    title: '1. 微信官方 OpenSDK 跳转公众号',
    desc: `目标公众号：${OA_NAME}（原始 ID ${OA_GH_ID}）。需要一个已集成并注册的微信 OpenSDK 原生模块。`,
    buttonLabel: '执行 OpenSDK 跳转测试',
  },
  {
    key: 'profile',
    title: '2. weixin://profile 深链跳转',
    desc: PROFILE_SCHEME_URL,
    url: PROFILE_SCHEME_URL,
    buttonLabel: '执行 weixin://profile 测试',
  },
  {
    key: 'qr',
    title: '3. 微信二维码原始链接跳转',
    desc: QR_URL,
    url: QR_URL,
    buttonLabel: '执行二维码链接测试',
  },
  {
    key: 'profileExt',
    title: '4. 公众号 profile_ext 主页跳转（获取真实 __biz 后启用）',
    desc: '先从公众号文章页抓取真实 __biz；取不到就明确失败并保持不可用。',
    buttonLabel: '抓取 __biz 并测试 profile_ext',
  },
  {
    key: 'article',
    title: '5. 公众号文章跳转',
    desc: ARTICLE_URL,
    url: ARTICLE_URL,
    buttonLabel: '执行公众号文章测试',
  },
  {
    key: 'other',
    title: '6. 其他方案：weixin:// 打开微信',
    desc: '微信官方通用 scheme，只能打开微信首页，无法直接进入公众号主页；仅用于验证微信是否可被拉起。',
    url: 'weixin://',
    buttonLabel: '执行 weixin:// 测试',
  },
];

function errText(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  return String(error ?? '未知错误');
}

async function probe(url: string): Promise<{canOpen: boolean; canOpenError?: string; opened: boolean; openError?: string}> {
  let canOpen = false;
  let canOpenError: string | undefined;
  try {
    canOpen = await Linking.canOpenURL(url);
  } catch (error) {
    canOpenError = errText(error);
  }
  let opened = false;
  let openError: string | undefined;
  try {
    await Linking.openURL(url);
    opened = true;
  } catch (error) {
    openError = errText(error);
  }
  return {canOpen, canOpenError, opened, openError};
}

async function fetchBizFromArticle(): Promise<{biz?: string; detail: string}> {
  try {
    const res = await fetch(ARTICLE_URL, {
      headers: {Accept: 'text/html,application/xhtml+xml'},
      cache: 'no-store',
    });
    if (!res.ok) return {detail: `文章页请求失败：HTTP ${res.status}`};
    const html = await res.text();
    const patterns = [
      /[?&]__biz=([A-Za-z0-9%+=/_-]{8,})/,
      /"__biz"\s*:\s*"([^"]+)"/,
      /var\s+biz\s*=\s*["']([^"']+)["']/,
    ];
    for (const pattern of patterns) {
      const m = html.match(pattern);
      if (m && m[1]) return {biz: decodeURIComponent(m[1]), detail: `已从文章页提取 __biz=${decodeURIComponent(m[1])}`};
    }
    return {detail: '文章页已返回，但未包含可识别的 __biz（可能需要微信内打开/风控页）'};
  } catch (error) {
    return {detail: `文章页抓取失败：${errText(error)}`};
  }
}

export function WechatJumpTestScreen({onBack}: {onBack: () => void}) {
  const insets = useSafeAreaInsets();
  const [busy, setBusy] = useState<TestKey | null>(null);
  const [results, setResults] = useState<Partial<Record<TestKey, TestResult>>>({});

  const save = useCallback((key: TestKey, ok: boolean, lines: string[]) => {
    setResults(prev => ({
      ...prev,
      [key]: {ok, ranAt: new Date().toLocaleTimeString(), lines},
    }));
  }, []);

  const runCase = useCallback(
    async (item: CaseDef) => {
      if (busy) return;
      setBusy(item.key);
      try {
        if (item.key === 'sdk') {
          const mods = NativeModules as Record<string, any>;
          const sdk =
            mods.WechatOpenSDK ||
            mods.WeChatSdk ||
            mods.Wechat ||
            mods.RNWechat ||
            mods.WechatModule;
          const fn =
            sdk?.openOfficialAccount ||
            sdk?.launchOfficialAccount ||
            sdk?.openOfficialAccountProfile ||
            sdk?.isWXAppInstalled && sdk?.openWXApp;
          if (!sdk || typeof fn !== 'function') {
            save(item.key, false, [
              '调用结果：❌ 不可调用',
              '原因：当前安装包未接入微信官方 OpenSDK 原生模块（未找到 WechatOpenSDK 及其跳转方法）。',
              '说明：微信 OpenSDK 公开接口没有「直接打开公众号主页/关注页」能力；本按钮不会伪造成功，也不会自动改用其它方案。',
              `公众号信息：${OA_NAME} / ${OA_GH_ID}`,
            ]);
          } else {
            try {
              const out = await fn.call(sdk, {
                ghid: OA_GH_ID,
                userName: OA_GH_ID,
                url: PROFILE_SCHEME_URL,
              });
              save(item.key, true, [
                '调用结果：✅ 原生模块返回成功',
                `返回：${JSON.stringify(out ?? null)}`,
                `公众号：${OA_NAME} / ${OA_GH_ID}`,
              ]);
            } catch (error) {
              save(item.key, false, [
                '调用结果：❌ 调用失败',
                `错误：${errText(error)}`,
                `公众号：${OA_NAME} / ${OA_GH_ID}`,
              ]);
            }
          }
          return;
        }

        if (item.key === 'profileExt') {
          const found = await fetchBizFromArticle();
          const baseLines = [`文章页抓取：${found.detail}`];
          if (!found.biz) {
            save(item.key, false, [
              '调用结果：❌ 未启用（没有拿到真实 __biz）',
              ...baseLines,
              '没有尝试打开 profile_ext，避免用错误参数产生假结果。',
            ]);
            return;
          }
          const url = `weixin://profile_ext?__biz=${encodeURIComponent(found.biz)}`;
          const r = await probe(url);
          save(item.key, r.opened, [
            `实际测试地址：${url}`,
            `canOpenURL：${r.canOpen ? 'true' : 'false'}${r.canOpenError ? `（错误：${r.canOpenError}）` : ''}`,
            `openURL：${r.opened ? '调用成功' : '调用失败'}`,
            ...(r.openError ? [`openURL 错误：${r.openError}`] : []),
            ...baseLines,
          ]);
          return;
        }

        const url = String(item.url || '');
        const r = await probe(url);
        save(item.key, r.opened, [
          `测试地址：${url}`,
          `canOpenURL：${r.canOpen ? 'true' : 'false'}${r.canOpenError ? `（错误：${r.canOpenError}）` : ''}`,
          `openURL：${r.opened ? '调用成功' : '调用失败'}`,
          ...(r.openError ? [`openURL 错误：${r.openError}`] : []),
          '未自动降级到其它方案。',
        ]);
      } finally {
        setBusy(null);
      }
    },
    [busy, save],
  );

  return (
    <View style={[styles.root, {paddingTop: insets.top}]}>
      <PageHeader title="微信公众号跳转测试" onBack={onBack} />
      <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
        <View style={styles.card}>
          <Text variant="secondary" weight="700">测试对象</Text>
          <Text variant="label" color="muted2" style={styles.infoLine}>公众号：{OA_NAME}</Text>
          <Text variant="label" color="muted2" style={styles.infoLine}>原始 ID：{OA_GH_ID}</Text>
          <Text variant="label" color="muted2" style={styles.infoLine}>二维码：{QR_URL}</Text>
          <Text variant="label" color="muted2" style={styles.infoLine}>文章：{ARTICLE_URL}</Text>
          <Text variant="caption" color="muted2" style={styles.infoLine}>
            每个按钮独立执行，不自动降级；结果只如实显示 canOpenURL / openURL 的返回或错误。
          </Text>
        </View>

        {CASES.map(item => {
          const res = results[item.key];
          const running = busy === item.key;
          return (
            <View key={item.key} style={styles.card}>
              <Text variant="secondary" weight="700">{item.title}</Text>
              <Text variant="caption" color="muted2" style={styles.desc}>{item.desc}</Text>
              <Button
                label={running ? '执行中…' : item.buttonLabel}
                variant="secondary"
                full
                loading={running}
                onPress={() => void runCase(item)}
                style={styles.btn}
              />
              {res ? (
                <View style={[styles.result, res.ok ? styles.resultOk : styles.resultFail]}>
                  <Text variant="label" weight="700" color={res.ok ? 'ok' : 'err'}>
                    {res.ok ? '✅ 本次调用成功' : '❌ 本次调用失败 / 不可用'} · {res.ranAt}
                  </Text>
                  {res.lines.map((line, i) => (
                    <Text key={i} variant="caption" color="muted" style={styles.resultLine}>{line}</Text>
                  ))}
                </View>
              ) : null}
            </View>
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  body: {padding: space.l, gap: space.m, paddingBottom: space.xxl},
  card: {
    backgroundColor: colors.panel,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    padding: space.l,
    gap: space.s,
  },
  infoLine: {lineHeight: 18},
  desc: {lineHeight: 18},
  btn: {marginTop: space.xs},
  result: {
    marginTop: space.xs,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    padding: space.m,
    gap: 4,
  },
  resultOk: {backgroundColor: colors.panel2, borderColor: colors.ok},
  resultFail: {backgroundColor: colors.panel2, borderColor: colors.err},
  resultLine: {lineHeight: 18},
});