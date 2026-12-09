/**
 * EditorTabs.tsx — 编辑器的「功能页签」（对齐参考 App 的功能项，排版用我们自己的）
 *
 * 页签顺序：排列 / 添加 / 从模板开始 / 时钟 / 背景 / 颜色 / 日期 / 实时数据 / 手表状态 / 图标 / 常亮显示
 * 每个页签只做两件事：展示当前值、通过 `useProEditor` 写模型（一条操作 = 一步撤销）。
 */
import React, {useCallback, useEffect, useState} from 'react';
import {Image, ScrollView, StyleSheet, Switch, TextInput, View} from 'react-native';
import Slider from '@react-native-community/slider';
import {launchImageLibrary} from 'react-native-image-picker';
import {pick, keepLocalCopy, isErrorWithCode, errorCodes} from '@react-native-documents/picker';
import {colors, radius, space} from '../../../design/tokens';
import {useNavigation} from '@react-navigation/native';
import {Pressable} from '../../../ui/Pressable';
import {Text} from '../../../ui/Text';
import {FONT_PRESETS} from '../../../../../src/watchfaces/editor/FontPresets.mjs';
import {CLOCK_STYLES} from '../../../../../src/watchfaces/editor/EditorClock.mjs';
import {THEME_ROLES} from '../../../../../src/watchfaces/editor/DesignTheme.mjs';
import {DESIGN_CHART_PAGES, DESIGN_CHART_SOURCES} from '../../../../../src/watchfaces/editor/DesignComponentDefaults.mjs';
import {MAX_ANIMATION_FRAMES} from '../../../../../src/watchfaces/editor/AnimationModel.mjs';
import {WeightSlider} from '../ui/WeightSlider';
import type {ProEditor} from '../useProEditor';
import {buildScene, createBlankProject} from '../../../editor-core';
import {buildTemplate} from '../../../../../src/watchfaces/editor/EditorTemplates.mjs';
import {ProCanvas} from '../ProCanvas';
import {IconGlyph} from '../IconGlyph';
import {FACE_ICONS, getIconPaint} from '../../../../../src/watchfaces/editor/FaceIconCatalog.mjs';
import {listFonts, previewFontFamily, type FontEntry} from '../../../data/local/fonts';
import {fetchOfficialIcons, type OfficialIcon} from '../../../data/remote/iconLibrary';
import {API_BASE} from '../../../data/remote/RemoteMarketRepository';
import {listOfficialFonts, type OfficialFontItem} from '../../../data/remote/officialFonts';
import {corosUserStatus} from '../../../data/remote/corosAccount';
import {CorosLoginModal} from '../ui/CorosLoginModal';
import {
  importOfficialTemplate,
  listOfficialTemplates,
  previewOf,
  type OfficialCatalog,
  type OfficialTemplate,
} from '../../../data/remote/officialTemplates';

export type EditorTabId =
  | 'arrange'
  | 'add'
  | 'template'
  | 'clock'
  | 'background'
  | 'colors'
  | 'date'
  | 'live'
  | 'status'
  | 'icons'
  | 'chart'
  | 'anim'
  | 'aod';

export const EDITOR_TABS: {id: EditorTabId; label: string}[] = [
  {id: 'arrange', label: '排列'},
  {id: 'add', label: '添加'},
  {id: 'template', label: '从模板开始'},
  {id: 'clock', label: '时钟'},
  {id: 'background', label: '背景'},
  {id: 'colors', label: '颜色'},
  {id: 'date', label: '日期'},
  {id: 'live', label: '实时数据'},
  {id: 'status', label: '手表状态'},
  {id: 'icons', label: '图标'},
  {id: 'chart', label: '图表页'},
  {id: 'anim', label: '动画'},
  {id: 'aod', label: '常亮显示'},
];

const BG_COLORS = ['#000000', '#0E1A16', '#0B1220', '#141414', '#F4EFE6', '#E9E2D5', '#3A2A1E', '#6B1F1F', '#1F3A5F', '#123B34'];
const THEME_PRESETS: {label: string; rows: string[][]}[] = [
  {label: '深绿', rows: [['#0E1A16', '#123B34', '#6FE3A8', '#F4EFE6']]},
  {label: '夜蓝', rows: [['#0B1220', '#1F3A5F', '#7FB2FF', '#F4EFE6']]},
  {label: '暖纸', rows: [['#F4EFE6', '#E9E2D5', '#C9844F', '#171311']]},
  {label: '酒红', rows: [['#1A0D0D', '#6B1F1F', '#FF8A4D', '#F4EFE6']]},
  {label: '黑白', rows: [['#000000', '#141414', '#FFFFFF', '#BDB2A9']]},
];
const ROLE_ROWS: {role: string; label: string}[] = [
  {role: 'Face', label: '表盘颜色'},
  {role: 'Clock', label: '时间颜色'},
  {role: 'Date', label: '日期颜色'},
  {role: 'Live data', label: '实时数据'},
  {role: 'Icon', label: '图标颜色'},
];
const HEALTH_METRICS: {metric: string; label: string}[] = [
  {metric: 'heartRate', label: '心率'},
  {metric: 'steps', label: '步数'},
  {metric: 'kcal', label: '卡路里'},
  {metric: 'exercise', label: '锻炼时长'},
  {metric: 'stress', label: '压力'},
  {metric: 'stamina', label: '体能'},
  {metric: 'sleepScore', label: '睡眠评分'},
];
const TRAIN_METRICS: {metric: string; label: string}[] = [
  {metric: 'todayRun', label: '今日跑步'},
  {metric: 'todayBike', label: '今日骑行'},
  {metric: 'todaySwim', label: '今日游泳'},
  {metric: 'todayElev', label: '今日爬升'},
  {metric: 'weekRun', label: '本周跑步'},
  {metric: 'weekBike', label: '本周骑行'},
];
const DATE_LANGS: {id: string; label: string}[] = [
  {id: 'english', label: '英'},
  {id: 'chinese', label: '简'},
  {id: 'chinese_tw', label: '繁'},
  {id: 'germany', label: '德'},
  {id: 'spanish', label: '西'},
  {id: 'french', label: '法'},
  {id: 'japanese', label: '日'},
  {id: 'korean', label: '韩'},
  {id: 'russian', label: '俄'},
  {id: 'thai', label: '泰'},
  {id: 'polish', label: '波'},
  {id: 'portugal', label: '葡'},
  {id: 'italian', label: '意'},
];

