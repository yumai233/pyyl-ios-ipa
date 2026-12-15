/**
 * InstallScreen —— 「安装到手表」独立一屏（FX-2196 / FX-2197）。
 *
 * 站长 2026-12-12：
 *   · 槽位必须对齐：5 × 2 网格、左右留白一致、编号不许折行；
 *   · 发送动画要好看：圆圈里放**表盘封面**，数字用滚轮（odometer）滚动，宽度不抖；
 *   · 装完不要再显示 100%：打一个动态的勾，写「已安装 + 表盘名字」，
 *     下面一句「去手表上看看吧」。
 */
import {BackButton} from '../../ui/BackButton';
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {ActivityIndicator, Alert, Image, ScrollView, StyleSheet, TextInput, View} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useFocusEffect, useNavigation, useRoute, type RouteProp} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import Animated, {useAnimatedProps, useAnimatedStyle, useSharedValue, withTiming, ZoomIn} from 'react-native-reanimated';
import Svg, {Circle} from 'react-native-svg';
import {colors, radius, space} from '../../design/tokens';
import {easing, motionMs} from '../../design/motion';
import {Text} from '../../ui/Text';
import {Button} from '../../ui/Button';
import {Icon} from '../../ui/Icon';
import {Pressable} from '../../ui/Pressable';
import {WatchIcon} from '../../ui/WatchIcon';
import {bleSession} from '../../ble/session';
import {auth} from '../../ble/auth';
import {files} from '../../data/local/files';
import {getDraft} from '../../data/local/drafts';
import {kv} from '../../data/local/kv';
import {listSlotFaces, rememberSlotFace, type SlotFace} from '../../data/local/slotFaces';
import {WatchConnectSheet} from '../../components/WatchConnectSheet';
import {CorosLoginModal} from '../editor-pro/ui/CorosLoginModal';
import {useWatchConnection} from '../../ble/useWatchConnection';
import type {RootStackParamList} from '../../app/navigation/types';

const EMPTY = 0xffffffff;
const slotEmpty = (id: number | undefined) => id === undefined || (id >>> 0) === EMPTY;
const RING = 232;
const RING_STROKE = 9;
const RING_R = (RING - RING_STROKE) / 2;
const RING_C = 2 * Math.PI * RING_R;

type Stage = 'choose' | 'sending' | 'done';

