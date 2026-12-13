import {BackButton} from '../../ui/BackButton';
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import Animated, {runOnJS, useAnimatedScrollHandler, useAnimatedStyle, useSharedValue, withTiming} from 'react-native-reanimated';
import {
  Alert,
  BackHandler,
  Image,
  Modal,
  ScrollView,
  Share,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import {captureRef} from 'react-native-view-shot';
import {Gesture, GestureDetector} from 'react-native-gesture-handler';
import {pick, keepLocalCopy, isErrorWithCode, errorCodes} from '@react-native-documents/picker';
import RNFS from 'react-native-fs';
import {useFocusEffect, useNavigation, useRoute, type RouteProp} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {colors, radius, space} from '../../design/tokens';
import {motionEnabled, motionMs} from '../../design/motion';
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
import {listFonts, loadFontBytes, loadNativeFont, prepareDesignFonts, previewFontFamily, hasPreviewFont, type FontEntry} from '../../data/local/fonts';
import {decodeBase64} from '../../data/local/base64';
import {readOfficialFontFrames} from '../../data/remote/officialFonts';
import {OfficialFontPicker} from '../../components/OfficialFontPicker';
import {kv} from '../../data/local/kv';
import {compile, registerFont, renderDesignPreview, validationErrors, normalizeTargetId} from '../../engine/bridge';
import {buildWizardPayload} from './wizard/wizardPreview';
import {publishBin} from '../../data/remote/binPublish';
import {useStaticArtwork} from '../../components/StaticArtworkCapture';
import {bleSession} from '../../ble/session';
import {PublishActions} from '../publish/PublishActions';
import {DEFAULT_PUBLISH_MODEL, PUBLISH_MODELS, type PublishModel} from '../../domain/publishModels';
import {ModelStep, ElementsStep} from './panels/BasicSteps';
import {BackgroundStep} from './panels/BackgroundStep';
import {StyleStep} from './panels/StyleStep';
import {AodStep} from './panels/AodStep';
import {AodBackgroundStep} from './panels/AodBackgroundStep';
import {EditorCanvas} from './canvas/EditorCanvas';
import {CanvasStage} from './canvas/CanvasStage';
import {WatchCanvas} from './canvas/WatchCanvas';
import {
  createBlankDesign,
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
import {fixLayout, layoutIssues} from './wizard/layoutIssues';
import {beginDownloadProgress, endDownloadProgress, hideDownloadProgress, updateDownloadProgress} from '../../data/local/downloadProgress';
import {
  clearsAutoContrast,
  contrastDefaults,
  readWallpaperTone,
  recolorAutoLayers,
  withAutoContrast,
  type WallpaperTone,
} from './wizard/wallpaperTone';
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
 * 七步向导（与网页 face-wizard.js 同一套步骤 / 同一套硬闸）。
 *
 * 网页的规矩（2026-12-01 站长）：
 *   · 一页一页往下走；
 *   · 第 5 步也能回跳第 2 步换壁纸；
 *   · 只有第 1 步（必须有机型）和第 3 步（必须有时间）是硬闸。
 * App 这里不产生第二套数据：每一步改的都是同一个 EditorDesign，存下来的还是普通草稿。
 */
export function WizardScreen() {
  const nav = useNavigation<Nav>();
  const route = useRoute<RouteProp<RootStackParamList, 'Wizard'>>();
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const account = useAccount();
  const {width} = useWindowDimensions();

  const [design, setDesign] = useState<EditorDesign | null>(null);
  const [step, setStep] = useState<StepId>('model');
  const [selectedLight, setSelectedLight] = useState<string | null>(null);
  const [selectedAod, setSelectedAod] = useState<string | null>(null);
  const [history, setHistory] = useState<EditorDesign[]>([]);
  const [future, setFuture] = useState<EditorDesign[]>([]);

  const [busy, setBusy] = useState(false);
  const [busyStage, setBusyStage] = useState('');
  const [installed, setInstalled] = useState(false);
  const [compiledModel, setCompiledModel] = useState<PublishModel | null>(null);
  const [compiledBin, setCompiledBin] = useState<{bytes: Uint8Array; targetId: string; magic: string; sha256: string} | null>(null);
  const [publishing, setPublishing] = useState(false);
  /* FX-2237aq：最后一步先只做「模拟」，点右下角「发布」才切到发布页（同一屏两态）。 */
  const [publishOpen, setPublishOpen] = useState(false);
  /* FX-2237ac：测试页的模拟状态放到页面级 —— 圆形预览固定在顶部，下面的控件单独滚动。 */
  const [simAod, setSimAod] = useState(false);
  const [simMinutes, setSimMinutes] = useState(10 * 60 + 24);
  const [simSceneId, setSimSceneId] = useState('daily');
  const [simRandomValues, setSimRandomValues] = useState<Record<string, number> | null>(null);
  const [handles, setHandles] = useState(true);
  const [nowText, setNowText] = useState(() => fmtTime(new Date().getHours() * 60 + new Date().getMinutes()));
  const [fontOpen, setFontOpen] = useState(false);
  const [fonts, setFonts] = useState<FontEntry[]>([]);
  const [fontsLoading, setFontsLoading] = useState(false);
  const [fontProgress, setFontProgress] = useState<Record<string, number | null>>({});
  const [fontApplying, setFontApplying] = useState('');
  const [officialFontOpen, setOfficialFontOpen] = useState(false);
  const [fontScope, setFontScope] = useState<'light' | 'aod'>('light');
  /* FX-2237：壁纸明暗（自动配色）与「上一次的壁纸签名」，换壁纸时重算。 */
  const [wallpaperTone, setWallpaperTone] = useState<WallpaperTone>('dark');

  const canvasRef = useRef<View | null>(null);
  const staticArt = useStaticArtwork(design);
  const latest = useRef<{design: EditorDesign | null; step: StepId}>({design: null, step: 'model'});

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
      const id = route.params?.designId;
      /* FX-2237u：官方导入的简易工程先吃内存，超大字体帧/背景不必等 AsyncStorage。 */
      const pending = id ? takePendingSimpleDesign(id) : null;
      mark('wizard:load:getDraft');
      const draft = pending ? null : (id ? await getDraft(id).catch(() => null) : null);
      const tooBig = takeDraftTooBig();
      mark('wizard:load:draft-ok');
      const baseRaw = pending ?? draft?.design ?? createBlankDesign(bleSession.connected?.target?.id);
      /* 官方导入的草稿 targetId 可能是 W336 这类硬件码，先收敛成 App 的机型 id。 */
      const base = {...baseRaw, targetId: normalizeTargetId(baseRaw.targetId)};
      if (!alive) return;
      setDesign(base);
      mark('wizard:load:ok');
      const wanted = (route.params?.startStep || (pending ? 'style' : draft?.wizardStep) || 'model') as StepId;
      setStep(WIZARD_STEPS.some(s => s.id === wanted) ? wanted : 'model');
      /* FX-2237bc：旧版存法的超大草稿读不出来 —— 明确说一句，别让人以为稿丢了。 */
      if (tooBig) toast.show('这份草稿是旧版存法、太大读不出来，请重新导入一次', 'err');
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

  useEffect(() => {
    const timer = setInterval(() => {
      const d = new Date();
      setNowText(fmtTime(d.getHours() * 60 + d.getMinutes()));
    }, 30000);
    return () => clearInterval(timer);
  }, []);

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


  /* ---------------- 自动存草稿（含离开页面时补存） ---------------- */
  useEffect(() => {
    if (!design) return;
    /* FX-2237bh：拖滑块/打字时不要每 450ms 就整份序列化一次，900ms 足够「几乎不丢」。 */
    const timer = setTimeout(() => {
      void saveDraft(draftOf(design, step)).catch(() => {});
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

  const persistDraft = useCallback(
    async (notify = false) => {
      if (!design) return;
      await saveDraft(draftOf(design, step));
      if (notify) toast.show('已保存到草稿', 'ok');
    },
    [design, step, toast],
  );

  /* ---------------- 编辑：统一走这一份数据 ---------------- */
  const commit = useCallback(
    (next: EditorDesign) => {
      if (design) {
        setHistory(h => [...h, design].slice(-HISTORY));
        setFuture([]);
      }
      setDesign({...next, updatedAt: new Date().toISOString()});
    },
    [design],
  );

  const patchDesign = useCallback(
    (patch: Partial<EditorDesign>) => {
      if (!design) return;
      setHistory(h => [...h, design].slice(-HISTORY));
      setFuture([]);
      setDesign({...design, ...patch, updatedAt: new Date().toISOString()});
    },
    [design],
  );

  const patchLayer = useCallback(
    (id: string, patch: Partial<Layer>, scope: 'light' | 'aod', record: boolean) => {
      if (!design) return;
      /* FX-2237：手动改颜色/阴影 ⇒ 这一层退出「自动对比色」，换壁纸不再覆盖它（网页同一规则）。 */
      const nextPatch = !('autoContrast' in patch) && clearsAutoContrast(patch)
        ? {...patch, autoContrast: false}
        : patch;
      if (record) {
        setHistory(h => [...h, design].slice(-HISTORY));
        setFuture([]);
      }
      const apply = (layers: Layer[]) => layers.map(l => (l.id === id ? {...l, ...nextPatch} : l));
      setDesign(
        scope === 'aod'
          ? {...design, aod: {...design.aod, layers: apply(design.aod.layers)}, updatedAt: new Date().toISOString()}
          : {...design, layers: apply(design.layers), updatedAt: new Date().toISOString()},
      );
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
      commit({...design, layers: design.layers.filter(l => l.id !== id)});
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
    const layer = {
      ...makeLayer(kind, design.aod.layers.length + 1),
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
        nav.goBack();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [publishOpen, nav]);

  /* ---------------- 步骤与硬闸 ---------------- */
  const target = design ? targetById(design.targetId) : null;
  const mip = Boolean(target?.mip);
  const steps = useMemo(() => visibleSteps(mip), [mip]);
  const stepIds = steps.map(s => s.id);
  const at = Math.max(0, stepIds.indexOf(step));
  const current = steps[at] ?? steps[0];
  const index = at + 1;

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
    setStep(id);
    if (id === 'style' && design && !selectedLight) setSelectedLight(design.layers[0]?.id ?? null);
    if (id === 'aodStyle' && design && !selectedAod) setSelectedAod(design.aod.layers[0]?.id ?? null);
  };

  const next = nextStepId(step, mip, 1);
  const prev = nextStepId(step, mip, -1);
  const allOk = check(step).ok;

  /* 画布边长：元素/样式步更小（给左右动作按钮留位置）。只依赖宽度与步骤。 */
  const canvasSize = Math.min(
    width - space.screenPadding * 2 - space.m,
    ['elements', 'style', 'aodElements', 'aodStyle'].includes(step) ? 236 : 280,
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
            /* 1 倍时没有行程：先补到 1.2，保证「一上手就能拖」。 */
            if (photoZoom.value <= 1.02) photoZoom.value = withTiming(1.2, {duration: motionMs(160)});
            photoBaseX.value = photoX.value;
            photoBaseY.value = photoY.value;
            photoBaseZ.value = Math.max(1.2, photoZoom.value);
          })
          .onUpdate(e => {
            const size = Math.max(1, canvasSizeSV.value);
            const lim = Math.max(0, (photoBaseZ.value - 1) / 2);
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
            const z = Math.min(2.25, Math.max(1, photoBaseZ.value * e.scale));
            photoZoom.value = z;
            const lim = Math.max(0, (z - 1) / 2);
            photoX.value = Math.min(lim, Math.max(-lim, photoBaseX.value));
            photoY.value = Math.min(lim, Math.max(-lim, photoBaseY.value));
          })
          .onEnd(() => {
            photoDragging.value = 0;
            runOnJS(commitPhoto)(photoX.value, photoY.value, photoZoom.value);
          }),
      ),
    [commitPhoto, photoEnabled, photoBaseX, photoBaseY, photoBaseZ, photoDragging, photoX, photoY, photoZoom],
  );

  /* 拖动中的照片：整张贴到圆形画布里，跟手的是它，不是整块 SVG。
     FX-2237aw：worklet 里出错在 iOS 上会跨 JSI 直接 abort，这里兜一层（出错就退回不动）。 */
  const photoStyle = useAnimatedStyle(() => {
    try {
      const size = canvasSizeSV.value;
      const side = size * photoZoom.value;
      return {
        position: 'absolute' as const,
        width: side,
        height: side,
        left: (size - side) / 2 + photoX.value * size,
        top: (size - side) / 2 + photoY.value * size,
      };
    } catch {
      return {};
    }
  });

  /* ---------------- 编译 / 导出 / 安装 / 发布 ---------------- */
  const compileCurrent = async (model?: PublishModel | null): Promise<{bytes: Uint8Array; sha256: string; magic: string}> => {
    if (!design) throw new Error('没有设计稿');
    const targetId = model?.targetId || design.targetId;
    await prepareDesignFonts(design, () => {});
    beginDownloadProgress('正在打包表盘…', null);
    try {
      const result = await compile({...design, targetId}, targetId, (ratio, stage) =>
        updateDownloadProgress(ratio, stage || '正在打包表盘…'),
      );
      await files.savePackage(design.id, result.bytes);
      await kv.set(`package:target:${design.id}`, targetId);
      endDownloadProgress();
      setCompiledBin({bytes: result.bytes, targetId, magic: result.magic, sha256: result.sha256});
      if (model) setCompiledModel(model);
      return result;
    } catch (error) {
      hideDownloadProgress();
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

  const install = async () => {
    if (!design) return;
    setBusy(true);
    setBusyStage('正在编译…');
    try {
      await compileCurrent(compiledModel);
      setBusyStage('正在准备发送…');
      await persistDraft(false);
      /* FX-2197：安装屏要拿这张封面当「表盘背景」；画布还在，顺手截一张。 */
      const cover = await captureCover();
      nav.navigate('Install', {
        designId: design.id,
        name: design.name,
        coverUrl: cover ? `data:image/png;base64,${cover}` : undefined,
      });
    } catch (e) {
      toast.show(e instanceof Error ? `没有准备成功：${e.message}` : '没有准备成功', 'err');
    } finally {
      setBusy(false);
      setBusyStage('');
    }
  };

  const captureCover = async (): Promise<string | undefined> => {
    if (!canvasRef.current) return undefined;
    try {
      return await captureRef(canvasRef, {format: 'png', quality: 1, result: 'base64'});
    } catch {
      return undefined;
    }
  };

  const publishAll = async (meta: {name: string; author: string; description: string}) => {
    if (!design) return;
    if (!account.user) {
      openLoginPrompt('上传到社区需要登录引力号');
      return;
    }
    const name = (meta.name || design.name).trim();
    if (!name) {
      toast.show('请填写表盘名称', 'normal');
      return;
    }
    setPublishing(true);
    try {
      /* FX-2237ah：与完整编辑器同一套上传/发布系统 —— 本地编译好的 BIN 直接走 publish-bin，
         不再走另一条 publish-design/服务端重编链。 */
      if (!compiledBin) throw new Error('先点「确认，为…编译」');
      const coverDataUrl = await captureCover();
      const out = await publishBin({
        name,
        authorName: meta.author,
        description: meta.description,
        targetId: compiledBin.targetId,
        bytes: compiledBin.bytes,
        coverDataUrl: coverDataUrl ? `data:image/png;base64,${coverDataUrl}` : undefined,
      });
      toast.show(out.message, 'ok');
      await persistDraft(false);
    } catch (e) {
      toast.show(e instanceof Error ? `上传失败：${e.message}` : '上传失败', 'err');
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
  const [previewUri, setPreviewUri] = useState<string | null>(null);
  const previewSeq = useRef(0);
  const previewRetry = useRef<ReturnType<typeof setTimeout> | null>(null);
  const aodStep = step === 'aodBackground' || step === 'aodElements' || step === 'aodStyle' || (step === 'publish' && simAod);
  const editingLayer = step === 'style' || step === 'elements' ? selectedLight : step === 'aodStyle' || step === 'aodElements' ? selectedAod : null;
  const previewKey = [
    design ? 'd' : 'null',
    design?.id ?? '',
    design?.updatedAt ?? '',
    design?.layers?.length ?? 0,
    step,
    aodStep ? 'aod' : 'bright',
    editingLayer ?? '',
    canvasSize,
  ].join('|');
  useEffect(() => {
    if (!design) return;
    let alive = true;
    const seq = ++previewSeq.current;
    const timer = setTimeout(() => {
      const attempt = (n: number) => {
        void buildWizardPayload(design, canvasSize * 2, {
          excludeLayerId: editingLayer,
          dropBackground: step === 'background',
          aod: aodStep,
        })
          .then(async built => {
            if (!built || !alive || seq !== previewSeq.current) return;
            const out = await renderDesignPreview(built.payload);
            if (!alive || seq !== previewSeq.current) return;
            setPreviewUri(out.dataUrl);
          })
          .catch(() => {
            if (!alive || seq !== previewSeq.current) return;
            if (n < 3) {
              previewRetry.current = setTimeout(() => attempt(n + 1), 600 * (n + 1));
              return;
            }
            setPreviewUri(null);
          });
      };
      attempt(0);
    }, 160);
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

  /* FX-2237bu：滚动 → 预览收缩（与完整编辑器一致：UI 线程驱动、不 setState）。 */
  const collapse = useSharedValue(0);
  const onWizardScroll = useAnimatedScrollHandler(event => {
    const y = event.contentOffset.y;
    collapse.value = Math.min(1, Math.max(0, (y - 20) / 90));
  });
  const wizardPreviewBox = useAnimatedStyle(() => {
    const side = canvasSize * (1 - 0.45 * collapse.value);
    return {width: side, height: side};
  });
  const wizardPreviewScale = useAnimatedStyle(() => ({
    transform: [{scale: 1 - 0.45 * collapse.value}],
  }));

  if (!design || !current) {
    return (
      <View style={styles.loading}>
        <Text variant="caption" color="muted">
          正在打开设计稿…
        </Text>
      </View>
    );
  }

  const errors = validationErrors(design);
  const simScene = SIMULATION_SCENES.find((s: {id: string}) => s.id === simSceneId);
  const simValues = simRandomValues ?? (simScene
    ? {
        battery: simScene.battery,
        steps: simScene.steps,
        heart: simScene.values?.heartRate,
        calories: 620,
        progress: 60,
      }
    : undefined);
  const showCanvas = true;

  return (
    <View style={styles.root}>
      {staticArt.node}
      <View style={[styles.header, {paddingTop: insets.top + space.s}]}>
        <BackButton
          onPress={() => {
            if (route.params?.fromCreate) nav.navigate('Tabs', {screen: 'Create'});
            else nav.goBack();
          }}
        />
        <View style={styles.headTitle}>
          <Text variant="secondary" weight="700" numberOfLines={1}>
            {design.name}
          </Text>
        </View>
        {/* FX-2237at：与网页端一致 —— 撤销 / 重做放在顶栏，随时能点。 */}
        <Pressable
          onPress={undo}
          disabled={!history.length}
          accessibilityLabel="撤销"
          scaleTo={0.9}
          style={[styles.headCircle, !history.length && styles.headDisabled]}>
          <Icon name="undo" size={18} color="text" />
        </Pressable>
        <Pressable
          onPress={redo}
          disabled={!future.length}
          accessibilityLabel="重做"
          scaleTo={0.9}
          style={[styles.headCircle, !future.length && styles.headDisabled]}>
          <Icon name="redo" size={18} color="text" />
        </Pressable>
        <Pressable
          onPress={() => void persistDraft(true)}
          accessibilityLabel="保存草稿（每次编辑都会自动保存）"
          scaleTo={0.94}
          style={styles.saveBtn}>
          <Text variant="label" weight="600" color="accent">
            保存
          </Text>
        </Pressable>
      </View>

      {showCanvas ? (
        <View style={styles.stage}>
          <View style={styles.brandRow}>
            <Text variant="label" weight="700" color="accent">
              高驰表盘 · 引力表盘
            </Text>
            <Text variant="label" color="muted2">
              微信公众号 引力表盘
            </Text>
          </View>
          <Animated.View style={[styles.canvasSlot, wizardPreviewBox]}>
            <Animated.View style={[{width: canvasSize, height: canvasSize}, wizardPreviewScale]}>
              <GestureDetector gesture={photoGesture}>
                <View
                  collapsable={step === 'publish'}
                  ref={step === 'publish' ? (canvasRef as React.RefObject<View>) : undefined}
                  style={[styles.canvasWrap, {width: canvasSize, height: canvasSize, borderRadius: canvasSize / 2, overflow: 'hidden'}]}>
              {/* FX-2237bb：画布改成「分步挂载」——上次挂画布崩过就默认不自动挂（见 canvasStage.ts）。 */}
              <CanvasStage size={canvasSize}>
              {previewUri ? (
                <Image source={{uri: previewUri}} style={StyleSheet.absoluteFillObject} resizeMode="contain" fadeDuration={0} />
              ) : null}
              {step === 'style' || step === 'elements' ? (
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
                    /* 有引擎底图时，叠加层只画被选中的那一层（否则会重影）。 */
                    onlyLayerId={previewUri ? selectedLight : null}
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
              ) : step === 'background' && design.backgroundImage ? (
                <>
                  {/* FX-2206：底图交给 UI 线程的 Animated.Image，拖的时候整张跟着手指走。
                      FX-2237bu：有引擎底图时，那张图本身已去掉照片（dropBackground），这里仍叠照片。 */}
                  {previewUri ? null : (
                    <WatchCanvas design={{...design, backgroundImage: undefined}} size={canvasSize} flat />
                  )}
                  <View pointerEvents="none" style={[StyleSheet.absoluteFillObject, {borderRadius: canvasSize / 2, overflow: 'hidden'}]}>
                    <Animated.Image
                      source={{uri: design.backgroundImage}}
                      resizeMode="cover"
                      style={photoStyle}
                    />
                  </View>
                </>
              ) : previewUri ? null : (
                <WatchCanvas
                  design={design}
                  size={canvasSize}
                  aod={step === 'publish' ? simAod : step === 'aodBackground' || step === 'aodElements' || step === 'aodStyle'}
                  time={step === 'publish' ? fmtTime(simMinutes) : undefined}
                  values={step === 'publish' ? simValues : undefined}
                  selectedId={step === 'aodStyle' ? selectedAod : undefined}
                  flat
                />
              )}
              </CanvasStage>
                </View>
              </GestureDetector>
            </Animated.View>
          </Animated.View>
          <View style={styles.captionRow}>
            <Text variant="caption" weight="600">
              {design.name}
            </Text>
            <View style={styles.captionDot} />
            <Text variant="label" color="muted2">
              {design.layers.length} 元素 · {nowText}
            </Text>
          </View>
        </View>
      ) : null}

      {/* FX-2237bd：这里原来是 reanimated 的 `<Animated.ScrollView>`——
          全仓库只有「简易编辑器 / 完整编辑器」用了它，而这两个页面正是**一进去就闪退**的页面。
          滚动回调本来就是普通 JS（只切两档），换成原生 ScrollView 行为完全一致，
          但不再让 reanimated 在挂载时注册 UI 线程的滚动事件（那条链出错是跨 JSI 直接 abort，
          JS 层一条日志都留不下，和 .ips 里的 `throwPendingError ← DisplayLink` 对得上）。 */}
      <Animated.ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.body}
        showsVerticalScrollIndicator={false}
        onScroll={onWizardScroll}
        scrollEventThrottle={16}
        keyboardShouldPersistTaps="handled">
        <View style={styles.rail}>
          {steps.map((s, i) => {
            const canJump = i <= at || allOk;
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
            <Text variant="label" color="muted2">
              第 {index} / {steps.length} 步
            </Text>
          </View>
          <View style={styles.stepHeadActions}>
            {['elements', 'style', 'aodElements', 'aodStyle'].includes(step) ? (
            <Pressable onPress={() => setHandles(v => !v)} scaleTo={0.94} style={styles.handlesBtn}>
              <Text variant="label" weight="600" color="muted">
                {handles ? '隐藏把手' : '显示把手'}
              </Text>
            </Pressable>
            ) : null}
            <Pressable
              onPress={undo}
              disabled={!history.length}
              scaleTo={0.9}
              style={[styles.headCircle, !history.length && styles.headCircleOff]}>
              <Icon name="undo" size={16} color={history.length ? 'text' : 'muted2'} />
            </Pressable>
            <Pressable
              onPress={redo}
              disabled={!future.length}
              scaleTo={0.9}
              style={[styles.headCircle, !future.length && styles.headCircleOff]}>
              <Icon name="redo" size={16} color={future.length ? 'text' : 'muted2'} />
            </Pressable>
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
            layoutProblems={layoutIssues(design, 'light').count}
            onFixLayout={() => commit(fixLayout(design, 'light'))}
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
            onChange={patch => patchDesign({aod: {...design.aod, ...patch}})}
            onAddAodLayer={addAodLayer}
            onSelect={setSelectedAod}
            onDelete={id => removeLayer('aod', id)}
            mip={mip}
          />
        ) : null}
        {step === 'aodStyle' ? (
          design.aod.mode === 'follow' || !design.aod.layers.length ? (
            <View style={styles.aodEmpty}>
              <Text variant="caption" color="muted">
                当前是「跟随亮屏」：息屏没有独立元素，样式直接跟亮屏走。
              </Text>
              <Button
                label="改为自定义息屏"
                variant="secondary"
                size="small"
                onPress={() => {
                  const layer = makeLayer('time', 1);
                  commit({...design, aod: {...design.aod, mode: 'custom', layers: [layer]}});
                  setSelectedAod(layer.id);
                }}
                style={styles.gapSmall}
              />
            </View>
          ) : (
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
              layoutProblems={layoutIssues(design, 'aod').count}
              onFixLayout={() => commit(fixLayout(design, 'aod'))}
            />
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
      </Animated.ScrollView>

      <View style={[styles.footer, {paddingBottom: Math.max(insets.bottom, space.m)}]}>
        {prev ? (
          <Button label="上一步" variant="secondary" size="small" onPress={() => go(prev)} style={styles.footBtn} />
        ) : (
          <View style={styles.footBtn} />
        )}
        <View style={styles.footGrow} />
        {step === 'publish' ? (
          <Button
            label="发布"
            size="small"
            onPress={() => {
              const verdict = check(step);
              if (!verdict.ok) {
                toast.show(verdict.message, 'err');
                return;
              }
              setPublishOpen(true);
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
      </View>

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
              发布
            </Text>
            <View style={styles.publishBack} />
          </View>
          <ScrollView
            contentContainerStyle={{paddingBottom: insets.bottom + 28}}
            showsVerticalScrollIndicator={false}>
            <PublishActions
              initialModel={PUBLISH_MODELS.find(item => item.targetId === bleSession.connected?.target?.id) ?? DEFAULT_PUBLISH_MODEL}
              compiled={compiledModel ? {label: `已为 ${compiledModel.label}（${compiledModel.resolution}px）编译`} : null}
              installed={installed}
              busy={busy ? 'compile' : publishing ? 'publish' : ''}
              message={busyStage}
              canPublish={Boolean(account.user)}
              defaultName={design.name}
              onLogin={() => openLoginPrompt('上传到社区需要登录引力号')}
              onCompile={model => {
                if (errors.length) {
                  toast.show(errors[0], 'err');
                  return;
                }
                changeModel({targetId: model.targetId});
                setCompiledModel(null);
                setBusy(true);
                setBusyStage(`正在为 ${model.label} 编译…`);
                void compileCurrent(model)
                  .then(() => toast.show(`已为 ${model.label} 编译`, 'ok'))
                  .catch(e => toast.show(e instanceof Error ? `编译失败：${e.message}` : '编译失败', 'err'))
                  .finally(() => {
                    setBusy(false);
                    setBusyStage('');
                  });
              }}
              onInstall={() => {
                if (errors.length) {
                  toast.show(errors[0], 'err');
                  return;
                }
                void install();
              }}
              onPublish={(model, meta) => {
                changeModel({targetId: model.targetId});
                void publishAll(meta);
              }}
              onShare={url => void Share.share({message: url, url})}
            />
          </ScrollView>
        </View>
      </Modal>

      <OfficialFontPicker
        visible={officialFontOpen}
        onClose={() => setOfficialFontOpen(false)}
        onPick={applyOfficialFontToLayer}
        onLogin={() => openLoginPrompt('官方字模需要登录引力号')}
      />

      <Sheet visible={fontOpen} onClose={() => setFontOpen(false)} heightRatio={0.72}>
        <View style={styles.sheetBody}>
          <Text variant="headline" weight="700" style={styles.sheetTitle}>
            选择字体
          </Text>
          <Text variant="caption" color="muted" style={styles.sheetHint}>
            与完整编辑器同一份字体库；官方字模点下面的「官方字库」。
          </Text>
          <ScrollView style={styles.fontList} showsVerticalScrollIndicator={false}>
            {fonts.map(f => (
              <Pressable
                key={f.id}
                disabled={Boolean(fontApplying)}
                onPress={() => void applyOpenFont(f, fontScope)}
                style={[styles.fontItem, fontApplying === f.id && styles.fontItemOn]}>
                <Text variant="secondary" weight="600" style={{fontFamily: previewFontFamily(f.family)}}>
                  {f.nameZh}
                </Text>
                <Text variant="label" color="muted2">
                  {(f.categories || []).join(' · ')}
                </Text>
                <Text variant="body" style={{fontFamily: previewFontFamily(f.family), fontSize: 22}}>
                  10:08
                </Text>
                {/* FX-2237ab：下载进度就画在这套字体下面；下载完才真正应用。 */}
                {fontProgress[f.id] !== undefined ? (
                  <View style={styles.fontProgressBox}>
                    <View style={styles.fontProgressTrack}>
                      <View
                        style={[
                          styles.fontProgressFill,
                          {width: `${Math.round((fontProgress[f.id] ?? 0) * 100)}%`},
                        ]}
                      />
                    </View>
                    <Text variant="label" color="muted2">
                      {fontApplying === f.id
                        ? `下载中 ${Math.round((fontProgress[f.id] ?? 0) * 100)}%`
                        : '准备中…'}
                    </Text>
                  </View>
                ) : null}
              </Pressable>
            ))}
            {fontsLoading ? (
              <View style={styles.fontLoadBox}>
                <Text variant="caption" color="muted2">正在读取字体库…</Text>
                <View style={styles.fontLoadTrack}>
                  <View style={styles.fontLoadFill} />
                </View>
              </View>
            ) : null}
            {!fontsLoading && !fonts.length ? (
              <Text variant="caption" color="muted2">
                还没有可用字体；联网后会从字体库加载。
              </Text>
            ) : null}
          </ScrollView>
          <Button
            label="清除字体（跟随内置）"
            variant="secondary"
            full
            onPress={() => {
              const targetId = fontScope === 'aod' ? selectedAod : selectedLight;
              if (targetId) {
                patchLayer(targetId, {fontFamily: undefined, fontFile: undefined}, fontScope, true);
              }
              setFontOpen(false);
            }}
          />
        </View>
      </Sheet>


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
      <View style={styles.simToggle}>
        {(['light', 'aod'] as const).map(k => (
          <Chip
            key={k}
            label={k === 'light' ? '亮屏' : '息屏'}
            selected={aod === (k === 'aod')}
            onPress={() => {
              setAod(k === 'aod');
            }}
            style={styles.simChip}
          />
        ))}
        <Chip
          label="随机填充"
          onPress={() => {
            setSceneId('');
            setMinutes(Math.floor(Math.random() * 1440));
            setRandomValues({
              battery: 5 + Math.floor(Math.random() * 96),
              steps: Math.floor(Math.random() * 30000),
              heart: 55 + Math.floor(Math.random() * 90),
              calories: Math.floor(Math.random() * 2000),
              progress: Math.floor(Math.random() * 101),
            });
          }}
          style={styles.simChip}
        />
      </View>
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
  headTitle: {flex: 1, alignItems: 'center', marginHorizontal: space.s},
  headDisabled: {opacity: 0.35},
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
  simToggle: {flexDirection: 'row', justifyContent: 'center', marginTop: space.m},
  simChip: {marginHorizontal: space.xs},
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
