import crypto from 'node:crypto';
import type {
  AutomationStatus,
  CommentInputItem,
  ExtractionBatch,
  ExtractionEngine,
  FacebookGroup,
  LeadRecord,
  SourceMethod,
} from '../types/lead.ts';
import {
  extractAdLibrarySearchJson,
  extractFacebookFeedData,
  extractFacebookPageMetadata,
} from './facebookHtmlParser.ts';
import { extractLeadsFromInput } from './geminiExtractor.ts';
import { extractLeadsLocally } from './localLeadExtractor.ts';
import { sanitizeHttpUrl } from './shoroukKnowledge.ts';
import {
  appendExtractionResults,
  filterUnseenComments,
  readStore,
  recordGroupSyncStatus,
} from './store.ts';

interface GraphCommentNode {
  message?: string;
  created_time?: string;
  from?: { name?: string; id?: string };
  permalink_url?: string;
}

interface GraphPostNode {
  message?: string;
  created_time?: string;
  permalink_url?: string;
  comments?: { data?: GraphCommentNode[] };
}

interface GraphFeedResponse {
  data?: GraphPostNode[];
  error?: { message?: string };
}

interface ApifyCommentItem {
  text?: string;
  message?: string;
  commentText?: string;
  authorName?: string;
  profileName?: string;
  profileUrl?: string;
  author?: { name?: string; url?: string; profileUrl?: string };
  commentUrl?: string;
  url?: string;
  date?: string;
  timestamp?: string | number;
}

interface ApifyGroupPostItem {
  url?: string;
  postUrl?: string;
  text?: string;
  message?: string;
  time?: string;
  timestamp?: number;
  pageName?: string;
  user?: { id?: string; name?: string; profileUrl?: string };
  author?: { name?: string; url?: string };
  topComments?: ApifyCommentItem[];
  comments?: ApifyCommentItem[];
  commentsList?: ApifyCommentItem[];
}

class FacebookSessionChallengeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FacebookSessionChallengeError';
  }
}

const activeGroupSyncs = new Set<string>();
let schedulerTimer: ReturnType<typeof setInterval> | null = null;
let challengedCookieHash: string | null = null;
const lastServerCookieAttemptAt = new Map<string, number>();

