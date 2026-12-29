import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Alert, Image, Linking, Modal, ScrollView, StyleSheet, View, useWindowDimensions} from 'react-native';
import Animated, {cancelAnimation, useAnimatedStyle, useSharedValue, withRepeat, withTiming} from 'react-native-reanimated';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useFocusEffect, useRoute, type RouteProp} from '@react-navigation/native';
import {useSafeNavigation as useNavigation} from '../../app/navigation/useSafeNavigation';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {colors, radius, space} from '../../design/tokens';
import {easing, motionMs} from '../../design/motion';
import {Text} from '../../ui/Text';
import {DynamicBrand} from '../../ui/DynamicBrand';
import {BackButton} from '../../ui/BackButton';
import {useSiteConfig} from '../../app/providers/SiteConfigProvider';
import {TopBarBackdrop} from '../../ui/TopBarBackdrop';
import {Button} from '../../ui/Button';
import {Icon} from '../../ui/Icon';
import {Pressable} from '../../ui/Pressable';
import {WatchIcon} from '../../ui/WatchIcon';
import {WatchModel} from '../../ui/WatchModel';
import {Confetti} from '../onboarding/Confetti';
import {bleSession} from '../../ble/session';
import {auth} from '../../ble/auth';
import {useWatchConnection} from '../../ble/useWatchConnection';
import {watchConnection} from '../../ble/connection';
import {WatchConnectSheet} from '../../components/WatchConnectSheet';
import {useToast} from '../../ui/Toast';
import {accountCall, accountGetDataUrl} from '../../web/account/client';
import {listSlotFaces, type SlotFace} from '../../data/local/slotFaces';
import {CorosLoginModal} from '../editor-pro/ui/CorosLoginModal';
import {CorosAccountCard} from '../../components/CorosAccountCard';
import type {RootStackParamList} from '../../app/navigation/types';

/**
 * 设备页（站长 2026-12-09 重做）：
 *   · 只做三件事：显示连接状态、如实列出「手表上现在有哪些表盘」、显示设备基本信息；
 *   · 不放账号卡片、不放电量统计、不放「安装表盘」入口 —— 安装是在作品详情页发起；
 *   · 扫描只展示 COROS 手表（其他蓝牙设备不出现在列表里）。
 */
