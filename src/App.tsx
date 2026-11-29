import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FolderKanban,
  Menu,
  MessageSquare,
  MessageSquarePlus,
  Phone,
  Plus,
  RefreshCw,
  Search,
  Users,
  X,
} from 'lucide-react';
import { AddGroupModal } from './components/AddGroupModal';
import { AutomationCenter } from './components/AutomationCenter';
import { ExtractStudio } from './components/ExtractStudio';
import { GoogleSheetsExportModal } from './components/GoogleSheetsExportModal';
import { GroupsDirectory } from './components/GroupsDirectory';
import { LeadInspectorDrawer } from './components/LeadInspectorDrawer';
import { MarketInsights } from './components/MarketInsights';
import {
  filterLeads,
  SEGMENT_LABELS,
  type SegmentFilter,
} from './lib/leadFilters';
import {
  buildMessengerTemplate,
  buildPreparedMessengerUrl,
  resolveFacebookLinks,
} from './lib/messenger';
import type {
  AutomationStatus,
  ExtractionBatch,
  FacebookGroup,
  LeadRecord,
  LeadStatus,
  WorkspacePayload,
} from './types/lead';

type ActiveSection = 'pipeline' | 'automation' | 'extract' | 'groups' | 'insights';

const SECTION_LABELS: Record<ActiveSection, string> = {
  pipeline: 'Lead Pipeline',
  automation: 'Automation',
  extract: 'Extract Comments',
  groups: 'Facebook Groups',
  insights: 'Market Insights',
};

