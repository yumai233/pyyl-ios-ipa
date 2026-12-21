/**
 * fontRecommend.ts —— 简易编辑器字体选择的轻量智能推荐（纯函数，不碰网络/图片解码）
 *
 * 站长 2026-12-21：「官方字库、开源字体要有轻量智能推荐：打开后按当前背景 / 画面
 * 快速推荐适合的字体或字库，低内存，不乱猜。」
 *
 * 原则：
 *   · 只使用已经拿到的可靠元数据：壁纸明暗（wallpaperTone）、是否需要中文、当前元素类型、
 *     字体自带的 categories / cjk / weight（服务端 index.json 字段）；
 *   · 不下载字体字节、不读像素、不按名字猜风格；
 *   · 官方字模没有风格元数据，只按「当前元素用途 + 字模种类/角色」匹配，绝不按名字编造风格；
 *   · 没有正分结果就返回空数组，界面不硬塞推荐。
 */
export type FontTone = 'light' | 'dark';

export type FontRecommendContext = {
  /** 当前壁纸明暗（wallpaperTone 的实测结果）。 */
  tone: FontTone;
  /** 当前画面里是否有中文文字（有文本层中文 / 中文日期时才需要 CJK 字体）。 */
  needsCjk?: boolean;
  /** 当前背景是否是照片（照片画面较杂，优先干净的无衬线 / 展示体）。 */
  hasPhoto?: boolean;
  /** 当前元素的用途：digits/time/date/weekday/battery/metrics/text…（由图层 kind 映射）。 */
  role?: string;
  /** 官方字模弹窗当前分类：digits / week / month。 */
  officialKind?: 'digits' | 'week' | 'month';
};

export type OpenFontCandidate = {
  id: string;
  family: string;
  nameZh?: string;
  cjk?: boolean;
  categories?: string[];
  weight?: string;
  bytes?: number;
};

export type OfficialFontCandidate = {
  id: string;
  name?: string;
  kind?: string;
  kindLabel?: string;
  role?: string;
  roleLabel?: string;
};

export type FontRecommendItem<T> = {item: T; score: number; reason: string};

function maxWeightOf(text?: string): number {
  const nums = String(text || '').match(/\d{3,4}/g);
  if (!nums?.length) return 0;
  return Math.max(...nums.map(n => Number(n) || 0));
}

function hasCategory(item: OpenFontCandidate, words: string[]): boolean {
  const cats = (item.categories || []).join(' ');
  return words.some(word => cats.includes(word));
}

function isNumericRole(role?: string): boolean {
  return [
    'digits', 'time', 'hours', 'minutes', 'seconds',
    'date', 'weekday', 'battery', 'metrics',
    'steps', 'calories', 'heart', 'slot',
  ].includes(String(role || ''));
}

export function openFontRecommendReason(ctx: FontRecommendContext): string {
  const bits = [ctx.tone === 'dark' ? '深色背景' : '亮色背景'];
  if (ctx.hasPhoto) bits.push('照片底');
  if (ctx.needsCjk) bits.push('含中文');
  const role = String(ctx.role || '');
  if (isNumericRole(role)) {
    bits.push('数字读数');
  } else if (role === 'text') {
    bits.push('文字');
  }
  return bits.join(' · ');
}

/**
 * 开源字体推荐：按字体元数据打分，取前 limit 个（默认 3）。同分保持服务端原顺序。
 */
