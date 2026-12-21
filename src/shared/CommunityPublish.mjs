/**
 * 社区发布入口分类映射（唯一真源，FX-2698）
 * App 端右下角悬浮发布按钮与提交表单共用这份映射；分类切换只改文案/提交口，不各自维护第二套。
 */
export const COMMUNITY_PUBLISH_ACTIONS = Object.freeze({
  wishes: {label: '许个心愿', sheetTitle: '许个心愿', submitLabel: '提交心愿', path: '/api/account/wishes', placeholder: '一句话心愿'},
  vote: {label: '发起投票', sheetTitle: '发起投票', submitLabel: '发起投票', path: '/api/account/polls', placeholder: '投票标题'},
  bugs: {label: '反馈 Bug', sheetTitle: '反馈 Bug', submitLabel: '提交 Bug', path: '/api/account/bugs', placeholder: '一句话描述问题'},
  suggestions: {label: '提个建议', sheetTitle: '提个建议', submitLabel: '提交建议', path: '/api/account/suggestions', placeholder: '一句话标题'},
});

export function communityPublishAction(category) {
  return COMMUNITY_PUBLISH_ACTIONS[String(category || '')] || null;
}