export default function App() {
  const [section, setSection] = useState<ActiveSection>('pipeline');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [groups, setGroups] = useState<FacebookGroup[]>([]);
  const [leads, setLeads] = useState<LeadRecord[]>([]);
  const [batches, setBatches] = useState<ExtractionBatch[]>([]);
  const [automationStatus, setAutomationStatus] =
    useState<AutomationStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [addGroupOpen, setAddGroupOpen] = useState(false);
  const [googleSheetsOpen, setGoogleSheetsOpen] = useState(false);
  const [extractTargetGroupId, setExtractTargetGroupId] = useState<string>('');
  const [selectedLeadId, setSelectedLeadId] = useState<string | null>(null);

  // Pipeline filters
  const [searchQuery, setSearchQuery] = useState('');
  const [groupFilter, setGroupFilter] = useState<string>('all');
  const [segmentFilter, setSegmentFilter] = useState<SegmentFilter>('qualified');
  const [todayOnlyFilter, setTodayOnlyFilter] = useState(false);

  const fetchWorkspace = useCallback(async (silent = false) => {
    if (!silent) {
      setLoading(true);
      setLoadError(null);
    }
    try {
      const [wsRes, autoRes] = await Promise.all([
        fetch('/api/workspace'),
        fetch('/api/automation/status'),
      ]);
      const data = (await wsRes.json()) as WorkspacePayload & { error?: string };
      if (!wsRes.ok) {
        throw new Error(data.error || 'Failed to load workspace.');
      }
      setGroups(data.groups ?? []);
      setLeads(data.leads ?? []);
      setBatches(data.batches ?? []);
      if (autoRes.ok) {
        const autoData = (await autoRes.json()) as AutomationStatus;
        setAutomationStatus(autoData);
      }
    } catch (err) {
      if (!silent) {
        setLoadError(
          err instanceof Error ? err.message : 'Unable to reach server.'
        );
      }
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void fetchWorkspace();
    const timer = setInterval(() => {
      void fetchWorkspace(true);
    }, 30_000);
    return () => clearInterval(timer);
  }, [fetchWorkspace]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const shouldOpenSheets = params.get('openSheetsExport') === '1';
    if (shouldOpenSheets) {
      const seg = params.get('segment') as SegmentFilter | null;
      if (seg && seg in SEGMENT_LABELS) {
        setSegmentFilter(seg);
      }
      const grp = params.get('groupId');
      if (grp) setGroupFilter(grp);
      if (params.get('todayOnly') === 'true') setTodayOnlyFilter(true);
      const q = params.get('q');
      if (q) setSearchQuery(q);
      setSection('pipeline');
      setGoogleSheetsOpen(true);
      ['openSheetsExport', 'segment', 'groupId', 'todayOnly', 'q'].forEach(
        (k) => params.delete(k)
      );
      const nextSearch = params.toString();
      const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}`;
      window.history.replaceState({}, '', nextUrl);
      return;
    }

    if (loading || leads.length === 0) return;
    const prepareLeadId = params.get('prepareLead');
    if (prepareLeadId && leads.some((l) => l.id === prepareLeadId)) {
      setSelectedLeadId(prepareLeadId);
      setSection('pipeline');
      params.delete('prepareLead');
      const nextSearch = params.toString();
      const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}`;
      window.history.replaceState({}, '', nextUrl);
    }
  }, [loading, leads]);

  const groupUrlById = useMemo(
    () => new Map(groups.map((g) => [g.id, g.url])),
    [groups]
  );

  const qualifiedLeads = useMemo(
    () => leads.filter((l) => !l.isBrokerOrSpam && l.recordKind !== 'page_ad'),
    [leads]
  );

  const renterLeadsCount = useMemo(
    () => qualifiedLeads.filter((l) => l.intent === 'Renter').length,
    [qualifiedLeads]
  );

  const pageAdsLeads = useMemo(
    () => leads.filter((l) => l.recordKind === 'page_ad'),
    [leads]
  );

  const hotLeadsCount = useMemo(
    () => qualifiedLeads.filter((l) => l.temperature === 'Hot').length,
    [qualifiedLeads]
  );

  const phoneLeadsCount = useMemo(
    () => qualifiedLeads.filter((l) => l.phoneNumbers.length > 0).length,
    [qualifiedLeads]
  );

  const uncontactedLeadsCount = useMemo(
    () => qualifiedLeads.filter((l) => l.status === 'New').length,
    [qualifiedLeads]
  );

  const brokersCount = useMemo(
    () => leads.filter((l) => l.isBrokerOrSpam && l.recordKind !== 'page_ad').length,
    [leads]
  );

  const filteredLeads = useMemo(
    () =>
      filterLeads(leads, {
        groupId: groupFilter,
        segment: segmentFilter,
        todayOnly: todayOnlyFilter,
        searchQuery,
      }),
    [leads, groupFilter, segmentFilter, searchQuery, todayOnlyFilter]
  );

  const selectedLead = useMemo(
    () => leads.find((l) => l.id === selectedLeadId) ?? null,
    [leads, selectedLeadId]
  );

  const handleGroupCreated = (group: FacebookGroup) => {
    setGroups((prev) => [group, ...prev]);
    setExtractTargetGroupId(group.id);
  };

  const handleDeleteGroup = async (groupId: string) => {
    try {
      const res = await fetch(`/api/groups/${groupId}`, { method: 'DELETE' });
      if (!res.ok) {
        const data = (await res.json()) as { error?: string };
        throw new Error(data.error || 'Failed to delete group.');
      }
      setGroups((prev) => prev.filter((g) => g.id !== groupId));
      setLeads((prev) => prev.filter((l) => l.groupId !== groupId));
      setBatches((prev) => prev.filter((b) => b.groupId !== groupId));
      if (groupFilter === groupId) {
        setGroupFilter('all');
      }
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : 'Failed to delete group.'
      );
    }
  };

  const handleExtracted = (payload: {
    leads: LeadRecord[];
    batch: ExtractionBatch | null;
    group: FacebookGroup;
  }) => {
    if (payload.leads.length > 0) {
      setLeads((prev) => [...payload.leads, ...prev]);
    }
    if (payload.batch) {
      const batch = payload.batch;
      setBatches((prev) => [batch, ...prev]);
      setGroups((prev) =>
        prev.map((g) =>
          g.id === payload.group.id
            ? {
                ...g,
                lastSyncedAt: batch.createdAt,
                totalCommentsScanned:
                  g.totalCommentsScanned + batch.commentsProcessed,
              }
            : g
        )
      );
    }
  };

  const handleUpdateLead = async (
    leadId: string,
    patch: {
      status?: LeadStatus;
      brokerNotes?: string;
      phoneText?: string;
      postUrl?: string;
      authorProfileUrl?: string;
    }
  ) => {
    const res = await fetch(`/api/leads/${leadId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    const data = (await res.json()) as { lead?: LeadRecord; error?: string };
    if (!res.ok || !data.lead) {
      throw new Error(data.error || 'Failed to update lead.');
    }
    setLeads((prev) =>
      prev.map((item) => (item.id === leadId ? data.lead! : item))
    );
  };

  const handleDeleteLead = async (leadId: string) => {
    const res = await fetch(`/api/leads/${leadId}`, { method: 'DELETE' });
    if (!res.ok) {
      return;
    }
    setLeads((prev) => prev.filter((l) => l.id !== leadId));
    if (selectedLeadId === leadId) {
      setSelectedLeadId(null);
    }
  };

  const handleGroupUpdated = (updated: FacebookGroup) => {
    setGroups((prev) =>
      prev.map((g) => (g.id === updated.id ? updated : g))
    );
  };

  const navItems: Array<{
    id: ActiveSection;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    count?: number;
  }> = [
    {
      id: 'pipeline',
      label: 'Lead Pipeline',
      icon: Users,
      count: qualifiedLeads.length,
    },
    {
      id: 'automation',
      label: 'Automation',
      icon: RefreshCw,
      count: groups.filter((g) => g.autoSyncEnabled).length,
    },
    {
      id: 'extract',
      label: 'Extract Comments',
      icon: MessageSquarePlus,
    },
    {
      id: 'groups',
      label: 'Facebook Groups',
      icon: FolderKanban,
      count: groups.length,
    },
    {
      id: 'insights',
      label: 'Market Insights',
      icon: BarChart3,
    },
  ];

  const exportQueryString = useMemo(() => {
    const params = new URLSearchParams();
    params.set('segment', segmentFilter);
    if (groupFilter !== 'all') {
      params.set('groupId', groupFilter);
    }
    if (todayOnlyFilter) {
      params.set('todayOnly', 'true');
    }
    const trimmedSearch = searchQuery.trim();
    if (trimmedSearch) {
      params.set('q', trimmedSearch);
    }
    return params.toString();
  }, [segmentFilter, groupFilter, todayOnlyFilter, searchQuery]);

  const exportUrl = `/api/leads/export.csv?${exportQueryString}`;
  const outreachHtmlUrl = `/api/leads/export.html?${exportQueryString}`;

  const filterSummaryText = useMemo(() => {
    const parts: string[] = [SEGMENT_LABELS[segmentFilter]];
    if (groupFilter !== 'all') {
      const groupName = groups.find((g) => g.id === groupFilter)?.name;
      if (groupName) parts.push(groupName);
    }
    if (todayOnlyFilter) parts.push('Today Only');
    if (searchQuery.trim()) parts.push(`Search: "${searchQuery.trim()}"`);
    return parts.join(' · ');
  }, [segmentFilter, groupFilter, groups, todayOnlyFilter, searchQuery]);

  return (
    <div className="flex min-h-screen bg-[#F8FAFC] text-[#0F172A]">
      {/* Desktop Sidebar */}
      <aside className="hidden w-64 shrink-0 flex-col border-r border-slate-200 bg-white lg:flex">
        <div className="flex h-16 items-center border-b border-slate-200 px-6">
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              setSection('pipeline');
            }}
            className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            ShoroukPulse
          </a>
        </div>

        <nav className="flex-1 space-y-1 p-4" aria-label="Workspace navigation">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSection(item.id)}
                className={`flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-[#0F766E]/10 text-[#0F766E]'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{item.label}</span>
                </span>
                {typeof item.count === 'number' && (
                  <span className="font-mono-tabular text-xs text-slate-500">
                    {item.count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="space-y-2 border-t border-slate-200 p-4">
          <button
            type="button"
            onClick={() => setGoogleSheetsOpen(true)}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#0F766E] px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-[#0D655E] whitespace-nowrap shrink-0"
          >
            <FileSpreadsheet className="h-3.5 w-3.5" />
            Export Google Sheet ({filteredLeads.length})
          </button>
          <a
            href={exportUrl}
            className="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5" />
            Export Filtered CSV ({filteredLeads.length})
          </a>
          <a
            href={outreachHtmlUrl}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#0F766E]/10 px-3 py-2 text-xs font-medium text-[#0F766E] transition-colors hover:bg-[#0F766E]/15 whitespace-nowrap shrink-0"
          >
            <MessageSquare className="h-3.5 w-3.5" />
            Export Outreach Sheet ({filteredLeads.length})
          </a>
        </div>
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-50 flex w-64 flex-col bg-white shadow-xl">
            <div className="flex h-16 items-center justify-between border-b border-slate-200 px-5">
              <span className="font-display text-lg font-bold tracking-tight text-slate-900">
                ShoroukPulse
              </span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
                aria-label="Close navigation menu"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <nav className="flex-1 space-y-1 p-4">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = section === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setSection(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-sm font-medium transition-colors ${
                      active
                        ? 'bg-[#0F766E]/10 text-[#0F766E]'
                        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                    }`}
                  >
                    <span className="flex items-center gap-2.5">
                      <Icon className="h-4 w-4" />
                      <span>{item.label}</span>
                    </span>
                    {typeof item.count === 'number' && (
                      <span className="font-mono-tabular text-xs text-slate-500">
                        {item.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
            <div className="space-y-2 border-t border-slate-200 p-4">
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  setGoogleSheetsOpen(true);
                }}
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#0F766E] px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-[#0D655E]"
              >
                <FileSpreadsheet className="h-3.5 w-3.5" />
                Export Google Sheet ({filteredLeads.length})
              </button>
              <a
                href={exportUrl}
                className="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <Download className="h-3.5 w-3.5" />
                Export Filtered CSV
              </a>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-16 items-center justify-between gap-4 border-b border-slate-200 bg-white px-4 sm:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 lg:hidden"
              aria-label="Open navigation menu"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex items-center gap-2 truncate text-sm">
              <span className="text-slate-500">El Shorouk City</span>
              <span className="text-slate-300" aria-hidden="true">
                /
              </span>
              <h1 className="font-semibold text-slate-900 truncate">
                {SECTION_LABELS[section]}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => setAddGroupOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Group
            </button>
            <button
              type="button"
              onClick={() => setSection('extract')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F766E] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-[#0D655E] whitespace-nowrap shrink-0"
            >
              <MessageSquarePlus className="h-3.5 w-3.5" />
              Extract Comments
            </button>
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1360px] flex-1 space-y-6 p-4 sm:p-8">
          {loadError && (
            <div className="flex items-center justify-between gap-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
              <span>{loadError}</span>
              <button
                type="button"
                onClick={() => void fetchWorkspace()}
                className="font-medium underline"
              >
                Retry
              </button>
            </div>
          )}

          {/* KPI Summary Strip */}
          <div className="grid grid-cols-2 divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white sm:grid-cols-4 sm:divide-x sm:divide-y-0">
            <div className="p-5">
              <div className="text-xs font-medium text-slate-500">
                Qualified Leads
              </div>
              <div className="font-mono-tabular mt-1.5 text-2xl font-semibold text-slate-900">
                {qualifiedLeads.length}
              </div>
            </div>
            <div className="p-5">
              <div className="text-xs font-medium text-slate-500">
                Hot Priority Leads
              </div>
              <div className="font-mono-tabular mt-1.5 text-2xl font-semibold text-amber-700">
                {hotLeadsCount}
              </div>
            </div>
            <div className="p-5">
              <div className="text-xs font-medium text-slate-500">
                Phones Captured
              </div>
              <div className="font-mono-tabular mt-1.5 text-2xl font-semibold text-[#0F766E]">
                {phoneLeadsCount}
              </div>
            </div>
            <div className="p-5">
              <div className="text-xs font-medium text-slate-500">
                Monitored Groups
              </div>
              <div className="font-mono-tabular mt-1.5 text-2xl font-semibold text-slate-900">
                {groups.length}
              </div>
            </div>
          </div>

          {section === 'pipeline' && (
            <div className="rounded-xl border border-slate-200 bg-white">
              {/* Filter Toolbar */}
              <div className="flex flex-col gap-3 border-b border-slate-200 p-4 lg:flex-row lg:items-center lg:justify-between">
                <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
                  {(
                    [
                      ['qualified', `All Qualified (${qualifiedLeads.length})`],
                      ['renter', `Renter (${renterLeadsCount})`],
                      ['page_ads', `Page Ads (${pageAdsLeads.length})`],
                      ['hot', `Hot Leads (${hotLeadsCount})`],
                      ['phones', `With Phone (${phoneLeadsCount})`],
                      ['new', `Uncontacted (${uncontactedLeadsCount})`],
                      ['brokers', `Brokers Filtered (${brokersCount})`],
                    ] as Array<[SegmentFilter, string]>
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setSegmentFilter(key)}
                      className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                        segmentFilter === key
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setTodayOnlyFilter((prev) => !prev)}
                    className={`rounded-lg border px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      todayOnlyFilter
                        ? 'border-[#0F766E] bg-[#0F766E]/10 text-[#0F766E]'
                        : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {todayOnlyFilter ? 'Today Only: On' : 'Today Only'}
                  </button>

                  <div className="relative flex-1 sm:w-60 sm:flex-initial">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                    <input
                      type="search"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search compound, budget, phone..."
                      className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#0F766E] focus:outline-none focus:ring-2 focus:ring-[#0F766E]/20"
                    />
                  </div>

                  <select
                    aria-label="Filter by Facebook group"
                    value={groupFilter}
                    onChange={(e) => setGroupFilter(e.target.value)}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-700 focus:border-[#0F766E] focus:outline-none focus:ring-2 focus:ring-[#0F766E]/20"
                  >
                    <option value="all">All Groups</option>
                    {groups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </select>

                  <button
                    type="button"
                    onClick={() => setGoogleSheetsOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#0F766E]/30 bg-[#0F766E]/10 px-3 py-2 text-xs font-medium text-[#0F766E] transition-colors hover:bg-[#0F766E]/15 whitespace-nowrap shrink-0"
                  >
                    <FileSpreadsheet className="h-3.5 w-3.5" />
                    Google Sheet ({filteredLeads.length})
                  </button>
                </div>
              </div>

              {/* Loading Skeleton */}
              {loading ? (
                <div className="divide-y divide-slate-200 p-4">
                  {[1, 2, 3, 4].map((row) => (
                    <div key={row} className="flex items-center justify-between py-3.5">
                      <div className="h-4 w-1/3 animate-pulse rounded bg-slate-200" />
                      <div className="h-4 w-1/5 animate-pulse rounded bg-slate-200" />
                      <div className="h-4 w-1/6 animate-pulse rounded bg-slate-200" />
                    </div>
                  ))}
                </div>
              ) : filteredLeads.length === 0 ? (
                <div className="px-6 py-16 text-center">
                  <h2 className="text-base font-semibold text-slate-900">
                    {leads.length === 0
                      ? 'No Shorouk Real Estate Leads Extracted Yet'
                      : 'No Leads Match Your Current Filters'}
                  </h2>
                  <p className="mx-auto mt-2 max-w-md text-sm text-slate-500">
                    {leads.length === 0
                      ? 'Add an El Shorouk Facebook group and paste or sync its post comments to automatically extract buyers, budgets, compounds, and phone numbers.'
                      : 'Adjust the search query, group filter, or lead segment tabs above to view other extracted comments.'}
                  </p>
                  {leads.length === 0 && (
                    <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                      <button
                        type="button"
                        onClick={() => setAddGroupOpen(true)}
                        className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
                      >
                        Add Facebook Group
                      </button>
                      <button
                        type="button"
                        onClick={() => setSection('extract')}
                        className="rounded-lg bg-[#0F766E] px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-[#0D655E] whitespace-nowrap shrink-0"
                      >
                        Open Extraction Studio
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                        <th className="px-6 py-3">Lead & Comment</th>
                        <th className="px-4 py-3">Location & Unit</th>
                        <th className="px-4 py-3">Intent</th>
                        <th className="px-4 py-3">Budget & Terms</th>
                        <th className="px-4 py-3">Contact</th>
                        <th className="px-6 py-3 text-right">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {filteredLeads.map((lead) => (
                        <tr
                          key={lead.id}
                          onClick={() => setSelectedLeadId(lead.id)}
                          className="cursor-pointer transition-colors hover:bg-slate-50"
                        >
                          <td className="max-w-sm px-6 py-3.5 align-top">
                            <div className="font-medium text-slate-900" dir="auto">
                              {lead.authorName}
                            </div>
                            <p
                              className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-slate-600"
                              dir="auto"
                            >
                              {lead.rawComment}
                            </p>
                            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                              <span className="truncate max-w-[180px]" dir="auto">
                                {lead.groupName}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono-tabular">
                                {lead.commentTimestamp}
                              </span>
                              {(() => {
                                const fbLinks = resolveFacebookLinks(
                                  lead,
                                  groupUrlById.get(lead.groupId)
                                );
                                if (!fbLinks.adOrPostUrl && !fbLinks.commentDirectUrl) {
                                  return null;
                                }
                                return (
                                  <>
                                    {fbLinks.adOrPostUrl && (
                                      <>
                                        <span aria-hidden="true">·</span>
                                        <a
                                          href={fbLinks.adOrPostUrl}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          onClick={(e) => e.stopPropagation()}
                                          className="inline-flex items-center gap-0.5 font-medium text-[#0F766E] hover:underline"
                                        >
                                          Facebook Ad
                                          <ExternalLink className="h-2.5 w-2.5" />
                                        </a>
                                      </>
                                    )}
                                    {fbLinks.commentDirectUrl && (
                                      <>
                                        <span aria-hidden="true">·</span>
                                        <a
                                          href={fbLinks.commentDirectUrl}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          onClick={(e) => e.stopPropagation()}
                                          className="inline-flex items-center gap-0.5 font-medium text-slate-600 hover:text-[#0F766E] hover:underline"
                                        >
                                          Comment Ad
                                          <ExternalLink className="h-2.5 w-2.5" />
                                        </a>
                                      </>
                                    )}
                                  </>
                                );
                              })()}
                            </div>
                          </td>

                          <td className="px-4 py-3.5 align-top">
                            <div className="font-medium text-slate-900" dir="auto">
                              {lead.district}
                            </div>
                            <div className="mt-0.5 text-xs text-slate-500">
                              {lead.propertyType}
                              {lead.areaSqm !== 'Not stated' && (
                                <>
                                  <span className="mx-1" aria-hidden="true">
                                    ·
                                  </span>
                                  <span className="font-mono-tabular">
                                    {lead.areaSqm}
                                  </span>
                                </>
                              )}
                            </div>
                          </td>

                          <td className="px-4 py-3.5 align-top whitespace-nowrap">
                            <div className="text-sm font-medium text-slate-900">
                              {lead.intent}
                            </div>
                            <div
                              className={`mt-0.5 text-xs font-medium ${
                                lead.temperature === 'Hot'
                                  ? 'text-amber-700'
                                  : lead.temperature === 'Warm'
                                    ? 'text-[#0F766E]'
                                    : 'text-slate-500'
                              }`}
                            >
                              {lead.temperature} Priority
                            </div>
                          </td>

                          <td className="px-4 py-3.5 align-top">
                            <div className="font-mono-tabular text-sm font-medium text-slate-900">
                              {lead.budgetText}
                            </div>
                            <div className="mt-0.5 text-xs text-slate-500">
                              {lead.paymentPreference}
                            </div>
                          </td>

                          <td className="px-4 py-3.5 align-top whitespace-nowrap">
                            {lead.phoneNumbers.length > 0 ? (
                              <span className="font-mono-tabular inline-flex items-center gap-1.5 text-xs font-semibold text-[#0F766E]">
                                <Phone className="h-3.5 w-3.5" />
                                {lead.phoneNumbers[0]}
                              </span>
                            ) : (() => {
                              const preparedMsg = buildMessengerTemplate(lead);
                              const messengerHref = buildPreparedMessengerUrl(
                                lead.authorProfileUrl,
                                preparedMsg
                              );
                              const fbLinks = resolveFacebookLinks(
                                lead,
                                groupUrlById.get(lead.groupId)
                              );
                              const dmHref =
                                messengerHref ||
                                fbLinks.commentDirectUrl ||
                                fbLinks.adOrPostUrl;
                              if (!dmHref) {
                                return (
                                  <span className="text-xs text-slate-500">
                                    {lead.contactChannel}
                                  </span>
                                );
                              }
                              return (
                                <a
                                  href={dmHref}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void navigator.clipboard
                                      ?.writeText(preparedMsg)
                                      .catch(() => {});
                                  }}
                                  className="inline-flex items-center gap-1.5 text-xs font-medium text-[#0F766E] hover:underline"
                                >
                                  <MessageSquare className="h-3.5 w-3.5" />
                                  {messengerHref ? 'Messenger' : 'DM via Comment'}
                                </a>
                              );
                            })()}
                          </td>

                          <td className="px-6 py-3.5 text-right align-top whitespace-nowrap">
                            <span
                              className={`text-xs font-medium ${
                                lead.status === 'Closed'
                                  ? 'text-emerald-700'
                                  : lead.status === 'Viewing Scheduled'
                                    ? 'text-[#0F766E]'
                                    : lead.status === 'Contacted'
                                      ? 'text-slate-800'
                                      : lead.status === 'Ignored'
                                        ? 'text-slate-400'
                                        : 'text-amber-700'
                              }`}
                            >
                              {lead.status}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {section === 'automation' && (
            <AutomationCenter
              groups={groups}
              status={automationStatus}
              onGroupUpdated={handleGroupUpdated}
              onSyncedLeads={handleExtracted}
              onOpenAddGroup={() => setAddGroupOpen(true)}
            />
          )}

          {section === 'extract' && (
            <ExtractStudio
              groups={groups}
              initialGroupId={extractTargetGroupId}
              hasGeminiKey={Boolean(automationStatus?.hasGeminiKey)}
              onOpenAddGroup={() => setAddGroupOpen(true)}
              onGroupCreated={handleGroupCreated}
              onExtracted={handleExtracted}
              onOpenAutomation={() => setSection('automation')}
              onViewPipeline={(groupId) => {
                if (groupId) setGroupFilter(groupId);
                setSegmentFilter('qualified');
                setSection('pipeline');
              }}
            />
          )}

          {section === 'groups' && (
            <GroupsDirectory
              groups={groups}
              leads={leads}
              onOpenAddGroup={() => setAddGroupOpen(true)}
              onExtractForGroup={(groupId) => {
                setExtractTargetGroupId(groupId);
                setSection('extract');
              }}
              onFilterLeadsByGroup={(groupId) => {
                setGroupFilter(groupId);
                setSegmentFilter('qualified');
                setSection('pipeline');
              }}
              onDeleteGroup={(groupId) => void handleDeleteGroup(groupId)}
            />
          )}

          {section === 'insights' && (
            <MarketInsights
              leads={leads}
              batches={batches}
              onGoToExtract={() => setSection('extract')}
            />
          )}
        </main>
      </div>

      <AddGroupModal
        isOpen={addGroupOpen}
        onClose={() => setAddGroupOpen(false)}
        onCreated={handleGroupCreated}
      />

      <GoogleSheetsExportModal
        isOpen={googleSheetsOpen}
        onClose={() => setGoogleSheetsOpen(false)}
        leads={filteredLeads}
        groupUrlById={groupUrlById}
        filterSummaryText={filterSummaryText}
        exportCsvUrl={exportUrl}
        exportQueryString={exportQueryString}
      />

      <LeadInspectorDrawer
        lead={selectedLead}
        groupUrl={
          selectedLead
            ? groups.find((g) => g.id === selectedLead.groupId)?.url
            : undefined
        }
        onClose={() => setSelectedLeadId(null)}
        onUpdateLead={handleUpdateLead}
        onDeleteLead={handleDeleteLead}
      />
    </div>
  );
}