export function InstallScreen() {
  const nav = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const route = useRoute<RouteProp<RootStackParamList, 'Install'>>();
  const designId = route.params?.designId ?? '';
  const insets = useSafeAreaInsets();
  const conn = useWatchConnection();
  const transport = bleSession.transport;

  const initialName = String(route.params?.name || '').trim();
  const [name, setName] = useState(initialName === '未命名表盘' ? '' : initialName);
  /* 2026-12-15（站长）：安装前必须让用户填写表盘名字，绝不允许「未命名表盘」装进去。 */
  const cleanName = name.trim();
  const nameReady = Boolean(cleanName) && cleanName !== '未命名表盘';
  const coverUrl = route.params?.coverUrl;
  const [slots, setSlots] = useState<number[] | null>(null);
  const [slotsError, setSlotsError] = useState('');
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [selected, setSelected] = useState(0);
  const [stage, setStage] = useState<Stage>('choose');
  const [pct, setPct] = useState(0);
  const [phase, setPhase] = useState('');
  const [error, setError] = useState('');
  const [scanVisible, setScanVisible] = useState(false);
  const [bindOpen, setBindOpen] = useState(false);
  /* FX-2199：我们装过的槽位自己记（手表只回 faceId，读不出封面）。 */
  const [savedFaces, setSavedFaces] = useState<Record<number, SlotFace>>({});
  /* 2026-12-15：读槽位会做 SystemBind 认证，只允许最后一次读取写回状态（避免旧请求覆盖新结果）。 */
  const loadSeq = useRef(0);

  useEffect(() => {
    if (name) return;
    void getDraft(designId)
      .then(d => {
        const loaded = String(d?.design?.name || '').trim();
        if (loaded && loaded !== '未命名表盘') setName(loaded);
      })
      .catch(() => {});
  }, [designId, name]);

  const connected = Boolean(conn.connected);

  const loadSlots = useCallback(async () => {
    if (!bleSession.connected) return;
    const seq = ++loadSeq.current;
    setLoadingSlots(true);
    setSlotsError('');
    try {
      const ids = await transport.readSlots();
      if (seq !== loadSeq.current) return;
      setSlots(ids);
      const firstEmpty = ids.findIndex(slotEmpty);
      setSelected(firstEmpty >= 0 ? firstEmpty : 0);
      const deviceId = bleSession.connected?.id || '';
      setSavedFaces(await listSlotFaces(deviceId).catch(() => ({})));
    } catch (e) {
      if (seq !== loadSeq.current) return;
      /* 2026-12-15（对齐 Link）：读槽位失败时绝不能造 10 个假空槽让用户乱装 ——
         用户会以为槽位 1 是空的，实际覆盖了别的表盘；现在保留错误原因并要求重试。 */
      setSlots(null);
      setSlotsError(e instanceof Error ? e.message : '读不到手表上的槽位');
    } finally {
      if (seq === loadSeq.current) setLoadingSlots(false);
    }
  }, [transport]);

  useFocusEffect(
    useCallback(() => {
      if (connected) void loadSlots();
    }, [connected, loadSlots]),
  );

  const usedCount = useMemo(
    () => (slots ? slots.filter(id => !slotEmpty(id)).length : 0),
    [slots],
  );
  const selectedEmpty = slotEmpty(slots?.[selected]);

  const install = useCallback(
    async (slot: number) => {
      if (stage === 'sending') return;
      if (!nameReady) {
        setError('请先在「表盘名称」里填一个名字，再安装到手表。');
        return;
      }
      /* 2026-12-15：会话可能还在从本机固化凭据恢复（冷启动/刚连上）——
         先等 restore 再判断，别明明登录过了还弹「登录高驰」。 */
      if (!auth.isLoggedIn()) await auth.restore().catch(() => false);
      if (!auth.isLoggedIn()) {
        setBindOpen(true);
        return;
      }
      setSelected(slot);
      setError('');
      setStage('sending');
      setPct(0);
      setPhase('正在准备…');
      try {
        const bin = await files.readPackage(designId);
        if (!bin) throw new Error('安装包不在了，请回作品页重新下载');
        /* 2026-12-15（对齐 Link）：把加载槽位时的 faceId 作为预期值交给传输层，
           写入前再读一次槽位，若期间被手表/别的 App 改了就不覆盖；占用槽必须确认覆盖。 */
        const slotId = (slots?.[slot] ?? EMPTY) >>> 0;
        const result = await transport.syncWatchface(bin, {
          replaceSlot: slot,
          expectedFaceId: slotId === EMPTY ? null : slotId,
          replaceExisting: slotId !== EMPTY,
          onPhase: setPhase,
          onProgress: (sent, total) => {
            setPct(Math.min(100, Math.round((sent / total) * 100)));
          },
        });
        const deviceId = bleSession.connected?.id || '';
        /* 2026-12-15：安装页没带 coverUrl 时，从草稿里补封面（完整编辑器/旧入口都能记住槽位图）。 */
        let coverForSlot = String(coverUrl || '');
        if (!coverForSlot) {
          const draft = await getDraft(designId).catch(() => null);
          const fromDraft = String((draft?.design as Record<string, any> | undefined)?.coverUri || '');
          if (fromDraft) coverForSlot = fromDraft;
        }
        await rememberSlotFace(deviceId, slot, {designId, name: cleanName, coverUrl: coverForSlot, faceId: result.faceId}).catch(() => null);
        /* FX-2237al：「已装到手表」标记只在这里写（简易编辑器回来时据此显示），
           以前写完被别的重构删掉了，徽章就再也没出现过。 */
        await kv.set(`installed:design:${designId}`, new Date().toISOString()).catch(() => {});
        setStage('done');
        await loadSlots();
      } catch (e) {
        setError(e instanceof Error ? e.message : '安装失败');
        setStage('choose');
        /* 如果还没开始写块就失败（认证 / 槽位已变），链路还在：立即重读槽位让用户看到最新状态。 */
        if (bleSession.connected) void loadSlots();
      }
    },
    [cleanName, designId, loadSlots, nameReady, slots, stage, transport],
  );

  /** FX-2203：覆盖确认交给系统对话框（Android Material / iOS 原生 Alert），不再自绘一层 Sheet。 */
  const confirmOverwrite = (index: number) => {
    if (!nameReady) {
      setError('请先在「表盘名称」里填一个名字，再覆盖安装。');
      return;
    }
    Alert.alert(
      `覆盖槽位 ${index + 1} 上的表盘？`,
      '那个槽位现在的表盘会被新表盘替换，无法撤销。',
      [
        {text: '取消', style: 'cancel'},
        {text: `覆盖并安装到槽位 ${index + 1}`, style: 'destructive', onPress: () => void install(index)},
      ],
    );
  };

  const pickSlot = (index: number) => {
    if (stage === 'sending') return;
    if (slotEmpty(slots?.[index])) {
      setSelected(index);
      return;
    }
    setSelected(index);
    confirmOverwrite(index);
  };

  const title = nameReady ? `安装 ${cleanName}` : '安装表盘';

  if (stage === 'sending' || stage === 'done') {
    return (
      <View style={[styles.root, {paddingTop: insets.top + space.s}]}>
        <View style={styles.simpleHead}>
          {stage === 'done' ? <BackButton onPress={() => nav.goBack()} /> : <View style={{width: 40}} />}
          <Text variant="secondary" weight="700">
            {stage === 'done' ? '安装完成' : '正在发送'}
          </Text>
          <View style={styles.backBtn} />
        </View>

        <View style={styles.sendingBody}>
          <InstallDial stage={stage} pct={pct} coverUrl={coverUrl} />

          {stage === 'done' ? (
            <>
              <Text variant="title" weight="700" align="center" style={styles.sendingTitle}>
                已安装{nameReady ? `「${cleanName}」` : '表盘'}
              </Text>
              <Text variant="caption" color="muted" align="center" style={styles.sendingMeta}>
                快去手表上看看吧
              </Text>
              <Button label="完成" full onPress={() => nav.goBack()} style={styles.doneBtn} />
            </>
          ) : (
            <>
              <Text variant="title" weight="700" align="center" style={styles.sendingTitle}>
                正在发送到槽位 {selected + 1}
              </Text>
              <Text variant="caption" color="muted" align="center" style={styles.sendingMeta}>
                {phase}
              </Text>
              <Text variant="label" color="muted2" align="center" style={styles.sendingHint}>
                请保持应用打开，不要退出。
              </Text>
            </>
          )}
        </View>
      </View>
    );
  }

  const rows = [0, 1].map(row => [0, 1, 2, 3, 4].map(col => row * 5 + col));

  return (
    <View style={[styles.root, {paddingTop: insets.top + space.s}]}>
      <View style={styles.simpleHead}>
        <BackButton onPress={() => nav.goBack()} />
        <Text variant="secondary" weight="700" numberOfLines={1} style={styles.headTitle}>
          {title}
        </Text>
        <View style={styles.backBtn} />
      </View>

      <ScrollView
        contentContainerStyle={{paddingHorizontal: space.screenPadding, paddingBottom: insets.bottom + 120}}
        showsVerticalScrollIndicator={false}>
        {/* 2026-12-15（站长）：安装前必须填写表盘名称；不允许「未命名表盘」直接装表。 */}
        <View style={styles.nameCard}>
          <View style={styles.nameHead}>
            <Icon name="text" size={18} color={nameReady ? colors.accent : colors.err} />
            <Text variant="secondary" weight="700">
              表盘名称
            </Text>
            {!nameReady ? (
              <Text variant="label" weight="700" color="err">
                必填
              </Text>
            ) : null}
          </View>
          <TextInput
            value={name}
            onChangeText={value => {
              setName(value);
              if (error) setError('');
            }}
            placeholder="安装前给这块表盘起个名字"
            placeholderTextColor={colors.muted2}
            maxLength={40}
            style={[styles.nameInput, !nameReady && styles.nameInputMissing]}
            accessibilityLabel="表盘名称，必填"
          />
          <Text variant="label" color={nameReady ? 'muted2' : 'err'} style={styles.nameHint}>
            {nameReady
              ? '安装后，手表槽位和「我的表盘」都会用这个名字。'
              : '请填一个名字再安装；装完后这个名字会留在手表槽位记录里。'}
          </Text>
        </View>

        {conn.connected ? (
          <Text variant="caption" color="muted" style={styles.lead}>
            选择在 {conn.connected.target?.label || conn.connected.name} 上的安装位置。
          </Text>
        ) : (
          <View style={styles.connectCard}>
            <View style={styles.connectIcon}>
              <WatchIcon size={34} color={colors.muted2} />
            </View>
            <Text variant="secondary" weight="700" align="center">
              还没有连接手表
            </Text>
            <Text variant="caption" color="muted" align="center" style={styles.connectHint}>
              把手表放在手机旁边，直接在这里连接。
            </Text>
            <Button label="查找我的手表" full onPress={() => setScanVisible(true)} />
          </View>
        )}

        {conn.connected ? (
          <>
            <View style={styles.slotCard}>
              {slots ? (
                rows.map((row, rowIndex) => (
                  <View key={`row-${rowIndex}`} style={[styles.slotRow, rowIndex === 0 && styles.slotRowGap]}>
                    {row.map(index => {
                      const occupied = !slotEmpty(slots[index]);
                      const on = selected === index;
                      /* 本地记的封面只在「槽位里还是那个 faceId」时才可信。 */
                      const saved = savedFaces[index];
                      const savedValid =
                        Boolean(saved?.coverPath) &&
                        (!saved?.faceId || (slots[index] >>> 0) === (saved.faceId >>> 0));
                      return (
                        <Pressable
                          key={index}
                          onPress={() => pickSlot(index)}
                          scaleTo={0.95}
                          accessibilityLabel={`槽位 ${index + 1}${occupied ? '，已占用' : '，空'}`}
                          style={styles.slotCell}>
                          <View
                            style={[
                              styles.slotCircle,
                              occupied ? styles.slotUsed : styles.slotEmpty,
                              on && styles.slotOn,
                            ]}>
                            {occupied ? (
                              savedValid ? (
                                <Image
                                  source={{uri: `file://${saved!.coverPath}`}}
                                  style={styles.slotCover}
                                  resizeMode="cover"
                                />
                              ) : (
                                <WatchIcon size={24} color={colors.text} />
                              )
                            ) : (
                              <Icon name="plus" size={20} color={on ? colors.accent : colors.muted2} />
                            )}
                          </View>
                          <Text
                            variant="label"
                            numberOfLines={1}
                            allowFontScaling={false}
                            color={on ? 'accent' : 'muted2'}
                            weight={on ? '700' : '600'}
                            style={styles.slotNo}>
                            {index + 1}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                ))
              ) : loadingSlots ? (
                <View style={styles.slotLoading}>
                  <ActivityIndicator size="small" color={colors.accent} />
                  <Text variant="label" color="muted2" style={styles.slotLoadingText}>
                    正在读取手表槽位…
                  </Text>
                </View>
              ) : (
                <View style={styles.slotLoading}>
                  <WatchIcon size={24} color={colors.muted2} />
                  <Text variant="label" color="err" style={styles.slotLoadingText}>
                    暂时读不到手表槽位，请先重试读取
                  </Text>
                </View>
              )}
            </View>

            {slotsError ? (
              <>
                <Text variant="caption" color="err" style={styles.slotNote}>
                  {slotsError}
                </Text>
                {!loadingSlots ? (
                  <Button
                    label="重试读取槽位"
                    full
                    variant="secondary"
                    onPress={() => void loadSlots()}
                    style={styles.retrySlots}
                  />
                ) : null}
              </>
            ) : slots ? (
              <Text variant="caption" color={selectedEmpty ? 'muted' : 'warn'} style={styles.slotNote}>
                {selectedEmpty
                  ? `槽位 ${selected + 1} 为空，不会替换手表上的任何表盘。`
                  : `槽位 ${selected + 1} 已经有表盘，安装会覆盖它。`}
              </Text>
            ) : null}
            {slots && !slotsError && usedCount >= slots.length ? (
              <Text variant="label" color="muted2" style={styles.fullNote}>
                10 个槽位都占满了 —— 直接点一个槽位就能用新表盘替换它，不需要先删表盘。
              </Text>
            ) : null}
          </>
        ) : null}

        {error ? (
          <Text variant="label" color="err" style={styles.error}>
            {error}
          </Text>
        ) : null}
      </ScrollView>

      {conn.connected ? (
        <View style={[styles.footer, {paddingBottom: insets.bottom + space.m}]}>
          <Button
            label={selectedEmpty ? `安装到槽位 ${selected + 1}` : `覆盖槽位 ${selected + 1} 的表盘`}
            full
            loading={loadingSlots}
            disabled={!slots || Boolean(slotsError) || loadingSlots || !nameReady}
            onPress={() => (selectedEmpty ? void install(selected) : confirmOverwrite(selected))}
          />
        </View>
        ) : null}


      <WatchConnectSheet
        visible={scanVisible}
        onClose={() => setScanVisible(false)}
        onConnected={() => {
          setScanVisible(false);
          void loadSlots();
        }}
      />

      <CorosLoginModal
        visible={bindOpen}
        onClose={() => setBindOpen(false)}
        onBound={() => {
          setBindOpen(false);
          void install(selected);
        }}
      />
    </View>
  );
}

/**
 * 发送动画的圆盘：外圈平滑进度 + 表盘封面 + 居中的滚轮百分比。
 * 装完换成弹出的勾。
 */
const AnimatedCircle = Animated.createAnimatedComponent(Circle);

function InstallDial({stage, pct, coverUrl}: {stage: Stage; pct: number; coverUrl?: string}) {
  const progress = useSharedValue(0);

  useEffect(() => {
    /* 进度按「当前值 → 新值」补间，每 1% 都滑过去，不再一跳一跳。 */
    const target = stage === 'done' ? 1 : Math.max(0, Math.min(100, pct)) / 100;
    progress.value = withTiming(target, {duration: motionMs(stage === 'done' ? 320 : 420), easing: easing.linear});
  }, [pct, progress, stage]);

  const ringProps = useAnimatedProps(() => ({strokeDashoffset: RING_C * (1 - progress.value)}));

  return (
    <View style={styles.dial}>
      <Svg width={RING} height={RING} style={StyleSheet.absoluteFill}>
        <Circle cx={RING / 2} cy={RING / 2} r={RING_R} stroke={colors.panel2} strokeWidth={RING_STROKE} fill="none" />
        <AnimatedCircle
          cx={RING / 2}
          cy={RING / 2}
          r={RING_R}
          stroke={colors.accent}
          strokeWidth={RING_STROKE}
          strokeLinecap="round"
          fill="none"
          strokeDasharray={`${RING_C}`}
          animatedProps={ringProps}
          transform={`rotate(-90 ${RING / 2} ${RING / 2})`}
        />
      </Svg>

      <View pointerEvents="none" style={styles.dialCenter}>
        <View style={styles.dialCover}>
          {coverUrl ? (
            <Image source={{uri: coverUrl}} style={styles.dialImage} resizeMode="cover" />
          ) : (
            <View style={styles.dialFallback}>
              <WatchIcon size={52} color={colors.muted2} />
            </View>
          )}
          <View style={styles.dialScrim} />
        </View>
      </View>

      <View pointerEvents="none" style={styles.dialCenter}>
        {stage === 'done' ? (
          <Animated.View entering={ZoomIn.springify().damping(11).stiffness(160)}>
            <Icon name="check" size={64} color={colors.accent} strokeWidth={3} />
          </Animated.View>
        ) : (
          <View style={styles.dialNumber}>
            <Odometer value={pct} />
            <Text variant="title" weight="800" style={styles.percentSign}>
              %
            </Text>
          </View>
        )}
      </View>
    </View>
  );
}

/** 滚轮数字：只渲染真实位数（1 位就 1 列、2 位就 2 列），整块由父级居中 ⇒ 位数变了自动重新居中。 */
function Odometer({value}: {value: number}) {
  const digits = String(Math.max(0, Math.min(100, Math.round(value)))).split('').map(Number);
  return (
    <View style={styles.odo}>
      {digits.map((digit, index) => (
        <Wheel key={`${index}-${digits.length}`} digit={digit} />
      ))}
    </View>
  );
}

const WHEEL_H = 74;
const WHEEL_W = 40;

function Wheel({digit}: {digit: number}) {
  const y = useSharedValue(digit);
  useEffect(() => {
    y.value = withTiming(digit, {duration: motionMs(320), easing: easing.standard});
  }, [digit, y]);
  const style = useAnimatedStyle(() => ({transform: [{translateY: -y.value * WHEEL_H}]}));
  return (
    <View style={styles.wheel}>
      <Animated.View style={style}>
        {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => (
          <Text key={n} variant="title" weight="800" style={styles.wheelDigit}>
            {n}
          </Text>
        ))}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  simpleHead: {
    height: 48,
    paddingHorizontal: space.screenPadding,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headTitle: {flex: 1, textAlign: 'center', marginHorizontal: space.s},
  backBtn: {width: 36, height: 36, alignItems: 'center', justifyContent: 'center'},
  lead: {marginTop: space.s, lineHeight: 20},
  nameCard: {
    marginTop: space.s,
    padding: space.m,
    borderRadius: radius.lg,
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  nameHead: {flexDirection: 'row', alignItems: 'center', gap: space.s, marginBottom: space.s},
  nameInput: {
    borderRadius: radius.md,
    backgroundColor: colors.panel2,
    color: colors.text,
    paddingHorizontal: space.m,
    paddingVertical: 10,
    fontSize: 15,
  },
  nameInputMissing: {borderWidth: 1, borderColor: colors.err},
  nameHint: {marginTop: space.s, lineHeight: 18},
  connectCard: {
    marginTop: space.l,
    padding: space.l,
    borderRadius: radius.lg,
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    gap: space.s,
    alignItems: 'stretch',
  },
  connectIcon: {alignSelf: 'center', marginBottom: space.xs},
  connectHint: {lineHeight: 20, marginBottom: space.xs},
  slotCard: {
    marginTop: space.m,
    borderRadius: radius.xl,
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    paddingHorizontal: space.m,
    paddingVertical: space.m,
  },
  slotRow: {flexDirection: 'row', justifyContent: 'space-between'},
  slotRowGap: {marginBottom: space.m},
  slotCell: {width: 62, alignItems: 'center'},
  slotCircle: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },
  slotEmpty: {borderWidth: 1, borderColor: colors.line2, borderStyle: 'dashed', backgroundColor: 'transparent'},
  slotUsed: {backgroundColor: colors.panel2},
  slotOn: {borderWidth: 2, borderColor: colors.accent, borderStyle: 'solid'},
  slotNo: {width: 62, textAlign: 'center', marginTop: 6},
  slotCover: {width: 56, height: 56, borderRadius: 28},
  slotLoading: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingVertical: space.l},
  slotLoadingText: {marginLeft: space.s},
  slotNote: {marginTop: space.m, lineHeight: 20},
  retrySlots: {marginTop: space.s},
  fullNote: {marginTop: space.xs, lineHeight: 18},
  error: {marginTop: space.s},
  footer: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: space.screenPadding,
    paddingTop: space.s,
    backgroundColor: colors.bg,
  },
  sendingBody: {flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.xl},
  dial: {width: RING, height: RING, alignItems: 'center', justifyContent: 'center'},
  dialCenter: {...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center'},
  dialCover: {
    width: RING - RING_STROKE * 4,
    height: RING - RING_STROKE * 4,
    borderRadius: (RING - RING_STROKE * 4) / 2,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.panel2,
  },
  dialImage: {width: '100%', height: '100%'},
  dialFallback: {alignItems: 'center', justifyContent: 'center'},
  dialScrim: {...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(251,248,242,0.55)'},
  dialNumber: {flexDirection: 'row', alignItems: 'center'},
  percentSign: {fontSize: 34, lineHeight: 74, marginLeft: 2},
  odo: {flexDirection: 'row', height: WHEEL_H},
  wheel: {width: WHEEL_W, height: WHEEL_H, overflow: 'hidden'},
  wheelDigit: {height: WHEEL_H, lineHeight: WHEEL_H, fontSize: 56, textAlign: 'center', width: WHEEL_W},
  sendingTitle: {marginTop: space.xl},
  sendingMeta: {marginTop: space.s, lineHeight: 20},
  sendingHint: {marginTop: space.xl},
  doneBtn: {marginTop: space.xxl, alignSelf: 'stretch'},
});
