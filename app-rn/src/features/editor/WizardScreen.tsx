import {BackButton} from '../../ui/BackButton';
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import Animated, {runOnJS, useAnimatedStyle, useSharedValue, withTiming} from 'react-native-reanimated';
import {
  ActivityIndicator,
  Alert,
  AppState,
  BackHandler,
  Image,
  Modal,
  PixelRatio,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import {Gesture, GestureDetector} from 'react-native-gesture-handler';
import Svg, {Circle, Line} from 'react-native-svg';
import {DEFAULT_SAFE_AREA_INSET_PERCENT, watchfaceSafeAreaBounds} from '../../editor-core/SafeArea.mjs';
import {pick, keepLocalCopy, isErrorWithCode, errorCodes} from '@react-native-documents/picker';
import RNFS from 'react-native-fs';
import {useFocusEffect, useRoute, type RouteProp} from '@react-navigation/native';
import {useSafeNavigation as useNavigation} from '../../app/navigation/useSafeNavigation';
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
import {
  controlSlotPagesForEditor,
  nextControlPageId,
} from '../../../../src/watchfaces/editor/ControlSlotPages.mjs';
import {useToast} from '../../ui/Toast';
import {Slider} from '../../ui/Slider';
import {useAccount} from '../../app/providers/AccountProvider';
import {openLoginPrompt} from '../../app/loginPrompt';
import {blockMarketUpload} from '../../app/marketUploadGate';
import {mark} from '../../app/breadcrumb';
import {markEditorDiagInactive, setEditorDiagContext} from '../../app/diagnostics/context';
import {collectDiagnosticsBundle} from '../../app/diagnostics/report';
import {slimDiagnosticsForFeedback} from '../../app/diagnostics/feedbackSlim';
import {trackInstallStep} from '../../app/appStats';
import {traceFunction} from '../../app/recorder/recorder';
import {getDraft, takeDraftTooBig, saveDraft, subscribeDraftName} from '../../data/local/drafts';
import {linkPublishedDraft} from '../../data/local/publishedLinks';
import {takePendingSimpleDesign} from '../../data/local/pendingSimpleDesign';
import {saveCompiledPackage} from '../install/installPackageStore';
import {enqueuePublishFailure} from '../../data/local/outboxRunner';
import {listFonts, loadFontBytes, loadNativeFont, prepareDesignFonts, previewFontFamily, notePreviewFontLoaded, saveUploadedFont, hasWebPreviewFont, type FontEntry} from '../../data/local/fonts';
import {decodeBase64, encodeBase64} from '../../data/local/base64';
import {readOfficialFontFrames} from '../../data/remote/officialFonts';
import {OfficialFontPicker} from '../../components/OfficialFontPicker';
import {OpenFontPicker} from '../editor-pro/panels/OpenFontPicker';
import {kv} from '../../data/local/kv';
import {registerFont, renderDesignPreview, validationErrors, normalizeTargetId, editorDesignFromPackage} from '../../engine/bridge';
import {promoteEngineBackground} from '../../engine/host/client';
import {materializeDesignAssets} from '../../data/local/materialize';
import {loadSourceSnapshot, sourceSnapshotEntryFileUri} from '../../data/local/sourceSnapshot';
import {isFullDesign} from './openAsEditor';
import {compileSimpleDesign} from '../publish/compilePipeline';
import {buildWizardPayload} from './wizard/wizardPreview';
import {publishPackage} from '../../data/remote/binPublish';
import {API_BASE} from '../../data/remote/RemoteMarketRepository';
import {ShareSheet} from '../../components/ShareSheet';
import {StageNextButton} from '../../components/StageNextButton';
import {WatchConnectSheet} from '../../components/WatchConnectSheet';
import {useWatchConnection} from '../../ble/useWatchConnection';
import {publishRightsOf} from '../../../../src/watchfaces/editor/PublishRights.mjs';
import {bleSession} from '../../ble/session';
import {DEFAULT_PUBLISH_MODEL, PUBLISH_MODELS, type PublishModel} from '../../domain/publishModels';
import {ModelStep, ElementsStep} from './panels/BasicSteps';
import {ensureSlotIconPaints} from '../../components/IconPickerSheet';
import {FeedbackSheet} from '../editor-pro/panels/FeedbackSheet';
import {EarlyTestModal} from '../../ui/EarlyTestModal';
import {BackgroundStep} from './panels/BackgroundStep';
import {StyleStep} from './panels/StyleStep';
import {AodStep} from './panels/AodStep';
import {AodBackgroundStep} from './panels/AodBackgroundStep';
import {EditorCanvas, type GestureMeta} from './canvas/EditorCanvas';
import {CanvasStage} from './canvas/CanvasStage';
import {DecodedImage, StableImage, type ShownFrame} from './canvas/StableImage';
import {
  createBlankDesign,
  layoutSplitDateRow,
  layoutSplitMetricPair,
  layoutSplitTimeRow,
  makeLayer,
  makeSlotIconLayer,
  migrateSimpleDefaultSizes,
  migrateSlotIconsToIconLayers,
  migrateSplitDateDesign,
  repairOversizedIconLayers,
  placeLayer,
  placeLayerGroup,
  SINGLETON_KINDS,
  SPLIT_METRIC_KINDS,
  targetById,
} from './wizard/createDesign';
import {
  checkStep,
  nextStepId,
  visibleSteps,
  type StepId,
  WIZARD_STEPS,
} from './wizard/steps';
import {hideDownloadProgress} from '../../data/local/downloadProgress';
import {
  advanceInstallProgress,
  beginInstallProgress,
  completeInstallProgress,
  failInstallProgress,
  pauseInstallProgress,
  peekInstallProgress,
  resetInstallProgress,
  useInstallProgress,
} from '../install/installProgress';
import {compileStageRatio} from '../install/installPhaseMap';
import {InstallProgressBar} from '../install/InstallProgressBar';
import {InstallStalledHint} from '../install/InstallStalledHint';
import {useInstallStall} from '../install/useInstallStall';
import {
  clearsAutoContrast,
  contrastDefaults,
  readWallpaperTone,
  recolorAutoLayers,
  withAutoContrast,
  type WallpaperTone,
} from './wizard/wallpaperTone';
import {aodFollowLightLayers, buildHybridDesignFromSource, componentOfLayer, dedupeSingletonLayers, designJsonFromEditor, simpleAodBackgroundOverscan, simpleBackgroundOverscan, sourceDateAddConflict} from '../../editor-core/designFromEditor.mjs';
import {buildDragSnapshotMeta, canReuseDragSnapshot, dragDesignReuseFingerprint, dragLayerDesignParts, isValidDragSlice, visibleBoundsMapOfLayers, withDragSliceEvidence} from '../../editor-core/DragLayerCompose.mjs';
import {createDragBundleCache, preheatCandidatesOf} from '../../editor-core/DragRenderCache.mjs';
import {recordEditorEvent, recordEditorMetric, recordEditorWait} from '../../editor-core/EditorDiagnostics.mjs';
import {AOD_OUTLINE_WIDTH, outlineAodDesign} from '../../editor-core/aodOutline.mjs';
import {officialKindFor} from '../../../../src/watchfaces/editor/DesignFontExport.mjs';
import {migrateSourceEditModel, withExplicitSourceDeletions} from '../../editor-core/SourceEditModel.mjs';
import {pairedSplitMetricLayer} from '../../editor-core/SplitLayerPair.mjs';
import {
  PREVIEW_STYLE_DEBOUNCE_MS,
  createGenerationGate,
  editorRenderScreenOf,
  isPureMovePatch,
  layerStateSignature,
  hashText,
  paintedFrameKeyOf,
  resourceDigestOf,
  resolveDrawPlan,
  resolveDragPlan,
  resolveStageFrameHandoff,
  shouldShowPreviewWaiting,
  touchFrameCache,
  trimFrameCache,
  wizardScopeKeyOf,
} from '../../editor-core/CanvasFramePlan.mjs';
import type {RootStackParamList} from '../../app/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;

/** FX-2757：照片手势/样式 worklet 异常统一回到 JS 侧结构化记录，禁止静默吞掉。 */
function reportPhotoGestureError(gesture: string, phase: string, message: string) {
  try {
    const stack = new Error().stack || '';
    if (typeof console !== 'undefined' && typeof console.warn === 'function') {
      console.warn('[WizardScreen] photo gesture callback failed:', JSON.stringify({gesture, phase, message, stack}));
    }
  } catch {
    /* 日志失败不影响手势恢复 */
  }
}

type PreviewFrameMeta = {
  key: string;
  scopeKey: string;
  uri: string;
  revision: string;
  screen: number;
  paintRects: Array<{componentId?: string; sourceLayerId?: string; paint?: {x: number; y: number; w: number; h: number} | null}>;
  master: {width: number; height: number} | null;
};

const HISTORY = 30;
/* 2026-12-18：连续 2 次改动就立刻落盘（站长：做两步操作就该存一下）。 */
const AUTOSAVE_EDITS = 2;

/** FX-2675：息屏默认 follow（跟随亮屏）。第 6/7 步展示的是同一份亮屏层（排除前景图）；
 *  真正对息屏做任何编辑前先物化一份 custom 层，之后才是独立息屏。 */
function materializeAodDesign(design: EditorDesign): EditorDesign {
  if (!design || design.aod.mode === 'custom') return design;
  return {
    ...design,
    aod: {
      ...design.aod,
      mode: 'custom',
      layers: (aodFollowLightLayers(design.layers) as Layer[]).map(layer => ({...layer})),
    },
  };
}

function effectiveAodLayers(design: EditorDesign | null): Layer[] {
  if (!design) return [];
  if (design.aod.mode === 'custom') return design.aod.layers;
  return (aodFollowLightLayers(design.layers) as Layer[]).map(layer => ({...layer}));
}

function draftOf(design: EditorDesign, step: string): Draft {
  return {
    id: design.id,
    name: design.name,
    targetId: design.targetId,
    ...(design.modelOptionId ? {modelOptionId: design.modelOptionId} : null),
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

const isoAtLocalMinutes = (minutes: number, dayOffset = 0): string => {
  const d = new Date();
  if (dayOffset) d.setDate(d.getDate() + dayOffset);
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

function canvasSizeOfStep(_stepId: StepId, width: number): number {
  /* FX-2762（第 4 轮）：预取帧的尺寸必须与「实际舞台画布」(canvasSize，非全屏时
     Math.min(width - 12, 360)) 完全一致；旧公式多减了 padding，窄屏 276 vs 308 会永远命不中。 */
  return Math.min(
    width - 12,
    /* FX-2755：所有步骤共用同一画布尺寸，避免 320↔360 切换造成 scope 失效/整块灰屏。 */
    360,
  );
}

/** 元素/样式、息屏背景/息屏元素/息屏样式是同一张编辑画布：共用 frame key，上一步下一步不重烘不闪。 */
function previewFramePageOf(stepId: StepId): string {
  return stepId === 'elements' || stepId === 'style' || stepId === 'aodBackground' || stepId === 'aodElements' || stepId === 'aodStyle'
    ? 'edit'
    : stepId;
}

function engineValuesOf(sceneValues: Record<string, number> | undefined): Record<string, number> | undefined {
  return sceneValues
    ? {...sceneValues, ...(typeof sceneValues.heart === 'number' ? {heartRate: sceneValues.heart} : {})}
    : undefined;
}


/** 拖动底图/切片缓存键：必须带被拖的那一层 id（底图排除了它），但带 3↔4 / 6↔7 共用。 */
function dragFrameKeyOf({
  updatedAt,
  stageAod,
  canvasSize,
  renderScreen,
  layerId,
  resourceDigest,
  controlPage = '',
  previewMinutes = 0,
  dayOffset = 0,
  sceneKey = '',
}: {
  updatedAt: string;
  stageAod: boolean;
  canvasSize: number;
  renderScreen?: number;
  layerId: string;
  resourceDigest: string;
  controlPage?: string;
  /** FX-2657：时间/读数也进键 —— 跨分钟只换了读数却没换切片，拖动时数字会跳回旧值。 */
  previewMinutes?: number;
  dayOffset?: number;
  sceneKey?: string;
}): string {
  return [
    updatedAt,
    stageAod ? 'aod' : 'bright',
    canvasSize,
    `render=${renderScreen ?? ''}`,
    layerId,
    resourceDigest,
    `cp=${controlPage || ''}`,
    `scene=${previewMinutes}:${dayOffset}:${sceneKey}`,
  ].join('|');
}

/* FX-2752：缓存绑定到新键时必须同步更新冻结元数据里的 key/designVersion/generation；
   几何（origin/paintBounds/screen）仍保持原生成快照，绝不拿新 layer 反推。 */
function reboundDragBundle<T extends {key: string; activeKey: string; generation: number; meta: any}>(
  bundle: T,
  key: string,
  designVersion?: string,
  generation?: number,
): T {
  const nextGeneration = Number.isFinite(Number(generation)) ? Number(generation) : bundle.generation;
  return {
    ...bundle,
    key,
    activeKey: key,
    generation: nextGeneration,
    meta: {
      ...bundle.meta,
      key,
      generation: nextGeneration,
      designVersion: designVersion != null ? designVersion : bundle.meta?.designVersion,
    },
  };
}

function previewKeyOf({
  design,
  stepId: step,
  stageAod,
  previewOverride,
  canvasSize,
  renderScreen,
  previewMinutes,
  sceneValues,
  revision,
  resourceDigest,
  dayOffset = 0,
  controlPage = '',
}: {
  design: EditorDesign | null;
  stepId: StepId;
  bgKey?: string;
  bgOnlyPreview?: boolean;
  stageAod: boolean;
  previewOverride: boolean;
  editingLayer?: string | null;
  canvasSize: number;
  renderScreen?: number;
  previewMinutes: number;
  sceneValues: Record<string, number> | undefined;
  revision?: string;
  resourceDigest?: string;
  dayOffset?: number;
  controlPage?: string;
}): string {
  const rev = revision != null ? revision : (design?.updatedAt ?? '');
  const res = resourceDigest || resourceDigestOf(design);
  const page = previewFramePageOf(step);
  const mode = stageAod ? 'aod' : 'bright';
  const layerSig = `${layerStateSignature(design?.layers)}|${layerStateSignature(design?.aod?.layers)}`;
  /* FX-2762：5/6/7 共用 'edit' 页后，第 5 步在「还没有可见息屏元素」时只出息屏底（照片/背景由叠加层负责），
     第 6/7 步必须出完整息屏；渲染选项不同绝不能撞同一个 key，否则第 7 步会复用无背景/无元素的第 5 步帧。 */
  const aodVisibleCount = design
    ? (design.aod?.mode === 'custom'
      ? (design.aod?.layers ?? [])
      : (aodFollowLightLayers(design.layers) as Layer[]))
      .filter(l => l && l.visible !== false).length
    : 0;
  const renderOpt = step === 'background'
    ? 'bg-only'
    : step === 'aodBackground'
      ? (aodVisibleCount > 0 ? 'full' : 'aod-bg-only')
      : 'full';
  return [
    'wiz-v3',
    design ? 'd' : 'null',
    design?.id ?? '',
    /* 2026-12-19（站长）：统一真实引擎画面后，每一步都必须吃最新设计稿（rev=updatedAt），
       不能再用 bgKey 冒充修订号 —— 否则加元素/改样式预览不动，拖动时框和元素分家。 */
    `rev=${rev}`,
    String(design?.layers?.length ?? 0),
    String(design?.aod?.layers?.length ?? 0),
    /* 元素/样式共用同一张 frame key（3↔4、6↔7 切换不重烘）；亮/息屏由 mode 区分。 */
    `page=${page}`,
    `pages=${page}/${mode}`,
    `mode=${mode}`,
    `opt=${renderOpt}`,
    previewOverride ? 'override' : '',
    `size=${canvasSize}`,
    `render=${renderScreen ?? ''}`,
    /* 同一份时间/读数：第 8 步默认场景与第 3/6 步用同一套预览样例；选场景/滑杆才改这里。 */
    `scene=${previewMinutes}:${dayOffset}:${JSON.stringify(sceneValues ?? null)}`,
    /* 第 13 轮：资源摘要（背景/图层图/图标 paint/字体帧）进键，同长度不同内容不再撞缓存。 */
    `res=${res}`,
    `layers=${layerSig}`,
    /* FX-2656：控件槽当前页也进键 —— 换页必须重渲染。 */
    `cp=${controlPage || ''}`,
  ].join('|');
}

/** FX-2665/2668：简易图层需要的官方字模种类（时间/数据=数字，星期=星期，月份标=月份）。
 *  与编译/网页共用 `officialKindFor`；普通输入文字 / 进度返回 '' = 不支持官方字模。 */
function layerOfficialFontKind(layer: {kind?: string; dateFormat?: string; datePart?: string; monthFormat?: string} | null | undefined): 'digits' | 'week' | 'month' | '' {
  if (!layer) return '';
  const component = componentOfLayer(layer as any, 0);
  const kind = String(component ? officialKindFor(component) || '' : '');
  return kind === 'digits' || kind === 'week' || kind === 'month' ? kind : '';
}

/** 简易图层需要的官方字模种类（弹窗默认分类与选错拦截）；不支持时退回 digits 仅用于默认分类。 */
function simpleOfficialFontKind(layer: {kind?: string; dateFormat?: string} | null | undefined): 'digits' | 'week' | 'month' {
  return layerOfficialFontKind(layer) || 'digits';
}

/** 编译浮层：自己订阅安装进度（只重渲染这一层），避免编辑器主屏每 40ms 跟着整屏重渲染造成卡顿。
    定义放在 WizardScreen 之前，保证主组件早退分支之后不再出现 hook 调用。 */
function CompileProgressOverlay({
  busy,
  prepFailed,
  errorText,
  onRetry,
  onClose,
}: {
  busy: boolean;
  prepFailed: boolean;
  errorText: string;
  onRetry: () => void;
  onClose: () => void;
}) {
  const installProgress = useInstallProgress();
  const running = installProgress.status === 'running' || installProgress.status === 'done';
  const compileStalled = useInstallStall(Boolean(busy) && installProgress.status === 'running', installProgress.percent);
  const failed = installProgress.status === 'failed' || prepFailed;
  if (!busy && !prepFailed && installProgress.status !== 'failed') return null;
  if (!failed && !running) return null;
  return (
    <View style={styles.installPrepOverlay} accessibilityViewIsModal>
      <View style={styles.installPrepCard}>
        <Text variant="title" weight="800" align="center">
          {prepFailed ? '编译失败' : '编译中'}
        </Text>
        <InstallProgressBar
          percent={installProgress.percent}
          shimmer={installProgress.status === 'running' && (installProgress.atCeiling || compileStalled)}
          height={10}
          style={styles.installPrepBar}
        />
        <Text variant="secondary" weight="700" align="center" style={styles.installPrepPct}>
          {installProgress.percent}%
        </Text>
        {failed ? (
          <>
            <Text variant="caption" color="err" align="center" style={styles.installPrepError}>
              {installProgress.error || errorText || '编译失败，请重试。'}
            </Text>
            <View style={styles.installPrepActions}>
              <Button label="重试" onPress={onRetry} style={styles.installPrepBtn} />
              <Button label="关闭" variant="secondary" onPress={onClose} style={styles.installPrepBtn} />
            </View>
          </>
        ) : compileStalled ? (
          <InstallStalledHint label="仍在编译中，请不要退出" style={styles.installPrepHint} />
        ) : (
          <Text variant="caption" color="muted2" align="center" style={styles.installPrepHint}>
            正在编译安装包，请保持应用打开
          </Text>
        )}
      </View>
    </View>
  );
}

export function WizardScreen() {
  const nav = useNavigation<Nav>();
  const route = useRoute<RouteProp<RootStackParamList, 'Wizard'>>();
  /* FX-2688：从「我的表盘 / 我的投稿」改稿重提进来时带原投稿 key；发布时原地覆盖 + 重新审核。 */
  const resubmitWorkKey = String(route.params?.resubmitWorkKey || '').trim();
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const account = useAccount();
  const watchConn = useWatchConnection();
  const {width, height} = useWindowDimensions();
  /* FX-2658：安装前必须先连蓝牙（复用全局 WatchConnectSheet）；未连接不允许编译/发送，避免空连接直装闪退。 */
  const [connectOpen, setConnectOpen] = useState(false);
  const pendingInstallRef = useRef<PublishModel | null>(null);
  const installBusyRef = useRef(false);
  /* FX-2660：编译代次。关闭安装页/离开编辑器时作废当前代次，旧编译完成不再偷偷跳安装页，
     也不会让重新进入时还残留「正在编译」。 */
  const installRunRef = useRef(0);
  const busyRef = useRef(false);
  /* R3：异步字体应用的竞态锁/代次 —— 同图层旧字体下载完成时不得覆盖后来选的新字体。 */
  const fontApplyBusyRef = useRef(false);
  const fontApplySeqRef = useRef<Map<string, number>>(new Map());
  const nextFontApplySeq = (layerId: string) => {
    const next = (fontApplySeqRef.current.get(layerId) || 0) + 1;
    fontApplySeqRef.current.set(layerId, next);
    return next;
  };
  const compiledRevisionOf = (value: EditorDesign): string => {
    try {
      return `${String((value as any).updatedAt || '')}:${resourceDigestOf(value)}:${hashText(JSON.stringify(value))}`;
    } catch {
      return `${String((value as any).updatedAt || '')}:${resourceDigestOf(value)}`;
    }
  };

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
  /* FX-2714：只有用户明确点选了隐藏控件槽图标层时才允许它保持选中；进步骤自动选择仍只挑可见层。 */
  const aodHiddenPickRef = useRef('');
  const [history, setHistory] = useState<EditorDesign[]>([]);
  const [future, setFuture] = useState<EditorDesign[]>([]);
  /* 2026-12-15（站长）：向导只能一步一步往后走（不能从第 4 步直接跳第 7 步）；
     已经到过的步骤会记在 reached 里，之后可以随时点回去（例如到第 7 步后回看第 4 步）。 */
  const [reached, setReached] = useState<Set<StepId>>(() => new Set<StepId>(['model']));
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [loadError, setLoadError] = useState('');
  /* FX-2657：拖动/改尺寸/松手等新整帧期间冻结自动换分钟，避免拖到一半整帧时间跳变。 */
  const interactingRef = useRef(false);

  /* FX-2656：控件槽分页（一次只画一页）。当前页 = 当前指标页（slot:<metric>）或同族组页
     （group:battery / group:date:…）；点预览右下角「下一页」循环切换，和 Link / 完整编辑器一致。 */
  const [controlPage, setControlPage] = useState<string | null>(null);
  const designIdForControl = String(design?.id || '');
  const designLayersForControl = design?.layers;
  const designSourceForControl = (design as any)?.sourceDesign;
  const controlPagesInfo = useMemo(() => {
    const srcComponents = Array.isArray(designSourceForControl?.components) ? designSourceForControl.components : [];
    return controlSlotPagesForEditor({layers: designLayersForControl || [], components: srcComponents});
  }, [designLayersForControl, designSourceForControl, designIdForControl]);
  const currentControlPage = useMemo(() => {
    const pages = controlPagesInfo.pages;
    if (!pages.length) return '';
    if (controlPage && pages.some(page => page.id === controlPage)) return controlPage;
    const preferred = controlPagesInfo.slotLayer?.slotPreview ? `slot:${controlPagesInfo.slotLayer.slotPreview}` : '';
    if (preferred && pages.some(page => page.id === preferred)) return preferred;
    return pages[0]?.id || '';
  }, [controlPagesInfo, controlPage]);
  const slotPreviewForControl = String(controlPagesInfo.slotLayer?.slotPreview || '');
  const slotControlPageId = slotPreviewForControl ? `slot:${slotPreviewForControl}` : '';
  const slotControlPageExists = Boolean(slotControlPageId) && controlPagesInfo.pages.some(page => page.id === slotControlPageId);
  useEffect(() => {
    if (slotControlPageExists) setControlPage(slotControlPageId);
  }, [slotControlPageId, slotControlPageExists]);
  useEffect(() => {
    setControlPage(null);
  }, [designIdForControl]);
  const hiddenControlLayerIds = useMemo(() => {
    const pages = controlPagesInfo.pages;
    if (!pages.length) return new Set<string>();
    const page = pages.find(item => item.id === currentControlPage) || pages[0];
    const keep = new Set(page.layerIds || []);
    return new Set(controlPagesInfo.allLayerIds.filter(id => !keep.has(id)));
  }, [controlPagesInfo, currentControlPage]);
  /* 传给 EditorCanvas 的预览设计（只改视图，不回写设计稿）：
     ① 非当前页的同族层隐藏（不画选框、不响应点选拖拽）；
     ② 槽指标页：若槽层还停在源包原位，选框/热区跟着该指标自己的 rect 走（与引擎按 slot.rect
        画出来的像素同一位置，不会选框留在首指标、画面跑到宽盒里）。挪过槽层就按新盒，不再用旧 rect。 */
  const canvasDesign = useMemo(() => {
    if (!design) return design;
    const page = controlPagesInfo.pages.find(item => item.id === currentControlPage);
    const metric = page?.kind === 'slot' ? String(page.metric || '') : '';
    const slotLayerId = controlPagesInfo.slotLayerId;
    const viewLayer = (layer: Layer): Layer => {
      let next: Layer = layer;
      if (hiddenControlLayerIds.has(String(layer.id || ''))) next = {...next, visible: false};
      if (metric && slotLayerId && String(layer.id || '') === slotLayerId) {
        const src = (layer as any).slotSource;
        const srcBox = src?.box;
        const sameBox = srcBox
          && Math.abs((Number(layer.w) || 0) * 800 - Number(srcBox.w || 0)) <= 1.2
          && Math.abs((Number(layer.h) || 0) * 800 - Number(srcBox.h || 0)) <= 1.2
          && Math.abs((Number(layer.x) || 0) * 800 - (Number(srcBox.x || 0) + Number(srcBox.w || 0) / 2)) <= 1.2
          && Math.abs((Number(layer.y) || 0) * 800 - (Number(srcBox.y || 0) + Number(srcBox.h || 0) / 2)) <= 1.2;
        const slot = sameBox && Array.isArray(src?.slots)
          ? (src.slots as any[]).find(item => String(item?.id || '') === metric)
          : null;
        const rect = slot?.rect;
        if (rect && [rect.x, rect.y, rect.w, rect.h].every((v: unknown) => Number.isFinite(Number(v))) && Number(rect.w) > 0 && Number(rect.h) > 0) {
          next = {
            ...next,
            x: Math.min(1, Math.max(0, (Number(rect.x) + Number(rect.w) / 2) / 800)),
            y: Math.min(1, Math.max(0, (Number(rect.y) + Number(rect.h) / 2) / 800)),
            w: Math.max(0.01, Math.min(1, Number(rect.w) / 800)),
            h: Math.max(0.01, Math.min(1, Number(rect.h) / 800)),
          };
        }
      }
      return next;
    };
    /* FX-2700 / FX-2702：息屏默认 follow 时 design.aod.layers 是空的，而 EditorCanvas 的
       aod 分支只读 design.aod.layers。必须始终把 effectiveAodLayers(design) 交给画布；
       以前「没有控件分页/指标」时这里提前 return design，导致第 5/6/7 步息屏元素点不到也拖不动。 */
    const aodCanvasStep = step === 'aodElements' || step === 'aodStyle' || step === 'aodBackground';
    if (!hiddenControlLayerIds.size && !metric && !aodCanvasStep) return design;
    const aodCanvasLayers = aodCanvasStep
      ? effectiveAodLayers(design)
      : (design.aod?.layers || []);
    const canvasDesignOut = {
      ...design,
      layers: (design.layers || []).map(viewLayer),
      ...(design.aod
        ? {aod: {...design.aod, layers: aodCanvasLayers.map(viewLayer)}}
        : null),
    };
    return canvasDesignOut;
  }, [design, hiddenControlLayerIds, controlPagesInfo, currentControlPage, step]);
  /* 换页后若当前选中层正好被隐藏（例如从槽指标页切到电量/日期页），把选中挪到当前页那一层。 */
  useEffect(() => {
    if (!hiddenControlLayerIds.size) return;
    if (!selectedLight || !hiddenControlLayerIds.has(selectedLight)) return;
    const page = controlPagesInfo.pages.find(item => item.id === currentControlPage);
    const nextSel = ((page?.layerIds || []) as string[]).find(id => !hiddenControlLayerIds.has(id)) || controlPagesInfo.slotLayerId || null;
    if (nextSel && nextSel !== selectedLight) setSelectedLight(nextSel);
  }, [hiddenControlLayerIds, currentControlPage, selectedLight, controlPagesInfo]);

  const [busy, setBusy] = useState(false);
  const [compilePercent, setCompilePercent] = useState<number | null>(null);
  const [prepFailed, setPrepFailed] = useState(false);
  /** FX-2698：全屏摆位底栏实测高度（适配小屏 / 系统字体 / 安全区），画布按剩余高度自适应。 */
  const [fsPadHeight, setFsPadHeight] = useState(236);
  /* 预览左下角的「亮屏 / 息屏」开关：只切换预览，不改变正在编辑的步骤。 */
  const [previewAod, setPreviewAod] = useState<boolean | null>(null);
  useEffect(() => {
    setPreviewAod(null);
  }, [step]);
  const [busyStage, setBusyStage] = useState('');
  const [installed, setInstalled] = useState(false);
  const [compiledModel, setCompiledModel] = useState<PublishModel | null>(null);
  const [compiledBin, setCompiledBin] = useState<{
    bytes: Uint8Array;
    targetId: string;
    magic: string;
    sha256: string;
    /** R3/R4：当前修订的 COROS 成品归档 ZIP，只保留给安装/发布入口；设计源包仅供本地编辑。 */
    archiveZip?: Uint8Array;
    /** R3：本次编译对应的设计修订；设计再改后旧编译结果为过期，禁止复用。 */
    revision?: string;
  } | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [publishedUrl, setPublishedUrl] = useState('');
  const [shareOpen, setShareOpen] = useState(false);
  /* FX-2237aq：最后一步先只做「模拟」，点右下角「发布」才切到发布页（同一屏两态）。 */
  const [publishOpen, setPublishOpen] = useState(false);
  /* FX-2695：全屏摆位模式（表盘最大化、底部操作项，效果对齐网页端全屏模式）。 */
  const [fullscreen, setFullscreen] = useState(false);
  const [nudgeStep, setNudgeStep] = useState<1 | 10>(1);
  /* FX-2319（站长）：发布/安装整屏 Modal 会盖住根级 Toast —— 编译/安装报错必须显示在这个页面里。 */
  const [publishError, setPublishError] = useState('');
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  /* 2026-12-24 站长：打开编辑器先强弹「早期测试版本」提示，必须点按钮关闭。 */
  const [earlyTestOpen, setEarlyTestOpen] = useState(true);
  /* FX-2237ac：测试页的模拟状态放到页面级 —— 圆形预览固定在顶部，下面的控件单独滚动。 */
  const [simAod, setSimAod] = useState(false);
  /* 2026-12-14（站长）：预览时间默认用手机当前时间（不是写死的 10:24）。 */
  const [simMinutes, setSimMinutes] = useState(() => {
    const d = new Date();
    return d.getHours() * 60 + d.getMinutes();
  });
  const [simSceneId, setSimSceneId] = useState('');
  /* 2026-12-18（站长：日期目前还没法调）：第 8 步除了时间，还要能挑「哪一天」——
     日期层/星期层/月相这类组件只有换一天才看得出对不对。0 = 今天。 */
  const [simDayOffset, setSimDayOffset] = useState(0);
  const [simRandomValues, setSimRandomValues] = useState<Record<string, number> | null>(null);
  /* FX-2706：普通编辑默认收起把手（选中仍有选框）；进入全屏摆位时自动打开，全屏里仍可手动开关。 */
  const [handles, setHandles] = useState(false);
  /* FX-2658：画布左上角「网格」、右上角「对齐」（吸附：边缘/中心/同尺寸）。 */
  const [gridOn, setGridOn] = useState(false);
  const [snapOn, setSnapOn] = useState(true);
/* 2026-12-26：安全区辅助线默认显示（对齐 Link 的 center + safe-area guides 配色与虚线）；
   用户可在画布左上角关掉。安全区只作为设计参考，不改变表盘数据。 */
const [safeAreaOn, setSafeAreaOn] = useState(true);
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
  /* FX-2658：亮屏壁纸（backgroundImage）与息屏壁纸（aod.backgroundImage）共用同一套拖动/双指缩放。 */
  const photoIsAod = step === 'aodBackground';
  const activePhotoUri = String((photoIsAod ? design?.aod?.backgroundImage : design?.backgroundImage) || '');
  useEffect(() => {
    if (!activePhotoUri) {
      setPhotoAspect(null);
      return;
    }
    let alive = true;
    try {
      Image.getSize(
        activePhotoUri,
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
  }, [activePhotoUri]);

  const latest = useRef<{design: EditorDesign | null; step: StepId}>({design: null, step: 'model'});
  /* FX-2666：滑杆拖动先连续 live（不写历史）、松手 commit 才记一次撤销。记下 live 开始前的稿子，
     撤销才能回到拖动前（以前 commit 把已经 live 过的当前稿推进历史 ⇒ 撤销没有反应）。 */
  const liveHistoryBaseRef = useRef<{id: string; scope: 'light' | 'aod'; design: EditorDesign} | null>(null);
  /* FX-2706：滑杆 onLive 连续更新时，标记最近一次实时改动时间：
     1) 自动保存只走 900ms 防抖，不再每 2 个 tick 就整份写盘；
     2) 连续拖动期间主预览用 1× 分辨率快速跟手，松手提交后恢复 2×。 */
  const liveEditingAtRef = useRef(0);
  /* 自动保存计数的基准：距上次落盘累计了几次改动（≥2 次立刻存，见下面的自动保存 effect）。 */
  const editsSinceSave = useRef(0);
  /* renderCoverB64 定义在 previewUri state 之前，用 ref 取当前引擎预览图（避免 TDZ）。 */
  const previewUriRef = useRef<string | null>(null);
  /* FX-2663：当前亮屏最新整帧（key+dataURL）—— 保存/离开时直接复用，不再为了封面重渲一次引擎。 */
  const brightPreviewRef = useRef<{key: string; uri: string} | null>(null);
  const previewKeyRef = useRef('');
  const leavingRef = useRef(false);
  /* FX-2681（站长：装完表盘点返回回到编辑器后，左上角返回没反应、整个软件卡死）：
     以前安装成功在同一个同步调用里 `setPublishOpen(false)` + `nav.navigate('Install')`。
     发布页是个原生全屏 Modal —— 它还在退场动画里时新页面已经被推入，Modal 的原生
     presentation 会留下/错位，回到编辑器后触摸被这层看不见的 Modal 吃掉。
     现在统一改成：先关 Modal，等 `onDismiss`（Android 偶发不回调时 420ms 兜底）再导航。 */
  const publishNavRef = useRef<{timer: ReturnType<typeof setTimeout> | null; action: (() => void) | null}>({
    timer: null,
    action: null,
  });
  /* 封面与画布使用同一引擎输出；失败时只保留上一张真实帧，不再用自绘假内容兜底。 */

  /* FX-2237bd：第一帧真正上屏之后再记一步 ——
     有这条却崩 = 「挂上去了、之后才崩」；没有这条 = 「渲染/挂载时就崩」。 */
  useEffect(() => {
    mark('wizard:ui:ready');
  }, []);

  /* ---------------- 载入草稿 ---------------- */
  useEffect(() => {
    mark('wizard:load:start');
    let alive = true;
    let renderOkTimer: ReturnType<typeof setTimeout> | null = null;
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
      /* FX-2667 / FX-2695：新建空白稿优先用「用户当前已连接的手表」；没有连接时才退回入口选的机型 / PACE 4。 */
      const connectedTargetId = bleSession.connected?.target?.id || '';
      let baseRaw: EditorDesign = pending ?? draft?.design ?? createBlankDesign(connectedTargetId || route.params?.targetId);
      /* 默认一律进简易编辑器：完整设计稿（改编/导入/旧完整稿）载入时用源包快照转成简易图层；
         开发者模式在创作中心/详情页显式选择完整编辑器时才会绕过这里直接进 EditorPro。 */
      if (!pending && draft && isFullDesign(baseRaw)) {
        mark('wizard:load:simple-convert');
        try {
          const snap = await loadSourceSnapshot(draft.id).catch(() => null);
          if (snap && Array.isArray(snap.entries) && snap.entries.length) {
            const entryUriByEntry = new Map<object, string>();
            snap.entries.forEach((entry, index) => {
              const name = String((entry as any).path || (entry as any).name || '').replace(/\\/g, '/');
              if (/\.png$/i.test(name)) entryUriByEntry.set(entry as unknown as object, sourceSnapshotEntryFileUri(draft.id, index));
            });
            const converted = editorDesignFromPackage(
              snap.manifest || {},
              snap.design || {},
              normalizeTargetId(draft.targetId || snap.manifest?.targetId || connectedTargetId || 'pace-4'),
              snap.entries,
              {entryUri: (entry: unknown) => entryUriByEntry.get(entry as object) || ''},
            );
            if (converted.layers?.length) {
              const simple = await materializeDesignAssets(converted);
              simple.id = draft.id;
              simple.name = draft.name;
              simple.targetId = normalizeTargetId(draft.targetId || simple.targetId);
              baseRaw = simple;
              if (alive) {
                void saveDraft({
                  ...draft,
                  design: simple,
                  editorMode: 'wizard',
                  wizardStep: 'model',
                  updatedAt: new Date().toISOString(),
                } as any).catch(() => {});
              }
            }
          }
        } catch {
          /* 快照损坏/不可读时继续按原稿走下面的载入检查（不会覆盖原稿） */
        }
        if (!alive) return;
        if (!Array.isArray((baseRaw as any)?.layers)) {
          setLoadError('这份完整设计稿暂时无法转成简易稿（源包快照缺失），请返回重试或在开发者模式里打开完整编辑器。');
          return;
        }
      }
      /* 官方导入的草稿 targetId 可能是 W336 这类硬件码，先收敛成 App 的机型 id。 */
      const rawAod = baseRaw.aod;
      /* 如实保留草稿里的息屏模式与图层（follow/custom 不再在载入时被强制改写）。 */
      const base = {
        ...baseRaw,
        targetId: normalizeTargetId(baseRaw.targetId),
        aod: rawAod && Array.isArray(rawAod.layers)
          ? rawAod
          : {
              mode: 'follow' as const,
              backgroundColor: rawAod?.backgroundColor || '#000000',
              layers: [],
            },
      };
      const migratedDesign = repairOversizedIconLayers(
        migrateSimpleDefaultSizes(
          migrateSlotIconsToIconLayers(
            migrateSplitDateDesign(migrateSourceEditModel(base as any).design as EditorDesign),
          ),
        ),
      );
      /* FX-2677：旧稿/快速连点可能留下重复的控件槽或电量层（数据层+图标层各只该一份），
         载入时统一去重，画布与表上不再叠两层。 */
      migratedDesign.layers = dedupeSingletonLayers(migratedDesign.layers || []);
      if (migratedDesign.aod?.layers) {
        migratedDesign.aod = {...migratedDesign.aod, layers: dedupeSingletonLayers(migratedDesign.aod.layers)};
      }
      latest.current = {design: migratedDesign, step: latest.current.step};
      setDesign(migratedDesign);
      mark('wizard:load:ok');
      const wantedRaw = (route.params?.startStep || (pending ? 'style' : draft?.wizardStep) || 'model') as StepId;
      const wanted = WIZARD_STEPS.some(s => s.id === wantedRaw) ? wantedRaw : 'model';
      setStep(wanted);
      const visibleIds = visibleSteps(Boolean(targetById(base.targetId)?.mip)).map(s => s.id);
      const wantedAt = Math.max(0, visibleIds.indexOf(wanted));
      setReached(new Set(visibleIds.slice(0, wantedAt + 1)));
      const draftTime = draft?.updatedAt ? new Date(draft.updatedAt) : null;
      setSavedAt(draftTime && !Number.isNaN(draftTime.getTime()) ? draftTime : new Date());
      /* 2026-12-18（站长：装完表盘回创作中心找不到这款）：新建（无 designId）时立刻落一份草稿，
         不再等 900ms 防抖或用户第二次操作 —— 从点「新建」这一秒起它就属于创作中心。
         有 designId 的既有草稿不在这里写（避免读到旧稿前先覆盖，见上面的读不到就报错分支）。 */
      if (!id) {
        void saveDraft(draftOf(migratedDesign, wanted)).then(() => setSavedAt(new Date())).catch(() => {});
      }
      /* FX-2661：打开改编/导入稿（内存交接的 pending 简易稿）时也立刻补写一次草稿 ——
         「打开过的表盘在创作中心必有一份」，不依赖进入前那次写盘是否已落进索引。 */
      if (pending) {
        void saveDraft(draftOf(migratedDesign, wanted)).then(() => setSavedAt(new Date())).catch(() => {});
      }
      /* 首帧之后 800ms 还在，说明画布真的挂住了。 */
      renderOkTimer = setTimeout(() => {
        renderOkTimer = null;
        if (alive) mark('wizard:render-ok');
      }, 800);
    })();
    return () => {
      alive = false;
      if (renderOkTimer) {
        clearTimeout(renderOkTimer);
        renderOkTimer = null;
      }
    };
  }, [route.params?.designId, route.params?.startStep]);

  useEffect(() => {
    latest.current = {design, step};
  }, [design, step]);

  /* 诊断日志：把「正在做哪款表盘、什么机型、停在第几步、亮屏/息屏有多少元素、读取是否报错」同步给崩溃记录。 */
  const wizDiagDesign = design as any;
  const wizardLayerCount = Array.isArray(wizDiagDesign?.layers) ? wizDiagDesign.layers.length : 0;
  const wizardAodLayerCount = Array.isArray(wizDiagDesign?.aod?.layers) ? wizDiagDesign.aod.layers.length : 0;
  useEffect(() => {
    setEditorDiagContext({
      mode: 'wizard',
      draftId: String((design as any)?.id || route.params?.designId || ''),
      name: String(design?.name || ''),
      targetId: String(design?.targetId || ''),
      step: String(step || ''),
      layers: wizardLayerCount,
      aodLayers: wizardAodLayerCount,
      loadError: String(loadError || ''),
      active: true,
    });
  }, [design?.id, design?.name, design?.targetId, step, wizardLayerCount, wizardAodLayerCount, loadError, route.params?.designId]);
  useEffect(() => () => markEditorDiagInactive(), []);

  /* FX-2758：在安装页改表盘名并落回草稿后，这里立刻同步内存里的 design.name；
     否则返回编辑器再自动保存，会把安装页刚改的名字覆盖回旧名。 */
  useEffect(
    () =>
      subscribeDraftName((id, name) => {
        const cur = latest.current.design;
        if (!cur) return;
        const expectId = String(route.params?.designId || cur.id || '');
        if (id !== expectId || cur.name === name) return;
        const next = {...cur, name};
        latest.current = {...latest.current, design: next};
        if (!leavingRef.current) setDesign(next);
      }),
    [route.params?.designId],
  );

  useEffect(() => {
    const timer = setInterval(() => setClockTick(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  /* 2026-12-19：所有步骤共用同一份预览时间（第 8 步可手动滑；其余步骤跟手机当前分钟走），
     避免第 3/4/6/7 步与第 8 步各拿一套时间/读数导致画面像换了字体或布局。 */
  useEffect(() => {
    if (step === 'publish') return;
    if (interactingRef.current) return;
    const d = new Date();
    setSimMinutes(d.getHours() * 60 + d.getMinutes());
  }, [clockTick, step]);
  /* 2026-12-15（站长：一进第 8 步时间/样式就错）：进入「测试」时把模拟时间对齐手机当前时间，
     清掉上一次停留留下的随机读数/场景；之后在这一步里拖滑杆、点随机填充才由用户控制。 */
  useEffect(() => {
    if (step !== 'publish') return;
    const d = new Date();
    setSimMinutes(d.getHours() * 60 + d.getMinutes());
    /* 2026-12-19：第 8 步默认沿用第 3/6 步的 Link 固定预览样例（previewValues），
       不再切到 daily 场景导致读数/字形看起来换了一套；用户点「日常/运动/低电量」才切换。 */
    setSimSceneId('');
    setSimRandomValues(null);
  }, [step]);

  /* 息屏元素步骤默认选中第一块「可见」元素：第 7 步点开就能直接改，而不是先让用户猜要点哪块。
     FX-2666：源稿隐藏覆盖（visible:false）不是息屏元素，不再自动选中它（以前常选中一个隐藏
     控件槽，面板显示在改控件槽、画面却没有/删了反而出现）。 */
  useEffect(() => {
    if (!design) return;
    if (step !== 'aodStyle' && step !== 'aodElements') { aodUserDeselectedRef.current = false; return; }
    const aodLayersNow = effectiveAodLayers(design);
    /* FX-2714：手动选中的隐藏控件槽图标层（visible:false）也要保持选中 ——
       否则一选就被重置，界面看起来「完全没法选定/删除」。进步骤时的自动选择仍只挑可见层。 */
    if (selectedAod && aodLayersNow.some(l => l.id === selectedAod && l.visible !== false)) return;
    if (selectedAod && aodHiddenPickRef.current === selectedAod && aodLayersNow.some(l => l.id === selectedAod)) return;
    /* FX-2761：用户明确点空白取消后不再无条件选回第一层（只有首次进入/没有用户取消态时才自动选）。 */
    if (aodUserDeselectedRef.current) return;
    const first = aodLayersNow.find(l => l.visible !== false);
    if (first) { aodHiddenPickRef.current = ''; editingLayerRef.current = first.id; setSelectedAod(first.id); }
    else if (selectedAod) setSelectedAod(null);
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
    setDesign(current => {
      if (!current) return current;
      const next = recolorAutoLayers(current, wallpaperTone);
      if (next === current) return current;
      /* 2026-12-21：自动配色更新也必须抬 updatedAt 并同步 latest —— 否则预览键（rev=updatedAt）不变，
         刚加的日期等 autoContrast 层颜色已改但画面还停在旧帧（浅色壁纸上白字 = 看着像空框），
         要退出重开才显示。 */
      const stamped = {...next, updatedAt: new Date().toISOString()};
      latest.current = {...latest.current, design: stamped};
      return stamped;
    });
  }, [wallpaperTone]);

  /* 重新打开带「上传字体 / 开源字体」的草稿：先把字体字节注册进引擎 WebView（画布与编译共用同一份已注册字体），
     否则重启后预览退回系统族、和装表真字体不一致。上传字体另注册原生字体供 RN 文本使用。 */
  useEffect(() => {
    if (!design) return;
    let alive = true;
    const layers = [
      ...(Array.isArray(design.layers) ? design.layers : []),
      ...(design.aod?.mode === 'custom' && Array.isArray(design.aod.layers) ? design.aod.layers : []),
    ];
    for (const layer of layers) {
      if (layer?.fontSource === 'upload' && layer.fontFamily && layer.fontFile) {
        void loadNativeFont(String(layer.fontFamily), String(layer.fontFile));
      }
    }
    const needsEngineFont = layers.some(layer => layer?.fontFamily && (layer.fontFile || layer.fontSource === 'upload'));
    if (!needsEngineFont) return () => { alive = false; };
    void prepareDesignFonts(design as any, undefined, {silent: true})
      .then(() => {
        if (alive) setPreviewAttempt(value => value + 1);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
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


  /* ---------------- 自动存草稿（含离开页面时补存） ----------------
     2026-12-18（站长：做两步操作就该存一下）：只靠 900ms 防抖，连点两下后立刻跳走/被杀进程就会丢。
     现在改成「操作计数 + 防抖」双保险：
       · 距上次保存累计到 2 次改动（AUTOSAVE_EDITS）就立刻落盘；
       · 否则仍然 900ms 空转后落盘（拖动滑块这种连续改动不会每帧写盘）。 */
  useEffect(() => {
    if (!design) return;
    /* FX-2706：连续 onLive（字号/大小滑杆）期间每次 tick 都改 design，但不要累计「2 次就立刻落盘」，
       否则每 ~80ms 写一次整份草稿（含大封面），JS/存储全被占满，滑块和画布都像卡住。 */
    const live = Date.now() - liveEditingAtRef.current < 450;
    if (live) {
      editsSinceSave.current = 0;
      const liveTimer = setTimeout(() => {
        editsSinceSave.current = 0;
        void saveDraft(draftOf(design, step)).then(() => setSavedAt(new Date())).catch(() => {});
      }, 900);
      return () => clearTimeout(liveTimer);
    }
    editsSinceSave.current += 1;
    if (editsSinceSave.current >= AUTOSAVE_EDITS) {
      editsSinceSave.current = 0;
      void saveDraft(draftOf(design, step)).then(() => setSavedAt(new Date())).catch(() => {});
      return;
    }
    const timer = setTimeout(() => {
      editsSinceSave.current = 0;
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

  /* 退到后台（切走 App / 锁屏）也补存一次：安卓在后台被杀时 unmount 不保证执行。 */
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      if (state !== 'background' && state !== 'inactive') return;
      const {design: d, step: s} = latest.current;
      if (!d) return;
      editsSinceSave.current = 0;
      void saveDraft(draftOf(d, s)).catch(() => {});
    });
    return () => sub.remove();
  }, []);

  /** 亮屏最新引擎整帧 → 封面；不可用时仅沿用当前真实引擎帧。 */
  const renderCoverB64 = async (): Promise<string | undefined> => {
    const cur = latest.current.design ?? design;
    const b64Of = (uri: string | null | undefined): string | undefined => {
      const text = String(uri || '');
      if (!text.startsWith('data:image/png;base64,')) return undefined;
      const comma = text.indexOf(',');
      return comma >= 0 ? text.slice(comma + 1) : undefined;
    };
    /* FX-2663：当前画布亮屏帧就是最新设计这一帧 ⇒ 直接当封面；
       以前不管有没有现成帧都重新 build+render 一次引擎，点返回/保存要等第二次整帧渲染。 */
    if (brightPreviewRef.current?.key === previewKeyRef.current) {
      const hit = b64Of(brightPreviewRef.current.uri);
      if (hit) return hit;
    }
    try {
      /* FX-2663：已经在返回离开时不再为封面另开一次引擎渲染（后台也不必抢渲染队列）。
         FX-2762：封面与舞台预览共用同一高清目标分辨率公式（设备倍率 clamp[2,2.5]），
         不再用 Math.max(466, canvasSize*2) 另起一套尺寸导致封面/预览清晰度不一致。 */
      if (cur && !leavingRef.current) {
        const built = await buildWizardPayload(cur, editorRenderScreenOf(canvasSize, PixelRatio.get()), {aod: false});
        if (built) {
          const out = await renderDesignPreview(built.payload);
          const comma = out.dataUrl.indexOf(',');
          if (comma >= 0) return out.dataUrl.slice(comma + 1);
        }
      }
    } catch {
      /* 引擎不可用 ⇒ 只沿用已经生成的真实帧。 */
    }
    const savedCover = b64Of(String((cur as any)?.coverUri || ''));
    if (savedCover) return savedCover;
    const fallbackPreview = previewUriRef.current;
    if (fallbackPreview) {
      const comma = fallbackPreview.indexOf(',');
      return comma >= 0 ? fallbackPreview.slice(comma + 1) : fallbackPreview;
    }
    return undefined;
  };

  const persistDraft = useCallback(
    async (notify = false, withCover = false) => {
      const cur = latest.current.design ?? design;
      if (!cur) return;
      const stepNow = latest.current.step;
      /* FX-2669 铁律：先把当前草稿正文立刻落盘 —— 打开过的草稿返回时必存，
         不再让保存等封面渲染；封面只在有空时补写一次（失败也不影响正文）。 */
      await saveDraft(draftOf(cur, stepNow));
      if (withCover) {
        const b64 = await renderCoverB64();
        const coverUri = b64 ? `data:image/png;base64,${b64}` : '';
        if (coverUri && coverUri !== cur.coverUri) {
          const next = {...cur, coverUri};
          latest.current = {...latest.current, design: next};
          if (!leavingRef.current) setDesign(next);
          await saveDraft(draftOf(next, latest.current.step));
        }
      }
      if (!leavingRef.current) setSavedAt(new Date());
      if (notify) toast.show('已保存到草稿', 'ok');
    },
    [design, toast],
  );

  /** 关闭/返回工程前：把当前草稿（含缓存封面）后台落盘，**立刻**离开，不等第二次引擎渲染。 */
  const leaveEditor = useCallback(async () => {
    leavingRef.current = true;
    void persistDraft(false, true).catch(() => {});
    try {
      /* FX-2681：goBack 被吞 / 栈已不在可退位置时兜底回创作中心，绝不让返回键看起来没反应。 */
      if (!route.params?.fromCreate && nav.canGoBack && nav.canGoBack()) {
        nav.goBack();
        return;
      }
    } catch { /* 导航对象异常时走下面的兜底 */ }
    nav.navigate('Tabs', {screen: 'Create'});
  }, [persistDraft, nav, route.params]);

  /* FX-2702：任何返回路径（左上角按钮 / 手机返回键 / 残留的导航手势）都先二次确认；确认后再落盘离开。 */
  useEffect(() => {
    const unsub = (nav as any).addListener('beforeRemove', (event: any) => {
      if (leavingRef.current) return;
      event.preventDefault();
      Alert.alert(
        '退出编辑？',
        '当前修改会自动保存为草稿。确定现在返回吗？',
        [
          {text: '继续编辑', style: 'cancel'},
          {
            text: '返回',
            style: 'destructive',
            onPress: () => {
              if (leavingRef.current) return;
              leavingRef.current = true;
              void persistDraft(false, true).catch(() => {});
              nav.dispatch(event.data.action);
            },
          },
        ],
        {cancelable: true},
      );
    });
    /* FX-2681：返回/取消返回后重新聚焦（例如从安装页回编辑器）恢复草稿落盘与封面刷新。 */
    const unsubFocus = (nav as any).addListener('focus', () => {
      leavingRef.current = false;
    });
    return () => {
      try { unsub(); } catch { /* 老导航版本无返回值 */ }
      try { unsubFocus(); } catch { /* 老导航版本无返回值 */ }
    };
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
      /* FX-2677：同步回写 latest —— 连续快速点「添加」时下一次调用拿到的是最新稿，
         不会基于旧 state 再叠一层（以前会叠出两个控件槽 / 两套电量）。 */
      const stamped = {...markEdited(withExplicitSourceDeletions(design, next)), updatedAt: new Date().toISOString()};
      latest.current = {...latest.current, design: stamped};
      setDesign(stamped);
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
    /* FX-2634（拍案 4-A）：亮屏前景图组件（image + imageLayer=foreground）不属于 AOD，
       复制进来只会变成预览/编译都排除的隐形层，跟随亮屏时直接跳过。 */
    const sourceLayers = aodFollowLightLayers(design.layers);
    if (!sourceLayers.length) {
      toast.show('亮屏只有前景图，息屏不复制前景图', 'normal');
      return;
    }
    const layers = sourceLayers.map(layer => ({...layer}));
    commit({...design, aod: {...design.aod, mode: 'custom', layers}});
    setSelectedAod(layers[0]?.id ?? null);
    toast.show(sourceLayers.length < design.layers.length
      ? '已把亮屏元素铺到息屏（前景图不进息屏）'
      : '已把亮屏元素铺到息屏，之后可以单独调', 'ok');
  }, [design, commit, toast]);


  /* FX-2795：第 7 步把所有息屏元素描边化 —— 只动物化后的 aod.layers，亮屏 layers 原样不动。
     描边粗细沿用现有 strokeWidth / shapeStrokeWidth，之后在下方样式控件里继续调。 */
  const outlineAllAodElements = useCallback(() => {
    const cur = latest.current.design ?? design;
    if (!cur) return;
    const baseDesign = materializeAodDesign(cur);
    const sourceLayers = baseDesign.aod.layers;
    if (!sourceLayers.length) {
      toast.show('息屏还没有元素，先在第 6 步添加或迁移', 'normal');
      return;
    }
    const next = outlineAodDesign(baseDesign, {
      backgroundColor: baseDesign.aod.backgroundColor || '#000000',
      outlineWidth: AOD_OUTLINE_WIDTH,
    });
    commit(next);
    const outlined = next.aod.layers.find((l: Layer) => (Number(l.strokeWidth) || 0) > 0 || (Number(l.shapeStrokeWidth) || 0) > 0);
    setSelectedAod(outlined?.id ?? next.aod.layers[0]?.id ?? null);
    toast.show('已把所有息屏元素描边化（下方可调描边粗细）', 'ok');
  }, [design, commit, toast]);

  /* FX-SECURITY-P1（9.5）：只给当前选中的息屏元素单独描边化（亮屏层原样不动），
     描边粗细/颜色写入同一套 strokeWidth/strokeColor（形状为 shapeStrokeWidth/shapeStrokeColor），
     下方「描边」控件直接回显、可继续调粗细 / 字号 / 大小。 */
  const outlineSelectedAodElement = useCallback(() => {
    const cur = latest.current.design ?? design;
    if (!cur || !selectedAod) return;
    const baseDesign = materializeAodDesign(cur);
    const hit = baseDesign.aod.layers.find(l => l.id === selectedAod);
    if (!hit) {
      toast.show('先在画布上选中一个息屏元素', 'normal');
      return;
    }
    const bg = baseDesign.aod.backgroundColor || '#000000';
    const next = outlineAodDesign(baseDesign, {
      backgroundColor: bg,
      selectedId: selectedAod,
      outlineWidth: AOD_OUTLINE_WIDTH,
    });
    const outlined = next.aod.layers.find((l: Layer) => l.id === selectedAod);
    if (outlined === hit) {
      toast.show('这个元素不支持描边（图标/图片没有内部填充）', 'normal');
      return;
    }
    commit(next);
    setSelectedAod(selectedAod);
    toast.show(`已描边「${hit.name || '所选元素'}」（下方可调描边粗细）`, 'ok');
  }, [design, selectedAod, commit, toast]);

  /* FX-2714：息屏面板点选入口（包含隐藏的控件槽图标层）；点可见层时清掉隐藏选中豁免。 */
  const selectAodLayer = useCallback((id: string | null) => {
    const layersNow = design ? effectiveAodLayers(design) : [];
    const hit = layersNow.find(l => l.id === id);
    aodHiddenPickRef.current = hit && hit.visible === false ? String(id) : '';
    setSelectedAod(id);
  }, [design]);

  const patchDesign = useCallback(
    (patch: Partial<EditorDesign>) => {
      const cur = latest.current.design ?? design;
      if (!cur) return;
      setHistory(h => [...h, cur].slice(-HISTORY));
      setFuture([]);
      const patched = withExplicitSourceDeletions(cur, {...cur, ...patch} as EditorDesign);
      const stamped = {...markEdited(patched), updatedAt: new Date().toISOString()};
      latest.current = {...latest.current, design: stamped};
      setDesign(stamped);
    },
    [design],
  );

  const patchLayer = useCallback(
    (id: string, patch: Partial<Layer>, scope: 'light' | 'aod', record: boolean) => {
      traceFunction('WizardScreen.patchLayer', {id, scope, record, keys: Object.keys(patch || {})});
      /* FX-2706：live 拖动与提交分开记账 —— 只有松手/点按提交才恢复「2 次立刻存」。 */
      liveEditingAtRef.current = record ? 0 : Date.now();
      /* 2026-12-15（站长：加前景图/后景图后显示空白/回退）：相册选图是异步回调，
         旧闭包里的 design 是**加图层之前**的旧快照 —— patch 打上去就把新图层冲没了。
         统一从 latest.current.design 取最新一份，并同步回写到 ref。 */
      const cur = latest.current.design ?? design;
      if (!cur) return;
      /* FX-2237：手动改颜色/阴影 ⇒ 这一层退出「自动对比色」，换壁纸不再覆盖它（网页同一规则）。 */
      let nextPatch: Partial<Layer> = !('autoContrast' in patch) && clearsAutoContrast(patch)
        ? {...patch, autoContrast: false}
        : patch;
      /* FX-2672：控件槽的图标是独立图层 —— 「显示图标」开关不再把图标重新绑回数据层：
         打开时显示/创建 sibling 图标层，关闭时隐藏它；改指标/预览页时同步给图标层。 */
      /* FX-2675：息屏默认 follow —— 第 6/7 步操作的是物化后的 aod 层。 */
      const curForScope = scope === 'aod' ? materializeAodDesign(cur) : cur;
      const scopeLayers = scope === 'aod' ? curForScope.aod.layers : curForScope.layers;
      const curLayer = scopeLayers.find(l => l.id === id);
      /* FX-2704：官方字模的帧本来就是原图；只有用户显式改颜色（文字颜色/统一颜色）时
         才把 `officialFont.recolor` 置真，让预览/编译真的按新颜色染色，而不是「改了颜色没反应」。 */
      if (curLayer && curLayer.officialFont && typeof nextPatch.color === 'string'
        && nextPatch.color !== curLayer.color) {
        nextPatch = {...nextPatch, officialFont: {...curLayer.officialFont, recolor: true}};
      }
      let extraLayerOps: ((layers: Layer[]) => Layer[]) | null = null;
      /* FX-2682：拆分后的控件槽图标写入必须落到独立图标层（否则照片只挂在数据层，
         独立图标层仍是默认字形、也没法拖动那个图标）。 */
      let applyId = id;
      if (curLayer && curLayer.kind === 'slot' && curLayer.iconOnly !== true && nextPatch.slotIcons && typeof nextPatch.slotIcons === 'object') {
        const iconSibling = scopeLayers.find(l => l.kind === 'slot' && l.iconOnly === true && l.id !== id);
        if (iconSibling) {
          applyId = iconSibling.id;
          nextPatch = {...nextPatch, visible: true};
        }
      }
      /* 注意：applyId 可能被改指到独立图标层（上面）；下面 hasSync/动画等都用 applyId 判「当前层」。 */
      if (curLayer && curLayer.kind === 'slot') {
        const hasToggle = Object.prototype.hasOwnProperty.call(nextPatch, 'slotShowIcon');
        const hasSync = 'slotMetrics' in nextPatch || 'slotPreview' in nextPatch;
        if (hasToggle) {
          const want = nextPatch.slotShowIcon === true;
          if (curLayer.slotShowIcon !== true) {
            const {slotShowIcon: _dropSlotIcon, ...rest} = nextPatch;
            nextPatch = rest;
            const sibling = scopeLayers.find(l => l.kind === 'slot' && l.iconOnly === true && l.id !== id);
            if (want) {
              extraLayerOps = (layers) => {
                if (sibling) {
                  return layers.map(l => (l.id === sibling.id
                    ? {...l, visible: true, slotMetrics: curLayer.slotMetrics ?? l.slotMetrics, slotPreview: curLayer.slotPreview ?? l.slotPreview}
                    : l));
                }
                const created = makeSlotIconLayer(curLayer, layers.length + 1);
                return layoutSplitMetricPair([...layers, created], curLayer.id, created.id, 'slot');
              };
            } else {
              extraLayerOps = (layers) => layers.map(l => (l.kind === 'slot' && l.iconOnly === true && l.id !== id
                ? {...l, visible: false}
                : l));
            }
          }
        } else if (hasSync) {
          extraLayerOps = (layers) => layers.map(l => {
            if (l.kind !== 'slot' || l.id === applyId) return l;
            return {
              ...l,
              ...('slotMetrics' in nextPatch ? {slotMetrics: nextPatch.slotMetrics} : null),
              ...('slotPreview' in nextPatch ? {slotPreview: nextPatch.slotPreview} : null),
            };
          });
        }
      }
      if (record) {
        const base = liveHistoryBaseRef.current;
        const undoBase = base && base.id === id && base.scope === scope ? base.design : cur;
        liveHistoryBaseRef.current = null;
        setHistory(h => [...h, undoBase].slice(-HISTORY));
        setFuture([]);
      } else {
        const base = liveHistoryBaseRef.current;
        if (!base || base.id !== id || base.scope !== scope) {
          liveHistoryBaseRef.current = {id, scope, design: cur};
        }
      }
      const apply = (layers: Layer[]) => {
        const mapped = layers.map(l => (l.id === applyId ? {...l, ...nextPatch} : l));
        return extraLayerOps ? extraLayerOps(mapped) : mapped;
      };
      const nextDesign = markEdited(
        scope === 'aod'
          /* V2-14：对息屏层做任何编辑（含拖动/改样式）都切到 custom —— follow 态下改层不能没生效。 */
          ? {...curForScope, aod: {...curForScope.aod, mode: 'custom', layers: apply(curForScope.aod.layers)}}
          : {...curForScope, layers: apply(curForScope.layers)},
      );
      /* FX-2752：确保每次画布提交的 updatedAt 严格递增（同一毫秒内连续提交也换键），
         否则 previewKey/切片键不变会让 settle 永远等不到新整帧。 */
      const prevMs = Date.parse(String(cur.updatedAt || ''));
      const nowMs = Date.now();
      const nextMs = Number.isFinite(prevMs) ? Math.max(nowMs, prevMs + 1) : nowMs;
      const stamped = {...nextDesign, updatedAt: new Date(nextMs).toISOString()};
      latest.current = {...latest.current, design: stamped};
      setDesign(stamped);
    },
    [design],
  );

  /* FX-2656/2658：右下角「下一页」——和 Link / 完整编辑器一致，点一下切到控件槽下一个数据页
     （槽指标 → 同族电量/日期组，循环）。只切预览状态、不写设计稿（以前写 slotPreview 会改
     updatedAt，触发整帧/切片重烘并闪加载）；属性面板的当前指标用 slotPreviewOverride 同步。 */
  const stepControlPage = useCallback(() => {
    const pages = controlPagesInfo.pages;
    if (pages.length < 2) return;
    setControlPage(nextControlPageId(pages, currentControlPage));
  }, [controlPagesInfo, currentControlPage]);

  const undo = () => {
    traceFunction('WizardScreen.undo');
    const prev = history[history.length - 1];
    if (!prev || !design) return;
    setHistory(h => h.slice(0, -1));
    setFuture(f => [design, ...f].slice(0, HISTORY));
    setDesign(prev);
  };

  const redo = () => {
    traceFunction('WizardScreen.redo');
    const nextDesign = future[0];
    if (!nextDesign || !design) return;
    setFuture(f => f.slice(1));
    setHistory(h => [...h, design].slice(-HISTORY));
    setDesign(nextDesign);
  };

  const addLayer = (kind: LayerKind, extra?: Partial<Layer>, scope: 'light' | 'aod' = 'light'): Layer => {
    const cur = latest.current.design ?? design;
    if (!cur) {
      const base: Layer = {...makeLayer(kind, 1), ...extra};
      return base;
    }
    const baseDesign = scope === 'aod' ? materializeAodDesign(cur) : cur;
    const baseLayers = scope === 'aod' ? baseDesign.aod.layers : baseDesign.layers;
    const base: Layer = {...makeLayer(kind, baseLayers.length + 1), ...extra};
    /* FX-2237：新组件按壁纸明暗自动给黑/白 + 阴影（网页 FX-1975 同一规则）；
       用户显式传了颜色时尊重用户。 */
    const toned = !extra?.color && !extra?.textGradient?.enabled ? withAutoContrast(base, wallpaperTone) : base;
    /* FX-2178 / FX-2237：自动避开已有元素 + 保证落在圆内。 */
    const layer: Layer = placeLayer(baseLayers, toned);
    if (SINGLETON_KINDS.includes(kind) && baseLayers.some(l => l.kind === kind)) {
      toast.show('这个元素只能有一个', 'normal');
      return baseLayers.find(l => l.kind === kind) as Layer;
    }
    /* FX-2634（拍案 8-A）：官方源模板已有全局日期键时，不再叠同组日期层（源稿配置优先会盖掉新层）。 */
    const dateConflict = sourceDateAddConflict(cur, kind, extra);
    if (dateConflict) {
      toast.show(`源模板已带${dateConflict}的全局日期键，再添加会被源稿配置覆盖；请直接编辑原有日期元素`, 'err');
      return (baseLayers.find(l => l.kind === kind) || baseLayers[0] || base) as Layer;
    }
    if (scope === 'aod') {
      commit({...baseDesign, aod: {...baseDesign.aod, mode: 'custom', layers: [...baseLayers, layer]}});
      setSelectedAod(layer.id);
    } else {
      commit({...baseDesign, layers: [...baseLayers, layer]});
      setSelectedLight(layer.id);
    }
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
  const addLayers = (entries: {kind: LayerKind; extra?: Partial<Layer>}[], scope: 'light' | 'aod' = 'light') => {
    const cur = latest.current.design ?? design;
    if (!cur || !entries.length) return;
    const baseDesign = scope === 'aod' ? materializeAodDesign(cur) : cur;
    let layers = scope === 'aod' ? baseDesign.aod.layers : baseDesign.layers;
    /* 拆分布局时把旧的"整段时间"层移除，避免整段 + 拆分两份叠在一起。 */
    if (entries.some(e => e.kind === 'hours')) layers = layers.filter(l => l.kind !== 'time');
    /* FX-2698：一次添加「时:分:秒」时同一批里有两个冒号，去重只能看本批之前的已有层。 */
    const layersBeforeBatch = layers;
    const added: Layer[] = [];
    const splitTime = entries.some(e => e.kind === 'hours');
    /* FX-2672：日期默认拆成 月 / 斜杠 / 日 / 星期 独立图层；指标默认拆成 数据层 + 图标层。 */
    const splitDate = entries.some(e => (e.kind === 'date' && Boolean(e.extra?.datePart)) || e.kind === 'weekday');
    const metricSplit = (kind: LayerKind) =>
      SPLIT_METRIC_KINDS.includes(kind)
      && entries.some(e => e.kind === kind && e.extra && Object.prototype.hasOwnProperty.call(e.extra, 'iconOnly'));
    /* 同一 role（kind + datePart + 数据/图标）才算重复；拆开的月/日或数据/图标各自独立。 */
    const sameRole = (l: Layer, kind: LayerKind, extra?: Partial<Layer>) => {
      if (l.kind !== kind) return false;
      if (kind === 'date' || kind === 'weekday') {
        const wantPart = String(extra?.datePart || (kind === 'weekday' ? 'weekday' : ''));
        return String(l.datePart || (l.kind === 'weekday' ? 'weekday' : '')) === wantPart;
      }
      if (SPLIT_METRIC_KINDS.includes(kind)) return Boolean(l.iconOnly) === Boolean(extra?.iconOnly);
      return true;
    };
    for (const entry of entries) {
      const kind = entry.kind;
      if (kind !== 'text' && layers.some(l => sameRole(l, kind, entry.extra))) continue;
      if (kind === 'text' && entry.extra?.textLocked && layersBeforeBatch.some(l => l.textLocked && l.text === entry.extra?.text)) continue;
      const dateConflict = sourceDateAddConflict(cur, kind, entry.extra);
      if (dateConflict) {
        toast.show(`源模板已带${dateConflict}的全局日期键，再添加会被源稿配置覆盖；请直接编辑原有日期元素`, 'err');
        continue;
      }
      const base: Layer = {...makeLayer(kind, layers.length + 1), ...entry.extra};
      /* 拆开的月/日不再带 makeLayer('date') 的占位文本 12/07（它只是整块日期的默认值）。 */
      if (kind === 'date' && entry.extra?.datePart) base.text = undefined;
      const toned = !entry.extra?.color && !entry.extra?.textGradient?.enabled ? withAutoContrast(base, wallpaperTone) : base;
      /* 拆分时间/日期同一行排；拆分指标的图标层由 layoutSplitMetricPair 相对数据层摆（Link 4px 间距）。 */
      /* 拆分时间/日期同一行排；拆分指标的数据层+图标层一起摆；整组由 placeLayerGroup 避开已有元素。 */
      const deferredGroup = splitTime || splitDate || metricSplit(kind);
      const placed = deferredGroup ? toned : placeLayer(layers, toned);
      added.push(placed);
      layers = [...layers, placed];
    }
    if (!added.length) {
      toast.show(splitDate ? '日期已经放好了，点它就能改样式' : '这个元素已经放好了，点它就能改样式', 'normal');
      return;
    }
    if (splitTime) layers = layoutSplitTimeRow(layers);
    if (splitDate) layers = layoutSplitDateRow(layers, new Set(added.map(l => l.id)));
    for (const kind of SPLIT_METRIC_KINDS) {
      const dataAdded = added.find(l => l.kind === kind && !l.iconOnly);
      const iconAdded = added.find(l => l.kind === kind && l.iconOnly === true);
      if (dataAdded && iconAdded) {
        layers = layoutSplitMetricPair(layers, dataAdded.id, iconAdded.id, kind);
        /* FX-2681（站长）：拆分后的数据层与图标层默认必须同色 ——
           以前图标层带着固定 meta.color（不参与自动对比色），深色壁纸下数据层被
           withAutoContrast 改成白色、图标仍是深色，看起来就是两个颜色。
           这里把图标层的颜色/阴影/自动对比标记同步成数据层的最终值（之后换壁纸也一起变）。 */
        const dataNow = layers.find(l => l.id === dataAdded.id);
        if (dataNow) {
          layers = layers.map(l => (l.id === iconAdded.id ? {
            ...l,
            color: dataNow.color,
            ...(dataNow.autoContrast ? {
              autoContrast: true,
              shadowColor: dataNow.shadowColor,
              shadowBlur: dataNow.shadowBlur,
              shadowAlpha: dataNow.shadowAlpha,
              glowAlpha: dataNow.glowAlpha,
            } : null),
          } : l));
        }
      }
    }
    /* FX-2697：时间行 / 日期行 / 指标对整组一起找空位，后加的不再和已有时间、日期、心率叠在一起。 */
    if (splitTime || splitDate || added.some(l => SPLIT_METRIC_KINDS.includes(l.kind))) {
      const addedIds = new Set(added.map(l => l.id));
      const others = layers.filter(l => !addedIds.has(l.id));
      const groupNow = layers.filter(l => addedIds.has(l.id));
      const moved = placeLayerGroup(others, groupNow);
      const movedById = new Map(moved.map(l => [l.id, l]));
      layers = layers.map(l => movedById.get(l.id) ?? l);
    }
    if (scope === 'aod') {
      commit({...baseDesign, aod: {...baseDesign.aod, mode: 'custom', layers}});
      setSelectedAod(
        splitTime
          ? (added.find(l => l.kind === 'hours')?.id ?? added[0].id)
          : splitDate
            ? (added.find(l => l.datePart === 'month')?.id ?? added[0].id)
            : (added.find(l => !l.iconOnly)?.id ?? added[added.length - 1].id),
      );
      return;
    }
    commit({...baseDesign, layers});
    setSelectedLight(
      splitTime
        ? (added.find(l => l.kind === 'hours')?.id ?? added[0].id)
        : splitDate
          ? (added.find(l => l.datePart === 'month')?.id ?? added[0].id)
          : (added.find(l => !l.iconOnly)?.id ?? added[added.length - 1].id),
    );
  };

  const removeLayer = (scope: 'light' | 'aod', id: string) => {
    if (!design) return;
    const base = scope === 'aod' ? materializeAodDesign(design) : design;
    const source = scope === 'aod' ? base.aod.layers : base.layers;
    const one = source.find(l => l.id === id);
    /* FX-2695：所有元素都可删除（简易编辑器不再因为 locked 拦住删除）。 */
    /* FX-2812：拆分的「数据层 + 独立图标层」是一个逻辑元素（如控件槽）。
       只丢当前元素的另一半，不再把同 kind 的所有 slot 层一锅端（多套控件槽时会把别的
       「菜单按钮」一起删掉，画面只剩灰掉的控件、也没法再选回编辑）。 */
    let sibling: Layer | null = null;
    const siblingIds: string[] = [];
    if (one && SPLIT_METRIC_KINDS.includes(one.kind)) {
      sibling = pairedSplitMetricLayer(source, one, SPLIT_METRIC_KINDS) as Layer | null;
      if (one.kind === 'slot' && sibling?.id && !siblingIds.includes(String(sibling.id))) {
        siblingIds.push(String(sibling.id));
      }
    }
    const removeIds = new Set<string>([id, ...(sibling ? [String(sibling.id)] : [])]);
    for (const sibId of siblingIds) removeIds.add(sibId);
    if (scope === 'aod') {
      if (selectedAod && removeIds.has(selectedAod)) setSelectedAod(null);
      commit({...base, aod: {...base.aod, mode: 'custom', layers: base.aod.layers.filter(l => !removeIds.has(l.id))}});
    } else {
      if (selectedLight && removeIds.has(selectedLight)) setSelectedLight(null);
      /* 删亮屏元素时把同 id 的息屏覆盖一起删 —— 否则它会以「息屏专属组件」的身份复活。 */
      const aod = base.aod.mode === 'custom'
        ? {...base.aod, layers: base.aod.layers.filter(l => !removeIds.has(l.id))}
        : base.aod;
      commit({...base, layers: base.layers.filter(l => !removeIds.has(l.id)), aod});
    }
  };

  const moveLayer = (scope: 'light' | 'aod', id: string, dir: -1 | 1) => {
    if (!design) return;
    const base = scope === 'aod' ? materializeAodDesign(design) : design;
    const source = scope === 'aod' ? base.aod.layers : base.layers;
    const i = source.findIndex(l => l.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= source.length) return;
    const list = source.slice();
    [list[i], list[j]] = [list[j], list[i]];
    if (scope === 'aod') commit({...base, aod: {...base.aod, mode: 'custom', layers: list}});
    else commit({...base, layers: list});
  };

  const toggleVisible = (scope: 'light' | 'aod', id: string) => {
    if (!design) return;
    const source = scope === 'aod' ? effectiveAodLayers(design) : design.layers;
    const one = source.find(l => l.id === id);
    if (!one) return;
    patchLayer(id, {visible: !one.visible}, scope, true);
  };

  const addAodLayer = (kind: LayerKind) => {
    if (!design) return;
    /* 2026-12-18（站长：息屏能加的东西太少）：以前同一种元素只准有一个（点第二下只弹 toast），
       现在跟亮屏一样可以加多个 —— 但**绝不让两层撞 id**：从亮屏复制时，若这个 id 已经在息屏里用过，
       就换一个息屏专属 id（同 id 在引擎里是「覆盖」，撞了会变成只有一层）。 */
    const dateConflict = sourceDateAddConflict(design, kind, {});
    if (dateConflict) {
      toast.show(`源模板已带${dateConflict}的全局日期键，再添加会被源稿配置覆盖；请直接编辑原有日期元素`, 'err');
      return;
    }
    const taken = new Set(design.aod.layers.map(l => String(l.id)));
    const fromLight = design.layers.find(l => l.kind === kind && !taken.has(String(l.id)));
    const layer: Layer = fromLight
      ? {...fromLight}
      : {
          ...makeLayer(kind, design.aod.layers.length + 1),
          id: `aod-${kind}-${Date.now().toString(36)}-${design.aod.layers.length}`,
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

  /* FX-2660：关闭安装页/离开编辑器时作废旧编译任务（旧结果不再跳安装页、不再写回状态）。 */
  const cancelPublishRun = useCallback(() => {
    installRunRef.current += 1;
    installBusyRef.current = false;
    pendingInstallRef.current = null;
    setBusy(false);
    setBusyStage('');
    setCompilePercent(null);
    setPublishError('');
    setPrepFailed(false);
    hideDownloadProgress();
    resetInstallProgress();
  }, []);
  const closePublishModal = useCallback(() => {
    if (busy) {
      cancelPublishRun();
      toast.show('已取消本次安装准备', 'normal');
    }
    setPublishOpen(false);
  }, [busy, cancelPublishRun, toast]);
  /* FX-2681：等发布 Modal 真正关闭后再导航（避免 Modal 退场与 push 新页竞态把返回触摸锁死）。 */
  const runPendingPublishNav = useCallback(() => {
    const pending = publishNavRef.current;
    if (pending.timer) {
      clearTimeout(pending.timer);
      pending.timer = null;
    }
    const action = pending.action;
    pending.action = null;
    if (!action) return;
    try {
      action();
    } catch { /* 目标页面异常不影响编辑器返回 */ }
  }, []);
  const closePublishThen = useCallback((action: () => void) => {
    const pending = publishNavRef.current;
    if (pending.timer) clearTimeout(pending.timer);
    pending.action = action;
    setPublishOpen(false);
    /* Android 某些机型 Modal 关闭不回调 onDismiss：420ms 兜底只跑一次（runPendingPublishNav 取走 action）。 */
    pending.timer = setTimeout(runPendingPublishNav, 420);
  }, [runPendingPublishNav]);
  useEffect(() => () => {
    const pending = publishNavRef.current;
    if (pending.timer) clearTimeout(pending.timer);
    pending.timer = null;
    pending.action = null;
  }, []);
  useEffect(() => {
    busyRef.current = busy;
  }, [busy]);
  useEffect(() => () => {
    installRunRef.current += 1;
    installBusyRef.current = false;
    if (busyRef.current) hideDownloadProgress();
    /* 离开编辑器时仍在准备中（返回/取消）⇒ 停掉计时器，避免后台一直跑假进度；暂停态保留给安装屏续上。 */
    if (peekInstallProgress().status === 'running') resetInstallProgress();
  }, []);

  /* FX-2702：顶栏左上角返回 / Android 返回键都先二次确认；原生侧滑返回已在导航器关闭。 */
  const confirmLeaveEditor = useCallback(() => {
    Alert.alert(
      '退出编辑？',
      '当前修改会自动保存为草稿。确定现在返回吗？',
      [
        {text: '继续编辑', style: 'cancel'},
        {text: '返回', style: 'destructive', onPress: () => void leaveEditor()},
      ],
      {cancelable: true},
    );
  }, [leaveEditor]);
  /* FX-2702：安装前先弹「编译中」；同一数字停太久切到「仍在编译中，请不要退出」。
     2026-12-26：订阅进度下沉到 CompileProgressOverlay（子组件），编辑器主屏不再每 40ms 跟着重渲染。 */

  /* FX-2237aq：编辑器内的手机返回键只回上一层，绝不退出软件。
     （发布页 → 回到模拟；其它步骤 → 关闭编辑器回创作中心/上一页。） */
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (fullscreen) {
        setFullscreen(false);
        return true;
      }
      if (publishOpen) {
        closePublishModal();
        return true;
      }
      if (nav.canGoBack()) {
        confirmLeaveEditor();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [fullscreen, publishOpen, closePublishModal, nav, confirmLeaveEditor]);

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
    setFullscreen(false);
    /* FX-2322：换步骤当帧就把预览亮/息屏切换复位，不再先用上一步的切换态渲染一帧。 */
    setPreviewAod(null);
    if (id === 'publish') {
      /* FX-2322：进入测试页的第一步就用手机当前时间/默认场景，不再先用上一页留下的旧模拟值渲染一帧。 */
      const d = new Date();
      const mins = d.getHours() * 60 + d.getMinutes();
      setSimMinutes(mins);
      setSimSceneId('');
      setSimRandomValues(null);
      /* FX-2622：第 7 步停留时已按同一份默认值预渲染第 8 步；命中就直接带上，避免先用矢量兜底画一帧再换引擎图。 */
      const pf = publishPrefetchRef.current;
      const pubCanvasSize = canvasSizeOfStep('publish', width);
      const pubRenderScreen = editorRenderScreenOf(pubCanvasSize, PixelRatio.get());
      if (design && pf && pf.key) {
        const expected = previewKeyOf({
          design,
          stepId: 'publish',
          stageAod: simAod,
          previewOverride: false,
          canvasSize: pubCanvasSize,
          renderScreen: pubRenderScreen,
          previewMinutes: mins,
          sceneValues: undefined,
          revision: design.updatedAt ?? '',
          resourceDigest: resourceDigestOf(design),
          dayOffset: simDayOffset,
          controlPage: currentControlPage,
        });
        if (pf.key === expected) {
          setPreviewResult(pf);
          const pfScope = wizardScopeKeyOf({
            designId: design.id,
            mode: simAod ? 'aod' : 'bright',
            size: pubCanvasSize,
            /* FX-2762：与舞台主预览的 scope 保持一致（page:'stage'），发布预取帧才能作为同页旧帧兜底。 */
            page: 'stage',
            controlPage: currentControlPage,
            resourceDigest: resourceDigestOf(design),
          });
          lastPublishKeyRef.current = pf.key;
          setLastSamePageFrame({...pf, scopeKey: pfScope});
        }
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
    if (id === 'aodStyle' && design && !selectedAod && !aodUserDeselectedRef.current) {
      const firstAod = effectiveAodLayers(design).find(l => l.visible !== false);
      setSelectedAod(firstAod?.id ?? null);
    }
  };

  /* FX-2695：AOD 第 5/6 步点画布元素 → 选中它并直接进入第 7 步样式（不再先被默认首层覆盖）。 */
  const goAodStyleWithSelection = (id: string) => {
    setSelectedAod(id);
    setPublishOpen(false);
    setFullscreen(false);
    setPreviewAod(null);
    setStep('aodStyle');
    setReached(prevReached => {
      if (prevReached.has('aodStyle')) return prevReached;
      const nextSet = new Set(prevReached);
      nextSet.add('aodStyle');
      return nextSet;
    });
  };

  const next = nextStepId(step, mip, 1);
  const prev = nextStepId(step, mip, -1);

  /* FX-2695：预览更大 —— 把网格/对齐挪到画布左上/右上空白角后，画布不再被两侧按钮挤窄；
     全屏模式时画布取「去掉底部操作栏后的最大正方形」，两侧贴手机边框（参考网页端 is-focus）。 */
  const fullscreenCanvasSize = Math.max(160, Math.min(width, height - insets.top - insets.bottom - fsPadHeight - 8));
  const canvasSize = Math.min(
    fullscreen ? width : width - 12,
    fullscreen
      ? fullscreenCanvasSize
      /* FX-2755：普通模式所有步骤统一 360，步骤切换不再改变画布尺寸/scope。 */
      : 360,
  );
  /* FX-2752：编辑器只保留一个高清渲染分辨率（默认 2×，当前会话稳定）。
     静止整帧、拖动底图、活动切片、上层全部用它，永远不再先出 1× 低清再跳 2×。 */
  const editorScreen = useMemo(
    () => editorRenderScreenOf(canvasSize, PixelRatio.get()),
    [canvasSize],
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
  /* 2026-12-26（站长：息屏选完壁纸后不能拖动/缩放）：
     根因是 follow 模式下亮屏有元素时 aodShowElements=true ⇒ EditorCanvas 盖在画布上接管了手势、
     且 RN 照片拖动层被条件隐藏，只剩引擎静态帧。
     现在第 5 步只要选了息屏壁纸就一律进入「壁纸编辑」：预览只画壁纸（引擎不烘焙 AOD 壁纸），
     由 RN 照片层 + 外层手势负责拖动/双指缩放；没有壁纸（纯黑）时才显示息屏元素供点选进第 7 步。 */
  const aodPhotoEditing = step === 'aodBackground' && Boolean(design?.aod?.backgroundImage);
  const aodShowElements = step === 'aodBackground' && !aodPhotoEditing
    && Boolean(design && effectiveAodLayers(design).some(l => l.visible !== false));
  const photoEnabled = (step === 'background' && Boolean(design?.backgroundImage))
    || (step === 'aodBackground' && Boolean(design?.aod?.backgroundImage));
  /* FX-2322/2658：与第 3 步矢量画布、引擎预览、打包同一倍率（用户新选照片 1.15，导入官方壁纸保持源倍率）。 */
  const photoOverscan = photoIsAod
    ? (design ? simpleAodBackgroundOverscan(design) : 1)
    : (design ? simpleBackgroundOverscan(design) : 1);
  const photoOverscanFactor = photoOverscan > 1 ? PHOTO_OVERSCAN : 1;

  useEffect(() => {
    canvasSizeSV.value = canvasSize;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvasSize, canvasSizeSV]);

  const designBgX = photoIsAod ? (design?.aod?.backgroundX ?? 0) : (design?.backgroundX ?? 0);
  const designBgY = photoIsAod ? (design?.aod?.backgroundY ?? 0) : (design?.backgroundY ?? 0);
  const designBgZoom = photoIsAod ? Number(design?.aod?.backgroundZoom ?? 1) || 1 : (design?.backgroundZoom ?? 1);

  /* 外部改了缩放/位置或切换亮/息屏壁纸步骤 ⇒ 同步给 UI 线程的共享值（拖动中不打断） */
  useEffect(() => {
    if (photoDragging.value) return;
    photoX.value = designBgX;
    photoY.value = designBgY;
    photoZoom.value = designBgZoom;
  }, [designBgX, designBgY, designBgZoom, photoDragging, photoX, photoY, photoZoom]);

  const commitPhoto = useCallback(
    (x: number, y: number, z: number) => {
      if (photoIsAod) {
        const cur = latest.current.design ?? design;
        patchDesign({aod: {...(cur?.aod || {mode: 'custom', backgroundColor: '#000000', layers: []}), backgroundX: x, backgroundY: y, backgroundZoom: z}});
      } else {
        patchDesign({backgroundX: x, backgroundY: y, backgroundZoom: z});
      }
    },
    [patchDesign, photoIsAod, design],
  );

  const photoGesture = useMemo(
    () =>
      Gesture.Simultaneous(
        Gesture.Pan()
          .enabled(photoEnabled)
          .onBegin(() => {
            try {
              photoDragging.value = 1;
              /* 2026-12-15：不再「一上手先放大到 1.2」（那一下就是拖动开始时的跳/卡）。
                 照片始终多留 15% 余量（PHOTO_OVERSCAN），所以 1 倍也能直接拖。 */
              photoBaseX.value = photoX.value;
              photoBaseY.value = photoY.value;
              photoBaseZ.value = photoZoom.value;
            } catch (err) {
              photoDragging.value = 0;
              runOnJS(reportPhotoGestureError)('photo-pan', 'begin', String(err));
            }
          })
          .onUpdate(e => {
            try {
              const size = Math.max(1, canvasSizeSV.value);
              const lim = Math.max(0, (photoBaseZ.value * photoOverscanFactor - 1) / 2);
              const nx = photoBaseX.value + e.translationX / size;
              const ny = photoBaseY.value + e.translationY / size;
              photoX.value = Math.min(lim, Math.max(-lim, nx));
              photoY.value = Math.min(lim, Math.max(-lim, ny));
            } catch (err) {
              photoX.value = photoBaseX.value;
              photoY.value = photoBaseY.value;
              photoDragging.value = 0;
              runOnJS(reportPhotoGestureError)('photo-pan', 'update', String(err));
            }
          })
          .onEnd((_e, success) => {
            try {
              photoDragging.value = 0;
              if (success) runOnJS(commitPhoto)(photoX.value, photoY.value, photoZoom.value);
            } catch (err) {
              photoX.value = photoBaseX.value;
              photoY.value = photoBaseY.value;
              photoDragging.value = 0;
              runOnJS(reportPhotoGestureError)('photo-pan', 'end', String(err));
            }
          })
          .onFinalize(() => {
            try {
              photoDragging.value = 0;
            } catch (err) {
              runOnJS(reportPhotoGestureError)('photo-pan', 'finalize', String(err));
            }
          }),
        Gesture.Pinch()
          .enabled(photoEnabled)
          .onBegin(() => {
            try {
              photoDragging.value = 1;
              photoBaseZ.value = photoZoom.value;
              photoBaseX.value = photoX.value;
              photoBaseY.value = photoY.value;
            } catch (err) {
              photoDragging.value = 0;
              runOnJS(reportPhotoGestureError)('photo-pinch', 'begin', String(err));
            }
          })
          .onUpdate(e => {
            try {
              // FX-2628：壁纸缩放不夹 1–2.25（站长要无界放大缩小）；只拒绝非正数。
              const z = photoBaseZ.value * e.scale;
              if (z > 0 && z !== Infinity) {
                photoZoom.value = z;
                const lim = Math.max(0, (z * photoOverscanFactor - 1) / 2);
                photoX.value = Math.min(lim, Math.max(-lim, photoBaseX.value));
                photoY.value = Math.min(lim, Math.max(-lim, photoBaseY.value));
              }
            } catch (err) {
              photoZoom.value = photoBaseZ.value;
              photoX.value = photoBaseX.value;
              photoY.value = photoBaseY.value;
              photoDragging.value = 0;
              runOnJS(reportPhotoGestureError)('photo-pinch', 'update', String(err));
            }
          })
          .onEnd((_e, success) => {
            try {
              photoDragging.value = 0;
              if (success) runOnJS(commitPhoto)(photoX.value, photoY.value, photoZoom.value);
            } catch (err) {
              photoZoom.value = photoBaseZ.value;
              photoX.value = photoBaseX.value;
              photoY.value = photoBaseY.value;
              photoDragging.value = 0;
              runOnJS(reportPhotoGestureError)('photo-pinch', 'end', String(err));
            }
          })
          .onFinalize(() => {
            try {
              photoDragging.value = 0;
            } catch (err) {
              runOnJS(reportPhotoGestureError)('photo-pinch', 'finalize', String(err));
            }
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
    } catch (err) {
      runOnJS(reportPhotoGestureError)('photo-style', 'style', String(err));
      return {};
    }
  });

  /* ---------------- 编译 / 导出 / 安装 / 发布 ---------------- */
  const compileCurrent = async (model?: PublishModel | null): Promise<{bytes: Uint8Array; sha256: string; magic: string; archiveZip?: Uint8Array; revision?: string}> => {
    if (!design) throw new Error('没有设计稿');
    const runId = installRunRef.current;
    const targetId = model?.targetId || design.targetId;
    /* R3：先冻结本次编译对应的设计修订；正式发布动作前用它确认没有复用编辑前的旧包。 */
    const revision = compiledRevisionOf(design);
    /* FX-2698：安装准备走统一的连续进度（普通界面只显示「安装中」，阶段名只留在内部埋点）。 */
    beginInstallProgress('prepare');
    setBusyStage('正在准备设计稿…');
    setCompilePercent(null);
    advanceInstallProgress('prepare', 1);
    advanceInstallProgress('resources', 0);
    await prepareDesignFonts(
      design,
      label => {
        if (runId === installRunRef.current) setBusyStage(`正在准备字体 · ${label}`);
      },
      {
        /* 不再弹全局 DownloadProgressBar 第二个进度窗口；字体真实比例并入统一安装进度。 */
        silent: true,
        onRatio: ratio => {
          if (runId === installRunRef.current) advanceInstallProgress('resources', ratio);
        },
      },
    );
    if (runId !== installRunRef.current) throw new Error('已取消本次安装准备');
    advanceInstallProgress('compile', 0);
    try {
      const result = await compileSimpleDesign({...design, targetId}, targetId, (ratio, stage) => {
        if (runId !== installRunRef.current) return;
        const numeric = typeof ratio === 'number' && ratio > 0 ? ratio : null;
        setCompilePercent(numeric);
        if (stage) setBusyStage(stage);
        /* 阶段名只作内部日志；进度按真实阶段里程碑加权推进，不把技术文案显示给用户。 */
        advanceInstallProgress('compile', compileStageRatio(stage || '', numeric));
      }, {
        /* R3：编译时保留真实成品归档 ZIP；不能只留设计包或丢弃 archiveZip。 */
        includeArchive: true,
      });
      if (runId !== installRunRef.current) throw new Error('已取消本次安装准备');
      advanceInstallProgress('save', 0);
      setBusyStage('正在保存安装包…');
      /* 2026-12-25：与市场/专业编辑器共用唯一写入入口；meta 必须带真实 format/archiveSha256/compilerVersion，
         旧实现手写 r16-v1 导致安装页 verifyCacheHandoff 判为旧缓存并中断。 */
      await saveCompiledPackage({
        designId: design.id,
        key: design.id,
        name: String((design as any).name || ''),
        coverUrl: design.coverUri,
        targetId,
        bytes: result.bytes,
        archiveZip: result.archiveZip,
        binSha256: result.sha256,
        remember: true,
      });
      advanceInstallProgress('save', 0.6);
      if (runId !== installRunRef.current) throw new Error('已取消本次安装准备');
      advanceInstallProgress('save', 1);
      /* 2026-12-26（站长）：编译/加载动画自己走到 100% 再交给安装页（安装动画另从 0→100%），
         不再出现「编译浮层停在 70% 就消失、永远没到 100%」。 */
      completeInstallProgress();
      setCompilePercent(null);
      setCompiledBin({
        bytes: result.bytes,
        targetId,
        magic: result.magic,
        sha256: result.sha256,
        archiveZip: result.archiveZip,
        revision,
      });
      if (model) setCompiledModel(model);
      return {...result, revision};
    } catch (error) {
      if (runId === installRunRef.current) {
        hideDownloadProgress();
        setCompilePercent(null);
        failInstallProgress(error instanceof Error ? error.message : String(error ?? '安装准备失败'));
      }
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
    /* FX-2762：异步字体返回必须绑定「发起时选中的那个元素」，绝不应用到后来新选中的图层。 */
    const uploadTargetId = uploadTarget ? String(uploadTarget) : '';
    /* FX-2237ab：没选中文字元素时以前会「看起来应用成功」但什么都没改；现在先说清楚。 */
    if (!uploadTarget) {
      toast.show('先在画布上点一个文字元素，再上传字体', 'err');
      return;
    }
    const uploadSeq = nextFontApplySeq(uploadTargetId);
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
      const b64 = await RNFS.readFile(path, 'base64');
      if (!b64) throw new Error('字体文件是空的');
      const bytes = decodeBase64(b64);
      /* FX-2704：上传字体必须落到 App 私有稳定目录（fonts/uploaded/<真实家族名>-<摘要>.<ext>）。
         以前直接把系统选择器的临时 localUri 交给原生查找（Android 常是 content:// 或缓存路径、
         文件名还可能是 UUID），重启后文件没了 / 字体名是一串 UUID / 预览提示近似字形。 */
      const saved = await saveUploadedFont(bytes, picked.name || 'uploaded.ttf');
      const family = saved.family;
      let webOk = hasWebPreviewFont(family);
      if (webOk) {
        /* FX-2712：同一个上传字体（family 带内容摘要）已注册进引擎，不再重复 registerFont。 */
        notePreviewFontLoaded(family);
      } else {
        try {
          await registerFont(family, 400, bytes);
          notePreviewFontLoaded(family);
          webOk = true;
        } catch (e) {
          webOk = false;
          /* FX-2762：注册失败不能照样写层 —— 保留原字体/原文字内容，给真实错误。 */
          throw new Error(`字体无法加载到预览引擎（已保留原字体）：${e instanceof Error ? e.message : '未知错误'}`);
        }
      }
      const liveDesign = latest.current.design ?? design;
      const liveLayers = scope === 'aod' ? effectiveAodLayers(liveDesign) : (liveDesign?.layers || []);
      if (!liveLayers.some(layer => String(layer.id) === uploadTargetId)) {
        throw new Error('原目标元素已不存在，字体未应用');
      }
      /* 原生字体加载也是异步的；回来时若该层已经换成别的字体，这次结果作废。 */
      if (fontApplySeqRef.current.get(uploadTargetId) !== uploadSeq) return;
      /* 原生字体只服务 RN Text（字体库列表预览）；引擎画布/编译走同一份已存字节。 */
      const previewOk = await loadNativeFont(family, saved.filePath);
      if (fontApplySeqRef.current.get(uploadTargetId) !== uploadSeq) return;
      patchLayer(
        uploadTarget,
        {
          fontFamily: family,
          fontFile: saved.filePath,
          fontSource: 'upload',
          officialFont: undefined,
          fontId: undefined,
          autoContrast: false,
        } as any,
        scope,
        true,
      );
      toast.show(
        `已应用字体：${family}${previewOk ? '' : '（预览已用真字体，列表字形暂用系统字体）'}`,
        'ok',
      );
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
    const targetLayer = (scope === 'aod' ? effectiveAodLayers(design) : design?.layers)?.find(l => l.id === target);
    /* FX-2665：官方字模种类必须和当前元素用途一致（时间/数字=数字，星期=星期）；
       选错种类在编译时会被判无效并退回内置小字模 → 预览正常、表上字体特别小。
       FX-2668：普通输入文字 / 进度等不支持官方字模的层直接拒绝，避免“按钮藏了但仍然能用”。 */
    const wantKind = layerOfficialFontKind(targetLayer);
    if (!wantKind) {
      toast.show('这个元素不支持官方字模，请用开源字体或上传字体', 'err');
      return;
    }
    const pickedKind = String(item.kind || 'digits');
    if (pickedKind !== wantKind) {
      toast.show(
        wantKind === 'week'
          ? '当前元素是星期，请切到「星期」分类里挑字模'
          : '当前元素要数字字模，请切到「数字」分类里挑字模',
        'err',
      );
      return;
    }
    const officialSeq = nextFontApplySeq(target);
    const frames = await readOfficialFontFrames(item.id);
    if (fontApplySeqRef.current.get(target) !== officialSeq) return;
    if (!frames.ok) {
      toast.show(frames.message, 'err');
      return;
    }
    const first = frames.frames[0];
    const kind = String(frames.kind || item.kind || wantKind);
    if (kind !== wantKind) {
      toast.show(
        wantKind === 'week' ? '这套是数字字模，不能用在星期元素上' : '这套不是数字字模，不能用在时间/数据元素上',
        'err',
      );
      return;
    }
    /* 2026-12-18：字库帧数不足时不能应用 —— 编译端对数字/星期/月份硬要求
       10 / 7 / 12 帧（少一帧报 FONT_ASSETS_INCOMPLETE 直接爆红），以前只提示一句仍放行。 */
    const coverage = frames.frames.length;
    const needFrames = /week/i.test(kind) ? 7 : /month/i.test(kind) ? 12 : /digit/i.test(kind) ? 10 : 0;
    if (needFrames && coverage > 0 && coverage < needFrames) {
      toast.show(`这套字模只有 ${coverage} 个字形，表盘至少需要 ${needFrames} 个，换一套完整的字模`, 'err');
      return;
    }
    /* FX-2713：选中的是日期数字（月/日）时，数字官方字模同时应用到月、日两段（digits 同族），
       不会只改一个月/日导致两段字体不一致。 */
    /* FX-2762：字模帧是异步读的；返回时必须重新读最新设计稿，确认原目标层还在、用途没变，
       并且只写回发起时绑定的目标层（以及同族月/日层），绝不误写到后来新选中的元素。 */
    const liveDesign = latest.current.design ?? design;
    const scopeLayersForFont = scope === 'aod' ? effectiveAodLayers(liveDesign) : (liveDesign?.layers || []);
    const liveTargetLayer = scopeLayersForFont.find(layer => String(layer.id) === target);
    if (!liveTargetLayer) {
      toast.show('原目标元素已不存在，官方字模未应用', 'err');
      return;
    }
    if (layerOfficialFontKind(liveTargetLayer) !== wantKind
      || liveTargetLayer.kind !== targetLayer?.kind
      || liveTargetLayer.datePart !== targetLayer?.datePart) {
      toast.show('原目标元素用途已变化，请重新选择官方字模', 'err');
      return;
    }
    const fontTargets: string[] = [target];
    if (kind === 'digits' && targetLayer && targetLayer.kind === 'date'
      && (targetLayer.datePart === 'month' || targetLayer.datePart === 'day')) {
      for (const layer of scopeLayersForFont) {
        if (layer && layer.kind === 'date' && (layer.datePart === 'month' || layer.datePart === 'day')
          && layer.id && !fontTargets.includes(String(layer.id))) fontTargets.push(String(layer.id));
      }
    }
    const officialPatch = {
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
    } as any;
    /* 官方字模帧读取是异步的：落地时作废该层仍在等待的旧开源/上传字体结果。 */
    for (const tid of fontTargets) nextFontApplySeq(tid);
    for (const tid of fontTargets) patchLayer(tid, officialPatch, scope, true);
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
      const targetLayer = (scope === 'aod' ? effectiveAodLayers(design) : design?.layers)?.find(l => l.id === target);
      if (!layerOfficialFontKind(targetLayer)) {
        toast.show('这个元素不支持官方字模，请用开源字体或上传字体', 'err');
        return;
      }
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
    const targetId = target ? String(target) : '';
    if (!target) {
      toast.show('先在画布上点一个文字元素，再选字体', 'err');
      return;
    }
    if (fontApplying || fontApplyBusyRef.current) return;
    fontApplyBusyRef.current = true;
    const applySeq = nextFontApplySeq(targetId);
    setFontApplying(entry.id);
    setFontProgress(current => ({...current, [entry.id]: 0}));
    try {
      let webOk = hasWebPreviewFont(entry.family);
      if (webOk) {
        /* FX-2712：已注册过的字体不再重复下载字节/registerFont，直接提交样式。 */
        notePreviewFontLoaded(entry.family);
      } else {
        const bytes = await loadFontBytes(entry, ratio => {
          setFontProgress(current => ({...current, [entry.id]: ratio}));
        });
        try {
          /* FX-2704：固定 400 注册，与画布默认字重一致；以前写 600，渲染请求 400 时匹配不到字体，
             界面提示「已应用成功」但预览完全没变化。 */
          await registerFont(entry.family, 400, bytes);
          notePreviewFontLoaded(entry.family);
          webOk = true;
        } catch (e) {
          /* FX-2762：字体异步失败时保留原字体与原文字内容，不写半套样式；提示真实原因。 */
          throw new Error(`字体加载失败（已保留原字体）：${e instanceof Error ? e.message : '未知错误'}`);
        }
      }
      /* FX-2762：先确认发起时的目标层仍在最新设计稿里；只写回这个目标层，不跟随后来新选中的层。 */
      const liveDesign = latest.current.design ?? design;
      const liveLayers = scope === 'aod' ? effectiveAodLayers(liveDesign) : (liveDesign?.layers || []);
      if (!liveLayers.some(layer => String(layer.id) === targetId)) {
        throw new Error('原目标元素已不存在，字体未应用');
      }
      /* R3：字体异步下载期间如果目标层又换了别的字体，这次旧结果必须丢弃，不能覆盖新字体。 */
      if (fontApplySeqRef.current.get(targetId) !== applySeq) return;
      patchLayer(
        target,
        {fontFamily: entry.family, fontFile: entry.file, fontSource: 'open', officialFont: undefined, fontId: undefined},
        scope,
        true,
      );
      toast.show(`已应用字体：${entry.nameZh || entry.family}`, 'ok');
      setFontOpen(false);
    } catch (e) {
      toast.show(e instanceof Error ? `字体加载失败：${e.message}` : '字体加载失败', 'err');
    } finally {
      if (fontApplyBusyRef.current) fontApplyBusyRef.current = false;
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
    const runId = installRunRef.current;
    /* FX-2658：没有连接蓝牙绝不编译/跳安装页/发送 —— 先弹统一的连接面板。 */
    if (!watchConn.connected && !bleSession.connected) {
      pendingInstallRef.current = modelOverride ?? compiledModel ?? null;
      setConnectOpen(true);
      if (runId === installRunRef.current) {
        setBusy(false);
        setBusyStage('');
        setCompilePercent(null);
      }
      return;
    }
    if (installBusyRef.current) return;
    installBusyRef.current = true;
    const track = (st: string, ok = true, message = '') =>
      trackInstallStep(st, {ok, mode: 'wizard', watchfaceId: design.id, firmwareType: modelOverride?.targetId || design.targetId, ...(message ? {message} : null)});
    setBusy(true);
    setBusyStage('正在准备…');
    const startedAt = Date.now();
    track('wizard_install_start');
    try {
      /* 已连接手表时，一律按当前手表的机型重新编译（自动转换到对应分辨率），
         不能被草稿里保存的旧机型选项带偏，否则安装页会因目标机型不一致而失败。 */
      const connectedId = watchConn.connected?.target?.id || bleSession.connected?.target?.id || '';
      const connectedModel = connectedId
        ? (PUBLISH_MODELS.find(item => item.targetId === connectedId) || ({targetId: connectedId, label: connectedId} as PublishModel))
        : null;
      await compileCurrent(connectedModel ?? modelOverride ?? compiledModel);
      if (runId !== installRunRef.current) return;
      track('wizard_compile_ok', true, `ms=${Date.now() - startedAt}`);
      setBusyStage('正在准备发送…');
      await persistDraft(false);
      /* FX-2197：安装屏要拿这张封面当「表盘背景」；优先复用当前已上屏的真实整帧，
         不再在编译后再起一次大 WebView 渲染（减少安装点击时的内存峰值）。 */
      const cover = await captureCover();
      if (runId !== installRunRef.current) return;
      track('wizard_cover_ok', true, `ms=${Date.now() - startedAt}`);
      /* FX-2695：简易编辑器不再经过 PublishActions 的「名称 / 机型」过渡页，编译并落盘封面后
         直接进入最终安装页（InstallScreen）。这里已经没有任何发布 Modal，无需再等 Modal dismiss。 */
      track('wizard_nav_install', true, `ms=${Date.now() - startedAt}`);
      /* 准备/编译/文件生成已完成：暂停在同一进度上，进安装选择页后发送阶段接着走，不归零。 */
      pauseInstallProgress();
      setPrepFailed(false);
      nav.navigate('Install', {
        designId: design.id,
        name: design.name,
        coverUrl: cover ? `data:image/png;base64,${cover}` : undefined,
        /* 2026-12-18（站长）：安装别人的表盘（导入/官方模板/改编）不显示改名框，直接用原名；
           只有自己做的原创稿才允许在安装页改名。 */
        allowRename: rights.ok !== false,
        resumePrepare: true,
      });
    } catch (e) {
      if (runId !== installRunRef.current) return;
      const message = e instanceof Error ? e.message : String(e ?? '安装失败');
      failInstallProgress(message);
      setPublishError(`没有准备成功：${message}`);
      setPrepFailed(true);
      track('wizard_install_fail', false, `${Date.now() - startedAt}ms:${message}`);
      toast.show(e instanceof Error ? `没有准备成功：${e.message}` : '没有准备成功', 'err');
    } finally {
      if (runId === installRunRef.current) {
        installBusyRef.current = false;
        setBusy(false);
        setBusyStage('');
      }
    }
  };

  /* FX-2658：统一入口 —— 未连接蓝牙先弹连接面板并记住这次安装请求，连上后自动继续。 */
  const beginInstall = (model: PublishModel) => {
    if (!watchConn.connected && !bleSession.connected) {
      pendingInstallRef.current = model;
      setConnectOpen(true);
      return;
    }
    if (errors.length) {
      setPublishError(errors[0]);
      toast.show(errors[0], 'err');
      return;
    }
    setPublishError('');
    setPrepFailed(false);
    changeModel({targetId: model.targetId, modelOptionId: model.label});
    const runId = ++installRunRef.current;
    setBusy(true);
    setBusyStage('正在准备…');
    setCompilePercent(null);
    void install(model).catch(e => {
      if (runId !== installRunRef.current) return;
      const message = e instanceof Error ? `安装失败：${e.message}` : '安装失败';
      setPublishError(message);
      installBusyRef.current = false;
      setBusy(false);
      setBusyStage('');
      toast.show(message, 'err');
    });
  };

  /* FX-2695：简易编辑器「安装」直达最终安装页（InstallScreen）。
     目标机型优先跟随已连接手表；没连接才用表盘自己的目标（新稿默认已选已连接手表 / PACE 4）。 */
  const startDirectInstall = () => {
    if (!design) return;
    if (errors.length) {
      toast.show(errors[0], 'err');
      return;
    }
    const connectedTargetId = watchConn.connected?.target?.id || '';
    const savedOption = String(design.modelOptionId || '');
    const model = PUBLISH_MODELS.find(item => item.targetId === connectedTargetId)
      ?? PUBLISH_MODELS.find(item => item.targetId === (bleSession.connected?.target?.id || ''))
      ?? PUBLISH_MODELS.find(item => item.label === savedOption)
      ?? PUBLISH_MODELS.find(item => item.targetId === design.targetId)
      ?? DEFAULT_PUBLISH_MODEL;
    beginInstall(model);
  };

  const captureCover = async (): Promise<string | undefined> => {
    /* 封面唯一来源：当前亮屏画布的最新一帧。优先用已经上屏的真实帧（零重烘），没有才现烘。 */
    const shown = previewUriRef.current;
    let b64 = '';
    if (shown && shown.startsWith('data:image/png;base64,')) {
      b64 = shown.slice('data:image/png;base64,'.length);
    } else {
      b64 = (await renderCoverB64()) || '';
    }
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
    if (blockMarketUpload()) return;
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
      /* R4：市场唯一附件 = 当前修订的 COROS 成品归档 ZIP（archiveZip）。
         不上传设计源包/packageZip；成品归档也必须属于当前设计修订。 */
      if (!compiledBin) throw new Error('先点「确认，为…编译」');
      /* R3：防止编辑后复用旧修订 —— 编译结果必须属于当前这份设计稿。 */
      if (compiledBin.revision && compiledBin.revision !== compiledRevisionOf(design)) {
        throw new Error('表盘已修改，请重新编译后再上传');
      }
      if (!compiledBin.archiveZip?.length) throw new Error('这次编译没有生成 COROS 成品归档，请重新编译一次再上传');
      const coverDataUrl = await captureCover();
      const out = await publishPackage({
        name,
        authorName: meta.author,
        description: meta.description,
        targetId: compiledBin.targetId,
        archiveZip: compiledBin.archiveZip,
        coverDataUrl: coverDataUrl ? `data:image/png;base64,${coverDataUrl}` : undefined,
        ...(resubmitWorkKey ? {workKey: resubmitWorkKey} : null),
      });
      toast.show(out.message, 'ok');
      await linkPublishedDraft(out.key || out.id, String(design.id || '')).catch(() => {});
      setPublishedUrl(`${API_BASE}/user#d=${encodeURIComponent(out.key || out.id)}`);
      await persistDraft(false);
    } catch (e) {
      const message = e instanceof Error ? e.message : '上传失败';
      toast.show(`上传失败：${message}`, 'err');
      /* 2026-12-15：断网/服务器抖动时入待上传队列，打开「离线内容」会自动重试。 */
      if (compiledBin?.archiveZip?.length) {
        await persistDraft(false).catch(() => {});
        await enqueuePublishFailure({
          draftId: String(design.id || ''),
          editorMode: 'wizard',
          name,
          author: meta.author,
          description: meta.description,
          targetId: compiledBin.targetId,
          ...(resubmitWorkKey ? {workKey: resubmitWorkKey} : null),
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

  /* FX-2237bu（站长：「简易编辑器的底图也要和网页 / 完整编辑器同一套像素」）：
     底图改为**引擎渲染的一张 PNG**；出图失败就继续用自绘（下面渲染分支会自动判断）。 */
  /* FX-2322：预览图必须带「它是哪一份预览」的 key —— 换步骤/换亮息屏/换尺寸的第一帧
     不能再拿上一张旧 PNG 顶上去（第 8 步先闪错误布局再跳到正确布局的根因）。 */
  /* FX-2752：每一帧预览都带完整身份（key/revision/屏幕尺寸/真实上屏帧）。
     质量只有一套高清，不再区分 1× 快帧 / 2× 终帧。 */
  const [previewResult, setPreviewResult] = useState<PreviewFrameMeta | null>(null);
  /* FX-2658：整帧缓存（按 previewKey）。控件槽多页时后台预取其它页，点「下一页」直接命中缓存。 */
  const previewFrameCache = useRef<Map<string, PreviewFrameMeta>>(new Map());
  /* FX-2761：几何元数据（paintRects/master）独立保留，不随 32 帧 URI 缓存淘汰而丢失；
     否则「画布正在显示旧帧兜底，但元数据已被挤出缓存」会让选框/命中退回估算盒。 */
  const previewMetaByKeyRef = useRef<Map<string, PreviewFrameMeta>>(new Map());
  const rememberPreviewMeta = useCallback((frame: PreviewFrameMeta | null) => {
    if (!frame || !frame.key) return;
    const map = previewMetaByKeyRef.current;
    map.set(frame.key, frame);
    while (map.size > 64) {
      const oldest = map.keys().next().value;
      if (oldest == null) break;
      map.delete(oldest);
    }
  }, []);
  /* FX-2761：用户主动点空白取消选择后，息屏自动选层不得把第一个元素又选回来（表现为「点掉又闪回/选不中」）。 */
  const aodUserDeselectedRef = useRef(false);
  /* 当前完整整帧真正 onLoad 上屏的 {uri,key}（不是 JS 刚拿到 dataUrl 的时刻）：
     松手后的底图+切片必须等新整帧真正解码上屏才撤，否则会闪一帧旧位置/旧尺寸。 */
  const [paintedPreview, setPaintedPreview] = useState<ShownFrame | null>(null);
  const [previewError, setPreviewError] = useState('');
  const [previewAttempt, setPreviewAttempt] = useState(0);
  /* FX-2622：第 8 步上一张成功预览（改滑杆/切换模拟时新图没回来前继续显示它，不闪回矢量画布）。 */
  const [lastPublishPreview, setLastPublishPreview] = useState<{designId: string; uri: string} | null>(null);
  /* 第 13 轮：只允许同页/同模式/同尺寸/同资源的上一帧兜底；切页/切模式时明确等待，绝不回旧页。 */
  const [lastSamePageFrame, setLastSamePageFrame] = useState<PreviewFrameMeta | null>(null);
  /* FX-2755：亮屏/息屏各自保留最近一张完整帧做跨步骤过渡（严格按模式隔离，不混用）。 */
  const lastFrameByModeRef = useRef<Record<'bright' | 'aod', PreviewFrameMeta | null>>({bright: null, aod: null});
  const lastPublishKeyRef = useRef('');
  const publishPrefetchRef = useRef<PreviewFrameMeta | null>(null);
  const previewGate = useRef(createGenerationGate()).current;
  const previewRetry = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previewRetryDone = useRef<(() => void) | null>(null);
  /* FX-2666：主预览单槽调度 —— 同一时刻只跑一个引擎整帧渲染，期间的新改动只保留最新一份排队。
     以前每次 −/+ 或拖动滑杆都 post 一次 render，WebView 依次排队，点得越快积压越多（图标移动像有延迟）。 */
  const previewJobRef = useRef<{
    busy: boolean;
    pending: {alive: () => boolean; run: () => Promise<void>} | null;
  }>({busy: false, pending: null});
  /* FX-SECURITY-P1（9.5）：连续滑杆/调整的请求合并窗口（只合并请求，不再切 1× 低清）。 */
  const previewPendingSinceRef = useRef(0);
  const aodEditing = step === 'aodBackground' || step === 'aodElements' || step === 'aodStyle';
  const isEditingStep = ['elements', 'style', 'aodBackground', 'aodElements', 'aodStyle'].includes(step);
  /* FX-2633：第 8 步的亮/息屏只有一个状态源 simAod；以前同时让 previewAod 覆盖它，
     底部开关点过以后 PublishBody 的「亮屏/息屏预览」按钮就再也切不动（被 override 锁死）。 */
  const aodStep = step === 'aodBackground' || step === 'aodElements' || step === 'aodStyle' || (step === 'publish' && simAod);
  const stageAod = step === 'publish' ? simAod : (previewAod ?? aodStep);
  const previewOverride = step !== 'publish' && previewAod != null && previewAod !== aodStep;
  const componentEditing = ['elements', 'style', 'aodElements', 'aodStyle'].includes(step);
  const editingLayer = previewOverride
    ? null
    : step === 'style' || step === 'elements'
      ? selectedLight
      : step === 'aodStyle' || step === 'aodElements' || step === 'aodBackground'
        ? selectedAod
        : null;
  const dragScope: 'light' | 'aod' = step === 'aodBackground' || step === 'aodElements' || step === 'aodStyle' ? 'aod' : 'light';
  /* 手机当前时间（每 30 秒对齐一次；秒不实时）。 */
  const previewMinutes = simMinutes;
  const sceneValues = simulationValuesOf(simSceneId, simRandomValues);
  const engineValues = engineValuesOf(sceneValues);
  const bgOnlyPreview = step === 'elements' || step === 'style';
  /* 统一真实绘制：编辑元素/样式时引擎出完整设计稿（含当前选中层）。
     FX-2632：预览层永远不许自己绘制元素（自绘电量 SVG/英文星期/冒号都会与
     Link/手表不一致）。选中层的实像素来自引擎，叠加层只保留点选热区 + 选框/把手。 */
  const sourceBacked = Boolean((design as any)?.sourceDesign && Array.isArray((design as any)?.sourceEntries) && (design as any).sourceEntries.length);
  const sourceEditPreview = Boolean(sourceBacked && bgOnlyPreview);
  /* FX-2634（拍案 6-A）：官方导入稿的 AOD 编辑步骤也走引擎完整 AOD 渲染，
     叠加层只留选框/把手/热区。 */
  const sourceAodEditPreview = Boolean(sourceBacked && aodEditing);
  const resourceDigest = useMemo(() => resourceDigestOf(design), [design]);
  /* 2026-12-19：预览键只认设计稿（updatedAt）/资源/时间读数/尺寸/模式；
     选中层与步骤不再进键。3↔4、6↔7 复用同一编辑帧，改样式即刷新整张真实画面。 */
  const previewRevision = design?.updatedAt ?? '';
  const previewKey = previewKeyOf({
    design,
    stepId: step,
    stageAod,
    previewOverride,
    canvasSize,
    renderScreen: editorScreen,
    previewMinutes,
    sceneValues,
    revision: previewRevision,
    resourceDigest,
    dayOffset: simDayOffset,
    controlPage: currentControlPage,
  });
  const previewMode = stageAod ? 'aod' : 'bright';
  const previewScopeKey = wizardScopeKeyOf({
    designId: design?.id,
    mode: previewMode,
    size: canvasSize,
    /* FX-2755：亮/息屏内部跨步骤共用同一个过渡 scope，步骤切换时旧完整帧继续可见。 */
    page: 'stage',
    controlPage: currentControlPage,
    resourceDigest,
  });
  const cachedPreviewFrame = previewFrameCache.current.get(previewKey);
  if (cachedPreviewFrame) touchFrameCache(previewFrameCache.current, previewKey);
  const previewUri = previewResult && previewResult.key === previewKey
    ? previewResult.uri
    : (cachedPreviewFrame?.uri ?? null);
  /* 统一真实绘制：表盘内容只认引擎帧（exact 当前帧 > 同页上一帧 > 明确等待）。
     不再按「官方源稿 / 纯自建」分叉出 RN 矢量自绘；缺帧就保留上一张真实帧或进等待态。 */
  const sameModeLast = lastFrameByModeRef.current[previewMode];
  const otherModeLast = lastFrameByModeRef.current[previewMode === 'bright' ? 'aod' : 'bright'];
  const fallbackCandidate = lastSamePageFrame && lastSamePageFrame.scopeKey === previewScopeKey
    ? lastSamePageFrame
    : (sameModeLast && sameModeLast.scopeKey === previewScopeKey ? sameModeLast : null);
  /* FX-2762（第 4 轮）：亮↔息屏切换时，旧代码只认同 scope 兜底，scope 一换 uri=null → StableImage
     清空 shown → 整块 425ms 灰屏。用统一交接决定：目标帧未就绪保留上一张完整帧（跨模式只读，
     禁止在旧画面上操作新图层），只有连一张完整帧都没有时才进等待。 */
  const stageHandoff = resolveStageFrameHandoff({
    key: previewKey,
    scopeKey: previewScopeKey,
    exactUri: previewUri,
    sameScopeFrame: fallbackCandidate as any,
    otherModeFrame: otherModeLast as any,
    allowReadOnlyHandoff: true,
  });
  let previewDrawPlan = resolveDrawPlan({
    key: previewKey,
    scopeKey: previewScopeKey,
    exactUri: previewUri,
    lastFrame: fallbackCandidate,
    engineRequired: true,
    allowVector: false,
  });
  if (!previewDrawPlan.uri && stageHandoff.uri) {
    previewDrawPlan = {
      ...previewDrawPlan,
      uri: stageHandoff.uri,
      waiting: false,
      contentProvider: stageHandoff.provider,
      frameProvider: stageHandoff.provider,
      frame: {
        ...(previewDrawPlan.frame || {}),
        key: stageHandoff.key,
        scopeKey: stageHandoff.scopeKey,
        uri: stageHandoff.uri,
        provider: stageHandoff.provider,
        waiting: false,
      },
    };
  }
  previewKeyRef.current = previewKey;
  const fallbackPreviewUri = previewUri ? null : previewDrawPlan.uri;
  /* FX-2761/2762：真正上屏那帧的身份必须是「画面 URI 对应的帧 key」；跨模式过渡也配自己的旧元数据。 */
  const effectiveFallbackFrame = stageHandoff.frame || fallbackCandidate;
  const previewDrawFrameKey = paintedFrameKeyOf({
    exactUri: previewUri,
    exactKey: previewKey,
    planUri: previewDrawPlan.uri,
    fallbackKey: effectiveFallbackFrame?.key ?? '',
  });
  /* FX-2755：选框/命中几何只认「真正上屏那帧」的 paintRects（不是 JS 刚拿到尚未解码的新帧）。 */
  const paintedFrameMeta = paintedPreview?.key
    ? (previewMetaByKeyRef.current.get(paintedPreview.key)
      ?? previewFrameCache.current.get(paintedPreview.key)
      ?? (effectiveFallbackFrame && effectiveFallbackFrame.key === paintedPreview.key ? effectiveFallbackFrame : null)
      ?? null)
    : null;
  const displayedFrameMeta = paintedFrameMeta;
  /* FX-2663：刚打开草稿时引擎首帧还在渲，先用草稿上次保存的封面顶在画布上（不再转圈圈等首帧）；
     新帧一到 StableImage 原地无缝换掉。只有还没有任何引擎帧（首次打开）才用这份兜底。 */
  const savedDraftCoverUri = !previewUri && !previewDrawPlan.uri && typeof (design as any)?.coverUri === 'string'
    && /^(data:image\/png;base64,|file:|https?:)/i.test(String((design as any).coverUri))
    ? String((design as any).coverUri)
    : '';
  const initialCoverUri = savedDraftCoverUri;
  const engineFrameShown = Boolean(previewUri || fallbackPreviewUri);
  /* FX-2762：画面还是上一帧/封面的过渡期只读，禁止在旧画面坐标系上误操作新图层；新帧就绪立刻接管。
     出现真实错误时不再永久锁死交互（保留旧画面并显示错误，用户可重试/返回）。 */
  const handoffReadOnly = !previewUri && Boolean(previewDrawPlan.uri || initialCoverUri) && !previewError;
  previewUriRef.current = previewDrawPlan.uri;
  /* FX-2762：诊断——真正解码上屏的帧（不是 JS 刚拿到 dataURL）。 */
  const lastShownDiagRef = useRef('');
  useEffect(() => {
    const shownKey = paintedPreview?.key || '';
    if (!shownKey || lastShownDiagRef.current === shownKey) return;
    lastShownDiagRef.current = shownKey;
    recordEditorEvent('render.shown', {
      frameKeyTail: shownKey.slice(-36),
      scope: previewMode,
      screen: paintedFrameMeta?.screen ?? editorScreen,
      revision: previewRevision,
      frameWaiting: Boolean(previewDrawPlan.waiting),
      readOnly: handoffReadOnly,
    });
  }, [paintedPreview?.key, previewMode, editorScreen, previewRevision, paintedFrameMeta, previewDrawPlan.waiting, handoffReadOnly]);
  useEffect(() => {
    if (!design) return;
    const key = previewKey;
    let alive = true;
    const seq = previewGate.begin(previewKey);
    setPreviewError('');
    recordEditorEvent('render.request', {
      sessionId: seq,
      scope: previewMode,
      phase: 'preview',
      screen: editorScreen,
      revision: previewRevision,
      layerId: editingLayer,
      canvasSize,
    });
    /* FX-2658：命中缓存（含后台预取的控件槽其它页）立即上屏，不重烘、不进加载态。 */
    const cached = previewFrameCache.current.get(key);
    if (cached) {
      touchFrameCache(previewFrameCache.current, key);
      lastFrameByModeRef.current[previewMode] = cached;
      rememberPreviewMeta(cached);
      recordEditorEvent('render.ready', {
        sessionId: seq,
        scope: previewMode,
        phase: 'preview-cache',
        screen: cached.screen ?? editorScreen,
        revision: cached.revision ?? previewRevision,
        paintRects: Array.isArray(cached.paintRects) ? cached.paintRects.length : 0,
        uriBytes: String(cached.uri || '').length,
      });
      setPreviewResult(prev => prev && prev.key === key && prev.uri === cached.uri ? prev : cached);
      setLastSamePageFrame(prev => prev && prev.key === key && prev.uri === cached.uri && prev.scopeKey === cached.scopeKey ? prev : cached);
      return () => { alive = false; };
    }
    const job = previewJobRef.current;
    const isAlive = () => alive && previewGate.isCurrent(seq, key);
    /* FX-2752：同一份 payload 只按唯一高清 editorScreen 渲染一次；彻底删除 1× 快帧覆盖高清的升级路径。 */
    const buildAt = () => buildWizardPayload(design, editorScreen, {
      /* 静态整帧包含全部图层（含选中层）；选中层的跟手贴图由拖动管线单独出真实切片。 */
      excludeLayerId: undefined,
      /* 只「亮屏壁纸」这一步把照片从引擎里摘掉（照片由 RN 单独拖）；
         息屏壁纸不能摘 —— 息屏底色/照片就存在同一份背景里，摘了就成黑屏。 */
      dropBackground: step === 'background',
      aod: stageAod,
      /* 只有壁纸步骤只出纯壁纸；元素/样式步骤引擎出完整设计稿（元素像素由引擎给，叠加层不重画）。 */
      backgroundOnly: step === 'background' || step === 'aodBackground' && !aodShowElements,
      /* 息屏壁纸步骤同理：只出息屏底，不出息屏元素；照片由 RN 叠加层拖动，引擎底不再画第二张。
         FX-2695：已有息屏元素时改出完整息屏（含壁纸），这样元素可见、可点选直接进样式。 */
      aodWallpaperOnly: step === 'aodBackground' && !aodShowElements,
      dropAodBackground: step === 'aodBackground' && !aodShowElements,
      at: isoAtLocalMinutes(previewMinutes, simDayOffset),
      /* 测试步骤也走引擎渲染 —— 与前面几步/网页/编译同一条渲染链。 */
      values: engineValues,
      controlPage: currentControlPage,
    });
    const commitFrame = (frame: PreviewFrameMeta) => {
      lastFrameByModeRef.current[previewMode] = frame;
      rememberPreviewMeta(frame);
      previewFrameCache.current.set(key, frame);
      /* FX-2762：容量 32 项 + 64MB 实际字节上限的 LRU 淘汰，避免大图 base64 无限堆内存。 */
      trimFrameCache(previewFrameCache.current, {limit: 32, maxBytes: 64 * 1024 * 1024});
      recordEditorEvent('render.ready', {
        sessionId: seq,
        scope: previewMode,
        phase: 'preview',
        screen: frame.screen,
        revision: frame.revision,
        paintRects: Array.isArray(frame.paintRects) ? frame.paintRects.length : 0,
        uriBytes: String(frame.uri || '').length,
      });
      if (!stageAod && !previewOverride) brightPreviewRef.current = {key, uri: frame.uri};
      setPreviewResult(frame);
      setPreviewError('');
      setLastSamePageFrame(frame);
      if (step === 'publish') setLastPublishPreview({designId: design.id, uri: frame.uri});
      if (step === 'publish') lastPublishKeyRef.current = key;
    };
    const renderAt = async (): Promise<PreviewFrameMeta | null> => {
      const built = await buildAt();
      if (!isAlive()) {
        recordEditorEvent('render.discard', {sessionId: seq, scope: previewMode, reason: 'stale-before-render', revision: previewRevision});
      }
      if (!isAlive()) return null;
      /* 生成失败/null 不能静默 return（以前会一直停在加载转圈）；交给 catch 重试 + 显式报错。 */
      if (!built) throw new Error('预览生成失败');
      /* FX-2237cb：把「素材缺什么 / 渲染成没成」记进面包屑（诊断页可查）。 */
      if (built.warnings.length) mark(`wiz:warn:${built.warnings.slice(0, 3).join('|').slice(0, 120)}`);
      const out = await renderDesignPreview(built.payload);
      if (!isAlive()) {
        recordEditorEvent('render.discard', {sessionId: seq, scope: previewMode, reason: 'stale-after-render', revision: previewRevision});
      }
      if (!isAlive()) return null;
      if (!out.dataUrl) throw new Error('预览没有生成 PNG');
      return {
        key,
        scopeKey: previewScopeKey,
        uri: out.dataUrl,
        revision: previewRevision,
        screen: editorScreen,
        paintRects: Array.isArray(out.paintRects) ? out.paintRects : [],
        master: out.master ?? null,
      };
    };
    const runAttempt = async (n: number): Promise<void> => {
      if (!isAlive()) return;
      try {
        const frame = await renderAt();
        if (!isAlive() || !frame) return;
        commitFrame(frame);
        mark('wiz:preview:ok');
      } catch (error) {
        if (!isAlive()) {
          recordEditorEvent('render.discard', {sessionId: seq, scope: previewMode, reason: 'stale-error', revision: previewRevision});
          return;
        }
        const errorText = String((error as Error)?.message ?? error ?? '').slice(0, 100);
        mark(`wiz:preview:fail:${errorText.slice(0, 80)}`);
        recordEditorEvent('render.discard', {sessionId: seq, scope: previewMode, phase: 'preview-fail', reason: errorText || 'render-failed', revision: previewRevision});
        if (n < 3) {
          await new Promise<void>(resolve => {
            const done = () => {
              previewRetry.current = null;
              previewRetryDone.current = null;
              resolve();
            };
            previewRetryDone.current = done;
            previewRetry.current = setTimeout(done, 600 * (n + 1));
          });
          if (!isAlive()) return;
          return runAttempt(n + 1);
        }
        /* FX-2762：失败时保留当前有效完整画面（不撤 paintedPreview / 不换当前帧），只显示真实错误原因。 */
        setPreviewError(errorText ? `表盘画面生成失败：${errorText}` : '表盘画面生成失败，请重试');
        if (settleRef.current) {
          settleRef.current = false;
          settleFromKeyRef.current = '';
          settleSessionKeyRef.current = '';
          dragIdRef.current = '';
          dragUriKeys.current = {base: '', sprite: ''};
          setSettleDrag(null);
        }
      }
    };
    const task = {alive: isAlive, run: async () => { await runAttempt(0); }};
    const launch = (nextTask: {alive: () => boolean; run: () => Promise<void>}) => {
      job.busy = true;
      previewPendingSinceRef.current = 0;
      void nextTask.run().catch(() => {}).finally(() => {
        job.busy = false;
        const queued = job.pending;
        job.pending = null;
        if (queued && queued.alive()) launch(queued);
      });
    };
    job.pending = task;
    /* 只合并连续多次请求（单槽队列最多同时一帧），不会把已显示的高清降成低清。 */
    const mergeMs = step === 'publish' ? 24 : PREVIEW_STYLE_DEBOUNCE_MS;
    const launchNow = Date.now();
    if (!previewPendingSinceRef.current) previewPendingSinceRef.current = launchNow;
    const waitMs = Math.max(0, mergeMs - (launchNow - previewPendingSinceRef.current));
    const fire = () => {
      if (!isAlive() || job.busy) return;
      const queued = job.pending;
      job.pending = null;
      if (queued && queued.alive()) launch(queued);
    };
    let timer: ReturnType<typeof setTimeout> | null = null;
    if (waitMs <= 0) fire();
    else timer = setTimeout(fire, waitMs);
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      if (job.pending === task) job.pending = null;
      if (previewRetry.current) {
        clearTimeout(previewRetry.current);
        previewRetry.current = null;
      }
      /* 重试等待中的定时器被取消时请务必唤醒等待，否则 job.busy 会永远卡在 true。 */
      if (previewRetryDone.current) {
        const done = previewRetryDone.current;
        previewRetryDone.current = null;
        done();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewKey, previewAttempt]);

  /* FX-2762：首次进编辑器/首次进入编辑步骤时，在当前亮/息屏帧之后静默预热另一模式的完整帧
     （同尺寸、同高清倍率、写入同一有界缓存）。这样第一次切亮↔息屏就有现成完整帧，不会临时灰屏。 */
  const otherModeWarmRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!design) return undefined;
    if (!['elements', 'style', 'aodElements', 'aodStyle', 'publish'].includes(step)) return undefined;
    const otherAod = previewMode === 'bright';
    const otherMode = otherAod ? 'aod' : 'bright';
    const sig = `${design.id}|${otherMode}|${canvasSize}|${editorScreen}`;
    if (otherModeWarmRef.current.has(sig)) return undefined;
    const timer = setTimeout(() => {
      const cur = latest.current.design;
      const curStep = latest.current.step;
      if (!cur || cur.id !== design.id) return;
      if (!['elements', 'style', 'aodElements', 'aodStyle', 'publish'].includes(curStep)) return;
      if (otherModeWarmRef.current.has(sig)) return;
      otherModeWarmRef.current.add(sig);
      const res = resourceDigestOf(cur);
      const rev = cur.updatedAt ?? '';
      const key = previewKeyOf({
        design: cur,
        stepId: curStep,
        stageAod: otherAod,
        previewOverride: false,
        canvasSize,
        renderScreen: editorScreen,
        previewMinutes,
        sceneValues,
        revision: rev,
        resourceDigest: res,
        dayOffset: simDayOffset,
        controlPage: currentControlPage,
      });
      if (previewFrameCache.current.has(key)) return;
      recordEditorEvent('render.request', {
        scope: otherMode,
        phase: 'first-open-preload',
        screen: editorScreen,
        revision: rev,
        layerId: null,
        canvasSize,
      });
      void (async () => {
        const built = await buildWizardPayload(cur, editorScreen, {
          excludeLayerId: undefined,
          dropBackground: false,
          aod: otherAod,
          backgroundOnly: false,
          aodWallpaperOnly: false,
          dropAodBackground: false,
          at: isoAtLocalMinutes(previewMinutes, simDayOffset),
          values: engineValues,
          controlPage: currentControlPage,
        });
        if (!built) return;
        const out = await renderDesignPreview(built.payload, {background: true, backgroundKey: 'other-mode-preload'});
        if (!out.dataUrl) return;
        const frame: PreviewFrameMeta = {
          key,
          scopeKey: wizardScopeKeyOf({designId: cur.id, mode: otherMode, size: canvasSize, page: 'stage', controlPage: currentControlPage, resourceDigest: res}),
          uri: out.dataUrl,
          revision: rev,
          screen: editorScreen,
          paintRects: Array.isArray(out.paintRects) ? out.paintRects : [],
          master: out.master ?? null,
        };
        rememberPreviewMeta(frame);
        if (!lastFrameByModeRef.current[otherMode]) lastFrameByModeRef.current[otherMode] = frame;
        previewFrameCache.current.set(key, frame);
        trimFrameCache(previewFrameCache.current, {limit: 32, maxBytes: 64 * 1024 * 1024});
        recordEditorEvent('render.ready', {
          scope: otherMode,
          phase: 'first-open-preload',
          screen: frame.screen,
          revision: frame.revision,
          paintRects: frame.paintRects.length,
          uriBytes: frame.uri.length,
        });
      })().catch(() => {
        recordEditorEvent('render.discard', {scope: otherMode, phase: 'first-open-preload', reason: 'preload-failed'});
      });
    }, 900);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [design?.id, step, previewMode, canvasSize, editorScreen]);

/* ---------------- 拖动管线（第二轮 FX-2751）：单一快照 + 单一 Bundle + 正确层级合成 ----------------
     规则：
       · 静止画面永远只用完整引擎帧；点击选中只加选框，不切换内容来源；
       · 选中后后台预热一次生成「底图 / 透明切片 / 上层」三件套，同一个不可变设计快照、
         同一分辨率（canvasSize×2）、同一时间/读数/字体/控制页/亮暗状态；
       · 每次请求有 generation + revision，旧结果不得覆盖新选择；
       · 切片空白/无效像素或未解码时绝不显示错误切片，选框也不允许脱离内容单独移动；
       · 松手只提交一次模型变化，等新完整帧真实解码上屏后原子撤掉临时合成画面。 */
  type DragBundle = {
    id: string;
    scope: 'light' | 'aod';
    key: string;
    activeKey: string;
    generation: number;
    baseUri: string;
    sliceUri: string;
    overUri: string | null;
    meta: any;
  };
  const dragGate = useRef(createGenerationGate()).current;
  const settleRef = useRef(false);
  const settleFromKeyRef = useRef('');
  const settleStartedAtRef = useRef(0);
  /* settle 期间允许保留的旧 bundle 会话键：缩放/改字后 dragBaseKey 已变，但上次已冻结的正确拖动结果
     要一直保留到新高清整帧真正解码上屏，不能被「新拖动是否可用」的判据误杀。 */
  const settleSessionKeyRef = useRef('');
  const [dragging, setDragging] = useState(false);
  const [settleDrag, setSettleDrag] = useState<{dx: number; dy: number} | null>(null);
  const [dragBundle, setDragBundle] = useState<DragBundle | null>(null);
  const dragBundleRef = useRef<DragBundle | null>(null);
  dragBundleRef.current = dragBundle;
  const dragIdRef = useRef('');
  /* FX-2757（第 1 轮）：只接受当前活动 session 的提交/结束/取消回调，迟到旧会话一律丢弃。 */
  const activeGestureRef = useRef<{sessionId: number; layerId: string; scope: string} | null>(null);
  const dragUriKeys = useRef<{base: string; sprite: string}>({base: '', sprite: ''});
  /* FX-2760（第 2 轮）：有界 LRU 缓存（条目+真实图片字节双上限），最近操作层/相邻时间层可复用。 */
  const dragBundleCache = useRef(createDragBundleCache()).current;
  /* 保留这两个 ref 名字给外围诊断/缓存复用逻辑；同一 bundle 同时挂两份，避免底图/切片不同代。 */
  const dragCache = useRef<DragBundle | null>(null);
  const dragLayerCache = useRef<DragBundle | null>(null);
  const dragPreheatRef = useRef<{id: string; key: string} | null>(null);
  const dragInflightRef = useRef<{id: string; key: string; generation: number; promise: Promise<DragBundle | null>} | null>(null);
  /* FX-2760：在途请求按「图层+设计+快照」合并；预热请求与当前选中/拖动请求可互相晋升，切换选中只取消无关预热。 */
  const dragInflightMapRef = useRef<Map<string, {
    id: string;
    key: string;
    generation: number;
    purpose: 'active' | 'prewarm';
    cancelled: boolean;
    startedAt: number;
    promise: Promise<DragBundle | null>;
  }>>(new Map());
  const dragRequestSeqRef = useRef(0);
  const dragStartedAtRef = useRef(0);
  const recentLayerIdsRef = useRef<string[]>([]);
  const dragScopeRef = useRef<'light' | 'aod'>(dragScope);
  dragScopeRef.current = dragScope;
  /* FX-2760：UI 线程画面门闸 —— 手势起手/松手/预热解码的可见性不再依赖 React setState 往返。 */
  const dragSceneVisibleSV = useSharedValue(0);
  const dragSceneReadySV = useSharedValue(0);
  const dragSelectionGateSV = useSharedValue(1);
  /* FX-2691/FX-2751：纯位移提交时只在「摘要证明除选中层 x/y 外完全等价」后把缓存挂到新键，
     且保留原切片渲染时的 origin 元数据，绝不拿已经变化的新 layer 属性补造旧切片几何。 */
  const lastMoveCommitRef = useRef<{id: string; scope: 'light' | 'aod'} | null>(null);
  const preheatDesignRevRef = useRef('');
  /* FX-2752：拖动底图/切片/上层与完整预览共用同一个高清 editorScreen（默认 2×），
     不再存在 1.5×/2× 两套尺寸或舍入差异。 */
  const dragScreen = editorScreen;
  const dragKeyFor = useCallback((id: string) => dragFrameKeyOf({
    updatedAt: design?.updatedAt ?? '',
    stageAod,
    canvasSize,
    renderScreen: editorScreen,
    layerId: id,
    resourceDigest,
    controlPage: currentControlPage,
    previewMinutes,
    dayOffset: simDayOffset,
    sceneKey: JSON.stringify(engineValues ?? null),
  }), [design?.updatedAt, stageAod, canvasSize, editorScreen, resourceDigest, currentControlPage, previewMinutes, simDayOffset, engineValues]);
  const dragBaseKey = useMemo(() => dragKeyFor(editingLayer ?? ''), [dragKeyFor, editingLayer]);
  useEffect(() => {
    interactingRef.current = Boolean(dragging || settleDrag);
  }, [dragging, settleDrag]);
  const dragBaseKeyRef = useRef(dragBaseKey);
  dragBaseKeyRef.current = dragBaseKey;
  const editingLayerRef = useRef<string | null>(editingLayer);
  editingLayerRef.current = editingLayer;
  const [dragBaseDecodedUri, setDragBaseDecodedUri] = useState<string | null>(null);
  const [dragOverDecodedUri, setDragOverDecodedUri] = useState<string | null>(null);
  const [spriteDecodedUri, setSpriteDecodedUri] = useState<string | null>(null);
  const dragBaseUri = dragBundle?.baseUri ?? null;
  const dragSpriteUri = dragBundle?.sliceUri ?? null;
  const dragOverUri = dragBundle?.overUri ?? null;

  /* FX-2760：只清掉「已经换走」的那张图的已解码记录；URI 未变（例如底层换选中层但底图 same URI）
     继续复用原 Image 节点的解码结果。A→B→A 快速切回时中间已清空，必须等新节点 onLoad 才算就绪。 */
  useEffect(() => {
    if (dragBaseDecodedUri && dragBaseDecodedUri !== dragBaseUri) setDragBaseDecodedUri(null);
  }, [dragBaseUri, dragBaseDecodedUri]);
  useEffect(() => {
    if (dragOverDecodedUri && dragOverDecodedUri !== dragOverUri) setDragOverDecodedUri(null);
  }, [dragOverUri, dragOverDecodedUri]);
  useEffect(() => {
    if (spriteDecodedUri && spriteDecodedUri !== dragSpriteUri) setSpriteDecodedUri(null);
  }, [dragSpriteUri, spriteDecodedUri]);

  const dragSnapshotLayerOf = useCallback((snapshotDesign: EditorDesign, id: string, scope: 'light' | 'aod') => {
    const scoped = scope === 'aod' ? materializeAodDesign(snapshotDesign) : snapshotDesign;
    const layers = scope === 'aod' ? (scoped.aod?.layers ?? []) : (scoped.layers ?? []);
    return (layers as Layer[]).find(item => item && item.id === id) ?? null;
  }, []);

  const snapshotKeyOf = useCallback((snapshotDesign: EditorDesign, id: string) => dragFrameKeyOf({
    updatedAt: snapshotDesign?.updatedAt ?? '',
    stageAod,
    canvasSize,
    renderScreen: editorScreen,
    layerId: id,
    resourceDigest,
    controlPage: currentControlPage,
    previewMinutes,
    dayOffset: simDayOffset,
    sceneKey: JSON.stringify(engineValues ?? null),
  }), [stageAod, canvasSize, editorScreen, resourceDigest, currentControlPage, previewMinutes, simDayOffset, engineValues]);

  const snapshotMetaInputOf = useCallback((snapshotDesign: EditorDesign, id: string) => {
    const scopedDesign = dragScope === 'aod' ? materializeAodDesign(snapshotDesign) : snapshotDesign;
    const layer = dragSnapshotLayerOf(snapshotDesign, id, dragScope);
    return {
      design: snapshotDesign,
      layer,
      layerId: id,
      scope: dragScope,
      stageAod,
      screen: dragScreen,
      key: snapshotKeyOf(snapshotDesign, id),
      resourceDigest,
      controlPage: currentControlPage,
      at: isoAtLocalMinutes(previewMinutes, simDayOffset),
      values: engineValues ?? null,
      _scopedDesign: scopedDesign,
    };
  }, [dragScope, dragSnapshotLayerOf, stageAod, dragScreen, snapshotKeyOf, resourceDigest, currentControlPage, previewMinutes, simDayOffset, engineValues]);

  const canUseBundleFor = useCallback((bundle: DragBundle | null, id: string, snapshotDesign: EditorDesign) => {
    if (!bundle || !id || !snapshotDesign) return false;
    const layer = dragSnapshotLayerOf(snapshotDesign, id, dragScope);
    if (!layer) return false;
    return canReuseDragSnapshot(bundle.meta, {
      design: snapshotDesign,
      layerId: id,
      scope: dragScope,
      stageAod,
      screen: dragScreen,
      resourceDigest,
      controlPage: currentControlPage,
      at: isoAtLocalMinutes(previewMinutes, simDayOffset),
      values: engineValues ?? undefined,
    });
  }, [dragScope, dragSnapshotLayerOf, stageAod, dragScreen, resourceDigest, controlPage, previewMinutes, simDayOffset, engineValues]);

  /* FX-2760：有界 LRU 命中（最近操作层/相邻时间层也能复用，不再只保留一个缓存项）。 */
  const findCachedDragBundle = useCallback((id: string, snapshotDesign: EditorDesign) => {
    const hit = dragBundleCache.find((bundle: DragBundle) => (
      bundle.id === id && bundle.scope === dragScope && canUseBundleFor(bundle, id, snapshotDesign)
    ));
    if (hit) {
      recordEditorMetric('drag_cache_hits', 1);
      dragCache.current = hit;
      dragLayerCache.current = hit;
      return hit;
    }
    recordEditorMetric('drag_cache_misses', 1);
    return null;
  }, [dragBundleCache, dragScope, canUseBundleFor]);

  const rememberRecentLayer = useCallback((id: string) => {
    if (!id) return;
    recentLayerIdsRef.current = [id, ...recentLayerIdsRef.current.filter(item => item !== id)].slice(0, 6);
  }, []);

  /* 只取消「与当前选中无关」的预热请求；当前选中/正在拖的请求绝不在取消手势时作废。 */
  const cancelPrewarmRequests = useCallback((keepId?: string) => {
    for (const record of dragInflightMapRef.current.values()) {
      if (record.purpose !== 'prewarm') continue;
      /* 当前选中层仍在进行的预热保留原 purpose（真起手拖动时由 startDragRender 晋升前台）；
         以前这里把它改成 active，等于让「只是点选」的后台预热变成前台任务堵住主预览。 */
      if (keepId && record.id === keepId) continue;
      record.cancelled = true;
    }
  }, []);

  /* 一次渲染请求 -> 一张 Bundle（底图 + 切片 + 上层全部同代同源）。 */
  const renderDragBundle = useCallback(async (
    id: string,
    generation: number,
    ctx: {
      design: EditorDesign;
      layer: Layer | null;
      key: string;
      scope: 'light' | 'aod';
      stageAod: boolean;
      screen: number;
      resourceDigest: string;
      controlPage: string;
      at: string;
      values: Record<string, number> | null;
    },
    extra?: {
      purpose?: 'active' | 'prewarm';
      shouldContinue?: () => boolean;
    },
  ): Promise<DragBundle | null> => {
    if (!ctx.design || !ctx.layer) return null;
    const isStillWanted = () => {
      if (extra?.shouldContinue && !extra.shouldContinue()) return false;
      const latestDesign = latest.current.design ?? design;
      if ((latestDesign?.updatedAt ?? '') !== (ctx.design.updatedAt ?? '')) {
        /* FX-2760：松手提交只改了选中层 x/y（updatedAt 变了但内容摘要等价）时，不丢弃已在途的渲染：
           结果照常生成并安全入缓存，下一次起手可直接复用；是否上屏仍由 acceptDragBundle 按设计版本/key 严格判定。 */
        if (dragDesignReuseFingerprint(latestDesign, id, ctx.scope) !== dragDesignReuseFingerprint(ctx.design, id, ctx.scope)) return false;
      }
      return true;
    };
    recordEditorMetric('drag_render_requests', 1);
    const metaBase = buildDragSnapshotMeta({
      design: ctx.design,
      layer: ctx.layer,
      layerId: id,
      scope: ctx.scope,
      stageAod: ctx.stageAod,
      screen: ctx.screen,
      key: ctx.key,
      generation,
      resourceDigest: ctx.resourceDigest,
      controlPage: ctx.controlPage,
      at: ctx.at,
      values: ctx.values ?? undefined,
    });
    /* 完整快照只构一次：同一份 payload（全部素材/字体/官方字模/控制页/读数）派生三个变体。 */
    const built = await buildWizardPayload(ctx.design, ctx.screen, {
      aod: ctx.stageAod,
      at: ctx.at,
      values: ctx.values ?? undefined,
      controlPage: ctx.controlPage,
      dropBackground: false,
    });
    if (!built || !isStillWanted()) return null;
    const fullDesign = built.payload.design as Record<string, any>;
    const parts = dragLayerDesignParts(fullDesign, id);
    if (!parts) return null;
    const basePayload = {...built.payload, design: parts.under as Record<string, unknown>};
    const slicePayload = {
      ...built.payload,
      design: parts.slice as Record<string, unknown>,
      passthrough: undefined,
      collectAlpha: true,
    };
    /* FX-2760：底图与切片并行发起，返回顺序谁先谁后都按同一次快照合并；
       引擎侧仍按单槽串行执行，但结果组合不再假设固定到达顺序。 */
    /* 2026-12-26：预热三件套（底图/切片/上层）一律走后台低优先级道；
       只有用户真的开始拖动（purpose=active）才用前台，避免每次改样式后预热抢在主预览前面。 */
    const dragRenderOpts = extra?.purpose === 'prewarm'
      ? {background: true as const, backgroundKey: `drag:${id}`}
      : undefined;
    const baseTask = renderDesignPreview(basePayload, dragRenderOpts).then(out => {
      recordEditorMetric('drag_render_calls', 1);
      return out;
    });
    const sliceTask = renderDesignPreview(slicePayload, dragRenderOpts).then(out => {
      recordEditorMetric('drag_render_calls', 1);
      return out;
    });
    const [baseOut, sliceOut] = await Promise.all([baseTask, sliceTask]);
    if (!isStillWanted()) return null;
    if (!baseOut?.dataUrl) return null;
    /* 不用 Image onLoad 代替内容校验：必须引擎真实报告有 painter 出图 + PNG 存在非透明像素。 */
    if (!isValidDragSlice(sliceOut)) {
      mark(`wiz:warn:drag-slice-invalid:${id}`);
      return null;
    }
    let overUri: string | null = null;
    if (parts.over) {
      const overPayload = {
        ...built.payload,
        design: parts.over as Record<string, unknown>,
        passthrough: undefined,
      };
      const overOut = await renderDesignPreview(overPayload, dragRenderOpts);
      recordEditorMetric('drag_render_calls', 1);
      if (!isStillWanted()) return null;
      overUri = overOut.dataUrl || null;
    }
    const meta = withDragSliceEvidence(metaBase, sliceOut, ctx.screen);
    if (extra?.purpose === 'prewarm') recordEditorMetric('drag_preheat_rendered', 1);
    return {
      id,
      scope: ctx.scope,
      key: ctx.key,
      activeKey: ctx.key,
      generation,
      baseUri: baseOut.dataUrl,
      sliceUri: sliceOut.dataUrl,
      overUri,
      meta,
    };
  }, [latest, design, mark]);

  const acceptDragBundle = useCallback((id: string, key: string, generation: number, bundle: DragBundle | null) => {
    if (!bundle) return null;
    /* 旧结果（旧设计版本/旧图层/旧范围）晚到时只允许安全入缓存，绝不覆盖当前手势画面。 */
    const latestDesign = latest.current.design ?? design;
    if ((latestDesign?.updatedAt ?? '') !== (bundle.meta?.designVersion ?? '')) {
      recordEditorMetric('drag_stale_dropped', 1);
      return null;
    }
    if (!(dragIdRef.current === id || editingLayerRef.current === id)) {
      recordEditorMetric('drag_stale_dropped', 1);
      return null;
    }
    if (bundle.scope !== dragScopeRef.current) {
      recordEditorMetric('drag_stale_dropped', 1);
      return null;
    }
    /* 时间分钟/日期/读数/阶段切换后，上一代同设计版本的预热结果也不得重新上屏（按当前实时帧键校验）。 */
    if (latestDesign && snapshotKeyOf(latestDesign, id) !== key) {
      recordEditorMetric('drag_stale_dropped', 1);
      return null;
    }
    dragCache.current = bundle;
    dragLayerCache.current = bundle;
    dragUriKeys.current = {base: key, sprite: key};
    if (
      dragBundleRef.current?.id === bundle.id &&
      dragBundleRef.current?.baseUri === bundle.baseUri &&
      dragBundleRef.current?.sliceUri === bundle.sliceUri &&
      dragBundleRef.current?.overUri === bundle.overUri &&
      dragBundleRef.current?.key === bundle.key
    ) {
      return bundle;
    }
    setDragBundle(bundle);
    if (dragStartedAtRef.current > 0) {
      recordEditorWait('drag_wait', Date.now() - dragStartedAtRef.current);
    }
    return bundle;
  }, [latest, design, snapshotKeyOf]);

  /* 同一图层+快照只跑一个请求：相同在途请求直接合并；缓存命中直接复用；
     预热请求与当前选中请求可以互相晋升；旧请求结果晚到只安全入缓存，不覆盖当前画面。 */
  const startDragRender = useCallback((id: string, snapshotDesignArg?: EditorDesign, options?: {purpose?: 'active' | 'prewarm'}) => {
    const snapshotDesign = snapshotDesignArg ?? latest.current.design ?? design;
    if (!snapshotDesign) return null;
    const purpose = options?.purpose === 'prewarm' ? 'prewarm' : 'active';
    const layer = dragSnapshotLayerOf(snapshotDesign, id, dragScope);
    if (!layer) return null;
    const key = snapshotKeyOf(snapshotDesign, id);
    const requestKey = `${id}|${dragScope}|${String(snapshotDesign.id ?? '')}|${key}`;
    const inflightMap = dragInflightMapRef.current;
    const existing = inflightMap.get(requestKey);
    if (existing && !existing.cancelled) {
      recordEditorMetric('drag_render_dedupe', 1);
      if (purpose === 'active') {
        /* 2026-12-26：预热还在排队（尚未开始）时用户已起手拖动 ⇒ 把这批后台渲染提升为前台，拖动切片不被主预览挤掉。 */
        if (existing.purpose === 'prewarm') promoteEngineBackground(`drag:${id}`);
        existing.purpose = 'active';
        if (!existing.generation || !dragGate.isCurrent(existing.generation, key)) {
          existing.generation = dragGate.begin(key);
        }
        cancelPrewarmRequests(id);
      }
      dragPreheatRef.current = {id, key};
      return existing.promise;
    }
    const cached = findCachedDragBundle(id, snapshotDesign);
    if (cached && cached.id === id && cached.scope === dragScope) {
      if (purpose !== 'active') return Promise.resolve(cached);
      const generation = dragGate.begin(key);
      cancelPrewarmRequests(id);
      dragInflightRef.current = null;
      dragPreheatRef.current = null;
      const next = reboundDragBundle(cached, key, snapshotDesign.updatedAt, generation);
      dragCache.current = next;
      dragLayerCache.current = next;
      dragUriKeys.current = {base: key, sprite: key};
      if (
        dragBundleRef.current?.id !== id ||
        dragBundleRef.current?.key !== key ||
        dragBundleRef.current?.baseUri !== next.baseUri ||
        dragBundleRef.current?.sliceUri !== next.sliceUri ||
        dragBundleRef.current?.overUri !== next.overUri
      ) {
        setDragBundle(next);
      }
      return Promise.resolve(next);
    }
    const generation = purpose === 'active' ? dragGate.begin(key) : 0;
    if (purpose === 'active') cancelPrewarmRequests(id);
    if (purpose === 'prewarm') recordEditorMetric('drag_preheat_scheduled', 1);
    dragPreheatRef.current = {id, key};
    const ctx = {
      design: snapshotDesign,
      layer,
      key,
      scope: dragScope,
      stageAod,
      screen: dragScreen,
      resourceDigest,
      controlPage: currentControlPage,
      at: isoAtLocalMinutes(previewMinutes, simDayOffset),
      values: engineValues ?? null,
    };
    const record = {
      id,
      key,
      generation,
      purpose: purpose as 'active' | 'prewarm',
      cancelled: false,
      startedAt: Date.now(),
      promise: Promise.resolve(null) as Promise<DragBundle | null>,
    };
    const shouldContinue = () => {
      if (record.cancelled) return false;
      if (record.purpose === 'active') {
        if (record.generation && !dragGate.isCurrent(record.generation, key)) return false;
        if (!(dragIdRef.current === id || editingLayerRef.current === id)) return false;
      }
      return true;
    };
    const promise = renderDragBundle(id, generation, ctx, {purpose, shouldContinue})
      .then(bundle => {
        if (!bundle) return null;
        /* 无论结果是否还能显示，都先按真实内容身份安全入有界缓存；旧结果晚到绝不覆盖当前手势。 */
        dragBundleCache.put(bundle);
        return acceptDragBundle(id, key, record.generation, bundle);
      })
      .catch(error => {
        mark(`wiz:warn:drag-render-fail:${String((error as Error)?.message ?? error).slice(0, 80)}`);
        return null;
      })
      .finally(() => {
        if (inflightMap.get(requestKey) === record) inflightMap.delete(requestKey);
        if (dragInflightRef.current?.promise === promise) dragInflightRef.current = null;
        if (dragPreheatRef.current?.id === id && dragPreheatRef.current?.key === key) dragPreheatRef.current = null;
      });
    record.promise = promise;
    inflightMap.set(requestKey, record);
    dragInflightRef.current = {id, key, generation, promise};
    return promise;
  }, [latest, design, dragSnapshotLayerOf, snapshotKeyOf, dragGate, dragScope, stageAod, dragScreen, resourceDigest, currentControlPage, previewMinutes, simDayOffset, engineValues, renderDragBundle, acceptDragBundle, mark, findCachedDragBundle, dragBundleCache, cancelPrewarmRequests]);

  /* 画布提交：先判纯位移；无实际变化时立即退出 settle，避免 settleDrag 卡死。 */
  const handleCanvasChange = useCallback((id: string, patch: Partial<Pick<Layer, 'x' | 'y' | 'scale' | 'rotation' | 'w' | 'h' | 'fontSize'>>, meta?: GestureMeta) => {
    traceFunction('WizardScreen.handleCanvasChange', {id, ...patch, sessionId: meta?.sessionId, scope: meta?.scope, kind: meta?.kind});
    const activeGesture = activeGestureRef.current;
    if (meta?.sessionId) {
      if (meta.scope !== dragScope) return;
      if (meta.layerId !== id) return;
      if (activeGesture && activeGesture.sessionId && activeGesture.sessionId !== meta.sessionId) return;
      activeGestureRef.current = null;
    }
    const cur = latest.current.design ?? design;
    let pureMove = false;
    let changed = true;
    if (cur && id) {
      const curForScope = dragScope === 'aod' ? materializeAodDesign(cur) : cur;
      const scopeLayers = dragScope === 'aod' ? curForScope.aod.layers : curForScope.layers;
      const layer = (scopeLayers || []).find(item => item && item.id === id);
      if (layer) {
        pureMove = isPureMovePatch(layer, patch);
        const keys = Object.keys(patch) as Array<keyof typeof patch>;
        changed = keys.some(key => {
          const next = Number(patch[key]);
          const prev = Number((layer as any)[key]);
          if (!Number.isFinite(next)) return false;
          return !Number.isFinite(prev) || Math.abs(prev - next) > 1e-6;
        });
      }
    }
    if (!changed) {
      /* 同坐标/同尺寸提交：不写设计稿、不让 settle 等一张永远不会出现的新整帧。 */
      lastMoveCommitRef.current = null;
      settleRef.current = false;
      settleFromKeyRef.current = '';
      settleSessionKeyRef.current = '';
      setSettleDrag(null);
      setDragging(false);
      const currentDesign = latest.current.design ?? design;
      const cached = editingLayer && currentDesign ? findCachedDragBundle(editingLayer, currentDesign) : null;
      if (editingLayer && currentDesign && cached && canUseBundleFor(cached, editingLayer, currentDesign)) {
        const next = reboundDragBundle(cached, dragBaseKeyRef.current, currentDesign.updatedAt);
        dragCache.current = next;
        dragLayerCache.current = next;
        dragUriKeys.current = {base: next.key, sprite: next.key};
        setDragBundle(next);
      } else if (!dragging) {
        dragCache.current = null;
        dragLayerCache.current = null;
        dragUriKeys.current = {base: '', sprite: ''};
        setDragBundle(null);
      }
      return;
    }
    lastMoveCommitRef.current = pureMove ? {id, scope: dragScope} : null;
    recordEditorMetric('drag_commit', 1);
    patchLayer(id, patch, dragScope, true);
  }, [design, dragScope, patchLayer, editingLayer, canUseBundleFor, dragging, findCachedDragBundle]);

  /* FX-2716：画布点选回调保持稳定 identity，拖动中切片就绪重渲时不重建手势对象。
     FX-2752：点选当前图层立刻启动后台预热（不等待延时器），起手即可原子切到拖动画面。 */
  const goAodStyleRef = useRef<(id: string) => void>(() => {});
  goAodStyleRef.current = goAodStyleWithSelection;
  const startDragRenderRef = useRef(startDragRender);
  startDragRenderRef.current = startDragRender;
  const handleCanvasSelect = useCallback((id: string | null) => {
    traceFunction('WizardScreen.handleCanvasSelect', {id});
    editingLayerRef.current = id;
    /* FX-2818（点击元素 5~6 秒才反应）：点选本身只做选中——不再在点击回调里同步发起
       拖动三件套渲染（buildDragSnapshotMeta 的整份设计摘要 + buildWizardPayload + 2~3 张整帧
       前台任务会把 JS 线程和引擎队列一起堵住，选中框和样式面板要等它们跑完才刷新）。
       后台预热统一交给下面「选中后预热」effect：它在 React 提交选中态之后以 purpose='prewarm'
       低优先级启动；真正按下拖动时 startDrag 会立刻晋升为前台 active。 */
    if (id) {
      /* FX-2760 合同保留：同一层同一快照的预热还在途时再次点选仍记一次合并（不重复发起渲染）。 */
      const inflightDrag = dragInflightRef.current;
      const currentDesign = latest.current.design;
      if (inflightDrag && inflightDrag.id === id && currentDesign
        && inflightDrag.key.startsWith(`${String(currentDesign.updatedAt ?? '')}|`)) {
        recordEditorMetric('drag_render_dedupe', 1);
      }
      rememberRecentLayer(id);
      cancelPrewarmRequests(id);
      /* FX-2818：把后台预热放到 setTimeout 0 —— React 提交完选中态、样式面板刷完这一帧之后
         才做整份设计摘要/载荷构建与低优先级 prewarm 渲染；点击本身不再被它堵住。
         真正起手拖动时 startDrag 会把在途 prewarm 晋升为前台 active。 */
      setTimeout(() => {
        if (editingLayerRef.current !== id) return;
        const snapshotDesign = latest.current.design;
        if (!snapshotDesign) return;
        const current = dragInflightRef.current;
        if (current && current.id === id
          && current.key.startsWith(`${String(snapshotDesign.updatedAt ?? '')}|`)) {
          recordEditorMetric('drag_render_dedupe', 1);
          return;
        }
        void startDragRenderRef.current(id, snapshotDesign, {purpose: 'prewarm'});
      }, 0);
    } else {
      cancelPrewarmRequests();
    }
    if (dragScope === 'aod') aodHiddenPickRef.current = id && latest.current.design && effectiveAodLayers(latest.current.design).some(l => l.id === id && l.visible === false) ? String(id) : '';
    if (dragScope === 'aod') aodUserDeselectedRef.current = !id;
    if (dragScope === 'aod') setSelectedAod(id);
    else setSelectedLight(id);
    /* FX-2695：第 5/6 步（息屏壁纸 / 息屏元素）点任意画布元素直接进入第 7 步样式。
       2026-12-19：第 3 步点/拖元素只选中，不自动跳去第 4 步（拖动中途换步会让框和元素脱节）。 */
    if (dragScope === 'aod' && id && (step === 'aodElements' || step === 'aodBackground')) {
      goAodStyleRef.current(id);
    }
  }, [dragScope, step, rememberRecentLayer, cancelPrewarmRequests]);

  /* 纯位移提交后：只有摘要证明除选中层 x/y 外完全等价，才把同一 bundle 改挂新键；
     原 origin/几何元数据继续保留为渲染时快照，绝不按当前 layer 反推。 */
  useEffect(() => {
    /* FX-2804：松手后的 settle 期间设计稿已经换成新坐标，但冻结的拖动 bundle 必须
       留到新高清整帧真正上屏；这里若因纯位移摘要/缓存未命中就 setDragBundle(null)，
       临时底图+切片会瞬间消失、旧整帧露出来，看起来就是元素「回一下」。
       手势进行中或 settle 中一律不碰 dragBundle，等 settle 结束再由下面的逻辑改挂新键。 */
    if (dragging || settleRef.current || settleDrag) return;
    const move = lastMoveCommitRef.current;
    if (!move) return;
    lastMoveCommitRef.current = null;
    if (!editingLayer || move.id !== editingLayer || move.scope !== dragScope) return;
    const currentDesign = latest.current.design ?? design;
    if (!currentDesign) return;
    const cached = findCachedDragBundle(editingLayer, currentDesign);
    if (!cached || cached.id !== editingLayer || cached.scope !== dragScope) {
      dragCache.current = null;
      dragLayerCache.current = null;
      dragUriKeys.current = {base: '', sprite: ''};
      setDragBundle(null);
      return;
    }
    if (!canUseBundleFor(cached, editingLayer, currentDesign)) {
      dragCache.current = null;
      dragLayerCache.current = null;
      dragUriKeys.current = {base: '', sprite: ''};
      setDragBundle(null);
      return;
    }
    const next = reboundDragBundle(cached, dragBaseKey, currentDesign.updatedAt);
    dragCache.current = next;
    dragLayerCache.current = next;
    dragUriKeys.current = {base: dragBaseKey, sprite: dragBaseKey};
    setDragBundle(next);
  }, [dragBaseKey, editingLayer, dragScope, design, canUseBundleFor, findCachedDragBundle, dragging, settleDrag]);

  /* 选中后后台预热三件套；静止画面始终保留完整引擎整帧，未被选中拖动前绝不切换来源。 */
  useEffect(() => {
    const rev = design?.updatedAt ?? '';
    /* FX-2804：换选中层立即预热（0ms，快速按住能命中缓存）；改样式/拖完落定等
       设计版本变化时仍延后 600ms，让主预览先跑 —— 元素多时一起抢引擎会更卡。
       FX-2818：首次选中（之前还没有记录过任何设计版本）也是 0ms；以前空 ref !== rev
       会被误判成「刚改过样式」等 600ms，第一次点元素几乎吃不到预热。 */
    const prevRev = preheatDesignRevRef.current;
    const designChanged = Boolean(prevRev) && prevRev !== rev;
    preheatDesignRevRef.current = rev;
    if (!editingLayer || dragging || settleDrag || !design) return;
    const id = editingLayer;
    const snapshotDesign = design;
    const timer = setTimeout(() => {
      const currentDesign = latest.current.design ?? snapshotDesign;
      if ((currentDesign?.updatedAt ?? '') !== (snapshotDesign.updatedAt ?? '')) return;
      const cached = findCachedDragBundle(id, snapshotDesign);
      const key = snapshotKeyOf(snapshotDesign, id);
      if (cached && cached.id === id && cached.scope === dragScope && canUseBundleFor(cached, id, snapshotDesign)) {
        const next = reboundDragBundle(cached, key, snapshotDesign.updatedAt);
        dragCache.current = next;
        dragLayerCache.current = next;
        dragUriKeys.current = {base: key, sprite: key};
        if (dragBundleRef.current?.baseUri !== next.baseUri || dragBundleRef.current?.sliceUri !== next.sliceUri || dragBundleRef.current?.activeKey !== key || dragBundleRef.current?.id !== id) {
          setDragBundle(next);
        }
        return;
      }
      if (dragInflightRef.current?.id === id && dragInflightRef.current.key === key) return;
      /* 选中后预热的默认用途改为 prewarm（后台道）：真正起手拖动时 startDrag 会把它晋升为前台 active。 */
      void startDragRender(id, snapshotDesign, {purpose: 'prewarm'});
    }, designChanged ? 600 : 0);
    return () => clearTimeout(timer);
  }, [editingLayer, dragging, settleDrag, dragBaseKey, design, dragScope, snapshotKeyOf, canUseBundleFor, startDragRender, findCachedDragBundle]);

  /* FX-2760：当前选中层预热完成后，空闲时再顺序预热「最近操作层 + 相邻时间元素」，切换回来直接命中；
     只在没有手势/没有 settle 时启动，且不在单个候选上阻塞编辑（后台请求可被下次选中立即晋升/取消无关预热）。 */
  useEffect(() => {
    if (!design || !editingLayer || dragging || settleDrag) return;
    const scopedLayers: Layer[] = dragScope === 'aod'
      ? (materializeAodDesign(design).aod?.layers ?? [])
      : (design.layers ?? []);
    const candidates = preheatCandidatesOf({
      layers: scopedLayers,
      selectedId: editingLayer,
      recentIds: recentLayerIdsRef.current,
      /* FX-2804：不再空闲预热其它层。元素多时每层 3 张整帧渲染会把引擎/JS 线程占满，
         真正拖动反而排队卡顿；只预热当前选中层即可。 */
      max: 0,
    }).filter(id => id !== editingLayer);
    if (!candidates.length) return;
    let alive = true;
    const timer = setTimeout(() => {
      void (async () => {
        for (const candidateId of candidates) {
          if (!alive || dragIdRef.current || editingLayerRef.current !== editingLayer) return;
          const currentDesign = latest.current.design ?? design;
          if (!currentDesign) return;
          if (findCachedDragBundle(candidateId, currentDesign)) continue;
          await startDragRenderRef.current(candidateId, currentDesign, {purpose: 'prewarm'});
        }
      })();
    }, 1600);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [editingLayer, dragging, settleDrag, dragScope, design, findCachedDragBundle]);

  const startDrag = useCallback((id: string, meta?: GestureMeta) => {
    traceFunction('WizardScreen.startDrag', {id, sessionId: meta?.sessionId, scope: meta?.scope, kind: meta?.kind});
    activeGestureRef.current = meta?.sessionId ? {sessionId: meta.sessionId, layerId: id, scope: meta.scope} : null;
    setDragging(true);
    settleRef.current = false;
    settleSessionKeyRef.current = '';
    setSettleDrag(null);
    dragIdRef.current = id;
    dragStartedAtRef.current = Date.now();
    rememberRecentLayer(id);
    cancelPrewarmRequests(id);
    recordEditorMetric('drag_start', 1);
    /* 拖动起点可能刚按下未选中元素（onSelect/onDragStart 同帧）：键必须按正在拖的 id 与当前不可变设计算。 */
    const snapshotDesign = latest.current.design ?? design;
    if (!snapshotDesign) return;
    const keyAtStart = snapshotKeyOf(snapshotDesign, id);
    const cached = findCachedDragBundle(id, snapshotDesign);
    if (cached && cached.id === id && cached.scope === dragScope && canUseBundleFor(cached, id, snapshotDesign)) {
      const generation = dragGate.begin(keyAtStart);
      const next = reboundDragBundle(cached, keyAtStart, snapshotDesign.updatedAt, generation);
      dragCache.current = next;
      dragLayerCache.current = next;
      dragUriKeys.current = {base: keyAtStart, sprite: keyAtStart};
      setDragBundle(next);
      return;
    }
    /* 缓存不可证明等价：保留同层上一份 bundle（不要先 setDragBundle(null) 闪掉原来那帧），
       手势继续累计完整位移并照常提交；新 bundle 就绪后原子接管。 */
    if (!(dragBundleRef.current && dragBundleRef.current.id === id && dragBundleRef.current.scope === dragScope)) {
      dragCache.current = null;
      dragLayerCache.current = null;
      dragUriKeys.current = {base: '', sprite: ''};
      setDragBundle(null);
    }
    void startDragRender(id, snapshotDesign);
  }, [design, snapshotKeyOf, dragScope, canUseBundleFor, startDragRender, findCachedDragBundle, dragGate, rememberRecentLayer, cancelPrewarmRequests]);

  const cancelDrag = useCallback((meta?: GestureMeta & {reason?: string}) => {
    traceFunction('WizardScreen.cancelDrag', {sessionId: meta?.sessionId, layerId: meta?.layerId, scope: meta?.scope, reason: meta?.reason});
    const activeGesture = activeGestureRef.current;
    if (meta?.sessionId) {
      if (meta.scope && meta.scope !== dragScope) return;
      if (meta.layerId && editingLayerRef.current && meta.layerId !== editingLayerRef.current) return;
      if (activeGesture && activeGesture.sessionId && activeGesture.sessionId !== meta.sessionId) return;
      activeGestureRef.current = null;
    }
    recordEditorMetric('drag_cancel', 1);
    /* FX-2760：取消手势只退出本次手势状态，绝不作废正在跑的预热/渲染请求（否则连续快速操作反复冷启动）。
       当前选中层的请求继续完成并安全入缓存/回到静默预热状态。 */
    dragStartedAtRef.current = 0;
    dragIdRef.current = '';
    settleRef.current = false;
    settleFromKeyRef.current = '';
    settleSessionKeyRef.current = '';
    setDragging(false);
    setSettleDrag(null);
    const id = editingLayerRef.current;
    const snapshotDesign = latest.current.design ?? design;
    const key = id && snapshotDesign ? snapshotKeyOf(snapshotDesign, id) : '';
    const cached = id && snapshotDesign ? findCachedDragBundle(id, snapshotDesign) : null;
    if (id && snapshotDesign && key && cached && cached.id === id && cached.scope === dragScope && canUseBundleFor(cached, id, snapshotDesign)) {
      const next = reboundDragBundle(cached, key, snapshotDesign.updatedAt);
      dragCache.current = next;
      dragLayerCache.current = next;
      dragUriKeys.current = {base: key, sprite: key};
      setDragBundle(next);
    } else {
      dragCache.current = null;
      dragLayerCache.current = null;
      dragUriKeys.current = {base: '', sprite: ''};
      setDragBundle(null);
    }
  }, [design, snapshotKeyOf, dragScope, canUseBundleFor, findCachedDragBundle]);

  const endDrag = useCallback((dx: number, dy: number, meta?: GestureMeta) => {
    traceFunction('WizardScreen.endDrag', {dx, dy, sessionId: meta?.sessionId, layerId: meta?.layerId, scope: meta?.scope, kind: meta?.kind});
    if (meta?.sessionId) {
      if (meta.scope !== dragScope) return;
      const activeGesture = activeGestureRef.current;
      if (activeGesture && activeGesture.sessionId && activeGesture.sessionId !== meta.sessionId) return;
      if (activeGesture && activeGesture.layerId && activeGesture.layerId !== meta.layerId) return;
    }
    settleFromKeyRef.current = dragBaseKeyRef.current;
    settleSessionKeyRef.current = dragBundleRef.current?.key || dragBaseKeyRef.current;
    settleStartedAtRef.current = Date.now();
    settleRef.current = true;
    dragIdRef.current = '';
    dragStartedAtRef.current = 0;
    setSettleDrag({dx, dy});
    setDragging(false);
    /* 底图/切片/上层先留着：等真实新高清整帧解码上屏后再原子撤销，松手瞬间不回跳旧位置。 */
  }, []);

  /* 拖动期唯一可视化来源：Bundle；缺底图/切片/上层解码时 dragVisualReady=false，
     EditorCanvas 会冻结手势画面（选框也不单独跑），静止仍是完整整帧。 */
  const dragActive = Boolean((dragging || settleDrag) && editingLayer);
  const slicePlanActive = Boolean(editingLayer && (dragging || settleDrag));
  const dragPlan = resolveDragPlan({
    active: slicePlanActive,
    currentFrameUri: previewUri ?? fallbackPreviewUri,
    currentKey: dragging || !settleDrag ? dragBaseKey : (dragBundle?.key || dragBaseKey),
    baseKey: dragBundle?.key ?? '',
    baseUri: dragBundle?.baseUri ?? null,
    spriteKey: dragBundle?.key ?? '',
    spriteUri: dragBundle?.sliceUri ?? null,
  });
  /* FX-2752：分离两个判据，避免缩放/改字号后新 dragBaseKey 立刻把刚结束手势的冻结画面打死：
     A. dragBundleReady：当前设计是否可以立即开始下一次拖动（新 key + 同源 + 已解码）；
     B. dragBundleSessionReady：当前正在显示/冻结的 bundle 是否继续有效 —— settle 允许旧会话 key，
        一直保留到新高清完整帧真正 onLoad 上屏。 */
  const bundleIdentityOk = Boolean(
    dragBundle &&
    editingLayer &&
    dragBundle.id === editingLayer &&
    dragBundle.scope === dragScope &&
    Number(dragBundle.meta?.screen) === Number(dragScreen),
  );
  const bundleFrozenForSettle = Boolean(
    settleDrag &&
    bundleIdentityOk &&
    (dragBundle?.key === settleSessionKeyRef.current || dragBundle?.key === dragBaseKey),
  );
  const bundleMatchesCurrent = Boolean(bundleIdentityOk && dragBundle?.key === dragBaseKey);
  const bundleSessionMatches = Boolean(settleDrag ? bundleFrozenForSettle : bundleMatchesCurrent);
  const dragBundleSessionReady = Boolean(
    bundleSessionMatches &&
    dragBaseDecodedUri === dragBundle?.baseUri &&
    spriteDecodedUri === dragBundle?.sliceUri &&
    (!dragBundle?.overUri || dragOverDecodedUri === dragBundle.overUri) &&
    Number(dragBundle?.meta?.alphaPixels) > 0,
  );
  const dragBundleReady = Boolean(bundleMatchesCurrent && dragBundleSessionReady);
  const dragVisualReady = Boolean(
    slicePlanActive &&
    dragBundleSessionReady &&
    dragPlan.surface === 'engine-drag-base' &&
    dragPlan.uri &&
    dragPlan.sprite &&
    dragPlan.uri === dragBundle?.baseUri &&
    dragPlan.sprite === dragBundle?.sliceUri,
  );
  /* FX-2760：画面门闸与手势解耦 —— 当前选中层 bundle 解码完成即把 ready 写入 SharedValue（即使静止也保持隐藏预解码），
     手势 UI 线程起手即可切过去；拖动/落定期间未就绪则切片与选框一起隐藏，绝不只剩选框移动。 */
  const dragSceneReadyNow = Boolean(bundleMatchesCurrent && dragBundleSessionReady);
  const dragSceneVisibleStyle = useAnimatedStyle(() => ({
    opacity: dragSceneVisibleSV.value,
  }));
  useEffect(() => {
    dragSceneReadySV.value = dragSceneReadyNow ? 1 : 0;
    dragSelectionGateSV.value = 1;
    if (!dragActive) {
      dragSceneVisibleSV.value = 0;
    } else if (dragVisualReady) {
      dragSceneVisibleSV.value = 1;
    } else {
      dragSceneVisibleSV.value = 0;
    }
  }, [dragSceneReadyNow, dragActive, dragVisualReady, dragSceneReadySV, dragSceneVisibleSV, dragSelectionGateSV]);
  const canvasRenderUri = dragActive ? dragPlan.uri : (previewUri ?? fallbackPreviewUri ?? initialCoverUri);
  const canvasFrameWaiting = dragActive ? dragPlan.waiting : previewDrawPlan.waiting;
  /* 切片只在拖动/松手 settle 期间作为可见覆盖层；静止时仅隐藏挂载预解码（透明 opacity=0），
     完整预览像素完全不变。 */
  const canvasSpriteUri = dragBundle?.sliceUri ?? null;
  const canvasSpriteMeta = dragBundle ? {
    uri: dragBundle.sliceUri,
    layerId: dragBundle.id,
    x: Number(dragBundle.meta?.origin?.x ?? 0.5),
    y: Number(dragBundle.meta?.origin?.y ?? 0.5),
    w: Number(dragBundle.meta?.origin?.w ?? 0.3),
    h: Number(dragBundle.meta?.origin?.h ?? 0.12),
    scale: Number(dragBundle.meta?.origin?.scale ?? 1),
    rotation: Number(dragBundle.meta?.origin?.rotation ?? 0),
    fontSize: Number(dragBundle.meta?.origin?.fontSize ?? 0),
    screen: Number(dragBundle.meta?.origin?.screen ?? dragScreen),
    paintBounds: dragBundle.meta?.paintBounds ?? null,
  } : undefined;
  const previewFramePainted = Boolean(
    previewResult &&
    previewResult.key === previewKey &&
    previewResult.revision === previewRevision &&
    Number(previewResult.screen) === Number(editorScreen) &&
    paintedPreview &&
    paintedPreview.key === previewKey &&
    paintedPreview.uri === previewResult.uri,
  );
  /* FX-2752：整张设计稿每个图层基于「当前真正上屏的完整高清帧」的可见边界，
     选框/对齐目标全部读它。被选中层若已有同源拖动切片的真实 alphaBounds，
     静止选框也改用该 alpha 边界（按纯位移差映射到当前层位置），
     与拖动起手后的切片几何完全一致，避免选框在起手/预热点完成瞬间跳变。 */
  const layerVisualBounds = useMemo<Record<string, {x: number; y: number; w: number; h: number}> | null>(() => {
    if (!design) return null;
    const scopedLayers: Layer[] = dragScope === 'aod'
      ? (materializeAodDesign(design).aod?.layers ?? [])
      : (design.layers ?? []);
    const rects = displayedFrameMeta?.paintRects ?? [];
    /* FX-2761：即使当前帧暂时没有 paintRects（刚打开/兜底封面），固定布局盒仍按设计盒给出稳定边界；
       非固定盒（文字/数字/图标）缺真实绘制边界会由 visibleBoundsMapOfLayers 省略 → 选框/热区保守隐藏。 */
    const base = visibleBoundsMapOfLayers(
      scopedLayers,
      rects,
      Number(displayedFrameMeta?.master?.width) > 0 ? Number(displayedFrameMeta?.master?.width) : 800,
    ) as Record<string, {x: number; y: number; w: number; h: number}>;
    /* FX-2755：唯一几何来源 = 当前真正上屏帧的 paintRects。
       不再让拖动切片边界在点击/预热完成/起手瞬间覆盖它（那会让同一选框来回变尺寸/回退）。 */
    return Object.keys(base).length ? base : null;
  }, [design, dragScope, displayedFrameMeta]);

  /* 松手后等「修改后设计的真实高清整帧解码上屏」再原子撤临时合成；纯位移且快照摘要等价时保留 bundle。 */
  useEffect(() => {
    if (dragging || !settleDrag) return;
    if (!previewFramePainted) return;
    if (!settleFromKeyRef.current || dragBaseKey === settleFromKeyRef.current) return;
    const currentDesign = latest.current.design ?? design;
    const cached = editingLayer && currentDesign ? findCachedDragBundle(editingLayer, currentDesign) : null;
    const reusableMove = Boolean(
      editingLayer && currentDesign && cached
      && cached.id === editingLayer && cached.scope === dragScope
      && canUseBundleFor(cached, editingLayer, currentDesign),
    );
    if (settleStartedAtRef.current > 0) {
      recordEditorWait('drag_settle', Date.now() - settleStartedAtRef.current);
      settleStartedAtRef.current = 0;
    }
    settleRef.current = false;
    settleFromKeyRef.current = '';
    settleSessionKeyRef.current = '';
    dragIdRef.current = '';
    setSettleDrag(null);
    if (reusableMove && cached) {
      const next = reboundDragBundle(cached, dragBaseKey, currentDesign?.updatedAt);
      dragCache.current = next;
      dragLayerCache.current = next;
      dragUriKeys.current = {base: dragBaseKey, sprite: dragBaseKey};
      setDragBundle(next);
    } else {
      dragCache.current = null;
      dragLayerCache.current = null;
      dragUriKeys.current = {base: '', sprite: ''};
      setDragBundle(null);
    }
  }, [dragging, settleDrag, previewFramePainted, previewResult, previewKey, previewRevision, editorScreen, dragBaseKey, paintedPreview, editingLayer, dragScope, design, canUseBundleFor, findCachedDragBundle]);

  /* FX-2761：新整帧超时（渲染失败/解码卡住/后台取消）也必须解除 settle 冻结，禁止画面永久停在临时切片；
     解除后画布仍显示实际可用的稳定整帧/兜底帧，下一张高清帧到达会照常无缝替换。 */
  useEffect(() => {
    if (dragging || !settleDrag || previewFramePainted) return;
    const started = settleStartedAtRef.current || Date.now();
    const delay = Math.max(0, 2500 - (Date.now() - started));
    const timer = setTimeout(() => {
      if (!settleRef.current || dragging || previewFramePainted) return;
      if (settleStartedAtRef.current > 0) {
        recordEditorWait('drag_settle_timeout', Date.now() - settleStartedAtRef.current);
        settleStartedAtRef.current = 0;
      }
      settleRef.current = false;
      settleFromKeyRef.current = '';
      settleSessionKeyRef.current = '';
      dragIdRef.current = '';
      setSettleDrag(null);
      dragCache.current = null;
      dragLayerCache.current = null;
      dragUriKeys.current = {base: '', sprite: ''};
      setDragBundle(null);
    }, delay);
    return () => clearTimeout(timer);
  }, [dragging, settleDrag, previewFramePainted, dragBaseKey, editingLayer, dragScope, design]);

  /* FX-2658：控件槽多页时后台顺序预取其它页整帧（只入缓存，不切当前画面），
     点右下角「下一页」直接命中缓存，不再出现加载转圈。 */
  useEffect(() => {
    if (!design) return;
    if (previewOverride) return;
    if (!['elements', 'style', 'aodElements', 'aodStyle', 'publish'].includes(step)) return;
    const pages = controlPagesInfo.pages;
    if (pages.length < 2) return;
    const pageIds = pages.map(page => page.id).filter(id => id !== currentControlPage);
    if (!pageIds.length) return;
    let alive = true;
    const timer = setTimeout(() => {
      void (async () => {
        for (const pageId of pageIds) {
          if (!alive) return;
          const key = previewKeyOf({
            design,
            stepId: step,
            stageAod,
            previewOverride,
            canvasSize,
            renderScreen: editorScreen,
            previewMinutes,
            sceneValues,
            revision: previewRevision,
            resourceDigest,
            dayOffset: simDayOffset,
            controlPage: pageId,
          });
          if (previewFrameCache.current.has(key)) continue;
          const scopeKey = wizardScopeKeyOf({
            designId: design.id,
            mode: stageAod ? 'aod' : 'bright',
            size: canvasSize,
            page: previewFramePageOf(step),
            controlPage: pageId,
            resourceDigest,
          });
          try {
            const built = await buildWizardPayload(design, editorScreen, {
              excludeLayerId: undefined,
              dropBackground: step === 'background',
              aod: stageAod,
              backgroundOnly: step === 'background' || step === 'aodBackground' && !aodShowElements,
              aodWallpaperOnly: step === 'aodBackground' && !aodShowElements,
              dropAodBackground: step === 'aodBackground' && !aodShowElements,
              at: isoAtLocalMinutes(previewMinutes, simDayOffset),
              values: engineValues,
              controlPage: pageId,
            });
            if (!alive || !built) continue;
            const out = await renderDesignPreview(built.payload, {background: true, backgroundKey: 'control-page-prefetch'});
            if (!alive || !out?.dataUrl) continue;
            const prefetchedFrame: PreviewFrameMeta = {
              key,
              scopeKey,
              uri: out.dataUrl,
              revision: previewRevision,
              screen: editorScreen,
              paintRects: Array.isArray(out.paintRects) ? out.paintRects : [],
              master: out.master ?? null,
            };
            rememberPreviewMeta(prefetchedFrame);
            previewFrameCache.current.set(key, prefetchedFrame);
            trimFrameCache(previewFrameCache.current, {limit: 32, maxBytes: 64 * 1024 * 1024});
          } catch {
            /* 单页预取失败不打断编辑，点下一页时主链路仍会正常渲染。 */
          }
        }
      })();
    }, 1500);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [design, step, stageAod, previewOverride, canvasSize, editorScreen, previewMinutes, simDayOffset, engineValues, resourceDigest, controlPagesInfo, currentControlPage]);

  /* 切页 / 切模式 / 换资源立即作废进行中的拖动代次与旧切片（这是环境级失效，必须清空所有缓存）。 */
  useEffect(() => {
    dragGate.invalidate();
    for (const record of dragInflightMapRef.current.values()) record.cancelled = true;
    dragInflightMapRef.current.clear();
    dragInflightRef.current = null;
    dragPreheatRef.current = null;
    dragBundleCache.clear();
    dragCache.current = null;
    dragLayerCache.current = null;
    dragIdRef.current = '';
    dragUriKeys.current = {base: '', sprite: ''};
    settleRef.current = false;
    settleFromKeyRef.current = '';
    settleSessionKeyRef.current = '';
    dragSceneVisibleSV.value = 0;
    dragSceneReadySV.value = 0;
    dragSelectionGateSV.value = 1;
    setDragging(false);
    setSettleDrag(null);
    setDragBundle(null);
  }, [previewScopeKey, dragGate, dragBundleCache, dragSceneVisibleSV, dragSceneReadySV, dragSelectionGateSV]);

  /* FX-2622：停在第 7 步（息屏样式）时按第 8 步同一份默认时间/场景/画布预渲染；
     同时跨分钟自动刷新一次，避免进第 8 步时先显示旧的矢量兜底帧（闪一下 + 另一套字体）。 */
  useEffect(() => {
    if (step !== 'aodStyle') return;
    let alive = true;
    let initialTimer: ReturnType<typeof setTimeout> | null = null;
    let minuteTimer: ReturnType<typeof setTimeout> | null = null;
    const run = () => {
      if (!alive) return;
      /* 2026-12-26：只读最新设计稿，且不再把 design 放进依赖 —— 以前每改一次息屏样式就额外排一张
         第 8 步大图预渲染，和主预览抢引擎，第 7 步删除/改样式要等十几秒。 */
      const dLatest = latest.current.design;
      if (!dLatest) return;
      const pubCanvas = canvasSizeOfStep('publish', width);
      const pubScreen = editorRenderScreenOf(pubCanvas, PixelRatio.get());
      const d = new Date();
      const mins = d.getHours() * 60 + d.getMinutes();
      const scene = simulationValuesOf('', null);
      const key = previewKeyOf({
        design: dLatest,
        stepId: 'publish',
        stageAod: simAod,
        previewOverride: false,
        canvasSize: pubCanvas,
        renderScreen: pubScreen,
        previewMinutes: mins,
        sceneValues: scene,
        revision: dLatest.updatedAt ?? '',
        resourceDigest: resourceDigestOf(dLatest),
        dayOffset: simDayOffset,
        controlPage: currentControlPage,
      });
      void buildWizardPayload(dLatest, pubScreen, {
        excludeLayerId: null,
        dropBackground: false,
        aod: simAod,
        backgroundOnly: false,
        at: isoAtLocalMinutes(mins, simDayOffset),
        values: engineValuesOf(scene),
        controlPage: currentControlPage,
      })
        .then(async built => {
          if (!built || !alive) return;
          const out = await renderDesignPreview(built.payload, {background: true, backgroundKey: 'publish-prefetch'});
          if (!alive || !out?.dataUrl) return;
          publishPrefetchRef.current = {
            key,
            scopeKey: wizardScopeKeyOf({
              designId: dLatest.id,
              mode: simAod ? 'aod' : 'bright',
              size: pubCanvas,
              /* FX-2762：发布预取帧的 scope 与舞台主预览一致。 */
              page: 'stage',
              controlPage: currentControlPage,
              resourceDigest: resourceDigestOf(dLatest),
            }),
            uri: out.dataUrl,
            revision: dLatest.updatedAt ?? '',
            screen: pubScreen,
            paintRects: Array.isArray(out.paintRects) ? out.paintRects : [],
            master: out.master ?? null,
          };
        })
        .catch(() => { /* 预渲染失败不拦编辑；真正进第 8 步时主链路还会重试 */ });
    };
    const scheduleNextMinute = () => {
      if (!alive) return;
      const delay = 60_000 - (Date.now() % 60_000) + 120;
      minuteTimer = setTimeout(() => { run(); scheduleNextMinute(); }, delay);
    };
    initialTimer = setTimeout(() => { run(); scheduleNextMinute(); }, 900);
    return () => {
      alive = false;
      if (initialTimer) clearTimeout(initialTimer);
      if (minuteTimer) clearTimeout(minuteTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, width, simAod]);

  /* 2026-12-15（站长）：「上下拖动编辑器会非常快地闪动，菜单内容少的更明显。」
     根因：滚动时改预览的 width/height + transform —— width/height 是布局属性，
     内容高度跟着变 ⇒ ScrollView 的偏移被重新夹取 ⇒ 又触发滚动回调（反馈环）。
     现在预览尺寸固定，滚动不再联动任何尺寸/缩放。 */

  const fontRecoContext = useMemo(() => {
    if (!design) return undefined;
    const allLayers = [...(design.layers || []), ...(design.aod?.layers || [])];
    const needsCjk = allLayers.some(
      layer => layer.kind === 'text' && /[\u3400-\u9fff]/.test(String(layer.text || '')),
    );
    const targetId = fontScope === 'aod' ? selectedAod : selectedLight;
    const layer = allLayers.find(item => item.id === targetId);
    const role = layer?.kind === 'text' ? 'text' : String(layer?.kind || 'text');
    return {
      tone: wallpaperTone,
      needsCjk,
      hasPhoto: Boolean(design.backgroundImage),
      role,
    };
  }, [design, fontScope, selectedAod, selectedLight, wallpaperTone]);

  if (!design || !current) {
    return (
      <View style={styles.root}>
        {/* FX-2663：草稿读取/首帧期间也必须能点左上角返回 —— 以前这一屏没有顶栏和返回键。 */}
        <View style={[styles.header, {paddingTop: insets.top + space.s}]}>
          <BackButton onPress={confirmLeaveEditor} />
          <View style={styles.headTitle}>
            <Text variant="label" weight="700" numberOfLines={1} style={styles.headName}>
              {loadError ? '草稿没有打开' : '正在打开设计稿…'}
            </Text>
          </View>
        </View>
        <View style={styles.loading}>
          {!loadError ? (
            <ActivityIndicator size="large" color={colors.accent} style={styles.loadingSpinner} />
          ) : null}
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
      </View>
    );
  }

  const errors = validationErrors(design);
  const simValues = sceneValues;
  const showCanvas = true;
  /* 2026-12-14（站长）：删除按钮与「显示把手」都放到表盘预览右边；面板里的「删掉」已移除。 */
  const deleteTarget = step === 'style' || step === 'elements'
    ? selectedLight
    : step === 'aodStyle' || step === 'aodElements' || step === 'aodBackground'
      ? selectedAod
      : null;
  const deleteScope: 'light' | 'aod' = step === 'aodBackground' || step === 'aodStyle' || step === 'aodElements' ? 'aod' : 'light';

  /* FX-2695：全屏摆位（对齐网页端 focus pad）：读当前选中元素坐标/尺寸，微调方向与大小。 */
  const fullscreenLayersNow = dragScope === 'aod' ? effectiveAodLayers(design) : design.layers;
  const fullscreenLayer = editingLayer ? fullscreenLayersNow.find(layer => layer.id === editingLayer) || null : null;
  const fullscreenReadout = fullscreenLayer
    ? `X ${Math.round(Number(fullscreenLayer.x) * 800)} · Y ${Math.round(Number(fullscreenLayer.y) * 800)}${
        fullscreenLayer.w ? ` · 宽 ${Math.round(Number(fullscreenLayer.w) * 800)}` : ''
      }${fullscreenLayer.h ? ` · 高 ${Math.round(Number(fullscreenLayer.h) * 800)}` : ''}${
        fullscreenLayer.fontSize ? ` · 字号 ${Math.round(Number(fullscreenLayer.fontSize))}` : ''
      }`
    : '先点一个元素';
  /* FX-2706：全屏操作面板的「大小」控制条 —— 文字类改字号；形状/图片/图标盒按比例改宽高。 */
  const fullscreenSizeBoxKind = Boolean(fullscreenLayer && (
    fullscreenLayer.iconOnly === true || ['shape', 'image', 'bgImage'].includes(fullscreenLayer.kind)
  ));
  const fullscreenSizeMin = fullscreenSizeBoxKind ? 0.04 : 8;
  const fullscreenSizeMax = fullscreenSizeBoxKind ? 1 : 200;
  const fullscreenSizeStep = fullscreenSizeBoxKind ? 0.01 : 1;
  const fullscreenSizeValue = fullscreenLayer
    ? (fullscreenSizeBoxKind
        ? Math.max(fullscreenSizeMin, Math.min(fullscreenSizeMax, Number(fullscreenLayer.w) || 0.2))
        : Math.max(fullscreenSizeMin, Math.min(fullscreenSizeMax, Number(fullscreenLayer.fontSize) || 24)))
    : 40;
  const applyFullscreenSize = (value: number, record: boolean) => {
    if (!editingLayer || !fullscreenLayer) return;
    if (fullscreenLayer.locked) {
      if (record) toast.show('这个元素已锁定，先点「解锁」', 'normal');
      return;
    }
    if (fullscreenSizeBoxKind) {
      const w = Math.max(0.04, Math.min(1, Number(value) || 0.2));
      const oldW = Math.max(0.0001, Number(fullscreenLayer.w) || 0.2);
      const oldH = Math.max(0.04, Number(fullscreenLayer.h) || oldW);
      const h = Math.max(0.04, Math.min(1, w * (oldH / oldW)));
      patchLayer(editingLayer, {w, h}, dragScope, record);
      return;
    }
    const fontSize = Math.max(8, Math.min(200, Math.round(Number(value) || 24)));
    patchLayer(editingLayer, {fontSize}, dragScope, record);
  };
  const nudgeFullscreen = (dir: 'up' | 'down' | 'left' | 'right' | 'bigger' | 'smaller') => {
    if (!editingLayer || !fullscreenLayer) {
      toast.show('先点一个元素', 'normal');
      return;
    }
    if (fullscreenLayer.locked) {
      toast.show('这个元素已锁定，先点「解锁」', 'normal');
      return;
    }
    if (dir === 'bigger' || dir === 'smaller') {
      const factor = dir === 'bigger' ? 1.06 : 1 / 1.06;
      const boxKind = fullscreenLayer.iconOnly === true || ['shape', 'image', 'bgImage'].includes(fullscreenLayer.kind);
      const patch = boxKind
        ? {
            w: Math.max(0.01, Math.min(1, (Number(fullscreenLayer.w) || 0.2) * factor)),
            h: Math.max(0.01, Math.min(1, (Number(fullscreenLayer.h) || 0.2) * factor)),
          }
        : {fontSize: Math.max(8, Math.min(400, Math.round((Number(fullscreenLayer.fontSize) || 24) * factor)))};
      patchLayer(editingLayer, patch, dragScope, true);
      return;
    }
    const delta = nudgeStep / 800;
    const x = Number(fullscreenLayer.x) || 0;
    const y = Number(fullscreenLayer.y) || 0;
    const patch = dir === 'left' ? {x: Math.max(0, Math.min(1, x - delta))}
      : dir === 'right' ? {x: Math.max(0, Math.min(1, x + delta))}
        : dir === 'up' ? {y: Math.max(0, Math.min(1, y - delta))}
          : {y: Math.max(0, Math.min(1, y + delta))};
    patchLayer(editingLayer, patch, dragScope, true);
  };
  const centerFullscreen = () => {
    if (!editingLayer || !fullscreenLayer) {
      toast.show('先点一个元素', 'normal');
      return;
    }
    if (fullscreenLayer.locked) {
      toast.show('这个元素已锁定，先点「解锁」', 'normal');
      return;
    }
    patchLayer(editingLayer, {x: 0.5, y: 0.5}, dragScope, true);
  };
  const toggleFullscreenLock = () => {
    if (!editingLayer || !fullscreenLayer) {
      toast.show('先点一个元素', 'normal');
      return;
    }
    patchLayer(editingLayer, {locked: !fullscreenLayer.locked}, dragScope, true);
    toast.show(fullscreenLayer.locked ? '已解锁' : '已锁定（全屏摆位与拖动都不会动它）', 'ok');
  };

  const renderDialCanvas = (canvasSize: number, fullscreenMode = false) => {
    const safeArea = watchfaceSafeAreaBounds(canvasSize, canvasSize, DEFAULT_SAFE_AREA_INSET_PERCENT);
    const safeAreaRadius = Math.max(0, (safeArea.x1 - safeArea.x0) / 2);
    return (
    <View style={{width: canvasSize, height: canvasSize}}>
      <GestureDetector gesture={photoGesture}>
        <View
          collapsable={step === 'publish'}
          style={[styles.canvasWrap, {width: canvasSize, height: canvasSize, borderRadius: canvasSize / 2, overflow: 'hidden'}]}>
          {/* FX-2237bb：画布改成「分步挂载」——上次挂画布崩过就默认不自动挂（见 canvasStage.ts）。 */}
          <CanvasStage size={canvasSize} resetKey={`${design.id}:${step}:${stageAod ? 'aod' : 'bright'}`}>
            {/* 整帧：旧帧留到新帧解码完成才切换（StableImage），切步骤/改样式/松手都不闪空白。
                FX-2752：上屏身份包含 frameKey，settle 只认「本次 previewKey 的真实高清帧已上屏」。 */}
            {previewDrawPlan.uri ? (
              <StableImage
                uri={previewDrawPlan.uri}
                frameKey={previewDrawFrameKey}
                style={{borderRadius: canvasSize / 2}}
                resizeMode="contain"
                accessibilityLabel={`canvas-content:${dragActive ? (dragVisualReady ? dragPlan.provider : 'waiting-drag-slice') : previewDrawPlan.frameProvider}`}
                onShownFrame={setPaintedPreview}
              />
            ) : initialCoverUri ? (
              <StableImage
                uri={initialCoverUri}
                frameKey="initial-cover"
                style={{borderRadius: canvasSize / 2}}
                resizeMode="contain"
                accessibilityLabel="canvas-content:saved-cover"
                onShownFrame={setPaintedPreview}
              />
            ) : null}
            {/* 拖动底图：选中层静置时就隐藏挂载解码；只有底图+切片都解码完成才同帧显示（盖住整帧）。 */}
            <DecodedImage
              uri={dragBaseUri}
              active={dragVisualReady}
              visibleStyle={dragVisualReady ? dragSceneVisibleStyle : undefined}
              style={{borderRadius: canvasSize / 2}}
              resizeMode="contain"
              accessibilityLabel={dragVisualReady ? `canvas-drag-base:${dragPlan.provider}` : undefined}
              onDecoded={setDragBaseDecodedUri}
            />
            {!previewOverride && isEditingStep ? (
              <EditorCanvas
                design={canvasDesign ?? design}
                scope={dragScope}
                size={canvasSize}
                transparentBase
                /* FX-2762：过渡帧只读，新帧上屏即恢复交互；拖动/松手期间由拖动管线接管。 */
                readOnly={handoffReadOnly && !dragActive}
                selectedId={editingLayer}
                handles={handles}
                contentProvider={previewDrawPlan.contentProvider}
                dragSpriteUri={canvasSpriteUri}
                dragSpriteMeta={canvasSpriteMeta}
                displayedFrameKey={paintedPreview?.key ?? previewDrawFrameKey}
                designVersion={String(design.updatedAt ?? '')}
                paintBounds={editingLayer ? (layerVisualBounds?.[editingLayer] ?? null) : null}
                layerBounds={layerVisualBounds}
                framePainted={Boolean(paintedPreview?.uri)}
                dragSpriteActive={dragVisualReady}
                dragContentReady={dragVisualReady}
                dragSceneVisibleSV={dragSceneVisibleSV}
                dragSceneReadySV={dragSceneReadySV}
                dragSelectionGateSV={dragSelectionGateSV}
                dragOverUri={dragOverUri}
                dragOverActive={dragVisualReady}
                onDragOverDecoded={setDragOverDecodedUri}
                settleActive={Boolean(settleDrag)}
                snap={snapOn}
                safeAreaInsetPercent={DEFAULT_SAFE_AREA_INSET_PERCENT}
                onSpriteDecoded={setSpriteDecodedUri}
                onDragStart={startDrag}
                onDragEnd={endDrag}
                onDragCancel={cancelDrag}
                onSelect={handleCanvasSelect}
                onChange={handleCanvasChange}
              />
            ) : null}
            {/* FX-2751：上层透明图已收进 EditorCanvas 内部（切片之上、选框/把手之下），不再作为外部兄弟节点盖住把手。 */}
            {photoEnabled && !aodShowElements && activePhotoUri ? (
              <View pointerEvents="none" style={[StyleSheet.absoluteFillObject, {borderRadius: canvasSize / 2, overflow: 'hidden'}]}>
                {(() => {
                  const aspect = photoAspect && photoAspect > 0 ? photoAspect : 1;
                  const baseW = canvasSize * Math.max(1, aspect);
                  const baseH = canvasSize * Math.max(1, 1 / aspect);
                  return (
                    <Animated.Image
                      source={{uri: activePhotoUri}}
                      resizeMode="cover"
                      fadeDuration={0}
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
            ) : null}
            {shouldShowPreviewWaiting(canvasRenderUri, canvasFrameWaiting) ? (
              /* FX-2712：只有真的没有任何可显示画面时才盖等待罩；有同页旧帧时继续显示旧帧，不闪灰。 */
              <View
                pointerEvents="none"
                accessibilityLabel="canvas-content:waiting"
                style={[StyleSheet.absoluteFillObject, styles.previewWaiting]}
              />
            ) : null}
            {previewError ? (
              <View style={{position: 'absolute', left: 12, right: 12, bottom: 12, borderRadius: 12, padding: 10, backgroundColor: colors.panel2, alignItems: 'center'}}>
                <Text variant="caption" color="err">{previewError}</Text>
                <Pressable
                  accessibilityLabel="重试生成表盘画面"
                  onPress={() => setPreviewAttempt(value => value + 1)}
                  style={{marginTop: 6, paddingHorizontal: 16, paddingVertical: 6}}>
                  <Text variant="label" weight="700" color="accent">重试</Text>
                </Pressable>
              </View>
            ) : null}
          </CanvasStage>
          {/* 2026-12-26：安全区辅助线 —— 复用 Link `watchfaceSafeAreaBounds`（默认 10% 内缩）
              与相同的青绿虚线配色；只画在叠加层，不写设计稿、不进 BIN。 */}
          {safeAreaOn && isEditingStep && !previewOverride ? (
            <View pointerEvents="none" style={StyleSheet.absoluteFillObject}>
              <Svg width={canvasSize} height={canvasSize}>
                <Line x1={canvasSize / 2} y1={0} x2={canvasSize / 2} y2={canvasSize} stroke="rgba(81,224,181,0.58)" strokeWidth={1} strokeDasharray="5 5" />
                <Line x1={0} y1={canvasSize / 2} x2={canvasSize} y2={canvasSize / 2} stroke="rgba(81,224,181,0.58)" strokeWidth={1} strokeDasharray="5 5" />
                <Circle cx={canvasSize / 2} cy={canvasSize / 2} r={safeAreaRadius} stroke="rgba(81,224,181,0.68)" strokeWidth={1} strokeDasharray="7 5" fill="none" />
              </Svg>
            </View>
          ) : null}
          {/* FX-2658：网格（只画在叠加层，不写设计稿；12 等分 + 中心线）。 */}
          {gridOn && isEditingStep && !previewOverride ? (
            <View pointerEvents="none" style={StyleSheet.absoluteFillObject}>
              {Array.from({length: 11}, (_, i) => {
                const at = `${Math.round(((i + 1) * 100) / 12)}%` as const;
                return (
                  <React.Fragment key={`g-${i}`}>
                    <View style={[styles.gridLineV, {left: at}]} />
                    <View style={[styles.gridLineH, {top: at}]} />
                  </React.Fragment>
                );
              })}
            </View>
          ) : null}
        </View>
      </GestureDetector>
      {/* FX-2656：控件槽多页时右下角显示「下一页」，点一下切下一页，一次只画当前那一页。
          FX-2669：外观改为两编辑器共用的 StageNextButton（Link 风格悬浮按钮，不再画拟真表键）。
          FX-2706：外面套一层上移 46px 的定位容器（按钮自身仍相对容器 bottom/right 6），
          避开画布右下角的撤销/重做/删除按钮，不再互相压住。 */}
      {controlPagesInfo.pages.length > 1 && !stageAod && !previewOverride && !fullscreenMode ? (
        <View pointerEvents="box-none" style={styles.stageNextAbove}>
          <StageNextButton onPress={stepControlPage} />
        </View>
      ) : null}
    </View>
    );
  };

  return (
    <View style={styles.root}>
      <View style={[styles.header, {paddingTop: insets.top + space.s}]}>
        <BackButton onPress={confirmLeaveEditor} />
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

      {publishError ? (
        <View style={styles.publishErrorBox} accessibilityRole="alert">
          <Icon name="info" size={16} color="err" />
          <Text variant="caption" color="err" style={styles.publishErrorText}>
            {publishError}
          </Text>
        </View>
      ) : null}

      {showCanvas ? (
        <View style={styles.stage}>
          {/* FX-2665（站长：「那段话离表盘预览器中间很多空白，充分利用屏幕空间」）：
              品牌字与息屏提示收进同一行固定高度（26），不再在亮屏时也预留 30 高的空槽把预览往下推。 */}
          <View style={styles.stageTopRow}>
            <View style={styles.brandRow}>
              <Text variant="caption" weight="800" color="accent">
                高驰表盘就是跑有引力
              </Text>
            </View>
            {stageAod ? (
              <View style={styles.aodBanner}>
                <Icon name="star" size={13} color="onAccent" />
                <Text variant="label" weight="700" color="onAccent" numberOfLines={1} style={styles.aodBannerText}>
                  {previewOverride || step === 'publish' ? '正在预览：息屏' : '息屏编辑 · 黑底 = 手表息屏时的样子'}
                </Text>
              </View>
            ) : null}
          </View>
          <View style={styles.stageRow}>
            {/* FX-2695：网格 / 对齐固定在画布上方左右角；FX-2702：全屏/把手挪到左下角，撤销/重做/删除在右下角。 */}
            {isEditingStep && !previewOverride ? (
              <View style={[styles.stageCorner, styles.stageCornerLeft]}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="网格"
                  accessibilityState={{selected: gridOn}}
                  onPress={() => setGridOn(v => !v)}
                  style={[styles.stageToolPill, gridOn && styles.stageToolPillOn]}>
                  <Icon name="shape" size={14} color={gridOn ? 'accent' : 'muted'} />
                  <Text variant="label" weight="600" color={gridOn ? 'accent' : 'muted'}>网格</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="安全区"
                  accessibilityState={{selected: safeAreaOn}}
                  onPress={() => setSafeAreaOn(v => !v)}
                  style={[styles.stageToolPill, safeAreaOn && styles.stageToolPillOn]}>
                  <Icon name="shape" size={14} color={safeAreaOn ? 'accent' : 'muted'} />
                  <Text variant="label" weight="600" color={safeAreaOn ? 'accent' : 'muted'}>安全区</Text>
                </Pressable>
              </View>
            ) : null}
            <View style={styles.canvasSlot}>
              {renderDialCanvas(canvasSize)}
            </View>
            {isEditingStep && !previewOverride ? (
              <>
                <View style={[styles.stageCorner, styles.stageCornerRight]}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="对齐"
                    accessibilityState={{selected: snapOn}}
                    onPress={() => setSnapOn(v => !v)}
                    style={[styles.stageToolPill, snapOn && styles.stageToolPillOn]}>
                    <Icon name="sliders" size={14} color={snapOn ? 'accent' : 'muted'} />
                    <Text variant="label" weight="600" color={snapOn ? 'accent' : 'muted'}>对齐</Text>
                  </Pressable>
                </View>
                <View style={[styles.stageCornerBottom, styles.stageCornerBottomLeft]}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="全屏"
                    scaleTo={0.94}
                    onPress={() => {
                      /* FX-2706：进入全屏摆位默认打开四角把手；全屏里仍可点「手柄开/关」切换。 */
                      setHandles(true);
                      setFullscreen(true);
                    }}
                    style={styles.stageToolPill}>
                    <Icon name="maximize" size={14} color="muted" />
                    <Text variant="label" weight="600" color="muted">全屏</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="把手"
                    accessibilityState={{selected: handles}}
                    scaleTo={0.94}
                    onPress={() => setHandles(v => !v)}
                    style={[styles.stageToolPill, handles && styles.stageToolPillOn]}>
                    <Icon name="sliders" size={14} color={handles ? 'accent' : 'muted'} />
                    <Text variant="label" weight="600" color={handles ? 'accent' : 'muted'}>把手</Text>
                  </Pressable>
                </View>
                <View style={[styles.stageCornerBottom, styles.stageCornerBottomRight]}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="撤销"
                    accessibilityState={{disabled: !history.length}}
                    disabled={!history.length}
                    scaleTo={0.9}
                    onPress={undo}
                    style={[styles.stageMiniBtn, !history.length && styles.headCircleOff]}>
                    <Icon name="undo" size={15} color={history.length ? 'text' : 'muted2'} />
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="重做"
                    accessibilityState={{disabled: !future.length}}
                    disabled={!future.length}
                    scaleTo={0.9}
                    onPress={redo}
                    style={[styles.stageMiniBtn, !future.length && styles.headCircleOff]}>
                    <Icon name="redo" size={15} color={future.length ? 'text' : 'muted2'} />
                  </Pressable>
                  {deleteTarget ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="删除当前元素"
                      scaleTo={0.92}
                      onPress={() => removeLayer(deleteScope, deleteTarget)}
                      style={[styles.stageMiniBtn, styles.stageMiniBtnDanger]}>
                      <Icon name="trash" size={15} color="err" />
                    </Pressable>
                  ) : null}
                </View>
              </>
            ) : null}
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
        keyboardShouldPersistTaps="always"
        keyboardDismissMode="none"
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
            slotPreviewOverride={currentControlPage.startsWith('slot:') ? currentControlPage.slice(5) : ''}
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
          <>
            {mip ? (
              <Text variant="label" color="warn" style={styles.aodMipNote}>
                你当前选择的是 M 屏（MIP）：可以继续编辑息屏，但装到你的手表上不会显示；这些内容可用于以后上架网页供 A 屏用户下载。
              </Text>
            ) : null}
            {/* FX-2675（站长：第 6 步能添加的元素界面应与第 3 步亮屏添加元素一致；息屏默认跟随亮屏）：
                直接复用 ElementsStep，数据源是「当前生效的息屏层」（follow 时就是亮屏层，编辑即物化）。 */}
            <ElementsStep
              design={{...design, layers: effectiveAodLayers(design)}}
              selectedId={selectedAod}
              onAdd={(kind, extra) => addLayer(kind, extra, 'aod')}
              onAddMany={entries => addLayers(entries, 'aod')}
              onSelect={selectAodLayer}
              onDelete={id => removeLayer('aod', id)}
              onPatch={(id, patch) => patchLayer(id, patch, 'aod', true)}
              onFollowLight={followLightInAod}
            />
          </>
        ) : null}
        {step === 'aodStyle' ? (
          effectiveAodLayers(design).length ? (
            <StyleStep
              design={{
                ...design,
                layers: effectiveAodLayers(design),
                aod: {...design.aod, mode: 'custom', layers: effectiveAodLayers(design)},
              }}
              scope="aod"
              selectedId={selectedAod}
              onSelect={selectAodLayer}
              onLive={(id, patch) => patchLayer(id, patch, 'aod', false)}
              onCommit={(id, patch) => patchLayer(id, patch, 'aod', true)}
              onOpenFonts={kind => chooseFontKind(kind, 'aod')}
              onDelete={id => removeLayer('aod', id)}
              onToggleVisible={id => toggleVisible('aod', id)}
              onMove={(id, dir) => moveLayer('aod', id, dir)}
              onOutlineAll={outlineAllAodElements}
              onOutlineSelected={outlineSelectedAodElement}
              slotPreviewOverride={currentControlPage.startsWith('slot:') ? currentControlPage.slice(5) : ''}
            />
          ) : (
            <View style={styles.aodEmpty}>
              <Text variant="caption" color="muted">
                息屏元素还是空的。回到第 6 步添加元素。
              </Text>
            </View>
          )
        ) : null}
        {step === 'publish' ? (
          <PublishBody
            aod={simAod}
            setAod={(value: boolean) => {
              setSimAod(value);
              setPreviewAod(null);
            }}
            minutes={simMinutes}
            setMinutes={setSimMinutes}
            dayOffset={simDayOffset}
            setDayOffset={setSimDayOffset}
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
            label={busy ? '编译中…' : '安装'}
            size="small"
            disabled={busy}
            onPress={() => {
              const verdict = check(step);
              if (!verdict.ok) {
                toast.show(verdict.message, 'err');
                return;
              }
              startDirectInstall();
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

      <WatchConnectSheet
        visible={connectOpen}
        inline
        onClose={() => {
          setConnectOpen(false);
          pendingInstallRef.current = null;
        }}
        onConnected={() => {
          setConnectOpen(false);
          const pending = pendingInstallRef.current;
          pendingInstallRef.current = null;
          if (pending) {
            /* 连接成功之后继续刚才被拦下的安装（先等连接态落到 store）。 */
            setTimeout(() => beginInstall(pending), 60);
          }
        }}
      />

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
        initialKind={simpleOfficialFontKind(
          ((fontScope === 'aod' ? design?.aod?.layers : design?.layers) || []).find(
            l => l.id === (fontScope === 'aod' ? selectedAod : selectedLight),
          ) || null,
        )}
        initialScreen={Number(target?.screen) || undefined}
        onClose={() => setOfficialFontOpen(false)}
        onPick={applyOfficialFontToLayer}
        onLogin={() => openLoginPrompt('官方字模需要登录引力号')}
        recommendContext={fontRecoContext}
      />

      <OpenFontPicker
        visible={fontOpen}
        onClose={() => setFontOpen(false)}
        onPick={font => void applyOpenFont(font, fontScope)}
        progress={fontProgress}
        applying={fontApplying}
        recommendContext={fontRecoContext}
      />

      <FeedbackSheet visible={feedbackOpen}
      onClose={() => setFeedbackOpen(false)}
      feedbackProvider={async () => {
        const cur = latest.current.design ?? design;
        if (!cur) return null;
        const built = designJsonFromEditor(cur, {
          targetId: cur.targetId || 'pace-4',
          name: cur.name || '我的表盘',
          allowEmptyComponents: true,
        }) as {ok?: boolean; design?: Record<string, any>};
        if (!built?.ok || !built.design) return null;
        const hybrid = (cur as any).sourceDesign ? buildHybridDesignFromSource(cur as any) as Record<string, any> | null : null;
        const designPayload = hybrid && Array.isArray(hybrid.components) ? hybrid : built.design;
        const assets: Record<string, string> = {};
        const addPng = (id: string, raw: unknown) => {
          const url = String(raw || '').trim();
          if (!id || assets[id] || !/^data:image\/png[;,]/i.test(url) || url.length > 4.2 * 1024 * 1024) return;
          assets[id] = url;
        };
        if (cur.backgroundImage) addPng('bgphoto', cur.backgroundImage);
        if (hybrid?.background?.dataUri) addPng('bgphoto', hybrid.background.dataUri);
        for (const layer of [...(cur.layers || []), ...(cur.aod?.layers || [])]) {
          if (!layer) continue;
          if (layer.imageId && layer.imageData) addPng(String(layer.imageId), layer.imageData);
        }
        const previewUri = brightPreviewRef.current?.uri;
        const currentPng = typeof previewUri === 'string'
          && /^data:image\/png[;,]/i.test(previewUri)
          && previewUri.length <= 4.2 * 1024 * 1024
          ? previewUri
          : undefined;
        /* FX-2813：编辑器反馈必须带当前表盘「亮屏 + 息屏」两张预览 + 完整诊断（含蓝牙全链路）。
           先在后台渲染两张预览；任一步失败只缺图，绝不挡反馈提交。 */
        try {
          await prepareDesignFonts(cur as any, undefined, {silent: true});
        } catch { /* 字体没准备好也继续尝试渲染/编译 */ }
        const renderFeedbackPreview = async (aod: boolean): Promise<string | undefined> => {
          try {
            const screenMeta = editorRenderScreenOf(canvasSize, PixelRatio.get());
            const previewBuilt = await buildWizardPayload(cur as any, screenMeta, {
              dropBackground: false,
              aod,
              at: isoAtLocalMinutes(previewMinutes, simDayOffset),
              values: engineValues,
              controlPage: currentControlPage,
            });
            if (!previewBuilt?.payload) return undefined;
            const out = await renderDesignPreview(previewBuilt.payload);
            const dataUrl = typeof out?.dataUrl === 'string' ? out.dataUrl : '';
            return /^data:image\/png[;,]/i.test(dataUrl) ? dataUrl : undefined;
          } catch {
            return undefined;
          }
        };
        const brightRendered = await renderFeedbackPreview(false);
        const aodRendered = await renderFeedbackPreview(true);
        const previewBright = brightRendered || currentPng || undefined;
        const previewAod = aodRendered || undefined;
        /* FX-2707：反馈附件改成高驰能读懂、能直接编译/安装的 COROS 表盘 ZIP（与网页反馈包同口径）。
           编译失败或包太大就只带设计源包（archiveBase64 不传），不挡反馈提交。 */
        let archiveBase64 = '';
        try {
          const targetId = cur.targetId || 'pace-4';
          const compiled = await compileSimpleDesign({...cur, targetId} as any, targetId, undefined, {includeArchive: true});
          if (compiled.archiveZip?.length && compiled.archiveZip.length <= 12 * 1024 * 1024) {
            archiveBase64 = encodeBase64(compiled.archiveZip);
          }
        } catch {
          archiveBase64 = '';
        }
        let diagnostics: Record<string, unknown> | undefined;
        try {
          const bundle = await collectDiagnosticsBundle('editor-feedback');
          const curStep = latest.current.step ?? step;
          const layerCount = Array.isArray((cur as any)?.layers) ? (cur as any).layers.length : 0;
          const aodLayers = Array.isArray((cur as any)?.aod?.layers) ? (cur as any).aod.layers.length : 0;
          diagnostics = slimDiagnosticsForFeedback(bundle, {
            capturedAt: new Date().toISOString(),
            editorMode: 'wizard',
            draftName: cur.name || '我的表盘',
            draftId: String((cur as any)?.id || ''),
            targetId: cur.targetId || 'pace-4',
            targetScreen: editorScreen,
            currentStep: curStep,
            currentStageAod: stageAod,
            selectedLayerId: stageAod ? selectedAod : selectedLight,
            sourceMode: (cur as any)?.sourceDesign ? 'hybrid' : 'simple',
            layerCount,
            aodLayerCount: aodLayers,
            runtime: {
              previewMinutes,
              simDayOffset,
              controlPage: currentControlPage,
            },
            render: {
              previewBright: Boolean(previewBright),
              previewAod: Boolean(previewAod),
              previewBrightFromLiveRender: Boolean(brightRendered),
              previewBrightFromCurrentFrame: !brightRendered && Boolean(currentPng),
              previewAodFromLiveRender: Boolean(aodRendered),
              archiveZip: Boolean(archiveBase64),
              archiveBytes: archiveBase64 ? Math.round(archiveBase64.length * 3 / 4) : 0,
            },
          });
        } catch {
          diagnostics = undefined;
        }
        return {
          name: cur.name || '我的表盘',
          ...(archiveBase64 ? {archiveBase64} : null),
          design: designPayload,
          manifest: {
            name: cur.name || '我的表盘',
            master: {width: 800, height: 800},
            model: cur.targetId || 'pace-4',
            createdAt: new Date().toISOString(),
          },
          ...(Object.keys(assets).length ? {assets} : null),
          ...(previewBright ? {previewBright} : null),
          ...(previewAod ? {previewAod} : null),
          ...(diagnostics ? {diagnostics} : null),
        };
      }}
    />

      {/* FX-2698 / 2026-12-26：编译进度只在这里订阅；失败立刻停住给原因 + 重试/关闭。 */}
      {busy || prepFailed ? (
        <CompileProgressOverlay
          busy={busy}
          prepFailed={prepFailed}
          errorText={publishError}
          onRetry={() => {
            setPrepFailed(false);
            setPublishError('');
            startDirectInstall();
          }}
          onClose={() => {
            setPrepFailed(false);
            setPublishError('');
            resetInstallProgress();
          }}
        />
      ) : null}

      {/* FX-2695：全屏模式（参照网页端 is-focus 全屏预览）：表盘最大化、两侧贴手机边，
          其余界面隐藏，底部保留摆位操作（方向微调 / 大小 / 步长 / 居中 / 锁定 / 手柄 / 退出）。 */}
      {fullscreen ? (
        <View style={[styles.fsRoot, {paddingTop: insets.top, paddingBottom: insets.bottom}]}>
          <View style={styles.fsStage}>
            {renderDialCanvas(fullscreenCanvasSize, true)}
          </View>
          <View
            style={styles.fsPad}
            onLayout={e => {
              const h = Math.round(e.nativeEvent.layout.height);
              if (h > 0 && Math.abs(h - fsPadHeight) > 1) setFsPadHeight(h);
            }}>
            <View style={styles.fsHead}>
              <View style={styles.fsHeadText}>
                <Text variant="label" weight="700" numberOfLines={1} style={styles.fsWhat}>
                  {fullscreenLayer ? `全屏摆位：${fullscreenLayer.name}` : '先点一个元素'}
                </Text>
                <Text variant="label" color="muted2" numberOfLines={1} style={styles.fsReadout}>
                  {fullscreenReadout}
                </Text>
              </View>
              <Pressable
                onPress={() => setFullscreen(false)}
                scaleTo={0.95}
                containerStyle={styles.fsExitOuter}
                style={styles.fsExitBtn}
                accessibilityRole="button"
                accessibilityLabel="退出全屏摆位">
                <Icon name="close" size={18} color="accent" />
                <Text variant="label" weight="700" color="accent">退出</Text>
              </Pressable>
            </View>

            <View style={styles.fsGroup}>
              <Text variant="caption" weight="700" color="muted2" style={styles.fsGroupLabel}>
                位置微调
              </Text>
              <View style={styles.fsRow}>
                {([
                  ['smaller', '－', '缩小'],
                  ['left', '←', '左移'],
                  ['up', '↑', '上移'],
                  ['down', '↓', '下移'],
                  ['right', '→', '右移'],
                  ['bigger', '＋', '放大'],
                ] as const).map(([dir, glyph, label]) => (
                  <Pressable
                    key={dir}
                    onPress={() => nudgeFullscreen(dir)}
                    containerStyle={styles.fsCell}
                    style={styles.fsGridBtn}
                    accessibilityRole="button"
                    accessibilityLabel={label}>
                    <Text variant="secondary" weight="800" color="text" style={styles.fsGlyph}>
                      {glyph}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </View>

            <View style={styles.fsGroup}>
              <Text variant="caption" weight="700" color="muted2" style={styles.fsGroupLabel}>
                大小
              </Text>
              {fullscreenLayer ? (
                <View style={styles.fsSizeRow}>
                  <View style={styles.fsSizeSlider}>
                    <Slider
                      value={fullscreenSizeValue}
                      min={fullscreenSizeMin}
                      max={fullscreenSizeMax}
                      step={fullscreenSizeStep}
                      onLive={v => applyFullscreenSize(v, false)}
                      onCommit={v => applyFullscreenSize(v, true)}
                      accessibilityLabel="大小"
                    />
                  </View>
                  <Text variant="label" weight="700" color="text" style={styles.fsSizeValue}>
                    {fullscreenSizeBoxKind
                      ? `${Math.round(fullscreenSizeValue * 800)}px`
                      : `${Math.round(fullscreenSizeValue)}px`}
                  </Text>
                </View>
              ) : (
                <Text variant="label" color="muted2" style={styles.fsSizeEmpty}>
                  先在画布上点一个元素，再拖大小
                </Text>
              )}
            </View>

            <View style={styles.fsGroup}>
              <Text variant="caption" weight="700" color="muted2" style={styles.fsGroupLabel}>
                常用操作
              </Text>
              <View style={styles.fsRow}>
                <Pressable
                  onPress={() => setNudgeStep(stepValue => (stepValue === 1 ? 10 : 1))}
                  containerStyle={styles.fsCell}
                  style={styles.fsActBtn}
                  accessibilityRole="button"
                  accessibilityLabel={`步长 ${nudgeStep} 像素，点按切换`}>
                  <Icon name="sliders" size={20} color="text" />
                  <Text variant="label" weight="700" color="text" numberOfLines={1} style={styles.fsActLabel}>
                    步长 {nudgeStep}px
                  </Text>
                </Pressable>
                <Pressable
                  onPress={centerFullscreen}
                  containerStyle={styles.fsCell}
                  style={styles.fsActBtn}
                  accessibilityRole="button"
                  accessibilityLabel="居中">
                  <Icon name="dial" size={20} color="text" />
                  <Text variant="label" weight="700" color="text" numberOfLines={1} style={styles.fsActLabel}>
                    居中
                  </Text>
                </Pressable>
                <Pressable
                  onPress={toggleFullscreenLock}
                  containerStyle={styles.fsCell}
                  style={[styles.fsActBtn, fullscreenLayer?.locked && styles.fsActBtnOn]}
                  accessibilityRole="button"
                  accessibilityState={{selected: Boolean(fullscreenLayer?.locked)}}
                  accessibilityLabel={fullscreenLayer?.locked ? '解锁元素' : '锁定元素'}>
                  <Icon name="lock" size={20} color={fullscreenLayer?.locked ? 'accent' : 'text'} />
                  <Text
                    variant="label"
                    weight="700"
                    color={fullscreenLayer?.locked ? 'accent' : 'text'}
                    numberOfLines={1}
                    style={styles.fsActLabel}>
                    {fullscreenLayer?.locked ? '解锁' : '锁定'}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => setHandles(v => !v)}
                  containerStyle={styles.fsCell}
                  style={[styles.fsActBtn, handles && styles.fsActBtnOn]}
                  accessibilityRole="button"
                  accessibilityState={{selected: handles}}
                  accessibilityLabel={handles ? '隐藏手柄' : '显示手柄'}>
                  <Icon name={handles ? 'eye' : 'eyeOff'} size={20} color={handles ? 'accent' : 'text'} />
                  <Text
                    variant="label"
                    weight="700"
                    color={handles ? 'accent' : 'text'}
                    numberOfLines={1}
                    style={styles.fsActLabel}>
                    {handles ? '手柄开' : '手柄关'}
                  </Text>
                </Pressable>
              </View>
            </View>

            {deleteTarget ? (
              <View style={styles.fsGroup}>
                <Pressable
                  onPress={() => removeLayer(deleteScope, deleteTarget)}
                  containerStyle={styles.fsDeleteOuter}
                  style={[styles.fsDeleteBtn]}
                  accessibilityRole="button"
                  accessibilityLabel="删除这个元素">
                  <Icon name="trash" size={20} color="err" />
                  <Text variant="label" weight="700" color="err" style={styles.fsActLabel}>
                    删除这个元素
                  </Text>
                </Pressable>
              </View>
            ) : null}
          </View>
        </View>
      ) : null}

      <EarlyTestModal visible={earlyTestOpen} onClose={() => setEarlyTestOpen(false)} />
    </View>
  );
}

function PublishBody({
  aod,
  setAod,
  minutes,
  setMinutes,
  dayOffset,
  setDayOffset,
  sceneId,
  setSceneId,
  setRandomValues,
}: {
  aod: boolean;
  setAod: (value: boolean) => void;
  minutes: number;
  setMinutes: (value: number) => void;
  /** 0 = 今天；-1/+1… 换一天看日期/星期元素对不对。 */
  dayOffset: number;
  setDayOffset: (value: number) => void;
  sceneId: string;
  setSceneId: (value: string) => void;
  setRandomValues: (value: Record<string, number> | null) => void;
}) {
  /* 2026-12-18（站长）：第 8 步从上到下 = ①亮屏/息屏预览（左右边距一致）②随机填充
     ③快速调节（模式 / 时间 / 日期）。以前场景 chips 在最上面、日期根本没法调。 */
  const dayLabel = (() => {
    const d = new Date();
    d.setDate(d.getDate() + dayOffset);
    const week = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()];
    return dayOffset === 0
      ? `今天 ${d.getMonth() + 1}/${d.getDate()} ${week}`
      : `${d.getMonth() + 1}/${d.getDate()} ${week}`;
  })();
  return (
    <View style={styles.publish}>
      {/* FX-2657：第 8 步预览模式改成一条等宽分段开关（同一形态/同一高度/同一对齐基线），
          以前两张 84px 大卡一个橙一个黑、文字三行堆叠，左右看齐都不齐。 */}
      <View style={styles.previewModeRow}>
        {(['light', 'aod'] as const).map(k => {
          const on = aod === (k === 'aod');
          return (
            <Pressable
              key={k}
              onPress={() => setAod(k === 'aod')}
              scaleTo={0.98}
              accessibilityRole="button"
              accessibilityState={{selected: on}}
              /* FX-2658：flex:1 必须放 containerStyle（Pressable 内部 style 在里层，放里层拉不开 → 两颗贴在左边）。 */
              containerStyle={styles.previewModeBtnOuter}
              style={[styles.previewModeBtn, on && styles.previewModeBtnOn]}>
              <Icon name={k === 'aod' ? 'eyeOff' : 'eye'} size={18} color={on ? 'onAccent' : 'muted'} />
              <Text variant="secondary" weight="800" color={on ? 'onAccent' : 'text'}>
                {k === 'light' ? '亮屏预览' : '息屏预览'}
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
        scaleTo={0.98}
        accessibilityLabel="随机填充时间与状态"
        style={styles.randomFillBtn}>
        <Icon name="refresh" size={18} color="onAccent" />
        <Text variant="secondary" weight="800" color="onAccent">
          随机填充（时间 + 电量 / 步数 / 心率…）
        </Text>
      </Pressable>

      <View style={styles.quickCard}>
        <Text variant="caption" weight="800" color="muted2" style={styles.quickTitle}>
          快速调节
        </Text>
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
        <View style={styles.timeRow}>
          <Text variant="caption" weight="700" color="muted" style={styles.timeLabel}>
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

        {/* 日期：日期层 / 星期层只有换一天才看得出对不对（以前根本没得调）。
            FX-2658：日期标签独占一行，昨天/今天/明天/下月四等分一行，窄屏也不会把「下月」挤到第二行。 */}
        <Text variant="label" color="muted2" style={styles.dateLabel}>
          {dayLabel}
        </Text>
        <View style={styles.dateRow}>
          {([
            {label: '昨天', value: -1},
            {label: '今天', value: 0},
            {label: '明天', value: 1},
            {label: '下月', value: 31},
          ] as const).map(item => (
            <View key={item.label} style={styles.dateChipCell}>
              <Chip
                label={item.label}
                selected={dayOffset === item.value}
                onPress={() => setDayOffset(item.value)}
                style={styles.dateChip}
              />
            </View>
          ))}
        </View>
      </View>

    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  loading: {flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg},
  loadingSpinner: {marginBottom: space.m},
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
    paddingHorizontal: 10,
    borderRadius: radius.pill,
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    marginLeft: 4,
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
  stage: {alignItems: 'center', paddingTop: 4, backgroundColor: colors.panel2},
  stageTopRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center', height: 26, gap: 6, paddingHorizontal: space.m, marginBottom: 2},
  stageRow: {position: 'relative', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', width: '100%'},
  /* FX-2695：网格 / 对齐固定在画布上方左右角；FX-2702：左下全屏/把手，右下撤销/重做/删除。 */
  stageCorner: {position: 'absolute', top: 6, zIndex: 12},
  stageCornerLeft: {left: 6, flexDirection: 'column', gap: 4},
  stageCornerRight: {right: 6},
  stageCornerBottom: {
    position: 'absolute',
    bottom: 6,
    zIndex: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  stageCornerBottomLeft: {left: 6},
  stageCornerBottomRight: {right: 6},
  /* FX-2706：「下一页」在画布容器内上移 46px，避开右下角撤销/重做/删除（34px 高 + 6px 底距）。 */
  stageNextAbove: {position: 'absolute', right: 0, bottom: 46, width: 48, height: 48, zIndex: 12},
  stageMiniBtn: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  stageMiniBtnDanger: {borderColor: 'rgba(255,90,31,0.38)'},
  canvasSlot: {alignItems: 'center', justifyContent: 'center'},
  previewWaiting: {alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.12)'},
  brandRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center'},
  captionRow: {flexDirection: 'row', alignItems: 'center', gap: space.s, marginTop: space.s, marginBottom: space.m},
  captionDot: {width: 6, height: 6, borderRadius: 3, backgroundColor: colors.ok},
  canvasWrap: {alignItems: 'center', marginTop: 0},
  stageToolPill: {
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    width: 44,
    minHeight: 44,
    paddingHorizontal: 0,
    paddingVertical: 4,
    borderRadius: 12,
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  stageToolPillOn: {backgroundColor: colors.accentSoft, borderColor: colors.accent},
  gridLineV: {position: 'absolute', top: 0, bottom: 0, width: 1, backgroundColor: 'rgba(255,90,31,0.24)'},
  gridLineH: {position: 'absolute', left: 0, right: 0, height: 1, backgroundColor: 'rgba(255,90,31,0.24)'},
  /* FX-2669：旧拟真表键三件套已删（唯一形态 = components/StageNextButton）。 */
  /* FX-2698：安装准备进度浮层（与安装页发送进度同一条进度条样式）。 */
  installPrepOverlay: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    zIndex: 420,
    backgroundColor: 'rgba(0,0,0,0.62)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space.xl,
  },
  installPrepCard: {
    width: '100%',
    maxWidth: 340,
    backgroundColor: colors.panel,
    borderRadius: radius.xl,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    paddingHorizontal: space.l,
    paddingVertical: space.xl,
  },
  installPrepBar: {marginTop: space.l},
  installPrepPct: {marginTop: space.s, fontVariant: ['tabular-nums']},
  installPrepHint: {marginTop: space.s},
  installPrepError: {marginTop: space.m, lineHeight: 19},
  installPrepActions: {flexDirection: 'row', gap: space.s, marginTop: space.l},
  installPrepBtn: {flex: 1},
  /* FX-2695 / FX-2698：全屏摆位模式（对齐网页端 .fe-app.is-focus / #feFocusPad）。 */
  fsRoot: {position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, zIndex: 300, backgroundColor: colors.bg, justifyContent: 'space-between'},
  fsStage: {flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 0},
  fsPad: {
    marginHorizontal: 12,
    marginBottom: 8,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 12,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    backgroundColor: colors.panel,
    gap: 12,
  },
  fsHead: {flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44},
  fsHeadText: {flex: 1, minWidth: 0, gap: 2},
  fsWhat: {flexShrink: 1},
  fsReadout: {
    alignSelf: 'flex-start',
    fontVariant: ['tabular-nums'],
    backgroundColor: colors.panel2,
    borderRadius: radius.sm,
    paddingHorizontal: 8,
    paddingVertical: 3,
    overflow: 'hidden',
  },
  fsExitOuter: {flexShrink: 0},
  fsExitBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minHeight: 44,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.accent,
    backgroundColor: colors.accentSoft,
  },
  fsGroup: {gap: 6},
  fsGroupLabel: {paddingHorizontal: 2},
  fsSizeRow: {flexDirection: 'row', alignItems: 'center', gap: 8},
  fsSizeSlider: {flex: 1, minWidth: 0},
  fsSizeValue: {minWidth: 58, textAlign: 'right', fontVariant: ['tabular-nums']},
  fsSizeEmpty: {paddingHorizontal: 2},
  fsRow: {flexDirection: 'row', alignItems: 'stretch', gap: 8},
  fsCell: {flex: 1, minWidth: 0},
  fsGridBtn: {
    minHeight: 44,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    backgroundColor: colors.panel2,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  fsGlyph: {fontSize: 20, lineHeight: 24, includeFontPadding: false},
  fsActBtn: {
    minHeight: 48,
    paddingHorizontal: 6,
    paddingVertical: 6,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    backgroundColor: colors.panel2,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  fsActLabel: {textAlign: 'center'},
  fsActBtnOn: {borderColor: colors.accent, backgroundColor: colors.accentSoft},
  fsDeleteOuter: {width: '100%'},
  fsDeleteBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.err,
    backgroundColor: colors.panel2,
  },
  aodEmpty: {paddingHorizontal: space.screenPadding, paddingTop: space.l},
  aodMipNote: {paddingHorizontal: 12, paddingTop: 8, lineHeight: 17},
  publish: {paddingHorizontal: space.screenPadding, paddingTop: space.l, gap: space.s},
  summary: {marginBottom: space.s, lineHeight: 18},
  simHint: {marginTop: space.s},
  sim: {alignItems: 'center'},
  simToggle: {flexDirection: 'row', justifyContent: 'center', flexWrap: 'wrap'},
  simChip: {marginHorizontal: space.xs, marginBottom: space.xs},
  /* FX-2657：第 8 步预览模式 = 一条等宽分段开关（两个按钮同形同高、同一基线）。 */
  previewModeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    padding: 4,
    borderRadius: radius.pill,
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line2,
  },
  previewModeBtnOuter: {flex: 1, minWidth: 0},
  previewModeBtn: {
    minHeight: 46,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderRadius: radius.pill,
    backgroundColor: 'transparent',
  },
  previewModeBtnOn: {backgroundColor: colors.accent},
  randomFillBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.s,
    minHeight: 48,
    borderRadius: radius.pill,
    backgroundColor: colors.accent,
    paddingHorizontal: space.m,
  },
  quickCard: {
    gap: space.s,
    padding: space.m,
    borderRadius: radius.lg,
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line2,
  },
  quickTitle: {marginLeft: 2},
  timePresets: {flexDirection: 'row', justifyContent: 'center', flexWrap: 'wrap'},
  dateRow: {flexDirection: 'row', alignItems: 'center', flexWrap: 'nowrap', gap: 6, marginTop: space.xs},
  dateChipCell: {flex: 1, minWidth: 0},
  dateChip: {marginHorizontal: 0, paddingHorizontal: 4},
  dateLabel: {marginTop: space.xs},
  /* FX-2665：与品牌字同一行（固定 20 高小胶囊），不再另占一层 30 高提示槽。 */
  aodBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 20,
    paddingHorizontal: 8,
    borderRadius: radius.pill,
    backgroundColor: colors.text,
    flexShrink: 1,
  },
  aodBannerText: {flexShrink: 1},
  timeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: space.xs,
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
  publishBack: {width: 72, height: 36, alignItems: 'center', justifyContent: 'center'},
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
  footBtn: {minWidth: 96, height: 46},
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
