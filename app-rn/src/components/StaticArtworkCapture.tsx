/**
 * StaticArtworkCapture —— 只渲染「静态层」并截图，作为发布时的烘焙背景（FX-2161）。
 *
 * 为什么需要：混排设计（文字/图片/形状 + 动态组件）在服务端编译时必须有烘焙背景，
 * 否则按 R12-b 拒绝。这里用编辑器同一套 `WatchCanvas`，把**动态层过滤掉**后在屏幕外
 * 以 800 渲染再截图 —— 不会把时间/步数烘进背景。
 */
import React, {useCallback, useRef, useState} from 'react';
import {View} from 'react-native';
import {captureRef} from 'react-native-view-shot';
import {WatchCanvas} from '../features/editor/canvas/WatchCanvas';
import type {EditorDesign} from '../domain/types';

const STATIC_KINDS = new Set(['text', 'image', 'shape', 'bgImage']);

export function useStaticArtwork(design: EditorDesign | null | undefined) {
  const ref = useRef<View | null>(null);
  const [on, setOn] = useState(false);

  const capture = useCallback(async (): Promise<string | undefined> => {
    if (!design) return undefined;
    const layers = (design.layers ?? []).filter(l => STATIC_KINDS.has(l.kind) && l.visible !== false);
    if (!layers.length) return undefined;
    setOn(true);
    await new Promise(resolve => setTimeout(resolve, 220));
    try {
      if (!ref.current) return undefined;
      return await captureRef(ref, {format: 'png', quality: 1, result: 'base64'});
    } catch {
      return undefined;
    } finally {
      setOn(false);
    }
  }, [design]);

  const node = on && design ? (
    <View
      ref={ref}
      collapsable={false}
      pointerEvents="none"
      style={{position: 'absolute', left: -4000, top: 0, width: 800, height: 800}}>
      <WatchCanvas
        design={{...design, layers: (design.layers ?? []).filter(l => STATIC_KINDS.has(l.kind))}}
        size={800}
        time="10:10"
      />
    </View>
  ) : null;

  return {capture, node};
}