function hashCookie(cookieHeader: string): string {
  return crypto.createHash('sha256').update(cookieHeader.trim()).digest('hex');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function getAutomationStatus(): AutomationStatus {
  const hasGeminiKey = Boolean(process.env.GEMINI_API_KEY?.trim());
  return {
    hasGeminiKey,
    hasLocalExtractor: true,
    defaultEngine: hasGeminiKey ? 'gemini' : 'local',
    hasFacebookCookie: Boolean(process.env.FB_SESSION_COOKIE?.trim()),
    hasApifyToken: Boolean(process.env.APIFY_API_TOKEN?.trim()),
    hasFacebookToken: Boolean(process.env.FB_GRAPH_ACCESS_TOKEN?.trim()),
    hasWebhookSecret: Boolean(process.env.WEBHOOK_INGEST_SECRET?.trim()),
  };
}

function getCairoDateKey(date: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function filterItemsForTodayIfEnabled(
  items: CommentInputItem[],
  todayOnly?: boolean
): CommentInputItem[] {
  if (!todayOnly) return items;
  const todayKey = getCairoDateKey(new Date());
  return items.filter((item) => {
    if (item.postContext === 'Facebook Ad Library (Active Ad)') return true;
    if (!item.createdAtIso) return true;
    const parsed = new Date(item.createdAtIso);
    if (Number.isNaN(parsed.getTime())) return true;
    return getCairoDateKey(parsed) === todayKey;
  });
}

export async function processIncomingCommentsBatch(params: {
  group: FacebookGroup;
  comments: CommentInputItem[];
  sourceMethod: SourceMethod;
  engine?: ExtractionEngine;
}): Promise<{
  addedLeads: LeadRecord[];
  batch: ExtractionBatch | null;
  unseenCount: number;
  skippedExisting: number;
  engineUsed?: 'local' | 'gemini';
}> {
  const datedComments = filterItemsForTodayIfEnabled(
    params.comments,
    params.group.todayOnly
  );
  if (datedComments.length === 0) {
    await recordGroupSyncStatus(
      params.group.id,
      'success',
      'Checked page/group — no posts or ads matched today.',
      true
    );
    return {
      addedLeads: [],
      batch: null,
      unseenCount: 0,
      skippedExisting: 0,
    };
  }

  const unseen = await filterUnseenComments(params.group.id, datedComments);
  const skippedExisting = Math.max(0, datedComments.length - unseen.length);

  if (unseen.length === 0) {
    await recordGroupSyncStatus(
      params.group.id,
      'success',
      `Checked ${datedComments.length} items — all already processed.`,
      true
    );
    return {
      addedLeads: [],
      batch: null,
      unseenCount: 0,
      skippedExisting,
    };
  }

  const hasGeminiKey = Boolean(process.env.GEMINI_API_KEY?.trim());
  const resolvedEngine: 'local' | 'gemini' =
    params.engine === 'local'
      ? 'local'
      : params.engine === 'gemini'
        ? 'gemini'
        : hasGeminiKey
          ? 'gemini'
          : 'local';

  const extraction =
    resolvedEngine === 'local'
      ? extractLeadsLocally({
          groupId: params.group.id,
          groupName: params.group.name,
          comments: unseen,
          sourceMethod: params.sourceMethod,
        })
      : await extractLeadsFromInput({
          groupId: params.group.id,
          groupName: params.group.name,
          comments: unseen,
          sourceMethod: params.sourceMethod,
        });

  const hotCount = extraction.leads.filter(
    (l) => !l.isBrokerOrSpam && l.temperature === 'Hot'
  ).length;
  const brokersCount = extraction.leads.filter((l) => l.isBrokerOrSpam).length;

  const batch: ExtractionBatch = {
    id: `batch_${crypto.randomUUID().slice(0, 8)}`,
    groupId: params.group.id,
    groupName: params.group.name,
    sourceMethod: params.sourceMethod,
    engineUsed: resolvedEngine,
    commentsProcessed: extraction.commentsProcessed,
    leadsFound: extraction.leads.length - brokersCount,
    hotLeadsFound: hotCount,
    brokersFiltered: brokersCount,
    createdAt: new Date().toISOString(),
  };

  const persisted = await appendExtractionResults({
    groupId: params.group.id,
    commentsProcessed: extraction.commentsProcessed,
    newLeads: extraction.leads,
    batch,
  });

  await recordGroupSyncStatus(
    params.group.id,
    'success',
    `Extracted ${persisted.addedLeads.length} new records from ${unseen.length} new comments.`,
    true
  );

  return {
    addedLeads: persisted.addedLeads,
    batch: persisted.batch,
    unseenCount: unseen.length,
    skippedExisting,
    engineUsed: resolvedEngine,
  };
}

function parseApifyIso(raw?: string | number): string | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 1_000_000_000) {
    return new Date(raw > 10_000_000_000 ? raw : raw * 1000).toISOString();
  }
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw.trim());
    if (!Number.isNaN(parsed)) {
      return new Date(parsed).toISOString();
    }
  }
  return undefined;
}

