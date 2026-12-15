import type {Design, MarketGroup} from './types';

export type ListParams = {
  offset: number;
  limit: number;
  q?: string;
  groupId?: string;
};

/**
 * 市场数据插口 —— 界面只依赖这个接口，绝不允许直接 fetch。
 * 未来的新后台只要实现它即可替换数据源。
 */
export interface MarketRepository {
  listDesigns(p: ListParams): Promise<{items: Design[]; total: number}>;
  getDesign(id: string, opts?: {fresh?: boolean}): Promise<Design | null>;
  getGroups(): Promise<MarketGroup[]>;
}

export type DataSourceKind = 'remote' | 'cache' | 'fixtures';