function Chip({label, active, onPress, icon}: {label: string; active?: boolean; onPress: () => void; icon?: string}) {

  return (
    <Pressable onPress={onPress} style={[styles.chip, active && styles.chipOn]}>
      <Text variant="caption" weight={active ? '800' : '600'} color={active ? 'accent' : 'text'}>
        {icon ? `${icon} ` : ''}
        {label}
      </Text>
    </Pressable>
  );
}

/** 内置模板缩略图：直接跑 scene（和主画布同一套几何）。 */
function BuiltInTemplateThumb({templateId}: {templateId: string}) {
  const scene = React.useMemo(() => {
    const built = buildTemplate(templateId as any, {name: "preview", seed: 1});
    if (!built?.design) return null;
    try {
      const project = createBlankProject({design: built.design});
      return buildScene(project, {target: 120, withImages: false});
    } catch {
      return null;
    }
  }, [templateId]);
  if (!scene) return null;
  return (
    <View pointerEvents="none">
      <ProCanvas scene={scene} size={92} selectedId={null} zoom={1} onSelect={() => {}} onDragEnd={() => {}} onZoom={() => {}} />
    </View>
  );
}

function Card({title, hint, children}: {title?: string; hint?: string; children: React.ReactNode}) {
  return (
    <View style={styles.card}>
      {title ? (
        <Text variant="secondary" weight="800">
          {title}
        </Text>
      ) : null}
      {hint ? (
        <Text variant="label" color="muted2" style={styles.cardHint}>
          {hint}
        </Text>
      ) : null}
      <View style={styles.cardBody}>{children}</View>
    </View>
  );
}