export function DeviceScreen({asTab = false}: {asTab?: boolean}) {
  const insets = useSafeAreaInsets();
  const site = useSiteConfig();
  const {width: windowWidth} = useWindowDimensions();
  /* 2026-12-24 站长：设备页顶部机模卡片占太高（下方留一大片空白）—— 机模收紧到约半屏宽，
     未连接时不再预留同样大的空框；机模固定用智能检测结果，不再提供外观配色切换。 */
  const heroWatchSize = Math.max(150, Math.min(196, Math.round(windowWidth * 0.5)));
  const nav = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const transport = bleSession.transport;
  const conn = useWatchConnection();
  const toast = useToast();
  const connected = conn.connected;
  const connectedName = connected?.name ?? null;

  const [slots, setSlots] = useState<number[] | null>(null);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [slotsError, setSlotsError] = useState('');
  const [slotsUnknown, setSlotsUnknown] = useState(false);
  /* 槽位名/预览图来自 COROS 账号目录（BLE 只回 faceId）。 */
  const [slotMeta, setSlotMeta] = useState<Record<number, {name: string | null; previewUrl: string | null}>>({});
  const [slotPreview, setSlotPreview] = useState<Record<number, string>>({});
  const [slotMetaNote, setSlotMetaNote] = useState('');
  /* 2026-12-15（站长）：读槽位需要高驰账号认证 —— 没登录/认证失败直接弹登录框，不再显示错位的占位图。 */
  const [corosLoginOpen, setCorosLoginOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [confetti, setConfetti] = useState(false);
  const [scanVisible, setScanVisible] = useState(false);
  const [moreInfo, setMoreInfo] = useState(false);
  /* FX-2199：我们装过的槽位自己记封面/名字（手表只回 faceId）。 */
  const [savedFaces, setSavedFaces] = useState<Record<number, SlotFace>>({});

  const hasWatch = Boolean(connectedName);
  /* 2026-12-24：已连接用收紧后的机模尺寸；未连接只留一个小空态圆，不再占半屏空白。 */
  const heroRingSize = hasWatch ? heroWatchSize : 132;
  /* FX-2697：槽位图标只做很轻的呼吸（不抢视野），不再在顶部放转圈/加载提示。 */
  const slotPulse = useSharedValue(0);
  const slotGhostLoading = hasWatch && slotsLoading && !slots;
  useEffect(() => {
    if (!slotGhostLoading) {
      cancelAnimation(slotPulse);
      slotPulse.value = 0;
      return;
    }
    slotPulse.value = 0;
    slotPulse.value = withRepeat(
      withTiming(1, {duration: motionMs(1100), easing: easing.standard}),
      -1,
      true,
    );
    return () => cancelAnimation(slotPulse);
  }, [slotGhostLoading, slotPulse]);
  const slotGhostStyle = useAnimatedStyle(() => ({opacity: 0.5 + 0.28 * slotPulse.value}));

  /* 2026-12-15（站长）：连接上次的手表失败时必须说清原因和下一步，而不是只弹一句英文超时。 */
  const retryLastWatch = useCallback(async () => {
    const last = conn.known[0];
    if (!last) {
      setScanVisible(true);
      return;
    }
    const info = await watchConnection.connect({id: last.id, name: last.name});
    if (info) toast.show(`已连接 ${info.name}`, 'ok');
    else toast.show(watchConnection.getSnapshot().error || '没有连上，请重新扫描', 'err');
  }, [conn.known, toast]);

  const forgetLastWatch = useCallback(() => {
    const last = conn.known[0];
    if (!last) return;
    Alert.alert(
      '忘记这只手表？',
      `会断开并移除本机这只表（${last.name || last.id}）的所有记录和缓存，之后要重新配对连接。`,
      [
        {text: '取消', style: 'cancel'},
        {
          text: '忘记',
          style: 'destructive',
          onPress: () => {
            /* FX-2712：统一忘掉入口 —— known/连接态/扫描列表/slotFaces/自动重连一起清。 */
            setSlots(null);
            setSlotsUnknown(false);
            setSlotMeta({});
            setSlotPreview({});
            setSavedFaces({});
            void watchConnection
              .forgetWatch(last.id, last.serialNumber)
              .then(() => toast.show('已忘记这只手表', 'ok'))
              .catch(() => toast.show('已忘记这只手表', 'ok'));
          },
        },
      ],
    );
  }, [conn.known, toast]);

  /* FX-2201：只列**真的读到**的字段；读不到就不出现（不再显示一排「—」）。
     常用三个（固件/软件/电量）常驻，其余收在「更多」里。 */
  const infoRows = React.useMemo(() => {
    const info = connected?.info;
    const pick = (label: string, value: unknown) => {
      const text = String(value ?? '').trim();
      return text && text !== '—' ? {label, value: text} : null;
    };
    const common = [
      pick('固件', info?.firmwareRevision),
      pick('软件', info?.softwareRevision),
      connected?.battery == null ? null : {label: '电量', value: `${connected.battery}%`},
    ].filter(Boolean) as {label: string; value: string}[];
    const extra = [
      pick('型号', info?.modelNumber),
      pick('序列号', info?.serialNumber),
      pick('硬件版本', info?.hardwareRevision),
      pick('厂商', info?.manufacturerName),
      pick('设备名称', info?.deviceName),
      pick('设备地址', connected?.id),
      pick(
        '连接时间',
        connected?.connectedAt ? new Date(connected.connectedAt).toLocaleString() : '',
      ),
    ].filter(Boolean) as {label: string; value: string}[];
    return {common, extra, all: [...common, ...extra]};
  }, [connected]);


  useEffect(() => {
    /* 页面卸载时别把扫描留在原生层；连接本身是全局的，不动它。 */
    return () => watchConnection.stopScan();
  }, []);

  const loadSlotFaces = useCallback(async (ids: number[]) => {
    const wanted = ids.filter(id => id > 0 && (id >>> 0) !== 0xffffffff);
    if (!wanted.length) {
      setSlotMeta({});
      setSlotPreview({});
      return;
    }
    const model = bleSession.connected?.target?.id || 'pace-4';
    const res = await accountCall(
      'GET',
      `/api/editor/slot-faces?model=${encodeURIComponent(model)}&ids=${wanted.join(',')}`,
    ).catch(() => null);
    if (!res || res.status !== 200 || res.body?.ok !== true) {
      if (res?.body?.needCorosLogin) {
        /* 没登录：槽位预览图一律不显示（之前会留一排对不齐的占位图）。
           FX-2791：server 的 needCorosLogin 只是「槽位预览云端会话没建好」，不代表本机手表密钥没登录；
           本机 auth 已登录时绝不重新弹登录框（否则刚输完密码会再弹一次，用户以为登录失败）。 */
        setSlotMeta({});
        setSlotPreview({});
        setSlotMetaNote('');
        if (!auth.isLoggedIn()) {
          const restored = await auth.restore().catch(() => false);
          if (!restored && !auth.isLoggedIn()) setCorosLoginOpen(true);
        }
      } else {
        setSlotMetaNote('');
      }
      return;
    }
    try {
      setSlotMetaNote('');
      const items = Array.isArray(res.body.items) ? (res.body.items as Record<string, unknown>[]) : [];
      const meta: Record<number, {name: string | null; previewUrl: string | null}> = {};
      for (const it of items) {
        const faceId = Number(it.faceId);
        if (!Number.isFinite(faceId)) continue;
        meta[faceId] = {
          name: it.name ? String(it.name) : null,
          previewUrl: it.previewUrl ? String(it.previewUrl) : null,
        };
      }
      setSlotMeta(meta);
      const withPreview = items.filter(it => it.previewUrl);
      const pairs = await Promise.all(
        withPreview.map(async it => {
          const id = Number(it.faceId);
          const data = await accountGetDataUrl(String(it.previewUrl));
          return [id, data] as const;
        }),
      );
      const previews: Record<number, string> = {};
      for (const [id, data] of pairs) if (data) previews[id] = data;
      setSlotPreview(previews);
    } catch {
      /* 预览图后台补齐失败不影响槽位清单显示 */
    }
  }, []);

  const loadSlots = useCallback(async () => {
    if (!bleSession.connected) return;
    setSlotsLoading(true);
    setSlotsError('');
    try {
      const ids = await transport.readSlots();
      setSlots(ids);
      setSlotsUnknown(false);
      setSlotsError('');
      /* FX-2689：槽位清单一到就先上屏，本地封面/服务端预览图在后台补，不再阻塞顶部表盘画面。 */
      setSlotsLoading(false);
      void loadSlotFaces(ids);
      void listSlotFaces(bleSession.connected?.id || '')
        .then(faces => setSavedFaces(faces))
        .catch(() => {});
    } catch (e) {
      const msg = e instanceof Error ? e.message : '读不到手表上的表盘';
      const code = (e as {code?: string})?.code || '';
      const needCoros = code === 'BLE_AUTH_REQUIRED' || /COROS_LOGIN|高驰账号|还没有登录/.test(msg);
      /* 读不到时至少按默认 10 个位置显示，不能让整块空白。 */
      setSlots(Array.from({length: 10}, () => 0xffffffff));
      setSlotsUnknown(true);
      setSlotMeta({});
      setSlotPreview({});
      if (needCoros) {
        /* FX-2791：本机已经有手表密钥时先尝试恢复，绝不重复弹登录框；恢复不了才提示登录。 */
        if (!auth.isLoggedIn()) await auth.restore().catch(() => false);
        if (!auth.isLoggedIn()) {
          setSlotsError('');
          setCorosLoginOpen(true);
        } else {
          setSlotsError('高驰登录状态正在恢复，请点重试重新读取槽位。');
        }
      } else {
        setSlotsError(msg);
      }
    } finally {
      setSlotsLoading(false);
    }
  }, [loadSlotFaces, transport]);

  useFocusEffect(
    useCallback(() => {
      if (bleSession.connected) {
        void loadSlots();
        return;
      }
      /* FX-2667：进设备页先读本机记住的手表，再静默自动连回上次那只（60 秒冷却，
         启动时已连上就直接显示已连接；失败仍有下面的「连接上次的手表 / 查找其他手表」）。 */
      void (async () => {
        await watchConnection.refreshKnown().catch(() => []);
        if (!bleSession.connected) void watchConnection.connectSilently();
      })();
    }, [loadSlots]),
  );

  /**
   * FX-2237y：设备页最上面那块手表图，能读到表盘就显示**真实表盘**，别再画通用图标。
   *
   * 能读到的东西：
   *   · 槽位里的 faceId（0x96）；
   *   · 我们装表盘时自己记下的「槽位 → 封面 + 名字」（slotFaces）；
   *   · 服务端按 faceId 查到的名称 / 预览图。
   * 手表协议没有「当前选中哪个槽位」这个字段（不猜），所以优先显示**我们最近装的那张**，
   * 并用槽位里的 faceId 校验它还在（用户在表上换了盘就自动回退到别的已装盘）。
   */
  const heroFace = useMemo(() => {
    if (!hasWatch) return null;
    const ids = slots ?? [];
    const slotId = (slot: number) => (ids[slot] === undefined ? null : ids[slot] >>> 0);
    const stillThere = (slot: number, faceId: number) => {
      const id = slotId(slot);
      if (id == null) return true;
      if (id === 0xffffffff || id === 0) return false;
      return !faceId || id === (faceId >>> 0);
    };
    /* ① 最近装的那张（本地有封面、槽位里的 id 还对得上） */
    const savedList = Object.values(savedFaces)
      .filter(item => item && item.coverPath)
      .sort((a, b) => Date.parse(b.installedAt || '') - Date.parse(a.installedAt || ''));
    for (const item of savedList) {
      if (stillThere(Number(item.slot), Number(item.faceId))) {
        return {uri: `file://${item.coverPath}`, name: item.name || '', source: 'installed' as const};
      }
    }
    /* ② 槽位里第一张有服务端预览图的盘（slot 0 优先） */
    for (let i = 0; i < ids.length; i++) {
      const id = slotId(i);
      if (id == null || id === 0xffffffff || id === 0) continue;
      const uri = slotPreview[id];
      if (uri) return {uri, name: slotMeta[id]?.name || '', source: 'slot' as const};
    }
    /* ③ 任意一张已拿到的预览图 */
    const first = Object.entries(slotPreview).find(([, uri]) => Boolean(uri));
    if (first) return {uri: first[1], name: slotMeta[Number(first[0])]?.name || '', source: 'slot' as const};
    return null;
  }, [hasWatch, savedFaces, slotMeta, slotPreview, slots]);

  const occupied = (slots || []).filter(id => (id >>> 0) !== 0xffffffff).length;
  return (
    <View style={styles.root}>
      <TopBarBackdrop height={insets.top + 52} />
      {/* FX-2711：设备页也要有「引力表盘」品牌字（左）+ 页面名 / 返回（右）。 */}
      <View style={[styles.header, styles.headerOverlay, {paddingTop: insets.top, height: insets.top + 52, marginBottom: 0}]}>
        <DynamicBrand brand={site.brand} height={34} />
        {asTab ? (
          <Text variant="label" weight="600" color="muted2">
            设备
          </Text>
        ) : (
          <BackButton
            onPress={() => (nav.canGoBack() ? nav.goBack() : nav.navigate('Tabs', {screen: 'Profile'}))}
          />
        )}
      </View>

      <ScrollView
        contentContainerStyle={{paddingTop: insets.top + 52 + space.s, paddingBottom: insets.bottom + 100}}
        showsVerticalScrollIndicator={false}>
        {/* 连接状态：唯一的大卡，不放账号、不放电量统计。 */}
        <View style={styles.heroCard}>
          {hasWatch ? (
            <View style={styles.heroStatusBadge}>
              <Icon name="check" size={13} color="ok" strokeWidth={2.4} />
              <Text variant="label" weight="700" color="text">
                已连接
              </Text>
            </View>
          ) : null}
          <Pressable onPress={() => setMenuOpen(true)} containerStyle={styles.cardMenuBtn} accessibilityLabel={menuOpen ? '关闭更多操作' : '更多操作'}>
            <Icon name={menuOpen ? 'close' : 'more'} size={18} color={colors.muted} />
          </Pressable>
          <View style={[styles.watchRing, {width: heroRingSize, height: heroRingSize}]}>
            {hasWatch ? (
              <WatchModel
                size={heroWatchSize}
                modelNumber={connected?.info?.modelNumber}
                deviceName={connected?.name || connectedName}
                targetHardware={connected?.target?.hardware}
                faceUri={heroFace?.uri}
              />
            ) : (
              <View style={[styles.watchIcon, hasWatch ? styles.watchIconOn : null]}>
                {/* 表冠在右，图形重心比外框右偏约 2px；补偿后图标看起来才是居中的。 */}
                <View style={{transform: [{translateX: -2}]}}>
                  <WatchIcon size={56} color={colors.muted2} />
                </View>
              </View>
            )}
          </View>
          {confetti ? (
            <View pointerEvents="none" style={styles.confettiWrap}>
              <Confetti size={230} />
            </View>
          ) : null}
          <Text variant="headline" weight="700" style={styles.watchName}>
            {hasWatch ? connected?.target?.label || connectedName : '未连接手表'}
          </Text>
          {(hasWatch && heroFace?.name) ? (
            <Text variant="caption" color="muted2" style={styles.heroFaceName} numberOfLines={1}>
              表盘 · {heroFace.name}
            </Text>
          ) : null}
          {!hasWatch ? (
            <>
              {conn.autoConnecting || conn.connectingId ? (
                <Button
                  label="正在连接上次的手表…"
                  full
                  style={{marginTop: space.m}}
                  disabled
                />
              ) : conn.known[0] ? (
                <>
                  <Button
                    label={`连接上次的手表${conn.known[0].name ? ` · ${conn.known[0].name}` : ''}`}
                    full
                    style={{marginTop: space.m}}
                    onPress={() => void retryLastWatch()}
                  />
                  <Button
                    label="查找其他手表"
                    variant="secondary"
                    full
                    style={{marginTop: space.s}}
                    onPress={() => setScanVisible(true)}
                  />
                </>
              ) : (
                <Button
                  label="查找我的手表"
                  full
                  style={{marginTop: space.m}}
                  onPress={() => setScanVisible(true)}
                />
              )}
            </>
          ) : null}

          {hasWatch ? (
            <Text variant="label" color="muted2" style={styles.batteryLabel}>
              电量 {connected?.battery == null ? '未知' : `${connected.battery}%`}
              {slots ? ` · 已使用 ${slots.filter(id => id > 0 && (id >>> 0) !== 0xffffffff).length} / ${slots.length} 个槽位` : ''}
            </Text>
          ) : null}
        </View>

        {/* 2026-12-15：连接失败原因 + 下一步。以前只在 WatchConnectSheet 里一闪而过，
            设备页点「连接上次的手表」失败时用户什么都看不到。 */}
        {!hasWatch && conn.error ? (
          <View style={styles.connErrorCard}>
            <View style={styles.connErrorHead}>
              <Icon name="info" size={18} color="err" />
              <Text variant="secondary" weight="700" style={styles.connErrorTitle}>
                这次没连上
              </Text>
            </View>
            <Text variant="caption" color="muted" style={styles.connErrorText}>
              {conn.error}
            </Text>
            <View style={styles.connErrorActions}>
              {conn.known[0] ? (
                <Button label="重试上次的手表" variant="secondary" size="small" onPress={() => void retryLastWatch()} />
              ) : null}
              {/账号密钥|不一致|另一个高驰账号/.test(conn.error) ? (
                <Button label="切换高驰账号" size="small" onPress={() => setCorosLoginOpen(true)} />
              ) : null}
              <Button label="扫描附近手表" size="small" onPress={() => setScanVisible(true)} />
              {conn.known[0] ? (
                <Button label="忘记这只表" variant="ghost" size="small" onPress={forgetLastWatch} />
              ) : null}
            </View>
          </View>
        ) : null}

        {/* 手表上的表盘：如实列出 10 个位置；未连接时整张卡片隐藏。 */}
        {hasWatch ? (
        <View style={styles.card}>
          <View style={styles.cardHead}>
            <Icon name="dial" size={17} color="accent" />
            <Text variant="secondary" weight="700" style={styles.cardTitle}>
              手表上的表盘
            </Text>
          </View>
          {slotMetaNote ? (
                <Text variant="label" color="muted2" style={styles.cardHint}>
                  {slotMetaNote}
                </Text>
              ) : null}
              {!slotsUnknown ? (
              <View style={styles.slotGrid}>
              {(slots ?? Array.from({length: 10}, () => 0xffffffff)).map((id, i) => {
                const unknown = slotsUnknown || !slots;
                const empty = !unknown && (id >>> 0) === 0xffffffff;
                const meta = unknown || empty ? null : slotMeta[id];
                const savedRaw = unknown || empty ? null : savedFaces[i];
                /* 槽位里的 faceId 变了 = 用户在手表上换过表盘，老封面不再可信。 */
                const saved =
                  savedRaw && (!savedRaw.faceId || (id >>> 0) === (savedRaw.faceId >>> 0)) ? savedRaw : null;
                const preview = unknown || empty ? '' : slotPreview[id] || (saved?.coverPath ? `file://${saved.coverPath}` : '');
                return (
                  <View key={i} style={styles.slotTile}>
                    <Animated.View
                      style={[
                        styles.slotThumb,
                        !empty && styles.slotThumbOn,
                        unknown && slotGhostLoading ? slotGhostStyle : null,
                      ]}>
                      {preview ? (
                        <Image
                          source={{uri: preview}}
                          style={[styles.slotImage, !slotPreview[id] && styles.slotImageSaved]}
                          resizeMode="cover"
                        />
                      ) : (
                        <WatchIcon size={26} color={empty ? colors.muted2 : colors.accent} />
                      )}
                    </Animated.View>
                    <Text variant="label" align="center" numberOfLines={1} color={empty ? 'muted2' : 'text'}>
                      {unknown
                        ? `位置 ${i + 1}`
                        : empty
                          ? '空位置'
                          : meta?.name || saved?.name || `表盘 ${i + 1}`}
                    </Text>
                  </View>
                );
              })}
              </View>
              ) : null}
        </View>
        ) : null}

        {/* 基本信息：只列能确认的字段，认不出就写认不出。 */}
        {hasWatch ? (
          <View style={styles.card}>
            <View style={styles.cardHead}>
              <Icon name="info" size={17} color="accent" />
              <Text variant="secondary" weight="700" style={styles.cardTitle}>
                设备信息
              </Text>
            </View>
            {(moreInfo ? infoRows.all : infoRows.common).map(row => (
              <View key={row.label} style={styles.kvRow}>
                <Text variant="label" color="muted2">{row.label}</Text>
                <Text variant="caption" weight="600" numberOfLines={1} style={styles.kvValue}>
                  {row.value}
                </Text>
              </View>
            ))}
            {!infoRows.all.length ? (
              <Text variant="caption" color="muted2" style={styles.cardHint}>
                这台手表没有返回版本信息（不影响安装表盘）。
              </Text>
            ) : null}
            {infoRows.extra.length ? (
              <Pressable
                onPress={() => setMoreInfo(v => !v)}
                scaleTo={0.98}
                accessibilityLabel={moreInfo ? '收起设备信息' : '查看全部设备信息'}
                style={styles.moreRow}>
                <Text variant="label" weight="600" color="accent">
                  {moreInfo ? '收起' : `更多（${infoRows.extra.length}）`}
                </Text>
                <Icon name={moreInfo ? 'chevronUp' : 'chevronDown'} size={14} color="accent" />
              </Pressable>
            ) : null}
          </View>
        ) : null}

        {/* FX-2678（站长）：高驰账号卡从设置页移到设备页，放在设备信息下方；重新设计成简约卡片。 */}
        <CorosAccountCard />

        {conn.permissionDenied ? (
          <View style={styles.permBox}>
            <Text variant="caption" color="err">
              没有蓝牙权限，无法扫描手表。请在系统设置里允许「附近设备」权限。
            </Text>
            <Button label="去设置" variant="secondary" size="small" onPress={() => void Linking.openSettings()} />
          </View>
        ) : null}
      </ScrollView>

      {/* 菜单：与高驰账号卡「更多」同一套居中卡片 + MenuRow；走原生透明 Modal，
          不再用页面内 elevation 覆盖层（部分 Android 机上会投出一块透明矩形阴影）。 */}
      <Modal visible={menuOpen} transparent animationType="fade" statusBarTranslucent onRequestClose={() => setMenuOpen(false)}>
        <View style={styles.menuStage}>
          <Pressable containerStyle={StyleSheet.absoluteFill} onPress={() => setMenuOpen(false)} accessibilityLabel="关闭设备菜单" />
          <View style={styles.menuCard} accessibilityRole="menu">
            <Text variant="label" color="muted2" style={styles.menuTitle}>设备</Text>
            <MenuRow
              label="扫描附近设备"
              onPress={() => {
                setMenuOpen(false);
                setTimeout(() => setScanVisible(true), 360);
              }}
            />
            {conn.known[0] && !hasWatch ? (
              <MenuRow
                label="忘记这只手表"
                danger
                onPress={() => {
                  setMenuOpen(false);
                  forgetLastWatch();
                }}
              />
            ) : null}
            {hasWatch ? (
              <MenuRow
                label="断开连接"
                danger
                onPress={() => {
                  setMenuOpen(false);
                  void (async () => {
                    await watchConnection.disconnect();
                    setSlots(null);
                    setSlotsUnknown(false);
                    setSlotMeta({});
                    setSlotPreview({});
                  })();
                }}
              />
            ) : null}
            <MenuRow label="取消" onPress={() => setMenuOpen(false)} />
          </View>
        </View>
      </Modal>

      {/* FX-2171：扫描/连接只有这一张面板（与编辑器装机共用）。 */}
      <WatchConnectSheet
        visible={scanVisible}
        scanOnOpen
        inline
        onClose={() => setScanVisible(false)}
        onConnected={() => {
          setConfetti(true);
          setTimeout(() => setConfetti(false), 1600);
          void loadSlots();
        }}
      />

      {/* 读槽位 / 槽位预览图需要高驰账号认证：没登录或固化凭据恢复失败时直接弹登录，
          登录成功后自动重读（凭据永久保存在本机，下次不用再登）。 */}
      {corosLoginOpen ? (
        <CorosLoginModal
          visible
          onClose={() => setCorosLoginOpen(false)}
          onBound={() => {
            setCorosLoginOpen(false);
            if (bleSession.connected) void loadSlots();
            else {
              /* FX-2802：密钥不一致 → 用户点了「切换高驰账号」并登录成功 → 自动重连一次上次的手表。 */
              const last = conn.known[0];
              if (last) setTimeout(() => void retryLastWatch(), 250);
            }
          }}
        />
      ) : null}

    </View>
  );

}

function MenuRow({
  label,
  onPress,
  danger = false,
}: {
  label: string;
  onPress: () => void;
  danger?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      scaleTo={0.98}
      style={styles.menuRow}
      accessibilityRole="menuitem"
      accessibilityLabel={label}>
      <Text variant="secondary" weight="600" color={danger ? 'err' : 'text'}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  headerOverlay: {position: 'absolute', left: 0, right: 0, top: 0, zIndex: 3},
  header: {
    height: 52,
    paddingHorizontal: space.screenPadding,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  backBtn: {width: 40, height: 40, alignItems: 'center', justifyContent: 'center'},
  heroCard: {
    position: 'relative',
    marginHorizontal: space.screenPadding,
    marginTop: space.s,
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    paddingHorizontal: space.l,
    paddingVertical: space.m,
    alignItems: 'center',
  },
  heroStatusBadge: {
    position: 'absolute',
    top: 14,
    left: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: radius.pill,
    backgroundColor: colors.accentSoft,
    zIndex: 3,
  },
  connErrorCard: {
    marginHorizontal: space.screenPadding,
    marginTop: space.m,
    backgroundColor: colors.panel,
    borderRadius: radius.lg,
    padding: space.l,
    borderWidth: 1,
    borderColor: colors.err,
  },
  connErrorHead: {flexDirection: 'row', alignItems: 'center', gap: space.s, marginBottom: space.s},
  connErrorTitle: {flex: 1},
  connErrorText: {lineHeight: 20},
  connErrorActions: {flexDirection: 'row', flexWrap: 'wrap', gap: space.s, marginTop: space.m},
  watchRing: {alignItems: 'center', justifyContent: 'center', marginTop: space.xs},
  confettiWrap: {position: 'absolute', top: -20, left: 0, right: 0, alignItems: 'center', zIndex: 2},
  batteryLabel: {marginTop: space.xs, textAlign: 'center'},
  cardMenuBtn: {position: 'absolute', top: 12, right: 12, width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', zIndex: 3},
  /* FX-2695：与 CorosAccountCard「更多」菜单同一套样式（居中卡片 + MenuRow）。 */
  menuStage: {
    flex: 1,
    backgroundColor: colors.overlay,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space.xl,
  },
  menuCard: {
    width: '100%',
    maxWidth: 340,
    borderRadius: radius.xl,
    backgroundColor: colors.panel,
    paddingVertical: space.s,
    overflow: 'hidden',
  },
  menuTitle: {paddingHorizontal: space.l, paddingVertical: space.s},
  menuRow: {paddingHorizontal: space.l, paddingVertical: 15, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line},
  menuActions: {flexDirection: 'row', gap: 6},
  menuAction: {alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 8},
  menuActionIcon: {width: 38, height: 38, borderRadius: 19, backgroundColor: colors.panel2, alignItems: 'center', justifyContent: 'center'},
  menuActionDanger: {backgroundColor: '#FBE9E5'},
  menuRowInner: {flexDirection: 'row', alignItems: 'center', gap: 10},
  watchIcon: {
    width: 96,
    height: 96,
    borderRadius: 48,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.panel2,
  },
  watchIconOn: {backgroundColor: colors.accentSoft},
  heroFaceName: {marginTop: 2, textAlign: 'center', maxWidth: '80%'},
  watchName: {marginTop: space.s, textAlign: 'center'},
  statusRow: {flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: space.xs},
  pairHint: {marginTop: space.s, paddingHorizontal: space.l},
  heroActions: {flexDirection: 'row', alignItems: 'center', gap: space.s, marginTop: space.l, alignSelf: 'stretch'},
  heroActionsCentered: {alignItems: 'center', marginTop: space.l},
  heroBtn: {flex: 1},
  card: {
    marginHorizontal: space.screenPadding,
    marginTop: space.m,
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    padding: space.l,
  },
  cardHead: {flexDirection: 'row', alignItems: 'center', gap: space.s},
  cardTitle: {flex: 1},
  cardHint: {marginTop: space.s},
  retryBtn: {marginTop: space.m, alignSelf: 'flex-start'},
  installProgressRow: {flexDirection: 'row', alignItems: 'center', gap: space.m, marginTop: space.s},
  installBarTrack: {flex: 1, height: 8, borderRadius: 4, backgroundColor: colors.panel2, overflow: 'hidden'},
  installBarFill: {height: 8, borderRadius: 4, backgroundColor: colors.accent},
  moreRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, paddingTop: 8},
  installStage: {flex: 1},
  installSpin: {marginLeft: 8},  progressTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.panel2,
    overflow: 'hidden',
    marginTop: space.s,
  },
  progressFill: {height: 6, borderRadius: 3, backgroundColor: colors.accent},
  slotGrid: {marginTop: space.s, flexDirection: 'row', flexWrap: 'wrap', rowGap: space.s},
  slotTile: {width: '20%', alignItems: 'center', gap: 4},
  slotThumb: {width: 46, height: 46, borderRadius: 23, backgroundColor: colors.panel2, alignItems: 'center', justifyContent: 'center'},
  slotThumbOn: {backgroundColor: colors.accentSoft},
  slotImageSaved: {borderRadius: 10},
  slotImage: {width: 46, height: 46, borderRadius: 23},
  slotRow: {flexDirection: 'row', alignItems: 'center', paddingVertical: 7, gap: space.s, width: '48%'},
  slotNum: {width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center'},
  slotNumOn: {backgroundColor: colors.accent},
  slotNumEmpty: {backgroundColor: colors.panel2},
  slotName: {flex: 1},
  kvRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 8, gap: space.m},
  kvValue: {flex: 1, textAlign: 'right'},
  permBox: {
    marginHorizontal: space.screenPadding,
    marginTop: space.m,
    backgroundColor: colors.panel2,
    borderRadius: radius.lg,
    padding: space.m,
    gap: space.s,
  },
  scanMask: {flex: 1, backgroundColor: 'rgba(20,14,10,0.42)', justifyContent: 'flex-end'},
  scanSheet: {
    backgroundColor: colors.bg,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    paddingHorizontal: space.xl,
    paddingTop: space.l,
  },
  scanTop: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'},
  radar: {height: 140, alignItems: 'center', justifyContent: 'center', marginTop: space.s},
  radarCore: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: colors.accentSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pulse: {
    position: 'absolute',
    width: 140,
    height: 140,
    borderRadius: 70,
    borderWidth: 2,
    borderColor: colors.accent,
  },
  scanHint: {marginTop: space.s},
  scanFilterRow: {flexDirection: 'row', gap: 8, justifyContent: 'center', paddingBottom: 6},
  knownBox: {gap: 6, marginBottom: space.s},
  scanLoginNote: {paddingBottom: 8},
  scanChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.sand,
  },
  scanChipOn: {backgroundColor: colors.accentPill},
  scanList: {marginTop: space.m, maxHeight: 320},
  scanRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    padding: space.m,
    marginBottom: space.s,
    gap: space.m,
  },
  scanDeviceIcon: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.accentSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  linkMeta: {flex: 1, minWidth: 0},
  scanName: {},
  rescan: {marginTop: space.s},
});
