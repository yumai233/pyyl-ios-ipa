import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {ActivityIndicator, Alert, BackHandler, FlatList, Image, ScrollView, StyleSheet, TextInput, View, useWindowDimensions} from 'react-native';
import Animated, {Easing, useAnimatedStyle, useSharedValue, withRepeat, withTiming} from 'react-native-reanimated';
import {useFocusEffect} from '@react-navigation/native';
import {useSafeNavigation as useNavigation} from '../../app/navigation/useSafeNavigation';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {colors, radius, shadow, space} from '../../design/tokens';
import {dur} from '../../design/motion';
import type {Draft, EditorDesign} from '../../domain/types';
import {Text} from '../../ui/Text';
import {Pressable} from '../../ui/Pressable';
import {Button} from '../../ui/Button';
import {HeaderPill} from '../../ui/HeaderPill';
import {PageHeader} from '../../ui/PageHeader';
import {openFollowTarget, DEFAULT_FOLLOW_CONFIG} from '../../app/follow-links';
import {blockMarketUpload} from '../../app/marketUploadGate';
import {Icon} from '../../ui/Icon';
import {Sheet} from '../../ui/Sheet';
import {TopBarBackdrop} from '../../ui/TopBarBackdrop';
import {Skeleton} from '../../ui/Skeleton';
import {useToast} from '../../ui/Toast';
import {AccountLoginSheet} from '../../components/AccountLoginSheet';
import {deleteDraft, getDraft, listDrafts, renameDraft, saveDraft, subscribeDrafts, type DraftMeta} from '../../data/local/drafts';
import {publishedWorkForDraft} from '../../data/local/publishedLinks';
import {enqueuePublishFailure} from '../../data/local/outboxRunner';
import {
  draftPublishRightsError,
  exportDraftArchive,
  prepareDraftForPublish,
  publishPreparedDraft,
} from '../publish/draftPublish';
import {exportFileBase, exportStamp, renderDraftPreviewPair} from '../publish/draftExport';
import {savePngToPhone, saveZipWithPicker} from '../../data/local/mediaExport';
import {pick, keepLocalCopy, isErrorWithCode, errorCodes} from '@react-native-documents/picker';
import RNFS from 'react-native-fs';
import {accountCall, accountGetImageUri} from '../../web/account/client';
import {targetById} from '../editor/wizard/createDesign';
import {createProject} from '../../editor-core';
import {saveProProject} from '../../data/local/proProject';
import {setPendingProProject} from '../../data/local/pendingProProject';
import {setPendingSimpleDesign} from '../../data/local/pendingSimpleDesign';
import {editorDesignFromPackage, parseDesignPackage} from '../../engine/bridge';
import {legacyLayersToEditorDesign} from '../../engine/packageFormat.mjs';
import {saveSourceSnapshot} from '../../data/local/sourceSnapshot';
import {downloadBytesWithProgress} from '../../data/local/downloadBytes';
import {decodeBase64} from '../../data/local/base64';
import {isFullDesign, openDraftInEditor} from '../editor/openAsEditor';
import {mark} from '../../app/breadcrumb';
import {materializeDesignAssets} from '../../data/local/materialize';
import {useAccount} from '../../app/providers/AccountProvider';
import {readShowFullEditor, readShowMaterialImport} from '../../data/local/uiPrefs';
import {entriesFromSourceFiles, dataUrlBytes} from '../../data/remote/officialEntries';
import {bleSession} from '../../ble/session';
import {PUBLISH_MODELS} from '../../domain/publishModels';
import type {RootStackParamList} from '../../app/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;

type GalleryItem = {
  key: string;
  name: string;
  previewUrl: string;
  previewPath?: string;
  previewFailed?: boolean;
  firmwareType?: string;
};

/* FX-2170：官方预览 PNG 留白多 —— 统一让服务端按内容外框裁掉。 */
const withFit = (path: string) => `${path}${path.includes('?') ? '&' : '?'}fit=1&size=720`;

/**
 * 2026-12-14（站长：「官方表盘一页显示所有，太多；分批次加载，这一页加载完接下一页」）：
 * 目录接口一次给几百条，以前整份直接铺进 FlatList。现在**按页追加**：
 * 首屏 24 款（8 行），滑到底再追加 24 款；预览仍只取屏幕内可见的那几张。
 */
const GALLERY_PAGE = 24;

/** file:// → data:（只在「布局没恢复、要用封面当底图」这一个点上用；平时封面保持 file://）。 */
async function imageDataUrl(uri?: string): Promise<string> {
  const text = String(uri || '');
  if (!text) return '';
  if (text.startsWith('data:')) return text;
  if (text.startsWith('file://')) {
    const b64 = await RNFS.readFile(text.slice('file://'.length), 'base64');
    return `data:image/png;base64,${b64}`;
  }
  return text;
}

/** 官方预览来自缓存目录，复制到 Documents/draft-covers 后草稿卡长期可用。 */
async function persistCover(uri: string, id: string): Promise<string> {
  if (!uri || !uri.startsWith('file://')) return uri;
  try {
    const dir = `${RNFS.DocumentDirectoryPath}/draft-covers`;
    if (!(await RNFS.exists(dir))) await RNFS.mkdir(dir);
    const dest = `${dir}/${id.replace(/[^A-Za-z0-9._-]/g, '-')}.png`;
    await RNFS.copyFile(uri.slice('file://'.length), dest);
    return `file://${dest}`;
  } catch {
    return uri;
  }
}

/**
 * FX-2237f：导入官方表盘/模板时的「圆形下载环」。
 * 服务端一次 POST 完成下载+解析，拿不到字节级进度，所以做**不确定态**旋转环：
 * 围绕卡片中心转，不假报百分比；导入结束就卸载。
 */
function ImportRing() {
  const spin = useSharedValue(0);
  React.useEffect(() => {
    spin.value = withRepeat(withTiming(1, {duration: dur.spinFast, easing: Easing.linear}), -1, false);
    return () => {
      spin.value = 0;
    };
  }, [spin]);
  const style = useAnimatedStyle(() => ({transform: [{rotate: `${spin.value * 360}deg`}]}));
  return <Animated.View pointerEvents="none" style={[styles.importRing, style]} />;
}


/**
 * 完整模式草稿缩略图。
 *
 * FX-2237ap（站长 2026-12-13：「导入模板回到创作中心就卡住」）：
 * 以前没有封面时会 `createBlankProject` + `buildScene` + `ProCanvas` **在列表里现算一张表盘**，
 * 官方模板动辄几十个组件 —— 每张卡都要把整棵 SVG 建一遍，JS 线程被占满，整个界面像死掉。
 * 现在只用「已有图片」：真实封面 → 服务端背景图 → 一个静态占位（不再建场景）。
 */
const dateText = (iso: string) => {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
};

/*
 * FX-SECURITY-P1（9.5）：站长反复反馈「更多按钮点不到、跑到卡片外」。
 * 根因是「⋯」用 absolute + zIndex/elevation 悬浮在卡片上，FlatList removeClippedSubviews 与
 * 卡片 Pressable 的缩放/圆角会吞掉点击。现在把它改成卡片内部正常文档流的一行：
 *   [名称 ............ ⋯]
 *   [整块可点内容（预览 + 元信息）]
 * 不再绝对定位、不再和外层 Pressable 争层级，按钮永远在卡片内且一定点得到。
 */
const DraftCard = React.memo(function DraftCard({
  draft: d,
  cardWidth,
  previewSize,
  selectMode,
  selected,
  onOpen,
  onToggleSelect,
  onLongPress,
  openMenu,
}: {
  draft: DraftMeta;
  cardWidth: number;
  previewSize: number;
  selectMode: boolean;
  selected: boolean;
  onOpen: (d: DraftMeta) => void;
  onToggleSelect: (id: string) => void;
  onLongPress: (id: string) => void;
  openMenu: (d: DraftMeta) => void;
}) {
  const target = targetById(d.targetId);
  /* 2026-12-28：卡片显示用户在第 1 步选的具体机型（targetId 是共享编译组，只作兜底）。 */
  const modelLabel = String(d.modelOptionId || target.label);
  /* FX-2237ay：列表只用索引元数据（不再把每份草稿几 MB 的设计读出来）；
     预览用保存好的封面，没有封面就静态占位。 */
  const advanced = d.editorMode === 'advanced';
  const elementCount = d.elements ?? 0;
  return (
    <View
      style={[
        styles.draftCard,
        {width: cardWidth},
        selectMode && selected && {borderWidth: 2, borderColor: colors.accent},
      ]}>
      <View style={styles.draftTopRow}>
        <Text variant="secondary" weight="600" numberOfLines={1} style={styles.draftName}>
          {d.name}
        </Text>
        <Pressable
          onPress={() => openMenu(d)}
          scaleTo={0.9}
          hitSlop={10}
          style={styles.draftMore}
          accessibilityRole="button"
          accessibilityLabel="草稿菜单：上传到市场 / 导出草稿 / 导出预览图 / 重命名 / 编辑 / 删除">
          <Icon name="more" size={18} color="muted" />
        </Pressable>
      </View>
      <Pressable
        onPress={() => {
          if (selectMode) {
            onToggleSelect(d.id);
            return;
          }
          onOpen(d);
        }}
        onLongPress={() => onLongPress(d.id)}
        scaleTo={0.985}
        style={styles.draftCardBody}>
        {selectMode ? (
          <View style={[styles.selectMark, selected && styles.selectMarkOn]}>
            {selected ? <Icon name="check" size={15} color="onAccent" /> : null}
          </View>
        ) : null}
        <View style={styles.draftPreview}>
          {d.coverUri ? (
            <Image
              source={{uri: d.coverUri}}
              style={{width: previewSize, height: previewSize, borderRadius: previewSize / 2}}
              resizeMode="cover"
              fadeDuration={0}
            />
          ) : (
            <View
              style={{
                width: previewSize,
                height: previewSize,
                borderRadius: previewSize / 2,
                backgroundColor: colors.panel2,
                alignItems: 'center',
                justifyContent: 'center',
              }}>
              <Icon name={advanced ? 'sliders' : 'dial'} size={26} color="muted2" />
            </View>
          )}
        </View>
        <Text variant="label" color="muted2" numberOfLines={1}>
          {advanced ? '完整编辑器' : '简易编辑器'} · {elementCount} 个元素
        </Text>
        <Text variant="label" color="muted2">
          {dateText(d.updatedAt)} · {modelLabel}
        </Text>
      </Pressable>
    </View>
  );
});