export function EditorTabs({editor, tab, onChangeTab}: {editor: ProEditor; tab: EditorTabId; onChangeTab: (id: EditorTabId) => void}) {
  const time = editor.timeComponent();
  const component = editor.selectedLayer ? editor.findLayer(editor.selectedLayer.id)?.component ?? null : null;
  const style = component?.style ?? {};
  const background = (editor.project.design.background ?? {}) as Record<string, any>;
  const gradient = background.gradient ?? null;
  const dateComponent = (editor.project.design.components ?? []).find((item: any) => item.type === 'date');
  const [busyPhoto, setBusyPhoto] = useState(false);
  const nav = useNavigation<any>();
  /* 官方模板：与网页同一个服务端目录（需要登录会员）。 */
  const [officialCatalog, setOfficialCatalog] = useState<OfficialCatalog>('editable');
  const [officialLoading, setOfficialLoading] = useState(false);
  const [officialError, setOfficialError] = useState('');
  const [officialNeedLogin, setOfficialNeedLogin] = useState(false);
  const [officialCached, setOfficialCached] = useState(false);
  const [officialItems, setOfficialItems] = useState<OfficialTemplate[]>([]);
  const [officialPreviews, setOfficialPreviews] = useState<Record<string, string>>({});
  const [officialLoaded, setOfficialLoaded] = useState(false);
  const [importingKey, setImportingKey] = useState('');
  /* 官方字模（数字帧）：列出→取整帧→写 style.officialFont */
  const [fontItems, setFontItems] = useState<OfficialFontItem[]>([]);
  const [fontError, setFontError] = useState('');
  const [fontNeedLogin, setFontNeedLogin] = useState(false);
  const [fontLoading, setFontLoading] = useState(false);
  const [fontLoaded, setFontLoaded] = useState(false);
  const [applyingFont, setApplyingFont] = useState('');
  const [fontKind, setFontKind] = useState<'digits' | 'week' | 'month'>('digits');
  const [animPlaying, setAnimPlaying] = useState(false);
  const [iconSource, setIconSource] = useState<'builtin' | 'official'>('builtin');
  const [iconQuery, setIconQuery] = useState('');
  const [officialIcons, setOfficialIcons] = useState<OfficialIcon[]>([]);
  const [iconBusy, setIconBusy] = useState('');
  const [fontLibrary, setFontLibrary] = useState<FontEntry[]>([]);
  const [fontQuery, setFontQuery] = useState('');
  const [fontCategory, setFontCategory] = useState('全部');
  const [animIndex, setAnimIndex] = useState(0);
  const [corosOpen, setCorosOpen] = useState(false);
  const [corosBound, setCorosBound] = useState<boolean | null>(null);

  useEffect(() => {
    if (tab !== 'template' && tab !== 'clock') return;
    let alive = true;
    void corosUserStatus().then(status => {
      if (alive) setCorosBound(Boolean(status.loggedIn));
    });
    return () => {
      alive = false;
    };
  }, [tab, corosOpen]);

  useEffect(() => {
    if (tab !== 'clock' || fontLibrary.length) return;
    let alive = true;
    void listFonts().then(list => {
      if (alive) setFontLibrary(list);
    });
    return () => {
      alive = false;
    };
  }, [tab, fontLibrary.length]);

  useEffect(() => {
    if (tab !== 'icons' || iconSource !== 'official' || officialIcons.length) return;
    let alive = true;
    setIconBusy('official');
    void fetchOfficialIcons({screen: editor.target, limit: 200})
      .then(list => {
        if (alive) setOfficialIcons(list);
      })
      .catch(() => {
        if (alive) setOfficialIcons([]);
      })
      .finally(() => {
        if (alive) setIconBusy('');
      });
    return () => {
      alive = false;
    };
  }, [tab, iconSource, officialIcons.length, editor.target]);

  const builtinIcons = FACE_ICONS.filter((item: any) => {
    const q = iconQuery.trim().toLowerCase();
    if (!q) return true;
    return `${item.id} ${item.label || ''} ${item.name || ''}`.toLowerCase().includes(q);
  });
  const fontCategories = React.useMemo(() => {
    const set = new Set<string>();
    for (const font of fontLibrary) for (const item of font.categories ?? []) set.add(item);
    return ['全部', ...set].slice(0, 12);
  }, [fontLibrary]);
  const filteredFonts = fontLibrary.filter(font => {
    if (fontCategory !== '全部' && !(font.categories ?? []).includes(fontCategory)) return false;
    const q = fontQuery.trim().toLowerCase();
    if (!q) return true;
    return `${font.family} ${font.nameZh} ${font.categories.join(" ")}`.toLowerCase().includes(q);
  });
  const animFrames = Array.isArray((editor.project.design.animation as any)?.frames)
    ? ((editor.project.design.animation as any).frames as string[])
    : [];
  useEffect(() => {
    if (!animPlaying || animFrames.length < 2) return;
    const timer = setInterval(() => setAnimIndex((v: number) => (v + 1) % animFrames.length), 120);
    return () => clearInterval(timer);
  }, [animPlaying, animFrames.length]);

  const afterCorosBound = useCallback(() => {
    setCorosBound(true);
    setOfficialLoaded(false);
    setOfficialNeedLogin(false);
    setFontLoaded(false);
    setFontNeedLogin(false);
  }, []);

  const loadOfficial = useCallback(
    async (catalog: OfficialCatalog) => {
      setOfficialLoading(true);
      setOfficialError('');
      setOfficialNeedLogin(false);
      setOfficialCached(false);
      try {
        const result = await listOfficialTemplates(editor.targetId, catalog);
        if (!result.ok) {
          setOfficialItems([]);
          setOfficialError(result.message);
          setOfficialNeedLogin(result.needLogin);
          return;
        }
        setOfficialCached(Boolean(result.cached));
        setOfficialItems(result.items.slice(0, 24));
        const previews: Record<string, string> = {};
        await Promise.all(
          result.items.slice(0, 12).map(async item => {
            const uri = await previewOf(item);
            if (uri) previews[item.key] = uri;
          }),
        );
        setOfficialPreviews(previews);
      } catch (error) {
        setOfficialError(String((error as Error)?.message ?? error));
      } finally {
        setOfficialLoading(false);
        setOfficialLoaded(true);
      }
    },
    [editor.targetId],
  );

  useEffect(() => {
    if (tab !== 'template') return;
    if (officialLoaded && !officialNeedLogin) return;
    if (officialLoading) return;
    void loadOfficial(officialCatalog);
  }, [tab, officialCatalog, officialLoaded, officialNeedLogin, officialLoading, loadOfficial]);

  useEffect(() => {
    if (tab !== 'clock' || fontLoading) return;
    if (fontLoaded && !fontNeedLogin) return;
    let alive = true;
    (async () => {
      setFontLoading(true);
      setFontError('');
      try {
        const result = await listOfficialFonts({kind: fontKind, role: fontKind === 'digits' ? 'time' : '', limit: 24});
        if (!alive) return;
        if (!result.ok) {
          setFontError(result.message);
          setFontNeedLogin(result.needLogin);
          return;
        }
        setFontItems(result.items);
        setFontNeedLogin(false);
        setFontError('');
      } catch (error) {
        setFontError(String((error as Error)?.message ?? error));
      } finally {
        if (alive) {
          setFontLoading(false);
          setFontLoaded(true);
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [tab, fontLoaded, fontLoading, fontNeedLogin, fontKind]);

  const useOfficial = useCallback(
    async (item: OfficialTemplate) => {
      if (importingKey) return;
      setImportingKey(item.key);
      try {
        const result = await importOfficialTemplate(editor.targetId, item.key, officialCatalog);
        if (!result.ok) {
          setOfficialError(result.message);
          setOfficialNeedLogin(result.needLogin);
          return;
        }
        await editor.importPackage({name: result.name, design: result.design, entries: result.entries});
        editor.say(`已载入：${result.name}`);
      } catch (error) {
        setOfficialError(String((error as Error)?.message ?? error));
      } finally {
        setImportingKey('');
      }
    },
    [editor, importingKey, officialCatalog],
  );

  return (
    <View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabStrip}>
        {EDITOR_TABS.map(item => (
          <Pressable
            key={item.id}
            onPress={() => onChangeTab(item.id)}
            style={[styles.tab, tab === item.id && styles.tabOn]}>
            <Text variant="caption" weight={tab === item.id ? '800' : '600'} color={tab === item.id ? 'accent' : 'text'}>
              {item.label}
            </Text>
          </Pressable>
        ))}
      </ScrollView>

      {tab === 'arrange' ? (
        <Card title="排列" hint="点元素选中，拖动或微调；编组后在「颜色」里给组上色。">
          <View style={styles.chipRow}>
            {(editor.project.design.components ?? []).map((item: any) => (
              <Chip
                key={item.id}
                label={item.name || item.id}
                active={editor.selection === item.id}
                onPress={() => editor.setSelection(item.id)}
              />
            ))}
            <Chip label="添加元素" icon="＋" active={false} onPress={() => onChangeTab('add')} />
            <Chip label="一键排行" onPress={() => editor.arrangeLiveData()} />
          </View>
          {component && component.type === 'image' ? (
            <>
              <Text variant="caption" weight="700" color="muted" style={styles.sub}>裁剪（0–100%）</Text>
              {([['x', '左'], ['y', '上'], ['w', '宽'], ['h', '高']] as const).map(([axis, label]) => {
                const crop = (component.style?.crop ?? {x: 0, y: 0, w: 1, h: 1}) as Record<string, number>;
                return (
                  <View key={axis} style={styles.cropRow}>
                    <Text variant="label" color="muted2" style={styles.cropLabel}>{label}</Text>
                    <Slider
                      style={{flex: 1}}
                      minimumValue={0}
                      maximumValue={axis === 'w' || axis === 'h' ? 1 : 0.9}
                      step={0.01}
                      value={Number(crop[axis] ?? (axis === 'w' || axis === 'h' ? 1 : 0))}
                      onSlidingComplete={value => {
                        const next = {...crop, [axis]: value};
                        if (next.w <= 0) next.w = 0.05;
                        if (next.h <= 0) next.h = 0.05;
                        void editor.setCrop(component.id, next as any);
                      }}
                      minimumTrackTintColor={colors.accent}
                      thumbTintColor={colors.accent}
                    />
                  </View>
                );
              })}
              <Text variant="label" color="muted2">从照片自动取色需要本机解码（未接）；可先用「颜色」页的色板。</Text>
            </>
          ) : null}

          {component ? (
            <>
              <View style={styles.switchRow}>
                <Text variant="caption" weight="700">在表盘上显示</Text>
                <Switch value={component.visible !== false} onValueChange={() => editor.toggleVisible(component.id)} />
              </View>
              <View style={styles.switchRow}>
                <Text variant="caption" weight="700">锁定位置</Text>
                <Switch value={Boolean(component.locked)} onValueChange={() => editor.toggleLock(component.id)} />
              </View>
              <View style={styles.padRow}>
                <View style={styles.pad}>
                  <Pressable onPress={() => editor.moveSelectedBy(0, -1, '上移')} style={styles.padBtn}><Text weight="800">↑</Text></Pressable>
                  <View style={styles.padMid}>
                    <Pressable onPress={() => editor.moveSelectedBy(-1, 0, '左移')} style={styles.padBtn}><Text weight="800">←</Text></Pressable>
                    <Pressable onPress={editor.centerSelected} style={styles.centerBtn}><Text variant="caption" weight="800">居中</Text></Pressable>
                    <Pressable onPress={() => editor.moveSelectedBy(1, 0, '右移')} style={styles.padBtn}><Text weight="800">→</Text></Pressable>
                  </View>
                  <Pressable onPress={() => editor.moveSelectedBy(0, 1, '下移')} style={styles.padBtn}><Text weight="800">↓</Text></Pressable>
                </View>
                <Text variant="label" color="muted2">
                  {Math.round(component.box?.x ?? 0)}, {Math.round(component.box?.y ?? 0)}
                </Text>
              </View>
            </>
          ) : (
            <Text variant="label" color="muted2">点上面的元素，或点表盘上的部件。</Text>
          )}
        </Card>
      ) : null}

      {tab === 'add' ? (
        <Card title="添加" hint="所有元素都在这里；位置随后可以在「排列」里拖。">
          <View style={styles.chipRow}>
            {[
              ['time', '时间'],
              ['analog', '指针'],
              ['date', '日期'],
              ['heartRate', '心率'],
              ['number', '数字'],
              ['battery', '电量'],
              ['text', '文字'],
              ['shape', '形状'],
              ['image', '图片'],
            ].map(([type, label]) => (
              <Chip
                key={type}
                label={label}
                onPress={() => {
                  if (type !== 'image') {
                    editor.addComponent(type);
                    return;
                  }
                  void launchImageLibrary({mediaType: 'photo', selectionLimit: 1}, response => {
                    const uri = response.assets?.[0]?.uri;
                    if (uri) void editor.addImageFromUri(uri);
                  });
                }}
              />
            ))}
          </View>
        </Card>
      ) : null}

      {tab === 'template' ? (
        <Card title="从模板开始" hint="官方目录需要登录「引力号」（不是高驰账号）；内置模板离线可用。">
          <Text variant="caption" weight="700" color="muted">内置模板</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.strip}>
            {editor.templates().map((item: any) => (
              <Pressable key={item.id} onPress={() => editor.applyTemplate(item.id)} style={styles.template}>
                <View style={styles.templateThumb}>
                  <BuiltInTemplateThumb templateId={item.id} />
                </View>
                <Text variant="label" color="muted2" numberOfLines={1}>{item.hint}</Text>
              </Pressable>
            ))}
          </ScrollView>

          <Text variant="caption" weight="700" color="muted" style={styles.sub}>官方模板</Text>
          <View style={styles.chipRow}>
            <Chip label="官方模板" active={officialCatalog === 'editable'} onPress={() => { setOfficialCatalog('editable'); setOfficialLoaded(false); }} />
            <Chip label="官方成品表盘" active={officialCatalog === 'official'} onPress={() => { setOfficialCatalog('official'); setOfficialLoaded(false); }} />
          </View>
          {officialCached ? (
            <Text variant="label" color="muted2">当前显示上次缓存的官方目录；预览/导入仍需要登录。</Text>
          ) : null}
          {officialLoading ? (
            <Text variant="label" color="muted2">正在加载官方模板…</Text>
          ) : officialNeedLogin ? (
            <View style={styles.loginBox}>
              <Text variant="label" color="muted2">
                先登录「引力号」（不是高驰账号），再绑定你自己的高驰账号即可看官方目录。
              </Text>
              <View style={styles.chipRow}>
                <Chip label="登录引力账号" onPress={() => nav.navigate('Tabs', {screen: 'Profile'})} />
                <Chip label={corosBound ? '已绑定高驰' : '绑定我的高驰账号'} onPress={() => setCorosOpen(true)} />
              </View>
            </View>
          ) : officialError ? (
            <Text variant="label" color="warn">{officialError}</Text>
          ) : officialItems.length ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.strip}>
              {officialItems.map(item => (
                <Pressable
                  key={item.key}
                  onPress={() => void useOfficial(item)}
                  style={styles.officialCard}>
                  {officialPreviews[item.key] ? (
                    <Image source={{uri: officialPreviews[item.key]}} style={styles.officialThumb} resizeMode="cover" />
                  ) : (
                    <View style={[styles.officialThumb, styles.templateThumb]}>
                      <Text variant="label" color="muted2">预览</Text>
                    </View>
                  )}
                  <Text variant="label" weight="700" numberOfLines={1}>{item.name}</Text>
                  <Text variant="label" color="muted2" numberOfLines={1}>{item.themeLabel || item.resolution || ''}</Text>
                  {importingKey === item.key ? <Text variant="label" color="accent">载入中…</Text> : null}
                </Pressable>
              ))}
            </ScrollView>
          ) : (
            <Text variant="label" color="muted2">这个机型暂时没有官方模板。</Text>
          )}
        </Card>
      ) : null}

      {tab === 'clock' ? (
        <Card title="时钟" hint="版式、字体、字重、尺寸。">
          <View style={styles.chipRow}>
            {CLOCK_STYLES.filter((item: any) => item.card).map((item: any) => (
              <Chip
                key={item.id}
                label={item.zh ?? item.label}
                active={
                  Boolean(time) &&
                  (item.id === 'analog'
                    ? time.type === 'analog'
                    : String(time.binding?.clockPreset ?? 'hourMinute') === item.id)
                }
                onPress={() => (time ? editor.applyClockStyle(time.id, item.id) : editor.addComponent('time'))}
              />
            ))}
          </View>
          <Text variant="caption" weight="700" color="muted" style={styles.sub}>字体</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.strip}>
            {FONT_PRESETS.map((preset: any) => (
              <Pressable key={preset.id} onPress={() => editor.applyFont(preset.id)} style={styles.fontCard}>
                <Text weight={String(preset.name ?? preset.id).includes('Bold') ? '800' : '500'} numberOfLines={1}>
                  10:08
                </Text>
                <Text variant="label" color="muted2" numberOfLines={1}>{preset.zh ?? preset.name ?? preset.id}</Text>
              </Pressable>
            ))}
          </ScrollView>
          <Text variant="caption" weight="700" color="muted" style={styles.sub}>官方字模</Text>
          <View style={styles.chipRow}>
            {([['digits', '数字'], ['week', '星期'], ['month', '月份']] as const).map(([id, label]) => (
              <Chip key={id} label={label} active={fontKind === id} onPress={() => { setFontKind(id); setFontLoaded(false); }} />
            ))}
          </View>
          {fontLoading ? (
            <Text variant="label" color="muted2">正在加载官方字模…</Text>
          ) : fontNeedLogin ? (
            <View style={styles.loginBox}>
              <Text variant="label" color="muted2">
                先登录「引力号」，再绑定高驰账号后可用官方字模（字模本身来自站内字体库）。
              </Text>
              <View style={styles.chipRow}>
                <Chip label="登录引力账号" onPress={() => nav.navigate('Tabs', {screen: 'Profile'})} />
                <Chip label={corosBound ? '已绑定高驰' : '绑定我的高驰账号'} onPress={() => setCorosOpen(true)} />
              </View>
            </View>
          ) : fontError ? (
            <Text variant="label" color="warn">{fontError}</Text>
          ) : fontItems.length ? (
            <>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.strip}>
                {fontItems.map(font => (
                  <Pressable
                    key={font.id}
                    onPress={async () => {
                      if (applyingFont) return;
                      setApplyingFont(font.id);
                      try {
                        await editor.applyOfficialFont(font);
                      } finally {
                        setApplyingFont('');
                      }
                    }}
                    style={[styles.fontCard, applyingFont === font.id && styles.fontCardOn]}>
                    {font.previews[0] ? (
                      <Image source={{uri: font.previews[0]}} style={styles.fontPreview} resizeMode="contain" />
                    ) : (
                      <View style={styles.fontPreview} />
                    )}
                    <Text variant="label" color="muted2" numberOfLines={1}>{font.name}</Text>
                  </Pressable>
                ))}
              </ScrollView>
              {editor.officialFontName ? (
                <View style={styles.fontCurrent}>
                  <Text variant="label" color="muted2" numberOfLines={1}>当前：{editor.officialFontName}</Text>
                  <Chip label="恢复系统字体" onPress={editor.clearOfficialFont} />
                </View>
              ) : null}
            </>
          ) : (
            <Text variant="label" color="muted2">这个机型暂时没有官方字模。</Text>
          )}

          <Chip
            label="导入字体文件（TTF/OTF）"
            onPress={() => {
              void (async () => {
                try {
                  const [picked] = await pick({type: ['font/ttf', 'font/otf', '*/*'], mode: 'import'});
                  if (!picked?.uri) return;
                  const [copy] = await keepLocalCopy({
                    files: [{uri: picked.uri, fileName: picked.name || 'font.ttf'}],
                    destination: 'documentDirectory',
                  });
                  const uri = copy?.status === 'success' ? copy.localUri : picked.uri;
                  await editor.importFontFile(uri, picked.name || 'font.ttf');
                } catch (error) {
                  if (isErrorWithCode(error) && error.code === errorCodes.OPERATION_CANCELED) return;
                  editor.say(`字体导入失败：${String((error as Error).message ?? error)}`);
                }
              })();
            }}
          />
          <Chip
            label="导入本机 PNG 字库（0–9 共 10 帧）"
            onPress={() => {
              void launchImageLibrary({mediaType: 'photo', selectionLimit: 10}, response => {
                const urls = (response.assets ?? []).map(asset => String(asset.uri || '')).filter(Boolean);
                if (!urls.length) return;
                void editor.applyLocalFont(urls);
              });
            }}
          />

          <Text variant="caption" weight="700" color="muted" style={styles.sub}>网页字体库（与网站同一份）</Text>
          <TextInput
            value={fontQuery}
            onChangeText={setFontQuery}
            placeholder="搜索字体（中文名 / 英文名）"
            placeholderTextColor={colors.muted2}
            style={styles.search}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.strip}>
            {fontCategories.map(item => (
              <Chip key={item} label={item} active={fontCategory === item} onPress={() => setFontCategory(item)} />
            ))}
          </ScrollView>
          {filteredFonts.slice(0, 24).map(font => (
            <Pressable key={font.id} onPress={() => editor.applyLibraryFont(font)} style={styles.fontRow}>
              <Text variant="caption" weight="700" style={{fontFamily: previewFontFamily(font.family)}}>{font.nameZh || font.family}</Text>
              <Text variant="label" color="muted2">
                {font.family} · {(font.categories ?? []).slice(0, 2).join(" / ")}{font.cjk ? " · 中文" : ""}
              </Text>
            </Pressable>
          ))}
          {!filteredFonts.length ? <Text variant="label" color="muted2">字体库加载中或没有匹配项（需要联网）。</Text> : null}

          <Text variant="caption" weight="700" color="muted" style={styles.sub}>字重</Text>
          <WeightSlider
            value={Number(style.fontWeight ?? 400)}
            onChange={weight => {
              if (time) editor.setStylePatch(time.id, {fontWeight: String(weight)}, '改字重');
            }}
          />
          <Text variant="caption" weight="700" color="muted" style={styles.sub}>尺寸</Text>
          <View style={styles.sizeRow}>
            <Pressable
              onPress={() => time && editor.patchComponent(time.id, {style: {...(time.style ?? {}), fontSize: Math.max(8, Number(time.style?.fontSize ?? 40) - 2)}}, '改字号')}
              style={styles.roundBtn}>
              <Text weight="800">−</Text>
            </Pressable>
            <Text variant="caption" weight="700">{Math.round(Number(style.fontSize ?? time?.style?.fontSize ?? 40))}px</Text>
            <Pressable
              onPress={() => time && editor.patchComponent(time.id, {style: {...(time.style ?? {}), fontSize: Math.min(200, Number(time.style?.fontSize ?? 40) + 2)}}, '改字号')}
              style={styles.roundBtn}>
              <Text weight="800">＋</Text>
            </Pressable>
          </View>
        </Card>
      ) : null}

      {tab === 'background' ? (
        <Card title="背景" hint="纯色 / 渐变 / 辉光；照片背景会先用于预览。">
          <View style={styles.chipRow}>
            <Chip label="纯色" active={!gradient} onPress={() => editor.setBackground({gradient: null}, '背景纯色')} />
            <Chip
              label="渐变"
              active={Boolean(gradient) && gradient?.kind !== 'radial'}
              onPress={() => editor.setBackground({gradient: {enabled: true, kind: 'linear', from: background.color || '#0E1A16', to: '#04110F', angle: 135}}, '背景渐变')}
            />
            <Chip
              label="辉光"
              active={Boolean(gradient) && gradient?.kind === 'radial'}
              onPress={() => editor.setBackground({gradient: {enabled: true, kind: 'radial', from: '#123B34', to: '#000000', angle: 0}}, '背景辉光')}
            />
            <Chip
              label={busyPhoto ? '选择中…' : '照片'}
              onPress={() => {
                if (busyPhoto) return;
                setBusyPhoto(true);
                void launchImageLibrary({mediaType: 'photo', selectionLimit: 1}, response => {
                  setBusyPhoto(false);
                  const uri = response.assets?.[0]?.uri;
                  if (uri) editor.setBackground({dataUri: uri, gradient: null}, '背景照片');
                });
              }}
            />
          </View>
          <Text variant="caption" weight="700" color="muted" style={styles.sub}>中心颜色</Text>
          <View style={styles.swatchRow}>
            {BG_COLORS.map(color => {
              const active = String(gradient ? gradient.from : background.color ?? '').toLowerCase() === color.toLowerCase();
              return (
                <Pressable
                  key={`c-${color}`}
                  onPress={() =>
                    gradient
                      ? editor.setBackground({gradient: {...gradient, from: color}}, '背景颜色')
                      : editor.setBackground({color}, '背景颜色')
                  }
                  style={[styles.swatch, {backgroundColor: color}, active && styles.swatchOn]}
                />
              );
            })}
          </View>
          <Text variant="caption" weight="700" color="muted" style={styles.sub}>边缘颜色</Text>
          <View style={styles.swatchRow}>
            {BG_COLORS.map(color => {
              const active = String(gradient?.to ?? '').toLowerCase() === color.toLowerCase();
              return (
                <Pressable
                  key={`e-${color}`}
                  onPress={() => {
                    if (!gradient) editor.setBackground({gradient: {enabled: true, kind: 'linear', from: background.color || '#0E1A16', to: color, angle: 135}}, '背景渐变');
                    else editor.setBackground({gradient: {...gradient, to: color}}, '背景颜色');
                  }}
                  style={[styles.swatch, {backgroundColor: color}, active && styles.swatchOn]}
                />
              );
            })}
          </View>
        </Card>
      ) : null}

      {tab === 'colors' ? (
        <Card title="颜色" hint="主题色表 + 角色颜色（时间/日期/实时数据）。">
          <Text variant="caption" weight="700" color="muted">颜色主题</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.strip}>
            {THEME_PRESETS.map(theme => (
              <Pressable
                key={theme.label}
                onPress={() => editor.command(`主题：${theme.label}`, [{op: 'apply_theme', rows: theme.rows}])}
                style={styles.themeCard}>
                <View style={styles.themeDots}>
                  {theme.rows[0].map(color => (
                    <View key={color} style={[styles.themeDot, {backgroundColor: color}]} />
                  ))}
                </View>
                <Text variant="label" color="muted2">{theme.label}</Text>
              </Pressable>
            ))}
          </ScrollView>
          {ROLE_ROWS.map(row => (
            <View key={row.role} style={styles.roleRow}>
              <Text variant="caption" weight="700" style={styles.roleLabel}>{row.label}</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.roleSwatches}>
                {BG_COLORS.map(color => (
                  <Pressable
                    key={`${row.role}-${color}`}
                    onPress={() => editor.setRoleColor(row.role, color)}
                    style={[styles.swatchSmall, {backgroundColor: color}]}
                  />
                ))}
              </ScrollView>
            </View>
          ))}
          <Text variant="label" color="muted2">可用的角色：{THEME_ROLES.slice(0, 6).join(' / ')}…</Text>
        </Card>
      ) : null}

      {tab === 'date' ? (
        <Card title="日期" hint="语言、星期、月份写法；位置在「排列」里改。">
          {!dateComponent ? (
            <Chip label="加一个日期" onPress={() => editor.addComponent('date')} />
          ) : (
            <>
              <View style={styles.switchRow}>
                <Text variant="caption" weight="700">显示星期</Text>
                <Switch
                  value={Boolean(dateComponent.binding?.showWeekday)}
                  onValueChange={value =>
                    editor.setBindingValue(dateComponent.id, 'showWeekday', value)
                  }
                />
              </View>
              <Text variant="caption" weight="700" color="muted" style={styles.sub}>语言</Text>
              <View style={styles.chipRow}>
                {DATE_LANGS.map(lang => (
                  <Chip
                    key={lang.id}
                    label={lang.label}
                    active={String(dateComponent.binding?.language ?? 'english') === lang.id}
                    onPress={() => editor.setBindingValue(dateComponent.id, 'language', lang.id)}
                  />
                ))}
              </View>
              <Text variant="caption" weight="700" color="muted" style={styles.sub}>月份</Text>
              <View style={styles.chipRow}>
                <Chip label="数字" active={String(dateComponent.binding?.monthFormat ?? 'digits') === 'digits'} onPress={() => editor.setBindingValue(dateComponent.id, 'monthFormat', 'digits')} />
                <Chip label="单词" active={String(dateComponent.binding?.monthFormat) === 'words'} onPress={() => editor.setBindingValue(dateComponent.id, 'monthFormat', 'words')} />
              </View>
            </>
          )}
        </Card>
      ) : null}

      {tab === 'live' ? (
        <Card title="实时数据" hint="最多 10 项，按顺序排：三项在时间下方，其余在上方，超过六项下方再加一行。">
          <Text variant="caption" weight="700" color="muted">健康</Text>
          <View style={styles.chipRow}>
            {HEALTH_METRICS.map(item => (
              <Chip key={item.metric} label={item.label} onPress={() => editor.addLiveMetric(item.metric)} />
            ))}
          </View>
          <Text variant="caption" weight="700" color="muted" style={styles.sub}>训练</Text>
          <View style={styles.chipRow}>
            {TRAIN_METRICS.map(item => (
              <Chip key={item.metric} label={item.label} onPress={() => editor.addLiveMetric(item.metric)} />
            ))}
          </View>
          <Text variant="label" color="muted2">
            当前 {(editor.project.design.components ?? []).filter((c: any) => c.type === 'heartRate' || c.type === 'number').length} / 10
          </Text>
        </Card>
      ) : null}

      {tab === 'status' ? (
        <Card title="手表状态" hint="每个位置显示当前状态：蓝牙/飞行、勿扰/睡眠、久坐。">
          <View style={styles.chipRow}>
            <Chip label="蓝牙与飞行模式" onPress={() => editor.addStatusSpot('bluetooth')} />
            <Chip label="勿扰与睡眠" onPress={() => editor.addStatusSpot('noDisturb')} />
            <Chip label="久坐提醒" onPress={() => editor.addStatusSpot('sedentary')} />
          </View>
        </Card>
      ) : null}

      {tab === 'chart' ? (
        <Card title="图表页" hint="6 页：气压 / 潮汐 / 太阳 / 月相 / 日数据 / 日活动；月相与 daily-b 缺素材时保留入口并标 BLOCKED。">
          {DESIGN_CHART_PAGES.map((page: any) => {
            const target = (editor.project.design.components ?? []).find((c: any) => c.type === 'number' && c.binding?.chartPage === page.id);
            const on = Boolean(target) && target.binding?.pageHidden !== true;
            return (
              <View key={page.id} style={styles.chartRow}>
                <View style={{flex: 1}}>
                  <Text variant="caption" weight="700">{page.label}</Text>
                  <Text variant="label" color="muted2" numberOfLines={2}>{page.note || page.reason || ''}</Text>
                </View>
                <Chip
                  label={target ? (on ? '隐藏' : '显示') : '添加'}
                  onPress={() => editor.toggleChartPage(page.id)}
                />
              </View>
            );
          })}
          <Text variant="caption" weight="700" color="muted" style={styles.sub}>页面读数</Text>
          <View style={styles.chipRow}>
            {DESIGN_CHART_SOURCES.map((source: any) => (
              <Chip
                key={source.id}
                label={source.blocked ? `${source.label}（缺字段）` : source.label}
                onPress={() => {
                  const page = (editor.project.design.components ?? []).find((c: any) => c.type === 'number' && c.binding?.chartPage);
                  if (page) editor.setChartReadout(page.binding.chartPage, source.id, true);
                }}
              />
            ))}
          </View>
        </Card>
      ) : null}

      {tab === 'anim' ? (
        <Card title="动画" hint={`最多 ${MAX_ANIMATION_FRAMES} 帧；MIP 每帧有 64KB 上限。预览在本机，导出仍要编译链。`}>
          <View style={styles.chipRow}>
            <Chip
              label={animFrames.length ? '重新选帧' : '选择帧（可多选）'}
              onPress={() => {
                void launchImageLibrary({mediaType: 'photo', selectionLimit: MAX_ANIMATION_FRAMES}, response => {
                  const urls = (response.assets ?? []).map(asset => String(asset.uri || '')).filter(Boolean);
                  if (!urls.length) return;
                  if (urls.length > MAX_ANIMATION_FRAMES) {
                    editor.say(`最多 ${MAX_ANIMATION_FRAMES} 帧`);
                    return;
                  }
                  void editor.setAnimation(urls);
                  setAnimIndex(0);
                });
              }}
            />
            {animFrames.length ? <Chip label={animPlaying ? '暂停' : '播放'} onPress={() => setAnimPlaying(p => !p)} /> : null}
            {animFrames.length ? <Chip label="清空" onPress={() => void editor.setAnimation([])} /> : null}
          </View>
          {animFrames.length ? (
            <>
              <Image source={{uri: animFrames[animIndex % animFrames.length]}} style={styles.animPreview} resizeMode="contain" />
              <Text variant="label" color="muted2">{animFrames.length} / {MAX_ANIMATION_FRAMES} 帧 · 第 {animIndex + 1} 帧</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.strip}>
                {animFrames.slice(0, 12).map((uri, index) => (
                  <Pressable key={`${index}-${uri.slice(-8)}`} onPress={() => setAnimIndex(index)} style={[styles.animThumbWrap, index === animIndex && styles.animThumbOn]}>
                    <Image source={{uri}} style={styles.animThumb} resizeMode="cover" />
                  </Pressable>
                ))}
              </ScrollView>
              <Text variant="label" color="warn">导出进包需要引擎 build_package（docs/APP-EDITOR-BLOCKERS.md B-W15-01）；当前只做本机预览与上限校验。</Text>
            </>
          ) : (
            <Text variant="label" color="muted2">还没有帧。选 10–44 张同尺寸 PNG。</Text>
          )}
        </Card>
      ) : null}

      {tab === 'icons' ? (
        <>
          <Card title="图标" hint="电池图标四种形态；心率/步数等图标颜色在「颜色」里统一改。">
            <Text variant="caption" weight="700" color="muted">电池图标</Text>
            <View style={styles.chipRow}>
              {[
                ['', '简约'],
                ['outline', '描边'],
                ['segmented', '分段'],
                ['filled', '填充'],
              ].map(([id, label]) => (
                <Chip key={label} label={label} onPress={() => editor.setBatteryStyle(id)} />
              ))}
            </View>
          </Card>
          <Card title="图标库" hint="选中一个数字/心率元素后点图标就会换掉它；官方图标是真实帧（与网页同一组）。">
            <View style={styles.chipRow}>
              {(['builtin', 'official'] as const).map(id => (
                <Chip
                  key={id}
                  label={id === 'builtin' ? '内置 / 开源（Material · MIT）' : '官方图标（真实帧）'}
                  active={iconSource === id}
                  onPress={() => setIconSource(id)}
                />
              ))}
            </View>
            <TextInput
              value={iconQuery}
              onChangeText={setIconQuery}
              placeholder="搜索图标（英文名 / 中文标签）"
              placeholderTextColor={colors.muted2}
              style={styles.search}
              autoCapitalize="none"
              autoCorrect={false}
            />
            {iconSource === 'builtin' ? (
              <View style={styles.iconGrid}>
                {builtinIcons.map((item: any) => {
                  const paint = item.paint || getIconPaint(item.id);
                  return (
                    <Pressable
                      key={item.id}
                      onPress={() => editor.applyBuiltinIcon(item.id, paint)}
                      style={styles.iconCell}
                    >
                      <IconGlyph paint={paint} size={26} color={colors.text} />
                      <Text variant="label" color="muted2" numberOfLines={1}>{item.label || item.id}</Text>
                    </Pressable>
                  );
                })}
                {!builtinIcons.length ? <Text variant="label" color="muted2">没有匹配的图标。</Text> : null}
              </View>
            ) : (
              <View style={styles.iconGrid}>
                {officialIcons.map(asset => (
                  <Pressable
                    key={asset.id}
                    onPress={() => {
                      setIconBusy(asset.id);
                      void editor
                        .applyOfficialIcon(asset)
                        .catch(error => editor.say(`图标失败：${String((error as Error).message ?? error)}`))
                        .finally(() => setIconBusy(''));
                    }}
                    style={styles.iconCell}
                  >
                    <Image
                      source={{uri: `${API_BASE}/api/editor/asset-library/file?id=${encodeURIComponent(asset.id)}&file=${encodeURIComponent(asset.frames[0]?.file || '')}&for=editor`}}
                      style={styles.iconImage}
                      resizeMode="contain"
                    />
                    <Text variant="label" color="muted2" numberOfLines={1}>{asset.key.replace(/_icon$/, '')}</Text>
                  </Pressable>
                ))}
                {iconBusy === 'official' ? <Text variant="label" color="muted2">加载官方图标…</Text> : null}
                {!officialIcons.length && iconBusy !== 'official' ? (
                  <Text variant="label" color="muted2">还没有官方图标索引：先导入一份你自己的官方表盘。</Text>
                ) : null}
              </View>
            )}
          </Card>
        </>
      ) : null}

      {tab === 'aod' ? (
        <Card title="常亮显示" hint="手腕放下时显示调暗的表盘；最多 4 个实时值。">
          <View style={styles.switchRow}>
            <View style={{flex: 1}}>
              <Text variant="caption" weight="700">常亮显示</Text>
              <Text variant="label" color="muted2">预览切到息屏；关闭后只看亮屏。</Text>
            </View>
            <Switch value={editor.aodMode} onValueChange={value => editor.setAodMode(value)} />
          </View>
          <Text variant="caption" weight="700" color="muted" style={styles.sub}>预览亮度</Text>
          <Slider
            minimumValue={0.25}
            maximumValue={1}
            step={0.05}
            value={editor.aodDim}
            onValueChange={value => editor.setAodDim(value)}
            minimumTrackTintColor={colors.accent}
            maximumTrackTintColor={colors.sandDeep}
            thumbTintColor={colors.accent}
          />
          {time ? (
            <>
              <View style={styles.switchRow}>
                <Text variant="caption" weight="700">秒</Text>
                <Switch
                  value={Boolean(time.binding?.showSeconds)}
                  onValueChange={value => editor.setBindingValue(time.id, 'showSeconds', value)}
                />
              </View>
              <View style={styles.switchRow}>
                <Text variant="caption" weight="700">显示日期</Text>
                <Switch
                  value={Boolean(dateComponent)}
                  onValueChange={value => (value ? editor.addComponent('date') : dateComponent && editor.removeComponent(dateComponent.id))}
                />
              </View>
            </>
          ) : null}
        </Card>
      ) : null}
      <CorosLoginModal visible={corosOpen} onClose={() => setCorosOpen(false)} onBound={afterCorosBound} />
    </View>
  );
}