async function fetchViaApify(group: FacebookGroup, token: string): Promise<CommentInputItem[]> {
  const isGroupUrl = group.url.toLowerCase().includes('/groups/');
  const actorId = isGroupUrl
    ? 'apify~facebook-groups-scraper'
    : 'apify~facebook-posts-scraper';
  const endpoint = `https://api.apify.com/v2/acts/${actorId}/run-sync-get-dataset-items?timeout=90`;
  const payload = isGroupUrl
    ? {
        startUrls: [{ url: group.url }],
        resultsLimit: 12,
        viewOption: 'CHRONOLOGICAL',
      }
    : {
        startUrls: [{ url: group.url }],
        resultsLimit: 12,
      };

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Apify sync failed (${res.status}): ${errText.slice(0, 200)}`);
  }

  const posts = (await res.json()) as ApifyGroupPostItem[];
  if (!Array.isArray(posts)) return [];

  const collected: CommentInputItem[] = [];
  for (const post of posts) {
    const postUrl = sanitizeHttpUrl(post.url || post.postUrl || group.url);
    const postText = String(post.text || post.message || '').trim();
    const postContext = postText.slice(0, 260);
    const postIso = parseApifyIso(post.time ?? post.timestamp);

    if (postText.length >= 12) {
      collected.push({
        authorName: String(
          post.user?.name || post.author?.name || post.pageName || 'Facebook Member'
        ).trim(),
        authorProfileUrl: sanitizeHttpUrl(
          post.user?.profileUrl || post.author?.url || ''
        ),
        text: postText,
        recordKind: isGroupUrl ? 'comment' : 'page_ad',
        timestamp: String(post.time || 'Recent'),
        createdAtIso: postIso,
        postContext: isGroupUrl ? 'Group Post' : 'Facebook Page Ad',
        postUrl,
        commentUrl: postUrl,
      });
    }

    const commentNodes = [
      ...(Array.isArray(post.topComments) ? post.topComments : []),
      ...(Array.isArray(post.comments) ? post.comments : []),
      ...(Array.isArray(post.commentsList) ? post.commentsList : []),
    ];

    for (const c of commentNodes) {
      const text = String(c.text || c.message || c.commentText || '').trim();
      if (!text) continue;
      collected.push({
        authorName: String(
          c.authorName || c.profileName || c.author?.name || 'Facebook Member'
        ).trim(),
        authorProfileUrl: sanitizeHttpUrl(
          c.profileUrl || c.author?.profileUrl || c.author?.url || ''
        ),
        text,
        recordKind: 'comment',
        timestamp: String(c.date || c.timestamp || post.time || 'Recent'),
        createdAtIso: parseApifyIso(c.date ?? c.timestamp) ?? postIso,
        postContext,
        postUrl,
        commentUrl: sanitizeHttpUrl(c.commentUrl || c.url || postUrl),
      });
    }
  }
  return filterItemsForTodayIfEnabled(collected, group.todayOnly).slice(0, 80);
}

async function fetchViaFacebookGraph(
  group: FacebookGroup,
  token: string
): Promise<CommentInputItem[]> {
  if (!/^[a-zA-Z0-9._-]+$/.test(group.fbGroupId)) {
    throw new Error('Invalid Facebook group ID.');
  }

  const graphUrl = new URL(
    `https://graph.facebook.com/v21.0/${encodeURIComponent(group.fbGroupId)}/feed`
  );
  graphUrl.searchParams.set(
    'fields',
    'message,created_time,permalink_url,comments.limit(35){message,created_time,from,permalink_url}'
  );
  graphUrl.searchParams.set('limit', '15');

  const fbRes = await fetch(graphUrl.toString(), {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  const fbJson = (await fbRes.json()) as GraphFeedResponse;
  if (!fbRes.ok || fbJson.error) {
    throw new Error(
      fbJson.error?.message || `Facebook Graph API returned ${fbRes.status}`
    );
  }

  const posts = Array.isArray(fbJson.data) ? fbJson.data : [];
  const collected: CommentInputItem[] = [];

  for (const post of posts) {
    const postSnippet = (post.message || '').slice(0, 260);
    const postUrl = sanitizeHttpUrl(post.permalink_url);
    for (const comment of post.comments?.data ?? []) {
      if (comment.message && comment.message.trim().length > 0) {
        collected.push({
          authorName: comment.from?.name || 'Facebook Member',
          authorProfileUrl: comment.permalink_url || post.permalink_url || '',
          postUrl,
          commentUrl: sanitizeHttpUrl(comment.permalink_url || postUrl),
          text: comment.message.trim(),
          timestamp: comment.created_time || post.created_time || 'Recent',
          postContext: postSnippet,
        });
      }
    }
  }
  return collected;
}

async function fetchFacebookHtmlWithCookie(
  rawUrl: string,
  cookieHeader: string,
  allowRedirectFailSilently = false
): Promise<string | null> {
  const parsed = new URL(rawUrl);
  const host = parsed.hostname.toLowerCase();
  if (
    parsed.protocol !== 'https:' ||
    (host !== 'www.facebook.com' && host !== 'web.facebook.com')
  ) {
    throw new Error('Blocked non-Facebook URL in automated session fetch.');
  }
  parsed.hostname = 'www.facebook.com';

  const res = await fetch(parsed.toString(), {
    method: 'GET',
    redirect: 'manual',
    headers: {
      Cookie: cookieHeader,
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:131.0) Gecko/20100101 Firefox/131.0',
      Accept:
        'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9,ar;q=0.8',
      'Upgrade-Insecure-Requests': '1',
      'Sec-Fetch-Dest': 'document',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Site': 'same-origin',
    },
  });

  if (res.status >= 300 && res.status < 400) {
    const loc = res.headers.get('location') || '';
    if (loc.includes('/login') || loc.includes('checkpoint')) {
      challengedCookieHash = hashCookie(cookieHeader);
      throw new FacebookSessionChallengeError(
        'Facebook redirected to login/checkpoint (cloud server IP + personal cookie triggers Facebook security logouts). Server cookie auto-sync is now paused to protect your account — remove FB_SESSION_COOKIE from Secrets/Variables and use the Free Browser Auto-Watcher (runs on your own browser IP), or use a dedicated secondary account at 15–30 min intervals.'
      );
    }
    if (allowRedirectFailSilently) return null;
    throw new Error(`Facebook redirected the session request (HTTP ${res.status}).`);
  }

  if (!res.ok) {
    if (allowRedirectFailSilently) return null;
    throw new Error(`Facebook returned HTTP ${res.status} for group page.`);
  }

  const html = await res.text();
  if (
    html.includes('id="login_form"') ||
    html.includes('/login/?next=') ||
    html.includes('checkpoint/')
  ) {
    challengedCookieHash = hashCookie(cookieHeader);
    throw new FacebookSessionChallengeError(
      'Facebook session cookie was logged out or challenged. Server cookie auto-sync is paused to avoid further checkpoints — remove FB_SESSION_COOKIE and use the Free Browser Auto-Watcher (Violentmonkey), or refresh with a secondary account cookie.'
    );
  }

  return html;
}

