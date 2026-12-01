import type { Paginated } from '@khat/contracts';

export interface PageInput {
  page: number;
  limit: number;
}

export function pageMeta(input: PageInput, total: number): Omit<Paginated<never>, 'items'> {
  return {
    page: input.page,
    limit: input.limit,
    total,
    hasNext: input.page * input.limit < total,
  };
}

export function skipFor(input: PageInput): number {
  return (input.page - 1) * input.limit;
}

export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
