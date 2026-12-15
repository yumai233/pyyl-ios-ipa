/**
 * AiPanel.tsx — 完整编辑器内的 AI 助手（beta）
 *
 * 站长 2026-12-15 拍板：接编辑器内 AI 面板。这里不做“假聊天”：
 *   · 真调账号口 `/api/account/ai/chat`（服务端 runAiChatForDesign，与后台同一套模型/兜底）；
 *   · 返回的 spec 转成设计稿，走 editor.importPackage 一次性替换画布（可继续手动改）；
 *   · 失败如实显示服务端 code/message，不伪造成功。
 *
 * 不返回/显示 API Key；AI 生成内容只在本机编辑，发布仍走原有审核链。
 */
import React, {useCallback, useState} from 'react';
import {Alert, ScrollView, StyleSheet, TextInput, View} from 'react-native';
import {colors, radius, space} from '../../../design/tokens';
import {Text} from '../../../ui/Text';
import {Button} from '../../../ui/Button';
import {Chip} from '../../../ui/Chip';
import {designJsonFromEditor} from '../../../editor-core/designFromEditor.mjs';
import {aiChatDesign, type AiWatchfaceSpec} from '../../../data/remote/aiDesign';
import type {ProEditor} from '../useProEditor';

const CANVAS = 466;

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));

function specSide(spec: AiWatchfaceSpec): number {
  const text = String(spec.resolution || '390x390');
  const n = Number(text.split('x')[0]);
  return Number.isFinite(n) && n >= 200 ? n : 390;
}

function specToEditorDesign(spec: AiWatchfaceSpec, name: string): Record<string, any> {
  const side = specSide(spec);
  const scale = CANVAS / side;
  const theme = spec.theme || {};
  const elements = Array.isArray(spec.elements) ? spec.elements : [];
  const time = elements.find(item => item.type === 'time') || {type: 'time', size: Math.round(side * 0.26)};
  const date = elements.find(item => item.type === 'date') || null;
  const metrics = elements.filter(item => ['battery', 'step', 'hr'].includes(String(item.type)));
  const fontSize = (raw: unknown, fallback: number, min: number, max: number) =>
    clamp(Math.round((Number(raw) || fallback) * scale), min, max);
  const layout = String(spec.layout || 'stack');
  const timeH = clamp(Math.round((Number(time.size) || side * 0.26) * scale * 1.32 / CANVAS), 0.11, 0.34);
  let y = layout === 'stack-top' ? 0.33 : layout === 'stack-bottom' ? 0.58 : 0.44;
  const layers: any[] = [{
    id: 'ai-time',
    kind: 'time',
    name: '时间',
    x: 0.5,
    y,
    w: 0.8,
    h: timeH,
    fontSize: fontSize(time.size, side * 0.26, 24, 210),
    color: String(time.color || theme.text || '#FFFFFF'),
    fontWeight: 800,
    align: 'center',
    opacity: 1,
    rotation: 0,
    visible: true,
  }];
  let cursor = y + timeH / 2 + 0.035;
  if (date) {
    const dateH = clamp(Math.round((Number(date.size) || side * 0.072) * scale * 1.5 / CANVAS), 0.05, 0.14);
    layers.push({
      id: 'ai-date',
      kind: 'date',
      name: '日期',
      x: 0.5,
      y: cursor + dateH / 2,
      w: 0.7,
      h: dateH,
      fontSize: fontSize(date.size, side * 0.072, 12, 54),
      color: String(date.color || theme.sub || '#9AA3AD'),
      fontWeight: 600,
      align: 'center',
      opacity: 1,
      rotation: 0,
      visible: true,
    });
    cursor += dateH / 2 + 0.035;
  }
  if (metrics.length) {
    const metricH = 0.075;
    const gap = 0.035;
    const width = Math.min(0.26, (1 - gap * (metrics.length - 1)) / Math.max(1, metrics.length));
    metrics.forEach((item, index) => {
      const kind = item.type === 'step' ? 'steps' : item.type === 'hr' ? 'heart' : 'battery';
      const x = metrics.length === 1 ? 0.5 : 0.5 + (index - (metrics.length - 1) / 2) * (width + gap);
      layers.push({
        id: `ai-${kind}-${index}`,
        kind,
        name: item.type === 'step' ? '步数' : item.type === 'hr' ? '心率' : '电量',
        x,
        y: cursor + metricH / 2,
        w: width,
        h: metricH,
        fontSize: fontSize(item.size, side * 0.062, 12, 54),
        color: String(item.color || theme.text || '#FFFFFF'),
        fontWeight: 700,
        align: 'center',
        opacity: 1,
        rotation: 0,
        visible: true,
      });
    });
  }
  const built = designJsonFromEditor({
    id: `ai-${Date.now().toString(36)}`,
    name,
    targetId: 'pace-4',
    palette: [String(theme.bg || '#0B0E14'), String(theme.accent || '#FFFFFF')],
    layers,
    updatedAt: new Date().toISOString(),
  } as any, {name, targetId: 'pace-4'});
  if (!built?.ok || !built.design) throw new Error(built?.message || 'AI 设计稿没有可识别元素');
  return built.design as Record<string, any>;
}

