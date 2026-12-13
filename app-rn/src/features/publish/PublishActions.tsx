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
import {StyleSheet, TextInput, View} from 'react-native';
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

export type PublishMeta = {name: string; description: string; author: string};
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
}: PublishActionsProps) {
  const [model, setModel] = useState<PublishModel>(initialModel ?? DEFAULT_PUBLISH_MODEL);
  const [modelOpen, setModelOpen] = useState(true);
  const [name, setName] = useState(defaultName);
  const [author, setAuthor] = useState(defaultAuthor);
  const [description, setDescription] = useState(defaultDescription);
  const [communitySkipped, setCommunitySkipped] = useState(false);
  const meta = useMemo<PublishMeta>(() => ({name: name.trim(), description: description.trim(), author: author.trim()}), [name, description, author]);
  const compiling = busy === 'compile';
  const installing = busy === 'install';
  const publishing = busy === 'publish';

  return (
    <View style={styles.root}>
      <View style={styles.head}>
        <Text variant="headline" weight="800">安装 / 发布</Text>
        <Text variant="caption" color="muted" style={styles.headHint}>
          先选安装到哪个机型；同一分辨率的机型通用。
        </Text>
      </View>

      <Pressable onPress={() => setModelOpen(open => !open)} style={styles.modelCurrent}>
        <Text variant="body" weight="700">{model.label}</Text>
        <Text variant="caption" color="muted">{model.resolution}px · {modelOpen ? '收起' : '换机型'}</Text>
      </Pressable>
      {modelOpen ? (
        <View style={styles.modelList}>
          {PUBLISH_FAMILIES.map(family => {
            const items = PUBLISH_MODELS.filter(item => item.family === family);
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
          })}
        </View>
      ) : null}

      <Text variant="caption" weight="700" color="muted" style={styles.label}>表盘名称</Text>
      <TextInput value={name} onChangeText={setName} placeholder="表盘名称" placeholderTextColor={colors.muted2} style={styles.input} />
      <TextInput
        value={description}
        onChangeText={setDescription}
        placeholder="描述（发布到网站时可选）"
        placeholderTextColor={colors.muted2}
        style={[styles.input, styles.gapSmall]}
      />
      <TextInput
        value={author}
        onChangeText={setAuthor}
        placeholder="作者名（可选）"
        placeholderTextColor={colors.muted2}
        style={[styles.input, styles.gapSmall]}
      />

      {errors.length ? (
        <Text variant="caption" color="err" style={styles.gapSmall}>
          {errors.join('；')}
        </Text>
      ) : null}

      <View style={styles.row}>
        <Button
          label={compiled ? `重新编译（${model.label}）` : `确认，为 ${model.label} 编译`}
          onPress={() => onCompile(model)}
          loading={compiling}
          disabled={compiling || installing || publishing}
        />
      </View>

      {compiled ? (
        <>
          <View style={styles.notice}>
            <Text variant="caption" color="muted">{compiled.label}</Text>
            {compiled.detail ? <Text variant="label" color="muted2">{compiled.detail}</Text> : null}
          </View>
          <View style={styles.row}>
            <Button label="自己用：安装到手表" onPress={() => onInstall(model)} loading={installing} disabled={compiling || installing || publishing} />
          </View>
          {/* FX-2237aq（站长 2026-12-13）：「先装，装完再问要不要上传到社区」——
              没装成功之前不出现社区询问，避免用户以为必须先发布才能自己用。 */}
          {installed ? (
            <>
              <View style={styles.notice}>
                <Text variant="caption" color="ok" weight="700">已装到手表</Text>
              </View>
              <View style={styles.ask}>
                <Text variant="caption" weight="700">要上传到社区吗？</Text>
                <Text variant="label" color="muted2">
                  上传后会出现在社区；不上传就只留在「我的表盘」，自己随时可以装。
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

      {message ? (
        <View style={styles.notice}>
          <Text variant="caption" color="muted">{message}</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {paddingHorizontal: space.l, paddingTop: space.s},
  head: {paddingBottom: space.s},
  headHint: {paddingTop: 2},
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
  modelWrap: {flexDirection: 'row', flexWrap: 'wrap', gap: 6},
  modelChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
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
