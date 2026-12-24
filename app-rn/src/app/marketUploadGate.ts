import {Alert} from 'react-native';

/**
 * 2026-12-24 站长：当前版本处于早期阶段，暂时关闭「上传到市场」。
 * 按钮保留，点击后统一提示这句话；未来只有站长明确交代才重新打开。
 */
export const MARKET_UPLOAD_BLOCKED_MESSAGE = '当前处于早期版本，暂时不允许上传到市场';

/** 点击任何「上传到市场 / 发布 / 上架 / 重新提交」入口时调用：弹提示并返回 true（表示已拦截）。 */
export function blockMarketUpload(): boolean {
  Alert.alert('暂不允许上传', MARKET_UPLOAD_BLOCKED_MESSAGE);
  return true;
}