/**
 * 日期语言默认值唯一真源（FX-2698）。
 * 新建作品 / 新增日期组件 / 预览 / 编译都从这里取默认值，不在各处各写一份 'english' 或 'chinese'。
 * 语言 id 与 C-LINK / WatchfaceLanguages 的 key 一致：chinese = 简体中文。
 */
export const DEFAULT_DATE_LANGUAGE = 'chinese';

export const DATE_LANGUAGE_OPTIONS = [
  {id: 'chinese', label: '简体中文'},
  {id: 'chinese_tw', label: '繁體中文'},
  {id: 'english', label: 'English'},
  {id: 'japanese', label: '日本語'},
  {id: 'germany', label: 'Deutsch'},
  {id: 'french', label: 'Français'},
  {id: 'spanish', label: 'Español'},
  {id: 'portugal', label: 'Português'},
  {id: 'italian', label: 'Italiano'},
  {id: 'polish', label: 'Polski'},
  {id: 'thai', label: 'ไทย'},
  {id: 'korean', label: '한국어'},
  {id: 'russian', label: 'Русский'},
];

export const DATE_LANGUAGE_IDS = DATE_LANGUAGE_OPTIONS.map((item) => item.id);

/** 只接受业务里真实存在的语言 id；空值走统一默认（简体中文），不因系统语言改变。 */
export function normalizeDateLanguage(value, fallback = DEFAULT_DATE_LANGUAGE) {
  const id = String(value ?? '').trim();
  if (DATE_LANGUAGE_IDS.includes(id)) return id;
  return DATE_LANGUAGE_IDS.includes(String(fallback)) ? String(fallback) : DEFAULT_DATE_LANGUAGE;
}

export function dateLanguageLabel(value) {
  const id = normalizeDateLanguage(value);
  return DATE_LANGUAGE_OPTIONS.find((item) => item.id === id)?.label || id;
}