async function fetchAdLibraryViaCookie(
  pageId: string,
  group: FacebookGroup,
  cookieHeader: string
): Promise<CommentInputItem[]> {
  if (!/^\d{5,30}$/.test(pageId)) return [];
  const adLibUrl = `https://www.facebook.com/ads/library/?active_status=active&ad_type=all&country=EG&view_all_page_id=${encodeURIComponent(pageId)}`;
  try {
    const html = await fetchFacebookHtmlWithCookie(adLibUrl, cookieHeader, true);
    if (!html) return [];

    const parsed = extractFacebookFeedData(html, group);
    const ads = parsed.items.filter(
      (i) => i.postContext === 'Facebook Ad Library (Active Ad)'
    );
    if (ads.length > 0) return ads;

    const { lsdToken } = extractFacebookPageMetadata(html);
    if (!lsdToken) return [];

    const searchUrl = `https://www.facebook.com/ads/library/async/search_ads/?active_status=active&ad_type=all&country=EG&view_all_page_id=${encodeURIComponent(pageId)}&search_type=page`;
    const body = new URLSearchParams({
      lsd: lsdToken,
      __a: '1',
    });

    const res = await fetch(searchUrl, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        Cookie: cookieHeader,
        'User-Agent':
          'Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0',
        'Content-Type': 'application/x-www-form-urlencoded',
        Origin: 'https://www.facebook.com',
        Referer: adLibUrl,
      },
      body: body.toString(),
    });
    if (!res.ok) return [];
    const payloadText = await res.text();
    return extractAdLibrarySearchJson(payloadText, group);
  } catch {
    return [];
  }
}

