import React, { useState } from 'react';
import {
  ArrowRight,
  FileUp,
  Globe,
  Loader2,
  MessageSquareText,
  Plus,
} from 'lucide-react';
import {
  SAMPLE_COMMENT_THREAD,
  SAMPLE_POST_CONTEXT,
  SAMPLE_POST_URL,
  SAMPLE_SHOROUK_GROUP,
} from '../lib/sampleThreads';
import type {
  CommentInputItem,
  ExtractionBatch,
  FacebookGroup,
  LeadRecord,
} from '../types/lead';

interface ExtractStudioProps {
  groups: FacebookGroup[];
  initialGroupId?: string;
  onOpenAddGroup: () => void;
  onGroupCreated: (group: FacebookGroup) => void;
  onExtracted: (payload: {
    leads: LeadRecord[];
    batch: ExtractionBatch | null;
    group: FacebookGroup;
  }) => void;
  onViewPipeline: (groupId?: string) => void;
}

type IngestionMode = 'paste' | 'upload' | 'graph_api';

function parseUploadedFileContent(
  filename: string,
  content: string
): { rawText?: string; comments?: CommentInputItem[] } {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.json')) {
    const parsed = JSON.parse(content) as unknown;
    const arr = Array.isArray(parsed)
      ? parsed
      : typeof parsed === 'object' &&
          parsed !== null &&
          Array.isArray((parsed as { comments?: unknown[] }).comments)
        ? (parsed as { comments: unknown[] }).comments
        : typeof parsed === 'object' &&
            parsed !== null &&
            Array.isArray((parsed as { data?: unknown[] }).data)
          ? (parsed as { data: unknown[] }).data
          : [];

    if (arr.length > 0) {
      const comments: CommentInputItem[] = arr
        .map((item): CommentInputItem | null => {
          if (typeof item === 'string') {
            return { text: item };
          }
          if (typeof item === 'object' && item !== null) {
            const obj = item as Record<string, unknown>;
            const text = String(
              obj.text ?? obj.message ?? obj.comment ?? obj.body ?? ''
            ).trim();
            if (!text) return null;
            return {
              authorName: String(
                obj.authorName ?? obj.author ?? obj.name ?? obj.user ?? ''
              ).trim() || undefined,
              timestamp: String(obj.timestamp ?? obj.created_time ?? obj.date ?? '').trim() || undefined,
              postContext: String(obj.postContext ?? obj.post ?? '').trim() || undefined,
              postUrl: String(
                obj.postUrl ?? obj.post_url ?? obj.adUrl ?? obj.ad_url ?? obj.permalink_url ?? ''
              ).trim() || undefined,
              commentUrl: String(
                obj.commentUrl ?? obj.comment_url ?? obj.permalink_url ?? ''
              ).trim() || undefined,
              authorProfileUrl: String(obj.url ?? obj.profileUrl ?? '').trim() || undefined,
              text,
            };
          }
          return null;
        })
        .filter((item): item is CommentInputItem => item !== null);

      if (comments.length > 0) {
        return { comments };
      }
    }
  }

  return { rawText: content };
}

