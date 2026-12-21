/**
 * IconPickerSheet.tsx —— 统一图标选择器（内置 / 开源 / 官方图标）
 *
 * 2026-12-15（站长）：「网页端有好几个开源图标库可以选，还能选高驰官方图标，
 * 为什么 App 换图标只有区区几个？」「换图标两套按钮」。
 *
 * 三类来源与网页同一套数据：
 *   · 内置：FaceIconCatalog（Material + 精选，按健康 / 运动 / 数据 / 其它分组）；
 *   · 开源：`/api/editor/icon-library`（Bootstrap Icons / Phosphor… 分页 + 搜索 + 分类）；
 *   · 官方：`/api/editor/official-icons`（高驰官方模板抽出的真实 PNG 帧）。
 */
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {ActivityIndicator, ScrollView, StyleSheet, TextInput, View} from 'react-native';
import {colors, radius, space} from '../design/tokens';
import {Text} from '../ui/Text';
import {Pressable} from '../ui/Pressable';
import {Sheet} from '../ui/Sheet';
import {IconGlyph} from '../features/editor-pro/IconGlyph';
import {iconGroups, recommendationScore, tokensForMetric} from '../features/editor-pro/panels/iconCatalog';
import {imageDataUrlToPng} from '../engine/bridge';
import {
  getIconPaint,
  registerIconPaint,
  OPEN_ICONS,
} from '../../../src/watchfaces/editor/FaceIconCatalog.mjs';
import {
  fetchIconManifest,
  fetchIconPage,
  fetchIconsByIds,
  fetchRecommendedIcons,
  fetchOfficialIconsPage,
  fetchOfficialIconBytes,
  type LibraryIcon,
  type OfficialIcon,
} from '../data/remote/iconLibrary';
import {OfficialIconImage} from './OfficialIconImage';
import {Button} from '../ui/Button';
import {launchImageLibrary} from 'react-native-image-picker';
import {photoDataUrl} from '../features/editor/panels/photoData';
import {encodeBase64} from '../data/local/base64';
import {getAccountToken} from '../web/account/client';
import {openLoginPrompt} from '../app/loginPrompt';

export type IconPickChoice =
  | {kind: 'glyph'; id: string; label: string; paint?: {viewBox?: string; paths: Array<Record<string, any>>}}
  | {kind: 'image'; dataUrl: string; label: string; width?: number; height?: number;};

type Props = {
  visible: boolean;
  onClose: () => void;
  onPick: (choice: IconPickChoice) => void;
  title?: string;
  /** 官方图标按目标机型屏取帧。 */
  screen?: number;
  /** FX-2682：当前要换图标的元素/指标（steps/heartRate/barometer…），用于「智能推荐」排序。 */
  metric?: string;
};

type SourceTab = 'builtin' | 'open' | 'official' | 'photo';
type BuiltinItem = {id: string; label?: string; zh?: string; name?: string; paint?: any};

const OPEN_PAGE = 120;
/* FX-2681：官方图标也分页（一页 120）—— 以前一次要 500 条，全集超过 500 时后面根本看不到。 */
const OFFICIAL_PAGE = 120;