async function fetchViaFacebookSessionCookie(
  group: FacebookGroup,
  cookieHeader: string
): Promise<CommentInputItem[]> {
  if (
    group.fbGroupId.toLowerCase() === 'profile.php' ||
    group.url.toLowerCase().endsWith('/groups/profile.php')
  ) {
    throw new Error(
      'This Facebook URL is invalid (groups/profile.php). Delete this group and re-add the real Facebook Group URL (facebook.com/groups/...) or Page URL including ?id=...'
    );
  }

  if (!/^[a-zA-Z0-9._-]+$/.test(group.fbGroupId)) {
    throw new Error('Invalid Facebook group ID.');
  }

  const allItems: CommentInputItem[] = [];
  const seenKeys = new Set<string>();
  const discoveredPostUrls = new Set<string>();
  let sawRelayPayloads = false;
  let detectedPageId: string | null = /^\d{5,30}$/.test(group.fbGroupId)
    ? group.fbGroupId
    : null;

  const addItems = (items: CommentInputItem[]) => {
    for (const item of items) {
      const key = `${(item.authorName || '').toLowerCase()}::${item.text.slice(0, 120).toLowerCase()}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      allItems.push(item);
    }
  };

  const isGroupUrl = group.url.toLowerCase().includes('/groups/');
  const feedUrls = isGroupUrl
    ? [
        `https://www.facebook.com/groups/${encodeURIComponent(group.fbGroupId)}/?sorting_setting=CHRONOLOGICAL`,
        `https://www.facebook.com/groups/${encodeURIComponent(group.fbGroupId)}/buy_sell_discussion/?sorting_setting=CHRONOLOGICAL`,
      ]
    : Array.from(
        new Set(
          [
            sanitizeHttpUrl(group.url),
            group.url.includes('profile.php?id=')
              ? `https://www.facebook.com/profile.php?id=${encodeURIComponent(group.fbGroupId)}&sk=posts`
              : `https://www.facebook.com/${encodeURIComponent(group.fbGroupId)}/posts`,
          ].filter(Boolean)
        )
      );

  for (let i = 0; i < feedUrls.length; i++) {
    const html = await fetchFacebookHtmlWithCookie(
      feedUrls[i],
      cookieHeader,
      i > 0
    );
    if (!html) continue;
    if (
      html.includes('"Story"') ||
      html.includes('"Comment"') ||
      html.includes('"preferred_body"') ||
      html.includes('"comment_rendering_instance"')
    ) {
      sawRelayPayloads = true;
    }
    if (!isGroupUrl && !detectedPageId) {
      const meta = extractFacebookPageMetadata(html);
      if (meta.numericPageId) detectedPageId = meta.numericPageId;
    }
    const parsed = extractFacebookFeedData(html, group);
    addItems(parsed.items);
    for (const postUrl of parsed.postUrls) {
      discoveredPostUrls.add(postUrl);
    }
    if (discoveredPostUrls.size >= 15 && allItems.length >= 30) break;
  }

  // For Facebook Pages, also fetch active running ads from Facebook Ad Library
  if (!isGroupUrl && detectedPageId) {
    const adLibItems = await fetchAdLibraryViaCookie(
      detectedPageId,
      group,
      cookieHeader
    );
    if (adLibItems.length > 0) {
      sawRelayPayloads = true;
      addItems(adLibItems);
    }
  }

  // Deep-fetch a safe cap of discovered posts with human-like pacing to avoid rate limits / logouts
  const postQueue = Array.from(discoveredPostUrls).slice(0, 6);
  for (const postUrl of postQueue) {
    try {
      await sleep(950 + Math.floor(Math.random() * 650));
      const postHtml = await fetchFacebookHtmlWithCookie(
        postUrl,
        cookieHeader,
        true
      );
      if (!postHtml) continue;
      if (
        postHtml.includes('"Story"') ||
        postHtml.includes('"Comment"') ||
        postHtml.includes('"preferred_body"')
      ) {
        sawRelayPayloads = true;
      }
      const postParsed = extractFacebookFeedData(postHtml, group);
      addItems(postParsed.items);
      if (allItems.length >= 60) break;
    } catch (err) {
      if (
        err instanceof FacebookSessionChallengeError ||
        (err instanceof Error && err.message.includes('FB_SESSION_COOKIE'))
      ) {
        throw err;
      }
    }
  }

  if (allItems.length === 0 && !sawRelayPayloads) {
    throw new Error(
      'Fetched page, but Facebook did not include posts/comments in server HTML — verify the group/page URL or use Violentmonkey in Firefox.'
    );
  }

  challengedCookieHash = null;
  return filterItemsForTodayIfEnabled(allItems, group.todayOnly).slice(0, 80);
}

export async function syncGroupAutomatically(groupId: string): Promise<{
  status: 'success' | 'needs_connector' | 'error';
  message: string;
  addedLeads: LeadRecord[];
  batch: ExtractionBatch | null;
}> {
  if (activeGroupSyncs.has(groupId)) {
    return {
      status: 'error',
      message: 'A sync is already running for this group.',
      addedLeads: [],
      batch: null,
    };
  }

  activeGroupSyncs.add(groupId);
  try {
    const store = await readStore();
    const group = store.groups.find((g) => g.id === groupId);
    if (!group) {
      throw new Error('Facebook group not found.');
    }

    const apifyToken = process.env.APIFY_API_TOKEN?.trim();
    const fbToken = process.env.FB_GRAPH_ACCESS_TOKEN?.trim();
    const fbCookie = process.env.FB_SESSION_COOKIE?.trim();

    if (!apifyToken && !fbToken && !fbCookie) {
      const msg =
        'No server secret set. For 100% free automation: install the Firefox/Chrome Auto-Watcher (handles Auto-Sync schedules automatically) OR add FB_SESSION_COOKIE in Settings > Secrets.';
      await recordGroupSyncStatus(group.id, 'needs_connector', msg, false);
      return {
        status: 'needs_connector',
        message: msg,
        addedLeads: [],
        batch: null,
      };
    }

    let collected: CommentInputItem[];
    let sourceMethod: SourceMethod;

    if (fbCookie && !apifyToken && !fbToken) {
      collected = await fetchViaFacebookSessionCookie(group, fbCookie);
      sourceMethod = 'pasted_thread';
    } else if (apifyToken) {
      collected = await fetchViaApify(group, apifyToken);
      sourceMethod = 'pasted_thread';
    } else if (fbToken) {
      collected = await fetchViaFacebookGraph(group, fbToken);
      sourceMethod = 'facebook_graph_api';
    } else {
      collected = await fetchViaFacebookSessionCookie(group, fbCookie!);
      sourceMethod = 'pasted_thread';
    }

    if (collected.length === 0) {
      const msg = group.todayOnly
        ? "Fetched page successfully, but no posts, ads, or comments matched today's date."
        : 'Fetched group page successfully, but no visible comments were found on recent posts.';
      await recordGroupSyncStatus(group.id, 'success', msg, true);
      return {
        status: 'success',
        message: msg,
        addedLeads: [],
        batch: null,
      };
    }

    const result = await processIncomingCommentsBatch({
      group,
      comments: collected,
      sourceMethod,
    });

    const msg =
      result.unseenCount === 0
        ? `Scanned ${collected.length} items — no new items since last run.`
        : `Automatically extracted ${result.addedLeads.length} new records from ${result.unseenCount} new items.`;

    return {
      status: 'success',
      message: msg,
      addedLeads: result.addedLeads,
      batch: result.batch,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Automated sync failed.';
    await recordGroupSyncStatus(groupId, 'error', msg, false).catch(() => undefined);
    return {
      status: 'error',
      message: msg,
      addedLeads: [],
      batch: null,
    };
  } finally {
    activeGroupSyncs.delete(groupId);
  }
}

export async function getDueAutoSyncGroups(): Promise<FacebookGroup[]> {
  const store = await readStore();
  const nowMs = Date.now();
  return store.groups.filter((group) => {
    if (!group.autoSyncEnabled) return false;
    const intervalMs = Math.max(1, group.syncIntervalMinutes || 1) * 60_000;
    const dueThresholdMs = Math.max(45_000, intervalMs - 5_000);
    const lastMs = group.lastSyncedAt ? Date.parse(group.lastSyncedAt) : 0;
    return !lastMs || nowMs - lastMs >= dueThresholdMs;
  });
}

let isSchedulerTickRunning = false;

const SERVER_COOKIE_MIN_INTERVAL_MS = 10 * 60_000;
const APIFY_MIN_INTERVAL_MS = 15 * 60_000;
const lastApifyAttemptAt = new Map<string, number>();

async function runDueGroupSyncs(): Promise<void> {
  if (isSchedulerTickRunning) return;
  const apifyToken = process.env.APIFY_API_TOKEN?.trim();
  const fbToken = process.env.FB_GRAPH_ACCESS_TOKEN?.trim();
  const fbCookie = process.env.FB_SESSION_COOKIE?.trim();
  if (!apifyToken && !fbToken && !fbCookie) {
    return;
  }

  const usingCookieOnly = Boolean(fbCookie && !apifyToken && !fbToken);
  if (usingCookieOnly && fbCookie && challengedCookieHash === hashCookie(fbCookie)) {
    // Pause background cookie polling after a login/checkpoint so we don't keep locking the user's account
    return;
  }

  isSchedulerTickRunning = true;
  try {
    const dueGroups = await getDueAutoSyncGroups();
    if (dueGroups.length === 0) return;

    if (apifyToken) {
      const now = Date.now();
      for (const group of dueGroups) {
        const lastAttempt = lastApifyAttemptAt.get(group.id) || 0;
        const minCooldown = Math.max(
          APIFY_MIN_INTERVAL_MS,
          Math.max(1, group.syncIntervalMinutes || 15) * 60_000
        );
        if (now - lastAttempt < minCooldown) continue;
        lastApifyAttemptAt.set(group.id, Date.now());
        await syncGroupAutomatically(group.id);
      }
      return;
    }

    if (usingCookieOnly) {
      const now = Date.now();
      for (const group of dueGroups) {
        if (fbCookie && challengedCookieHash === hashCookie(fbCookie)) break;
        const lastAttempt = lastServerCookieAttemptAt.get(group.id) || 0;
        const minCooldown = Math.max(
          SERVER_COOKIE_MIN_INTERVAL_MS,
          Math.max(1, group.syncIntervalMinutes || 1) * 60_000
        );
        if (now - lastAttempt < minCooldown) continue;
        lastServerCookieAttemptAt.set(group.id, Date.now());
        await syncGroupAutomatically(group.id);
        await sleep(1_800);
      }
      return;
    }

    const batchSize = 3;
    for (let i = 0; i < dueGroups.length; i += batchSize) {
      await Promise.allSettled(
        dueGroups.slice(i, i + batchSize).map((group) => syncGroupAutomatically(group.id))
      );
    }
  } finally {
    isSchedulerTickRunning = false;
  }
}

export function startAutomationScheduler(): void {
  if (schedulerTimer) return;
  setTimeout(() => {
    void runDueGroupSyncs().catch((err) => {
      console.error('Initial automation scheduler tick failed:', err);
    });
  }, 5_000);
  schedulerTimer = setInterval(() => {
    void runDueGroupSyncs().catch((err) => {
      console.error('Automation scheduler tick failed:', err);
    });
  }, 30_000);
}
