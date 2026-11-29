import type { CommentInputItem, FacebookGroup } from '../types/lead.ts';
import { cleanFacebookPostOrCommentUrl } from '../lib/messenger.ts';
import { sanitizeHttpUrl } from './shoroukKnowledge.ts';

interface WalkContext {
  postContext: string;
  postUrl: string;
  isPageTarget: boolean;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function extractTextField(obj: Record<string, unknown> | null): string {
  if (!obj) return '';
  if (typeof obj.text === 'string' && obj.text.trim()) {
    return obj.text.trim();
  }
  const preferredBody = asRecord(obj.preferred_body);
  if (preferredBody && typeof preferredBody.text === 'string' && preferredBody.text.trim()) {
    return preferredBody.text.trim();
  }
  const body = asRecord(obj.body);
  if (body && typeof body.text === 'string' && body.text.trim()) {
    return body.text.trim();
  }
  const message = asRecord(obj.message);
  if (message && typeof message.text === 'string' && message.text.trim()) {
    return message.text.trim();
  }
  return '';
}

function extractDeepStoryText(obj: Record<string, unknown> | null): string {
  if (!obj) return '';
  const direct = extractTextField(obj);
  if (direct) return direct;

  const cometSections = asRecord(obj.comet_sections);
  if (cometSections) {
    const content = asRecord(cometSections.content);
    const contentStory = asRecord(content?.story);
    const fromContent = extractDeepStoryText(contentStory);
    if (fromContent) return fromContent;

    const msgSection = asRecord(cometSections.message);
    const msgStory = asRecord(msgSection?.story);
    const fromMsgSection = extractTextField(msgStory);
    if (fromMsgSection) return fromMsgSection;
  }

  const attached = asRecord(obj.attached_story);
  const fromAttached = extractTextField(attached);
  if (fromAttached) return fromAttached;

  const attachments = Array.isArray(obj.attachments) ? obj.attachments : [];
  for (const att of attachments) {
    const attRec = asRecord(att);
    const styles = asRecord(attRec?.styles);
    const attachment = asRecord(styles?.attachment) ?? attRec;
    const titleWithEntities = asRecord(attachment?.title_with_entities);
    const desc = asRecord(attachment?.description);
    const parts = [
      typeof titleWithEntities?.text === 'string' ? titleWithEntities.text.trim() : '',
      typeof desc?.text === 'string' ? desc.text.trim() : '',
    ].filter(Boolean);
    if (parts.length > 0) return parts.join(' — ');
  }

  return '';
}

function extractFbTimestampMs(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 1_000_000_000) {
    return raw > 10_000_000_000 ? raw : raw * 1000;
  }
  if (typeof raw === 'string' && /^\d{10,13}$/.test(raw.trim())) {
    const num = Number(raw.trim());
    return num > 10_000_000_000 ? num : num * 1000;
  }
  return null;
}

function extractStoryTimestampRaw(obj: Record<string, unknown>): unknown {
  if (obj.creation_time ?? obj.created_time ?? obj.publish_time) {
    return obj.creation_time ?? obj.created_time ?? obj.publish_time;
  }
  const cometSections = asRecord(obj.comet_sections);
  const tsStory = asRecord(asRecord(cometSections?.timestamp)?.story);
  if (tsStory?.creation_time) return tsStory.creation_time;
  const contextLayout = asRecord(asRecord(cometSections?.context_layout)?.story);
  const metadata = Array.isArray(asRecord(contextLayout?.comet_sections)?.metadata)
    ? (asRecord(contextLayout?.comet_sections)?.metadata as unknown[])
    : [];
  for (const m of metadata) {
    const mStory = asRecord(asRecord(m)?.story);
    if (mStory?.creation_time) return mStory.creation_time;
  }
  return undefined;
}

function formatFbTimestamp(raw: unknown): { label: string; iso?: string } {
  const ms = extractFbTimestampMs(raw);
  if (ms !== null) {
    const date = new Date(ms);
    return {
      iso: date.toISOString(),
      label: date.toLocaleString('en-US', {
        timeZone: 'Africa/Cairo',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      }),
    };
  }
  if (typeof raw === 'string' && raw.trim()) {
    return { label: raw.trim() };
  }
  return { label: 'Recent' };
}

