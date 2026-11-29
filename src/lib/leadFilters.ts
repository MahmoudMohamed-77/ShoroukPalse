import type { LeadRecord } from '../types/lead.ts';

export type SegmentFilter =
  | 'qualified'
  | 'renter'
  | 'page_ads'
  | 'hot'
  | 'phones'
  | 'new'
  | 'brokers';

export const SEGMENT_LABELS: Record<SegmentFilter, string> = {
  qualified: 'All Qualified',
  renter: 'Renter',
  page_ads: 'Page Ads',
  hot: 'Hot Leads',
  phones: 'With Phone',
  new: 'Uncontacted',
  brokers: 'Brokers Filtered',
};

export interface LeadFilterOptions {
  groupId?: string;
  segment?: SegmentFilter;
  todayOnly?: boolean;
  searchQuery?: string;
}

export function getCairoDateKey(date: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

export function filterLeads(
  leads: LeadRecord[],
  options: LeadFilterOptions
): LeadRecord[] {
  const groupFilter = options.groupId || 'all';
  const segmentFilter = options.segment || 'qualified';
  const todayOnlyFilter = Boolean(options.todayOnly);
  const q = (options.searchQuery || '').trim().toLowerCase();
  const todayCairoKey = todayOnlyFilter ? getCairoDateKey(new Date()) : '';

  return leads.filter((lead) => {
    if (groupFilter !== 'all' && lead.groupId !== groupFilter) {
      return false;
    }

    if (todayOnlyFilter) {
      const extractedDate = new Date(lead.extractedAt);
      const extractedKey = Number.isNaN(extractedDate.getTime())
        ? ''
        : getCairoDateKey(extractedDate);
      const tsLower = (lead.commentTimestamp || '').toLowerCase();
      const isToday =
        extractedKey === todayCairoKey || tsLower.includes('today');
      if (!isToday) return false;
    }

    if (
      segmentFilter === 'qualified' &&
      (lead.isBrokerOrSpam || lead.recordKind === 'page_ad')
    ) {
      return false;
    }
    if (
      segmentFilter === 'renter' &&
      (lead.isBrokerOrSpam ||
        lead.recordKind === 'page_ad' ||
        lead.intent !== 'Renter')
    ) {
      return false;
    }
    if (segmentFilter === 'page_ads' && lead.recordKind !== 'page_ad') {
      return false;
    }
    if (
      segmentFilter === 'hot' &&
      (lead.isBrokerOrSpam ||
        lead.recordKind === 'page_ad' ||
        lead.temperature !== 'Hot')
    ) {
      return false;
    }
    if (
      segmentFilter === 'phones' &&
      (lead.isBrokerOrSpam ||
        lead.recordKind === 'page_ad' ||
        lead.phoneNumbers.length === 0)
    ) {
      return false;
    }
    if (
      segmentFilter === 'new' &&
      (lead.isBrokerOrSpam ||
        lead.recordKind === 'page_ad' ||
        lead.status !== 'New')
    ) {
      return false;
    }
    if (
      segmentFilter === 'brokers' &&
      (!lead.isBrokerOrSpam || lead.recordKind === 'page_ad')
    ) {
      return false;
    }

    if (!q) return true;
    const haystack = [
      lead.authorName,
      lead.rawComment,
      lead.district,
      lead.propertyType,
      lead.budgetText,
      lead.aiSummary,
      lead.groupName,
      lead.intent,
      ...lead.phoneNumbers,
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  });
}
