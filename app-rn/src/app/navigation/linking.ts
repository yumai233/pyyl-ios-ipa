import type {LinkingOptions} from '@react-navigation/native';
import type {RootStackParamList} from './types';

/**
 * Cross-client handoff for a public design. The website keeps its existing
 * COROS installation link; this custom scheme opens the same catalog item in
 * the native app so the user can install it over BLE.
 */
export const appLinking: LinkingOptions<RootStackParamList> = {
  /* pyyl://face/<key> 自定义 scheme；https://pyyl.club/face/<key> 为 Universal Links
     （Associated Domains applinks:pyyl.club；未安装用户由服务端 302 到 /user#d=<key>）。 */
  prefixes: ['pyyl://', 'https://pyyl.club', 'https://www.pyyl.club'],
  config: {
    screens: {
      Detail: 'face/:designId',
    },
  },
};

export function appFaceUrl(designKey: string): string {
  const key = String(designKey || '').trim();
  if (!key) throw new Error('表盘标识不能为空');
  return `pyyl://face/${encodeURIComponent(key)}`;
}