function isPostPermalink(url: string): boolean {
  return (
    url.includes('/posts/') ||
    url.includes('/permalink/') ||
    url.includes('/permalink.php') ||
    url.includes('/story.php') ||
    url.includes('/videos/') ||
    url.includes('/reel/') ||
    url.includes('/commerce/listing/') ||
    url.includes('/ads/') ||
    url.includes('story_fbid=') ||
    url.includes('multi_permalinks=') ||
    url.includes('fbid=')
  );
}

function cleanFbUrl(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  return cleanFacebookPostOrCommentUrl(raw) || '';
}

function cleanAuthorName(raw: unknown): string {
  if (typeof raw !== 'string') return 'Facebook Member';
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (
    !cleaned ||
    /^(online status indicator|active|active now|نشط الآن)$/i.test(cleaned)
  ) {
    return 'Facebook Member';
  }
  return cleaned;
}

function cleanAuthorProfileUrl(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  const sanitized = sanitizeHttpUrl(raw);
  if (!sanitized) return '';
  try {
    const parsed = new URL(sanitized);
    const pathLower = parsed.pathname.toLowerCase();
    if (
      pathLower.startsWith('/stories/') ||
      pathLower === '/stories' ||
      /\/(posts|permalink|reel|watch|photo|events|marketplace|hashtag)\b/i.test(pathLower) ||
      /^\/groups\/[^/]+\/?$/i.test(pathLower)
    ) {
      return '';
    }
    if (pathLower === '/profile.php' && !parsed.searchParams.get('id')) {
      return '';
    }
    return sanitized;
  } catch {
    return '';
  }
}