export function recommendOpenFonts<T extends OpenFontCandidate>(
  list: T[],
  ctx: FontRecommendContext,
  limit = 3,
): FontRecommendItem<T>[] {
  const role = String(ctx.role || '');
  const numericRole = isNumericRole(role);
  const scored = (Array.isArray(list) ? list : []).map((item, index) => {
    if (!item || !item.id) return {item, index, score: -Infinity};
    if (ctx.needsCjk && item.cjk !== true) return {item, index, score: -Infinity};
    let score = 0;
    if (ctx.needsCjk && item.cjk) score += 4;
    if (!ctx.needsCjk) score += item.cjk ? 0 : 1;

    const display = hasCategory(item, ['展示']);
    const sport = hasCategory(item, ['运动']);
    const mono = hasCategory(item, ['等宽']);
    const sans = hasCategory(item, ['无衬线']);
    const serif = hasCategory(item, ['衬线']);
    const hand = hasCategory(item, ['手写']);
    const heft = maxWeightOf(item.weight);

    if (numericRole) {
      if (sport || mono) score += 3;
      if (display) score += 2;
      if (sans) score += 2;
      if (hand) score -= 3;
      if (serif) score -= 1;
      if (heft >= 700) score += 1;
    } else if (role === 'text') {
      if (sans) score += 2;
      if (serif) score += 2;
      if (hand) score += 1;
      if (display) score += 1;
      if (mono) score -= 1;
    }

    if (ctx.tone === 'dark') {
      if (display || sport) score += 1;
      if (heft >= 700) score += 1;
    } else {
      if (sans || serif) score += 1;
    }
    if (ctx.hasPhoto) {
      if (sans || display) score += 2;
      if (hand || serif) score -= 1;
    }
    return {item, index, score};
  }).filter(entry => Number.isFinite(entry.score) && entry.score > 0);

  scored.sort((a, b) => (b.score - a.score) || (a.index - b.index));
  const reason = openFontRecommendReason(ctx);
  return scored.slice(0, Math.max(0, limit)).map(entry => ({item: entry.item, score: entry.score, reason}));
}

const OFFICIAL_ROLE_BY_LAYER: Record<string, string> = {
  time: 'time',
  hours: 'time',
  minutes: 'time',
  seconds: 'time',
  date: 'date',
  weekday: 'date',
  battery: 'battery',
  steps: 'data',
  calories: 'data',
  heart: 'data',
  heartRate: 'data',
  slot: 'complication',
};

export function officialRoleForLayer(kind?: string): string {
  const key = String(kind || '');
  if (OFFICIAL_ROLE_BY_LAYER[key]) return OFFICIAL_ROLE_BY_LAYER[key];
  if (key === 'digits') return 'time';
  return '';
}

export function officialFontRecommendReason(ctx: FontRecommendContext): string {
  const bits: string[] = [];
  const kind = ctx.officialKind;
  if (kind === 'digits') bits.push('数字字模');
  else if (kind === 'week') bits.push('星期字模');
  else if (kind === 'month') bits.push('月份字模');
  const role = officialRoleForLayer(ctx.role);
  if (role === 'time') bits.push('时间元素');
  else if (role === 'date') bits.push('日期元素');
  else if (role === 'battery') bits.push('电量元素');
  else if (role === 'data') bits.push('数据元素');
  else if (role === 'complication') bits.push('控件槽');
  return bits.length ? `按当前元素匹配 · ${bits.join(' / ')}` : '按当前元素匹配';
}

/**
 * 官方字库推荐：只按「种类 / 角色 / 明确的风格词」这三类可靠信息打分；
 * 没有风格信息的字模不会被编造理由，只在种类或角色命中时进入推荐。
 */
export function recommendOfficialFonts<T extends OfficialFontCandidate>(
  list: T[],
  ctx: FontRecommendContext,
  limit = 3,
): FontRecommendItem<T>[] {
  const wantKind = ctx.officialKind || '';
  const wantRole = officialRoleForLayer(ctx.role);
  const toneWords = ctx.tone === 'dark'
    ? ['粗', '黑', '重', 'bold', 'heavy']
    : ['细', '轻', 'light', 'thin'];
  const scored = (Array.isArray(list) ? list : []).map((item, index) => {
    if (!item || !item.id) return {item, index, score: -Infinity};
    let score = 0;
    if (wantKind && String(item.kind || '') === wantKind) score += 3;
    if (wantRole && String(item.role || '') === wantRole) score += 2;
    const hay = `${item.roleLabel || ''} ${item.kindLabel || ''} ${item.name || ''}`.toLowerCase();
    if (wantRole) {
      const roleMarks: Record<string, string[]> = {
        time: ['时间', 'time'],
        date: ['日期', 'date'],
        battery: ['电量', 'battery'],
        data: ['数据', '步数', '心率', '卡路里', 'data'],
        complication: ['控件', 'complication'],
      };
      if ((roleMarks[wantRole] || []).some(word => hay.includes(word))) score += 1;
    }
    if (toneWords.some(word => hay.includes(word))) score += 1;
    return {item, index, score};
  }).filter(entry => Number.isFinite(entry.score) && entry.score > 0);

  scored.sort((a, b) => (b.score - a.score) || (a.index - b.index));
  const reason = officialFontRecommendReason(ctx);
  return scored.slice(0, Math.max(0, limit)).map(entry => ({item: entry.item, score: entry.score, reason}));
}