const styles = StyleSheet.create({
  tabStrip: {gap: 8, paddingHorizontal: space.l, paddingVertical: space.s},
  tab: {paddingHorizontal: 12, paddingVertical: 7, borderRadius: radius.pill, backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.line},
  tabOn: {backgroundColor: colors.accentPill, borderColor: colors.accent},
  card: {
    marginHorizontal: space.l,
    marginBottom: space.l,
    backgroundColor: colors.panel,
    borderRadius: radius.xl,
    padding: space.l,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  cardHint: {marginTop: 2, lineHeight: 17},
  cardBody: {marginTop: space.s, gap: 8},
  chipRow: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  chip: {paddingHorizontal: 12, paddingVertical: 8, borderRadius: radius.pill, backgroundColor: colors.sand},
  chipOn: {backgroundColor: colors.accentPill},
  switchRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12},
  padRow: {flexDirection: 'row', alignItems: 'center', gap: 16},
  pad: {alignItems: 'center', gap: 6},
  padMid: {flexDirection: 'row', alignItems: 'center', gap: 6},
  padBtn: {width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.sand},
  centerBtn: {paddingHorizontal: 14, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.line},
  strip: {gap: 10, paddingVertical: 4},
  officialCard: {width: 108, gap: 2},
  officialThumb: {width: 108, height: 108, borderRadius: 18, backgroundColor: colors.sand},
  loginBox: {gap: 8, paddingVertical: 8},
  template: {width: 92, gap: 4},
  templateThumb: {width: 92, height: 92, borderRadius: 46, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.sand, borderWidth: 1, borderColor: colors.line},
  fontCard: {width: 84, paddingVertical: 8, alignItems: 'center', gap: 2, borderRadius: radius.md, backgroundColor: colors.sand},
  fontPreview: {width: 64, height: 36},
  fontCardOn: {backgroundColor: colors.accentPill},
  fontCurrent: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8},
  sub: {marginTop: 4},
  chartRow: {flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line},
  search: {marginTop: 8, borderWidth: 1, borderColor: colors.line, borderRadius: radius.md, paddingHorizontal: 10, paddingVertical: 8, color: colors.text, backgroundColor: colors.panel},
  iconGrid: {flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingVertical: 8},
  iconCell: {width: 62, alignItems: 'center', gap: 2, paddingVertical: 6, borderRadius: radius.md, backgroundColor: colors.sand},
  iconImage: {width: 28, height: 28},
  fontRow: {paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line, gap: 2},
  animPreview: {width: '100%', height: 160, borderRadius: radius.md, backgroundColor: colors.sand},
  animThumbWrap: {borderWidth: 2, borderColor: 'transparent', borderRadius: 10},
  animThumbOn: {borderColor: colors.accent},
  animThumb: {width: 48, height: 48, borderRadius: 8},
  cropRow: {flexDirection: 'row', alignItems: 'center', gap: 8},
  cropLabel: {width: 28},
  sizeRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 18},
  roundBtn: {width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.sand},
  swatchRow: {flexDirection: 'row', flexWrap: 'wrap', gap: 10},
  swatch: {width: 34, height: 34, borderRadius: 17, borderWidth: 2, borderColor: colors.line},
  swatchOn: {borderColor: colors.accent},
  themeCard: {alignItems: 'center', gap: 4},
  themeDots: {flexDirection: 'row', gap: 2},
  themeDot: {width: 16, height: 16, borderRadius: 8, borderWidth: 1, borderColor: colors.line},
  roleRow: {gap: 4},
  roleLabel: {},
  roleSwatches: {gap: 8},
  swatchSmall: {width: 26, height: 26, borderRadius: 13, borderWidth: 1, borderColor: colors.line},
});
