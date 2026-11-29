import React, { useState } from 'react';
import {
  ArrowRight,
  Check,
  Code2,
  Copy,
  ExternalLink,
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
  hasGeminiKey?: boolean;
  onOpenAddGroup: () => void;
  onGroupCreated: (group: FacebookGroup) => void;
  onExtracted: (payload: {
    leads: LeadRecord[];
    batch: ExtractionBatch | null;
    group: FacebookGroup;
  }) => void;
  onViewPipeline: (groupId?: string) => void;
  onOpenAutomation?: () => void;
}

type IngestionMode = 'collector' | 'paste' | 'upload' | 'graph_api';

const FB_COLLECTOR_SCRIPT = `(() => {
  const results = [];
  const seen = new Set();
  const cleanUrl = (raw) => {
    if (!raw) return '';
    try {
      const u = new URL(String(raw), location.origin);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
      for (const k of Array.from(u.searchParams.keys())) {
        if (/^(__cft__|__xts__|__tn__|__eep__|ref|refid|fref|hc_ref|notif_t|paipv|eav|mibextid|rdid|share_url|sfnsn|fbclid|comment_tracking)/i.test(k)) {
          u.searchParams.delete(k);
        }
      }
      const p = u.pathname.toLowerCase().replace(/\\/+$/, '') || '/';
      const hasCid = u.searchParams.has('comment_id') || u.searchParams.has('reply_comment_id');
      if (p === '/permalink.php' && !u.searchParams.get('story_fbid') && !u.searchParams.get('id') && !hasCid) return '';
      if (p === '/story.php' && !u.searchParams.get('story_fbid') && !hasCid) return '';
      if (p === '/profile.php' && !u.searchParams.get('id') && !hasCid) return '';
      if ((p === '/photo' || p === '/photo.php') && !u.searchParams.get('fbid') && !hasCid) return '';
      if (p === '/l.php' || p === '/login') return '';
      return u.toString();
    } catch (e) {
      return '';
    }
  };
  const findPostUrl = (root) => {
    if (root && root.querySelectorAll) {
      const anchors = root.querySelectorAll('a[href*="/posts/"], a[href*="/permalink/"], a[href*="/permalink.php"], a[href*="story_fbid"], a[href*="multi_permalinks"], a[href*="/videos/"], a[href*="/reel/"], a[href*="/commerce/listing/"], a[href*="/ads/"], a[href*="fbid="]');
      for (const a of anchors) {
        if (/comment_id=/i.test(a.href)) continue;
        const cleaned = cleanUrl(a.href);
        if (cleaned) return cleaned;
      }
    }
    return cleanUrl(location.href) || location.origin + location.pathname;
  };
  const cleanProfileUrl = (elOrUrl) => {
    if (!elOrUrl) return '';
    let raw = '';
    if (typeof elOrUrl === 'string') {
      raw = elOrUrl;
    } else {
      const link = elOrUrl.closest ? elOrUrl.closest('a[href]') : null;
      raw = (link && link.href) || elOrUrl.href || '';
    }
    if (!raw || !/facebook\\.com/i.test(raw)) return '';
    if (/profile\\.php/i.test(raw)) {
      const m = raw.match(/https?:\\/\\/[^/]+\\/profile\\.php\\?id=\\d+/i);
      return m ? m[0] : '';
    }
    const u = raw.split('?')[0];
    if (/\\/(stories|posts|permalink|reel|watch|photo|events|marketplace|hashtag)\\b/i.test(u)) return '';
    if (/\\/groups\\/[^/]+\\/?$/i.test(u)) return '';
    return u;
  };
  const isNoiseAuthor = (name) => !name || /^(online status indicator|active|active now|نشط الآن|facebook member)$/i.test(String(name).replace(/\\s+/g, ' ').trim());
  const pickAuthor = (root, selector) => {
    if (!root || !root.querySelectorAll) return { name: 'Facebook Member', el: null };
    for (const el of root.querySelectorAll(selector)) {
      const txt = (el.textContent || '').replace(/\\s+/g, ' ').trim();
      if (txt && !isNoiseAuthor(txt) && txt.length <= 70) {
        return { name: txt, el };
      }
    }
    return { name: 'Facebook Member', el: null };
  };
  const isPageTab = !location.pathname.startsWith('/groups/');
  const pushItem = (authorName, authorProfileUrl, text, postContext, postUrl, commentUrl, recordKind) => {
    const cleanText = String(text || '').replace(/\\s+/g, ' ').trim();
    const rawAuthor = String(authorName || '').replace(/\\s+/g, ' ').trim();
    const cleanAuthor = isNoiseAuthor(rawAuthor) ? 'Facebook Member' : rawAuthor;
    if (cleanText.length < 12) return;
    if (/^(Write a public comment|Sell Something|Public group|About|Recent media|See all|Join group)/i.test(cleanText)) return;
    const key = cleanAuthor.toLowerCase() + '::' + cleanText.slice(0, 120).toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    const safePostUrl = cleanUrl(postUrl) || cleanUrl(location.href) || location.origin + location.pathname;
    const safeCommentUrl = cleanUrl(commentUrl) || safePostUrl;
    results.push({
      authorName: cleanAuthor,
      authorProfileUrl: cleanProfileUrl(authorProfileUrl),
      text: cleanText,
      recordKind: recordKind || 'comment',
      postContext: String(postContext || '').slice(0, 200),
      postUrl: safePostUrl,
      commentUrl: safeCommentUrl,
      timestamp: 'Live FB Tab',
    });
  };

  // 1. Visible comments (by role="article" OR comment_id= permalink)
  const commentNodes = new Set(
    Array.from(document.querySelectorAll('[role="article"]')).filter((el) => {
      const parent = el.parentElement && el.parentElement.closest('[role="article"]');
      return Boolean(parent) || /comment|reply|تعليق|رد/i.test(el.getAttribute('aria-label') || '');
    })
  );
  for (const link of document.querySelectorAll('a[href*="comment_id="]')) {
    const box = link.closest('[role="article"], div[aria-label]') || link.closest('ul > li') || (link.parentElement && link.parentElement.parentElement && link.parentElement.parentElement.parentElement);
    if (box) commentNodes.add(box);
  }
  for (const el of commentNodes) {
    const postRoot = (el.parentElement && el.parentElement.closest('[aria-posinset], [role="article"], [data-pagelet*="FeedUnit"], [role="feed"] > div')) || el.parentElement || document;
    const postUrl = findPostUrl(postRoot);
    const commentLinkEl = el.querySelector('a[href*="comment_id="]');
    const commentUrl = (commentLinkEl && cleanUrl(commentLinkEl.href)) || postUrl;
    const author = pickAuthor(el, 'a[role="link"] span, h3 a, h4 a, strong');
    const authorName = author.name;
    const authorProfileUrl = cleanProfileUrl(author.el) || cleanProfileUrl(el.querySelector('a[href*="/user/"], a[href*="profile.php"], a[role="link"]:not([href*="/stories/"])'));
    const text = Array.from(el.querySelectorAll('div[dir="auto"], span[dir="auto"]'))
      .map((n) => n.textContent.trim())
      .filter((t) => t.length > 2 && t !== authorName && !/^(Like|Reply|Share|See more|See original|Rate this translation|أعجبني|رد|مشاركة|عرض المزيد)$/i.test(t))
      .join(' ');
    const postTextEl = postRoot.querySelector('[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"]');
    pushItem(authorName, authorProfileUrl, text, postTextEl ? postTextEl.textContent : '', postUrl, commentUrl);
  }

  // 2. Visible feed posts (works on modern Comet feeds & buy_sell_discussion without role="article")
  const feedCards = new Set();
  for (const el of document.querySelectorAll('[role="feed"] > div, [aria-posinset], [data-pagelet*="FeedUnit"], [role="article"]')) {
    if (!(el.parentElement && el.parentElement.closest('[role="article"]'))) feedCards.add(el);
  }
  for (const msgEl of document.querySelectorAll('[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"]')) {
    const card = msgEl.closest('[aria-posinset], [data-pagelet*="FeedUnit"], [role="feed"] > div, [role="article"]') || (msgEl.parentElement && msgEl.parentElement.parentElement && msgEl.parentElement.parentElement.parentElement);
    if (card) feedCards.add(card);
  }
  const mainRoot = document.querySelector('[role="main"]') || document.body;
  if (feedCards.size === 0 && mainRoot) {
    for (const d of mainRoot.querySelectorAll('div[dir="auto"]')) {
      const txt = d.textContent.trim();
      if (txt.length >= 35 && !d.closest('[role="complementary"]')) {
        const card = d.closest('div[class]') && d.parentElement && d.parentElement.parentElement && d.parentElement.parentElement.parentElement;
        if (card && !card.closest('[role="complementary"]')) feedCards.add(card);
      }
    }
  }
  const isSponsoredCard = (card) => {
    if (!card || !card.querySelector) return false;
    if (card.querySelector('a[href*="/ads/about"], a[href*="ad_id="], [aria-label="Sponsored"], [aria-label="مُموَّل"], [aria-label="ممول"]')) return true;
    const headerSpans = card.querySelectorAll('a[role="link"], span');
    for (const s of Array.from(headerSpans).slice(0, 25)) {
      const t = (s.textContent || '').replace(/\\s+/g, ' ').trim();
      if (/^(Sponsored|مُموَّل|ممول)$/i.test(t)) return true;
    }
    return false;
  };
  for (const card of feedCards) {
    if (card.closest('[role="complementary"]') || isSponsoredCard(card)) continue;
    const postUrl = findPostUrl(card);
    const author = pickAuthor(card, '[data-ad-rendering-role="profile_name"] a, [data-ad-rendering-role="profile_name"], h2 a, h3 a, h4 a, strong a, a[role="link"] span');
    const authorName = author.name;
    const authorProfileUrl = cleanProfileUrl(author.el) || cleanProfileUrl(card.querySelector('a[href*="/user/"], a[href*="profile.php"], h2 a, h3 a'));
    const msgRoot = card.querySelector('[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"]') || card;
    const text = Array.from(msgRoot.querySelectorAll('div[dir="auto"]'))
      .filter((n) => {
        const art = n.closest('[role="article"]');
        return !art || art === card;
      })
      .map((n) => n.textContent.trim())
      .filter((t) => t.length > 6 && t !== authorName && !/^(Like|Comment|Share|Message|See more|See original|Rate this translation|Write a public comment|أعجبني|تعليق|مشاركة|عرض المزيد)/i.test(t))
      .slice(0, 8)
      .join(' ');
    pushItem(
      authorName,
      authorProfileUrl,
      text,
      isPageTab ? 'Facebook Page Ad' : 'Group Post',
      postUrl,
      postUrl,
      isPageTab ? 'page_ad' : 'comment'
    );
  }

  // 3. Embedded Facebook Relay JSON payloads (<script type="application/json">)
  const walkRelay = (node, ctx, depth) => {
    if (depth > 28 || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const x of node) walkRelay(x, ctx, depth + 1); return; }
    let nextCtx = ctx;
    const isCommentNode = node.__typename === 'Comment';
    const rawSUrl = !isCommentNode ? ((node.story && (node.story.wwwURL || node.story.url)) || node.wwwURL || node.permalink_url || '') : '';
    const sUrl = rawSUrl && !/comment_id=/i.test(rawSUrl) ? cleanUrl(rawSUrl) : '';
    const sMsg = (node.story && node.story.message && node.story.message.text) || (node.__typename === 'Story' && node.message && node.message.text) || '';
    if (sUrl || sMsg) nextCtx = { postUrl: sUrl || ctx.postUrl, postContext: sMsg || ctx.postContext };
    const aName = node.author && typeof node.author.name === 'string' ? node.author.name : '';
    const aUrl = (node.author && (node.author.url || (node.author.id ? 'https://www.facebook.com/' + node.author.id : ''))) || '';
    const cText = (node.preferred_body && node.preferred_body.text) || (node.body && node.body.text) || '';
    if (cText && (isCommentNode || (aName && (node.comment_rendering_instance || node.legacy_fbid)))) {
      pushItem(aName, aUrl, cText, nextCtx.postContext, nextCtx.postUrl, node.url || node.permalink_url || nextCtx.postUrl);
    } else if (node.__typename === 'Story' && sMsg && !node.sponsored_data && node.is_sponsored !== true && !(node.story && node.story.sponsored_data)) {
      const actor = node.actors && node.actors[0];
      const sAuthor = (actor && actor.name) || aName || 'Facebook Member';
      const sAuthorUrl = (actor && (actor.url || (actor.id ? 'https://www.facebook.com/' + actor.id : ''))) || aUrl;
      pushItem(
        sAuthor,
        sAuthorUrl,
        sMsg,
        isPageTab ? 'Facebook Page Ad' : 'Group Post',
        sUrl || nextCtx.postUrl,
        sUrl || nextCtx.postUrl,
        isPageTab ? 'page_ad' : 'comment'
      );
    }
    for (const v of Object.values(node)) { if (v && typeof v === 'object') walkRelay(v, nextCtx, depth + 1); }
  };
  for (const s of document.querySelectorAll('script[type="application/json"]')) {
    const raw = (s.textContent || '').trim();
    if (raw.length < 30 || (!raw.includes('"Comment"') && !raw.includes('"Story"') && !raw.includes('"preferred_body"'))) continue;
    try { walkRelay(JSON.parse(raw), { postUrl: cleanUrl(location.href) || (location.origin + location.pathname), postContext: '' }, 0); } catch (e) {}
  }

  const out = JSON.stringify(results, null, 2);
  window.__shoroukLeads = results;
  try { if (typeof copy === 'function') copy(out); else if (navigator.clipboard) navigator.clipboard.writeText(out); } catch (e) {}
  console.log('ShoroukPulse collected ' + results.length + ' items! Paste into ShoroukPulse.');
  return results.length + ' items copied';
})();`;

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
  hasGeminiKey = false,
  onOpenAddGroup,
  onGroupCreated,
  onExtracted,
  onViewPipeline,
  onOpenAutomation,
}) => {
  const [selectedGroupId, setSelectedGroupId] = useState<string>(
    initialGroupId || groups[0]?.id || ''
  );
  const [mode, setMode] = useState<IngestionMode>('collector');
  const [engine, setEngine] = useState<'local' | 'gemini'>(
    hasGeminiKey ? 'gemini' : 'local'
  );
  const [postContext, setPostContext] = useState('');
  const [postUrl, setPostUrl] = useState('');
  const [rawText, setRawText] = useState('');
  const [collectorText, setCollectorText] = useState('');
  const [copiedScript, setCopiedScript] = useState(false);
  const [uploadedFileName, setUploadedFileName] = useState('');
  const [uploadedPayload, setUploadedPayload] = useState<{
    rawText?: string;
    comments?: CommentInputItem[];
  } | null>(null);

  const [isExtracting, setIsExtracting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<{
    batch: ExtractionBatch | null;
    addedCount: number;
    duplicatesSkipped: number;
    groupId: string;
    notice?: string;
    engineUsed?: 'local' | 'gemini';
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
        const res = await fetch(`/api/groups/${activeGroup.id}/sync-now`, {
          method: 'POST',
        });
        const data = (await res.json()) as {
          status?: 'success' | 'needs_connector' | 'error';
          addedLeads?: LeadRecord[];
          batch?: ExtractionBatch | null;
          message?: string;
          error?: string;
        };
        if (!res.ok) {
          throw new Error(data.error || 'Automated group sync failed.');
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
          duplicatesSkipped: 0,
          groupId: activeGroup.id,
          notice: data.message,
        });
      } else {
        const activeRawText = mode === 'collector' ? collectorText : rawText;

        const payload =
          mode === 'upload'
            ? {
                groupId: activeGroup.id,
                postContext,
                postUrl,
                sourceMethod: 'file_import',
                engine,
                ...(uploadedPayload ?? {}),
              }
            : {
                groupId: activeGroup.id,
                postContext,
                postUrl,
                rawText: activeRawText,
                sourceMethod: 'pasted_thread',
                engine,
              };

        if (mode === 'collector' && !collectorText.trim()) {
          throw new Error(
            'Run the collector script on your open Facebook group tab and paste the copied JSON here.'
          );
        }
        if (mode === 'paste' && !rawText.trim()) {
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
          engineUsed?: 'local' | 'gemini';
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
          engineUsed: data.engineUsed,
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
            Load Demo Test Thread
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
              <div className="grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1 sm:grid-cols-4">
                <button
                  type="button"
                  onClick={() => setMode('collector')}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-md px-2.5 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    mode === 'collector'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Code2 className="h-3.5 w-3.5" />
                  FB Tab Collector
                </button>
                <button
                  type="button"
                  onClick={() => setMode('paste')}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-md px-2.5 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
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
                  className={`inline-flex items-center justify-center gap-1.5 rounded-md px-2.5 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    mode === 'upload'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <FileUp className="h-3.5 w-3.5" />
                  Upload File
                </button>
                <button
                  type="button"
                  onClick={() => setMode('graph_api')}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-md px-2.5 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    mode === 'graph_api'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Globe className="h-3.5 w-3.5" />
                  Cloud Auto-Sync
                </button>
              </div>
            </div>
          </div>

          {mode === 'collector' && (
            <div className="space-y-4 rounded-xl border border-slate-200 bg-slate-50/70 p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Pull Real Comments & Post Links from Your Open Facebook Group Tab
                  </h3>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600">
                    Facebook blocks unauthenticated server scraping behind a login wall. Use this read-only collector inside your logged-in browser tab to capture real comments and their exact post/ad URLs:
                  </p>
                </div>
                {activeGroup && (
                  <a
                    href={activeGroup.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-[#0F766E] transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
                  >
                    Open Selected Group
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
              </div>

              <ol className="space-y-1.5 text-xs text-slate-700">
                <li>1. On the Facebook group page, scroll down and click to expand the comments on the posts you want to scan.</li>
                <li>2. Press <span className="font-mono-tabular font-semibold">F12</span>, switch from <span className="font-semibold">Inspector</span> to the <span className="font-semibold">Console</span> tab, type <span className="font-mono-tabular font-semibold">allow pasting</span> + Enter (first time in Firefox/Chrome), then paste the script and press Enter.</li>
                <li>3. Paste the copied JSON into the box below and click <span className="font-semibold">Extract Lead Intelligence</span>.</li>
              </ol>

              <div className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-3.5 py-2.5">
                <code className="font-mono-tabular truncate text-xs text-slate-600">
                  {FB_COLLECTOR_SCRIPT.slice(0, 110)}...
                </code>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(FB_COLLECTOR_SCRIPT);
                      setCopiedScript(true);
                      setTimeout(() => setCopiedScript(false), 1800);
                    } catch {
                      // Clipboard blocked
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-slate-800 whitespace-nowrap shrink-0"
                >
                  {copiedScript ? (
                    <>
                      <Check className="h-3.5 w-3.5" />
                      Copied Script
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      Copy Collector Script
                    </>
                  )}
                </button>
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <label
                    htmlFor="collector-json-textarea"
                    className="block text-sm font-medium text-slate-700"
                  >
                    Collected Group Comments JSON
                  </label>
                  <span className="font-mono-tabular text-xs text-slate-500">
                    {collectorText.length.toLocaleString()} chars
                  </span>
                </div>
                <textarea
                  id="collector-json-textarea"
                  rows={7}
                  dir="auto"
                  value={collectorText}
                  onChange={(e) => setCollectorText(e.target.value)}
                  placeholder='Paste the JSON copied from your Facebook group tab here (e.g. [{"authorName":"...","text":"...","postUrl":"https://www.facebook.com/groups/..."}])'
                  className="font-mono-tabular w-full rounded-lg border border-slate-300 bg-white p-3.5 text-xs leading-relaxed text-slate-900 placeholder:text-slate-400 focus:border-[#0F766E] focus:outline-none focus:ring-2 focus:ring-[#0F766E]/20"
                />
              </div>
            </div>
          )}

          {(mode === 'paste' || mode === 'upload') && (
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
            <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Server-Side Automated Group Sync
                  </h3>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600">
                    Uses your server-configured <span className="font-mono-tabular">FB_SESSION_COOKIE</span> (100% free),{' '}
                    <span className="font-mono-tabular">APIFY_API_TOKEN</span>, or{' '}
                    <span className="font-mono-tabular">FB_GRAPH_ACCESS_TOKEN</span> from Settings &gt; Secrets to automatically fetch and extract leads for{' '}
                    <span className="font-mono-tabular font-medium text-slate-800">
                      {activeGroup?.fbGroupId || '—'}
                    </span>
                    .
                  </p>
                </div>
                {onOpenAutomation && (
                  <button
                    type="button"
                    onClick={onOpenAutomation}
                    className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 whitespace-nowrap shrink-0"
                  >
                    Open Automation & Userscript
                  </button>
                )}
              </div>
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
              {error}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-200 pt-4">
            <div className="flex flex-wrap items-center gap-3">
              {mode !== 'graph_api' && (
                <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
                  <button
                    type="button"
                    onClick={() => setEngine('local')}
                    className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                      engine === 'local'
                        ? 'bg-white text-[#0F766E] shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Free Local Parser (No API Key)
                  </button>
                  <button
                    type="button"
                    onClick={() => setEngine('gemini')}
                    className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                      engine === 'gemini'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Gemini AI {hasGeminiKey ? '(Ready)' : '(Needs Key)'}
                  </button>
                </div>
              )}
              <span className="text-xs text-slate-500">
                Detects Egyptian phones (010/011/012/015), El Shorouk compounds, budgets, and broker spam.
              </span>
            </div>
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
                    } scanned comments (${lastResult.duplicatesSkipped} duplicates skipped)${
                      lastResult.engineUsed === 'local'
                        ? ' using Free Local Shorouk Parser.'
                        : lastResult.engineUsed === 'gemini'
                          ? ' using Gemini AI.'
                          : '.'
                    }`}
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