export function CreateTabScreen({
  embedded = false,
  visible = true,
  onClose,
}: {
  embedded?: boolean;
  /** 浮层形态下由外面告诉我们「现在是不是在最前面」——常驻挂载后靠它刷新草稿列表。 */
  visible?: boolean;
  onClose?: () => void;
} = {}) {
  const nav = useNavigation<Nav>();
  const insets = useSafeAreaInsets();
  const {width, height} = useWindowDimensions();
  const account = useAccount();
  /* FX-2711：完整编辑器默认隐藏，只有开发者模式里手动打开后才在创作中心显示入口。 */
  const [showFullEditor, setShowFullEditor] = useState(false);
  const [showMaterialImport, setShowMaterialImport] = useState(false);
  const [drafts, setDrafts] = useState<DraftMeta[]>([]);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<'recent' | 'name'>('recent');
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  /* 2026-12-14：每张草稿的「⋯」打开操作菜单（重命名 / 编辑 / 删除），不再只是跳去作品页。 */
  const [menuFor, setMenuFor] = useState<DraftMeta | null>(null);
  const [renameFor, setRenameFor] = useState<DraftMeta | null>(null);
  const [renameText, setRenameText] = useState('');
  /* 等「⋯」菜单抽屉完全卸载后再弹重命名抽屉，避免两个 RN Modal 同帧切换把创作中心卡死。 */
  const pendingRenameRef = useRef<DraftMeta | null>(null);
  /* FX-2724：草稿「⋯」菜单里的「上传到市场」——直接复用编辑器发布链与网页/后台同一条审核口。 */
  const [uploadFor, setUploadFor] = useState<{draft: Draft; workKey: string} | null>(null);
  const [uploadName, setUploadName] = useState('');
  const [uploadDesc, setUploadDesc] = useState('');
  const [uploadError, setUploadError] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadStage, setUploadStage] = useState('');
  const [uploadedFor, setUploadedFor] = useState<{name: string; updated: boolean; message: string} | null>(null);
  const pendingUploadRef = useRef<Draft | null>(null);
  const uploadingRef = useRef(false);
  /* FX-2725：草稿「⋯」里的导出草稿 ZIP / 亮屏+息屏预览图。 */
  const [exportingKind, setExportingKind] = useState<'' | 'zip' | 'preview'>('');
  const [exportStage, setExportStage] = useState('');
  const exportingRef = useRef(false);
  const toast = useToast();
  const [modeOpen, setModeOpen] = useState(false);
  /* 关掉抽屉再进下一屏/开下一个抽屉：iOS 上连续 present 两个 Modal 时，
     第二个会被第一个的 dismiss 吞掉（表现就是「点了没反应」）。 */
  const afterClose = useCallback((fn: () => void) => {
    setTimeout(fn, 240);
  }, []);
  /* 2026-12-15（站长）：「打开编辑器时像写了两层动画，老看到一层骨架在下面。」
     旧实现延后 420ms 才关浮层：编辑器已经滑进来、底下创作中心还挂着（它的卡片占位/骨架
     就跟着露出来，和原生转场叠成两层）。现在浮层常驻不卸载（见 CreateOverlay），
     直接关掉即可，不用再等 420ms。 */
  const leaveOverlay = useCallback(() => {
    if (!embedded) return;
    try {
      onClose?.();
    } catch {
      /* 忽略 */
    }
  }, [embedded, onClose]);
  const [galleryOpen, setGalleryOpen] = useState(false);
  /* M 屏官方表盘强制移植到 A 屏前的说明弹窗（FX-2709）。 */
  const [mipWarnFor, setMipWarnFor] = useState<GalleryItem | null>(null);
  /* FX-2308：模板/官方表盘打开统一进简易编辑器的第 1 步（选表）。 */
  type EditorChoice = {
    id: string;
    targetId: string;
    name: string;
    design: Record<string, any>;
    sourceFiles: any[];
    fonts?: any[];
    aodBackgroundDataUrl?: string;
    coverUri?: string;
  };
  const [editorChoice, setEditorChoice] = useState<EditorChoice | null>(null);
  const [importPickOpen, setImportPickOpen] = useState(false);
  const [importLinkOpen, setImportLinkOpen] = useState(false);
  const [importZipOpen, setImportZipOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importZipUrl, setImportZipUrl] = useState('');
  const [importBusy, setImportBusy] = useState(false);
  const [catalog, setCatalog] = useState<'editable' | 'official'>('editable');
  const [galleryItems, setGalleryItems] = useState<GalleryItem[]>([]);
  const [galleryLoading, setGalleryLoading] = useState(false);
  const [galleryError, setGalleryError] = useState('');
  /* 当前已经铺到第几款（按页追加，不再一次性全铺）。 */
  const [galleryShown, setGalleryShown] = useState(GALLERY_PAGE);
  /* FX-2200：官方目录要登录引力号 —— 直接弹登录卡片，不再只丢一句红字。 */
  const [loginOpen, setLoginOpen] = useState(false);
  const [loginHint, setLoginHint] = useState('请登录引力号后使用');
  const [importingKey, setImportingKey] = useState('');
  const [importingStage, setImportingStage] = useState<'download' | 'prepare'>('download');
  /* FX-2678：下载完成后在转换/落盘/等抽屉退场期间盖一层「正在打开编辑器…」，
     不把用户丢回创作中心（避免误点草稿再次变卡）。 */
  const [openingEditor, setOpeningEditor] = useState(false);
  const openingEditorRef = useRef(false);
  const galleryReq = useRef(0);
  /* FX-2711：未登录时点官方模板/官方表盘不读接口，直接弹登录；登录成功后自动打开刚才点的那个目录。 */
  const pendingGalleryRef = useRef<'editable' | 'official' | null>(null);
  /* 2026-12-15（站长）：恢复机型切换 —— 官方模板/官方表盘下载前可以切机型（默认已连接手表，没有用 PACE 4）。
     FX-2706：列表展示 PUBLISH_MODELS 全部机型；同分辨率共用链接/内容的机型也各占一枚 chip，
     用 label 区分当前选中项（只按 targetId 高亮会把 PACE 3 / PACE 2 同时点亮）。 */
  const [activeModelId, setActiveModelId] = useState(() => bleSession.connected?.target?.id || 'pace-4');
  const [activeModelLabel, setActiveModelLabel] = useState(
    () => PUBLISH_MODELS.find(item => item.targetId === (bleSession.connected?.target?.id || 'pace-4'))?.label || 'PACE 4',
  );
  /* FX-2695：用户在创作中心期间连上了手表，选机 / 新建稿直接切到这只已连接的手表（没有连接则保持 PACE 4）。 */
  const connectedTargetId = bleSession.connected?.target?.id || '';
  useEffect(() => {
    if (connectedTargetId) setActiveModelId(connectedTargetId);
    if (connectedTargetId) {
      const match = PUBLISH_MODELS.find(item => item.targetId === connectedTargetId);
      if (match) setActiveModelLabel(match.label);
    }
  }, [connectedTargetId]);
  const targetLabel = activeModelLabel || targetById(activeModelId)?.label || 'PACE 4';
  /* FX-2706：全部机型都展示（不再按 targetId 去重）—— 即使部分机型共用同一个链接/编译内容，
     用户仍要能看到并切到每一款。 */
  const galleryModels = useMemo(() => PUBLISH_MODELS.slice(), []);
  /* FX-2179：列表改成一行 3 个（网页端同款密度）；预览框按三列宽度算，不再整屏一张。 */
  /* FX-2234：三列等宽 —— 可用宽 = 屏宽 - 两侧留白 - 两个列间距；卡片再留 12px 内边距给文字。 */
  const galleryTile = Math.max(72, Math.floor((width - space.xl * 2 - space.s * 2) / 3));
  /* 骨架铺满一屏（以前固定 6 个 ⇒ 下面一大片空白，看起来像「只加载了 6 个」）。 */
  const gallerySkeletonCount = Math.max(9, Math.ceil(Math.max(0, height - 240) / (galleryTile + 36)) * 3);
  const galleryVisible = galleryItems.slice(0, galleryShown);
  const galleryHasMore = galleryShown < galleryItems.length;

  useFocusEffect(
    useCallback(() => {
      let alive = true;
      void readShowFullEditor().then(v => {
        if (alive) setShowFullEditor(v);
      });
      void readShowMaterialImport().then(v => {
        if (alive) setShowMaterialImport(v);
      });
      /* FX-2676：浮层自己会在 visible 变 true 时刷新一次，这里不再重复读索引/对账。 */
      if (embedded) return () => { alive = false; };
      void listDrafts().then(setDrafts);
      return () => { alive = false; };
    }, [embedded]),
  );

  /* 浮层常驻（CreateOverlay）：不再卸载后重挂，所以「再次打开」时自己刷新一次草稿索引。 */
  React.useEffect(() => {
    if (!embedded || !visible) return;
    void listDrafts().then(setDrafts);
  }, [embedded, visible]);

  /* 2026-12-18（站长：装完表盘回创作中心看不到这款）：草稿一落盘就重读索引。
     编辑器/安装页是压在上面的另一个页面，回来时既不一定重新挂载、也不一定有 focus 事件，
     只靠上面两条会让列表停在旧快照上。 */
  React.useEffect(() => subscribeDrafts(() => {
    void listDrafts().then(setDrafts);
  }), []);

  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    const hit = drafts.filter(d => !q || d.name.toLowerCase().includes(q));
    return hit.slice().sort((a, b) => {
      if (sort === 'name') return a.name.localeCompare(b.name, 'zh');
      return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
    });
  }, [drafts, query, sort]);

  const openGallery = useCallback(
    async (kind: 'editable' | 'official', modelId = activeModelId, retried = false, authed = false) => {
      /* FX-2711：官方模板 / 官方表盘必须先登录引力号；未登录连目录都不请求。
         FX-2791：登录成功后的回调用 authed=true 直接继续——不能再用登录前闭包里的旧 account.user
         判断，否则第一次输完密码后会被重新弹回登录框，要再输一次才真正进去。 */
      if (!account.user) {
        if (!authed) {
          pendingGalleryRef.current = kind;
          setLoginHint('请先登录引力号，再使用官方模板和官方表盘');
          setLoginOpen(true);
          return;
        }
      }
      const req = galleryReq.current + 1;
      galleryReq.current = req;
      /* 新一轮目录：丢掉上一轮的预览队列/半成品，避免旧请求继续占并发。 */
      previewQueue.current = [];
      previewBusy.current.clear();
      previewPending.current.clear();
      previewActive.current = 0;
      if (previewFlush.current) {
        clearTimeout(previewFlush.current);
        previewFlush.current = null;
      }
      setCatalog(kind);
      setGalleryOpen(true);
      setGalleryLoading(true);
      setGalleryError('');
      setGalleryItems([]);
      setGalleryShown(GALLERY_PAGE);
      try {
        const path = `/api/editor/official-faces?model=${encodeURIComponent(modelId)}&catalog=${encodeURIComponent(kind)}`;
        const res = await accountCall('GET', path, undefined, 30000).catch(() => null);
        if (req !== galleryReq.current) return;
        if (!res || res.status !== 200 || res.body?.ok !== true) {
          const code = String(res?.body?.code || '');
          const needAccount =
            res?.status === 401 || code === 'ACCOUNT_AUTH_REQUIRED' || Boolean(res?.body?.loginRequired);
          if (needAccount) {
            /* 站长 2026-12-12：提示「请登录引力号后使用」，并直接弹登录卡片。 */
            setGalleryOpen(false);
            pendingGalleryRef.current = kind;
            setLoginHint(String(res?.body?.message || '请登录引力号后使用'));
            setLoginOpen(true);
            return;
          }
          const corosish =
            /COROS_|SESSION/i.test(code) ||
            Boolean(res?.body?.needCorosLogin) ||
            /COROS|高驰|session/i.test(String(res?.body?.message || ''));
          if (corosish) {
            /* FX-2237s：官方目录固定用站点账号。用户自己的高驰会话失效与这里无关，
               不能再提示用户「去我的 → 高驰账号登录」。 */
            setGalleryError('官方目录的站点账号授权失效，暂时读不到；不需要登录你自己的高驰账号。请联系站长重新登录后台账号，或稍后再试。');
            return;
          }
          setGalleryError(String(res?.body?.message || (kind === 'official' ? '官方表盘没有读出来，请稍后再试。' : '官方模板没有读出来，请稍后再试。')));
          return;
        }
        const raw = Array.isArray(res.body.items) ? (res.body.items as Record<string, unknown>[]) : [];
        const mapped: GalleryItem[] = raw.map((it, i) => ({
          key: String(it.key || it.id || i),
          name: String(it.name || it.title || '未命名'),
          previewUrl: '',
          previewPath: String(it.previewUrl || it.preview || ''),
          firmwareType: it.firmwareType ? String(it.firmwareType) : '',
        }));
        /* 名单一到就整份铺出来（不再 slice，也不等预览）：
           之前先 setLoading(false) 再逐张取图，空列表会在中间闪一句「没有可用的…」。
           预览改成「滚到哪张取哪张」（onViewableItemsChanged），60 张变几百张也不炸。 */
        setGalleryItems(mapped);
        setGalleryShown(GALLERY_PAGE);
        setGalleryLoading(false);
      } finally {
        if (req === galleryReq.current) setGalleryLoading(false);
      }
    },
    [activeModelId, account.user],
  );
  /* FX-2791：登录成功 560ms 后才继续打开目录，必须走最新闭包（旧闭包 account.user 还是 null）。 */
  const openGalleryRef = useRef(openGallery);
  openGalleryRef.current = openGallery;

  /* 预览要带 Bearer：<Image> 不会带 token，滚到可见时才取。
     FX-2237f：**落成文件再给 Image**（不再把几百 KB 的 base64 塞进 state）；
     同时最多 4 张并发、80ms 合并一次 setState —— 滚几十张不会再堆内存/连续整表重绘。 */
  const previewBusy = useRef<Set<string>>(new Set());
  const previewQueue = useRef<GalleryItem[]>([]);
  const previewActive = useRef(0);
  const previewPending = useRef<Map<string, Partial<GalleryItem>>>(new Map());
  const previewFlush = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flushPreviews = useCallback(() => {
    if (previewFlush.current) return;
    previewFlush.current = setTimeout(() => {
      previewFlush.current = null;
      if (!previewPending.current.size) return;
      const patch = previewPending.current;
      previewPending.current = new Map();
      setGalleryItems(items =>
        items.map(it => {
          const next = patch.get(it.key);
          return next ? {...it, ...next} : it;
        }),
      );
    }, 80);
  }, []);

  const drainPreview = useCallback(() => {
    if (previewActive.current >= 4) return;
    const item = previewQueue.current.shift();
    if (!item) return;
    previewActive.current += 1;
    const req = galleryReq.current;
    void (async () => {
      try {
        const p = item.previewPath;
        const url = p && p.startsWith('/') ? await accountGetImageUri(withFit(p)) : p;
        if (req !== galleryReq.current) return;
        if (url) {
          previewPending.current.set(item.key, {previewUrl: url});
          flushPreviews();
        }
      } catch {
        if (req === galleryReq.current) {
          previewPending.current.set(item.key, {previewFailed: true});
          flushPreviews();
        }
      } finally {
        previewActive.current = Math.max(0, previewActive.current - 1);
        previewBusy.current.delete(item.key);
        drainPreview();
      }
    })();
  }, [flushPreviews]);

  const fetchPreview = useCallback(
    (item: GalleryItem) => {
      if (!item.previewPath || item.previewUrl || item.previewFailed) return;
      if (previewBusy.current.has(item.key)) return;
      previewBusy.current.add(item.key);
      previewQueue.current.push(item);
      drainPreview();
    },
    [drainPreview],
  );
  const fetchPreviewRef = useRef(fetchPreview);
  fetchPreviewRef.current = fetchPreview;
  /* FX-2709：封面空白根因 —— 官方目录 FlatList 放在全屏 Sheet 里时，onViewableItemsChanged
     在部分机型上首次铺开不回调，预览队列一张都没入队，所有卡片永远停在骨架。
     这里跟随当前已铺出的条目主动入队（仍受 4 并发 + 去重保护），不再单靠可见性回调。 */
  useEffect(() => {
    if (!galleryOpen || galleryLoading) return;
    for (const item of galleryItems.slice(0, Math.min(galleryShown, 30))) {
      fetchPreview(item);
    }
  }, [galleryOpen, galleryLoading, galleryItems, galleryShown, fetchPreview]);
  const viewabilityConfig = useRef({itemVisiblePercentThreshold: 10}).current;
  const onViewableItemsChanged = useRef(
    (info: {viewableItems: Array<{item: GalleryItem; isViewable?: boolean}>}) => {
      for (const v of info.viewableItems) {
        if (v.isViewable !== false) fetchPreviewRef.current(v.item);
      }
    },
  ).current;

  /** FX-2308：模板 / 官方表盘统一进简易编辑器第 1 步（不再先问完整/简易）。 */
  const openChoiceInSimpleEditor = useCallback((choice: EditorChoice) => {
    openingEditorRef.current = true;
    setOpeningEditor(true);
    setImportingStage('prepare');
    void (async () => {
      try {
      /* FX-2237u：真的进简易编辑器（Wizard）：把完整 design 转成 layers，
         同时把官方字模帧/背景图一起带过去。 */
      const converted = editorDesignFromPackage({}, choice.design, choice.targetId, choice.sourceFiles, {
        fonts: choice.fonts,
        aodBackgroundDataUrl: choice.aodBackgroundDataUrl,
      });
      /* FX-2709：M 屏设备官方表盘原本没有息屏（AOD 覆盖全是隐藏墓碑）。
         强制移植到 A 屏时必须真的有一份可编译的息屏文件：这里补一个默认息屏时间层 +
         纯黑底，后续编译会照常产出 AODconfig / AODbg；用户仍可在第 5–7 步手动调整。 */
      const convTarget = targetById(choice.targetId);
      if (convTarget?.mip && !(Array.isArray(converted.aod?.layers) && converted.aod.layers.length)) {
        converted.aod = {
          ...(converted.aod || {}),
          mode: 'custom',
          backgroundColor: '#000000',
          layers: [
            {
              id: 'aod-time-default',
              kind: 'time',
              name: '息屏时间',
              x: 0.5,
              y: 0.5,
              scale: 1,
              rotation: 0,
              opacity: 1,
              visible: true,
              fontSize: 64,
              color: '#FFFFFF',
              align: 'center',
              strokeWidth: 0,
              text: 'HH:mm',
            } as any,
          ],
        };
      }
      /* FX-2237ba：转出来的字模帧还是 data URI —— 落成本机文件，避免几十 MB 在 JS 堆里。 */
      const simple = await materializeDesignAssets(converted);
      simple.id = choice.id;
      simple.name = choice.name;
      if (choice.coverUri) simple.coverUri = choice.coverUri;
      /* 一个元素都还原不出来时，别把用户丢进一张空白简易稿：直接进完整编辑器并说明原因。 */
      if (!simple.layers?.length) {
        /* FX-2711：完整编辑器默认隐藏时，不再自动把普通用户丢进完整编辑器。 */
        if (!showFullEditor) {
          toast.show('这款表盘暂时无法用简易编辑器打开，请换一款试试。', 'err');
          setGalleryOpen(false);
          setModeOpen(false);
          setEditorChoice(null);
          setOpeningEditor(false);
          openingEditorRef.current = false;
          setImportingKey('');
          return;
        }
        toast.show('这款官方表盘的元素没法在简易编辑器里还原，已改用完整编辑器打开。', 'normal');
        setGalleryOpen(false);
        setModeOpen(false);
        setEditorChoice(null);
        afterClose(() => {
          leaveOverlay();
          nav.navigate('EditorPro', {
            designId: choice.id,
            targetId: choice.targetId,
            fromCreate: true,
          });
          setOpeningEditor(false);
          openingEditorRef.current = false;
          setImportingKey('');
        });
        return;
      }
      setPendingSimpleDesign(choice.id, simple);
      /* FX-2319（站长）：导入官方模板/官方表盘后草稿必须**当场落盘**（无论随后装不装、装没装成功）。
         以前这里 void saveDraft 不等写完就跳走，切屏/失败时容易只留下内存工程或来不及写入；
         现在先 await 落盘 + 刷新草稿索引再进编辑器，取消/安装/返回都还能在创作中心看到这份草稿。 */
      await saveDraft({
        id: choice.id,
        name: choice.name,
        targetId: choice.targetId,
        updatedAt: new Date().toISOString(),
        design: simple,
        editorMode: 'wizard',
        wizardStep: 'model',
      }).then(async () => {
        setDrafts(await listDrafts().catch(() => []));
      }).catch(e => {
        toast.show(e instanceof Error ? `草稿保存失败：${e.message}` : '草稿保存失败', 'err');
      });
      setGalleryOpen(false);
      setModeOpen(false);
      setEditorChoice(null);
      afterClose(() => {
        leaveOverlay();
        nav.navigate('Wizard', {designId: choice.id, fromCreate: true, startStep: 'model'});
        setOpeningEditor(false);
        openingEditorRef.current = false;
        setImportingKey('');
      });
      } catch (e) {
        setOpeningEditor(false);
        openingEditorRef.current = false;
        setImportingKey('');
        toast.show(e instanceof Error ? `打开编辑器失败：${e.message}` : '打开编辑器失败', 'err');
      }
    })();
  }, [afterClose, leaveOverlay, nav, showFullEditor, toast]);

  const runImportItem = useCallback(
    async (item: GalleryItem) => {
      if (!account.user) {
        pendingGalleryRef.current = catalog;
        setGalleryOpen(false);
        setLoginHint('请先登录引力号，再使用官方模板和官方表盘');
        setLoginOpen(true);
        return;
      }
      setImportingKey(item.key);
      setImportingStage('download');
      try {
        const model = activeModelId || 'pace-4';
        const res = await accountCall(
          'POST',
          '/api/editor/official-face-import',
          {key: item.key, name: item.name, model, catalog, firmwareType: item.firmwareType || ''},
          120000,
        );
        if (res.status !== 200 || res.body?.ok !== true) {
          throw new Error(String(res.body?.message || '这个起点没有打开成可编辑草稿。'));
        }
        const designRaw = res.body.design as Record<string, unknown> | undefined;
        if (!designRaw) throw new Error('返回里没有设计数据。');
        const targetId = activeModelId;
        const size = targetById(targetId)?.width || 390;
        const meta = (res.body.meta ?? {}) as Record<string, any>;
        /* 2026-12-15：旧云端解析结果的 langFonts/aodFont/slotFonts 没带 sourceDir，
           用同一次响应里的 fonts 表（id → sourceDir）补齐，App 编译才拿得到每个语言/槽位字模帧。 */
        const design = (() => {
          const raw = designRaw as Record<string, any>;
          const dirs = new Map<string, string>(
            (Array.isArray(res.body.fonts) ? res.body.fonts : [])
              .map((f: any) => [String(f?.id || ''), String(f?.sourceDir || '')] as [string, string])
              .filter(([id, dir]) => Boolean(id && dir)),
          );
          if (!dirs.size) return raw;
          const out = JSON.parse(JSON.stringify(raw)) as Record<string, any>;
          const fill = (entry: any) => {
            if (!entry || typeof entry !== 'object') return;
            const dir = dirs.get(String(entry.id || ''));
            if (dir && !entry.sourceDir) entry.sourceDir = dir;
          };
          const visit = (c: any) => {
            const st = c?.style;
            if (!st || typeof st !== 'object') return;
            fill(st.officialFont);
            fill(st.aodFont);
            if (st.slotFonts && typeof st.slotFonts === 'object') Object.values(st.slotFonts).forEach(fill);
            if (st.langFonts && typeof st.langFonts === 'object') {
              for (const byLang of Object.values(st.langFonts)) {
                if (!byLang || typeof byLang !== 'object') continue;
                if ((byLang as any).id) fill(byLang);
                else Object.values(byLang as Record<string, any>).forEach(fill);
              }
            }
          };
          (out.components || []).forEach(visit);
          (out.modeOverrides?.aod?.components || []).forEach(visit);
          /* 旧云端解析结果没给「AODconfig 未提到的组件」补隐藏覆盖；这里按同一口径补齐，
             否则旧数据导入后息屏会把亮屏所有组件都画出来。 */
          if (Array.isArray(out.modeOverrides?.aod?.components) && Array.isArray(out.components)) {
            const covered = new Set(out.modeOverrides.aod.components.map((c: any) => c?.id).filter(Boolean));
            for (const comp of out.components) {
              if (!comp?.id || covered.has(comp.id)) continue;
              covered.add(comp.id);
              out.modeOverrides.aod.components.push({id: comp.id, visible: false, opacity: 0, box: {...(comp.box || {})}});
            }
          }
          return out;
        })();
        const dir = String(design.importMeta?.sourceDir || meta.sourceDir || `watchface_${size}x${size}`);
        const background = res.body.background as {dataUrl?: string} | null | undefined;
        /* FX-2182：官方成品包有时只恢复得出占位坐标（多个组件都是 0,0 / 800×800），
           照原样打开会全部叠在一起、和封面完全不同。这种情况下按封面图作为底图打开，
           用户可以继续往上加元素，但不再假装「还原出了原布局」。 */
        const components = Array.isArray(design.components) ? design.components : [];
        const timeComponents = components.filter((c: Record<string, any>) => c?.type === 'time');
        const timeBoxKey = (c: Record<string, any>) => {
          const b = c?.box || {};
          return `${Number(b.x) || 0},${Number(b.y) || 0},${Number(b.w) || 0},${Number(b.h) || 0}`;
        };
        /* 真正能判定「布局没恢复」的：多个时间层共用同一个占位盒（0,0,800,250 这类）。
           单独一个全屏 battery/背景图是正常设计，不能据此压平。 */
        const timeBoxes = new Set(timeComponents.map(timeBoxKey));
        const timeBroken = timeComponents.length >= 2
          && timeBoxes.size === 1
          && timeComponents.every((c: Record<string, any>) => {
            const b = c?.box || {};
            return Number(b.x) === 0 && Number(b.y) === 0 && (Number(b.w) >= 700 || Number(b.h) >= 700);
          });
        const placeholderCount = components.filter((c: Record<string, any>) => {
          const b = c?.box || {};
          return Number(b.x) === 0 && Number(b.y) === 0 && (Number(b.w) >= 700 || Number(b.h) >= 700);
        }).length;
        const layoutBroken = timeBroken || placeholderCount >= 4;
        /* FX-2237g：封面 = 官方预览（没有就现取）。它同时是「布局没恢复」时的底图来源。 */
        const coverFile = item.previewUrl
          || (item.previewPath ? await accountGetImageUri(withFit(item.previewPath)).catch(() => '') : '');
        const coverData = await imageDataUrl(coverFile).catch(() => '');
        const flattened = layoutBroken && Boolean(coverData || coverFile);
        const baseDesign = flattened
          ? {
              ...design,
              components: [],
              background: {...(design.background ?? {}), color: '#000000', opacity: 1, dataUri: coverData || coverFile},
            }
          : design;
        const withBackground = flattened
          ? {...baseDesign, targetId}
          : background?.dataUrl
            ? {...baseDesign, targetId, background: {...(baseDesign.background ?? {}), dataUri: background.dataUrl}}
            : {...baseDesign, targetId};
        /* FX-2237v：官方包的 AOD 背景是 `modeOverrides.aod.background.imageId = aod_bg_import`。
           以前只把亮屏背景写进 design，AOD 背景字节没进工程 ⇒ 发布时校验报「缺图片素材：aod_bg_import」。
           这里把服务端回读的 AOD 背景转成 `assets/images/aod_bg_import.png`；
           没有字节时把引用清空（宁可不显示 AOD 背景，也不让整单编译失败）。 */
        const aodBackground = res.body.aodBackground as {dataUrl?: string} | null | undefined;
        const aodBgDataUrl = typeof aodBackground?.dataUrl === 'string' ? aodBackground.dataUrl : '';
        const withAod = (() => {
          const raw = withBackground as Record<string, any>;
          const aodBg = raw?.modeOverrides?.aod?.background;
          if (aodBgDataUrl || !aodBg || !aodBg.imageId) return withBackground;
          return {
            ...raw,
            modeOverrides: {
              ...(raw.modeOverrides ?? {}),
              aod: {
                ...(raw.modeOverrides?.aod ?? {}),
                background: {...aodBg, imageId: null},
              },
            },
          };
        })();
        /* 草稿瀑布流用的真实封面；没有 cover 的旧稿才退回 ProCanvas/背景图。 */
        const entries = entriesFromSourceFiles(res.body.sourceFiles as any[], dir);
        const srcCfgForBase = (design.importMeta as Record<string, any> | undefined)?.sourceConfig || {};
        const encText = new TextEncoder();
        if (srcCfgForBase.text) entries.push({path: `${dir}/config.txt`, data: encText.encode(String(srcCfgForBase.text))});
        if (srcCfgForBase.aodText) entries.push({path: `${dir}/AODconfig.txt`, data: encText.encode(String(srcCfgForBase.aodText))});
        if (aodBgDataUrl) {
          const bgBytes = dataUrlBytes(aodBgDataUrl);
          entries.push({path: 'assets/images/aod_bg_import.png', data: bgBytes});
          entries.push({path: `${dir}/AODbg.png`, data: bgBytes});
          /* 源 AODconfig 的 background_icon 指向 recovered/group-NN/00.png，不在 sourceFiles 里；
             不补进去「原件直出」自检会判缺图而退回重建配置。 */
          const aodBgRef = /\[background_icon\]\s*=\s*([^\r\n]+)/.exec(String(srcCfgForBase.aodText || ''));
          const aodBgRel = aodBgRef ? String(aodBgRef[1]).trim().replace(/\\/g, '/').replace(/^\/+/, '') : '';
          if (aodBgRel && !aodBgRel.startsWith('AODbg.png')) entries.push({path: `${dir}/${aodBgRel}`, data: bgBytes});
        }
        const id = `pro-${Date.now().toString(36)}`;
        const savedCover = coverFile ? await persistCover(coverFile, id) : '';
        /* 2026-12-15（站长：官方表盘导入字体/字模不一样）：像网页/ Link 一样，导入且未编辑时
           默认「原件直出」—— 编译直接沿用源包 config/AODconfig/字模/素材；第一次真正的编辑会清掉此标记。 */
        const rawMeta = (withAod as Record<string, any>)?.importMeta;
        const withVerbatim = rawMeta?.sourceConfig?.text
          ? {...withAod, importMeta: {...rawMeta, verbatimConfig: true}}
          : withAod;
        const withCover = savedCover ? {...withVerbatim, coverUri: savedCover} : withVerbatim;
        const name = item.name || '官方表盘';
        /* 服务端下载 + 解析已完成；下面是把大图落成本机文件。阶段文本给用户真实反馈。 */
        setImportingStage('prepare');
        /* FX-2237ba：背景 / 字模帧 / 槽图标这些大图先落成本机文件，
           设计里只留 file:// 路径 —— 否则几十 MB base64 在 JS 堆里，进编辑器就 OOM 闪退。 */
        const lightDesign = await materializeDesignAssets(withCover as Record<string, any>);
        const project = createProject({entries, design: lightDesign as any, name});
        /* 2026-12-15（站长）：官方表盘/官方模板下载后先落一份创作中心草稿（即使还没选编辑器/随后取消也在）；
           后面选简易/完整编辑器会用同一 id 覆盖成对应形态。 */
        await saveDraft({
          id,
          name,
          targetId,
          updatedAt: new Date().toISOString(),
          design: lightDesign as any,
          editorMode: 'advanced',
        }).catch(e => {
          /* FX-2661：落盘失败不再静默吞掉（之前创作中心看不到稿也没有任何提示）。 */
          toast.show(e instanceof Error ? `草稿保存失败：${e.message}` : '草稿保存失败', 'err');
        });
        setDrafts(await listDrafts().catch(() => []));
        /* FX-2237p：先把工程交给编辑器内存，落盘失败也不能退回默认预设。
           落盘放后台，别让进入画布等 AsyncStorage。 */
        setPendingProProject(id, project);
        void saveProProject(id, project).catch(() => {});
        if (flattened) {
          toast.show('这款官方表盘的位置信息无法完整还原，已按封面作为底图打开；可以继续添加元素。', 'normal');
        }
        const choice: EditorChoice = {
          id,
          targetId,
          name,
          design: lightDesign,
          sourceFiles: Array.isArray(res.body.sourceFiles) ? res.body.sourceFiles as any[] : [],
          fonts: Array.isArray(res.body.fonts) ? res.body.fonts as any[] : [],
          aodBackgroundDataUrl: aodBgDataUrl,
          coverUri: savedCover || undefined,
        };
        /* FX-2678：抽屉保持打开 + 卡片显示「正在解析…」，转换/落盘/进编辑器期间不露出创作中心。 */
        openingEditorRef.current = true;
        setOpeningEditor(true);
        afterClose(() => openChoiceInSimpleEditor(choice));
      } catch (e) {
        setOpeningEditor(false);
        openingEditorRef.current = false;
        setImportingKey('');
        toast.show(e instanceof Error ? e.message : '导入失败', 'err');
      } finally {
        /* 正在打开编辑器时保留卡片遮罩，等导航后再清（避免中间闪回创作中心被误点）。 */
        if (!openingEditorRef.current) setImportingKey('');
      }
    },
    [activeModelId, account.user, catalog, nav, targetLabel, toast, openChoiceInSimpleEditor],
  );

  /* FX-2709：选了 M 屏（MIP）机型下载官方表盘时，先说明这是强制移植：
     原表盘没有息屏，A 屏用户需要手动加/调整息屏，可能有 bug，并给「请联系我」。 */
  const importItem = useCallback(
    (item: GalleryItem) => {
      if (targetById(activeModelId)?.mip) {
        setMipWarnFor(item);
        return;
      }
      void runImportItem(item);
    },
    [activeModelId, runImportItem],
  );
  const contactMe = useCallback(() => {
    void openFollowTarget('douyin', DEFAULT_FOLLOW_CONFIG).then(result => {
      if (!result.ok) toast.show(result.hint || '未能打开抖音', 'normal');
    });
  }, [toast]);

  const chooseFullEditor = useCallback(() => {
    const choice = editorChoice;
    if (!choice) return;
    setEditorChoice(null);
    void (async () => {
      /* FX-2669 铁律：打开过的草稿必须先在磁盘上有一份 —— 先 await 落盘再进编辑器，
         不再 fire-and-forget 留给内存工程。 */
      try {
        await saveDraft({
          id: choice.id,
          name: choice.name,
          targetId: choice.targetId,
          updatedAt: new Date().toISOString(),
          design: choice.design as any,
          editorMode: 'advanced',
        });
        setDrafts(await listDrafts().catch(() => []));
      } catch (e) {
        toast.show(e instanceof Error ? `草稿保存失败：${e.message}` : '草稿保存失败', 'err');
      }
      afterClose(() => {
        leaveOverlay();
        nav.navigate('EditorPro', {
          designId: choice.id,
          targetId: choice.targetId,
          fromCreate: true,
        });
      });
    })();
  }, [afterClose, editorChoice, leaveOverlay, nav, toast]);

  const chooseSimpleEditor = useCallback(() => {
    const choice = editorChoice;
    if (!choice) return;
    setEditorChoice(null);
    openChoiceInSimpleEditor(choice);
  }, [editorChoice, openChoiceInSimpleEditor]);

  /* FX-2711：外部链接只接受高驰 COROS 官方表盘分享页（faq.coros.com/share/watchface?type=2…），
     把链接交给服务端 import-share 下载并解析成设计稿；不再支持本站作品 key / 市场作品链接。 */
  const commitImportLink = useCallback(async () => {
    const raw = importText.trim();
    if (!raw) return;
    const cleaned = raw.replaceAll('\\&', '&');
    const markdownUrl = /^\[[^\]]*\]\((https:\/\/[^\s)]+)\)$/.exec(cleaned)?.[1];
    const candidate = markdownUrl ?? cleaned;
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(candidate);
    } catch {
      toast.show('只支持粘贴高驰 COROS 官方表盘分享链接', 'err');
      return;
    }
    const validCorosLink =
      parsedUrl.protocol === 'https:' &&
      parsedUrl.hostname === 'faq.coros.com' &&
      parsedUrl.pathname.replace(/\/$/, '') === '/share/watchface' &&
      parsedUrl.searchParams.get('type') === '2';
    if (!validCorosLink) {
      toast.show('只支持粘贴高驰 COROS 官方表盘分享链接', 'err');
      return;
    }
    if (!account.user) {
      setImportLinkOpen(false);
      setLoginHint('登录后才能从外部链接导入表盘');
      setLoginOpen(true);
      return;
    }
    setImportLinkOpen(false);
    setImportText('');
    setImportBusy(true);
    try {
      const res = await accountCall('POST', '/api/editor/import-share', {shareUrl: parsedUrl.toString()}, 120000);
      if (res.status !== 200 || res.body?.ok !== true) {
        throw new Error(String(res.body?.message || res.body?.code || '这份分享链接没读出来。'));
      }
      const body = res.body as any;
      const designRaw = body?.design as Record<string, any> | undefined;
      if (!designRaw) throw new Error('返回里没有设计数据。');
      const targetId = bleSession.connected?.target?.id || activeModelId || 'pace-4';
      const bgDataUrl = typeof body?.background?.dataUrl === 'string' ? body.background.dataUrl : '';
      const design = bgDataUrl
        ? {...designRaw, targetId, background: {...(designRaw.background ?? {}), dataUri: bgDataUrl}}
        : {...designRaw, targetId};
      const aodBackgroundDataUrl =
        typeof body?.aodBackground?.dataUrl === 'string' ? body.aodBackground.dataUrl : '';
      const choice: EditorChoice = {
        id: `coros-${Date.now().toString(36)}`,
        targetId,
        name: String(body?.name || designRaw.name || '导入的表盘'),
        design,
        sourceFiles: Array.isArray(body?.sourceFiles) ? (body.sourceFiles as any[]) : [],
        fonts: Array.isArray(body?.fonts) ? (body.fonts as any[]) : [],
        aodBackgroundDataUrl: aodBackgroundDataUrl || undefined,
      };
      openingEditorRef.current = true;
      setOpeningEditor(true);
      setImportingStage('prepare');
      afterClose(() => openChoiceInSimpleEditor(choice));
    } catch (e) {
      openingEditorRef.current = false;
      setOpeningEditor(false);
      toast.show(e instanceof Error ? `导入失败：${e.message}` : '导入失败', 'err');
    } finally {
      setImportBusy(false);
    }
  }, [account.user, activeModelId, afterClose, openChoiceInSimpleEditor, toast]);

  /* FX-2175：ZIP 在创作中心里导入，这里直接解析，
     完整设计 → 完整编辑器，简易设计 → 简易编辑器；不再经过第三个编辑器。
     2026-12-15（站长）：文案写“ZIP 文件 / 地址”，实际只有地址输入 —— 补本机文件选择。 */
  const openImportedZipBytes = useCallback(async (bytes: Uint8Array) => {
    const parsed = await parseDesignPackage(bytes);
    if (parsed.kind === 'bin') throw new Error('这是表盘 BIN，不能作为设计源包导入');
    if (parsed.kind === 'archive') throw new Error('这是官方表盘原包（info.json + watchface_*），请用「官方表盘」入口导入');
    if (!parsed.editable || (parsed.kind !== 'design' && parsed.kind !== 'layers')) {
      throw new Error(`不支持的源包类型：${parsed.kind || 'unknown'}`);
    }
    const design = parsed.design as Record<string, any>;
    const sourceEntries = (parsed.entries || []).map(entry => ({
      path: entry.path || entry.name,
      data: entry.data,
      method: entry.method,
      crc32: (entry as any).crc32,
    }));
    /* 2026-12-14：外部 ZIP 是别人的表盘 —— 只允许安装自用，发布权属必须判成 import。 */
    design.origin = 'import';
    design.importMeta = {...(design.importMeta as Record<string, unknown> | undefined), source: 'external-zip'};
    const name = String(parsed.manifest?.name || (design as any).name || '导入的表盘');
    const isFull = isFullDesign(design);
    const id = `${isFull ? 'pro' : parsed.kind === 'layers' ? 'layers' : 'simple'}-${Date.now().toString(36)}`;
    const targetId = activeModelId || 'pace-4';
    /* 先验证再原子保存共用源包快照（两编辑器读同一份条目）；失败显错，旧草稿不动。 */
    await saveSourceSnapshot(id, {
      kind: parsed.kind,
      manifest: parsed.manifest,
      design,
      entries: sourceEntries,
    }, {origin: 'import'});
    if (isFull) {
      await saveProProject(id, createProject({
        entries: sourceEntries,
        design,
        manifest: parsed.manifest,
        name,
      }));
      await saveDraft({
        id,
        name,
        targetId,
        origin: 'import',
        updatedAt: new Date().toISOString(),
        design: design as any,
        editorMode: 'advanced',
      });
      leaveOverlay();
      nav.navigate('EditorPro', {designId: id});
      return;
    }
    const imported = parsed.kind === 'layers'
      ? legacyLayersToEditorDesign(design, {id, name, targetId, origin: 'import'})
      : editorDesignFromPackage(parsed.manifest, design, targetId, sourceEntries);
    if (!imported.layers?.length) throw new Error('包里没有可识别的元素');
    imported.id = id;
    imported.name = name;
    imported.origin = 'import';
    await saveDraft({
      id,
      name,
      targetId: imported.targetId,
      origin: 'import',
      updatedAt: new Date().toISOString(),
      design: imported,
      editorMode: 'wizard',
      wizardStep: 'model',
    });
    leaveOverlay();
    nav.navigate('Wizard', {designId: id});
  }, [activeModelId, nav]);

  const commitImportZip = useCallback(async () => {
    const url = importZipUrl.trim();
    if (!url) return;
    setImportZipOpen(false);
    setImportZipUrl('');
    setImportBusy(true);
    try {
      const out = await downloadBytesWithProgress(url, {label: '正在下载表盘…'});
      if (!out.ok || !out.bytes) throw new Error(out.error || `HTTP ${out.status}`);
      await openImportedZipBytes(out.bytes);
    } catch (e) {
      toast.show(e instanceof Error ? `导入失败：${e.message}` : '导入失败', 'err');
    } finally {
      setImportBusy(false);
    }
  }, [importZipUrl, openImportedZipBytes, toast]);

  const importZipFileNow = useCallback(async () => {
    setImportZipOpen(false);
    setImportBusy(true);
    try {
      const [picked] = await pick({
        type: ['application/zip', 'application/x-zip-compressed', 'application/octet-stream', '*/*'],
        mode: 'import',
      });
      if (!picked) return;
      const copies = await keepLocalCopy({
        files: [{uri: picked.uri, fileName: picked.name || 'design.zip'}],
        destination: 'cachesDirectory',
      });
      const copy = copies[0];
      if (!copy || copy.status !== 'success') throw new Error('读取文件失败');
      const base64 = await RNFS.readFile(copy.localUri.replace(/^file:\/\//, ''), 'base64');
      const bytes = decodeBase64(base64);
      if (!bytes.length) throw new Error('ZIP 文件为空');
      if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new Error('不是 ZIP 文件');
      await openImportedZipBytes(bytes);
    } catch (e) {
      if (isErrorWithCode(e) && e.code === errorCodes.OPERATION_CANCELED) return;
      toast.show(e instanceof Error ? `导入失败：${e.message}` : '导入失败', 'err');
    } finally {
      setImportBusy(false);
    }
  }, [openImportedZipBytes, toast]);

  const importBundleNow = useCallback(async () => {
    setImportPickOpen(false);
    setImportBusy(true);
    try {
      const [picked] = await pick({type: ['application/json', 'application/octet-stream', '*/*'], mode: 'import'});
      if (!picked) return;
      const copies = await keepLocalCopy({
        files: [{uri: picked.uri, fileName: picked.name || 'draft.corosface'}],
        destination: 'cachesDirectory',
      });
      const copy = copies[0];
      if (!copy || copy.status !== 'success') throw new Error('读取文件失败');
      const text = await RNFS.readFile(copy.localUri.replace(/^file:\/\//, ''), 'utf8');
      const bundle = JSON.parse(text) as {format?: string; drafts?: {list?: Record<string, unknown>[]}};
      if (bundle.format !== 'coros-editor-storage' || !Array.isArray(bundle.drafts?.list)) {
        throw new Error('不是表盘编辑器的备份文件');
      }
      let firstId = '';
      let firstDesign: EditorDesign | null = null;
      let added = 0;
      const list = bundle.drafts?.list ?? [];
      for (const row of list) {
        if (!row || typeof row.id !== 'string' || !row.design) continue;
        const design = row.design as EditorDesign;
        if (!Array.isArray(design.layers) || !design.layers.length) continue;
        /* 2026-12-14：外部草稿包按"来源不明"处理 —— 可安装自用，不能投稿。 */
        if (!design.origin) design.origin = 'import';
        await saveDraft({
          id: String(row.id),
          name: String(row.name || '导入的草稿'),
          targetId: String(row.targetId || 'pace-4'),
          updatedAt: new Date().toISOString(),
          design,
          editorMode: row.editorMode === 'advanced' ? 'advanced' : row.editorMode === 'wizard' ? 'wizard' : 'simple',
          wizardStep: typeof row.wizardStep === 'string' ? row.wizardStep : undefined,
        });
        if (!firstId) {
          firstId = String(row.id);
          firstDesign = design;
        }
        added += 1;
      }
      if (!added) throw new Error('这份备份里没有可导入的草稿');
      toast.show(`已导入 ${added} 份草稿`, 'ok');
      leaveOverlay();
      openDraftInEditor(nav, firstId, firstDesign);
    } catch (e) {
      if (isErrorWithCode(e) && e.code === errorCodes.OPERATION_CANCELED) return;
      toast.show(e instanceof Error ? `导入失败：${e.message}` : '导入失败', 'err');
    } finally {
      setImportBusy(false);
    }
  }, [nav, toast]);

  const cardWidth = (width - space.screenPadding * 2 - space.m) / 2;
  const previewSize = Math.max(96, Math.round(cardWidth - space.m * 2));

  /* 2026-12-14：删除必须二次确认（网页端有确认），批量删除也一样。 */
  const confirmDelete = (ids: string[], label: string) => {
    if (!ids.length) return;
    Alert.alert('删除草稿', `确定删除${label}？删除后无法恢复（只影响本机草稿）。`, [
      {text: '取消', style: 'cancel'},
      {
        text: '删除',
        style: 'destructive',
        onPress: async () => {
          for (const id of ids) await deleteDraft(id);
          setDrafts(await listDrafts());
          setSelected([]);
          setSelectMode(false);
          setMenuFor(null);
          toast.show(`已删除 ${ids.length} 份草稿`, 'ok');
        },
      },
    ]);
  };

  const openMenu = (d: DraftMeta) => {
    setMenuFor(d);
  };

  const openUploadSheet = async (draft: Draft) => {
    let workKey = '';
    try {
      workKey = await publishedWorkForDraft(draft.id);
    } catch {
      /* 没查到关联就按首次投稿处理 */
    }
    setUploadName('');
    setUploadDesc('');
    setUploadError('');
    setUploadStage('');
    setUploading(false);
    uploadingRef.current = false;
    setUploadFor({draft, workKey});
  };

  /** 点「上传到市场」：先按 PublishRights 判权属，再要求登录，最后打开上传表单。 */
  const beginDraftUpload = async (meta: DraftMeta) => {
    if (blockMarketUpload()) return;
    try {
      const draft = await getDraft(meta.id);
      if (!draft?.design) {
        toast.show('这份草稿已经不在本机，请刷新后重试', 'err');
        return;
      }
      const rightsError = draftPublishRightsError(draft.design);
      if (rightsError) {
        toast.show(rightsError, 'err');
        return;
      }
      if (!account.user) {
        pendingUploadRef.current = draft;
        setLoginHint('请先登录引力号，再上传到市场');
        setLoginOpen(true);
        return;
      }
      await openUploadSheet(draft);
    } catch (error) {
      toast.show(String((error as Error)?.message || '读取草稿失败'), 'err');
    }
  };

  /** 点「导出草稿 / 导出预览图」：实时编译或渲染草稿，再存到手机（不发布、不上传）。 */
  const beginDraftExport = async (meta: DraftMeta, kind: 'zip' | 'preview') => {
    if (exportingRef.current) return;
    exportingRef.current = true;
    setExportingKind(kind);
    setExportStage(kind === 'zip' ? '正在编译手表 ZIP…' : '正在生成亮屏/息屏预览图…');
    try {
      const stamp = exportStamp();
      if (kind === 'zip') {
        const out = await exportDraftArchive(meta.id, label => {
          if (label) setExportStage(label);
        });
        const base = exportFileBase(out.draft.name, meta.name || '表盘');
        /* 先收起草稿菜单，避免 RN Modal 还开着时叠系统「保存到」界面（安卓会吞返回/卡住）。 */
        setMenuFor(null);
        await new Promise<void>(resolve => setTimeout(resolve, 320));
        let saved;
        try {
          saved = await saveZipWithPicker(out.archiveZip, `${base}-${stamp}.zip`);
        } catch (pickError) {
          if (isErrorWithCode(pickError) && pickError.code === errorCodes.OPERATION_CANCELED) return;
          throw pickError;
        }
        toast.show(`已导出草稿到${saved.location || '所选位置'}`, 'ok');
      } else {
        const out = await renderDraftPreviewPair(meta.id, label => {
          if (label) setExportStage(label);
        });
        const base = exportFileBase(out.draft.name, meta.name || '表盘');
        const bright = await savePngToPhone(out.brightPng, `${base}-亮屏-${stamp}.png`);
        if (out.hasAod && out.aodPreviewPng?.length) {
          try {
            await savePngToPhone(out.aodPreviewPng, `${base}-息屏-${stamp}.png`);
          } catch (error) {
            throw new Error(
              `亮屏图已保存到${bright.location || '手机'}；息屏图保存失败：${String((error as Error)?.message || '请重试')}`,
            );
          }
        }
        setMenuFor(null);
        toast.show(
          out.hasAod
            ? `已保存亮屏、息屏预览图到${bright.location || '手机'}`
            : `已保存亮屏预览图到${bright.location || '手机'}（当前机型没有息屏显示）`,
          'ok',
        );
      }
    } catch (error) {
      toast.show(`导出失败：${String((error as Error)?.message || '请稍后再试')}`, 'err');
    } finally {
      exportingRef.current = false;
      setExportingKind('');
      setExportStage('');
    }
  };

  const submitDraftUpload = async () => {
    if (blockMarketUpload()) return;
    const job = uploadFor;
    if (!job || uploadingRef.current) return;
    const name = uploadName.trim();
    if (!name) {
      setUploadError('请先填写表盘名。');
      return;
    }
    if (!account.user) {
      setUploadError('请先登录引力号，再上传到市场。');
      return;
    }
    const authorName = String(account.user.displayName || account.user.handle || '').trim();
    const description = uploadDesc.trim();
    uploadingRef.current = true;
    setUploading(true);
    setUploadError('');
    setUploadStage('正在准备草稿…');
    let prepared: Awaited<ReturnType<typeof prepareDraftForPublish>>;
    try {
      prepared = await prepareDraftForPublish(job.draft.id, label => {
        if (label) setUploadStage(label);
      });
    } catch (error) {
      uploadingRef.current = false;
      setUploading(false);
      setUploadStage('');
      setUploadError(`编译失败：${String((error as Error)?.message || '请打开草稿检查后再试')}`);
      return;
    }
    setUploadStage('正在上传到市场…');
    try {
      const out = await publishPreparedDraft(prepared, {name, authorName, description});
      uploadingRef.current = false;
      setUploading(false);
      setUploadStage('');
      setUploadFor(null);
      afterClose(() => {
        setUploadedFor({
          name,
          updated: out.updated === true,
          message: out.message || (out.updated ? '已更新投稿，重新进入审核。' : '已提交审核，通过后会出现在市场。'),
        });
      });
    } catch (error) {
      const err = error as Error & {status?: number};
      const message = String(err?.message || '上传失败，请稍后再试');
      const status = Number(err?.status) || 0;
      let nextMessage = message;
      if (status === 0 || status >= 500) {
        try {
          await enqueuePublishFailure({
            draftId: job.draft.id,
            editorMode: job.draft.editorMode === 'advanced' || isFullDesign(job.draft.design) ? 'advanced' : 'wizard',
            name,
            author: authorName,
            description,
            targetId: prepared.targetId,
            ...(prepared.workKey ? {workKey: prepared.workKey} : null),
          }, message);
          nextMessage = `${message}；已加入待上传，联网后可在离线中心重试。`;
        } catch {
          /* 入队失败只展示原始错误 */
        }
      }
      uploadingRef.current = false;
      setUploading(false);
      setUploadStage('');
      setUploadError(nextMessage);
    }
  };

  const viewMySubmissions = () => {
    setUploadedFor(null);
    afterClose(() => {
      leaveOverlay();
      nav.navigate('Submissions');
    });
  };

  const startRename = (d: DraftMeta) => {
    pendingRenameRef.current = d;
    setMenuFor(null);
  };

  const commitRename = async () => {
    if (!renameFor) return;
    const name = renameText.trim();
    if (!name) {
      toast.show('名字不能为空', 'err');
      return;
    }
    try {
      await renameDraft(renameFor.id, name);
      setDrafts(await listDrafts());
      setRenameFor(null);
      toast.show('已重命名', 'ok');
    } catch (error) {
      toast.show(String((error as Error)?.message || '重命名失败，请重试'), 'err');
    }
  };

  const openDraft = useCallback((d: DraftMeta) => {
    /* 默认一律进简易编辑器；只有开发者在设置里开启完整编辑器后才允许直达完整编辑器。 */
    const advanced = d.editorMode === 'advanced' && showFullEditor;
    leaveOverlay();
    mark(`nav:${advanced ? 'EditorPro' : 'Wizard'}:${d.id}`);
    nav.navigate(advanced ? 'EditorPro' : 'Wizard', {designId: d.id, fromCreate: true});
  }, [leaveOverlay, nav, showFullEditor]);
  const toggleSelectDraft = useCallback((id: string) => {
    setSelected(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  }, []);
  const longPressDraft = useCallback((id: string) => {
    setSelectMode(true);
    setSelected(prev => (prev.includes(id) ? prev : [...prev, id]));
  }, []);
  const openDraftMenu = useCallback((d: DraftMeta) => {
    setMenuFor(d);
  }, []);
  const renderDraft = useCallback(({item}: {item: DraftMeta}) => (
    <DraftCard
      draft={item}
      cardWidth={cardWidth}
      previewSize={previewSize}
      selectMode={selectMode}
      selected={selected.includes(item.id)}
      onOpen={openDraft}
      onToggleSelect={toggleSelectDraft}
      onLongPress={longPressDraft}
      openMenu={openDraftMenu}
    />
  ), [cardWidth, previewSize, selectMode, selected, openDraft, toggleSelectDraft, longPressDraft, openDraftMenu]);

  /* FX-2711：点「开始创作」默认直接进简易编辑器（Wizard），不再先弹编辑器选择；
     只有开发者在设置 → 开发者模式里手动打开「显示完整编辑器」后，才弹出含完整编辑器的选择。 */
  const startCreate = useCallback(() => {
    if (showFullEditor) {
      setModeOpen(true);
      return;
    }
    leaveOverlay();
    mark('nav:Wizard:new');
    /* FX-2667：新建空白简易稿也带上当前选的机型（发布默认机型跟表盘自己的目标走）。 */
    nav.navigate('Wizard', {fromCreate: true, targetId: bleSession.connected?.target?.id || activeModelId});
  }, [showFullEditor, leaveOverlay, nav, activeModelId]);

  const headH = 58;
  /* FX-SECURITY-P1（9.5）：上传到市场改为独立全屏页面，硬件返回键与顶栏返回一致。 */
  useEffect(() => {
    if (!uploadFor) return undefined;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (uploadingRef.current) return true;
      setUploadFor(null);
      return true;
    });
    return () => sub.remove();
  }, [uploadFor]);

  if (uploadFor) {
    const draft = uploadFor.draft;
    const cover = String((draft as any).coverUri || draft.design?.coverUri || '');
    return (
      <View style={[styles.uploadScreen, {paddingTop: insets.top}]}>
        <PageHeader
          title="上传到市场"
          onBack={() => {
            if (!uploadingRef.current) setUploadFor(null);
          }}
        />
        <ScrollView
          contentContainerStyle={[styles.uploadPageBody, {paddingBottom: Math.max(insets.bottom, 16) + 24}]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}>
          {/* 顶部圆形预览与创作中心草稿卡片同一份封面；不再堆叠大段说明文字。 */}
          <View style={styles.uploadHero}>
            {cover ? (
              <Image source={{uri: cover}} style={styles.uploadHeroImg} resizeMode="cover" fadeDuration={0} />
            ) : (
              <View style={[styles.uploadHeroImg, styles.uploadPreviewEmpty]}>
                <Icon name="dial" size={42} color="muted2" />
              </View>
            )}
            <Text variant="secondary" weight="700" numberOfLines={1} style={styles.uploadHeroName}>
              {draft.name || '未命名草稿'}
            </Text>
            {uploadFor.workKey ? (
              <Text variant="label" color="muted2">将更新已发布投稿并重新审核</Text>
            ) : null}
          </View>

          <View style={styles.uploadFieldCard}>
            <Text variant="label" weight="600" color="muted" style={styles.uploadFieldLabel}>
              表盘名
            </Text>
            <TextInput
              value={uploadName}
              onChangeText={setUploadName}
              placeholder="给表盘起个名字"
              placeholderTextColor={colors.muted2}
              style={styles.uploadInput}
              maxLength={60}
              editable={!uploading}
            />
            <Text variant="label" weight="600" color="muted" style={styles.uploadFieldLabel}>
              简介（选填）
            </Text>
            <TextInput
              value={uploadDesc}
              onChangeText={setUploadDesc}
              placeholder="选填"
              placeholderTextColor={colors.muted2}
              style={[styles.uploadInput, styles.uploadDescInput]}
              maxLength={500}
              multiline
              editable={!uploading}
            />
          </View>

          {uploadError ? (
            <View style={styles.uploadErrorBox}>
              <Text variant="caption" color="err">
                {uploadError}
              </Text>
            </View>
          ) : null}

          <Button
            label={uploading ? uploadStage || '正在上传到市场…' : '提交审核'}
            full
            disabled={uploading}
            onPress={() => void submitDraftUpload()}
            style={styles.uploadSubmit}
          />
          {uploading ? (
            <Text variant="label" color="muted2" align="center" style={styles.uploadingHint}>
              {uploadStage || '正在编译并上传，请保持页面打开…'}
            </Text>
          ) : null}
        </ScrollView>
      </View>
    );
  }

  return (
    <Animated.View style={{flex: 1}}>
      <TopBarBackdrop height={insets.top + 8 + headH} />
      <View style={[styles.headRow, styles.headOverlay, {paddingTop: insets.top + 8}]}>
          <View>
            <Text variant="headline" weight="700">
              创作中心
            </Text>
            <Text variant="caption" color="muted" style={styles.sub}>
              {drafts.length} 份草稿 · 点一份进入编辑
            </Text>
          </View>
          {selectMode ? (
            <View style={styles.headActions}>
              <HeaderPill
                label={selected.length === list.length ? '取消全选' : '全选'}
                onPress={() => {
                  const ids = list.map(d => d.id);
                  setSelected(prev => (prev.length === ids.length ? [] : ids));
                }}
              />
              <HeaderPill label="取消" onPress={() => {setSelectMode(false); setSelected([]);}} />
              <HeaderPill
                label={`删除 ${selected.length}`}
                tone="danger"
                onPress={() => confirmDelete(selected, `已选的 ${selected.length} 份草稿`)}
              />
            </View>
          ) : (
            <View style={styles.headActions}>
              {drafts.length ? (
                <HeaderPill label="选择" icon="check" onPress={() => setSelectMode(true)} />
              ) : null}
              <HeaderPill
                label={embedded ? '关闭' : '回表盘页'}
                icon={embedded ? 'close' : 'dial'}
                onPress={() => {
                  if (embedded) {
                    onClose?.();
                    return;
                  }
                  nav.navigate('Tabs', {screen: 'Home'});
                }}
              />
            </View>
          )}
      </View>
      <FlatList
        style={styles.root}
        data={list}
        keyExtractor={d => d.id}
        numColumns={2}
        columnWrapperStyle={list.length ? styles.gridRow : undefined}
        contentContainerStyle={[styles.body, {paddingTop: insets.top + 8 + headH + space.s, paddingBottom: insets.bottom + (embedded ? 24 : 100)}]}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        initialNumToRender={8}
        maxToRenderPerBatch={12}
        updateCellsBatchingPeriod={16}
        windowSize={7}
        removeClippedSubviews
        ListHeaderComponent={
          <>

        <Pressable
          onPress={startCreate}
          scaleTo={0.985}
          style={styles.startBanner}
          accessibilityLabel="开始创作">
          <View style={styles.startIcon}>
            <Icon name="plus" size={22} color="onAccent" strokeWidth={2.2} />
          </View>
          <View style={styles.startMeta}>
            <Text variant="secondary" weight="700" color="onAccent">
              开始创作
            </Text>
            <Text variant="label" color="onAccent" style={styles.startSub}>
              选机型、挑元素，马上做一块表盘
            </Text>
          </View>
        </Pressable>

        {showMaterialImport ? (
          <Pressable
            onPress={() => setImportPickOpen(true)}
            scaleTo={0.985}
            style={styles.importBanner}
            accessibilityLabel="从素材导入">
            <View style={styles.importIcon}>
              <Icon name="download" size={20} color="accent" />
            </View>
            <View style={styles.importMeta}>
              <Text variant="secondary" weight="700">
                导入素材
              </Text>
              <Text variant="label" color="muted2" style={styles.startSub}>
                官方模板 / 官方表盘 / 外部链接 / 外部草稿 / 外部 ZIP
              </Text>
            </View>
          </Pressable>
        ) : null}

        <View style={styles.filterRow}>
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="搜索草稿名称"
            placeholderTextColor={colors.muted2}
            style={styles.search}
          />
          <Pressable
            onPress={() => setSort(s => (s === 'recent' ? 'name' : 'recent'))}
            scaleTo={0.96}
            style={styles.sortPill}
            accessibilityLabel="切换排序">
            <Text variant="label" weight="600" color="muted">
              {sort === 'recent' ? '最近更新' : '按名称'}
            </Text>
            <Icon name="chevronDown" size={14} color="muted" />
          </Pressable>
        </View>

          </>
        }
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text variant="caption" color="muted2" align="center">
              {query ? '没有匹配的草稿。' : '还没有草稿。点上面的「开始创作」做第一块表。'}
            </Text>
            <Button label="开始创作" variant="secondary" onPress={startCreate} />
          </View>
        }
        renderItem={renderDraft}
      />

      {/* FX-2711：完整编辑器默认隐藏，只有开发者在设置里打开开关才会弹这个选择；
          否则「开始创作」直接进简易编辑器（Wizard）。 */}
      <Sheet visible={modeOpen && showFullEditor} onClose={() => setModeOpen(false)} heightRatio={0.52}>
        {modeOpen && showFullEditor ? (
          <>
        <View style={styles.sheetBody}>
          <Text variant="headline" weight="700">
            新建表盘
          </Text>
          <Text variant="caption" color="muted" style={styles.sheetHint}>
            用哪个编辑器打开？
          </Text>
          {/* FX-2237cm：视觉上先引导「简易编辑器」；完整编辑器弱化成次要入口。 */}
          <Pressable
            onPress={() => {
              setModeOpen(false);
              afterClose(() => {
                leaveOverlay();
                /* FX-2667：新建空白简易稿也带上当前选的机型（发布默认机型跟表盘自己的目标走）。 */
                nav.navigate('Wizard', {fromCreate: true, targetId: bleSession.connected?.target?.id || activeModelId});
              });
            }}
            scaleTo={0.98}
            style={[styles.modeRow, styles.modeRowPrimary]}>
            <View style={[styles.modeIcon, styles.modeIconPrimary]}>
              <Icon name="dial" size={22} color="onAccent" />
            </View>
            <View style={styles.modeMeta}>
              <View style={{flexDirection: 'row', alignItems: 'center', gap: 6}}>
                <Text variant="secondary" weight="800">
                  简易编辑器
                </Text>
                <View style={styles.modeBadge}>
                  <Text variant="label" weight="800" color="accent">推荐</Text>
                </View>
              </View>
              <Text variant="label" color="muted2" style={styles.modeDesc}>
                8 步向导，边看边改；官方字体和背景都会带过去。
              </Text>
            </View>
            <Icon name="chevronRight" size={16} color="accent" />
          </Pressable>
          <Pressable
            onPress={() => {
              setModeOpen(false);
              afterClose(() => {
                leaveOverlay();
                /* FX-2667：把当前选的机型带进完整编辑器（发布默认机型跟表盘自己的目标走）。 */
                nav.navigate('EditorPro', {fromCreate: true, targetId: bleSession.connected?.target?.id || activeModelId});
              });
            }}
            scaleTo={0.98}
            style={styles.modeRow}>
            <View style={[styles.modeIcon, styles.modeIconQuiet]}>
              <Icon name="sliders" size={20} color="muted" />
            </View>
            <View style={styles.modeMeta}>
              <View style={styles.modeTitleRow}>
                <Text variant="secondary" weight="600" color="muted">
                  完整编辑器
                </Text>
                <Text variant="label" weight="700" color="muted2" style={styles.betaText}>beta 版</Text>
              </View>
              <Text variant="label" color="muted2" style={styles.modeDesc}>
                全部页签 + 原始键，适合深度调整（进阶）。
              </Text>
            </View>
            <Icon name="chevronRight" size={16} color="muted2" />
          </Pressable>
          <Button label="取消" variant="ghost" onPress={() => setModeOpen(false)} full style={styles.sheetGap} />
        </View>
      
          </>
        ) : null}
      </Sheet>

      {/* 先问「从哪里开始」，再去编辑器 —— 不再先进工具再弹框。
          官方模板 / 官方表盘是素材来源，不是第三套编辑器；挑完统一问「用哪个编辑器打开？」。 */}
      <Sheet visible={importPickOpen && showMaterialImport} onClose={() => setImportPickOpen(false)} heightRatio={0.62}>
        {importPickOpen ? (
          <>
        <View style={styles.sheetBody}>
          <Text variant="headline" weight="700">
            从哪里开始
          </Text>
          <Text variant="caption" color="muted" style={styles.sheetHint}>
            选好来源后，直接进编辑器打开。
          </Text>
          <View style={styles.importPickList}>
            {[
              {
                key: 'editable',
                label: '官方模板',
                beta: true,
                hint: '挑一款现成的改',
                icon: 'layers' as const,
                run: () => {
                  setImportPickOpen(false);
                  afterClose(() => void openGallery('editable'));
                },
              },
              {
                key: 'official',
                label: '官方表盘',
                beta: true,
                hint: '把成品改成自己的',
                icon: 'dial' as const,
                run: () => {
                  setImportPickOpen(false);
                  afterClose(() => void openGallery('official'));
                },
              },
              {
                key: 'link',
                label: '外部链接',
                hint: '高驰官方分享链接',
                icon: 'cloud' as const,
                run: () => {
                  setImportPickOpen(false);
                  afterClose(() => setImportLinkOpen(true));
                },
              },
              {
                key: 'draft',
                label: '外部草稿',
                hint: '.corosface 文件',
                icon: 'download' as const,
                run: () => {
                  setImportPickOpen(false);
                  setTimeout(() => void importBundleNow(), 550);
                },
              },
              {
                key: 'zip',
                label: '外部 ZIP',
                hint: '.zip 文件 / 地址',
                icon: 'folder' as const,
                run: () => {
                  setImportPickOpen(false);
                  afterClose(() => setImportZipOpen(true));
                },
              },
            ].map(item => (
              <Pressable
                key={item.key}
                accessibilityRole="button"
                accessibilityLabel={`${item.label}：${item.hint}`}
                onPress={item.run}
                scaleTo={0.98}
                style={styles.importRow}>
                <View style={styles.importRowIcon}>
                  <Icon name={item.icon} size={19} color="muted" />
                </View>
                <View style={{flex: 1, minWidth: 0}}>
                  <View style={styles.modeTitleRow}>
                    <Text variant="secondary" weight="600">{item.label}</Text>
                    {'beta' in item && item.beta ? (
                      <Text variant="label" weight="700" color="muted2" style={styles.betaText}>beta 版</Text>
                    ) : null}
                  </View>
                  <Text variant="label" color="muted2" numberOfLines={1}>{item.hint}</Text>
                </View>
                <Icon name="chevronRight" size={16} color="muted2" />
              </Pressable>
            ))}
            <Button label="取消" variant="ghost" full onPress={() => setImportPickOpen(false)} />
          </View>
        </View>
      
          </>
        ) : null}
      </Sheet>

      {/* 外部 ZIP：地址也在创作中心里输入，不在编辑器里再弹一次。 */}
      <Sheet visible={importZipOpen} onClose={() => setImportZipOpen(false)} heightRatio={0.45}>
        {importZipOpen ? (
          <>
        <View style={styles.sheetBody}>
          <Text variant="headline" weight="700">
            从外部 ZIP
          </Text>
          <Text variant="caption" color="muted" style={styles.sheetHint}>
            粘贴 ZIP 地址，或从本机选一个设计包 ZIP；解析后直接打开。
          </Text>
          <TextInput
            value={importZipUrl}
            onChangeText={setImportZipUrl}
            placeholder="https://.../design.zip"
            placeholderTextColor={colors.muted2}
            autoCapitalize="none"
            autoCorrect={false}
            style={styles.importLinkInput}
          />
          <View style={styles.importPickList}>
            <Button label="选择本机 ZIP" variant="secondary" full onPress={() => void importZipFileNow()} />
            <Button label="解析地址并打开" full disabled={!importZipUrl.trim()} onPress={commitImportZip} />
            <Button label="取消" variant="ghost" full onPress={() => setImportZipOpen(false)} />
          </View>
        </View>
      
          </>
        ) : null}
      </Sheet>
      <Sheet visible={importLinkOpen} onClose={() => setImportLinkOpen(false)} heightRatio={0.45}>
        {importLinkOpen ? (
          <>
        <View style={styles.sheetBody}>
          <Text variant="headline" weight="700">
            从外部链接导入
          </Text>
          <Text variant="caption" color="muted" style={styles.sheetHint}>
            粘贴高驰 COROS 官方表盘分享链接（faq.coros.com/share/watchface），其他链接不支持。
          </Text>
          <TextInput
            value={importText}
            onChangeText={setImportText}
            placeholder="粘贴 COROS 分享链接"
            placeholderTextColor={colors.muted2}
            autoCapitalize="none"
            style={styles.importLinkInput}
          />
          <View style={styles.importPickList}>
            <Button label="导入并打开" full disabled={!importText.trim()} onPress={commitImportLink} />
            <Button label="取消" variant="ghost" full onPress={() => setImportLinkOpen(false)} />
          </View>
        </View>
      
          </>
        ) : null}
      </Sheet>

      {/* FX-2237l：官方模板 / 官方表盘改成整屏面板。
          以前 heightRatio=0.86，屏幕顶部会留一大条空白（站长截图圈出的那块）；
          现在铺满 + 顶部让出状态栏，列表从标题下面直接开始。 */}
      <Sheet visible={galleryOpen} onClose={() => setGalleryOpen(false)} heightRatio={1} panEnabled={false} grabber={false}>
        {galleryOpen ? (
          <>
        <View style={[styles.sheetBody, styles.galleryBody, {paddingTop: insets.top + space.s, paddingBottom: insets.bottom + space.s}]}>
          <View style={styles.galleryHead}>
            <View style={styles.galleryHeadText}>
              <View style={styles.modeTitleRow}>
                <Text variant="headline" weight="700">
                  {catalog === 'editable' ? '官方模板' : '官方表盘'}
                </Text>
                <Text variant="label" weight="700" color="muted2" style={styles.betaText}>beta 版</Text>
              </View>
              <Text variant="label" color="muted2">
                挑完直接进编辑器打开
              </Text>
            </View>
            <HeaderPill label="关闭" onPress={() => setGalleryOpen(false)} />
          </View>
          {/* 2026-12-15（站长）：恢复官方目录的机型切换 —— 切机型后按该机型重新拉官方模板/官方表盘。 */}
          <View style={styles.galleryModelBar}>
            <Text variant="label" weight="700" color="muted">
              下载机型
            </Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.galleryModelScroll}>
              {galleryModels.map(model => {
                const on = model.label === activeModelLabel;
                return (
                  <Pressable
                    key={`${model.label}:${model.targetId}`}
                    onPress={() => {
                      if (on) return;
                      setActiveModelLabel(model.label);
                      setActiveModelId(model.targetId);
                      void openGallery(catalog, model.targetId);
                    }}
                    scaleTo={0.96}
                    accessibilityLabel={`切换下载机型为 ${model.label}`}
                    accessibilityState={{selected: on}}
                    style={[styles.galleryModelChip, on && styles.galleryModelChipOn]}>
                    <Text variant="label" weight={700} color={on ? 'accent' : 'muted'}>
                      {model.label}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
          {galleryLoading ? (
            /* 扫光骨架：一行 3 个，和真实卡片同尺寸（卡片宽已含 6px 内边距）。 */
            <ScrollView style={styles.galleryList} showsVerticalScrollIndicator={false} contentContainerStyle={styles.galleryScroll}>
              <View style={styles.galleryGrid3}>
                {Array.from({length: gallerySkeletonCount}).map((_, index) => (
                  <View key={index} style={[styles.galleryCardSkeleton, {width: galleryTile}]}>
                    <Skeleton width="100%" height={galleryTile - 12} borderRadius={radius.md} />
                    <Skeleton width="70%" height={10} style={{marginTop: 6}} />
                  </View>
                ))}
              </View>
            </ScrollView>
          ) : galleryError ? (
            <Text variant="caption" color="err" style={styles.galleryStatus}>
              {galleryError}
            </Text>
          ) : !galleryItems.length ? (
            <Text variant="caption" color="muted2" style={styles.galleryStatus}>
              没有可用的{catalog === 'editable' ? '模板' : '官方表盘'}。
            </Text>
          ) : (
            /* 一行 3 个 + 虚拟化：几百张卡片也只有屏幕内的预览留在显存里。 */
            <FlatList
              data={galleryVisible}
              keyExtractor={item => item.key}
              numColumns={3}
              columnWrapperStyle={styles.galleryRow}
              style={styles.galleryList}
              contentContainerStyle={styles.galleryScroll}
              showsVerticalScrollIndicator={false}
              initialNumToRender={9}
              maxToRenderPerBatch={9}
              windowSize={7}
              removeClippedSubviews={false}
              viewabilityConfig={viewabilityConfig}
              onViewableItemsChanged={onViewableItemsChanged}
              /* 2026-12-15（站长）：底部只留一个「加载更多」按钮，不显示总数/已加载数量，也不自动续拉。 */
              ListFooterComponent={
                galleryHasMore ? (
                  <View style={styles.galleryFoot}>
                    <Pressable
                      onPress={() => setGalleryShown(n => Math.min(galleryItems.length, n + GALLERY_PAGE))}
                      accessibilityLabel="加载更多"
                      style={styles.galleryMoreBtn}>
                      <Text variant="label" weight="700" color="accent">
                        加载更多
                      </Text>
                    </Pressable>
                  </View>
                ) : null
              }
              renderItem={({item}) => (
                <Pressable
                  onPress={() => void importItem(item)}
                  scaleTo={0.97}
                  style={[styles.galleryCard, {width: galleryTile}]}>
                  <View style={[styles.galleryImgBox, {height: galleryTile - 12}]}>
                    {item.previewUrl ? (
                      <Image
                        source={{uri: item.previewUrl}}
                        style={styles.galleryImg}
                        resizeMode="contain"
                        onError={() => {
                          previewPending.current.set(item.key, {previewFailed: true});
                          setGalleryItems(prev => prev.map(it => (it.key === item.key ? {...it, previewUrl: '', previewFailed: true} : it)));
                        }}
                      />
                    ) : item.previewFailed ? (
                      <View style={styles.galleryImgEmpty}>
                        <Icon name="dial" size={24} color="muted2" />
                      </View>
                    ) : (
                      <Skeleton width="100%" height={galleryTile - 12} borderRadius={radius.sm} />
                    )}
                    {importingKey === item.key ? (
                      <View style={styles.galleryImportMask}>
                        <ImportRing />
                        <Text variant="label" color="accent" style={styles.importRingLabel}>
                          {importingStage === 'prepare' ? '正在解析…' : '正在下载…'}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                  <Text variant="label" weight="600" numberOfLines={1} style={styles.galleryName}>
                    {item.name}
                  </Text>
                </Pressable>
              )}
            />
          )}
        </View>
      
          </>
        ) : null}
      </Sheet>
      {/* FX-2237q / FX-2237u：导入完成后选完整 / 简易编辑器 —— 简易 = 8 步向导。 */}
      <Sheet visible={Boolean(editorChoice)} onClose={() => setEditorChoice(null)} heightRatio={0.44}>
        {Boolean(editorChoice) ? (
          <>
        <View style={styles.sheetBody}>
          <Text variant="headline" weight="700">用哪个编辑器打开？</Text>
          <Text variant="caption" color="muted" style={styles.sheetHint}>
            简易编辑器是 8 步向导，逐步改这块表盘{showFullEditor ? '；完整编辑器直接进画布，所有键都能调' : ''}。
          </Text>
          {showFullEditor ? (
          <Pressable
            onPress={chooseFullEditor}
            scaleTo={0.98}
            style={styles.modeRow}>
            <View style={styles.modeIcon}>
              <Icon name="sliders" size={22} color="accent" />
            </View>
            <View style={styles.modeMeta}>
              <View style={styles.modeTitleRow}>
                <Text variant="secondary" weight="700">完整编辑器</Text>
                <Text variant="label" weight="700" color="muted2" style={styles.betaText}>beta 版</Text>
              </View>
              <Text variant="label" color="muted2" style={styles.modeDesc}>
                全部页签 + 原始键，适合深度调整。
              </Text>
            </View>
            <Icon name="chevronRight" size={16} color="muted2" />
          </Pressable>
          ) : null}
          <Pressable
            onPress={chooseSimpleEditor}
            scaleTo={0.98}
            style={styles.modeRow}>
            <View style={styles.modeIcon}>
              <Icon name="dial" size={22} color="accent" />
            </View>
            <View style={styles.modeMeta}>
              <Text variant="secondary" weight="700">简易编辑器</Text>
              <Text variant="label" color="muted2" style={styles.modeDesc}>
                步骤式修改这块表盘；官方字体和背景会一起带过去。
              </Text>
            </View>
            <Icon name="chevronRight" size={16} color="muted2" />
          </Pressable>
          <Button label="取消" variant="ghost" onPress={() => setEditorChoice(null)} full style={styles.sheetGap} />
        </View>
      
          </>
        ) : null}
      </Sheet>
      {/* 2026-12-14：草稿的 ⋯ 菜单（网页端同款操作 + FX-2724 上传到市场 + FX-2725 导出草稿/预览图） */}
      <Sheet
        visible={Boolean(menuFor)}
        onClose={() => {
          if (!exportingRef.current) setMenuFor(null);
        }}
        onClosed={() => {
          /* 菜单抽屉卸载后再切重命名抽屉（FX-2725 修复：同帧换 Modal 会消失并卡死）。 */
          const pending = pendingRenameRef.current;
          if (!pending) return;
          pendingRenameRef.current = null;
          setRenameText(pending.name || '');
          setRenameFor(pending);
        }}
        heightRatio={0.74}>
        {Boolean(menuFor) ? (
          <>
        <View style={styles.sheetBody}>
          <Text variant="headline" weight="700" numberOfLines={1}>
            {menuFor?.name || '草稿'}
          </Text>
          <Text variant="caption" color="muted" style={styles.sheetHint}>
            {menuFor ? `${menuFor.editorMode === 'advanced' ? '完整编辑器' : '简易编辑器'} · ${menuFor.elements ?? 0} 个元素` : ''}
          </Text>
          {exportingKind ? (
            <Text variant="caption" color="muted" style={styles.exportStage}>
              {exportStage || (exportingKind === 'zip' ? '正在导出草稿…' : '正在导出预览图…')}
            </Text>
          ) : null}
          <Button
            label="上传到市场"
            full
            disabled={Boolean(exportingKind)}
            onPress={() => {
              const d = menuFor;
              setMenuFor(null);
              if (!d) return;
              afterClose(() => void beginDraftUpload(d));
            }}
          />
          <Button
            label="导出草稿（手表 ZIP）"
            variant="secondary"
            full
            loading={exportingKind === 'zip'}
            disabled={Boolean(exportingKind)}
            onPress={() => {
              const d = menuFor;
              if (!d) return;
              void beginDraftExport(d, 'zip');
            }}
            style={styles.sheetGap}
          />
          <Button
            label="导出预览图（亮屏 + 息屏）"
            variant="secondary"
            full
            loading={exportingKind === 'preview'}
            disabled={Boolean(exportingKind)}
            onPress={() => {
              const d = menuFor;
              if (!d) return;
              void beginDraftExport(d, 'preview');
            }}
            style={styles.sheetGap}
          />
          <Button
            label="重命名"
            variant="secondary"
            full
            disabled={Boolean(exportingKind)}
            onPress={() => { if (menuFor) startRename(menuFor); }}
            style={styles.sheetGap}
          />
          <Button
            label="打开编辑"
            full
            disabled={Boolean(exportingKind)}
            onPress={() => {
              const d = menuFor;
              setMenuFor(null);
              if (!d) return;
              afterClose(() => openDraft(d));
            }}
            style={styles.sheetGap}
          />
          <Button
            label="删除"
            variant="ghost"
            full
            disabled={Boolean(exportingKind)}
            onPress={() => { if (menuFor) confirmDelete([menuFor.id], `「${menuFor.name}」`); }}
            style={styles.sheetGap}
          />
        </View>
      
          </>
        ) : null}
      </Sheet>

      <Sheet visible={Boolean(renameFor)} onClose={() => setRenameFor(null)} heightRatio={0.4}>
        {Boolean(renameFor) ? (
          <>
        <View style={styles.sheetBody}>
          <Text variant="headline" weight="700">重命名草稿</Text>
          <Text variant="caption" color="muted" style={styles.sheetHint}>只改本机草稿的名字，不影响已上架作品。</Text>
          <TextInput
            value={renameText}
            onChangeText={setRenameText}
            placeholder="草稿名称"
            placeholderTextColor={colors.muted2}
            style={styles.importLinkInput}
            autoFocus
            onSubmitEditing={() => void commitRename()}
          />
          <View style={styles.importPickList}>
            <Button label="保存" full onPress={() => void commitRename()} />
            <Button label="取消" variant="ghost" full onPress={() => setRenameFor(null)} />
          </View>
        </View>
      
          </>
        ) : null}
      </Sheet>

      {/* FX-2724：草稿直接上传市场 —— 已改为独立全屏页面（见上方 if (uploadFor) 渲染），不再使用半屏 Sheet。 */}

      <Sheet visible={Boolean(uploadedFor)} onClose={() => setUploadedFor(null)} heightRatio={0.46}>
        {Boolean(uploadedFor) ? (
          <View style={styles.sheetBody}>
            <Text variant="headline" weight="700">
              {uploadedFor?.updated ? '已更新投稿' : '已提交审核'}
            </Text>
            <Text variant="secondary" color="muted" style={styles.sheetHint}>
              {uploadedFor?.message}
            </Text>
            <Text variant="caption" color="muted" style={styles.uploadNote}>
              「{uploadedFor?.name}」已进入审核；进度和结果可在「我的投稿」查看。
            </Text>
            <View style={styles.importPickList}>
              <Button label="查看我的投稿" full onPress={viewMySubmissions} />
              <Button label="完成" variant="ghost" full onPress={() => setUploadedFor(null)} />
            </View>
          </View>
        ) : null}
      </Sheet>

      <Sheet visible={Boolean(mipWarnFor)} onClose={() => setMipWarnFor(null)} heightRatio={0.5}>
        {mipWarnFor ? (
          <View style={styles.sheetBody}>
            <Text variant="headline" weight="700">这块表盘来自 M 屏设备</Text>
            <Text variant="secondary" color="muted" style={styles.mipWarnText}>
              如果你的手表是 A 屏，它原本没有息屏，需要你在编辑器里手动添加或调整息屏，不然表盘是没有息屏的。{'\n\n'}
              这块表盘是通过强制移植的方式实现的，可能会出现各种 bug；如果有问题，请联系我。
            </Text>
            <View style={styles.importPickList}>
              <Button label="继续导入" full onPress={() => { const it = mipWarnFor; setMipWarnFor(null); if (it) void runImportItem(it); }} />
              <Button label="请联系我" variant="secondary" full onPress={contactMe} />
              <Button label="取消" variant="ghost" full onPress={() => setMipWarnFor(null)} />
            </View>
          </View>
        ) : null}
      </Sheet>
      <AccountLoginSheet
        visible={loginOpen}
        hint={loginHint}
        onClose={() => setLoginOpen(false)}
        onLoggedIn={() => {
          setLoginOpen(false);
          const pending = pendingGalleryRef.current;
          pendingGalleryRef.current = null;
          const pendingUpload = pendingUploadRef.current;
          pendingUploadRef.current = null;
          /* 登录态刷新 + 登录卡片退场后再打开刚才点的官方目录 / 草稿上传表单（避免 iOS 连续 present 被吞）。 */
          if (pending) setTimeout(() => void openGalleryRef.current(pending, activeModelId, false, true), 560);
          if (pendingUpload) setTimeout(() => void openUploadSheet(pendingUpload), 560);
        }}
      />
      {openingEditor ? (
        <View style={styles.openingOverlay} pointerEvents="auto" accessibilityLabel="正在打开编辑器">
          <ActivityIndicator size="large" color={colors.accent} />
          <Text variant="secondary" weight="700" style={styles.openingTitle}>
            正在打开编辑器…
          </Text>
          <Text variant="label" color="muted2" style={styles.openingHint}>
            正在把模板转换成可编辑草稿
          </Text>
        </View>
      ) : null}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  openingOverlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 200,
    backgroundColor: colors.bg,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space.xl,
  },
  openingTitle: {marginTop: 12},
  openingHint: {marginTop: 6},
  body: {paddingHorizontal: space.screenPadding, paddingTop: space.xxl, paddingBottom: 40},
  headRow: {flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between'},
  headOverlay: {position: 'absolute', left: 0, right: 0, top: 0, zIndex: 3, paddingHorizontal: space.screenPadding},
  sub: {marginTop: 2},
  selectMark: {
    position: 'absolute',
    top: 8,
    left: 8,
    zIndex: 3,
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.panel,
    borderWidth: 1.5,
    borderColor: colors.line2,
  },
  selectMarkOn: {backgroundColor: colors.accent, borderColor: colors.accent},
  headActions: {flexDirection: 'row', alignItems: 'center', gap: 8},
  homePill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.m,
    paddingVertical: 8,
    borderRadius: radius.pill,
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  homePillText: {marginLeft: space.xs},
  startBanner: {
    marginTop: space.l,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.accent,
    borderRadius: radius.xl,
    padding: space.l,
    ...shadow.sm,
  },
  startIcon: {
    width: 46,
    height: 46,
    borderRadius: 14,
    backgroundColor: 'rgba(255,255,255,0.22)',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: space.m,
  },
  startMeta: {flex: 1},
  startSub: {marginTop: 2, opacity: 0.85},
  importBanner: {
    marginTop: space.m,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.panel,
    borderRadius: radius.xl,
    padding: space.l,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  importIcon: {
    width: 46,
    height: 46,
    borderRadius: 14,
    backgroundColor: colors.accentSoft,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: space.m,
  },
  importMeta: {flex: 1},
  notice: {
    marginTop: space.m,
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: colors.panel,
    borderRadius: radius.lg,
    padding: space.m,
    borderLeftWidth: 3,
  },
  noticeHeart: {borderLeftColor: colors.accent},
  noticeOk: {borderLeftColor: colors.ok},
  noticeIcon: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: colors.accentSoft,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: space.m,
  },
  noticeIconOk: {backgroundColor: 'rgba(31,122,77,0.10)'},
  noticeText: {flex: 1, lineHeight: 20},
  filterRow: {flexDirection: 'row', alignItems: 'center', marginTop: space.l, gap: space.s},
  search: {
    flex: 1,
    height: 42,
    borderRadius: radius.md,
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    paddingHorizontal: space.m,
    color: colors.text,
  },
  sortPill: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 42,
    paddingHorizontal: space.m,
    borderRadius: radius.md,
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  grid: {flexDirection: 'row', flexWrap: 'wrap', gap: space.m, marginTop: space.m},
  gridRow: {flexDirection: 'row', gap: space.m, marginTop: space.m},
  draftCard: {
    backgroundColor: colors.panel,
    borderRadius: radius.xl,
    ...shadow.sm,
    overflow: 'visible',
  },
  draftTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: space.m,
    paddingRight: 6,
    paddingTop: 6,
    gap: 4,
  },
  draftCardBody: {
    borderRadius: radius.xl,
    paddingHorizontal: space.m,
    paddingBottom: space.m,
    paddingTop: 2,
  },
  draftPreview: {alignItems: 'center', justifyContent: 'center', marginBottom: space.m},
  draftProPreview: {
    width: 96,
    height: 96,
    borderRadius: 48,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accentSoft,
    borderWidth: 1,
    borderColor: colors.line,
  },
  /* FX-2237ap：没有封面时用静态占位，不再在列表里现算一张表盘。 */
  draftProEmpty: {backgroundColor: colors.panel2},
  /* FX-SECURITY-P1：正常文档流内的「⋯」按钮 —— 不用 absolute / zIndex / elevation。 */
  draftMore: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.panel2,
  },
  draftName: {flex: 1, minWidth: 0},
  uploadScreen: {flex: 1, backgroundColor: colors.bg},
  uploadPageBody: {paddingHorizontal: space.screenPadding, paddingTop: space.s, gap: space.m},
  uploadHero: {alignItems: 'center', paddingTop: space.s, paddingBottom: space.s, gap: 8},
  uploadHeroImg: {
    width: 156,
    height: 156,
    borderRadius: 78,
    backgroundColor: colors.panel2,
    borderWidth: 3,
    borderColor: colors.panel,
    ...shadow.sm,
  },
  uploadHeroName: {maxWidth: '86%', marginTop: 4},
  uploadPreviewEmpty: {alignItems: 'center', justifyContent: 'center'},
  uploadFieldCard: {
    backgroundColor: colors.panel,
    borderRadius: radius.xl,
    padding: space.l,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    gap: space.s,
  },
  uploadFieldLabel: {marginTop: 2},
  uploadDescInput: {minHeight: 112, textAlignVertical: 'top'},
  uploadInput: {
    minHeight: 48,
    borderRadius: radius.md,
    backgroundColor: colors.panel2,
    paddingHorizontal: space.m,
    paddingVertical: 12,
    color: colors.text,
    fontSize: 15,
  },
  uploadErrorBox: {
    borderRadius: radius.md,
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.err,
    padding: space.m,
  },
  uploadSubmit: {marginTop: space.s},
  uploadingHint: {marginTop: space.s, lineHeight: 18},
  empty: {paddingVertical: space.xxl, alignItems: 'center', gap: space.m},
  sheetBody: {paddingHorizontal: space.xl, paddingTop: space.l, paddingBottom: space.xl},
  /* 预览列表用 FlatList 虚拟化，必须让容器吃满面板剩余高度。 */
  galleryBody: {flex: 1},
  sheetHint: {marginTop: 4, marginBottom: space.m},
  sheetGap: {marginTop: space.m},
  uploadError: {marginTop: space.s},
  exportStage: {marginTop: -4, marginBottom: space.s, lineHeight: 18},
  uploadNote: {marginTop: space.s, lineHeight: 18},
  mipWarnText: {marginTop: space.m, lineHeight: 21},
  importRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.m,
    paddingVertical: 12,
    paddingHorizontal: space.m,
    borderRadius: radius.md,
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  importRowIcon: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.sand,
  },
  importPickList: {marginTop: space.s, gap: space.s},
  importLinkInput: {
    marginTop: space.s,
    height: 48,
    borderRadius: radius.md,
    paddingHorizontal: space.m,
    backgroundColor: colors.panel2,
    color: colors.text,
  },
  modeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.m,
    padding: space.m,
    borderRadius: radius.lg,
    backgroundColor: colors.panel2,
    marginBottom: space.s,
  },
  modeRowMuted: {opacity: 0.72},
  /* FX-2237cm：简易编辑器是主入口；完整编辑器弱化。 */
  modeRowPrimary: {backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.accent},
  modeIconPrimary: {backgroundColor: colors.accent},
  modeIconQuiet: {backgroundColor: colors.sand},
  modeBadge: {paddingHorizontal: 8, paddingVertical: 1, borderRadius: radius.pill, backgroundColor: colors.accentPill},
  modeIcon: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accentSoft,
  },
  modeIconMuted: {backgroundColor: colors.line},
  modeMeta: {flex: 1, minWidth: 0},
  modeTitleRow: {flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap'},
  betaText: {fontSize: 11},
  modeDesc: {marginTop: 2, lineHeight: 16},
  galleryHead: {flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: space.m},
  galleryHeadText: {flex: 1, minWidth: 0},
  galleryModelBar: {flexDirection: 'row', alignItems: 'center', gap: space.s, marginTop: space.s, marginBottom: space.s},
  galleryModelScroll: {gap: 6, paddingRight: space.m},
  galleryModelChip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: radius.pill,
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  galleryModelChipOn: {backgroundColor: colors.accentSoft, borderColor: colors.accent},
  galleryStatus: {paddingVertical: space.xl, textAlign: 'center'},
  galleryList: {flex: 1},
  galleryScroll: {paddingTop: 4, paddingBottom: space.xl, gap: space.s, justifyContent: 'flex-start'},
  galleryFoot: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.s, paddingVertical: space.l},
  galleryMoreBtn: {
    paddingHorizontal: space.l,
    paddingVertical: 10,
    borderRadius: radius.pill,
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  galleryFootEnd: {textAlign: 'center', paddingVertical: space.l},
  galleryRow: {gap: space.s},
  galleryGrid3: {flexDirection: 'row', flexWrap: 'wrap', gap: space.s},
  galleryCard: {
    /* FX-2234：显式宽度由 galleryTile + padding 决定（见组件里 style 数组），
       这里不再用 flex:1 / 百分比 —— 那会在 FlatList 行里被压成一条细线。 */
    backgroundColor: colors.panel,
    borderRadius: radius.md,
    padding: 6,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  galleryCardSkeleton: {
    backgroundColor: colors.panel,
    borderRadius: radius.md,
    padding: 6,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  galleryImg: {width: '100%', height: '100%'},
  galleryImgBox: {
    width: '100%',
    borderRadius: radius.sm,
    overflow: 'hidden',
    backgroundColor: colors.panel2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  galleryImportMask: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 6,
    borderRadius: radius.sm,
    backgroundColor: colors.veil,
  },
  importRing: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 3,
    borderColor: colors.line2,
    borderTopColor: colors.accent,
    borderRightColor: colors.accent,
  },
  importRingLabel: {marginTop: 8},
  galleryName: {marginTop: 4, textAlign: 'center'},
  galleryImgEmpty: {width: '100%', height: '100%', alignItems: 'center', justifyContent: 'center'},
  steps: {marginTop: space.xl},
  sectionTitle: {marginBottom: space.m},
  stepRow: {flexDirection: 'row', alignItems: 'center', paddingVertical: space.s},
  stepNum: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: colors.panel2,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: space.m,
  },
  stepMeta: {flex: 1},
});
