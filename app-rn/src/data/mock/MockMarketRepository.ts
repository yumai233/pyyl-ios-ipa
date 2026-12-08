import type {MarketGroup, Design} from '../../domain/types';
import type {ListParams, MarketRepository} from '../../domain/repository';
import {FIXTURES, FIXTURE_GROUPS} from '../../domain/fixtures';

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** Mock 分页每页 8 条（PROMPT 05）。 */
export const MOCK_PAGE_SIZE = 8;

export class MockMarketRepository implements MarketRepository {
  constructor(private readonly latency = 300) {}

  async listDesigns(p: ListParams): Promise<{items: Design[]; total: number}> {
    await delay(this.latency);
    const q = (p.q ?? '').trim().toLowerCase();
    const filtered = FIXTURES.filter(d => {
      if (p.groupId && !d.groupIds?.includes(p.groupId)) return false;
      if (!q) return true;
      return (
        d.name.toLowerCase().includes(q) ||
        (d.author ?? '').toLowerCase().includes(q) ||
        (d.tags ?? []).some(t => t.toLowerCase().includes(q))
      );
    });
    return {
      items: filtered.slice(p.offset, p.offset + p.limit),
      total: filtered.length,
    };
  }

  async getDesign(id: string): Promise<Design | null> {
    await delay(this.latency);
    return FIXTURES.find(d => d.id === id || d.key === id) ?? null;
  }

  async getGroups(): Promise<MarketGroup[]> {
    await delay(Math.min(this.latency, 120));
    return FIXTURE_GROUPS;
  }


}
