/**
 * BackButton —— 全站唯一的「返回上一层」按钮（FX-2237bs）
 *
 * 站长 2026-12-13：「参照网页端的设计，左上角还是放一个返回的按钮合理一些」。
 * 网页端（`src/web/styles/ui-buttons.css` 的 `.ui-back`）就是一个 36px 高的小胶囊：
 * 箭头 + 「返回」。App 与顶栏关闭 / 选择共用 HeaderPill 这一份形状。
 */
import React from 'react';
import {HeaderPill} from './HeaderPill';

export function BackButton({onPress, label = '返回', onDark = false}: {onPress: () => void; label?: string; onDark?: boolean}) {
  return <HeaderPill label={label} onPress={onPress} icon="back" onDark={onDark} />;
}