import React from 'react';
import Svg, {Circle, G, Path} from 'react-native-svg';
import {colors, type ColorName} from '../design/tokens';

export type IconName =
  | 'dial'
  | 'create'
  | 'device'
  | 'profile'
  | 'search'
  | 'heart'
  | 'back'
  | 'forward'
  | 'close'
  | 'more'
  | 'share'
  | 'download'
  | 'check'
  | 'trash'
  | 'eye'
  | 'eyeOff'
  | 'undo'
  | 'redo'
  | 'plus'
  | 'minus'
  | 'refresh'
  | 'sliders'
  | 'battery'
  | 'layers'
  | 'folder'
  | 'info'
  | 'settings'
  | 'bluetooth'
  | 'offline'
  | 'image'
  | 'clock'
  | 'text'
  | 'shape'
  | 'rotate'
  | 'lock'
  | 'copy'
  | 'star'
  | 'cloud'
  | 'chevronDown'
  | 'chevronRight'
  | 'compass'
  | 'pen';

type Props = {
  name: IconName;
  size?: number;
  color?: ColorName | string;
  strokeWidth?: number;
  /** 只用于「收藏已选中」等真实双态，不是装饰。 */
  filled?: boolean;
};

/** 唯一图标组件：24×24 线性几何，颜色跟 currentColor（这里用 props.color 传）。 */
export function Icon({name, size = 24, color = 'text', strokeWidth = 1.8, filled}: Props) {
  const c = color in colors ? colors[color as ColorName] : color;
  const stroke = filled ? 'none' : c;
  const fill = filled ? c : 'none';

  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <G
        stroke={stroke}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none">
        {ICONS[name](c, fill)}
      </G>
    </Svg>
  );
}

