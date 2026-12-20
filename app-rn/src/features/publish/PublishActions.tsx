/**
 * PublishActions.tsx —— **唯一**的发布界面（简易编辑器 / 完整编辑器共用）
 *
 * 站长 2026-12-13：
 *   「不要多写发布界面。未来不管是简易发布器还是复杂发布器，
 *    它的发布界面一定是一致的、和谐的。」
 *
 * 这里只负责「长什么样」：选机型 → 填名字/简介 → 编译 → 自己用 / 发布 / 分享。
 * 具体怎么编译、怎么装机、怎么上架由调用方通过回调注入（两个编辑器的链路不同）。
 */
import React, {useEffect, useMemo, useRef, useState} from 'react';
import {ActivityIndicator, Animated, Image, ScrollView, StyleSheet, Switch, TextInput, View} from 'react-native';
import {colors, radius, space} from '../../design/tokens';
import {dur, easing} from '../../design/motion';
import {Text} from '../../ui/Text';
import {Button} from '../../ui/Button';
import {Icon} from '../../ui/Icon';
import {Pressable} from '../../ui/Pressable';
import {DEFAULT_PUBLISH_MODEL, PUBLISH_FAMILIES, PUBLISH_MODELS, type PublishModel} from '../../domain/publishModels';

export type PublishMeta = {name: string; description: string; author: string; coverDataUrl?: string};
export type PublishCompiled = {label: string; detail?: string} | null;

export type PublishActionsProps = {
  /** 默认选中的机型（例如当前连接的手表）；不传就用最高分辨率。 */
  initialModel?: PublishModel | null;
  /** 编译结果（显示用什么机型、多大）。 */
  compiled?: PublishCompiled;
  installed?: boolean;
  publishedUrl?: string;
  busy?: '' | 'compile' | 'install' | 'publish';
  message?: string;
  errors?: string[];
  /** 发布需要登录；false 时显示「去登录」。 */
  canPublish?: boolean;
  onLogin?: () => void;
  onCompile: (model: PublishModel) => void;
  onInstall: (model: PublishModel) => void;
  onPublish: (model: PublishModel, meta: PublishMeta) => void;
  onShare?: (url: string) => void;
  /** 可选：默认名字。**2026-12-18 起不再预填**（站长：永远让用户自己填表盘名）。 */
  defaultName?: string;
  defaultAuthor?: string;
  defaultDescription?: string;
  /** 发布按钮文案（两个编辑器都用同一句）。 */
  publishLabel?: string;
  /** FX-2237cf：默认封面（通常是当前表盘的渲染图 / 预览图）。 */
  coverUri?: string;
  /** FX-2237ch：发布高级设置（design.publishMeta）。 */
  publishMeta?: Record<string, any>;
  onPublishMetaChange?: (patch: Record<string, any>) => void;
  /** 表盘名变更（同步回草稿，避免草稿一直叫「未命名表盘」）。 */
  onNameChange?: (name: string) => void;
  /** FX-2237ck：整屏发布页 —— 内容滚动、底部动作条固定在屏幕底部。 */
  fill?: boolean;
  /** 当前已连接手表对应的编译目标（内部自动沿用，界面不再选/显示机型）。 */
  connectedModel?: PublishModel | null;
  /** FX-2658：未连接蓝牙时打开统一的 WatchConnectSheet；必须连接后才能安装。 */
  onConnect?: () => void;
  /** 取消（整屏发布页底部动作条）。 */
  onClose?: () => void;
  /** 安装完成后「去我的表盘」（可选）。 */
  onOpenMyFaces?: () => void;
  /** 0–1：当前编译进度（来自编辑器）。 */
  compileProgress?: number | null;
  /** 0–1：当前安装（传输）进度。 */
  installProgress?: number | null;
  /** FX-2319：编译/安装失败的运行时错误 —— 必须画在发布页自己里面（根级 Toast 会被整屏 Modal 盖住）。 */
  errorMessage?: string;
};

