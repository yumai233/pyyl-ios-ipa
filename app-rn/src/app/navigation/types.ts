import type {NavigatorScreenParams} from '@react-navigation/native';

export type TabParamList = {
  Home: undefined;
  Device: undefined;
  Engage: undefined;
  Profile: undefined;
  Create: undefined;
};

export type RootStackParamList = {
  Web: undefined;
  Tabs: NavigatorScreenParams<TabParamList> | undefined;
  Detail: {designId: string; ids?: string[]};
  Author: {slug: string};
  Market: {groupId?: string; q?: string} | undefined;
  Wizard: {designId?: string; startStep?: string; fromCreate?: boolean; targetId?: string; resubmitWorkKey?: string} | undefined;
  EditorPro: {designId?: string; targetId?: string; fromCreate?: boolean; resubmitWorkKey?: string} | undefined;
  Device: {designId?: string; useSavedBin?: boolean} | undefined;
  Install: {
    designId: string;
    name?: string;
    coverUrl?: string;
    /** 公开作品标识（详情页一键安装时安装屏按它下载设计源包）。 */
    key?: string;
    /** 只有自己的作品/改编稿允许在安装屏改名；市场/上架作品按上架名安装（默认 false）。 */
    allowRename?: boolean;
    /** 详情页一键安装：进安装屏直接开始跑进度条（自动选第一个空槽位；满槽仍需自选确认）。 */
    autoStart?: boolean;
    /** FX-2698：从简易编辑器准备阶段过来，发送时接着暂停的安装进度走（不归零）。 */
    resumePrepare?: boolean;
    /** 作者本人安装 App 投稿草稿：安装页缓存过期自动重准备时走账号端点。 */
    owner?: boolean;
    /** 成品归档 SHA-256（安装缓存失效时安装屏自动重准备用）。 */
    archiveSha256?: string;
    /** 本地迁移表盘：转换时以 466 目录为母版（0/缺省 = 原逻辑）。 */
    preferSourceScreen?: number;
  };
  Drafts: undefined;
  Favorites: undefined;
  OfflineCenter: undefined;
  Settings: undefined;
  Thanks: undefined;
  Diagnostics: undefined;
  MeCenter: undefined;
  Sessions: undefined;
  AuthorHome: undefined;
  Submissions: undefined;
  SubmissionDetail: {
    id?: string;
    title?: string;
    status?: string;
    reviewNote?: string;
    createdAt?: string;
    sourceKind?: string;
    bytes?: number;
  };
  Collections: undefined;
  CollectionDetail: {id: string; title: string};
  GroupDetail: {id: string; title: string};
  Register: undefined;
  Forgot: undefined;
};

declare global {
  namespace ReactNavigation {
    interface RootParamList extends RootStackParamList {}
  }
}