export const ExtractStudio: React.FC<ExtractStudioProps> = ({
  groups,
  initialGroupId,
  onOpenAddGroup,
  onGroupCreated,
  onExtracted,
  onViewPipeline,
}) => {
  const [selectedGroupId, setSelectedGroupId] = useState<string>(
    initialGroupId || groups[0]?.id || ''
  );
  const [mode, setMode] = useState<IngestionMode>('paste');
  const [postContext, setPostContext] = useState('');
  const [postUrl, setPostUrl] = useState('');
  const [rawText, setRawText] = useState('');
  const [uploadedFileName, setUploadedFileName] = useState('');
  const [uploadedPayload, setUploadedPayload] = useState<{
    rawText?: string;
    comments?: CommentInputItem[];
  } | null>(null);
  const [graphToken, setGraphToken] = useState('');
  const [graphLimit, setGraphLimit] = useState(15);

  const [isExtracting, setIsExtracting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<{
    batch: ExtractionBatch | null;
    addedCount: number;
    duplicatesSkipped: number;
    groupId: string;
    notice?: string;
  } | null>(null);

  const activeGroupId =
    groups.some((g) => g.id === selectedGroupId)
      ? selectedGroupId
      : groups[0]?.id || '';

  const activeGroup = groups.find((g) => g.id === activeGroupId) || null;

  const handleLoadSample = async () => {
    setError(null);
    setMode('paste');
    setPostContext(SAMPLE_POST_CONTEXT);
    setPostUrl(SAMPLE_POST_URL);
    setRawText(SAMPLE_COMMENT_THREAD);

    // If the user has no groups yet, auto-register the sample El Shorouk group so they can run immediately
    if (groups.length === 0) {
      try {
        const res = await fetch('/api/groups', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(SAMPLE_SHOROUK_GROUP),
        });
        const data = (await res.json()) as { group?: FacebookGroup };
        if (res.ok && data.group) {
          onGroupCreated(data.group);
          setSelectedGroupId(data.group.id);
        }
      } catch {
        // Ignore if already exists; user can still select
      }
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setError(null);
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      const content = await file.text();
      const parsed = parseUploadedFileContent(file.name, content);
      setUploadedFileName(file.name);
      setUploadedPayload(parsed);
    } catch (err) {
      setError(
        err instanceof Error
          ? `Could not parse ${file.name}: ${err.message}`
          : 'Failed to read uploaded file.'
      );
    }
  };

  const handleRunExtraction = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLastResult(null);

    if (!activeGroup) {
      setError('Please add or select a Facebook group first.');
      return;
    }

    setIsExtracting(true);
    try {
      if (mode === 'graph_api') {
        if (!graphToken.trim()) {
          throw new Error('Enter a valid Facebook Graph API access token.');
        }
        const res = await fetch(`/api/groups/${activeGroup.id}/sync-facebook`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            accessToken: graphToken.trim(),
            limit: graphLimit,
          }),
        });
        const data = (await res.json()) as {
          addedLeads?: LeadRecord[];
          batch?: ExtractionBatch | null;
          duplicatesSkipped?: number;
          message?: string;
          error?: string;
        };
        if (!res.ok) {
          throw new Error(data.error || 'Facebook Graph API sync failed.');
        }

        const added = data.addedLeads ?? [];
        onExtracted({
          leads: added,
          batch: data.batch ?? null,
          group: activeGroup,
        });
        setLastResult({
          batch: data.batch ?? null,
          addedCount: added.length,
          duplicatesSkipped: data.duplicatesSkipped ?? 0,
          groupId: activeGroup.id,
          notice: data.message,
        });
        setGraphToken('');
      } else {
        const payload =
          mode === 'upload'
            ? {
                groupId: activeGroup.id,
                postContext,
                postUrl,
                sourceMethod: 'file_import',
                ...(uploadedPayload ?? {}),
              }
            : {
                groupId: activeGroup.id,
                postContext,
                postUrl,
                rawText,
                sourceMethod: 'pasted_thread',
              };

        if (
          mode === 'paste' &&
          !rawText.trim()
        ) {
          throw new Error('Paste Facebook group comments before running extraction.');
        }
        if (mode === 'upload' && !uploadedPayload) {
          throw new Error('Select a JSON, CSV, or TXT file containing group comments.');
        }

        const res = await fetch('/api/extract', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = (await res.json()) as {
          addedLeads?: LeadRecord[];
          batch?: ExtractionBatch;
          duplicatesSkipped?: number;
          error?: string;
        };
        if (!res.ok) {
          throw new Error(data.error || 'Lead extraction failed.');
        }

        const added = data.addedLeads ?? [];
        onExtracted({
          leads: added,
          batch: data.batch ?? null,
          group: activeGroup,
        });
        setLastResult({
          batch: data.batch ?? null,
          addedCount: added.length,
          duplicatesSkipped: data.duplicatesSkipped ?? 0,
          groupId: activeGroup.id,
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Extraction failed.');
    } finally {
      setIsExtracting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 px-6 py-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Automated Comment Extraction Studio
            </h2>
            <p className="mt-0.5 text-sm text-slate-500">
              Feed comments from an El Shorouk Facebook group to extract buyer intent,
              compounds, budgets, phone numbers, and Arabic replies.
            </p>
          </div>
          <button
            type="button"
            onClick={handleLoadSample}
            className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            Insert Realistic Shorouk Thread
          </button>
        </div>

        <form onSubmit={handleRunExtraction} className="space-y-6 p-6">
          {/* Group Selector + Ingestion Mode Tabs */}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <div className="lg:col-span-5">
              <label
                htmlFor="target-group-select"
                className="mb-1.5 block text-sm font-medium text-slate-700"
              >
                Target Facebook Group
              </label>
              {groups.length > 0 ? (
                <div className="flex items-center gap-2">
                  <select
                    id="target-group-select"
                    value={activeGroupId}
                    onChange={(e) => setSelectedGroupId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none focus:ring-2 focus:ring-[#0F766E]/20"
                  >
                    {groups.map((group) => (
                      <option key={group.id} value={group.id}>
                        {group.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={onOpenAddGroup}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
                    title="Register new group"
                  >
                    <Plus className="h-4 w-4" />
                    New
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={onOpenAddGroup}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-2.5 text-sm font-medium text-slate-700 transition-colors hover:border-[#0F766E] hover:text-[#0F766E]"
                >
                  <Plus className="h-4 w-4" />
                  Add Your First Facebook Group
                </button>
              )}
            </div>

            <div className="lg:col-span-7">
              <span className="mb-1.5 block text-sm font-medium text-slate-700">
                Ingestion Source
              </span>
              <div className="grid grid-cols-3 gap-1 rounded-lg bg-slate-100 p-1">
                <button
                  type="button"
                  onClick={() => setMode('paste')}
                  className={`inline-flex items-center justify-center gap-2 rounded-md px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    mode === 'paste'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <MessageSquareText className="h-3.5 w-3.5" />
                  Paste Comments
                </button>
                <button
                  type="button"
                  onClick={() => setMode('upload')}
                  className={`inline-flex items-center justify-center gap-2 rounded-md px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    mode === 'upload'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <FileUp className="h-3.5 w-3.5" />
                  Upload JSON / CSV
                </button>
                <button
                  type="button"
                  onClick={() => setMode('graph_api')}
                  className={`inline-flex items-center justify-center gap-2 rounded-md px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    mode === 'graph_api'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Globe className="h-3.5 w-3.5" />
                  Graph API Sync
                </button>
              </div>
            </div>
          </div>

          {mode !== 'graph_api' && (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <label
                  htmlFor="post-context-input"
                  className="mb-1.5 block text-sm font-medium text-slate-700"
                >
                  Original Post Topic or Compound (Optional)
                </label>
                <input
                  id="post-context-input"
                  type="text"
                  dir="auto"
                  value={postContext}
                  onChange={(e) => setPostContext(e.target.value)}
                  placeholder="e.g., شقة ١٥٠ متر في البروج أو دار مصر الشروق للبيع"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#0F766E] focus:outline-none focus:ring-2 focus:ring-[#0F766E]/20"
                />
              </div>
              <div>
                <label
                  htmlFor="post-url-input"
                  className="mb-1.5 block text-sm font-medium text-slate-700"
                >
                  Post / Ad Link for Verification (Optional)
                </label>
                <input
                  id="post-url-input"
                  type="url"
                  value={postUrl}
                  onChange={(e) => setPostUrl(e.target.value)}
                  placeholder="https://www.facebook.com/groups/.../posts/..."
                  className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#0F766E] focus:outline-none focus:ring-2 focus:ring-[#0F766E]/20"
                />
              </div>
            </div>
          )}

          {mode === 'paste' && (
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label
                  htmlFor="raw-comments-textarea"
                  className="block text-sm font-medium text-slate-700"
                >
                  Facebook Group Comments (Arabic, Franco-Arabic, or English)
                </label>
                <span className="font-mono-tabular text-xs text-slate-500">
                  {rawText.length.toLocaleString()} chars
                </span>
              </div>
              <textarea
                id="raw-comments-textarea"
                rows={10}
                dir="auto"
                value={rawText}
                onChange={(e) => setRawText(e.target.value)}
                placeholder="Paste copied comments directly from a Facebook group post (author names, Arabic/Franco inquiries, phone numbers, timestamps)..."
                className="w-full rounded-lg border border-slate-300 bg-white p-3.5 text-sm leading-relaxed text-slate-900 placeholder:text-slate-400 focus:border-[#0F766E] focus:outline-none focus:ring-2 focus:ring-[#0F766E]/20"
              />
            </div>
          )}

          {mode === 'upload' && (
            <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 p-6 text-center">
              <FileUp className="mx-auto h-7 w-7 text-slate-400" />
              <p className="mt-2 text-sm font-medium text-slate-800">
                {uploadedFileName
                  ? `Loaded: ${uploadedFileName}`
                  : 'Upload a Facebook group export (.json, .csv, or .txt)'}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Supports comment arrays with author, text/message, and timestamp fields or raw text exports.
              </p>
              <label className="mt-4 inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100">
                <span>Choose File</span>
                <input
                  type="file"
                  accept=".json,.csv,.txt"
                  onChange={handleFileChange}
                  className="sr-only"
                />
              </label>
            </div>
          )}

          {mode === 'graph_api' && (
            <div className="space-y-4 rounded-lg border border-slate-200 bg-slate-50 p-5">
              <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
                <div className="md:col-span-3">
                  <label
                    htmlFor="fb-graph-token"
                    className="mb-1.5 block text-sm font-medium text-slate-700"
                  >
                    Facebook Graph API Access Token
                  </label>
                  <input
                    id="fb-graph-token"
                    type="password"
                    value={graphToken}
                    onChange={(e) => setGraphToken(e.target.value)}
                    placeholder="EAAG..."
                    className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#0F766E] focus:outline-none focus:ring-2 focus:ring-[#0F766E]/20"
                  />
                </div>
                <div>
                  <label
                    htmlFor="fb-post-limit"
                    className="mb-1.5 block text-sm font-medium text-slate-700"
                  >
                    Posts to Scan
                  </label>
                  <input
                    id="fb-post-limit"
                    type="number"
                    min={1}
                    max={30}
                    value={graphLimit}
                    onChange={(e) => setGraphLimit(Number(e.target.value) || 15)}
                    className="font-mono-tabular w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none focus:ring-2 focus:ring-[#0F766E]/20"
                  />
                </div>
              </div>
              <p className="text-xs leading-relaxed text-slate-600">
                Queries Meta Graph API v21.0 directly from the server for group{' '}
                <span className="font-mono-tabular font-medium text-slate-800">
                  {activeGroup?.fbGroupId || '—'}
                </span>
                . Your access token is used only for this sync request and is never saved to disk.
              </p>
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
              {error}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-200 pt-4">
            <span className="text-xs text-slate-500">
              Detects Egyptian phones (010/011/012/015), El Shorouk compounds, budgets, and broker spam automatically.
            </span>
            <button
              type="submit"
              disabled={isExtracting || !activeGroup}
              className="inline-flex items-center gap-2 rounded-lg bg-[#0F766E] px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#0D655E] disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              {isExtracting && <Loader2 className="h-4 w-4 animate-spin" />}
              {isExtracting
                ? 'Analyzing Comments...'
                : mode === 'graph_api'
                  ? 'Sync & Extract Leads'
                  : 'Extract Lead Intelligence'}
            </button>
          </div>
        </form>
      </div>

      {lastResult && (
        <div className="rounded-xl border border-emerald-200 bg-white p-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Extraction Complete
              </h3>
              <p className="mt-1 text-sm text-slate-600">
                {lastResult.notice
                  ? lastResult.notice
                  : `Saved ${lastResult.addedCount} new records from ${
                      lastResult.batch?.commentsProcessed ?? 0
                    } scanned comments (${lastResult.duplicatesSkipped} duplicates skipped).`}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onViewPipeline(lastResult.groupId)}
              className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              View Extracted Leads
              <ArrowRight className="h-4 w-4" />
            </button>
          </div>

          {lastResult.batch && (
            <div className="mt-5 grid grid-cols-2 gap-4 border-t border-slate-200 pt-4 sm:grid-cols-4">
              <div>
                <div className="text-xs text-slate-500">Comments Scanned</div>
                <div className="font-mono-tabular mt-1 text-xl font-semibold text-slate-900">
                  {lastResult.batch.commentsProcessed}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Qualified Leads</div>
                <div className="font-mono-tabular mt-1 text-xl font-semibold text-[#0F766E]">
                  {lastResult.batch.leadsFound}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Hot Leads</div>
                <div className="font-mono-tabular mt-1 text-xl font-semibold text-amber-700">
                  {lastResult.batch.hotLeadsFound}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Brokers Filtered</div>
                <div className="font-mono-tabular mt-1 text-xl font-semibold text-slate-700">
                  {lastResult.batch.brokersFiltered}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