const ICONS: Record<IconName, (c: string, fill: string) => React.ReactNode> = {
  dial: c => (
    <>
      <Circle cx={12} cy={12} r={9} stroke={c} />
      <Path d="M12 7.5V12l3 2" stroke={c} />
      <Path d="M12 3v1.5M21 12h-1.5M12 21v-1.5M3 12h1.5" stroke={c} strokeOpacity={0.5} />
    </>
  ),
  create: c => (
    <>
      <Path d="M4 20h4l10-10-4-4L4 16v4z" stroke={c} />
      <Path d="M13 6l5 5" stroke={c} />
    </>
  ),
  device: c => (
    <>
      <Path d="M8 3h8M8 21h8" stroke={c} />
      <Path d="M6 6h12v12H6z" stroke={c} />
      <Circle cx={12} cy={12} r={3.2} stroke={c} />
    </>
  ),
  profile: c => (
    <>
      <Circle cx={12} cy={8.5} r={3.5} stroke={c} />
      <Path d="M5 20c.8-3.4 3.6-5.2 7-5.2s6.2 1.8 7 5.2" stroke={c} />
    </>
  ),
  search: c => (
    <>
      <Circle cx={11} cy={11} r={6.2} stroke={c} />
      <Path d="M15.6 15.6L20 20" stroke={c} />
    </>
  ),
  heart: (c, fill) => (
    <Path
      d="M12 20s-7.5-4.4-7.5-10A4.5 4.5 0 0 1 12 6.8 4.5 4.5 0 0 1 19.5 10c0 5.6-7.5 10-7.5 10z"
      stroke={c}
      fill={fill}
    />
  ),
  back: c => <Path d="M14.5 5L8 12l6.5 7" stroke={c} />,
  forward: c => <Path d="M9.5 5L16 12l-6.5 7" stroke={c} />,
  close: c => <Path d="M6 6l12 12M18 6L6 18" stroke={c} />,
  more: c => (
    <>
      <Circle cx={12} cy={5.5} r={1.4} fill={c} stroke="none" />
      <Circle cx={12} cy={12} r={1.4} fill={c} stroke="none" />
      <Circle cx={12} cy={18.5} r={1.4} fill={c} stroke="none" />
    </>
  ),
  share: c => (
    <>
      <Path d="M12 15V4" stroke={c} />
      <Path d="M8.5 7.5L12 4l3.5 3.5" stroke={c} />
      <Path d="M6 11.5V18a1.5 1.5 0 0 0 1.5 1.5h9A1.5 1.5 0 0 0 18 18v-6.5" stroke={c} />
    </>
  ),
  download: c => (
    <>
      <Path d="M12 4v10M8 10.5l4 4 4-4" stroke={c} />
      <Path d="M5 19h14" stroke={c} />
    </>
  ),
  check: c => <Path d="M5 12.5l4.5 4.5L19 7" stroke={c} />,
  trash: c => (
    <>
      <Path d="M5 7h14M10 7V5h4v2M7 7l1 13h8l1-13" stroke={c} />
      <Path d="M10.5 10.5v6M13.5 10.5v6" stroke={c} strokeOpacity={0.6} />
    </>
  ),
  eye: c => (
    <>
      <Path d="M2.5 12S6 6.5 12 6.5 21.5 12 21.5 12 18 17.5 12 17.5 2.5 12 2.5 12z" stroke={c} />
      <Circle cx={12} cy={12} r={2.6} stroke={c} />
    </>
  ),
  eyeOff: c => (
    <>
      <Path d="M2.5 12S6 6.5 12 6.5c1.7 0 3.2.4 4.5 1M21.5 12S18 17.5 12 17.5c-1.7 0-3.2-.4-4.5-1" stroke={c} />
      <Path d="M4 4l16 16" stroke={c} />
    </>
  ),
  undo: c => (
    <>
      <Path d="M8 7L4 11l4 4" stroke={c} />
      <Path d="M4 11h9a6 6 0 0 1 0 12h-1" stroke={c} />
    </>
  ),
  redo: c => (
    <>
      <Path d="M16 7l4 4-4 4" stroke={c} />
      <Path d="M20 11h-9a6 6 0 0 0 0 12h1" stroke={c} />
    </>
  ),
  plus: c => <Path d="M12 5v14M5 12h14" stroke={c} />,
  minus: c => <Path d="M5 12h14" stroke={c} />,
  refresh: c => (
    <>
      <Path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3" stroke={c} />
      <Path d="M19.8 4v4.2h-4.2" stroke={c} />
    </>
  ),
  sliders: c => (
    <>
      <Path d="M4 7h10M18 7h2M4 17h4M12 17h8" stroke={c} />
      <Circle cx={16} cy={7} r={2} stroke={c} />
      <Circle cx={10} cy={17} r={2} stroke={c} />
    </>
  ),
  battery: c => (
    <>
      <Path d="M3 8h15v8H3z" stroke={c} />
      <Path d="M20 10.5v3" stroke={c} />
      <Path d="M5.5 10.5h6v3h-6z" fill={c} stroke="none" />
    </>
  ),
  layers: c => (
    <>
      <Path d="M12 3l8 4.5-8 4.5-8-4.5L12 3z" stroke={c} />
      <Path d="M4 12.5L12 17l8-4.5M4 16.5L12 21l8-4.5" stroke={c} />
    </>
  ),
  folder: c => <Path d="M3 6h6l2 2.5h10V19H3V6z" stroke={c} />,
  info: c => (
    <>
      <Circle cx={12} cy={12} r={9} stroke={c} />
      <Path d="M12 11v5.5" stroke={c} />
      <Circle cx={12} cy={8} r={1.1} fill={c} stroke="none" />
    </>
  ),
  settings: c => (
    <>
      <Circle cx={12} cy={12} r={3} stroke={c} />
      <Path
        d="M12 3.2l1.4 2.1 2.5-.6.6 2.5 2.1 1.4-1.1 2.3 1.1 2.3-2.1 1.4-.6 2.5-2.5-.6L12 20.8l-1.4-2.1-2.5.6-.6-2.5-2.1-1.4L6.5 13l-1.1-2.3 2.1-1.4.6-2.5 2.5.6L12 3.2z"
        stroke={c}
      />
    </>
  ),
  bluetooth: c => (
    <>
      <Path d="M8 7.5L16 16 12 19.5V4.5L16 8l-8 8.5" stroke={c} />
    </>
  ),
  offline: c => (
    <>
      <Path d="M3 9c5-4 13-4 18 0M6.5 12.5c3.3-2.4 7.7-2.4 11 0" stroke={c} />
      <Circle cx={12} cy={17} r={1.4} fill={c} stroke="none" />
      <Path d="M4 4l16 16" stroke={c} />
    </>
  ),
  image: c => (
    <>
      <Path d="M4 5h16v14H4z" stroke={c} />
      <Circle cx={9} cy={10} r={1.7} stroke={c} />
      <Path d="M4.5 17l4.5-4.5 3.5 3.5 3-2.5 4 3.5" stroke={c} />
    </>
  ),
  clock: c => (
    <>
      <Circle cx={12} cy={12} r={8.5} stroke={c} />
      <Path d="M12 7.5V12l3.5 2" stroke={c} />
    </>
  ),
  text: c => <Path d="M5 6h14M12 6v13M9 19h6" stroke={c} />,
  shape: c => <Path d="M12 4l8 14H4L12 4z" stroke={c} />,
  rotate: c => (
    <>
      <Path d="M12 5a7 7 0 1 1-6.5 4.5" stroke={c} />
      <Path d="M4.5 4v5h5" stroke={c} />
    </>
  ),
  lock: c => (
    <>
      <Path d="M6 11h12v9H6z" stroke={c} />
      <Path d="M8.5 11V8a3.5 3.5 0 0 1 7 0v3" stroke={c} />
    </>
  ),
  copy: c => (
    <>
      <Path d="M9 9h11v11H9z" stroke={c} />
      <Path d="M15 9V4H4v11h5" stroke={c} />
    </>
  ),
  star: (c, fill) => (
    <Path
      d="M12 4l2.5 5.1 5.6.8-4 3.9.9 5.6-5-2.6-5 2.6.9-5.6-4-3.9 5.6-.8L12 4z"
      stroke={c}
      fill={fill}
    />
  ),
  cloud: c => (
    <Path
      d="M7.5 18.5h9.2a3.8 3.8 0 0 0 .4-7.6A5.5 5.5 0 0 0 6.9 10a4.3 4.3 0 0 0 .6 8.5z"
      stroke={c}
    />
  ),
  chevronDown: c => <Path d="M6 9.5l6 6 6-6" stroke={c} />,
  chevronRight: c => <Path d="M9.5 6l6 6-6 6" stroke={c} />,
  compass: c => (
    <>
      <Circle cx={12} cy={12} r={8.5} stroke={c} />
      <Path d="M15.5 8.5l-2.2 5.2-5.3 2.3 2.2-5.2 5.3-2.3z" stroke={c} strokeLinejoin="round" />
    </>
  ),
  pen: c => (
    <>
      <Path d="M4 20h4L18 10l-4-4L4 16v4z" stroke={c} />
      <Path d="M12 6l4 4" stroke={c} />
    </>
  ),
};