function stripHtmlTags(raw: string): string {
  return raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function extractAdLibraryNode(
  obj: Record<string, unknown>,
  ctx: WalkContext,
  collected: CommentInputItem[],
  seenKeys: Set<string>
): boolean {
  const archiveIdRaw = obj.ad_archive_id ?? obj.adArchiveID;
  const archiveId =
    typeof archiveIdRaw === 'string' || typeof archiveIdRaw === 'number'
      ? String(archiveIdRaw).trim()
      : '';
  const snapshot = asRecord(obj.snapshot);
  if (!archiveId || !snapshot) return false;

  const bodyRec = asRecord(snapshot.body);
  const bodyMarkup = asRecord(bodyRec?.markup);
  const bodyText =
    (typeof bodyRec?.text === 'string' ? bodyRec.text.trim() : '') ||
    (typeof bodyMarkup?.__html === 'string' ? stripHtmlTags(bodyMarkup.__html) : '');

  const cards = Array.isArray(snapshot.cards) ? snapshot.cards : [];
  const cardParts: string[] = [];
  for (const c of cards.slice(0, 3)) {
    const card = asRecord(c);
    if (!card) continue;
    const t = [
      typeof card.title === 'string' ? card.title.trim() : '',
      typeof card.body === 'string' ? card.body.trim() : '',
      typeof card.link_description === 'string' ? card.link_description.trim() : '',
    ]
      .filter(Boolean)
      .join(' — ');
    if (t) cardParts.push(t);
  }

  const title = typeof snapshot.title === 'string' ? snapshot.title.trim() : '';
  const linkDesc =
    typeof snapshot.link_description === 'string'
      ? snapshot.link_description.trim()
      : '';

  const combinedText = Array.from(
    new Set([bodyText, title, linkDesc, ...cardParts].filter((s) => s.length >= 6))
  )
    .join('\n')
    .trim();

  if (combinedText.length < 10) return true;

  const pageName = cleanAuthorName(
    (typeof obj.page_name === 'string' ? obj.page_name : '') ||
      (typeof obj.pageName === 'string' ? obj.pageName : '') ||
      (typeof snapshot.page_name === 'string' ? snapshot.page_name : '') ||
      'Page Ad'
  );
  const pageIdRaw = obj.page_id ?? obj.pageID;
  const pageProfileUrl =
    typeof pageIdRaw === 'string' || typeof pageIdRaw === 'number'
      ? `https://www.facebook.com/profile.php?id=${String(pageIdRaw).trim()}`
      : cleanAuthorProfileUrl(
          typeof snapshot.page_profile_uri === 'string' ? snapshot.page_profile_uri : ''
        );

  const adUrl = `https://www.facebook.com/ads/library/?id=${encodeURIComponent(archiveId)}`;
  const startRaw = obj.start_date ?? obj.startDate ?? obj.creation_time;
  const ts = formatFbTimestamp(startRaw);
  const dedupeKey = `ad::${archiveId}::${combinedText.slice(0, 80).toLowerCase()}`;
  if (seenKeys.has(dedupeKey)) return true;
  seenKeys.add(dedupeKey);

  collected.push({
    authorName: pageName,
    authorProfileUrl: pageProfileUrl,
    text: combinedText,
    timestamp: ts.label !== 'Recent' ? `Active Ad · ${ts.label}` : 'Active Ad Today',
    createdAtIso: ts.iso,
    recordKind: 'page_ad',
    postContext: 'Facebook Ad Library (Active Ad)',
    postUrl: adUrl || ctx.postUrl,
    commentUrl: adUrl || ctx.postUrl,
  });

  return true;
}

function walkRelayJson(
  node: unknown,
  ctx: WalkContext,
  collected: CommentInputItem[],
  seenKeys: Set<string>,
  discoveredPostUrls: Set<string>,
  depth = 0
): void {
  if (depth > 35 || node === null || node === undefined) return;

  if (Array.isArray(node)) {
    for (const item of node) {
      walkRelayJson(item, ctx, collected, seenKeys, discoveredPostUrls, depth + 1);
    }
    return;
  }

  const obj = asRecord(node);
  if (!obj) return;

  if (extractAdLibraryNode(obj, ctx, collected, seenKeys)) {
    // Continue walking children only if needed; skip duplicate snapshot sub-trees
    return;
  }

  const typename = typeof obj.__typename === 'string' ? obj.__typename : '';
  const isExplicitCommentNode = typename === 'Comment';

  let nextCtx = ctx;

  // Detect enclosing post/story metadata so nested comments inherit postContext & postUrl
  const candidatePostUrl = !isExplicitCommentNode
    ? cleanFbUrl(
        typeof obj.wwwURL === 'string' && !obj.wwwURL.includes('comment_id=')
          ? obj.wwwURL
          : typeof obj.permalink_url === 'string' &&
              !obj.permalink_url.includes('comment_id=')
            ? obj.permalink_url
            : typeof obj.url === 'string' &&
                isPostPermalink(obj.url) &&
                !obj.url.includes('comment_id=')
              ? obj.url
              : undefined
      )
    : '';

  const storyObj = asRecord(obj.story);
  const storyUrl = storyObj
    ? cleanFbUrl(
        typeof storyObj.wwwURL === 'string' &&
          !storyObj.wwwURL.includes('comment_id=')
          ? storyObj.wwwURL
          : typeof storyObj.url === 'string' &&
              isPostPermalink(storyObj.url) &&
              !storyObj.url.includes('comment_id=')
            ? storyObj.url
            : undefined
      )
    : '';

  const resolvedStoryUrl = storyUrl || candidatePostUrl;
  if (resolvedStoryUrl && isPostPermalink(resolvedStoryUrl)) {
    discoveredPostUrls.add(resolvedStoryUrl);
  }

  const storyText =
    extractDeepStoryText(storyObj) ||
    (typename === 'Story' ? extractDeepStoryText(obj) : '');

  if (resolvedStoryUrl || storyText) {
    nextCtx = {
      ...ctx,
      postUrl: resolvedStoryUrl || ctx.postUrl,
      postContext: storyText ? storyText.slice(0, 260) : ctx.postContext,
    };
  }

  // Capture Story post itself as an extractable Page Ad (for Pages) or Group Post
  const isSponsoredStory = Boolean(
    obj.sponsored_data ||
      obj.is_sponsored === true ||
      asRecord(obj.story)?.sponsored_data
  );
  if (typename === 'Story' && storyText.length >= 12 && !isSponsoredStory) {
    const actors = Array.isArray(obj.actors) ? obj.actors : [];
    const firstActor = asRecord(actors[0]);
    const storyAuthor = cleanAuthorName(
      firstActor && typeof firstActor.name === 'string' ? firstActor.name : ''
    );
    const storyActorIdFallback =
      firstActor &&
      (typeof firstActor.id === 'string' || typeof firstActor.id === 'number')
        ? `https://www.facebook.com/${String(firstActor.id).trim()}`
        : undefined;
    const storyActorUrl = cleanAuthorProfileUrl(
      firstActor && typeof firstActor.url === 'string'
        ? firstActor.url
        : storyActorIdFallback
    );
    const ts = formatFbTimestamp(extractStoryTimestampRaw(obj));
    const storyDedupe = `${storyAuthor.toLowerCase()}::${storyText.slice(0, 120).toLowerCase()}`;
    if (!seenKeys.has(storyDedupe)) {
      seenKeys.add(storyDedupe);
      collected.push({
        authorName: storyAuthor,
        authorProfileUrl: storyActorUrl,
        text: storyText,
        timestamp: ts.label,
        createdAtIso: ts.iso,
        recordKind: ctx.isPageTarget ? 'page_ad' : 'comment',
        postContext: ctx.isPageTarget ? 'Facebook Page Ad' : 'Group Post',
        postUrl: nextCtx.postUrl,
        commentUrl: nextCtx.postUrl,
      });
    }
  }

  // Detect Facebook Relay Comment node
  const authorObj = asRecord(obj.author);
  const authorName =
    authorObj && typeof authorObj.name === 'string' ? authorObj.name.trim() : '';

  const bodyObj = asRecord(obj.body);
  const preferredBody = asRecord(obj.preferred_body);
  const commentText =
    (preferredBody && typeof preferredBody.text === 'string'
      ? preferredBody.text.trim()
      : '') ||
    (bodyObj && typeof bodyObj.text === 'string' ? bodyObj.text.trim() : '');

  const looksLikeComment =
    typename === 'Comment' ||
    (Boolean(authorName) &&
      Boolean(commentText) &&
      (Boolean(obj.comment_rendering_instance) ||
        typeof obj.legacy_fbid === 'string' ||
        typeof obj.created_time === 'number' ||
        Boolean(asRecord(obj.feedback))));

  if (looksLikeComment && commentText.length >= 2) {
    const cleanAuthor = cleanAuthorName(authorName);
    const dedupeKey = `${cleanAuthor.toLowerCase()}::${commentText.toLowerCase()}`;
    if (!seenKeys.has(dedupeKey)) {
      seenKeys.add(dedupeKey);

      const feedbackObj = asRecord(obj.feedback);
      const commentUrl = cleanFbUrl(
        typeof obj.url === 'string'
          ? obj.url
          : typeof obj.permalink_url === 'string'
            ? obj.permalink_url
            : feedbackObj && typeof feedbackObj.url === 'string'
              ? feedbackObj.url
              : nextCtx.postUrl
      );

      const authorIdFallback =
        authorObj &&
        (typeof authorObj.id === 'string' || typeof authorObj.id === 'number')
          ? `https://www.facebook.com/${String(authorObj.id).trim()}`
          : undefined;
      const authorProfileUrl = cleanAuthorProfileUrl(
        authorObj && typeof authorObj.url === 'string'
          ? authorObj.url
          : authorIdFallback
      );
      const ts = formatFbTimestamp(obj.created_time);

      collected.push({
        authorName: cleanAuthor,
        authorProfileUrl,
        text: commentText,
        timestamp: ts.label,
        createdAtIso: ts.iso,
        recordKind: 'comment',
        postContext: nextCtx.postContext,
        postUrl: nextCtx.postUrl,
        commentUrl: commentUrl || nextCtx.postUrl,
      });
    }
  }

  for (const val of Object.values(obj)) {
    if (typeof val === 'object' && val !== null) {
      walkRelayJson(val, nextCtx, collected, seenKeys, discoveredPostUrls, depth + 1);
    }
  }
}

export function extractFacebookPageMetadata(html: string): {
  numericPageId: string | null;
  lsdToken: string | null;
  fbDtsg: string | null;
} {
  const pageIdMatch =
    html.match(/"pageID"\s*:\s*"(\d{5,30})"/) ||
    html.match(/"owning_profile"\s*:\s*\{[^}]*"id"\s*:\s*"(\d{5,30})"/) ||
    html.match(/fb:\/\/page\/\?id=(\d{5,30})/i) ||
    html.match(/"associated_page_id"\s*:\s*"(\d{5,30})"/);

  const lsdMatch =
    html.match(/\["LSD"\s*,\s*\[\]\s*,\s*\{"token"\s*:\s*"([^"]+)"/) ||
    html.match(/"lsd"\s*:\s*"([^"]+)"/);

  const dtsgMatch =
    html.match(/\["DTSGInitialData"\s*,\s*\[\]\s*,\s*\{"token"\s*:\s*"([^"]+)"/) ||
    html.match(/"fb_dtsg"\s*:\s*"([^"]+)"/);

  return {
    numericPageId: pageIdMatch ? pageIdMatch[1] : null,
    lsdToken: lsdMatch ? lsdMatch[1] : null,
    fbDtsg: dtsgMatch ? dtsgMatch[1] : null,
  };
}

export function extractAdLibrarySearchJson(
  payloadText: string,
  group: FacebookGroup
): CommentInputItem[] {
  const cleaned = payloadText.replace(/^for\s*\(\s*;\s*;\s*\);\s*/, '').trim();
  if (!cleaned) return [];
  const collected: CommentInputItem[] = [];
  const seenKeys = new Set<string>();
  const discoveredPostUrls = new Set<string>();
  try {
    const parsed = JSON.parse(cleaned) as unknown;
    walkRelayJson(
      parsed,
      {
        postContext: 'Facebook Ad Library (Active Ad)',
        postUrl: sanitizeHttpUrl(group.url),
        isPageTarget: true,
      },
      collected,
      seenKeys,
      discoveredPostUrls
    );
  } catch {
    // Ignore invalid JSON payload
  }
  return collected;
}

export function extractFacebookFeedData(
  html: string,
  group: FacebookGroup
): {
  items: CommentInputItem[];
  postUrls: string[];
} {
  const isPageTarget = !group.url.toLowerCase().includes('/groups/');
  const collected: CommentInputItem[] = [];
  const seenKeys = new Set<string>();
  const discoveredPostUrls = new Set<string>();
  const baseCtx: WalkContext = {
    postContext: isPageTarget ? 'Facebook Page Ad' : '',
    postUrl: sanitizeHttpUrl(group.url),
    isPageTarget,
  };

  // Parse all Relay JSON payloads embedded inside <script type="application/json" ...>
  const scriptRegex =
    /<script[^>]*type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = scriptRegex.exec(html)) !== null) {
    const rawJson = match[1]?.trim();
    if (!rawJson || rawJson.length < 20) continue;
    if (
      !rawJson.includes('"Comment"') &&
      !rawJson.includes('"preferred_body"') &&
      !rawJson.includes('"comment_rendering_instance"') &&
      !rawJson.includes('"Story"') &&
      !rawJson.includes('"ad_archive_id"') &&
      !rawJson.includes('"adArchiveID"')
    ) {
      continue;
    }
    try {
      const parsed = JSON.parse(rawJson) as unknown;
      walkRelayJson(parsed, baseCtx, collected, seenKeys, discoveredPostUrls);
    } catch {
      // Ignore malformed JSON chunks
    }
  }

  // Fallback scan for post/permalink URLs in HTML & inline JSON links (groups, pages, permalinks, photos, reels, videos)
  const escapedGroupId = group.fbGroupId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const slash = '(?:\\\\/|/)';
  const linkPatterns = [
    new RegExp(
      `https?:${slash}${slash}[^"'<>\\s\\\\]*facebook\\.com${slash}groups${slash}${escapedGroupId}${slash}(?:posts|permalink)${slash}[^"'<>\\s\\\\]+`,
      'gi'
    ),
    new RegExp(
      `https?:${slash}${slash}[^"'<>\\s\\\\]*facebook\\.com${slash}(?:permalink|story)\\.php\\?story_fbid=[^"'<>\\s\\\\]+`,
      'gi'
    ),
    new RegExp(
      `https?:${slash}${slash}[^"'<>\\s\\\\]*facebook\\.com${slash}[a-zA-Z0-9._-]+${slash}(?:posts|videos|reel)${slash}[^"'<>\\s\\\\]+`,
      'gi'
    ),
    new RegExp(
      `https?:${slash}${slash}[^"'<>\\s\\\\]*facebook\\.com${slash}photo${slash}?\\?fbid=[^"'<>\\s\\\\]+`,
      'gi'
    ),
  ];

  for (const regex of linkPatterns) {
    const rawLinkMatches = html.match(regex) || [];
    for (const raw of rawLinkMatches.slice(0, 35)) {
      const unescaped = raw.replace(/\\\//g, '/').replace(/&amp;/g, '&');
      const cleaned = cleanFbUrl(unescaped);
      if (cleaned && !cleaned.includes('comment_id=') && isPostPermalink(cleaned)) {
        discoveredPostUrls.add(cleaned);
      }
    }
  }

  return {
    items: collected.slice(0, 100),
    postUrls: Array.from(discoveredPostUrls).slice(0, 25),
  };
}

export function extractCommentsFromFacebookHtml(
  html: string,
  group: FacebookGroup
): CommentInputItem[] {
  return extractFacebookFeedData(html, group).items;
}
