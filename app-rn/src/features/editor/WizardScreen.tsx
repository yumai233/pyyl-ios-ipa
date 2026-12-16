import {BackButton} from '../../ui/BackButton';
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import Animated, {runOnJS, useAnimatedStyle, useSharedValue, withTiming} from 'react-native-reanimated';
import {
  Alert,
  BackHandler,
  Image,
  Modal,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import {Gesture, GestureDetector} from 'react-native-gesture-handler';
import {pick, keepLocalCopy, isErrorWithCode, errorCodes} from '@react-native-documents/picker';
import RNFS from 'react-native-fs';
import {useFocusEffect, useNavigation, useRoute, type RouteProp} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {colors, radius, space} from '../../design/tokens';
import {dur, motionMs} from '../../design/motion';
import type {EditorDesign, Draft, Layer, LayerKind} from '../../domain/types';
import {WATCH_TARGETS} from '../../domain/fixtures';
import {Text} from '../../ui/Text';
import {Pressable} from '../../ui/Pressable';
import {Button} from '../../ui/Button';
import {Icon} from '../../ui/Icon';
import {Chip} from '../../ui/Chip';
import {Sheet} from '../../ui/Sheet';
import {SIMULATION_SCENES} from '../../../../src/watchfaces/editor/EditorSimulation.mjs';
import {useToast} from '../../ui/Toast';
import {Slider} from '../../ui/Slider';
import {useAccount} from '../../app/providers/AccountProvider';
import {openLoginPrompt} from '../../app/loginPrompt';
import {mark} from '../../app/breadcrumb';
import {getDraft, takeDraftTooBig, saveDraft} from '../../data/local/drafts';
import {takePendingSimpleDesign} from '../../data/local/pendingSimpleDesign';
import {files} from '../../data/local/files';
import {rememberPackage} from '../../data/local/library';
import {enforceCacheLimit} from '../../data/local/cachePolicy';
import {enqueuePublishFailure} from '../../data/local/outboxRunner';
import {listFonts, loadFontBytes, loadNativeFont, prepareDesignFonts, previewFontFamily, hasPreviewFont, type FontEntry} from '../../data/local/fonts';
import {decodeBase64} from '../../data/local/base64';
import {readOfficialFontFrames} from '../../data/remote/officialFonts';
import {OfficialFontPicker} from '../../components/OfficialFontPicker';
import {OpenFontPicker} from '../editor-pro/panels/OpenFontPicker';
import {kv} from '../../data/local/kv';
import {registerFont, renderDesignPreview, validationErrors, normalizeTargetId} from '../../engine/bridge';
import {compileSimpleDesign} from '../publish/compilePipeline';
import {buildWizardPayload} from './wizard/wizardPreview';
import {publishPackage} from '../../data/remote/binPublish';
import {API_BASE} from '../../data/remote/RemoteMarketRepository';
import {ShareSheet} from '../../components/ShareSheet';
import {publishRightsOf} from '../../../../src/watchfaces/editor/PublishRights.mjs';
import {useStaticArtwork} from '../../components/StaticArtworkCapture';
import {bleSession} from '../../ble/session';
import {PublishActions} from '../publish/PublishActions';
import {DEFAULT_PUBLISH_MODEL, PUBLISH_MODELS, type PublishModel} from '../../domain/publishModels';
import {ModelStep, ElementsStep} from './panels/BasicSteps';
import {ensureSlotIconPaints} from '../../components/IconPickerSheet';
import {FeedbackSheet} from '../editor-pro/panels/FeedbackSheet';
import {BackgroundStep} from './panels/BackgroundStep';
import {StyleStep} from './panels/StyleStep';
import {fixLayout} from './wizard/layoutIssues';
import {AodStep} from './panels/AodStep';
import {AodBackgroundStep} from './panels/AodBackgroundStep';
import {EditorCanvas} from './canvas/EditorCanvas';
import {CanvasStage} from './canvas/CanvasStage';
import {WatchCanvas} from './canvas/WatchCanvas';
import {
  createBlankDesign,
  layoutSplitTimeRow,
  makeLayer,
  placeLayer,
  SINGLETON_KINDS,
  targetById,
} from './wizard/createDesign';
import {
  checkStep,
  nextStepId,
  visibleSteps,
  type StepId,
  WIZARD_STEPS,
} from './wizard/steps';
import {beginDownloadProgress, endDownloadProgress, hideDownloadProgress, updateDownloadProgress} from '../../data/local/downloadProgress';
import {
  clearsAutoContrast,
  contrastDefaults,
  readWallpaperTone,
  recolorAutoLayers,
  withAutoContrast,
  type WallpaperTone,
} from './wizard/wallpaperTone';
import {simpleBackgroundOverscan} from '../../editor-core/designFromEditor.mjs';
import type {RootStackParamList} from '../../app/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;

const HISTORY = 30;

function draftOf(design: EditorDesign, step: string): Draft {
  return {
    id: design.id,
    name: design.name,
    targetId: design.targetId,
    updatedAt: new Date().toISOString(),
    design,
    editorMode: 'wizard',
    wizardStep: step,
  };
}

const fmtTime = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/**
 * 2026-12-14（站长）：「编译器永远都要用手机当前的时间。」
 * 引擎的时间文字取的是 **UTC 分量**（DesignSample 的 getUTCHours），所以这里把
 * 手机本地时间平移到 UTC 再交给它 —— 预览显示的就是手机上看到的 HH:MM。
 */
/** 照片默认多留 15% 余量：1 倍时也能在表盘上直接拖动（不再靠自动放大到 1.2）。 */
const PHOTO_OVERSCAN = 1.15;

const isoAtLocalMinutes = (minutes: number): string => {
  const d = new Date();
  d.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString();
};

/** 第 8 步模拟读数：随机填充优先，否则用场景预设。 */
function simulationValuesOf(
  sceneId: string,
  random: Record<string, number> | null,
): Record<string, number> | undefined {
  if (random) return random;
  const scene = SIMULATION_SCENES.find((s: {id: string}) => s.id === sceneId) as
    | {battery?: number; steps?: number; values?: {heartRate?: number}}
    | undefined;
  if (!scene) return undefined;
  return {
    ...(typeof scene.battery === 'number' ? {battery: scene.battery} : null),
    ...(typeof scene.steps === 'number' ? {steps: scene.steps} : null),
    ...(typeof scene.values?.heartRate === 'number' ? {heart: scene.values.heartRate} : null),
    calories: 620,
    progress: 60,
  };
}

/**
 * 七步向导（与网页 face-wizard.js 同一套步骤 / 同一套硬闸）。
 *
 * 网页的规矩（2026-12-01 站长；2026-12-16 改：不再要求必须有时间）：
 *   · 一页一页往下走；
 *   · 第 5 步也能回跳第 2 步换壁纸；
 *   · 只有第 1 步（必须有机型）是硬闸。
 * App 这里不产生第二套数据：每一步改的都是同一个 EditorDesign，存下来的还是普通草稿。
 */
function isPublishStep(stepId: StepId): boolean {
  return stepId === 'publish';
}

function canvasSizeOfStep(stepId: StepId, width: number): number {
  return Math.min(
    width - space.screenPadding * 2 - space.m,
    ['elements', 'style', 'aodBackground', 'aodElements', 'aodStyle'].includes(stepId) ? 236 : 280,
  );
}

function engineValuesOf(sceneValues: Record<string, number> | undefined): Record<string, number> | undefined {
  return sceneValues
    ? {...sceneValues, ...(typeof sceneValues.heart === 'number' ? {heartRate: sceneValues.heart} : {})}
    : undefined;
}

function previewKeyOf({
  design,
  stepId: step,
  bgKey,
  bgOnlyPreview,
  stageAod,
  previewOverride,
  editingLayer,
  canvasSize,
  previewMinutes,
  sceneValues,
}: {
  design: EditorDesign | null;
  stepId: StepId;
  bgKey: string;
  bgOnlyPreview: boolean;
  stageAod: boolean;
  previewOverride: boolean;
  editingLayer: string | null;
  canvasSize: number;
  previewMinutes: number;
  sceneValues: Record<string, number> | undefined;
}): string {
  return [
    design ? 'd' : 'null',
    design?.id ?? '',
    /* FX-2322：元素/样式步骤的引擎图只有背景：只跟背景本身变化（bgKey）重出，
       选中哪层、改样式、拖元素都不会让背景图失效/闪一下；其它步骤仍跟整稿 updatedAt。 */
    bgOnlyPreview ? bgKey : (design?.updatedAt ?? ''),
    bgOnlyPreview ? '' : (design?.layers?.length ?? 0),
    bgOnlyPreview ? '' : (design?.aod?.layers?.length ?? 0),
    /* 元素/样式两步共用同一张纯背景预览（只有背景没元素），切换 3↔4 不必重出/闪一下。 */
    bgOnlyPreview ? 'bgEdit' : step,
    stageAod ? 'aod' : 'bright',
    previewOverride ? 'override' : '',
    bgOnlyPreview ? '' : (editingLayer ?? ''),
    canvasSize,
    /* 时间 / 模拟读数变了，引擎图也要重出（否则第 8 步的滑杆与随机填充没有效果）。 */
    bgOnlyPreview ? '' : previewMinutes,
    step === 'publish' ? JSON.stringify(sceneValues ?? null) : '',
  ].join('|');
}

/* 第 8 步初次进入的默认模拟值（daily / 不随机）——预渲染与进入时同一份，防字体/布局闪一下。 */
const PUBLISH_DEFAULT_SCENE_VALUES = simulationValuesOf('daily', null);

export function WizardScreen() {
  const nav = useNavigation<Nav>();
  const route = useRoute<RouteProp<RootStackParamList, 'Wizard'>>();
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const account = useAccount();
  const {width} = useWindowDimensions();

  const [design, setDesign] = useState<EditorDesign | null>(null);
  const [, setIconPaintTick] = useState(0);
  /* 2026-12-14：安装封面不再让用户选 —— 打开安装页时抓一张当前表盘（当前时间）的整图。 */
  const [publishCover, setPublishCover] = useState('');
  /* 2026-12-14（Link 对齐）：改编/导入的稿子只能安装自用，不能投稿到社区。
     判据只认 PublishRights（origin/importMeta），界面隐藏只是结果，不是依据。 */
  const rights = useMemo(() => {
    try { return (publishRightsOf as (d: unknown, o?: unknown) => {ok: boolean; message?: string})(design); }
    catch { return {ok: false, code: 'PUBLISH_NOT_YOURS', reason: 'NOT_MADE', message: '这款表盘不能投稿到社区。'}; }
  }, [design]);
  const [step, setStep] = useState<StepId>('model');
  const [selectedLight, setSelectedLight] = useState<string | null>(null);
  const [selectedAod, setSelectedAod] = useState<string | null>(null);
  const [history, setHistory] = useState<EditorDesign[]>([]);
  const [future, setFuture] = useState<EditorDesign[]>([]);
  /* 2026-12-15（站长）：向导只能一步一步往后走（不能从第 4 步直接跳第 7 步）；
     已经到过的步骤会记在 reached 里，之后可以随时点回去（例如到第 7 步后回看第 4 步）。 */
  const [reached, setReached] = useState<Set<StepId>>(() => new Set<StepId>(['model']));
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [loadError, setLoadError] = useState('');

  const [busy, setBusy] = useState(false);
  const [compilePercent, setCompilePercent] = useState<number | null>(null);
  /* 预览左下角的「亮屏 / 息屏」开关：只切换预览，不改变正在编辑的步骤。 */
  const [previewAod, setPreviewAod] = useState<boolean | null>(null);
  useEffect(() => {
    setPreviewAod(null);
  }, [step]);
  const [busyStage, setBusyStage] = useState('');
  const [installed, setInstalled] = useState(false);
  const [compiledModel, setCompiledModel] = useState<PublishModel | null>(null);
  const [compiledBin, setCompiledBin] = useState<{bytes: Uint8Array; targetId: string; magic: string; sha256: string; packageZip?: Uint8Array} | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [publishedUrl, setPublishedUrl] = useState('');
  const [shareOpen, setShareOpen] = useState(false);
  /* FX-2237aq：最后一步先只做「模拟」，点右下角「发布」才切到发布页（同一屏两态）。 */
  const [publishOpen, setPublishOpen] = useState(false);
  /* FX-2319（站长）：发布/安装整屏 Modal 会盖住根级 Toast —— 编译/安装报错必须显示在这个页面里。 */
  const [publishError, setPublishError] = useState('');
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  /* FX-2237ac：测试页的模拟状态放到页面级 —— 圆形预览固定在顶部，下面的控件单独滚动。 */
  const [simAod, setSimAod] = useState(false);
  /* 2026-12-14（站长）：预览时间默认用手机当前时间（不是写死的 10:24）。 */
  const [simMinutes, setSimMinutes] = useState(() => {
    const d = new Date();
    return d.getHours() * 60 + d.getMinutes();
  });
  const [simSceneId, setSimSceneId] = useState('daily');
  const [simRandomValues, setSimRandomValues] = useState<Record<string, number> | null>(null);
  const [handles, setHandles] = useState(true);
  /* FX-2309：底栏按网页简易编辑器同一节奏自动收起/出现（下滑收起、上滑或停下 240ms 出现）。 */
  const [footerHidden, setFooterHidden] = useState(false);
  const footerHiddenRef = useRef(false);
  const footerShown = useSharedValue(1);
  const lastScrollY = useRef(0);
  const footerTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showFooter = useCallback((animate = true) => {
    if (!footerHiddenRef.current) return;
    footerHiddenRef.current = false;
    setFooterHidden(false);
    footerShown.value = withTiming(1, {duration: motionMs(animate ? dur.normal : 0)});
  }, [footerShown]);
  const hideFooter = useCallback(() => {
    if (footerHiddenRef.current) return;
    footerHiddenRef.current = true;
    setFooterHidden(true);
    footerShown.value = withTiming(0, {duration: motionMs(dur.normal)});
  }, [footerShown]);
  const onBodyScroll = useCallback((event: any) => {
    const y = Math.max(0, Number(event?.nativeEvent?.contentOffset?.y) || 0);
    const dy = y - lastScrollY.current;
    lastScrollY.current = y;
    if (dy > 6) hideFooter();
    else if (dy < -6) showFooter();
    if (footerTimer.current) clearTimeout(footerTimer.current);
    footerTimer.current = setTimeout(() => showFooter(), 240);
  }, [hideFooter, showFooter]);
  useEffect(() => {
    /* 换页时底栏必须回来（网页 renderWizard 同样清掉 is-foot-hidden）。 */
    lastScrollY.current = 0;
    showFooter(false);
    return () => {
      if (footerTimer.current) clearTimeout(footerTimer.current);
    };
  }, [step, showFooter]);
  const footerStyle = useAnimatedStyle(() => ({
    opacity: footerShown.value,
    transform: [
      {translateY: (1 - footerShown.value) * 76},
      {scale: 0.96 + footerShown.value * 0.04},
    ],
  }));
  /* 每 30 秒对齐一次：跨分钟后预览与「现在几点」一起更新（秒不实时）。 */
  const [clockTick, setClockTick] = useState(() => Date.now());
  const [fontOpen, setFontOpen] = useState(false);
  const [fonts, setFonts] = useState<FontEntry[]>([]);
  const [fontsLoading, setFontsLoading] = useState(false);
  const [fontProgress, setFontProgress] = useState<Record<string, number | null>>({});
  const [fontApplying, setFontApplying] = useState('');
  const [officialFontOpen, setOfficialFontOpen] = useState(false);
  const [fontScope, setFontScope] = useState<'light' | 'aod'>('light');
  /* FX-2237：壁纸明暗（自动配色）与「上一次的壁纸签名」，换壁纸时重算。 */
  const [wallpaperTone, setWallpaperTone] = useState<WallpaperTone>('dark');
  /* FX-2628：壁纸长宽比（让 zoom<1 缩放预览与引擎/发布同一张几何，不把非方图裁成小方块）。 */
  const [photoAspect, setPhotoAspect] = useState<number | null>(null);
  useEffect(() => {
    const uri = design?.backgroundImage;
    if (!uri) {
      setPhotoAspect(null);
      return;
    }
    let alive = true;
    try {
      Image.getSize(
        uri,
        (w, h) => {
          if (alive && w > 0 && h > 0) setPhotoAspect(w / h);
        },
        () => {},
      );
    } catch {
      /* 拿不到尺寸时沿用 1:1 cover，不阻断编辑 */
    }
    return () => {
      alive = false;
    };
  }, [design?.backgroundImage]);

  const latest = useRef<{design: EditorDesign | null; step: StepId}>({design: null, step: 'model'});
  /* renderCoverB64 定义在 previewUri state 之前，用 ref 取当前引擎预览图（避免 TDZ）。 */
  const previewUriRef = useRef<string | null>(null);
  const leavingRef = useRef(false);
  /* 静态层烘焙：只有引擎预览图拿不到时才兜底截图（正常路径不再走原生截图）。 */
  const staticArt = useStaticArtwork(design);

  /* FX-2237bd：第一帧真正上屏之后再记一步 ——
     有这条却崩 = 「挂上去了、之后才崩」；没有这条 = 「渲染/挂载时就崩」。 */
  useEffect(() => {
    mark('wizard:ui:ready');
  }, []);

  /* ---------------- 载入草稿 ---------------- */
  useEffect(() => {
    mark('wizard:load:start');
    let alive = true;
    (async () => {
      setLoadError('');
      const id = route.params?.designId;
      /* FX-2237u：官方导入的简易工程先吃内存，超大字体帧/背景不必等 AsyncStorage。 */
      const pending = id ? takePendingSimpleDesign(id) : null;
      mark('wizard:load:getDraft');
      const draft = pending ? null : (id ? await getDraft(id).catch(() => null) : null);
      const tooBig = takeDraftTooBig();
      mark('wizard:load:draft-ok');
      if (!alive) return;
      /* 2026-12-16（站长：草稿退出重进变成默认形态）：
         有 designId 却读不到原稿时，绝不能塞一份全新的默认稿进去——那会在 900ms 后自动保存、
         把原稿覆盖成默认稿。这里只报错，保持 design=null（不触发任何保存）。 */
      if (id && !pending && !draft) {
        const message = tooBig
          ? '这份草稿是旧版存法、太大读不出来，请重新导入一次'
          : '这份草稿没有读到（可能还在写入或本机存储暂时不可用），请返回创作中心重试。';
        setLoadError(message);
        if (tooBig) toast.show(message, 'err');
        return;
      }
      const baseRaw = pending ?? draft?.design ?? createBlankDesign(bleSession.connected?.target?.id);
      /* 官方导入的草稿 targetId 可能是 W336 这类硬件码，先收敛成 App 的机型 id。 */
      const rawAod = baseRaw.aod;
      /* 如实保留草稿里的息屏模式与图层（follow/custom 不再在载入时被强制改写）。 */
      const base = {
        ...baseRaw,
        targetId: normalizeTargetId(baseRaw.targetId),
        aod: rawAod && Array.isArray(rawAod.layers)
          ? rawAod
          : {
              mode: 'custom' as const,
              backgroundColor: rawAod?.backgroundColor || '#000000',
              layers: [],
            },
      };
      setDesign(base);
      mark('wizard:load:ok');
      const wantedRaw = (route.params?.startStep || (pending ? 'style' : draft?.wizardStep) || 'model') as StepId;
      const wanted = WIZARD_STEPS.some(s => s.id === wantedRaw) ? wantedRaw : 'model';
      setStep(wanted);
      const visibleIds = visibleSteps(Boolean(targetById(base.targetId)?.mip)).map(s => s.id);
      const wantedAt = Math.max(0, visibleIds.indexOf(wanted));
      setReached(new Set(visibleIds.slice(0, wantedAt + 1)));
      const draftTime = draft?.updatedAt ? new Date(draft.updatedAt) : null;
      setSavedAt(draftTime && !Number.isNaN(draftTime.getTime()) ? draftTime : new Date());
      /* 首帧之后 800ms 还在，说明画布真的挂住了。 */
      setTimeout(() => mark('wizard:render-ok'), 800);
    })();
    return () => {
      alive = false;
    };
  }, [route.params?.designId, route.params?.startStep]);

  useEffect(() => {
    latest.current = {design, step};
  }, [design, step]);

  useEffect(() => {
    const timer = setInterval(() => setClockTick(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  /* 2026-12-15（站长：一进第 8 步时间/样式就错）：进入「测试」时把模拟时间对齐手机当前时间，
     清掉上一次停留留下的随机读数/场景；之后在这一步里拖滑杆、点随机填充才由用户控制。 */
  useEffect(() => {
    if (step !== 'publish') return;
    const d = new Date();
    setSimMinutes(d.getHours() * 60 + d.getMinutes());
    setSimSceneId('daily');
    setSimRandomValues(null);
  }, [step]);

  /* 息屏元素步骤默认选中第一块：第 7 步点开就能直接改，而不是先让用户猜要点哪块。 */
  useEffect(() => {
    if (!design) return;
    if (step !== 'aodStyle' && step !== 'aodElements') return;
    if (selectedAod && design.aod.layers.some(l => l.id === selectedAod)) return;
    const first = design.aod.layers[0];
    if (first) setSelectedAod(first.id);
  }, [design, step, selectedAod]);

  /* 装没装到手表：由设备页（真正写完 BLE 之后）落的标记决定；只用于「已装到手表」提示。 */
  useFocusEffect(
    useCallback(() => {
      let alive = true;
      const id = route.params?.designId || design?.id;
      if (!id) return () => { alive = false; };
      void kv.get<string>(`installed:design:${id}`)
        .then(v => {
          if (alive) setInstalled(Boolean(v));
        })
        .catch(() => {});
      return () => {
        alive = false;
      };
    }, [route.params?.designId, design?.id]),
  );

  /* FX-2237：壁纸明暗 —— 纯色/渐变按同一公式算；照片走原生平均亮度（Android）。
     只要壁纸变化就重算，并且**只重刷仍带 autoContrast 的层**（手改过颜色的不覆盖）。 */
  const wallpaperKey = design
    ? [
        design.palette?.[0] || '',
        design.palette?.[1] || '',
        design.backgroundImage ? `${design.backgroundImage.length}:${design.backgroundImage.slice(0, 64)}` : '',
        design.backgroundGradient?.enabled
          ? `${design.backgroundGradient.from}/${design.backgroundGradient.to}`
          : '',
      ].join('|')
    : '';

  useEffect(() => {
    if (!design) return;
    let alive = true;
    void readWallpaperTone(design).then(tone => {
      if (alive) setWallpaperTone(tone);
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wallpaperKey]);

  useEffect(() => {
    setDesign(current => (current ? recolorAutoLayers(current, wallpaperTone) : current));
  }, [wallpaperTone]);

  /* 重新打开带「上传字体」的草稿：先把本地字体注册成原生字体，预览才不会退回系统族。 */
  useEffect(() => {
    if (!design) return;
    const uploaded = [...design.layers, ...design.aod.layers].filter(
      layer => layer.fontSource === 'upload' && layer.fontFamily && layer.fontFile,
    );
    for (const layer of uploaded) {
      void loadNativeFont(String(layer.fontFamily), String(layer.fontFile));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [design?.id]);

  /* 草稿里选了开源图标库图标（bs-/ph- 等）：冷启动先把绘制数据从图标库取回注册，
     否则画布上找不到 paint 会退回默认 Tabler 字形。 */
  useEffect(() => {
    if (!design) return;
    let alive = true;
    void ensureSlotIconPaints(design).then(added => {
      if (alive && added > 0) setIconPaintTick(tick => tick + 1);
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [design?.id, design?.layers, design?.aod?.layers]);


  /* ---------------- 自动存草稿（含离开页面时补存） ---------------- */
  useEffect(() => {
    if (!design) return;
    /* FX-2237bh：拖滑块/打字时不要每 450ms 就整份序列化一次，900ms 足够「几乎不丢」。 */
    const timer = setTimeout(() => {
      void saveDraft(draftOf(design, step)).then(() => setSavedAt(new Date())).catch(() => {});
    }, 900);
    return () => clearTimeout(timer);
  }, [design, step]);

  useEffect(
    () => () => {
      const {design: d, step: s} = latest.current;
      if (d) void saveDraft(draftOf(d, s)).catch(() => {});
    },
    [],
  );

  /** 亮屏最新画布 → 封面。不可用时退回当前引擎预览 / 原生截图（仍不拿息屏或选中层的图）。 */
  const renderCoverB64 = async (): Promise<string | undefined> => {
    const cur = latest.current.design ?? design;
    try {
      if (cur) {
        const built = await buildWizardPayload(cur, Math.max(466, canvasSize * 2), {aod: false});
        if (built) {
          const out = await renderDesignPreview(built.payload);
          const comma = out.dataUrl.indexOf(',');
          if (comma >= 0) return out.dataUrl.slice(comma + 1);
        }
      }
    } catch {
      /* 引擎不可用 ⇒ 退回当前预览 / 原生截图。 */
    }
    const fallbackPreview = previewUriRef.current;
    if (fallbackPreview) {
      const comma = fallbackPreview.indexOf(',');
      return comma >= 0 ? fallbackPreview.slice(comma + 1) : fallbackPreview;
    }
    return staticArt.capture();
  };

  const persistDraft = useCallback(
    async (notify = false, withCover = false) => {
      const cur = latest.current.design ?? design;
      if (!cur) return;
      let next = cur;
      if (withCover) {
        const b64 = await renderCoverB64();
        if (b64) {
          next = {...cur, coverUri: `data:image/png;base64,${b64}`};
          latest.current = {...latest.current, design: next};
          setDesign(next);
        }
      }
      await saveDraft(draftOf(next, latest.current.step));
      setSavedAt(new Date());
      if (notify) toast.show('已保存到草稿', 'ok');
    },
    [design, staticArt, toast],
  );

  /** 关闭/返回工程前：先把**当前亮屏画布**写成封面并落盘，再离开。 */
  const leaveEditor = useCallback(async () => {
    leavingRef.current = true;
    await persistDraft(false, true).catch(() => {});
    if (route.params?.fromCreate) nav.navigate('Tabs', {screen: 'Create'});
    else nav.goBack();
  }, [persistDraft, nav, route.params]);

  /* 任何返回路径（含 iOS 侧滑/手势）都先刷新封面，再真正离开。 */
  useEffect(() => {
    const unsub = (nav as any).addListener('beforeRemove', (event: any) => {
      if (leavingRef.current) return;
      event.preventDefault();
      leavingRef.current = true;
      void persistDraft(false, true).finally(() => nav.dispatch(event.data.action));
    });
    return () => { try { unsub(); } catch { /* 老导航版本无返回值 */ } };
  }, [nav, persistDraft]);

  /* ---------------- 编辑：统一走这一份数据 ---------------- */
  /* 2026-12-15：与网页 markImportEdited 同口径 —— 用户一改就退出「官方源包原件直出」，
     改完的稿子仍按源稿快照叠加改动编译（不再从简化图层模型重造整表）。 */
  const markEdited = (next: EditorDesign): EditorDesign => {
    const meta = (next as Record<string, any>).importMeta;
    if (!meta || meta.verbatimConfig !== true) return next;
    return {...next, importMeta: {...meta, verbatimConfig: false}} as EditorDesign;
  };

  const commit = useCallback(
    (next: EditorDesign) => {
      if (design) {
        setHistory(h => [...h, design].slice(-HISTORY));
        setFuture([]);
      }
      setDesign({...markEdited(next), updatedAt: new Date().toISOString()});
    },
    [design],
  );

  /**
   * 2026-12-15（站长）：「第 5 步只应该显示息屏壁纸（默认纯黑）。
   * 用户点『跟随亮屏』之后，再把亮屏元素铺到息屏上。」
   * 所以这里不再自动镜像；只有用户主动点「跟随亮屏」才复制（同 id = 覆盖，样式一起带过去）。
   */
  const followLightInAod = useCallback(() => {
    if (!design) return;
    if (!design.layers.length) {
      toast.show('亮屏还没有元素，先在第 3 步放上内容', 'normal');
      return;
    }
    const layers = design.layers.map(layer => ({...layer}));
    commit({...design, aod: {...design.aod, mode: 'custom', layers}});
    setSelectedAod(layers[0]?.id ?? null);
    toast.show('已把亮屏元素铺到息屏，之后可以单独调', 'ok');
  }, [design, commit, toast]);


  const fixLayoutNow = useCallback((scope: 'light' | 'aod') => {
    if (!design) return;
    const next = fixLayout(design, scope);
    commit(next);
    toast.show('已一键修复：越界 / 重叠 / 重复时间', 'ok');
  }, [design, commit, toast]);

  const patchDesign = useCallback(
    (patch: Partial<EditorDesign>) => {
      if (!design) return;
      setHistory(h => [...h, design].slice(-HISTORY));
      setFuture([]);
      setDesign({...markEdited({...design, ...patch} as EditorDesign), updatedAt: new Date().toISOString()});
    },
    [design],
  );

  const patchLayer = useCallback(
    (id: string, patch: Partial<Layer>, scope: 'light' | 'aod', record: boolean) => {
      /* 2026-12-15（站长：加前景图/后景图后显示空白/回退）：相册选图是异步回调，
         旧闭包里的 design 是**加图层之前**的旧快照 —— patch 打上去就把新图层冲没了。
         统一从 latest.current.design 取最新一份，并同步回写到 ref。 */
      const cur = latest.current.design ?? design;
      if (!cur) return;
      /* FX-2237：手动改颜色/阴影 ⇒ 这一层退出「自动对比色」，换壁纸不再覆盖它（网页同一规则）。 */
      const nextPatch = !('autoContrast' in patch) && clearsAutoContrast(patch)
        ? {...patch, autoContrast: false}
        : patch;
      if (record) {
        setHistory(h => [...h, cur].slice(-HISTORY));
        setFuture([]);
      }
      const apply = (layers: Layer[]) => layers.map(l => (l.id === id ? {...l, ...nextPatch} : l));
      const nextDesign = markEdited(
        scope === 'aod'
          ? {...cur, aod: {...cur.aod, layers: apply(cur.aod.layers)}}
          : {...cur, layers: apply(cur.layers)},
      );
      const stamped = {...nextDesign, updatedAt: new Date().toISOString()};
      latest.current = {...latest.current, design: stamped};
      setDesign(stamped);
    },
    [design],
  );

  const undo = () => {
    const prev = history[history.length - 1];
    if (!prev || !design) return;
    setHistory(h => h.slice(0, -1));
    setFuture(f => [design, ...f].slice(0, HISTORY));
    setDesign(prev);
  };

  const redo = () => {
    const nextDesign = future[0];
    if (!nextDesign || !design) return;
    setFuture(f => f.slice(1));
    setHistory(h => [...h, design].slice(-HISTORY));
    setDesign(nextDesign);
  };

  const addLayer = (kind: LayerKind, extra?: Partial<Layer>): Layer => {
    const base: Layer = {...makeLayer(kind, design ? design.layers.length + 1 : 1), ...extra};
    /* FX-2237：新组件按壁纸明暗自动给黑/白 + 阴影（网页 FX-1975 同一规则）；
       用户显式传了颜色时尊重用户。 */
    const toned = !extra?.color && !extra?.textGradient?.enabled ? withAutoContrast(base, wallpaperTone) : base;
    /* FX-2178 / FX-2237：自动避开已有元素 + 保证落在圆内。 */
    const layer: Layer = design ? placeLayer(design.layers, toned) : toned;
    if (!design) return layer;
    if (SINGLETON_KINDS.includes(kind) && design.layers.some(l => l.kind === kind)) {
      toast.show('这个元素只能有一个', 'normal');
      return design.layers.find(l => l.kind === kind) as Layer;
    }
    commit({...design, layers: [...design.layers, layer]});
    setSelectedLight(layer.id);
    if (kind === 'time') {
      toast.show('时间加好了，下一步能改样式', 'normal');
    } else if (kind === 'date') {
      toast.show('日期加好了，下一步能改样式', 'normal');
    }
    return layer;
  };

  /**
   * 2026-12-14（站长）：时间必须「时 / 分（/ 秒）/ 冒号」一次性加好 ——
   * 以前连续调用 addLayer 三次，每次都基于同一份 `design` 快照提交，前两块会被后一次覆盖，
   * 结果只剩冒号；再点一次又把上一块冒号留在画面里（看起来像被烘焙）。
   * 这里同一笔 commit 全部写入；已存在的同类（时/分/秒）跳过，冒号复用已有的那块。
   */
  const addLayers = (entries: {kind: LayerKind; extra?: Partial<Layer>}[]) => {
    if (!design || !entries.length) return;
    let layers = design.layers;
    /* 拆分布局时把旧的"整段时间"层移除，避免整段 + 拆分两份叠在一起。 */
    if (entries.some(e => e.kind === 'hours')) layers = layers.filter(l => l.kind !== 'time');
    const added: Layer[] = [];
    const splitTime = entries.some(e => e.kind === 'hours');
    for (const entry of entries) {
      const kind = entry.kind;
      if (kind !== 'text' && layers.some(l => l.kind === kind)) continue;
      if (kind === 'text' && entry.extra?.textLocked && layers.some(l => l.textLocked && l.text === entry.extra?.text)) continue;
      const base: Layer = {...makeLayer(kind, layers.length + 1), ...entry.extra};
      const toned = !entry.extra?.color && !entry.extra?.textGradient?.enabled ? withAutoContrast(base, wallpaperTone) : base;
      /* 拆分时间不用「找空位」算法（它会把时/分/冒号挤成一坨），而是同一行按字形宽度排。 */
      const placed = splitTime ? toned : placeLayer(layers, toned);
      added.push(placed);
      layers = [...layers, placed];
    }
    if (!added.length) {
      toast.show('时间已经放好了，点它就能改样式', 'normal');
      return;
    }
    if (splitTime) layers = layoutSplitTimeRow(layers);
    commit({...design, layers});
    setSelectedLight(splitTime ? (added.find(l => l.kind === 'hours')?.id ?? added[0].id) : added[added.length - 1].id);
  };

  const removeLayer = (scope: 'light' | 'aod', id: string) => {
    if (!design) return;
    const source = scope === 'aod' ? design.aod.layers : design.layers;
    const one = source.find(l => l.id === id);
    if (one?.locked) {
      toast.show('先解锁再删除', 'normal');
      return;
    }
    if (scope === 'aod') {
      if (selectedAod === id) setSelectedAod(null);
      commit({...design, aod: {...design.aod, layers: design.aod.layers.filter(l => l.id !== id)}});
    } else {
      if (selectedLight === id) setSelectedLight(null);
      /* 删亮屏元素时把同 id 的息屏覆盖一起删 —— 否则它会以「息屏专属组件」的身份复活。 */
      const aod = design.aod.mode === 'custom'
        ? {...design.aod, layers: design.aod.layers.filter(l => l.id !== id)}
        : design.aod;
      commit({...design, layers: design.layers.filter(l => l.id !== id), aod});
    }
  };

  const moveLayer = (scope: 'light' | 'aod', id: string, dir: -1 | 1) => {
    if (!design) return;
    const source = scope === 'aod' ? design.aod.layers : design.layers;
    const i = source.findIndex(l => l.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= source.length) return;
    const list = source.slice();
    [list[i], list[j]] = [list[j], list[i]];
    if (scope === 'aod') commit({...design, aod: {...design.aod, layers: list}});
    else commit({...design, layers: list});
  };

  const toggleVisible = (scope: 'light' | 'aod', id: string) => {
    if (!design) return;
    const source = scope === 'aod' ? design.aod.layers : design.layers;
    const one = source.find(l => l.id === id);
    if (!one) return;
    patchLayer(id, {visible: !one.visible}, scope, true);
  };

  const addAodLayer = (kind: LayerKind) => {
    if (!design) return;
    if (design.aod.layers.some(l => l.kind === kind)) {
      toast.show('这个元素只能有一个', 'normal');
      return;
    }
    /* 息屏从亮屏同款开始（同一个字体/字号/颜色/id）—— 同 id 是「覆盖」，不会多出一层。 */
    const fromLight = design.layers.find(l => l.kind === kind);
    const layer: Layer = fromLight
      ? {...fromLight}
      : {
          ...makeLayer(kind, design.aod.layers.length + 1),
          id: `aod-${kind}-${Date.now()}`,
          ...contrastDefaults('dark'),
          autoContrast: false,
        };
    commit({...design, aod: {...design.aod, mode: 'custom', layers: [...design.aod.layers, layer]}});
    setSelectedAod(layer.id);
  };

  /* 换机型只换目标；网页 wizardPickModel 不缩放字号、不重排元素。
     所有机型都是 1:1 方屏，画布大小固定，机型只影响导出分辨率/有无息屏。 */
  const changeModel = (patch: Partial<EditorDesign>) => {
    patchDesign(patch);
  };

  /* FX-2237aq：编辑器内的手机返回键只回上一层，绝不退出软件。
     （发布页 → 回到模拟；其它步骤 → 关闭编辑器回创作中心/上一页。） */
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (publishOpen) {
        setPublishOpen(false);
        return true;
      }
      if (nav.canGoBack()) {
        void leaveEditor();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [publishOpen, nav, leaveEditor]);

  /* ---------------- 步骤与硬闸 ---------------- */
  const target = design ? targetById(design.targetId) : null;
  const mip = Boolean(target?.mip);
  const steps = useMemo(() => visibleSteps(mip), [mip]);
  const stepIds = steps.map(s => s.id);
  const at = Math.max(0, stepIds.indexOf(step));
  const current = steps[at] ?? steps[0];

  useEffect(() => {
    if (design && !stepIds.includes(step)) {
      setStep((stepIds[0] ?? 'model') as StepId);
    }
  }, [design, step, stepIds]);

  const hasTime = Boolean(
    design?.layers.some(l => l.kind === 'time' || l.kind === 'hours' || l.kind === 'minutes'),
  );

  const check = (id: StepId): {ok: boolean; message: string} =>
    checkStep(id, {hasModel: Boolean(target), hasTime});

  const go = (id: StepId) => {
    setPublishOpen(false);
    /* FX-2322：换步骤当帧就把预览亮/息屏切换复位，不再先用上一步的切换态渲染一帧。 */
    setPreviewAod(null);
    if (id === 'publish') {
      /* FX-2322：进入测试页的第一步就用手机当前时间/默认场景，不再先用上一页留下的旧模拟值渲染一帧。 */
      const d = new Date();
      const mins = d.getHours() * 60 + d.getMinutes();
      setSimMinutes(d.getHours() * 60 + d.getMinutes());
      setSimSceneId('daily');
      setSimRandomValues(null);
      /* FX-2622：第 7 步停留时已按同一份默认值预渲染第 8 步；命中就直接带上，避免先用矢量兜底画一帧再换引擎图。 */
      const pf = publishPrefetchRef.current;
      if (design && pf && pf.designId === design.id) {
        const expected = previewKeyOf({
          design,
          stepId: 'publish',
          bgKey: '',
          bgOnlyPreview: false,
          stageAod: simAod,
          previewOverride: false,
          editingLayer: null,
          canvasSize: canvasSizeOfStep('publish', width),
          previewMinutes: mins,
          sceneValues: simulationValuesOf('daily', null),
        });
        if (pf.key === expected) setPreviewResult({key: pf.key, uri: pf.uri});
      }
    }
    setStep(id);
    setReached(prev => {
      if (prev.has(id)) return prev;
      const nextSet = new Set(prev);
      nextSet.add(id);
      return nextSet;
    });
    if (id === 'style' && design && !selectedLight) setSelectedLight(design.layers[0]?.id ?? null);
    if (id === 'aodStyle' && design && !selectedAod) setSelectedAod(design.aod.layers[0]?.id ?? null);
  };

  const next = nextStepId(step, mip, 1);
  const prev = nextStepId(step, mip, -1);

  /* 画布边长：编辑步骤更小（给右侧动作按钮留位置）。只依赖宽度与步骤。
     2026-12-14（站长）：「第 4 步调好样式、去第 5 步字体突然变大」——
     第 5 步（息屏壁纸）以前不在这一档，画布从 236 跳到 280，整块预览连字号一起被放大。
     现在息屏壁纸与样式步骤同一档。 */
  const canvasSize = Math.min(
    width - space.screenPadding * 2 - space.m,
    ['elements', 'style', 'aodBackground', 'aodElements', 'aodStyle'].includes(step) ? 236 : 280,
  );

  /**
   * FX-2206（站长 2026-12-12）：「照片拖动非常卡，而且 1 倍时完全拖不动。」
   *
   * 根因：旧实现 runOnJS(true)，每个指针帧都要 setState 重绘整块 SVG 画布。
   * 现在手势跑在 UI 线程，直接拖一张 Animated.Image；松手才写回 design。
   * 1 倍时没有可移动的余量 ⇒ 起手先补一点缩放（1.2×，给 10% 行程），再开始拖。
   */
  const photoX = useSharedValue(design?.backgroundX ?? 0);
  const photoY = useSharedValue(design?.backgroundY ?? 0);
  const photoZoom = useSharedValue(design?.backgroundZoom ?? 1);
  const photoBaseX = useSharedValue(0);
  const photoBaseY = useSharedValue(0);
  const photoBaseZ = useSharedValue(1);
  const photoDragging = useSharedValue(0);
  /* FX-2237bd：画布尺寸以前放在 React ref 里、被 worklet 读取 ——
     ref 被 worklet 捕获后又在渲染里改 `.current`，在 iOS 上是会跨 JSI 抛错的那类写法。
     改成共享值（在 effect 里同步），worklet 只读共享值。 */
  const canvasSizeSV = useSharedValue(236);
  const photoEnabled = step === 'background' && Boolean(design?.backgroundImage);
  /* FX-2322：与第 3 步矢量画布、引擎预览、打包同一倍率（用户新选照片 1.15，导入官方壁纸保持源倍率）。 */
  const photoOverscanFactor = design && simpleBackgroundOverscan(design) > 1 ? PHOTO_OVERSCAN : 1;

  useEffect(() => {
    canvasSizeSV.value = canvasSize;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvasSize, canvasSizeSV]);

  /* 面板上的滑杆改了缩放/位置 ⇒ 同步给 UI 线程的共享值（拖动中不打断） */
  useEffect(() => {
    if (photoDragging.value) return;
    photoX.value = design?.backgroundX ?? 0;
    photoY.value = design?.backgroundY ?? 0;
    photoZoom.value = design?.backgroundZoom ?? 1;
  }, [design?.backgroundX, design?.backgroundY, design?.backgroundZoom, photoDragging, photoX, photoY, photoZoom]);

  const commitPhoto = useCallback(
    (x: number, y: number, z: number) => {
      patchDesign({backgroundX: x, backgroundY: y, backgroundZoom: z});
    },
    [patchDesign],
  );

  const photoGesture = useMemo(
    () =>
      Gesture.Simultaneous(
        Gesture.Pan()
          .enabled(photoEnabled)
          .onBegin(() => {
            photoDragging.value = 1;
            /* 2026-12-15：不再「一上手先放大到 1.2」（那一下就是拖动开始时的跳/卡）。
               照片始终多留 15% 余量（PHOTO_OVERSCAN），所以 1 倍也能直接拖。 */
            photoBaseX.value = photoX.value;
            photoBaseY.value = photoY.value;
            photoBaseZ.value = photoZoom.value;
          })
          .onUpdate(e => {
            const size = Math.max(1, canvasSizeSV.value);
            const lim = Math.max(0, (photoBaseZ.value * photoOverscanFactor - 1) / 2);
            const nx = photoBaseX.value + e.translationX / size;
            const ny = photoBaseY.value + e.translationY / size;
            photoX.value = Math.min(lim, Math.max(-lim, nx));
            photoY.value = Math.min(lim, Math.max(-lim, ny));
          })
          .onEnd(() => {
            photoDragging.value = 0;
            runOnJS(commitPhoto)(photoX.value, photoY.value, photoZoom.value);
          }),
        Gesture.Pinch()
          .enabled(photoEnabled)
          .onBegin(() => {
            photoDragging.value = 1;
            photoBaseZ.value = photoZoom.value;
            photoBaseX.value = photoX.value;
            photoBaseY.value = photoY.value;
          })
          .onUpdate(e => {
            // FX-2628：壁纸缩放不夹 1–2.25（站长要无界放大缩小）；只拒绝非正数。
            const z = photoBaseZ.value * e.scale;
            if (z > 0 && z !== Infinity) {
              photoZoom.value = z;
              const lim = Math.max(0, (z * photoOverscanFactor - 1) / 2);
              photoX.value = Math.min(lim, Math.max(-lim, photoBaseX.value));
              photoY.value = Math.min(lim, Math.max(-lim, photoBaseY.value));
            }
          })
          .onEnd(() => {
            photoDragging.value = 0;
            runOnJS(commitPhoto)(photoX.value, photoY.value, photoZoom.value);
          }),
      ),
    [commitPhoto, photoEnabled, photoOverscanFactor, photoBaseX, photoBaseY, photoBaseZ, photoDragging, photoX, photoY, photoZoom],
  );

  /* 拖动中的照片：整张贴到圆形画布里，跟手的是它，不是整块 SVG。
     FX-2237aw：worklet 里出错在 iOS 上会跨 JSI 直接 abort，这里兜一层（出错就退回不动）。
     2026-12-15（站长）：「壁纸拖动非常卡。」旧实现每帧改 width/height/left/top ——
     那是**布局属性**，每帧都要重新排版；现在只动 transform（translate + scale），
     走合成层，拖动不再触发排版。 */
  const photoStyle = useAnimatedStyle(() => {
    try {
      const size = canvasSizeSV.value;
      return {
        transform: [
          {translateX: photoX.value * size},
          {translateY: photoY.value * size},
          {scale: photoZoom.value * photoOverscanFactor},
        ],
      };
    } catch {
      return {};
    }
  });

  /* ---------------- 编译 / 导出 / 安装 / 发布 ---------------- */
  const compileCurrent = async (model?: PublishModel | null): Promise<{bytes: Uint8Array; sha256: string; magic: string; packageZip?: Uint8Array}> => {
    if (!design) throw new Error('没有设计稿');
    const targetId = model?.targetId || design.targetId;
    await prepareDesignFonts(design, () => {});
    beginDownloadProgress('正在打包表盘…', null);
    setCompilePercent(0);
    try {
      const result = await compileSimpleDesign({...design, targetId}, targetId, (ratio, stage) => {
        setCompilePercent(typeof ratio === 'number' ? ratio : null);
        updateDownloadProgress(ratio, stage || '正在打包表盘…');
      });
      await files.savePackage(design.id, result.bytes);
      await kv.set(`package:target:${design.id}`, targetId);
      /* 2026-12-14：记下名字（离线中心会显示，而不是一串 id）。 */
      await rememberPackage({id: design.id, name: String((design as any).name || ''), coverUrl: design.coverUri, targetId}).catch(() => {});
      void enforceCacheLimit(undefined, {keepId: design.id}).catch(() => {});
      endDownloadProgress();
      setCompilePercent(null);
      setCompiledBin({bytes: result.bytes, targetId, magic: result.magic, sha256: result.sha256, packageZip: result.packageZip});
      if (model) setCompiledModel(model);
      return result;
    } catch (error) {
      hideDownloadProgress();
      setCompilePercent(null);
      throw error;
    }
  };

  /**
   * FX-2192：简易编辑器的「官方字库」也走**同一个弹窗**（OfficialFontPicker），
   * 选中后把整帧写到当前文字层（`layer.officialFont.frames`），画布按帧显示，不再跳完整编辑器。
   */
  /**
   * FX-2209：上传字体不再是「打开同一张开源列表」——
   * 真正选本机 TTF/OTF，复制到 App 目录、注册进引擎，然后落到当前选中元素。
   * 编译时 prepareDesignFonts 会从这个本地文件再注册一次（BIN 里就是真字体）。
   */
  const pickUploadFont = async (scopeOverride?: 'light' | 'aod') => {
    const scope = scopeOverride || fontScope;
    const uploadTarget = scope === 'aod' ? selectedAod : selectedLight;
    /* FX-2237ab：没选中文字元素时以前会「看起来应用成功」但什么都没改；现在先说清楚。 */
    if (!uploadTarget) {
      toast.show('先在画布上点一个文字元素，再上传字体', 'err');
      return;
    }
    try {
      const [picked] = await pick({
        /* Android 的文档选择器对 UTI 不敏感；加 *.* 保证一定能打开，再按扩展名校验。
           iOS 仍认 public.truetype-font / public.opentype-font。 */
        type: ['public.truetype-font', 'public.opentype-font', 'font/ttf', 'font/otf', 'application/x-font-ttf', '*/*'],
        mode: 'import',
      } as any);
      if (!picked) return;
      const lower = String(picked.name || '').toLowerCase();
      if (!/\.(ttf|otf)$/.test(lower)) {
        toast.show('只支持 TTF / OTF 字体文件', 'err');
        return;
      }
      let localUri = String(picked.uri || '');
      try {
        const copies = await keepLocalCopy({
          files: [{uri: picked.uri, fileName: picked.name || 'uploaded.ttf'}],
          destination: 'documentDirectory',
        });
        const copy = copies[0];
        if (copy && copy.status === 'success' && copy.localUri) localUri = copy.localUri;
      } catch {
        /* 有些机型 keepLocalCopy 失败：直接用选择器给的 uri 读（content:// 用 RNFS 读不了时下面会报真实错误）。 */
      }
      const path = localUri.replace(/^file:\/\//, '');
      if (!(await RNFS.exists(path))) throw new Error('字体文件读不到（请换一个文件管理器再选一次）');
      const family = String(picked.name || 'Uploaded')
        .replace(/\.(ttf|otf)$/i, '')
        .trim()
        .slice(0, 40) || 'Uploaded';
      const b64 = await RNFS.readFile(path, 'base64');
      if (!b64) throw new Error('字体文件是空的');
      await registerFont(family, 400, decodeBase64(b64));
      /* 预览用原生 FontLoader 注册同一份字节；失败就如实说（装表仍用真字体）。 */
      const previewOk = await loadNativeFont(family, localUri);
      patchLayer(
        uploadTarget,
        {fontFamily: family, fontFile: localUri, fontSource: 'upload', autoContrast: false},
        scope,
        true,
      );
      toast.show(previewOk ? `已应用字体：${family}` : `已应用字体：${family}（预览暂用近似字形，表盘会用真字体）`, 'ok');
    } catch (e) {
      if (isErrorWithCode(e) && e.code === errorCodes.OPERATION_CANCELED) return;
      toast.show(e instanceof Error ? `上传字体失败：${e.message}` : '上传字体失败', 'err');
    }
  };

  const applyOfficialFontToLayer = async (item: {id: string; name?: string; kind?: string}) => {
    const scope = fontScope;
    const target = scope === 'aod' ? selectedAod : selectedLight;
    if (!target) {
      toast.show('先在画布上选一个文字部件', 'err');
      return;
    }
    const frames = await readOfficialFontFrames(item.id);
    if (!frames.ok) {
      toast.show(frames.message, 'err');
      return;
    }
    const first = frames.frames[0];
    const kind = String(item.kind || frames.kind || 'digits');
    /* FX-2237bk：字形不全时（一套字模只有 N 帧）说清楚 —— 以前只看到「有的数字变了有的没变」。 */
    const coverage = frames.frames.length;
    if (/digit/i.test(kind) && coverage > 0 && coverage < 10) {
      toast.show(`这套字模只有 ${coverage} 个字形，其余数字会退回系统字体`, 'normal');
    }
    patchLayer(
      target,
      {
        officialFont: {
          id: item.id,
          kind,
          name: item.name || frames.name || '官方字模',
          w: first?.w ?? 0,
          h: first?.h ?? 0,
          frames: frames.frames,
        },
        fontFamily: undefined,
        fontFile: undefined,
        fontId: item.id,
      } as any,
      scope,
      true,
    );
    toast.show(`已应用官方字模：${item.name || frames.name || ''}`, 'ok');
  };

  const openOpenFontSheet = () => {
    setFontOpen(true);
    setFontsLoading(true);
    void listFonts()
      .then(setFonts)
      .catch(() => setFonts([]))
      .finally(() => setFontsLoading(false));
  };

  const chooseFontKind = (kind: 'official' | 'open' | 'upload', scope: 'light' | 'aod') => {
    setFontScope(scope);
    const target = scope === 'aod' ? selectedAod : selectedLight;
    if (!target) {
      toast.show('先在画布上点一个文字元素，再改字体', 'err');
      return;
    }
    if (kind === 'official') {
      setOfficialFontOpen(true);
      return;
    }
    if (kind === 'upload') {
      void pickUploadFont(scope);
      return;
    }
    openOpenFontSheet();
  };

  /**
   * FX-2237ab：开源字体以前点一下只写 fontFamily/fontFile，既没有下载也没有注册，
   * 很多字体在预览里看起来“完全没变”。现在按顺序做：
   *   ① 卡片下面显示真实下载进度（XHR）；② 下载成功才落到层上；
   *   ③ 同时注册进引擎，编译时不再重复下载；④ 失败如实提示，不假装应用成功。
   */
  const applyOpenFont = async (entry: FontEntry, scopeOverride?: 'light' | 'aod') => {
    const scope = scopeOverride || fontScope;
    const target = scope === 'aod' ? selectedAod : selectedLight;
    if (!target) {
      toast.show('先在画布上点一个文字元素，再选字体', 'err');
      return;
    }
    if (fontApplying) return;
    setFontApplying(entry.id);
    setFontProgress(current => ({...current, [entry.id]: 0}));
    try {
      const bytes = await loadFontBytes(entry, ratio => {
        setFontProgress(current => ({...current, [entry.id]: ratio}));
      });
      try {
        await registerFont(entry.family, 600, bytes);
      } catch {
        /* 引擎注册失败不挡选择：编译前 prepareDesignFonts 还会再试一次。 */
      }
      patchLayer(
        target,
        {fontFamily: entry.family, fontFile: entry.file, officialFont: undefined, fontId: undefined},
        scope,
        true,
      );
      toast.show(
        hasPreviewFont(entry.family)
          ? `已应用字体：${entry.nameZh || entry.family}`
          : `已应用字体：${entry.nameZh || entry.family}（预览用近似字形，表盘会用真字体）`,
        'ok',
      );
      setFontOpen(false);
    } catch (e) {
      toast.show(e instanceof Error ? `字体下载失败：${e.message}` : '字体下载失败', 'err');
    } finally {
      setFontApplying('');
      setFontProgress(current => {
        const next = {...current};
        delete next[entry.id];
        return next;
      });
    }
  };

  const install = async (modelOverride?: PublishModel | null) => {
    if (!design) return;
    setBusy(true);
    setBusyStage('正在编译…');
    try {
      await compileCurrent(modelOverride ?? compiledModel);
      setBusyStage('正在准备发送…');
      await persistDraft(false);
      /* FX-2197：安装屏要拿这张封面当「表盘背景」；画布还在，顺手截一张。 */
      const cover = await captureCover();
      setPublishOpen(false);
      nav.navigate('Install', {
        designId: design.id,
        name: design.name,
        coverUrl: cover ? `data:image/png;base64,${cover}` : undefined,
        allowRename: true,
      });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e ?? '安装失败');
      setPublishError(`没有准备成功：${message}`);
      toast.show(e instanceof Error ? `没有准备成功：${e.message}` : '没有准备成功', 'err');
    } finally {
      setBusy(false);
      setBusyStage('');
    }
  };

  const captureCover = async (): Promise<string | undefined> => {
    /* 封面唯一来源：当前亮屏画布的最新一帧。抓到后写回 design.coverUri 并立刻存草稿。 */
    const b64 = await renderCoverB64();
    if (!b64) return undefined;
    const cur = latest.current.design || design;
    if (cur) {
      const next = {...cur, coverUri: `data:image/png;base64,${b64}`};
      latest.current = {...latest.current, design: next};
      setDesign(next);
      await saveDraft(draftOf(next, latest.current.step)).catch(() => {});
    }
    return b64;
  };

  const publishAll = async (meta: {name: string; author: string; description: string}) => {
    if (!design) return;
    if (!account.user) {
      openLoginPrompt('上传到社区需要登录引力号');
      return;
    }
    /* 2026-12-14：改编 / 导入的表盘不能投稿（Link G17）；可安装自用。 */
    if (rights.ok === false) {
      toast.show(String((rights as {message?: string}).message || '改编或导入的表盘只能自己用，不能投稿到社区。'), 'err');
      return;
    }
    const name = (meta.name || design.name).trim();
    if (!name) {
      toast.show('请填写表盘名称', 'normal');
      return;
    }
    setPublishing(true);
    try {
      /* FX-2303：与完整编辑器统一走「设计源包直传」——本地编译时已生成 R01 设计包 ZIP，
         上传的是它（服务器存源包、按机型映射、待审上架），不再上传成品 BIN。
         旧 publish-bin 仅留给未升级的旧 APK。 */
      if (!compiledBin) throw new Error('先点「确认，为…编译」');
      if (!compiledBin.packageZip?.length) throw new Error('这次编译没有生成设计包，请重新编译一次再上传');
      const coverDataUrl = await captureCover();
      const out = await publishPackage({
        name,
        authorName: meta.author,
        description: meta.description,
        targetId: compiledBin.targetId,
        zip: compiledBin.packageZip,
        coverDataUrl: coverDataUrl ? `data:image/png;base64,${coverDataUrl}` : undefined,
      });
      toast.show(out.message, 'ok');
      setPublishedUrl(`${API_BASE}/user#d=${encodeURIComponent(out.key || out.id)}`);
      await persistDraft(false);
    } catch (e) {
      const message = e instanceof Error ? e.message : '上传失败';
      toast.show(`上传失败：${message}`, 'err');
      /* 2026-12-15：断网/服务器抖动时入待上传队列，打开「离线内容」会自动重试。 */
      if (compiledBin?.packageZip?.length) {
        await persistDraft(false).catch(() => {});
        await enqueuePublishFailure({
          draftId: String(design.id || ''),
          editorMode: 'wizard',
          name,
          author: meta.author,
          description: meta.description,
          targetId: compiledBin.targetId,
        }, message).catch(() => {});
      }
    } finally {
      setPublishing(false);
    }
  };

  /* ---------------- 渲染 ---------------- */
  /* FX-2237ao：这几个 hook 必须**在**早退之前调用。
     以前它们写在 `if (!design) return <正在打开…>` 之后 ⇒ 第一帧（草稿还没读到）少跑 3 个 hook，
     读到草稿后多跑 3 个，React 直接抛「Rendered more hooks than during the previous render」。 */
  /* FX-2237bh（站长：「上下滑编辑器，上面那个预览窗口极其卡顿、一直在闪」）：
     以前滚动跨阈值就把预览缩小一档（改宽高 + transform），每次切换都要重新布局 + 重绘整块 SVG，
     而且宽高变化会让整段内容高度跳一下 —— 表现就是滚一下闪一下。
     现在**预览尺寸固定**、滚动完全不 setState：滚动只滚下面的面板，预览原地不动。 */
  /* FX-2237bh：底图对象记忆化。
     FX-2237bj：键只取「影响背景的那些字段」—— 改一句文字不该让整块背景 SVG 重建。 */
  const bgKey = [
    design?.palette?.[0] ?? '',
    design?.palette?.[1] ?? '',
    design?.backgroundImage ? `${design.backgroundImage.length}:${design.backgroundImage.slice(-24)}` : '',
    design?.backgroundZoom ?? 1,
    design?.backgroundX ?? 0,
    design?.backgroundY ?? 0,
    design?.backgroundGradient?.enabled ? `${design.backgroundGradient.from}/${design.backgroundGradient.to}` : '',
  ].join('|');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const backdropDesign = useMemo(() => (design ? {...design, layers: []} : null), [bgKey]);

  /* FX-2237bu（站长：「简易编辑器的底图也要和网页 / 完整编辑器同一套像素」）：
     底图改为**引擎渲染的一张 PNG**；出图失败就继续用自绘（下面渲染分支会自动判断）。 */
  /* FX-2322：预览图必须带「它是哪一份预览」的 key —— 换步骤/换亮息屏/换尺寸的第一帧
     不能再拿上一张旧 PNG 顶上去（第 8 步先闪错误布局再跳到正确布局的根因）。 */
  const [previewResult, setPreviewResult] = useState<{key: string; uri: string} | null>(null);
  /* FX-2622：第 8 步上一张成功预览（改滑杆/切换模拟时新图没回来前继续显示它，不闪回矢量画布）。 */
  const [lastPublishPreview, setLastPublishPreview] = useState<{designId: string; uri: string} | null>(null);
  const publishPrefetchRef = useRef<{designId: string; key: string; uri: string} | null>(null);
  const previewSeq = useRef(0);
  const previewRetry = useRef<ReturnType<typeof setTimeout> | null>(null);
  const aodEditing = step === 'aodBackground' || step === 'aodElements' || step === 'aodStyle';
  const aodStep = step === 'aodBackground' || step === 'aodElements' || step === 'aodStyle' || (step === 'publish' && simAod);
  const stageAod = previewAod ?? aodStep;
  const previewOverride = previewAod != null && previewAod !== aodStep;
  const componentEditing = ['elements', 'style', 'aodElements', 'aodStyle'].includes(step);
  const editingLayer = previewOverride
    ? null
    : step === 'style' || step === 'elements'
      ? selectedLight
      : step === 'aodStyle' || step === 'aodElements'
        ? selectedAod
        : null;
  /* 手机当前时间（每 30 秒对齐一次；秒不实时）。 */
  const nowDate = new Date(clockTick);
  const nowMinutes = nowDate.getHours() * 60 + nowDate.getMinutes();
  const previewMinutes = step === 'publish' ? simMinutes : nowMinutes;
  const sceneValues = simulationValuesOf(simSceneId, simRandomValues);
  const engineValues = engineValuesOf(sceneValues);
  const bgOnlyPreview = step === 'elements' || step === 'style';
  /* 2026-12-16：官方导入稿（带 sourceDesign）编辑元素/样式时，引擎出「除选中层以外的完整源稿」，
     未选中元素用源稿真实像素（不叠简化图层）；选中层仍由矢量层即时编辑。
     旧行为（引擎只出背景 + 所有层矢量）会把背景里烧好的图标再画一套、电量/天气图标错位。 */
  const sourceBacked = Boolean((design as any)?.sourceDesign && Array.isArray((design as any)?.sourceEntries) && (design as any).sourceEntries.length);
  const sourceEditPreview = Boolean(sourceBacked && bgOnlyPreview);
  const previewKey = previewKeyOf({
    design,
    stepId: step,
    bgKey,
    bgOnlyPreview,
    stageAod,
    previewOverride,
    editingLayer,
    canvasSize,
    previewMinutes,
    sceneValues,
  }) + (sourceEditPreview ? `|src|${design?.updatedAt ?? ''}|${editingLayer ?? ''}|${design?.layers?.length ?? 0}` : '');
  const previewUri = previewResult && previewResult.key === previewKey ? previewResult.uri : null;
  previewUriRef.current = previewUri;
  useEffect(() => {
    if (!design) return;
    if (aodEditing) {
      /* 第 5/6/7 步（息屏）是**可编辑的矢量画布**（纯黑底 + AOD 图层，见下面 WatchCanvas / EditorCanvas）。
         以前这里还去引擎出一张「息屏壁纸」PNG 叠在画布上：出图慢、看起来像被烘焙死，而且会盖住编辑层。 */
      setPreviewResult(null);
      return;
    }
    const key = previewKey;
    let alive = true;
    const seq = ++previewSeq.current;
    const timer = setTimeout(() => {
      const attempt = (n: number) => {
        void buildWizardPayload(design, canvasSize * 2, {
          excludeLayerId: sourceEditPreview ? editingLayer : (step === 'elements' || step === 'style' ? null : editingLayer),
          dropBackground: step === 'background',
          aod: stageAod,
          /* FX-2322：自建稿的元素/样式步骤引擎只画背景，所有元素都由 EditorCanvas 独立矢量层绘制。
             官方导入稿例外：引擎出完整源稿并隐藏选中层（sourceEditPreview），选中层由矢量叠加层画。 */
          backgroundOnly: !sourceEditPreview && (step === 'elements' || step === 'style'),
          at: isoAtLocalMinutes(previewMinutes),
          /* 2026-12-15（站长：第 8 步样式错位、时间不对）：测试步骤也必须走引擎渲染 ——
             与前面几步/网页/编译同一条渲染链，不再回退到自绘矢量画布（字号/字距/位置全不一样）。
             随机填充和场景读数从 values 传入，时间和预设从 at 传入。 */
          values: step === 'publish' ? engineValues : undefined,
        })
          .then(async built => {
            if (!built || !alive || seq !== previewSeq.current) return;
            /* FX-2237cb：把「素材缺什么 / 渲染成没成」记进面包屑（诊断页可查）。 */
            if (built.warnings.length) mark(`wiz:warn:${built.warnings.slice(0, 3).join('|').slice(0, 120)}`);
            const out = await renderDesignPreview(built.payload);
            if (!alive || seq !== previewSeq.current) return;
            setPreviewResult({key, uri: out.dataUrl});
            if (step === 'publish') setLastPublishPreview({designId: design.id, uri: out.dataUrl});
            mark('wiz:preview:ok');
          })
          .catch(error => {
            if (!alive || seq !== previewSeq.current) return;
            mark(`wiz:preview:fail:${String((error as Error)?.message ?? error).slice(0, 80)}`);
            if (n < 3) {
              previewRetry.current = setTimeout(() => attempt(n + 1), 600 * (n + 1));
              return;
            }
            setPreviewResult(null);
          });
      };
      attempt(0);
    }, 80);
    return () => {
      alive = false;
      clearTimeout(timer);
      if (previewRetry.current) {
        clearTimeout(previewRetry.current);
        previewRetry.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewKey]);

  /* FX-2622：停在第 7 步（息屏样式）时按第 8 步同一份默认时间/场景/画布预渲染；
     同时跨分钟自动刷新一次，避免进第 8 步时先显示旧的矢量兜底帧（闪一下 + 另一套字体）。 */
  useEffect(() => {
    if (!design || step !== 'aodStyle') return;
    let alive = true;
    let initialTimer: ReturnType<typeof setTimeout> | null = null;
    let minuteTimer: ReturnType<typeof setTimeout> | null = null;
    const run = () => {
      if (!alive) return;
      const pubCanvas = canvasSizeOfStep('publish', width);
      const d = new Date();
      const mins = d.getHours() * 60 + d.getMinutes();
      const scene = simulationValuesOf('daily', null);
      const key = previewKeyOf({
        design,
        stepId: 'publish',
        bgKey: '',
        bgOnlyPreview: false,
        stageAod: simAod,
        previewOverride: false,
        editingLayer: null,
        canvasSize: pubCanvas,
        previewMinutes: mins,
        sceneValues: scene,
      });
      void buildWizardPayload(design, pubCanvas * 2, {
        excludeLayerId: null,
        dropBackground: false,
        aod: simAod,
        backgroundOnly: false,
        at: isoAtLocalMinutes(mins),
        values: engineValuesOf(scene),
      })
        .then(async built => {
          if (!built || !alive) return;
          const out = await renderDesignPreview(built.payload);
          if (!alive) return;
          publishPrefetchRef.current = {designId: design.id, key, uri: out.dataUrl};
        })
        .catch(() => { /* 预渲染失败不拦编辑；真正进第 8 步时主链路还会重试 */ });
    };
    const scheduleNextMinute = () => {
      if (!alive) return;
      const delay = 60_000 - (Date.now() % 60_000) + 120;
      minuteTimer = setTimeout(() => { run(); scheduleNextMinute(); }, delay);
    };
    initialTimer = setTimeout(() => { run(); scheduleNextMinute(); }, 80);
    return () => {
      alive = false;
      if (initialTimer) clearTimeout(initialTimer);
      if (minuteTimer) clearTimeout(minuteTimer);
    };
  }, [step, design, width, simAod]);

  /* 2026-12-15（站长）：「上下拖动编辑器会非常快地闪动，菜单内容少的更明显。」
     根因：滚动时改预览的 width/height + transform —— width/height 是布局属性，
     内容高度跟着变 ⇒ ScrollView 的偏移被重新夹取 ⇒ 又触发滚动回调（反馈环）。
     现在预览尺寸固定，滚动不再联动任何尺寸/缩放。 */

  if (!design || !current) {
    return (
      <View style={styles.loading}>
        <Text variant="caption" color={loadError ? 'err' : 'muted'} align="center" style={{lineHeight: 20}}>
          {loadError || '正在打开设计稿…'}
        </Text>
        {loadError ? (
          <Button
            label="返回创作中心"
            variant="secondary"
            size="small"
            onPress={() => {
              if (route.params?.fromCreate) nav.navigate('Tabs', {screen: 'Create'});
              else nav.goBack();
            }}
            style={{marginTop: space.m}}
          />
        ) : null}
      </View>
    );
  }

  const errors = validationErrors(design);
  const simValues = sceneValues;
  const showCanvas = true;
  /* 2026-12-14（站长）：删除按钮与「显示把手」都放到表盘预览右边；面板里的「删掉」已移除。 */
  const deleteTarget = step === 'style' || step === 'elements'
    ? selectedLight
    : step === 'aodStyle' || step === 'aodElements'
      ? selectedAod
      : null;
  const deleteScope: 'light' | 'aod' = step === 'aodStyle' || step === 'aodElements' ? 'aod' : 'light';

  return (
    <View style={styles.root}>
      {staticArt.node}
      <View style={[styles.header, {paddingTop: insets.top + space.s}]}>
        <BackButton onPress={() => void leaveEditor()} />
        <View style={styles.headTitle}>
          {/* 2026-12-15（站长）铁律：顶栏两行小字 —— 第一行表盘名，第二行绿点 + 保存时间；
              下方不再重复显示表盘名，也不显示元素数量。 */}
          <Text variant="label" weight="700" numberOfLines={1} style={styles.headName}>
            {design.name}
          </Text>
          <View style={styles.headStatusRow}>
            <View style={styles.captionDot} />
            <Text variant="label" color="muted2" numberOfLines={1} style={styles.headSaveText}>
              {savedAt ? `已保存 ${fmtTime(savedAt.getHours() * 60 + savedAt.getMinutes())}` : '已保存'}
            </Text>
          </View>
        </View>
        {/* 2026-12-15（站长）：右上角只留「保存 / 反馈」两颗文字按钮；
            撤销 / 重做移到下面「亮屏 · 把手」那一行的后面。 */}
        <Pressable
          onPress={() => void persistDraft(true, true)}
          accessibilityLabel="保存草稿（每次编辑都会自动保存）"
          scaleTo={0.94}
          style={styles.headerPill}>
          <Icon name="check" size={14} color="text" />
          <Text variant="label" weight="700" color="text">
            保存
          </Text>
        </Pressable>
        <Pressable
          onPress={() => setFeedbackOpen(true)}
          accessibilityLabel="反馈 Bug"
          scaleTo={0.94}
          style={styles.headerPill}>
          <Icon name="info" size={14} color="text" />
          <Text variant="label" weight="700" color="text">
            反馈
          </Text>
        </Pressable>
      </View>

      {showCanvas ? (
        <View style={styles.stage}>
          <View style={styles.brandRow}>
            <Text variant="caption" weight="800" color="accent">
              高驰表盘就是跑有引力
            </Text>
          </View>
          {/* 固定高度的提示槽：亮屏 / 息屏切换时表盘不会上下跳（2026-12-15 站长）。 */}
          <View style={styles.aodSlot}>
            {stageAod ? (
              <View style={styles.aodBanner}>
                <Icon name="star" size={13} color="onAccent" />
                <Text variant="label" weight="700" color="onAccent">
                  {previewOverride || step === 'publish' ? '正在预览：息屏' : '息屏编辑 · 黑底 = 手表息屏时的样子'}
                </Text>
              </View>
            ) : null}
          </View>
          <View style={styles.stageRow}>
          <View style={styles.canvasSlot}>
            <View style={{width: canvasSize, height: canvasSize}}>
              <GestureDetector gesture={photoGesture}>
                <View
                  collapsable={step === 'publish'}
                  style={[styles.canvasWrap, {width: canvasSize, height: canvasSize, borderRadius: canvasSize / 2, overflow: 'hidden'}]}>
              {/* FX-2237bb：画布改成「分步挂载」——上次挂画布崩过就默认不自动挂（见 canvasStage.ts）。 */}
              <CanvasStage size={canvasSize} resetKey={`${design.id}:${step}:${stageAod ? 'aod' : 'bright'}`}>
              {previewUri && !aodEditing ? (
                <Image
                  source={{uri: previewUri}}
                  style={[StyleSheet.absoluteFillObject, {borderRadius: canvasSize / 2}]}
                  resizeMode="contain"
                  fadeDuration={0}
                />
              ) : null}
              {!previewOverride && (step === 'style' || step === 'elements') ? (
                <>
                  {/* 壁纸由 WatchCanvas 画在最底层（没有引擎图时）；有引擎图就直接用那张 PNG。 */}
                  {previewUri ? null : (
                    <View style={StyleSheet.absoluteFillObject}>
                      <WatchCanvas design={backdropDesign ?? design} size={canvasSize} flat />
                    </View>
                  )}
                  <EditorCanvas
                    design={design}
                    size={canvasSize}
                    transparentBase
                    /* 2026-12-15（站长：导入 SLENDER 进简易编辑器文字全错位）：引擎图就是完整设计稿；
                       叠加层保留所有层的点击热区，但未选中的层透明（ghost）—— 不再把矢量层叠在引擎图上，
                       选中哪一层引擎图排除它，叠加层才真正画出被选中的那一层并带把手。 */
                    onlyLayerId={null}
                    ghostWhenUnselected={sourceEditPreview}
                    selectedId={selectedLight}
                    handles={handles}
                    onSelect={id => {
                      setSelectedLight(id);
                      /* FX-2237ae：点画布上的元素 → 直接进“调样式”，改的就是刚点的这个。 */
                      if (id && step === 'elements') setStep('style');
                    }}
                    onChange={(id, patch) => patchLayer(id, patch, 'light', true)}
                  />
                </>
              ) : !previewOverride && aodEditing ? (
                <>
                  {/* 2026-12-15（站长）：第 5 步息屏就是一份**全新的可编辑图层**（纯黑底、默认空白）；
                      不再显示引擎烘焙死的壁纸图。第 6 步加/跟随亮屏元素，第 7 步调样式 —— 都在这块画布上直接点、拖。 */}
                  <View style={StyleSheet.absoluteFillObject}>
                    <WatchCanvas design={{...design, layers: [], aod: {...design.aod, layers: []}}} size={canvasSize} aod flat />
                  </View>
                  <EditorCanvas
                    design={design}
                    scope="aod"
                    size={canvasSize}
                    transparentBase
                    onlyLayerId={null}
                    ghostWhenUnselected={false}
                    selectedId={selectedAod}
                    handles={handles}
                    onSelect={id => {
                      setSelectedAod(id);
                    }}
                    onChange={(id, patch) => patchLayer(id, patch, 'aod', true)}
                  />
                </>
              ) : step === 'background' && design.backgroundImage ? (
                <>
                  {/* FX-2206：底图交给 UI 线程的 Animated.Image，拖的时候整张跟着手指走。
                      FX-2237bu：有引擎底图时，那张图本身已去掉照片（dropBackground），这里仍叠照片。 */}
                  {previewUri ? null : (
                    <WatchCanvas design={{...design, backgroundImage: undefined}} size={canvasSize} flat />
                  )}
                  <View pointerEvents="none" style={[StyleSheet.absoluteFillObject, {borderRadius: canvasSize / 2, overflow: 'hidden'}]}>
                    {(() => {
                      const aspect = photoAspect && photoAspect > 0 ? photoAspect : 1;
                      const baseW = canvasSize * Math.max(1, aspect);
                      const baseH = canvasSize * Math.max(1, 1 / aspect);
                      return (
                        <Animated.Image
                          source={{uri: design.backgroundImage}}
                          resizeMode="cover"
                          onLoad={(e: {nativeEvent?: {source?: {width?: number; height?: number}}}) => {
                            const src = e?.nativeEvent?.source;
                            if (src?.width && src?.height && src.width > 0 && src.height > 0) {
                              setPhotoAspect(src.width / src.height);
                            }
                          }}
                          style={[
                            {position: 'absolute', left: (canvasSize - baseW) / 2, top: (canvasSize - baseH) / 2, width: baseW, height: baseH},
                            photoStyle,
                          ]}
                        />
                      );
                    })()}
                  </View>
                </>
              ) : !previewUri && isPublishStep(step) && lastPublishPreview && lastPublishPreview.designId === design.id ? (
                <Image
                  source={{uri: lastPublishPreview.uri}}
                  style={[StyleSheet.absoluteFillObject, {borderRadius: canvasSize / 2}]}
                  resizeMode="contain"
                  fadeDuration={0}
                />
              ) : isPublishStep(step) ? (
                /* FX-2622：第 8 步的预览只认引擎图（预渲染/上一张真图）；就绪前不退回矢量画布，避免字体/布局闪一下。 */
                <View style={[StyleSheet.absoluteFillObject, {borderRadius: canvasSize / 2, backgroundColor: '#000000'}]} />
              ) : !previewUri ? (
                /* 仅当引擎图还没出/失败时兜底；正常情况下第 8 步也用引擎渲染图，
                   与前面几步、网页预览和编译结果保持同一套像素。 */
                <WatchCanvas
                  design={
                    step === 'aodBackground'
                      ? {...design, layers: [], aod: {...design.aod, mode: 'custom', layers: []}}
                      : design
                  }
                  size={canvasSize}
                  aod={step === 'publish' ? stageAod : step === 'aodBackground'}
                  time={step === 'publish' ? fmtTime(simMinutes) : undefined}
                  values={step === 'publish' ? simValues : undefined}
                  flat
                />
              ) : null}
              </CanvasStage>
                </View>
              </GestureDetector>
            </View>
          </View>
          </View>
          {/* 2026-12-15（站长）：亮屏/息屏开关固定左下、删除固定右下；
              始终占同样的高度，切换模式时表盘不会上下跳。 */}
          <View style={styles.stageBottomRow}>
            <Pressable
              onPress={() => setPreviewAod(stageAod ? false : true)}
              accessibilityLabel={stageAod ? '切换到亮屏预览' : '切换到息屏预览'}
              scaleTo={0.94}
              style={styles.stageActionBtn}>
              <Icon name={stageAod ? 'eyeOff' : 'eye'} size={16} color={stageAod ? 'accent' : 'muted'} />
              <Text variant="label" weight="600" color={stageAod ? 'accent' : 'muted'}>
                {stageAod ? '息屏' : '亮屏'}
              </Text>
            </Pressable>
            <Pressable
              onPress={() => setHandles(v => !v)}
              accessibilityLabel={handles ? '隐藏把手' : '显示把手'}
              scaleTo={0.94}
              style={styles.stageActionBtn}
            >
              <Icon name="sliders" size={14} color="muted2" />
              <Text variant="label" weight="600" color="muted">
                {handles ? '把手已开' : '把手已关'}
              </Text>
            </Pressable>
            {/* 2026-12-15（站长）：撤销 / 重做紧跟在「亮屏 · 把手」后面，顶栏和步骤标题里不再重复放。 */}
            <Pressable
              onPress={undo}
              disabled={!history.length}
              accessibilityLabel="撤销"
              scaleTo={0.9}
              style={[styles.undoBtn, !history.length && styles.headCircleOff]}>
              <Icon name="undo" size={16} color={history.length ? 'text' : 'muted2'} />
            </Pressable>
            <Pressable
              onPress={redo}
              disabled={!future.length}
              accessibilityLabel="重做"
              scaleTo={0.9}
              style={[styles.undoBtn, !future.length && styles.headCircleOff]}>
              <Icon name="redo" size={16} color={future.length ? 'text' : 'muted2'} />
            </Pressable>
            <View style={styles.stageBottomSpacer} />
            {deleteTarget && !previewOverride ? (
              <Pressable
                onPress={() => removeLayer(deleteScope, deleteTarget)}
                accessibilityLabel="删除当前元素"
                scaleTo={0.92}
                style={styles.stageActionBtn}>
                <Icon name="trash" size={16} color="err" />
                <Text variant="label" weight="600" color="err">删除</Text>
              </Pressable>
            ) : (
              <View style={styles.stageBottomPlaceholder} />
            )}
          </View>
        </View>
      ) : null}

      {/* FX-2237bd：这里原来是 reanimated 的 `<Animated.ScrollView>`——
          全仓库只有「简易编辑器 / 完整编辑器」用了它，而这两个页面正是**一进去就闪退**的页面。
          滚动回调本来就是普通 JS（只切两档），换成原生 ScrollView 行为完全一致，
          但不再让 reanimated 在挂载时注册 UI 线程的滚动事件（那条链出错是跨 JSI 直接 abort，
          JS 层一条日志都留不下，和 .ips 里的 `throwPendingError ← DisplayLink` 对得上）。 */}
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.body}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        onScroll={onBodyScroll}
        scrollEventThrottle={16}>
        <View style={styles.rail}>
          {steps.map((s, i) => {
            /* 只能一步一步往后走：只有已到过的步骤才能点（到过第 7 步后可随时点回第 4 步）。 */
            const canJump = reached.has(s.id) || s.id === step;
            const done = i < at;
            return (
              <React.Fragment key={s.id}>
                {i > 0 ? <View style={[styles.railLine, i <= at && styles.railLineOn]} /> : null}
                <Pressable
                  disabled={!canJump}
                  onPress={() => go(s.id)}
                  accessibilityLabel={`第 ${i + 1} 步：${s.title}`}
                  accessibilityState={{selected: step === s.id, disabled: !canJump}}
                  style={[styles.railDot, i === at && styles.railDotOn, done && styles.railDotDone, !canJump && styles.railDotLater]}>
                  <Text variant="label" weight="700" color={i === at ? 'onAccent' : done ? 'accent' : canJump ? 'text' : 'muted2'}>
                    {i + 1}
                  </Text>
                </Pressable>
              </React.Fragment>
            );
          })}
        </View>

        <View style={styles.stepHeadRow}>
          <View style={styles.stepHeadLeft}>
            <Text variant="secondary" weight="800">
              {current.title}
            </Text>
          </View>
        </View>

        {/* FX-2237be：这里原来带 `entering={FadeIn}`（reanimated 布局动画）。
            编辑器的 UI 线程动画已经不是必需品，先去掉，减少「框架层动画 + 原生崩溃」的变量。 */}
        <Animated.View key={step}>
        {step === 'model' ? <ModelStep design={design} onChange={changeModel} /> : null}
        {step === 'background' ? <BackgroundStep design={design} patch={patchDesign} /> : null}
        {step === 'elements' ? (
          <ElementsStep
            design={design}
            selectedId={selectedLight}
            onAdd={addLayer}
            onAddMany={addLayers}
            onSelect={id => {
              setSelectedLight(id);
            }}
            onDelete={id => removeLayer('light', id)}
            onPatch={(id, patch) => patchLayer(id, patch, 'light', true)}
          />
        ) : null}
        {step === 'style' ? (
          <StyleStep
            design={design}
            scope="light"
            selectedId={selectedLight}
            onSelect={setSelectedLight}
            onLive={(id, patch) => patchLayer(id, patch, 'light', false)}
            onCommit={(id, patch) => patchLayer(id, patch, 'light', true)}
            onOpenFonts={kind => chooseFontKind(kind, 'light')}
            onDelete={id => removeLayer('light', id)}
            onToggleVisible={id => toggleVisible('light', id)}
            onMove={(id, dir) => moveLayer('light', id, dir)}
            onFixLayout={() => fixLayoutNow('light')}
          />
        ) : null}
        {step === 'aodBackground' ? (
          <AodBackgroundStep
            design={design}
            mip={mip}
            onChange={patch => patchDesign({aod: {...design.aod, ...patch}})}
          />
        ) : null}
        {step === 'aodElements' ? (
          <AodStep
            design={design}
            selectedId={selectedAod}
            onAddAodLayer={addAodLayer}
            onSelect={setSelectedAod}
            onFollowLight={followLightInAod}
            mip={mip}
          />
        ) : null}
        {step === 'aodStyle' ? (
          design.aod.layers.length ? (
            <StyleStep
              design={design}
              scope="aod"
              selectedId={selectedAod}
              onSelect={setSelectedAod}
              onLive={(id, patch) => patchLayer(id, patch, 'aod', false)}
              onCommit={(id, patch) => patchLayer(id, patch, 'aod', true)}
              onOpenFonts={kind => chooseFontKind(kind, 'aod')}
              onDelete={id => removeLayer('aod', id)}
              onToggleVisible={id => toggleVisible('aod', id)}
              onMove={(id, dir) => moveLayer('aod', id, dir)}
              onFixLayout={() => fixLayoutNow('aod')}
            />
          ) : (
            <View style={styles.aodEmpty}>
              <Text variant="caption" color="muted">
                息屏元素还是空的。回到第 6 步点「跟随亮屏」把亮屏元素搬过来，或在那里直接加息屏元素。
              </Text>
            </View>
          )
        ) : null}
        {step === 'publish' ? (
          <PublishBody
            errors={errors}
            aod={simAod}
            setAod={setSimAod}
            minutes={simMinutes}
            setMinutes={setSimMinutes}
            sceneId={simSceneId}
            setSceneId={setSimSceneId}
            setRandomValues={setSimRandomValues}
          />
        ) : null}
        </Animated.View>
      </ScrollView>

      <Animated.View
        pointerEvents={footerHidden ? 'none' : 'auto'}
        style={[styles.footer, footerStyle, {paddingBottom: Math.max(insets.bottom, space.m)}]}>
        {prev ? (
          <Button label="上一步" variant="secondary" size="small" onPress={() => go(prev)} style={styles.footBtn} />
        ) : (
          <View style={styles.footBtn} />
        )}
        <View style={styles.footGrow} />
        {step === 'publish' ? (
          <Button
            label="安装"
            size="small"
            onPress={() => {
              const verdict = check(step);
              if (!verdict.ok) {
                toast.show(verdict.message, 'err');
                return;
              }
              setPublishError('');
              setPublishOpen(true);
              void captureCover().then(c => {
                if (c) setPublishCover(`data:image/png;base64,${c}`);
              });
            }}
          />
        ) : next ? (
          <Button
            label="下一步"
            size="small"
            onPress={() => {
              const verdict = check(step);
              if (!verdict.ok) {
                toast.show(verdict.message, 'err');
                return;
              }
              go(next);
            }}
          />
        ) : null}
      </Animated.View>

      {/* FX-2237ar（站长 2026-12-13）：「发布面板单独一个界面」——
          模拟页点「发布」后整屏滑入这一页（不是挤在模拟下面的一坨控件）。 */}
      <Modal
        visible={publishOpen}
        animationType="slide"
        presentationStyle="fullScreen"
        onRequestClose={() => setPublishOpen(false)}>
        <View style={[styles.publishScreen, {paddingTop: Math.max(insets.top, 8)}]}>
          <View style={styles.publishHead}>
            <BackButton onPress={() => setPublishOpen(false)} />
            <Text variant="headline" weight="700" style={styles.publishTitle}>
              安装
            </Text>
            <View style={styles.publishBack} />
          </View>
          {publishError ? (
            <View style={styles.publishErrorBox} accessibilityRole="alert">
              <Icon name="info" size={16} color="err" />
              <Text variant="caption" color="err" style={styles.publishErrorText}>
                {publishError}
              </Text>
            </View>
          ) : null}
          <ScrollView
            contentContainerStyle={{paddingBottom: insets.bottom + 28}}
            showsVerticalScrollIndicator={false}>
            <PublishActions
              initialModel={PUBLISH_MODELS.find(item => item.targetId === bleSession.connected?.target?.id) ?? DEFAULT_PUBLISH_MODEL}
              connectedModel={PUBLISH_MODELS.find(item => item.targetId === bleSession.connected?.target?.id) ?? null}
              compiled={compiledModel ? {label: '已编译'} : null}
              installed={installed}
              busy={busy ? 'compile' : publishing ? 'publish' : ''}
              compileProgress={compilePercent}
              message={busyStage}
              canPublish={Boolean(account.user) && rights.ok !== false}
              defaultName={design.name}
              onNameChange={nextName => {
                const cur = latest.current.design;
                if (!cur || cur.name === nextName) return;
                setDesign({...cur, name: nextName});
              }}
              coverUri={publishCover || undefined}
              onLogin={() => openLoginPrompt('上传到社区需要登录引力号')}
              onCompile={model => {
                if (errors.length) {
                  setPublishError(errors[0]);
                  toast.show(errors[0], 'err');
                  return;
                }
                setPublishError('');
                changeModel({targetId: model.targetId});
                setCompiledModel(null);
                setBusy(true);
                setBusyStage('正在编译…');
                void compileCurrent(model)
                  .then(() => toast.show('编译完成', 'ok'))
                  .catch(e => {
                    const message = e instanceof Error ? `编译失败：${e.message}` : '编译失败';
                    setPublishError(message);
                    toast.show(message, 'err');
                  })
                  .finally(() => {
                    setBusy(false);
                    setBusyStage('');
                  });
              }}
              onInstall={model => {
                if (errors.length) {
                  setPublishError(errors[0]);
                  toast.show(errors[0], 'err');
                  return;
                }
                /* 2026-12-15：恢复所选机型 —— 切换机型后按该目标编译再安装（不能再用旧 design.targetId）。 */
                setPublishError('');
                changeModel({targetId: model.targetId});
                setBusy(true);
                setBusyStage('正在编译…');
                void install(model).catch(e => {
                  const message = e instanceof Error ? `安装失败：${e.message}` : '安装失败';
                  setPublishError(message);
                  setBusy(false);
                  setBusyStage('');
                  toast.show(message, 'err');
                });
              }}
              onPublish={(model, meta) => {
                changeModel({targetId: model.targetId});
                void publishAll(meta);
              }}
              publishedUrl={publishedUrl}
              onShare={url => {
                if (url) setPublishedUrl(url);
                setShareOpen(true);
              }}
              onOpenMyFaces={() => {
                setPublishOpen(false);
                nav.navigate('Drafts');
              }}
            />
          </ScrollView>
        </View>
      </Modal>

      <ShareSheet
        visible={shareOpen}
        onClose={() => setShareOpen(false)}
        title="分享表盘"
        subtitle={design.name}
        shareTitle={design.name}
        shareText={`${design.name}\n${publishedUrl}`}
        url={publishedUrl}
        qrCaption="手机扫码查看表盘详情并选择机型安装"
      />

      <OfficialFontPicker
        visible={officialFontOpen}
        initialScreen={Number(target?.screen) || undefined}
        onClose={() => setOfficialFontOpen(false)}
        onPick={applyOfficialFontToLayer}
        onLogin={() => openLoginPrompt('官方字模需要登录引力号')}
      />

      <OpenFontPicker
        visible={fontOpen}
        onClose={() => setFontOpen(false)}
        onPick={font => void applyOpenFont(font, fontScope)}
        progress={fontProgress}
        applying={fontApplying}
      />

      <FeedbackSheet visible={feedbackOpen} onClose={() => setFeedbackOpen(false)} />

    </View>
  );
}

function PublishBody({
  errors,
  aod,
  setAod,
  minutes,
  setMinutes,
  sceneId,
  setSceneId,
  setRandomValues,
}: {
  errors: string[];
  aod: boolean;
  setAod: (value: boolean) => void;
  minutes: number;
  setMinutes: (value: number) => void;
  sceneId: string;
  setSceneId: (value: string) => void;
  setRandomValues: (value: Record<string, number> | null) => void;
}) {
  return (
    <View style={styles.publish}>
      <View style={styles.simToggle}>
        {SIMULATION_SCENES.map((s: {id: string; label: string}) => (
          <Chip
            key={s.id}
            label={s.label}
            selected={sceneId === s.id}
            onPress={() => { setSceneId(s.id); setRandomValues(null); }}
            style={styles.simChip}
          />
        ))}
      </View>
      <View style={styles.previewModeRow}>
        {(['light', 'aod'] as const).map(k => {
          const on = aod === (k === 'aod');
          return (
            <Pressable
              key={k}
              onPress={() => setAod(k === 'aod')}
              scaleTo={0.97}
              accessibilityState={{selected: on}}
              style={[
                styles.previewModeBtn,
                on && (k === 'aod' ? styles.previewModeBtnAodOn : styles.previewModeBtnOn),
              ]}>
              <Icon name={k === 'aod' ? 'eyeOff' : 'eye'} size={20} color={on ? 'onAccent' : 'text'} />
              <Text variant="secondary" weight="800" color={on ? 'onAccent' : 'text'}>
                {k === 'light' ? '亮屏预览' : '息屏预览'}
              </Text>
              <Text variant="label" color={on ? 'onAccent' : 'muted2'}>
                {k === 'light' ? '当前样式' : '黑底息屏'}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <Pressable
        onPress={() => {
          /* 2026-12-15（站长）：随机填充要像网页端一样把时间 + 状态全随机。 */
          setSceneId('');
          setMinutes(Math.floor(Math.random() * 1440));
          const heart = 55 + Math.floor(Math.random() * 90);
          setRandomValues({
            battery: 5 + Math.floor(Math.random() * 96),
            steps: Math.floor(Math.random() * 30000),
            heart,
            heartRate: heart,
            calories: Math.floor(Math.random() * 2000),
            progress: Math.floor(Math.random() * 101),
          });
        }}
        scaleTo={0.97}
        accessibilityLabel="随机填充时间与状态"
        style={styles.randomFillBtn}>
        <Icon name="refresh" size={18} color="onAccent" />
        <Text variant="secondary" weight="800" color="onAccent">
          随机填充（时间 + 电量 / 步数 / 心率…）
        </Text>
      </Pressable>
      <View style={styles.timeRow}>
        <Text variant="caption" color="muted" style={styles.timeLabel}>
          {fmtTime(minutes)}
        </Text>
        <View style={styles.timeSlider}>
          <Slider
            value={minutes}
            min={0}
            max={1439}
            step={1}
            onLive={v => {
              setMinutes(v);
            }}
            onCommit={v => {
              setMinutes(v);
            }}
            accessibilityLabel="模拟时间"
          />
        </View>
      </View>
      <View style={styles.timePresets}>
        {[
          {label: '现在', value: new Date().getHours() * 60 + new Date().getMinutes()},
          {label: '06:30', value: 6 * 60 + 30},
          {label: '12:00', value: 12 * 60},
          {label: '18:45', value: 18 * 60 + 45},
          {label: '23:59', value: 23 * 60 + 59},
        ].map(p => (
          <Chip
            key={p.label}
            label={p.label}
            selected={minutes === p.value}
            onPress={() => setMinutes(p.value)}
            style={styles.simChip}
          />
        ))}
      </View>

      <View style={styles.checklist}>
        <Text variant="caption" weight="600" style={styles.checkTitle}>
          检查一下
        </Text>
        {errors.length ? (
          errors.map(v => (
            <View key={v} style={styles.checkRow}>
              <Icon name="info" size={14} color="err" />
              <Text variant="caption" color="err" style={styles.checkText}>
                {v}
              </Text>
            </View>
          ))
        ) : (
          <View style={styles.checkRow}>
            <Icon name="check" size={14} color="ok" />
            <Text variant="caption" color="ok" style={styles.checkText}>
              看起来没问题
            </Text>
          </View>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  loading: {flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg},
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.s,
    paddingBottom: space.s,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
    backgroundColor: colors.bg,
  },
  headCircle: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  headCircleOff: {opacity: 0.45},
  headTitle: {flex: 1, alignItems: 'center', marginHorizontal: space.s, gap: 1},
  headName: {maxWidth: '100%', textAlign: 'center'},
  headStatusRow: {flexDirection: 'row', alignItems: 'center', gap: 4},
  headSaveText: {fontSize: 10},
  headDisabled: {opacity: 0.35},
  /* 顶栏右侧文字按钮（保存 / 反馈）：与完整编辑器、安装按钮同一套胶囊形状。 */
  headerPill: {
    height: 32,
    paddingHorizontal: 14,
    borderRadius: radius.pill,
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    marginLeft: 6,
  },
  /* 表盘下方动作行里的撤销 / 重做：紧跟在亮屏、把手按钮后面。 */
  undoBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  handlesBtn: {
    paddingHorizontal: space.m,
    paddingVertical: 8,
    borderRadius: radius.pill,
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  modeBtn: {
    marginLeft: space.s,
    paddingHorizontal: space.m,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.panel2,
  },
  saveBtn: {
    paddingHorizontal: space.m,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.accentSoft,
  },
  scroll: {flex: 1},
  body: {paddingBottom: 24},
  rail: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingTop: space.l,
  },
  railLine: {flex: 1, height: 2, backgroundColor: colors.line2},
  railLineOn: {backgroundColor: colors.accent},
  railDot: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.panel,
    borderWidth: 1,
    borderColor: colors.line2,
  },
  railDotOn: {backgroundColor: colors.accent, borderColor: colors.accent},
  railDotDone: {borderColor: colors.accent},
  railDotLater: {opacity: 0.55},
  stepHeadRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingTop: space.l,
    gap: space.s,
  },
  stepHeadLeft: {flex: 1},
  stepHeadActions: {flexDirection: 'row', alignItems: 'center', gap: space.s},
  dot: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.panel2,
  },
  dotOn: {backgroundColor: colors.accent},
  dotLater: {opacity: 0.5},
  stepHead: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    paddingHorizontal: space.screenPadding,
    paddingTop: space.l,
  },
  hint: {paddingHorizontal: space.screenPadding, marginTop: space.xs},
  stage: {alignItems: 'center', paddingTop: space.s, backgroundColor: colors.panel2},
  stageRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.s},
  stageActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minWidth: 72,
    height: 36,
    paddingHorizontal: 12,
    borderRadius: 18,
    justifyContent: 'center',
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  stageBottomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 44,
    gap: space.s,
    paddingHorizontal: space.m,
    marginTop: 2,
  },
  stageBottomSpacer: {flex: 1},
  stageBottomPlaceholder: {width: 72, height: 36},
  stageBottomHandle: {width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center'},
  aodSlot: {height: 30, justifyContent: 'center', marginTop: 2, marginBottom: 2},
  canvasSlot: {alignItems: 'center', justifyContent: 'center'},
  brandRow: {flexDirection: 'row', alignItems: 'baseline', gap: space.s, marginBottom: space.s, flexWrap: 'wrap', justifyContent: 'center'},
  captionRow: {flexDirection: 'row', alignItems: 'center', gap: space.s, marginTop: space.s, marginBottom: space.m},
  captionDot: {width: 6, height: 6, borderRadius: 3, backgroundColor: colors.ok},
  canvasWrap: {alignItems: 'center', marginTop: 0},
  aodEmpty: {paddingHorizontal: space.screenPadding, paddingTop: space.l},
  publish: {paddingHorizontal: space.screenPadding, paddingTop: space.l},
  summary: {marginBottom: space.s, lineHeight: 18},
  simHint: {marginTop: space.s},
  sim: {alignItems: 'center'},
  simToggle: {flexDirection: 'row', justifyContent: 'center', marginTop: space.m, flexWrap: 'wrap'},
  simChip: {marginHorizontal: space.xs, marginBottom: space.xs},
  /* 2026-12-15（站长）：「这个界面要能快速区分亮屏 / 息屏，着重显示。」 */
  previewModeRow: {flexDirection: 'row', gap: space.s, marginTop: space.m, paddingHorizontal: space.screenPadding},
  previewModeBtn: {
    flex: 1,
    minHeight: 84,
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
    borderRadius: radius.lg,
    borderWidth: 1.5,
    borderColor: colors.line2,
    backgroundColor: colors.panel,
  },
  previewModeBtnOn: {backgroundColor: colors.accent, borderColor: colors.accent},
  previewModeBtnAodOn: {backgroundColor: colors.text, borderColor: colors.text},
  randomFillBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.s,
    marginTop: space.s,
    marginHorizontal: space.screenPadding,
    minHeight: 48,
    borderRadius: radius.lg,
    backgroundColor: colors.accent,
    paddingHorizontal: space.m,
  },
  timePresets: {flexDirection: 'row', justifyContent: 'center', flexWrap: 'wrap', marginTop: space.s, paddingHorizontal: space.screenPadding},
  aodBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.s,
    paddingHorizontal: space.l,
    paddingVertical: 4,
    borderRadius: radius.pill,
    backgroundColor: colors.text,
  },
  timeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: space.s,
    paddingHorizontal: space.screenPadding,
  },
  timeLabel: {width: 52},
  timeSlider: {flex: 1},
  checklist: {
    backgroundColor: colors.panel,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    padding: space.l,
    marginTop: space.l,
  },
  checkTitle: {marginBottom: space.s},
  checkRow: {flexDirection: 'row', alignItems: 'flex-start', marginBottom: space.xs},
  checkText: {marginLeft: space.s, flex: 1},
  installGuide: {marginTop: space.l, lineHeight: 18},
  installedCard: {
    marginTop: space.l,
    backgroundColor: colors.panel,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    padding: space.l,
  },
  installedHead: {flexDirection: 'row', alignItems: 'center', gap: space.s, marginBottom: space.xs},
  installedHint: {lineHeight: 18},
  gap: {height: space.m},
  gapSmall: {marginTop: space.s},
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.screenPadding,
    paddingTop: space.s,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.line,
    backgroundColor: colors.bg,
  },
  /* 独立发布页（整屏） */
  publishScreen: {flex: 1, backgroundColor: colors.bg},
  publishHead: {
    height: 52,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.m,
  },
  publishBack: {width: 36, height: 36, alignItems: 'center', justifyContent: 'center'},
  publishTitle: {flex: 1, textAlign: 'center'},
  publishErrorBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space.s,
    marginHorizontal: space.l,
    marginTop: space.s,
    paddingHorizontal: space.m,
    paddingVertical: space.s,
    borderRadius: radius.md,
    backgroundColor: colors.panel2,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.err,
  },
  publishErrorText: {flex: 1, minWidth: 0, lineHeight: 18},
  footBtn: {minWidth: 84},
  footGrow: {flex: 1},
  sheetBody: {paddingHorizontal: space.screenPadding, paddingTop: space.l, paddingBottom: 40},
  sheetTitle: {marginBottom: space.xs},
  sheetHint: {marginBottom: space.m},
  fontList: {maxHeight: 420, marginBottom: space.m},
  fontLoadBox: {gap: 6, paddingVertical: space.m},
  fontLoadTrack: {height: 5, borderRadius: 3, backgroundColor: colors.panel2, overflow: 'hidden'},
  fontLoadFill: {height: 5, width: '42%', borderRadius: 3, backgroundColor: colors.accent, opacity: 0.65},
  fontItem: {
    paddingVertical: space.m,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  fontItemOn: {backgroundColor: colors.accentSoft},
  fontProgressBox: {marginTop: 6, gap: 4},
  fontProgressTrack: {height: 4, borderRadius: 2, backgroundColor: colors.panel2, overflow: 'hidden'},
  fontProgressFill: {height: 4, borderRadius: 2, backgroundColor: colors.accent},
  input: {
    backgroundColor: colors.panel2,
    borderRadius: radius.md,
    paddingHorizontal: space.m,
    paddingVertical: space.m,
    color: colors.text,
    fontSize: 14,
  },
  inputArea: {minHeight: 84, textAlignVertical: 'top'},
});
