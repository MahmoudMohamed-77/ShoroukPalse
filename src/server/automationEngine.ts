import crypto from 'node:crypto';
import type {
  AutomationStatus,
  CommentInputItem,
  ExtractionBatch,
  FacebookGroup,
  LeadRecord,
  SourceMethod,
} from '../types/lead.ts';
import { extractCommentsFromFacebookHtml } from './facebookHtmlParser.ts';
import { extractLeadsFromInput } from './geminiExtractor.ts';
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
  author?: { name?: string };
  commentUrl?: string;
  url?: string;
  date?: string;
  timestamp?: string;
}

interface ApifyGroupPostItem {
  url?: string;
  postUrl?: string;
  text?: string;
  message?: string;
  time?: string;
  topComments?: ApifyCommentItem[];
  comments?: ApifyCommentItem[];
  commentsList?: ApifyCommentItem[];
}

const activeGroupSyncs = new Set<string>();
let schedulerTimer: ReturnType<typeof setInterval> | null = null;

export function getAutomationStatus(): AutomationStatus {
  return {
    hasGeminiKey: Boolean(process.env.GEMINI_API_KEY?.trim()),
    hasFacebookCookie: Boolean(process.env.FB_SESSION_COOKIE?.trim()),
    hasApifyToken: Boolean(process.env.APIFY_API_TOKEN?.trim()),
    hasFacebookToken: Boolean(process.env.FB_GRAPH_ACCESS_TOKEN?.trim()),
    hasWebhookSecret: Boolean(process.env.WEBHOOK_INGEST_SECRET?.trim()),
  };
}

export async function processIncomingCommentsBatch(params: {
  group: FacebookGroup;
  comments: CommentInputItem[];
  sourceMethod: SourceMethod;
}): Promise<{
  addedLeads: LeadRecord[];
  batch: ExtractionBatch | null;
  unseenCount: number;
  skippedExisting: number;
}> {
  const unseen = await filterUnseenComments(params.group.id, params.comments);
  const skippedExisting = Math.max(0, params.comments.length - unseen.length);

  if (unseen.length === 0) {
    await recordGroupSyncStatus(
      params.group.id,
      'success',
      `Checked ${params.comments.length} comments — all already processed.`,
      true
    );
    return {
      addedLeads: [],
      batch: null,
      unseenCount: 0,
      skippedExisting,
    };
  }

  const extraction = await extractLeadsFromInput({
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
  };
}

async function fetchViaApify(group: FacebookGroup, token: string): Promise<CommentInputItem[]> {
  const endpoint =
    'https://api.apify.com/v2/acts/apify~facebook-groups-scraper/run-sync-get-dataset-items?timeout=90';
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      startUrls: [{ url: group.url }],
      resultsLimit: 12,
      viewOption: 'CHRONOLOGICAL',
    }),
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
    const postContext = String(post.text || post.message || '').slice(0, 260);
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
        text,
        timestamp: String(c.date || c.timestamp || post.time || 'Recent'),
        postContext,
        postUrl,
        commentUrl: sanitizeHttpUrl(c.commentUrl || c.url || postUrl),
      });
    }
  }
  return collected;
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

async function fetchViaFacebookSessionCookie(
  group: FacebookGroup,
  cookieHeader: string
): Promise<CommentInputItem[]> {
  if (!/^[a-zA-Z0-9._-]+$/.test(group.fbGroupId)) {
    throw new Error('Invalid Facebook group ID.');
  }

  const targetUrl = `https://www.facebook.com/groups/${encodeURIComponent(group.fbGroupId)}/?sorting_setting=CHRONOLOGICAL`;
  const res = await fetch(targetUrl, {
    method: 'GET',
    redirect: 'manual',
    headers: {
      Cookie: cookieHeader,
      'User-Agent':
        'Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0',
      Accept:
        'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9,ar;q=0.8',
      'Sec-Fetch-Dest': 'document',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Site': 'none',
    },
  });

  if (res.status >= 300 && res.status < 400) {
    const loc = res.headers.get('location') || '';
    if (loc.includes('/login') || loc.includes('checkpoint')) {
      throw new Error(
        'Facebook redirected to login/checkpoint. Refresh FB_SESSION_COOKIE in Settings > Secrets or use the Free Browser Auto-Watcher.'
      );
    }
    throw new Error(`Facebook redirected the session request (HTTP ${res.status}).`);
  }

  if (!res.ok) {
    throw new Error(`Facebook returned HTTP ${res.status} for group page.`);
  }

  const html = await res.text();
  if (
    html.includes('id="login_form"') ||
    html.includes('/login/?next=') ||
    html.includes('checkpoint/')
  ) {
    throw new Error(
      'Facebook session cookie is expired or challenged. Update FB_SESSION_COOKIE in Settings > Secrets or use the Free Browser Auto-Watcher.'
    );
  }

  return extractCommentsFromFacebookHtml(html, group);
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
      const msg =
        'Fetched group page successfully, but no visible comments were found on recent posts.';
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
        ? `Scanned ${collected.length} comments — no new comments since last run.`
        : `Automatically extracted ${result.addedLeads.length} new leads from ${result.unseenCount} new comments.`;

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
    const intervalMs = Math.max(5, group.syncIntervalMinutes || 30) * 60_000;
    const lastMs = group.lastSyncedAt ? Date.parse(group.lastSyncedAt) : 0;
    return !lastMs || nowMs - lastMs >= intervalMs;
  });
}

async function runDueGroupSyncs(): Promise<void> {
  const apifyToken = process.env.APIFY_API_TOKEN?.trim();
  const fbToken = process.env.FB_GRAPH_ACCESS_TOKEN?.trim();
  const fbCookie = process.env.FB_SESSION_COOKIE?.trim();
  if (!apifyToken && !fbToken && !fbCookie) {
    return;
  }

  const dueGroups = await getDueAutoSyncGroups();
  for (const group of dueGroups) {
    await syncGroupAutomatically(group.id);
  }
}

export function startAutomationScheduler(): void {
  if (schedulerTimer) return;
  schedulerTimer = setInterval(() => {
    void runDueGroupSyncs().catch((err) => {
      console.error('Automation scheduler tick failed:', err);
    });
  }, 60_000);
}
