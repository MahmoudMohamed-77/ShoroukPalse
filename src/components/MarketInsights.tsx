import React, { useMemo } from 'react';
import type { ExtractionBatch, LeadRecord } from '../types/lead';

interface MarketInsightsProps {
  leads: LeadRecord[];
  batches: ExtractionBatch[];
  onGoToExtract: () => void;
}

export const MarketInsights: React.FC<MarketInsightsProps> = ({
  leads,
  batches,
  onGoToExtract,
}) => {
  const realLeads = useMemo(
    () => leads.filter((l) => !l.isBrokerOrSpam),
    [leads]
  );

  const districtCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const lead of realLeads) {
      map.set(lead.district, (map.get(lead.district) || 0) + 1);
    }
    return Array.from(map.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8);
  }, [realLeads]);

  const intentCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const lead of leads) {
      map.set(lead.intent, (map.get(lead.intent) || 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [leads]);

  const propertyCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const lead of realLeads) {
      map.set(lead.propertyType, (map.get(lead.propertyType) || 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [realLeads]);

  if (leads.length === 0) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white px-6 py-16 text-center">
        <h2 className="text-base font-semibold text-slate-900">
          No El Shorouk Market Data Yet
        </h2>
        <p className="mx-auto mt-2 max-w-md text-sm text-slate-500">
          Once you extract comments from your Facebook groups, compound demand,
          unit type trends, and buyer-to-broker ratios will appear here.
        </p>
        <button
          type="button"
          onClick={onGoToExtract}
          className="mt-6 rounded-lg bg-[#0F766E] px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-[#0D655E]"
        >
          Extract Group Comments
        </button>
      </div>
    );
  }

  const maxDistrict = districtCounts[0]?.[1] || 1;
  const maxIntent = intentCounts[0]?.[1] || 1;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Top El Shorouk Micro-Locations */}
        <div className="rounded-xl border border-slate-200 bg-white p-6">
          <h3 className="text-sm font-semibold text-slate-900">
            Top Requested El Shorouk Locations
          </h3>
          <p className="mt-0.5 text-xs text-slate-500">
            Qualified buyer, renter, and owner inquiries grouped by compound or district.
          </p>
          <div className="mt-5 space-y-3.5">
            {districtCounts.map(([district, count]) => (
              <div key={district}>
                <div className="mb-1 flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-800" dir="auto">
                    {district}
                  </span>
                  <span className="font-mono-tabular font-semibold text-slate-900">
                    {count}
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                  <div
                    className="h-full rounded-full bg-[#0F766E]"
                    style={{ width: `${Math.round((count / maxDistrict) * 100)}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Intent & Property Type Breakdown */}
        <div className="space-y-6">
          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <h3 className="text-sm font-semibold text-slate-900">
              Commenter Intent Distribution
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Breakdown across buyers, renters, investors, direct owners, and filtered brokers.
            </p>
            <div className="mt-5 space-y-3">
              {intentCounts.map(([intent, count]) => (
                <div key={intent} className="flex items-center gap-3 text-xs">
                  <span className="w-32 shrink-0 font-medium text-slate-700">
                    {intent}
                  </span>
                  <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100">
                    <div
                      className={`h-full rounded-full ${
                        intent === 'Broker / Spam' ? 'bg-slate-400' : 'bg-slate-800'
                      }`}
                      style={{ width: `${Math.round((count / maxIntent) * 100)}%` }}
                    />
                  </div>
                  <span className="font-mono-tabular w-8 text-right font-semibold text-slate-900">
                    {count}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <h3 className="text-sm font-semibold text-slate-900">
              Property Type Demand
            </h3>
            <div className="mt-4 divide-y divide-slate-100">
              {propertyCounts.map(([type, count]) => (
                <div
                  key={type}
                  className="flex items-center justify-between py-2 text-sm"
                >
                  <span className="text-slate-700">{type}</span>
                  <span className="font-mono-tabular font-semibold text-slate-900">
                    {count}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Extraction Batch Audit Table */}
      <div className="rounded-xl border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-6 py-4">
          <h3 className="text-sm font-semibold text-slate-900">
            Recent Extraction Runs
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="px-6 py-3">Facebook Group</th>
                <th className="px-4 py-3">Source</th>
                <th className="px-4 py-3 text-right">Comments</th>
                <th className="px-4 py-3 text-right">Leads</th>
                <th className="px-4 py-3 text-right">Hot</th>
                <th className="px-4 py-3 text-right">Brokers Filtered</th>
                <th className="px-6 py-3 text-right">Timestamp</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {batches.map((batch) => (
                <tr key={batch.id} className="hover:bg-slate-50/80">
                  <td className="px-6 py-3 font-medium text-slate-900" dir="auto">
                    {batch.groupName}
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-600">
                    {batch.sourceMethod === 'facebook_graph_api'
                      ? 'Graph API Sync'
                      : batch.sourceMethod === 'file_import'
                        ? 'File Upload'
                        : 'Pasted Thread'}
                  </td>
                  <td className="font-mono-tabular px-4 py-3 text-right text-slate-700">
                    {batch.commentsProcessed}
                  </td>
                  <td className="font-mono-tabular px-4 py-3 text-right font-semibold text-[#0F766E]">
                    {batch.leadsFound}
                  </td>
                  <td className="font-mono-tabular px-4 py-3 text-right font-semibold text-amber-700">
                    {batch.hotLeadsFound}
                  </td>
                  <td className="font-mono-tabular px-4 py-3 text-right text-slate-500">
                    {batch.brokersFiltered}
                  </td>
                  <td className="font-mono-tabular px-6 py-3 text-right text-xs text-slate-500 whitespace-nowrap">
                    {new Date(batch.createdAt).toLocaleString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
