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
  Wizard: {designId?: string; startStep?: string; fromCreate?: boolean} | undefined;
  EditorPro: {designId?: string; targetId?: string; fromCreate?: boolean} | undefined;
  Device: {designId?: string; useSavedBin?: boolean} | undefined;
  Install: {designId: string; name?: string; coverUrl?: string};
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