export function IconPickerSheet({visible, onClose, onPick, title = '换图标', screen = 466, metric = ''}: Props) {
  const [tab, setTab] = useState<SourceTab>('builtin');
  const [query, setQuery] = useState('');
  const [builtinGroup, setBuiltinGroup] = useState('');
  const [busyKey, setBusyKey] = useState('');
  const [photoError, setPhotoError] = useState('');
  const hasContext = Boolean(String(metric || '').trim());
  const tokens = useMemo(() => tokensForMetric(String(metric || '')), [metric]);
  const tokenKey = tokens.join(',');
  const [recoIcons, setRecoIcons] = useState<LibraryIcon[]>([]);

  /* 内置 / 精选 */
  const groups = useMemo(() => iconGroups(), []);
  const builtinFlat = useMemo<BuiltinItem[]>(
    () => groups.flatMap(group => group.items.map((item: any) => ({...item, __group: group.label}))),
    [groups],
  );
  const builtinShown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const list = builtinFlat
      .filter(item => !builtinGroup || (item as any).__group === builtinGroup)
      .filter(item => !needle || `${item.id} ${item.label || ''} ${item.zh || ''} ${item.name || ''}`.toLowerCase().includes(needle));
    /* FX-2682：与网页内置图标选择器同口径 —— 按当前元素的关键词打分，推荐的排最上面。 */
    if (!hasContext) return list;
    return list
      .map((item, index) => ({item, index, score: recommendationScore(item as any, tokens)}))
      .sort((a, b) => (b.score - a.score) || (a.index - b.index))
      .map(entry => entry.item);
  }, [builtinFlat, builtinGroup, hasContext, query, tokens]);

  /* 开源图标库（分页） */
  const [sources, setSources] = useState<{id: string; label: string; license?: string; count?: number}[]>([]);
  const [sourceId, setSourceId] = useState('');
  const [openIcons, setOpenIcons] = useState<LibraryIcon[]>([]);
  const [openTotal, setOpenTotal] = useState(0);
  const [openHasMore, setOpenHasMore] = useState(false);
  const [openLoading, setOpenLoading] = useState(false);
  const [openError, setOpenError] = useState('');
  const openSeq = useRef(0);
  const openLoadingRef = useRef(false);

  /* 官方图标 */
  const [officialIcons, setOfficialIcons] = useState<OfficialIcon[]>([]);
  const [officialTotal, setOfficialTotal] = useState(0);
  const [officialHasMore, setOfficialHasMore] = useState(false);
  const [officialLoading, setOfficialLoading] = useState(false);
  const [officialLoaded, setOfficialLoaded] = useState(false);
  const [officialError, setOfficialError] = useState('');
  const [officialRetry, setOfficialRetry] = useState(0);
  const officialSeq = useRef(0);
  const officialLoadingRef = useRef(false);

  const loadOpenManifest = useCallback(async () => {
    if (sources.length) return;
    try {
      const manifest = await fetchIconManifest();
      if (manifest.sources.length) setSources(manifest.sources);
    } catch {
      /* 清单失败时退回随站精选开源图标 */
    }
  }, [sources.length]);

  const loadOpenPage = useCallback(
    async (offset: number, append: boolean) => {
      const seq = ++openSeq.current;
      openLoadingRef.current = true;
      setOpenLoading(true);
      setOpenError('');
      try {
        const page = await fetchIconPage({source: sourceId, q: query.trim(), offset, limit: OPEN_PAGE});
        if (seq !== openSeq.current) return;
        const icons = page.icons.map(icon => {
          if (icon.paint) registerIconPaint(icon.id, icon.paint);
          return icon;
        });
        setOpenIcons(prev => (append ? [...prev, ...icons] : icons));
        setOpenTotal(page.total);
        setOpenHasMore(page.hasMore);
      } catch (e) {
        if (seq !== openSeq.current) return;
        setOpenError(String((e as Error)?.message || '图标库加载失败'));
        if (!append) setOpenIcons([]);
      } finally {
        if (seq === openSeq.current) {
          openLoadingRef.current = false;
          setOpenLoading(false);
        }
      }
    },
    [query, sourceId],
  );

  const loadOfficial = useCallback(async (append = false, force = false) => {
    if (officialLoadingRef.current) return;
    if (!append && officialLoaded && !force) return;
    const seq = ++officialSeq.current;
    officialLoadingRef.current = true;
    setOfficialLoading(true);
    setOfficialError('');
    try {
      /* FX-2663：官方图标帧需要登录引力号（member）才能取；未登录直接说清楚并给登录入口，
         不再发 500 个必然 401 的请求、格子全空白。 */
      const token = await getAccountToken();
      if (!token) {
        if (seq === officialSeq.current) {
          setOfficialIcons([]);
          setOfficialTotal(0);
          setOfficialHasMore(false);
          setOfficialError('官方图标需要登录引力号后查看（先点「去登录」，再点「重试」）');
        }
        return;
      }
      const offset = append ? officialIcons.length : 0;
      const page = await fetchOfficialIconsPage({screen, limit: OFFICIAL_PAGE, offset});
      if (seq !== officialSeq.current) return;
      setOfficialIcons(prev => (append ? [...prev, ...page.items] : page.items));
      setOfficialTotal(page.total);
      setOfficialHasMore(page.hasMore);
      setOfficialLoaded(true);
    } catch (e) {
      if (seq === officialSeq.current) {
        const raw = String((e as Error)?.message || e || '');
        setOfficialError(/abort|timeout|timed out|failed to fetch|network/i.test(raw)
          ? '官方图标服务器响应较慢或网络不可用，请点「重试」'
          : (raw || '官方图标加载失败'));
      }
    } finally {
      if (seq === officialSeq.current) {
        officialLoadingRef.current = false;
        setOfficialLoading(false);
      }
    }
  }, [officialLoaded, officialIcons.length, screen]);

  const loadOfficialMore = useCallback(() => {
    if (officialLoadingRef.current || !officialHasMore) return;
    void loadOfficial(true);
  }, [loadOfficial, officialHasMore]);

  const loadOpenMore = useCallback(() => {
    if (openLoadingRef.current || !openHasMore) return;
    void loadOpenPage(openIcons.length, true);
  }, [loadOpenPage, openHasMore, openIcons.length]);

  const onListScroll = useCallback((event: {nativeEvent: {contentOffset: {y: number}; layoutMeasurement: {height: number}; contentSize: {height: number}}}) => {
    const {contentOffset, layoutMeasurement, contentSize} = event.nativeEvent || ({} as any);
    if (!contentOffset || !layoutMeasurement || !contentSize) return;
    if (contentOffset.y + layoutMeasurement.height < contentSize.height - 160) return;
    if (tab === 'open') loadOpenMore();
    else if (tab === 'official') loadOfficialMore();
  }, [tab, loadOpenMore, loadOfficialMore]);

  /* FX-2682：按当前指标拉「智能推荐」（网页 fetchIconRecommendations 同一条 recommend 接口）。 */
  useEffect(() => {
    if (!visible || !hasContext) {
      setRecoIcons([]);
      return;
    }
    let alive = true;
    void fetchRecommendedIcons(tokens, 8)
      .then(list => {
        if (!alive) return;
        for (const icon of list) if (icon?.paint) registerIconPaint(icon.id, icon.paint);
        setRecoIcons(list);
      })
      .catch(() => { if (alive) setRecoIcons([]); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, hasContext, tokenKey]);

  useEffect(() => {
    if (!visible) return;
    if (tab === 'open') {
      void loadOpenManifest();
      const timer = setTimeout(() => void loadOpenPage(0, false), query.trim() ? 280 : 0);
      return () => clearTimeout(timer);
    }
    if (tab === 'official') {
      void loadOfficial(false);
    }
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, tab, sourceId, query]);

  const openFallback = useMemo<LibraryIcon[]>(() => {
    const needle = query.trim().toLowerCase();
    return (OPEN_ICONS as any[])
      .filter(icon => !sourceId || icon.set === sourceId || icon.source === sourceId)
      .filter(icon => !needle || `${icon.id} ${icon.label || ''} ${icon.name || ''}`.toLowerCase().includes(needle))
      .map(icon => ({id: String(icon.id), label: String(icon.label || icon.name || icon.id), paint: getIconPaint(icon.id) || icon.paint}))
      .filter(icon => Boolean(icon.paint));
  }, [query, sourceId]);

  const pickGlyph = (id: string, label: string, paint?: any) => {
    if (paint) registerIconPaint(id, paint);
    /* FX-2631：把绘制数据一起交给图层保存 —— 远程开源图标不在引擎内置字表里，
       发布时用这份 paint 栅格成 PNG，否则选了图标装到表上会丢失/退回默认。 */
    onPick({kind: 'glyph', id, label, ...(paint ? {paint} : null)});
    onClose();
  };

  const pickOfficial = async (asset: OfficialIcon) => {
    setBusyKey(`official:${asset.id}`);
    setOfficialError('');
    try {
      const bytes = await fetchOfficialIconBytes(asset);
      if (bytes?.length) {
        const dataUrl = `data:image/png;base64,${encodeBase64(bytes)}`;
        const frame = asset.frames?.[0];
        const width = Number(frame?.width) || Number(asset.width) || 0;
        const height = Number(frame?.height) || Number(asset.height) || 0;
        onPick({
          kind: 'image',
          dataUrl,
          label: asset.key.replace(/_icon$/, '') || '官方图标',
          ...(width > 0 && height > 0 ? {width, height} : null),
        });
        onClose();
      }
    } catch (e) {
      setOfficialError(String((e as Error)?.message || '官方图标下载失败'));
    } finally {
      setBusyKey('');
    }
  };

  /* FX-2673：本机图片/照片作为图标 —— 按图片本身尺寸映射进表盘，选完还能自由放大缩小。
     FX-2682（站长：选了相册照片后没显示、仍是步数图标）：iOS 相册原图常是 HEIC / 带 EXIF 的
     JPEG，直接塞进 WebView 预览可能解码失败 → 退回默认字形；而且读取失败以前静默 return。
     现在读出来先统一转成 PNG（imageDataUrlToPng），失败给出明确提示供重试，不再无声无息。 */
  const pickPhoto = () => {
    setBusyKey('photo');
    setPhotoError('');
    void launchImageLibrary(
      {mediaType: 'photo', selectionLimit: 1, includeBase64: true, maxWidth: 1024, maxHeight: 1024, quality: 0.9},
      res => {
        const asset = res.assets?.[0];
        if (!asset) {
          setBusyKey('');
          return;
        }
        void (async () => {
          try {
            let dataUrl = await photoDataUrl(asset);
            if (!dataUrl) {
              setPhotoError('读取这张图片失败（相册没有返回图片数据），请换一张再试');
              return;
            }
            if (!/^data:image\//i.test(dataUrl)) {
              setPhotoError('这张图片格式不支持，请换一张 JPG / PNG 图片');
              return;
            }
            try {
              const png = await imageDataUrlToPng(dataUrl, 512);
              if (png && /^data:image\/png[;,]/.test(png)) dataUrl = png;
              else if (!/^data:image\/(png|jpe?g|webp)[;,]/.test(dataUrl)) {
                setPhotoError('这张图片格式不支持，请换一张 JPG / PNG 图片');
                return;
              }
            } catch {
              if (!/^data:image\/(png|jpe?g|webp)[;,]/.test(dataUrl)) {
                setPhotoError('这张图片无法解码，请换一张 JPG / PNG 图片');
                return;
              }
            }
            onPick({
              kind: 'image',
              dataUrl,
              label: '本机图片',
              width: Number(asset.width) || 0,
              height: Number(asset.height) || 0,
            });
            onClose();
          } catch (e) {
            setPhotoError(String((e as Error)?.message || '读取这张图片失败，请换一张再试'));
          } finally {
            setBusyKey('');
          }
        })();
      },
    );
  };

  const openShown = useMemo(() => {
    if (!hasContext) return openIcons;
    return openIcons
      .map((icon, index) => ({icon, index, score: recommendationScore(icon as any, tokens)}))
      .sort((a, b) => (b.score - a.score) || (a.index - b.index))
      .map(entry => entry.icon);
  }, [openIcons, hasContext, tokens]);

  const officialRecoScore = useCallback((asset: OfficialIcon) => {
    if (!hasContext) return 0;
    const hay = `${asset.key} ${asset.category}`.toLowerCase();
    return tokens.reduce((sum, token) => sum + (token && hay.includes(String(token).toLowerCase()) ? 1 : 0), 0);
  }, [hasContext, tokens]);

  const officialShown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = officialIcons.filter(asset => !q || `${asset.key} ${asset.category}`.toLowerCase().includes(q));
    if (!hasContext) return list;
    return list
      .map((asset, index) => ({asset, index, score: officialRecoScore(asset)}))
      .sort((a, b) => (b.score - a.score) || (a.index - b.index))
      .map(entry => entry.asset);
  }, [officialIcons, query, hasContext, officialRecoScore]);

  const renderRecoStrip = () => {
    if (!recoIcons.length) return null;
    return (
      <View style={styles.recoBox}>
        <Text variant="label" weight="700" color="accent">
          智能推荐 · {tokens.slice(0, 3).join(' / ')}
        </Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.recoRow}>
          {recoIcons.map(icon => {
            const paint = icon.paint || getIconPaint(icon.id);
            if (!paint) return null;
            return (
              <Pressable
                key={`reco-${icon.id}`}
                onPress={() => pickGlyph(icon.id, icon.zh || icon.label || icon.name || icon.id, paint)}
                scaleTo={0.92}
                style={styles.recoCell}>
                <IconGlyph paint={paint} size={26} color={colors.accent} />
                <Text variant="label" color="text" numberOfLines={1} style={styles.cellLabel}>
                  {icon.zh || icon.label || icon.name || icon.id}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>
    );
  };

  return (
    <Sheet visible={visible} onClose={onClose} heightRatio={0.86} expandable>
      <View style={styles.body}>
        <Text variant="headline" weight="800">{title}</Text>
        <View style={styles.tabs}>
          {(
            [
              ['builtin', '内置'],
              ['open', '开源图标库'],
              ['official', '官方图标'],
              ['photo', '本机图片'],
            ] as const
          ).map(([id, label]) => (
            <Pressable
              key={id}
              onPress={() => setTab(id)}
              scaleTo={0.97}
              containerStyle={styles.tabWrap}
              accessibilityState={{selected: tab === id}}
              style={[styles.tab, tab === id && styles.tabOn]}>
              <Text variant="label" weight="700" color={tab === id ? 'accent' : 'muted'} numberOfLines={1}>{label}</Text>
            </Pressable>
          ))}
        </View>

        {tab !== 'photo' ? (
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="搜索图标（英文名 / 中文标签）"
            placeholderTextColor={colors.muted2}
            style={styles.search}
            autoCapitalize="none"
            autoCorrect={false}
          />
        ) : null}

        {tab === 'photo' ? (
          <View style={styles.photoPane}>
            <Text variant="secondary" weight="700">从相册选择一张图片作为图标</Text>
            <Text variant="caption" color="muted2" style={styles.photoHint}>
              {/电量/.test(title)
                ? '选一张图会自动生成 12 帧电量图标（固定外观）；要逐帧变化请用「选择 12 帧」。'
                : '按图片本身尺寸放进表盘，选完还能在图标大小里自由放大缩小。'}
            </Text>
            <Button
              label={busyKey === 'photo' ? '正在读取图片…' : '从相册选择图片'}
              onPress={pickPhoto}
              full
            />
            {photoError ? (
              <Text variant="label" color="warn" style={styles.photoError}>{photoError}</Text>
            ) : null}
          </View>
        ) : null}

        {tab === 'builtin' ? (
          <>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipsScroll} contentContainerStyle={styles.chips}>
              {['', ...groups.map(g => g.label)].map(label => (
                <Pressable
                  key={label || 'all'}
                  onPress={() => setBuiltinGroup(label)}
                  scaleTo={0.96}
                  style={[styles.chip, builtinGroup === label && styles.chipOn]}>
                  <Text variant="label" weight={builtinGroup === label ? '700' : '600'} color={builtinGroup === label ? 'accent' : 'muted'} numberOfLines={1}>
                    {label || '全部'}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>
            {hasContext ? (
              <Text variant="label" color="muted2" style={styles.recoHint}>
                已按「{tokens.slice(0, 3).join(' / ')}」把推荐图标排在最前
              </Text>
            ) : null}
            <ScrollView style={styles.gridScroll} contentContainerStyle={styles.grid} showsVerticalScrollIndicator={false}>
              {builtinShown.map(item => {
                const paint = (item as any).paint || getIconPaint(item.id);
                if (!paint) return null;
                const score = hasContext ? recommendationScore(item as any, tokens) : 0;
                return (
                  <Pressable
                    key={item.id}
                    onPress={() => pickGlyph(item.id, item.zh || item.label || item.name || item.id, paint)}
                    scaleTo={0.92}
                    containerStyle={styles.cellWrap}
                    style={styles.cell}>
                    {score > 0 ? <Text variant="label" weight="800" color="accent" style={styles.recoTag}>推荐</Text> : null}
                    <IconGlyph paint={paint} size={26} color={score > 0 ? colors.accent : colors.text} />
                    <Text variant="label" color={score > 0 ? 'text' : 'muted2'} numberOfLines={1} style={styles.cellLabel}>
                      {item.zh || item.label || item.name || item.id}
                    </Text>
                  </Pressable>
                );
              })}
              {!builtinShown.length ? <Text variant="label" color="muted2">没有匹配的图标。</Text> : null}
            </ScrollView>
          </>
        ) : null}

        {tab === 'open' ? (
          <>
            {renderRecoStrip()}
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipsScroll} contentContainerStyle={styles.chips}>
              {[{id: '', label: '全部', count: 0}, ...sources].map(src => (
                <Pressable
                  key={src.id || 'all'}
                  onPress={() => setSourceId(src.id)}
                  scaleTo={0.96}
                  style={[styles.chip, sourceId === src.id && styles.chipOn]}>
                  <Text variant="label" weight={sourceId === src.id ? '700' : '600'} color={sourceId === src.id ? 'accent' : 'muted'} numberOfLines={1}>
                    {src.label}{src.count ? ` ${src.count}` : ''}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>
            {openLoading && !openIcons.length ? (
              <View style={styles.loadingRow}>
                <ActivityIndicator size="small" color={colors.accent} />
                <Text variant="label" color="muted2">正在加载开源图标库…</Text>
              </View>
            ) : openIcons.length ? (
              <ScrollView
                style={styles.gridScroll}
                contentContainerStyle={styles.grid}
                showsVerticalScrollIndicator={false}
                scrollEventThrottle={100}
                onScroll={onListScroll}>
                {openShown.map(icon => {
                  const paint = icon.paint || getIconPaint(icon.id);
                  if (!paint) return null;
                  const score = hasContext ? recommendationScore(icon as any, tokens) : 0;
                  return (
                    <Pressable
                      key={icon.id}
                      onPress={() => pickGlyph(icon.id, icon.zh || icon.label || icon.name || icon.id, paint)}
                      scaleTo={0.92}
                      containerStyle={styles.cellWrap}
                      style={styles.cell}>
                      {score > 0 ? <Text variant="label" weight="800" color="accent" style={styles.recoTag}>推荐</Text> : null}
                      <IconGlyph paint={paint} size={26} color={score > 0 ? colors.accent : colors.text} />
                      <Text variant="label" color={score > 0 ? 'text' : 'muted2'} numberOfLines={1} style={styles.cellLabel}>
                        {icon.zh || icon.label || icon.name || icon.id}
                      </Text>
                    </Pressable>
                  );
                })}
                {openHasMore ? (
                  <Pressable
                    onPress={loadOpenMore}
                    scaleTo={0.97}
                    disabled={openLoading}
                    containerStyle={styles.moreWrap}
                    style={styles.moreBtn}>
                    <Text variant="label" weight="700" color="accent">
                      {openLoading ? '加载中…' : `加载更多（已显示 ${openIcons.length} / ${openTotal || '…'}）`}
                    </Text>
                  </Pressable>
                ) : openIcons.length > OPEN_PAGE ? (
                  <Text variant="label" color="muted2" style={styles.moreWrap} align="center">
                    已加载全部
                  </Text>
                ) : null}
              </ScrollView>
            ) : openFallback.length ? (
              <ScrollView style={styles.gridScroll} contentContainerStyle={styles.grid} showsVerticalScrollIndicator={false}>
                {openFallback.map(icon => (
                  <Pressable
                    key={icon.id}
                    onPress={() => pickGlyph(icon.id, icon.label || icon.zh || icon.name || icon.id, icon.paint)}
                    scaleTo={0.92}
                    containerStyle={styles.cellWrap}
                    style={styles.cell}>
                    <IconGlyph paint={icon.paint} size={26} color={colors.text} />
                    <Text variant="label" color="muted2" numberOfLines={1} style={styles.cellLabel}>
                      {icon.label || icon.zh || icon.name || icon.id}
                    </Text>
                  </Pressable>
                ))}
              </ScrollView>
            ) : (
              <View style={styles.emptyBox}>
                <Text variant="label" color="muted2" align="center">
                  {openError || (openLoading ? '正在加载开源图标库…' : '没有匹配的图标，换个关键词或来源试试。')}
                </Text>
                {openError ? (
                  <Pressable onPress={() => void loadOpenPage(0, false)} scaleTo={0.96} style={styles.moreBtn}>
                    <Text variant="label" weight="700" color="accent">重试</Text>
                  </Pressable>
                ) : null}
              </View>
            )}
          </>
        ) : null}

        {tab === 'official' ? (
          officialLoading && !officialIcons.length ? (
            <View style={styles.loadingRow}>
              <ActivityIndicator size="small" color={colors.accent} />
              <Text variant="label" color="muted2">正在加载高驰官方图标…</Text>
            </View>
          ) : officialIcons.length ? (
            <>
              {officialError ? (
                <View style={styles.errBanner}>
                  <Text variant="label" color="warn" style={styles.errBannerText} numberOfLines={2}>{officialError}</Text>
                  <View style={styles.errBannerActions}>
                    {/登录/.test(officialError) ? (
                      <Pressable onPress={() => openLoginPrompt('官方图标需要登录引力号')} scaleTo={0.96} style={styles.errBtn}>
                        <Text variant="label" weight="700" color="accent">去登录</Text>
                      </Pressable>
                    ) : null}
                    <Pressable
                      onPress={() => { setOfficialError(''); setOfficialRetry(v => v + 1); }}
                      scaleTo={0.96}
                      style={styles.errBtn}>
                      <Text variant="label" weight="700" color="accent">重试</Text>
                    </Pressable>
                  </View>
                </View>
              ) : null}
              {hasContext ? (
                <Text variant="label" color="muted2" style={styles.recoHint}>
                  已按「{tokens.slice(0, 3).join(' / ')}」把推荐图标排在最前
                </Text>
              ) : null}
            <ScrollView
              style={styles.gridScroll}
              contentContainerStyle={styles.grid}
              showsVerticalScrollIndicator={false}
              scrollEventThrottle={100}
              onScroll={onListScroll}>
              {officialShown.map(asset => {
                const score = officialRecoScore(asset);
                return (
                  <Pressable
                    key={asset.id}
                    onPress={() => void pickOfficial(asset)}
                    scaleTo={0.92}
                    containerStyle={styles.cellWrap}
                    style={styles.cell}>
                    {score > 0 ? <Text variant="label" weight="800" color="accent" style={styles.recoTag}>推荐</Text> : null}
                    <OfficialIconImage
                      key={`${asset.id}:${officialRetry}`}
                      asset={asset}
                      style={styles.officialImg}
                      resizeMode="contain"
                      onError={message => setOfficialError(prev => prev || message)}
                    />
                    <Text variant="label" color="muted2" numberOfLines={1} style={styles.cellLabel}>
                      {busyKey === `official:${asset.id}` ? '加载中…' : asset.key.replace(/_icon$/, '')}
                    </Text>
                  </Pressable>
                );
              })}
              {!officialShown.length ? (
                <Text variant="label" color="muted2">没有匹配的官方图标。</Text>
              ) : null}
              {officialLoading ? (
                <View style={[styles.loadingRow, styles.moreWrap]}>
                  <ActivityIndicator size="small" color={colors.accent} />
                  <Text variant="label" color="muted2">正在加载更多官方图标…</Text>
                </View>
              ) : null}
              {officialHasMore ? (
                <Pressable
                  onPress={loadOfficialMore}
                  scaleTo={0.97}
                  disabled={officialLoading}
                  containerStyle={styles.moreWrap}
                  style={styles.moreBtn}>
                  <Text variant="label" weight="700" color="accent">
                    {officialLoading ? '加载中…' : `加载更多（已显示 ${officialIcons.length} / ${officialTotal || '…'}）`}
                  </Text>
                </Pressable>
              ) : officialIcons.length > OFFICIAL_PAGE ? (
                <Text variant="label" color="muted2" style={styles.moreWrap} align="center">
                  已加载全部 {officialTotal || officialIcons.length} 个
                </Text>
              ) : null}
            </ScrollView>
            </>
          ) : (
            <View style={styles.emptyBox}>
              <Text variant="label" color="muted2" align="center">
                {officialError || '还没有官方图标索引：先导入一份高驰官方表盘，或稍后再试。'}
              </Text>
              {officialError ? (
                <View style={{flexDirection: 'row', gap: 8, marginTop: 8}}>
                  {/登录/.test(officialError) ? (
                    <Pressable
                      onPress={() => openLoginPrompt('官方图标需要登录引力号')}
                      scaleTo={0.96}
                      style={styles.moreBtn}>
                      <Text variant="label" weight="700" color="accent">去登录</Text>
                    </Pressable>
                  ) : null}
                  <Pressable
                    onPress={() => { setOfficialLoaded(false); setOfficialIcons([]); setOfficialError(''); void loadOfficial(false, true); }}
                    scaleTo={0.96}
                    style={styles.moreBtn}>
                    <Text variant="label" weight="700" color="accent">重试</Text>
                  </Pressable>
                </View>
              ) : null}
            </View>
          )
        ) : null}
      </View>
    </Sheet>
  );
}

/** 草稿里用到开源/官方库图标时，冷启动把 paint 预取回来注册（否则预览会退回默认字形）。 */
export async function ensureSlotIconPaints(design: {layers?: any[]; aod?: {layers?: any[]}} | null | undefined): Promise<number> {
  if (!design) return 0;
  const missing = new Set<string>();
  const scan = (layers: any[] | undefined) => {
    for (const layer of layers || []) {
      if (!layer) continue;
      /* FX-2630：独立步数 / 心率 / 卡路里也能换图标（layer.iconGlyph），冷启动同样要预取 paint。 */
      const ownGlyph = String(layer.iconGlyph || '').trim();
      if (ownGlyph && !getIconPaint(ownGlyph)) missing.add(ownGlyph);
      if (layer.kind !== 'slot' || !layer.slotIcons) continue;
      for (const spec of Object.values(layer.slotIcons as Record<string, any>)) {
        const id = String(spec?.icon || '').trim();
        if (id && !getIconPaint(id)) missing.add(id);
      }
    }
  };
  scan(design.layers);
  scan(design.aod?.layers);
  if (!missing.size) return 0;
  try {
    const icons = await fetchIconsByIds([...missing]);
    let added = 0;
    for (const icon of icons) {
      if (icon?.paint && registerIconPaint(icon.id, icon.paint)) added += 1;
    }
    return added;
  } catch {
    return 0;
  }
}

const styles = StyleSheet.create({
  body: {flex: 1, paddingHorizontal: space.l, paddingBottom: space.l},
  tabs: {flexDirection: 'row', gap: space.s, marginTop: space.s, marginBottom: space.s},
  /* FX-2630：布局样式落在外层 containerStyle；style 在内层，flex:1 写内层会缩成小圆点。 */
  tabWrap: {flex: 1, minWidth: 0},
  tab: {
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 38,
    paddingHorizontal: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.panel,
    borderWidth: 1,
    borderColor: colors.line,
  },
  tabOn: {backgroundColor: colors.accentPill, borderColor: colors.accent},
  search: {
    height: 42,
    borderRadius: radius.md,
    backgroundColor: colors.sand,
    paddingHorizontal: 12,
    color: colors.text,
    fontSize: 14,
    marginBottom: 8,
  },
  /* 横向 chips 不参与纵向剩余高度分配；否则会被下面的列表挤成一条细缝。 */
  chipsScroll: {flexGrow: 0, flexShrink: 0},
  chips: {flexDirection: 'row', alignItems: 'center', gap: 6, paddingBottom: 8, paddingRight: 8},
  chip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.panel,
    borderWidth: 1,
    borderColor: colors.line,
  },
  chipOn: {backgroundColor: colors.accentPill, borderColor: colors.accent},
  gridScroll: {flex: 1},
  grid: {flexDirection: 'row', flexWrap: 'wrap', alignContent: 'flex-start', gap: 8, paddingBottom: 24},
  /* FX-2630：4 列宽度要在外层；内层 width:'22.5%' 会按未定宽的外层塌成竖条。 */
  cellWrap: {width: '22.5%'},
  cell: {
    minHeight: 78,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingVertical: 8,
    paddingHorizontal: 4,
    borderRadius: radius.md,
    backgroundColor: colors.panel,
    borderWidth: 1,
    borderColor: colors.line,
  },
  cellLabel: {maxWidth: '100%', fontSize: 10},
  recoTag: {position: 'absolute', top: 4, right: 5, fontSize: 9, letterSpacing: 0},
  recoHint: {paddingBottom: 6},
  recoBox: {marginBottom: 8, paddingVertical: 8, paddingHorizontal: 8, borderRadius: radius.md, backgroundColor: colors.panel2, gap: 6},
  recoRow: {flexDirection: 'row', alignItems: 'stretch', gap: 8, paddingRight: 6},
  recoCell: {width: 72, minHeight: 72, alignItems: 'center', justifyContent: 'center', gap: 4, paddingVertical: 6, paddingHorizontal: 4, borderRadius: radius.md, backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.line},
  errBanner: {flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 6, paddingVertical: 6, paddingHorizontal: 10, borderRadius: radius.md, backgroundColor: colors.accentSoft, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.accent},
  errBannerText: {flex: 1, minWidth: 0, lineHeight: 16},
  errBannerActions: {flexDirection: 'row', gap: 6},
  errBtn: {paddingHorizontal: 10, paddingVertical: 6, borderRadius: radius.pill, backgroundColor: colors.panel, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.accent},
  officialImg: {width: 32, height: 32},
  photoPane: {paddingVertical: 18, gap: 10},
  photoHint: {lineHeight: 18, marginBottom: 6},
  photoError: {lineHeight: 18},
  loadingRow: {flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 18},
  emptyBox: {alignItems: 'center', paddingVertical: 22, gap: 10},
  moreWrap: {width: '100%'},
  moreBtn: {
    alignItems: 'center',
    paddingVertical: 12,
    borderRadius: radius.pill,
    backgroundColor: colors.panel,
    borderWidth: 1,
    borderColor: colors.line,
  },
});
