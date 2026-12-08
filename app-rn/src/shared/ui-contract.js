/**
 * 多端 UI 合同（App / 网页 / 未来的 iOS 共用一份数据）
 * ------------------------------------------------------------
 * 站长 2026-12-08：「最后必须要是几段，它都能同时方便地去更新其他端。」
 *
 * 这里只放**纯数据**，不依赖 React / RN / DOM，所以：
 *   · App（Metro）可以直接 import；
 *   · 网页（无构建）可以由 `/api/public/app-config` 或 Node 测试读取；
 *   · Node 测试可以直接 require。
 *
 * 任何一端改了这里的值，`test/fx-multi-end-contract.test.mjs` 会拿网页源码逐项比对；
 * 只改一端不改另一端 ⇒ 测试红。
 */
'use strict';

/** 与 src/web/components/me-faces.js 的 STATUS 一字不差。 */
const MY_FACE_STATUS = Object.freeze({
  listed: {label: '已上架', filter: 'listed'},
  partial: {label: '部分上架', filter: 'listed'},
  review: {label: '审核中', filter: 'review'},
  approved: {label: '已通过 · 待上架', filter: 'approved'},
  rejected: {label: '未通过审核', filter: 'rejected'},
  expired: {label: '已过期', filter: 'rejected'},
  unlisted: {label: '未上架', filter: 'unlisted'},
  paused: {label: '暂停对外提供', filter: 'hidden'},
  hidden: {label: '已停用', filter: 'hidden'},
});

/** 与网页 FILTERS 同一顺序。 */
const MY_FACE_FILTERS = Object.freeze([
  {id: 'all', label: '全部'},
  {id: 'listed', label: '已上架'},
  {id: 'review', label: '审核中'},
  {id: 'approved', label: '已通过'},
  {id: 'rejected', label: '未通过'},
  {id: 'unlisted', label: '未上架'},
  {id: 'hidden', label: '已停用'},
]);

/** 与 src/web/components/dynamic-logo.js 的品牌流光 5 个停靠点同色（网页的唯一真源）。 */
const BRAND_FLOW_STOPS = Object.freeze(['#f61b09', '#f8320a', '#fa5c0b', '#fc8e0e', '#fdc711']);

/** App 端把 5 个停靠点采样成 8 段，裁窗拼渐变时需要更多段才看不出台阶。 */
const BRAND_FLOW_COLORS = Object.freeze([
  '#f61b09',
  '#f8240a',
  '#fa3f0b',
  '#fb590b',
  '#fc730d',
  '#fc920f',
  '#fdb010',
  '#fdc711',
]);

/** 法定标识的查询地址；配置里只存号段，链接写死（与网页 legalFooterHtml 同一口径）。 */
const LINKS = Object.freeze({
  icp: 'https://beian.miit.gov.cn/',
  gongan: 'https://beian.mps.gov.cn/',
});

/**
 * 作品处于哪个状态：唯一判据与网页 statusKeyOf 相同。
 * 入参是 `/api/account/works` 的一行。
 */
function myFaceStatusKey(w) {
  w = w || {};
  if (w.userHidden) return 'hidden';
  if (w.paused) return 'paused';
  const total = Number(w.memberCount || 0);
  const listed = Number(w.listedCount || 0);
  if (w.listed === true || (listed > 0 && (total === 0 || listed >= total))) return 'listed';
  if (w.partiallyListed === true || listed > 0) return 'partial';
  const state = w.publish && w.publish.state ? String(w.publish.state) : '';
  if (state === 'pending') return 'review';
  if (state === 'approved' || state === 'importing' || state === 'imported') return 'approved';
  if (state === 'rejected') return 'rejected';
  if (state === 'expired') return 'expired';
  return 'unlisted';
}

/** 简易模式步骤 / 按钮文案（与网页同一套；改这里就两端一起改）。 */
const SIMPLE_EDITOR_COPY = Object.freeze({
  steps: Object.freeze(['选一块表', '放上时间和内容', '调一调样式', '加息屏', '调息屏样式', '模拟与发布']),
  next: '下一步',
  prev: '上一步',
  send: '发送到手表',
  publish: '发布到市场',
  save: '保存',
});

/** 简易模式动效时长（ms）；App 与网页都从这里取。 */
const SIMPLE_EDITOR_MOTION = Object.freeze({
  step: 120,
  card: 160,
  sheet: 220,
  press: 90,
});

module.exports = {
  MY_FACE_STATUS,
  MY_FACE_FILTERS,
  BRAND_FLOW_STOPS,
  BRAND_FLOW_COLORS,
  LINKS,
  SIMPLE_EDITOR_COPY,
  SIMPLE_EDITOR_MOTION,
  myFaceStatusKey,
};