export function PublishActions({
  initialModel,
  compiled = null,
  installed = false,
  publishedUrl = '',
  busy = '',
  message = '',
  errors = [],
  canPublish = true,
  onLogin,
  onCompile,
  onInstall,
  onPublish,
  onShare,
  defaultAuthor = '',
  defaultDescription = '',
  publishLabel = '上传到社区',
  coverUri = '',
  publishMeta = {},
  onPublishMetaChange,
  onNameChange,
  fill = false,
  connectedModel = null,
  onConnect,
  onClose,
  onOpenMyFaces,
  compileProgress = null,
  installProgress = null,
  errorMessage = '',
}: PublishActionsProps) {
  /* 2026-12-15（站长）：机型彻底去除 —— 不再让用户选机型；静默沿用已连接手表/初始/默认目标。 */
  /* 2026-12-15（站长）：恢复机型切换 —— 默认已连接手表/默认机型，可手动切到任意机型（按所选分辨率编译）。 */
  const [model, setModel] = useState<PublishModel>(initialModel ?? connectedModel ?? DEFAULT_PUBLISH_MODEL);
  const [modelOpen, setModelOpen] = useState(false);
  /* 2026-12-18（站长）：安装机型跟着「当前连上的那只表」走 —— 用户没手动改过机型时，
     连上的手表一变，这里就自动换成它，不用用户自己选。手动选过就尊重用户的选择。 */
  const manualModelRef = useRef(false);
  useEffect(() => {
    if (!connectedModel || manualModelRef.current) return;
    setModel(connectedModel);
  }, [connectedModel]);
  const [step, setStep] = useState<1 | 2>(1);
  const [cover, setCover] = useState(coverUri);
  /* 抓封面是异步的：打开安装页后才拿到，到了就换上去（用户不需要手动选图）。 */
  useEffect(() => { if (coverUri) setCover(coverUri); }, [coverUri]);
  const [moreOpen, setMoreOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  /* 2026-12-18（站长）：名字框永远空的 —— 不预填「未命名表盘」，也不预填模板名。 */
  const [name, setName] = useState('');
  /* FX-2660：表盘名为空时不再把「下一步」变灰让人猜原因；点击时给明确提醒并聚焦输入框。 */
  const [nameError, setNameError] = useState('');
  const nameInputRef = useRef<TextInput>(null);
  const [author, setAuthor] = useState(defaultAuthor);
  const [description, setDescription] = useState(defaultDescription);
  const meta = useMemo<PublishMeta>(() => ({name: name.trim(), description: description.trim(), author: author.trim(), coverDataUrl: cover}), [name, description, author, cover]);
  const compiling = busy === 'compile';
  const installing = busy === 'install';
  const publishing = busy === 'publish';
  const activeProgress = installing ? installProgress : compiling ? compileProgress : null;
  const activeRatio = activeProgress == null ? null : Math.max(0, Math.min(1, activeProgress));
  /* FX-2660：编译阶段引擎只回报阶段文案、没有逐帧百分比（0/空都当作不确定态）——
     显示流动光带动画，而不是停在「正在编译 0%」的一颗小点让用户以为卡死。 */
  const indeterminate = activeRatio == null || activeRatio <= 0;
  const progressFill = useRef(new Animated.Value(0)).current;
  const slide = useRef(new Animated.Value(0)).current;
  const [trackW, setTrackW] = useState(0);
  useEffect(() => {
    if (activeRatio == null || activeRatio <= 0) return;
    /* FX-2323：编译/安装按钮里的读条改为补间宽度（不再静态 width 跳格）。 */
    Animated.timing(progressFill, {
      toValue: Math.max(0.02, activeRatio),
      duration: dur.accent,
      easing: easing.decel,
      useNativeDriver: false,
    }).start();
  }, [activeRatio, progressFill]);
  useEffect(() => {
    if (!(compiling || installing) || !indeterminate) {
      slide.stopAnimation?.();
      slide.setValue(0);
      return;
    }
    /* 引擎编译没有逐帧真实进度：不伪造百分比，轨道里一条平滑来回的光带表示「正在处理」。 */
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(slide, {toValue: 1, duration: dur.shimmer, easing: easing.linear, useNativeDriver: true}),
        Animated.timing(slide, {toValue: 0, duration: dur.shimmer, easing: easing.linear, useNativeDriver: true}),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [compiling, installing, indeterminate, slide]);
  const requireName = (forInstall = false): boolean => {
    if (name.trim()) {
      if (nameError) setNameError('');
      return true;
    }
    setNameError(
      forInstall
        ? '请先填写表盘名字，再安装到手表。'
        : '请先填写表盘名字，再点击下一步。',
    );
    setStep(1);
    const timer = setTimeout(() => {
      try { nameInputRef.current?.focus?.(); } catch { /* 聚焦失败不阻断提醒 */ }
    }, 60);
    if (typeof (timer as unknown as {unref?: () => void})?.unref === 'function') {
      (timer as unknown as {unref: () => void}).unref();
    }
    return false;
  };
  const fillWidth = progressFill.interpolate({inputRange: [0, 1], outputRange: ['0%', '100%']});
  const slideX = slide.interpolate({
    inputRange: [0, 1],
    outputRange: [0, Math.max(0, trackW * 0.58)],
  });


  return (
    <View style={[styles.root, fill && styles.rootFill]}>
      {/* FX-2319：运行时错误固定在滚动区之外，滚到哪都看得见（不再被整屏 Modal 盖住）。 */}
      {errorMessage ? (
        <View style={styles.errorBox} accessibilityRole="alert">
          <Icon name="info" size={15} color="err" />
          <Text variant="caption" color="err" style={styles.errorText}>
            {errorMessage}
          </Text>
        </View>
      ) : null}
      <ScrollView
        style={fill ? styles.fillScroll : undefined}
        contentContainerStyle={fill ? styles.fillContent : undefined}
        scrollEnabled={fill}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}>
      {/* 2026-12-15（站长）：机型彻底去除，不再有「确认机型」这一页；
          安装流程 = ① 填写信息 ② 安装到手表。 */}
      <View style={styles.steps}>
        {['填写信息', '安装'].map((label, index) => {
          const at = index + 1;
          const done = step > at;
          const active = step === at;
          return (
            <React.Fragment key={label}>
              {index > 0 ? <View style={[styles.stepLine, step > index && styles.stepLineOn]} /> : null}
              <Pressable
                onPress={() => {
                  if (compiling || installing || publishing) return;
                  if (at === 1) { setStep(1); return; }
                  if (!requireName(false)) return;
                  setStep(2);
                }}
                accessibilityLabel={`第 ${at} 步：${label}`}
                accessibilityState={{selected: active}}
                style={[styles.stepDot, active && styles.stepDotOn, done && styles.stepDotDone]}>
                <Text variant="label" weight="700" color={active ? 'onAccent' : done ? 'accent' : 'muted2'}>
                  {at}
                </Text>
              </Pressable>
            </React.Fragment>
          );
        })}
        <Text variant="label" color="muted2" style={styles.stepLabel}>
          {step === 1 ? '填写信息' : '安装'}
        </Text>
      </View>

      {step === 1 ? (
        <>
          <View style={styles.card}>
            {/* 2026-12-18（站长）：标签就叫「表盘名」，后面不加任何标记；而且永远不预填内容 ——
                不管是「未命名表盘」还是带模板名的稿子，名字一律用户自己填。 */}
            <Text variant="caption" weight="700" color="muted" align="center">表盘名</Text>
            <TextInput
              ref={nameInputRef}
              value={name}
              onChangeText={next => {
                setName(next);
                if (nameError && next.trim()) setNameError('');
                onNameChange?.(next);
              }}
              placeholder="输入表盘名"
              placeholderTextColor={colors.muted2}
              accessibilityLabel="表盘名"
              style={[styles.input, nameError ? styles.inputError : null]}
            />
            {nameError ? (
              <Text variant="label" color="err" align="center" style={styles.nameError} accessibilityRole="alert">
                {nameError}
              </Text>
            ) : null}
          </View>
          {/* 2026-12-18（站长：手机端别让用户在一堆机型里挑）：
              这里只认「当前已连接的手表」，一颗按钮直接选它；没连手表才退到手动选机型。 */}
          <View style={styles.card}>
            <Text variant="caption" weight="700" color="muted" align="center">安装到</Text>
            <View style={styles.modelCurrent}>
              <Text variant="secondary" weight="700" color="text">{model.label}</Text>
              <Text variant="label" color="muted2">
                {model.family} · {model.resolution}px
              </Text>
              {connectedModel ? (
                <Text variant="label" color={connectedModel.targetId === model.targetId ? 'ok' : 'warn'} align="center">
                  {connectedModel.targetId === model.targetId
                    ? '当前已连接的手表'
                    : `已连接的是 ${connectedModel.label}`}
                </Text>
              ) : (
                <Text variant="label" color="muted2">还没有连接手表</Text>
              )}
            </View>
            {connectedModel ? (
              <Button
                label={connectedModel.targetId === model.targetId ? '已选中已连接设备' : `选择已连接设备（${connectedModel.label}）`}
                variant={connectedModel.targetId === model.targetId ? 'ghost' : 'secondary'}
                full
                onPress={() => {
                  manualModelRef.current = false;
                  setModel(connectedModel);
                  setModelOpen(false);
                }}
              />
            ) : null}
            <Pressable
              onPress={() => setModelOpen(v => !v)}
              scaleTo={0.98}
              accessibilityRole="button"
              accessibilityLabel={modelOpen ? '收起机型列表' : '手动选择机型'}
              style={styles.manualModel}>
              <Text variant="label" weight="700" color="muted2">
                {modelOpen ? '收起机型列表' : connectedModel ? '不是这只表？手动选机型' : '手动选机型'}
              </Text>
            </Pressable>
            {modelOpen ? (
              <View style={styles.modelList}>
                {PUBLISH_FAMILIES.map(family => {
                  const list = PUBLISH_MODELS.filter(item => item.family === family);
                  if (!list.length) return null;
                  return (
                    <View key={family} style={styles.modelGroup}>
                      <Text variant="label" color="muted2" style={styles.modelFamily}>{family}</Text>
                      <View style={styles.modelWrap}>
                        {list.map(item => {
                          const on = item.label === model.label;
                          return (
                            <Pressable
                              key={`${item.family}-${item.label}`}
                              onPress={() => {
                                manualModelRef.current = true;
                                setModel(item);
                                setModelOpen(false);
                              }}
                              scaleTo={0.97}
                              accessibilityRole="button"
                              accessibilityLabel={`选择机型 ${item.label}`}
                              accessibilityState={{selected: on}}
                              style={[styles.modelChip, on && styles.modelChipOn]}>
                              <Text variant="label" weight={700} color={on ? 'accent' : 'text'}>
                                {item.label}
                              </Text>
                              <Text variant="label" color="muted2">
                                {item.resolution}px
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                    </View>
                  );
                })}
              </View>
            ) : null}
            {connectedModel && connectedModel.targetId !== model.targetId ? (
              <Text variant="label" color="warn" align="center">
                会按 {model.label} 编译，装到不匹配的手表可能显示异常。
              </Text>
            ) : null}
          </View>
        </>
      ) : null}

      {step === 2 ? (
        <View style={styles.card}>
          <Text variant="caption" color="muted" align="center" style={styles.cardTitle}>
            安装
          </Text>
          {/* FX-2658：第一步先连蓝牙（复用全局连接面板）；没连上不允许安装。 */}
          {!connectedModel ? (
            <View style={styles.connectFirstBox}>
              <Text variant="label" weight="700" color="warn" align="center">
                还没有连接手表，请先连接蓝牙再安装
              </Text>
              <Button label="连接手表" full onPress={() => onConnect?.()} />
            </View>
          ) : null}
          <Pressable
            onPress={() => {
              if (compiling || installing || publishing) return;
              if (!requireName(true)) return;
              if (!connectedModel) {
                onConnect?.();
                return;
              }
              onInstall(model);
            }}
            disabled={compiling || installing || publishing}
            accessibilityRole="button"
            accessibilityLabel="点击手表开始安装"
            style={styles.installWatch}>
            <View style={styles.coverCircle}>
              {cover ? (
                <Image source={{uri: cover}} style={styles.coverImg} resizeMode="cover" />
              ) : (
                <View style={styles.coverEmpty}>
                  <Icon name="dial" size={44} color="muted2" />
                </View>
              )}
              {installing || compiling ? (
                <View style={styles.installWatchBusy}>
                  <ActivityIndicator color={colors.accent} />
                  <Text variant="label" weight="700" color="accent" align="center">
                    {compiling ? '正在编译…' : '正在安装…'}
                  </Text>
                </View>
              ) : null}
            </View>
            <Text variant="label" color="muted2" align="center">
              {installed ? '已装过' : installing || compiling ? '正在准备…' : ''}
            </Text>
          </Pressable>
          {compiling || installing ? (
            <View style={styles.progressBox}>
              <View
                style={styles.progressTrack}
                onLayout={event => {
                  const next = Math.round(event.nativeEvent.layout.width);
                  if (next > 0 && next !== trackW) setTrackW(next);
                }}>
                {indeterminate ? (
                  <Animated.View
                    style={[
                      styles.progressIndeterminate,
                      {transform: [{translateX: slideX}]},
                    ]}
                  />
                ) : (
                  <Animated.View style={[styles.progressFill, {width: fillWidth}]} />
                )}
              </View>
              <Text variant="label" color="accent" align="center">
                {indeterminate
                  ? installing
                    ? (message.trim() || '正在准备安装包…')
                    : `正在编译 · ${message.trim() || '正在准备安装包…'}`
                  : `${installing ? '正在安装' : '正在编译'} ${Math.round((activeRatio ?? 0) * 100)}%`}
              </Text>
            </View>
          ) : null}
          <Button
            label={
              compiling
                ? '正在编译…'
                : installing
                  ? '正在安装…'
                  : !connectedModel
                    ? '先连接手表'
                    : installed
                      ? '重新安装到手表'
                      : '安装到手表'
            }
            full
            disabled={compiling || installing || publishing}
            onPress={() => {
              if (compiling || installing || publishing) return;
              if (!requireName(true)) return;
              if (!connectedModel) {
                onConnect?.();
                return;
              }
              onInstall(model);
            }}
          />
          {errors.length ? (
            <Text variant="caption" color="err" align="center">
              {errors.join('；')}
            </Text>
          ) : null}
          {compiled ? (
            <Text variant="label" color="muted2" align="center">
              {compiled.label}
              {compiled.detail ? ` · ${compiled.detail}` : ''}
            </Text>
          ) : null}
          <Text variant="label" color="muted2" align="center">
            当前机型：{model.label} · {model.resolution}px
          </Text>
          {installed ? (
            <>
              <Text variant="caption" color="ok" weight="700" align="center">
                已安装 · 已存到创作中心 / 我的表盘（未上架只在本机，卸载或换机无法找回）
              </Text>
              {onOpenMyFaces ? (
                <Button label="去我的表盘" variant="ghost" full onPress={onOpenMyFaces} />
              ) : null}
            </>
          ) : null}
          {publishedUrl ? (
            <Button
              label="分享表盘"
              variant="secondary"
              full
              onPress={() => onShare?.(publishedUrl)}
            />
          ) : null}
        </View>
      ) : null}

      {message ? (
        <View style={styles.notice}>
          <Text variant="caption" color="muted">{message}</Text>
        </View>
      ) : null}
      </ScrollView>

      {/* 底部动作条（FX-2237ck）：取消 / 上一步 / 下一步 在同一行、固定在屏幕底部。 */}
      <View style={[styles.navRow, fill && styles.navSticky]}>
        {step > 1 ? (
          <Button label="上一步" variant="ghost" disabled={compiling || installing || publishing} onPress={() => setStep(1)} />
        ) : null}
        {onClose ? <Button label="取消" variant="ghost" onPress={onClose} /> : null}
        {step < 2 ? (
          <Button
            label="下一步"
            onPress={() => {
              if (!requireName(false)) return;
              setStep(2);
            }}
          />
        ) : null}
      </View>
      {fill ? null : <View style={{height: 24}} />}

    </View>
  );
}

const styles = StyleSheet.create({
  root: {paddingHorizontal: space.l, paddingTop: space.s, width: '100%', maxWidth: 460, alignSelf: 'center'},
  /* FX-2237ck：整屏模式（内容滚动 + 底部动作条固定）。 */
  rootFill: {flex: 1, paddingTop: space.s},
  fillScroll: {flex: 1},
  fillContent: {paddingBottom: 12},
  /* FX-2658：安装第一步的「先连接手表」提示 + 按钮（同一张卡里等宽对齐）。 */
  connectFirstBox: {width: '100%', gap: space.s, paddingVertical: space.xs},
  /* 每一步一张卡：内容居中、同一圆角/描边/内边距（安装页三张卡共用）。 */
  card: {
    width: '100%',
    alignItems: 'center',
    gap: space.s,
    padding: space.l,
    marginTop: space.m,
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    backgroundColor: colors.panel,
  },
  cardTitle: {marginBottom: 2},
  errorBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space.s,
    marginTop: space.m,
    paddingHorizontal: space.m,
    paddingVertical: space.s,
    borderRadius: radius.md,
    backgroundColor: colors.panel2,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.err,
  },
  errorText: {flex: 1, minWidth: 0, lineHeight: 18},
  navSticky: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.line,
    backgroundColor: colors.panel,
    paddingTop: space.s,
    paddingBottom: space.s,
    paddingHorizontal: space.l,
    marginHorizontal: -space.l,
  },
  manualWarn: {
    marginTop: 6,
    padding: space.s,
    borderRadius: radius.md,
    backgroundColor: colors.sand,
    borderWidth: 1,
    borderColor: colors.err,
  },
  /* FX-2237bz：三步指示条（与向导同一套「一页一页」的节奏）。 */
  steps: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingBottom: space.s},
  stepDot: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.panel2,
  },
  stepDotOn: {backgroundColor: colors.accent},
  stepDotDone: {backgroundColor: colors.accentPill},
  stepLine: {width: 18, height: 1.5, backgroundColor: colors.line2},
  stepLineOn: {backgroundColor: colors.accent},
  stepLabel: {marginLeft: 6},
  navRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: space.s, paddingTop: space.m},
  headHint: {paddingTop: 2},
  /* FX-2237cf：封面（网页 .fe-pub-cover）—— 安装页统一居中圆形。 */
  installWatch: {alignItems: 'center', gap: 6, paddingVertical: 8},
  installWatchBusy: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: 'rgba(255,255,255,0.72)',
  },
  coverCircle: {
    width: 140,
    height: 140,
    borderRadius: 70,
    overflow: 'hidden',
    backgroundColor: colors.panel2,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  coverImg: {width: '100%', height: '100%'},
  coverEmpty: {alignItems: 'center', justifyContent: 'center'},
  modelCover: {width: 96, height: 96, borderRadius: 48},
  linkBtn: {paddingVertical: 4},
  installHint: {lineHeight: 20, maxWidth: 320},
  progressBox: {width: '100%', gap: 4, paddingTop: 2},
  progressTrack: {height: 6, borderRadius: 3, backgroundColor: colors.sand, overflow: 'hidden'},
  progressFill: {height: 6, borderRadius: 3, backgroundColor: colors.accent},
  progressIndeterminate: {height: 6, borderRadius: 3, width: '42%', backgroundColor: colors.accent},
  /* 确认页：机型必须显眼（网页 FX-1992）。 */
  moreToggle: {paddingVertical: 10},
  advanced: {gap: 6, paddingVertical: 6},
  advancedWarn: {lineHeight: 18},
  chipRow: {flexDirection: 'row', flexWrap: 'wrap', gap: 6},
  optionChip: {paddingHorizontal: 10, paddingVertical: 6, borderRadius: radius.pill, backgroundColor: colors.panel2, borderWidth: 1, borderColor: colors.line},
  optionChipOn: {backgroundColor: colors.accentPill, borderColor: colors.accent},
  switchRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingVertical: 4},
  modelCurrent: {
    width: '100%',
    alignItems: 'center',
    gap: 2,
    paddingVertical: space.s,
    paddingHorizontal: space.m,
    borderRadius: radius.lg,
    backgroundColor: colors.panel2,
  },
  /* 「不是这只表？手动选机型」—— 弱化的次级入口，不抢「选择已连接设备」的主路径。 */
  manualModel: {paddingVertical: 6, paddingHorizontal: space.s},
  modelList: {paddingVertical: 4},
  modelGroup: {paddingTop: 6},
  modelFamily: {paddingBottom: 4},
  /* FX-2237by：机型 chip 统一两列宽，不再「长短不一」地糊成一片。 */
  modelMore: {paddingVertical: 8},
  modelWrap: {flexDirection: 'row', flexWrap: 'wrap', gap: 6},
  modelChip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
    flexBasis: '48%',
    flexGrow: 1,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: radius.pill,
    backgroundColor: colors.sand,
  },
  modelChipOn: {backgroundColor: colors.accentPill},
  input: {
    width: '100%',
    marginTop: 4,
    borderRadius: radius.md,
    backgroundColor: colors.panel2,
    paddingHorizontal: space.m,
    paddingVertical: 10,
    color: colors.text,
    fontSize: 14,
    textAlign: 'center',
  },
  inputError: {borderWidth: 1, borderColor: colors.err},
  nameError: {marginTop: 2, lineHeight: 18},
  gapSmall: {marginTop: 6},
  row: {flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingVertical: space.s},
  notice: {padding: space.s, borderRadius: radius.md, backgroundColor: colors.panel2, marginVertical: 4},
});
