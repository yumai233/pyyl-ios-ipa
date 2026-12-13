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
import React, {useMemo, useState} from 'react';
import {Image, ScrollView, StyleSheet, Switch, TextInput, View} from 'react-native';
import {launchImageLibrary} from 'react-native-image-picker';
import {colors, radius, space} from '../../design/tokens';
import {Text} from '../../ui/Text';
import {Button} from '../../ui/Button';
import {Pressable} from '../../ui/Pressable';
import {
  PUBLISH_FAMILIES,
  PUBLISH_MODELS,
  DEFAULT_PUBLISH_MODEL,
  type PublishModel,
} from '../../domain/publishModels';
import {CoverCrop} from './CoverCrop';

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
  /** 可选：默认名字（通常是 design.name）。 */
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
  /** FX-2237ck：整屏发布页 —— 内容滚动、底部动作条固定在屏幕底部。 */
  fill?: boolean;
  /** 当前已连接的机型（手动切换机型时用来提示「请核对」）。 */
  connectedModel?: PublishModel | null;
  /** 取消（整屏发布页底部动作条）。 */
  onClose?: () => void;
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
  defaultName = '',
  defaultAuthor = '',
  defaultDescription = '',
  publishLabel = '上传到社区',
  coverUri = '',
  publishMeta = {},
  onPublishMetaChange,
  fill = false,
  connectedModel = null,
  onClose,
}: PublishActionsProps) {
  const [model, setModel] = useState<PublishModel>(initialModel ?? DEFAULT_PUBLISH_MODEL);
  const [modelOpen, setModelOpen] = useState(true);
  /* FX-2237by：默认只列「同分辨率」机型，其它机型折叠起来 —— 一屏能看清、不糊一大片。 */
  const [showAllModels, setShowAllModels] = useState(false);
  /* FX-2237cf（站长 2026-12-14「完全按照网页端」）：发布顺序 = 封面 → 机型 → 确认发布。 */
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [cover, setCover] = useState(coverUri);
  const [cropUri, setCropUri] = useState('');
  const [moreOpen, setMoreOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [name, setName] = useState(defaultName);
  const [author, setAuthor] = useState(defaultAuthor);
  const [description, setDescription] = useState(defaultDescription);
  const [communitySkipped, setCommunitySkipped] = useState(false);
  const meta = useMemo<PublishMeta>(() => ({name: name.trim(), description: description.trim(), author: author.trim(), coverDataUrl: cover}), [name, description, author, cover]);
  const compiling = busy === 'compile';
  const installing = busy === 'install';
  const publishing = busy === 'publish';
  /* FX-2237ck：默认就是当前连接的机型；手动改过就明确警告（不是禁止，但要核对）。 */
  const manualModel = Boolean((connectedModel || initialModel) && model.label !== (connectedModel || initialModel)?.label);

  return (
    <View style={[styles.root, fill && styles.rootFill]}>
      <ScrollView
        style={fill ? styles.fillScroll : undefined}
        contentContainerStyle={fill ? styles.fillContent : undefined}
        scrollEnabled={fill}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}>
      {/* FX-2237bz（站长 2026-12-13）：「发布要一页一页排，跟网页端一致」——
          拆成三步：① 封面 ② 选择机型 ③ 确认发布。 */}
      <View style={styles.steps}>
        {['封面', '选择机型', '确认发布'].map((label, index) => {
          const at = index + 1;
          const done = step > at;
          const active = step === at;
          return (
            <React.Fragment key={label}>
              {index > 0 ? <View style={[styles.stepLine, step > index && styles.stepLineOn]} /> : null}
              <Pressable
                onPress={() => setStep(at as 1 | 2 | 3)}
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
          {step === 1 ? '封面' : step === 2 ? '选择机型' : '确认发布'}
        </Text>
      </View>

      {step === 1 ? (
        <>
          <View style={styles.coverCard}>
            {cover ? (
              <Image source={{uri: cover}} style={styles.coverImg} resizeMode="cover" />
            ) : (
              <View style={styles.coverImg}>
                <Text variant="label" color="muted2">默认封面</Text>
              </View>
            )}
            <View style={styles.coverSide}>
              <Button
                label="选择封面并裁切"
                variant="secondary"
                onPress={() => {
                  void launchImageLibrary({mediaType: 'photo', selectionLimit: 1}, response => {
                    const uri = response.assets?.[0]?.uri;
                    if (uri) setCropUri(uri);
                  });
                }}
              />
              <Text variant="label" color="muted2">
                选完图会按方形居中裁切（圆形表盘只保留中间那一块），不会直接套用原图。
              </Text>
            </View>
          </View>
        </>
      ) : null}

          {step === 2 ? (
        <>
          <Text variant="caption" color="muted" style={styles.headHint}>
            {(connectedModel || initialModel) ? `默认按已连接的机型「${(connectedModel || initialModel)?.label}」发布；同一分辨率的机型通用。` : '同一分辨率的机型通用。'}
          </Text>
          {manualModel ? (
            <View style={styles.manualWarn}>
              <Text variant="label" color="err" weight="700">
                你手动改了机型：装错机型会直接失败，发布前请一定再核对一遍。
              </Text>
            </View>
          ) : null}
          <Pressable onPress={() => setModelOpen(open => !open)} style={styles.modelCurrent}>
            <Text variant="body" weight="700">{model.label}</Text>
            <Text variant="caption" color="muted">{model.resolution}px · {modelOpen ? '收起' : '换机型'}</Text>
          </Pressable>
          {modelOpen ? (
            <View style={styles.modelList}>
              {/* 先把「同分辨率」的机型放前面（这才是能直接装的），其余收进「其它机型」。 */}
              <View style={styles.modelGroup}>
                <Text variant="label" color="muted2" style={styles.modelFamily}>同分辨率（{model.resolution}px）</Text>
                <View style={styles.modelWrap}>
                  {PUBLISH_MODELS.filter(item => item.resolution === model.resolution).map(item => {
                    const active = item.label === model.label;
                    return (
                      <Pressable
                        key={`same-${item.label}`}
                        onPress={() => {
                          setModel(item);
                          setModelOpen(false);
                        }}
                        style={[styles.modelChip, active && styles.modelChipOn]}>
                        <Text variant="caption" weight={active ? '700' : '600'} color={active ? 'accent' : 'text'}>
                          {item.label}
                        </Text>
                        <Text variant="label" color="muted2">{item.resolution}px</Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              <Pressable onPress={() => setShowAllModels(v => !v)} style={styles.modelMore}>
                <Text variant="caption" weight="600" color="accent">
                  {showAllModels ? '收起其它机型' : `其它机型（${PUBLISH_MODELS.length - PUBLISH_MODELS.filter(item => item.resolution === model.resolution).length}）`}
                </Text>
              </Pressable>

              {showAllModels ? PUBLISH_FAMILIES.map(family => {
                const items = PUBLISH_MODELS
                  .filter(item => item.family === family && item.resolution !== model.resolution)
                  .sort((a, b) => b.resolution - a.resolution);
                if (!items.length) return null;
                return (
                  <View key={family} style={styles.modelGroup}>
                    <Text variant="label" color="muted2" style={styles.modelFamily}>{family}</Text>
                    <View style={styles.modelWrap}>
                      {items.map(item => {
                        const active = item.label === model.label;
                        return (
                          <Pressable
                            key={item.label}
                            onPress={() => {
                              setModel(item);
                              setModelOpen(false);
                            }}
                            style={[styles.modelChip, active && styles.modelChipOn]}>
                            <Text variant="caption" weight={active ? '700' : '600'} color={active ? 'accent' : 'text'}>
                              {item.label}
                            </Text>
                            <Text variant="label" color="muted2">{item.resolution}px</Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>
                );
              }) : null}
            </View>
          ) : null}

          {/* FX-2237ch：高级发布设置（网页 `<details>高级发布设置` 的同一组字段）。 */}
          <Pressable onPress={() => setAdvancedOpen(v => !v)} style={styles.moreToggle}>
            <Text variant="label" weight="700" color="accent">
              {advancedOpen ? '收起高级发布设置' : '高级发布设置'}
            </Text>
          </Pressable>
          {advancedOpen ? (
            <View style={styles.advanced}>
              <Text variant="label" color="warn" style={styles.advancedWarn}>
                ⚠ 如果你不清楚以下是什么意思，请不要动它 —— 默认值就是自动选好的，改了会直接影响上架的表盘。
              </Text>

              <Text variant="label" color="muted">表盘版本</Text>
              <TextInput
                value={publishMeta.version === undefined || publishMeta.version === null ? '' : String(publishMeta.version)}
                onChangeText={text => onPublishMetaChange?.({version: text.trim() === '' ? undefined : Math.max(0, Math.min(999, Number(text.replace(/[^0-9]/g, '')) || 0))})}
                placeholder="0"
                placeholderTextColor={colors.muted2}
                keyboardType="number-pad"
                style={styles.input}
              />

              <Text variant="label" color="muted">清单名</Text>
              <View style={styles.chipRow}>
                {['STANDARD', 'DIVIDED'].map(name => (
                  <Pressable
                    key={name}
                    onPress={() => onPublishMetaChange?.({mName: name})}
                    style={[styles.optionChip, (publishMeta.mName || 'STANDARD') === name && styles.optionChipOn]}>
                    <Text variant="label" weight="700" color={(publishMeta.mName || 'STANDARD') === name ? 'accent' : 'text'}>{name}</Text>
                  </Pressable>
                ))}
              </View>

              <Text variant="label" color="muted">发布语言</Text>
              <View style={styles.chipRow}>
                {[['zh-CN', '简体中文'], ['en-US', 'English']].map(([value, label]) => (
                  <Pressable
                    key={value}
                    onPress={() => onPublishMetaChange?.({language: value})}
                    style={[styles.optionChip, (publishMeta.language || 'zh-CN') === value && styles.optionChipOn]}>
                    <Text variant="label" weight="700" color={(publishMeta.language || 'zh-CN') === value ? 'accent' : 'text'}>{label}</Text>
                  </Pressable>
                ))}
              </View>

              <Text variant="label" color="muted">模板编号覆盖（留空 = 自动）</Text>
              <TextInput
                value={String(publishMeta.templateId ?? '')}
                onChangeText={text => onPublishMetaChange?.({templateId: text.replace(/[^0-9]/g, '').slice(0, 20)})}
                placeholder="留空 = 自动"
                placeholderTextColor={colors.muted2}
                keyboardType="number-pad"
                style={styles.input}
              />

              <Text variant="label" color="muted">血统模板编号（留空 = 同模板编号）</Text>
              <TextInput
                value={String(publishMeta.lineageTemplateId ?? '')}
                onChangeText={text => onPublishMetaChange?.({lineageTemplateId: text.replace(/[^0-9]/g, '').slice(0, 20)})}
                placeholder="留空 = 同模板编号"
                placeholderTextColor={colors.muted2}
                keyboardType="number-pad"
                style={styles.input}
              />

              <View style={styles.switchRow}>
                <Text variant="caption" weight="700">清空空键</Text>
                <Switch value={publishMeta.clearEmptyKeys === true} onValueChange={value => onPublishMetaChange?.({clearEmptyKeys: value})} />
              </View>
              <View style={styles.switchRow}>
                <Text variant="caption" weight="700">按发布语言翻译日期标签</Text>
                <Switch value={publishMeta.translateLabels === true} onValueChange={value => onPublishMetaChange?.({translateLabels: value})} />
              </View>

              <Text variant="label" color="muted">主题色（MIP 机型，0–13；不选 = 跟随模板）</Text>
              <View style={styles.chipRow}>
                {Array.from({length: 14}, (_, index) => index).map(index => (
                  <Pressable
                    key={index}
                    onPress={() => onPublishMetaChange?.({watchThemeColor: Number(publishMeta.watchThemeColor) === index ? undefined : index})}
                    style={[styles.optionChip, Number(publishMeta.watchThemeColor) === index && styles.optionChipOn]}>
                    <Text variant="label" weight="700" color={Number(publishMeta.watchThemeColor) === index ? 'accent' : 'text'}>{index}</Text>
                  </Pressable>
                ))}
              </View>
            </View>
          ) : null}
        </>
      ) : null}

      {step === 3 ? (
        <>
          <View style={styles.finalCard}>
            <Text variant="label" color="muted2">本次发布机型</Text>
            <Text variant="headline" weight="800">{model.label}</Text>
            <Text variant="label" color="err" weight="700">机型不对就装不上 —— 发布前再核对一遍</Text>
          </View>

          <View style={styles.uploadRow}>
            <View style={styles.checkBoxOff} />
            <Text variant="caption" weight="700" color="muted2">上传到网页（维护中，已关闭）</Text>
          </View>
          <Text variant="label" color="muted2" style={styles.gapSmall}>
            网站 Bug 修复中，投稿功能已关闭；你仍可自行导出 / 安装，仅自己使用。
          </Text>

          <Text variant="caption" weight="700" color="muted" style={styles.gapSmall}>表盘名称（必填）</Text>
          <TextInput
            value={name}
            onChangeText={setName}
            placeholder="手动输入表盘名称"
            placeholderTextColor={colors.muted2}
            style={styles.input}
          />

          <Pressable onPress={() => setMoreOpen(v => !v)} style={styles.moreToggle}>
            <Text variant="label" weight="700" color="accent">
              {moreOpen ? '收起更多信息' : '更多信息（描述 / 作者，可选）'}
            </Text>
          </Pressable>
          {moreOpen ? (
            <>
              <TextInput
                value={description}
                onChangeText={setDescription}
                placeholder="描述（可选）"
                placeholderTextColor={colors.muted2}
                style={styles.input}
              />
              <TextInput
                value={author}
                onChangeText={setAuthor}
                placeholder="作者名（可选）"
                placeholderTextColor={colors.muted2}
                style={[styles.input, styles.gapSmall]}
              />
            </>
          ) : null}
          {!canPublish ? (
            <Text variant="caption" color="warn" style={styles.gapSmall}>
              发布权属：当前不可发布（登录引力号或检查作品权属后再试）
            </Text>
          ) : null}
        </>
      ) : null}

      {step === 3 ? (
        <>
          <View style={styles.notice}>
            <Text variant="caption" color="muted">将按「{model.label} · {model.resolution}px」发布；同一分辨率的机型通用。</Text>
          </View>
          {errors.length ? (
            <Text variant="caption" color="err" style={styles.gapSmall}>
              {errors.join('；')}
            </Text>
          ) : null}

          {/* FX-2237cc（站长 2026-12-13）：「最后一步发布跟编译是同一个按钮，点了就自动编译，
              别再让用户先点编译、再点发布。」 */}
          <View style={styles.row}>
            <Button
              label={installed ? '重新安装到手表' : '确认发布'}
              onPress={() => onInstall(model)}
              loading={installing || compiling}
              disabled={!name.trim() || compiling || installing || publishing}
            />
          </View>

          {compiled ? (
            <>
              <View style={styles.notice}>
                <Text variant="caption" color="muted">{compiled.label}</Text>
                {compiled.detail ? <Text variant="label" color="muted2">{compiled.detail}</Text> : null}
              </View>

              {/* 装成功之后才问要不要上传到社区（与 C-LINK 一致：先自己用，再决定要不要公开）。 */}
              {installed ? (
                <>
                  <View style={styles.notice}>
                    <Text variant="caption" color="ok" weight="700">已装到手表 · 已存到创作中心 / 我的表盘（未上架只在本机，卸载或换机无法找回）</Text>
                  </View>
                  <View style={styles.ask}>
                    <Text variant="caption" weight="700">要上传到社区吗？</Text>
                    <Text variant="label" color="muted2">
                      上传后会出现在社区；不上传就只留在「我的表盘」，以后在「我的表盘 → ⋯」也能再传。
                    </Text>
                    <View style={styles.row}>
                      {communitySkipped ? (
                        <>
                          <Text variant="label" color="muted" style={styles.savedHint}>
                            已存到「我的表盘」，只有你自己能看到。
                          </Text>
                          <Button label="再上传到社区" variant="ghost" onPress={() => setCommunitySkipped(false)} />
                        </>
                      ) : (
                        <>
                          <Button
                            label={publishLabel}
                            onPress={() => onPublish(model, meta)}
                            loading={publishing}
                            disabled={!canPublish || compiling || installing || publishing}
                          />
                          <Button label="只自己用" variant="ghost" onPress={() => setCommunitySkipped(true)} />
                        </>
                      )}
                    </View>
                  </View>
                </>
              ) : null}
              {!canPublish ? (
                <View style={styles.row}>
                  <Button label="去登录后发布" variant="ghost" onPress={onLogin} />
                </View>
              ) : null}
              {publishedUrl ? (
                <View style={styles.row}>
                  <Button label="分享作品链接" variant="ghost" onPress={() => onShare?.(publishedUrl)} />
                </View>
              ) : null}
            </>
          ) : null}
        </>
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
          <Button label="上一步" variant="ghost" onPress={() => setStep((step - 1) as 1 | 2 | 3)} />
        ) : null}
        {onClose ? <Button label="取消" variant="ghost" onPress={onClose} /> : null}
        {step < 3 ? (
          <Button
            label="下一步"
            onPress={() => setStep((step + 1) as 1 | 2 | 3)}
          />
        ) : null}
      </View>
      {fill ? null : <View style={{height: 24}} />}

      {cropUri ? (
        <CoverCrop
          uri={cropUri}
          onCancel={() => setCropUri('')}
          onDone={data => {
            setCover(data);
            setCropUri('');
          }}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {paddingHorizontal: space.l, paddingTop: space.s},
  /* FX-2237ck：整屏模式（内容滚动 + 底部动作条固定）。 */
  rootFill: {flex: 1, paddingTop: space.s},
  fillScroll: {flex: 1},
  fillContent: {paddingBottom: 12},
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
  steps: {flexDirection: 'row', alignItems: 'center', gap: 6, paddingBottom: space.s},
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
  head: {paddingBottom: space.s},
  headHint: {paddingTop: 2},
  /* FX-2237cf：封面（网页 .fe-pub-cover） */
  coverCard: {flexDirection: 'row', gap: space.m, padding: space.m, borderRadius: radius.lg, backgroundColor: colors.sand, alignItems: 'center'},
  coverImg: {width: 96, height: 96, borderRadius: 48, backgroundColor: colors.panel2, alignItems: 'center', justifyContent: 'center', overflow: 'hidden'},
  coverSide: {flex: 1, minWidth: 0, gap: 8},
  /* 确认页：机型必须显眼（网页 FX-1992）。 */
  finalCard: {gap: 4, padding: space.m, borderRadius: radius.lg, borderWidth: 1.5, borderColor: colors.accent, backgroundColor: colors.accentSoft},
  uploadRow: {flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12},
  checkBoxOff: {width: 22, height: 22, borderRadius: 6, borderWidth: 1.5, borderColor: colors.line, backgroundColor: colors.panel2},
  moreToggle: {paddingVertical: 10},
  advanced: {gap: 6, paddingVertical: 6},
  advancedWarn: {lineHeight: 18},
  chipRow: {flexDirection: 'row', flexWrap: 'wrap', gap: 6},
  optionChip: {paddingHorizontal: 10, paddingVertical: 6, borderRadius: radius.pill, backgroundColor: colors.panel2, borderWidth: 1, borderColor: colors.line},
  optionChipOn: {backgroundColor: colors.accentPill, borderColor: colors.accent},
  switchRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingVertical: 4},
  modelCurrent: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.m,
    paddingVertical: 10,
    borderRadius: radius.md,
    backgroundColor: colors.panel2,
    marginVertical: 6,
  },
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
  label: {paddingTop: 8},
  input: {
    marginTop: 4,
    borderRadius: radius.md,
    backgroundColor: colors.panel2,
    paddingHorizontal: space.m,
    paddingVertical: 10,
    color: colors.text,
    fontSize: 14,
  },
  gapSmall: {marginTop: 6},
  row: {flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingVertical: space.s},
  notice: {padding: space.s, borderRadius: radius.md, backgroundColor: colors.panel2, marginVertical: 4},
  ask: {
    padding: space.m,
    borderRadius: radius.md,
    backgroundColor: colors.accentSoft,
    marginVertical: 6,
    gap: 4,
  },
  savedHint: {alignSelf: 'center'},
});
