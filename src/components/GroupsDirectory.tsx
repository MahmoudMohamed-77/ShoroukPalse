import React from 'react';
import { ExternalLink, MessageSquarePlus, Plus, Trash2 } from 'lucide-react';
import type { FacebookGroup, LeadRecord } from '../types/lead';

interface GroupsDirectoryProps {
  groups: FacebookGroup[];
  leads: LeadRecord[];
  onOpenAddGroup: () => void;
  onExtractForGroup: (groupId: string) => void;
  onFilterLeadsByGroup: (groupId: string) => void;
  onDeleteGroup: (groupId: string) => void;
}

function formatDate(iso: string | null): string {
  if (!iso) return 'Never scanned';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export const GroupsDirectory: React.FC<GroupsDirectoryProps> = ({
  groups,
  leads,
  onOpenAddGroup,
  onExtractForGroup,
  onFilterLeadsByGroup,
  onDeleteGroup,
}) => {
  if (groups.length === 0) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white px-6 py-16 text-center">
        <h2 className="text-base font-semibold text-slate-900">
          No El Shorouk Facebook Groups Added Yet
        </h2>
        <p className="mx-auto mt-2 max-w-md text-sm text-slate-500">
          Add the Facebook groups where buyers, renters, and owners post in El Shorouk City,
          then extract structured leads directly from their comments.
        </p>
        <button
          type="button"
          onClick={onOpenAddGroup}
          className="mt-6 inline-flex items-center gap-2 rounded-lg bg-[#0F766E] px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-[#0D655E] whitespace-nowrap shrink-0"
        >
          <Plus className="h-4 w-4" />
          Add Facebook Group
        </button>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-slate-200 bg-white">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 px-6 py-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Monitored Facebook Groups
          </h2>
          <p className="mt-0.5 text-sm text-slate-500">
            Watchlist of El Shorouk real estate communities tracked for buyer and renter comments.
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenAddGroup}
          className="inline-flex items-center gap-2 rounded-lg bg-[#0F766E] px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-[#0D655E] whitespace-nowrap shrink-0"
        >
          <Plus className="h-4 w-4" />
          Add Group
        </button>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
              <th className="px-6 py-3">Facebook Group</th>
              <th className="px-4 py-3">Target Districts</th>
              <th className="px-4 py-3 text-right">Comments</th>
              <th className="px-4 py-3 text-right">Leads</th>
              <th className="px-4 py-3 text-right">Hot</th>
              <th className="px-4 py-3">Last Scanned</th>
              <th className="px-6 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {groups.map((group) => {
              const groupLeads = leads.filter(
                (l) => l.groupId === group.id && !l.isBrokerOrSpam
              );
              const hotLeads = groupLeads.filter((l) => l.temperature === 'Hot');

              return (
                <tr key={group.id} className="transition-colors hover:bg-slate-50/80">
                  <td className="px-6 py-3.5 align-top">
                    <div className="font-medium text-slate-900" dir="auto">
                      {group.name}
                    </div>
                    <div className="mt-0.5 flex items-center gap-2 text-xs text-slate-500">
                      <span className="font-mono-tabular">{group.fbGroupId}</span>
                      <span aria-hidden="true">·</span>
                      <a
                        href={group.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[#0F766E] hover:underline"
                      >
                        Open Group
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    </div>
                  </td>
                  <td className="max-w-xs px-4 py-3.5 align-top text-xs text-slate-600">
                    {group.focusDistricts.length > 0
                      ? group.focusDistricts.join(' · ')
                      : 'All El Shorouk districts'}
                  </td>
                  <td className="font-mono-tabular px-4 py-3.5 text-right align-top font-medium text-slate-700">
                    {group.totalCommentsScanned}
                  </td>
                  <td className="font-mono-tabular px-4 py-3.5 text-right align-top">
                    <button
                      type="button"
                      onClick={() => onFilterLeadsByGroup(group.id)}
                      className="font-semibold text-[#0F766E] hover:underline"
                    >
                      {groupLeads.length}
                    </button>
                  </td>
                  <td className="font-mono-tabular px-4 py-3.5 text-right align-top font-semibold text-amber-700">
                    {hotLeads.length}
                  </td>
                  <td className="font-mono-tabular px-4 py-3.5 align-top text-xs text-slate-500 whitespace-nowrap">
                    {formatDate(group.lastSyncedAt)}
                  </td>
                  <td className="px-6 py-3.5 text-right align-top">
                    <div className="inline-flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => onExtractForGroup(group.id)}
                        className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
                      >
                        <MessageSquarePlus className="h-3.5 w-3.5" />
                        Extract Comments
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteGroup(group.id)}
                        className="rounded-md p-1.5 text-slate-400 transition-colors hover:bg-red-50 hover:text-red-600"
                        aria-label={`Remove ${group.name}`}
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};