export function AiPanel({editor}: {editor: ProEditor}) {
  const [mode, setMode] = useState<'random' | 'prompt'>('random');
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  const generate = useCallback(async () => {
    if (mode === 'prompt' && !prompt.trim()) {
      setMessage('请先写一句想要的样子，或切到「随机」。');
      return;
    }
    setBusy(true);
    setMessage('');
    try {
      const out = await aiChatDesign({
        prompt: mode === 'prompt' ? prompt.trim() : '',
        mode,
        styleBias: '极简',
        resolutions: [`${editor.target}x${editor.target}`],
      });
      const name = String(out.spec?.name || prompt.trim() || 'AI 表盘').slice(0, 20) || 'AI 表盘';
      const design = specToEditorDesign(out.spec, name);
      await editor.importPackage({name, design});
      setMessage(`${out.fallback ? 'AI 返回内容无法解析，已用本地设计 DNA 生成；' : ''}${out.note || ''}已替换当前画布：${name}。可继续手动调整。`);
    } catch (error) {
      setMessage(`生成失败：${String((error as Error)?.message || error)}`);
    } finally {
      setBusy(false);
    }
  }, [editor, mode, prompt]);

  const askGenerate = useCallback(() => {
    Alert.alert(
      'AI 生成表盘',
      '会替换当前画布（当前未保存的改动会丢）。生成后仍可手动修改、保存和发布。',
      [
        {text: '取消', style: 'cancel'},
        {text: '生成', onPress: () => void generate()},
      ],
    );
  }, [generate]);

  return (
    <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <View style={styles.head}>
        <Text variant="secondary" weight="700">AI 助手</Text>
        <Text variant="label" weight="700" color="muted2" style={styles.beta}>beta</Text>
      </View>
      <Text variant="label" color="muted2" style={styles.hint}>
        说一句想要的感觉，AI 会生成时间 / 日期 / 电量 / 步数 / 心率的完整排版并替换画布；
        不写描述就随机生成。每次生成都会先确认，不会偷偷覆盖。
      </Text>
      <View style={styles.chips}>
        <Chip label="随机" selected={mode === 'random'} onPress={() => setMode('random')} />
        <Chip label="按描述" selected={mode === 'prompt'} onPress={() => setMode('prompt')} />
      </View>
      {mode === 'prompt' ? (
        <TextInput
          value={prompt}
          onChangeText={setPrompt}
          placeholder="例如：深蓝夜跑、金色大时间、只留日期和心率"
          placeholderTextColor={colors.muted2}
          multiline
          style={styles.input}
        />
      ) : null}
      <Button label={busy ? 'AI 生成中…' : '生成并替换画布'} full loading={busy} disabled={busy} onPress={askGenerate} />
      {message ? (
        <View style={[styles.notice, /失败/.test(message) && styles.noticeErr]}>
          <Text variant="label" color={/失败/.test(message) ? 'err' : 'muted'}>{message}</Text>
        </View>
      ) : null}
      <Text variant="label" color="muted2" style={styles.foot}>
        服务端只在生成时调用你配置的 AI 提供方；密钥不会下发到手机。生成结果请自行检查后再发布。
      </Text>
      <View style={{height: 60}} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: {paddingHorizontal: space.l, paddingTop: space.s},
  head: {flexDirection: 'row', alignItems: 'center', gap: space.s},
  beta: {paddingHorizontal: 6, paddingVertical: 2, borderRadius: radius.sm, backgroundColor: colors.sand},
  hint: {marginTop: space.s, lineHeight: 19},
  chips: {flexDirection: 'row', gap: space.s, marginVertical: space.m},
  input: {
    minHeight: 88,
    borderRadius: radius.md,
    backgroundColor: colors.panel2,
    color: colors.text,
    padding: space.m,
    marginBottom: space.m,
    textAlignVertical: 'top',
  },
  notice: {marginTop: space.m, padding: space.m, borderRadius: radius.md, backgroundColor: colors.panel2},
  noticeErr: {borderWidth: 1, borderColor: colors.err},
  foot: {marginTop: space.l, lineHeight: 18},
});
