/**
 * iconCatalog.ts —— 内置图标的「分组 + 智能推荐」（与网页 `builtinIconGroups` / `recommendationTokens` 同一套）
 *
 * 站长 2026-12-14：「换图标跟网页完全不一样……网页有分类计数、还有智能推荐，推荐的放最上面。」
 *
 * 数据源仍是唯一真源 `FaceIconCatalog.mjs`（FACE_ICONS / OPEN_ICONS），
 * 这里只做**分组标签**与**推荐打分**，不复制图形。
 */
import {FACE_ICONS, OPEN_ICONS} from '../../../../../src/watchfaces/editor/FaceIconCatalog.mjs';

type IconItem = {id: string; label?: string; zh?: string; name?: string; group?: string; paint?: any};

/* 与网页 `ICON_GROUPS` 同一份分组（健康 / 运动 / 数据）。 */
const GROUPS: {label: string; ids: string[]}[] = [
  {label: '健康', ids: ['heart', 'heart-fill', 'flame', 'water', 'sleep', 'mind', 'thermometer']},
  {label: '运动', ids: ['step', 'run', 'bike', 'hiking', 'yoga', 'mountain', 'stairs', 'trophy', 'flag']},
  {label: '数据', ids: ['timer', 'speed', 'trend', 'bolt', 'calendar', 'sun', 'twilight']},
];

export type IconGroup = {label: string; items: IconItem[]};

export function iconGroups(): IconGroup[] {
  const all = FACE_ICONS as IconItem[];
  const open = OPEN_ICONS as IconItem[];
  const listed = new Set<string>([...GROUPS.flatMap(group => group.ids), ...open.map(item => item.id)]);
  const groups: IconGroup[] = GROUPS.map(group => ({
    label: group.label,
    items: [
      ...group.ids.map(id => all.find(item => item.id === id)).filter(Boolean) as IconItem[],
      ...open.filter(item => item.group === group.label),
    ],
  }));
  const rest = all.filter(item => !listed.has(item.id));
  const other = [...rest, ...open.filter(item => item.group === '其它')];
  if (other.length) groups.push({label: '其它', items: other});
  return groups.filter(group => group.items.length);
}

/* 与网页同一张「指标 → 关键词」表：用来给图标打分。 */
const TOKENS: Record<string, string[]> = {
  heartRate: ['heart', 'pulse', '心率'],
  steps: ['step', 'walk', 'footprint', '步数'],
  calories: ['fire', 'flame', 'calorie', '卡路里'],
  kcal: ['fire', 'flame', 'calorie', '卡路里'],
  battery: ['battery', '电量'],
  sleep: ['sleep', 'moon', '睡眠'],
  sleep_score: ['sleep', 'moon', '睡眠'],
  sleepScore: ['sleep', 'moon', '睡眠'],
  temperature: ['temperature', 'thermometer', '温度'],
  elevation: ['mountain', 'elevation', '海拔'],
  floors: ['stairs', 'floor', '爬楼'],
  exercise: ['exercise', 'run', 'activity', '运动'],
  stress: ['pulse', 'stress', '压力'],
  stamina: ['battery', 'stamina', '体能'],
  barometer: ['gauge', 'pressure', '气压', '压力'],
  date_year: ['calendar', 'date', '年份'],
  time: ['clock', 'time', '时间'],
  date: ['calendar', 'date', '日期'],
  notification: ['bell', 'notify', '通知'],
  weather: ['sun', 'cloud', 'weather', '天气'],
  altitude: ['mountain', 'elevation', '海拔'],
  distance: ['route', 'distance', '距离'],
};

export function recommendationTokens(component: any): string[] {
  const metric = String(component?.binding?.metric || component?.type || '');
  return TOKENS[metric] ?? [];
}

export function recommendationScore(item: IconItem, tokens: string[]): number {
  const hay = `${item.id || ''} ${item.label || ''} ${item.zh || ''} ${item.name || ''}`.toLowerCase();
  return tokens.reduce((sum, token) => sum + (token && hay.includes(token.toLowerCase()) ? 1 : 0), 0);
}
