import type { CommentInputItem, FacebookGroup } from '../types/lead.ts';
import { sanitizeHttpUrl } from './shoroukKnowledge.ts';

interface WalkContext {
  postContext: string;
  postUrl: string;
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

function formatFbTimestamp(raw: unknown): string {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 1_000_000_000) {
    const ms = raw > 10_000_000_000 ? raw : raw * 1000;
    return new Date(ms).toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }
  if (typeof raw === 'string' && raw.trim()) {
    return raw.trim();
  }
  return 'Recent';
}

function isPostPermalink(url: string): boolean {
  return (
    url.includes('/posts/') ||
    url.includes('/permalink/') ||
    url.includes('story_fbid') ||
    url.includes('multi_permalinks=')
  );
}

function walkRelayJson(
  node: unknown,
  ctx: WalkContext,
  collected: CommentInputItem[],
  seenKeys: Set<string>,
  depth = 0
): void {
  if (depth > 35 || node === null || node === undefined) return;

  if (Array.isArray(node)) {
    for (const item of node) {
      walkRelayJson(item, ctx, collected, seenKeys, depth + 1);
    }
    return;
  }

  const obj = asRecord(node);
  if (!obj) return;

  const typename = typeof obj.__typename === 'string' ? obj.__typename : '';
  const isExplicitCommentNode = typename === 'Comment';

  let nextCtx = ctx;

  // Detect enclosing post/story metadata so nested comments inherit postContext & postUrl
  const candidatePostUrl = !isExplicitCommentNode
    ? sanitizeHttpUrl(
        typeof obj.wwwURL === 'string'
          ? obj.wwwURL
          : typeof obj.permalink_url === 'string'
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
    ? sanitizeHttpUrl(
        typeof storyObj.wwwURL === 'string'
          ? storyObj.wwwURL
          : typeof storyObj.url === 'string' && isPostPermalink(storyObj.url)
            ? storyObj.url
            : undefined
      )
    : '';

  const storyText =
    extractTextField(storyObj) ||
    (typename === 'Story' ? extractTextField(obj) : '');

  if (candidatePostUrl || storyUrl || storyText) {
    nextCtx = {
      postUrl: storyUrl || candidatePostUrl || ctx.postUrl,
      postContext: storyText ? storyText.slice(0, 260) : ctx.postContext,
    };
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
    const cleanAuthor = authorName || 'Facebook Member';
    const dedupeKey = `${cleanAuthor.toLowerCase()}::${commentText.toLowerCase()}`;
    if (!seenKeys.has(dedupeKey)) {
      seenKeys.add(dedupeKey);

      const feedbackObj = asRecord(obj.feedback);
      const commentUrl = sanitizeHttpUrl(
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
      const authorProfileUrl = sanitizeHttpUrl(
        authorObj && typeof authorObj.url === 'string'
          ? authorObj.url
          : authorIdFallback
      );

      collected.push({
        authorName: cleanAuthor,
        authorProfileUrl,
        text: commentText,
        timestamp: formatFbTimestamp(obj.created_time),
        postContext: nextCtx.postContext,
        postUrl: nextCtx.postUrl,
        commentUrl: commentUrl || nextCtx.postUrl,
      });
    }
  }

  for (const val of Object.values(obj)) {
    if (typeof val === 'object' && val !== null) {
      walkRelayJson(val, nextCtx, collected, seenKeys, depth + 1);
    }
  }
}

export function extractCommentsFromFacebookHtml(
  html: string,
  group: FacebookGroup
): CommentInputItem[] {
  const collected: CommentInputItem[] = [];
  const seenKeys = new Set<string>();
  const baseCtx: WalkContext = {
    postContext: '',
    postUrl: sanitizeHttpUrl(group.url),
  };

  // Parse all Relay JSON payloads embedded inside <script type="application/json" ...>
  const scriptRegex =
    /<script[^>]*type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = scriptRegex.exec(html)) !== null) {
    const rawJson = match[1]?.trim();
    if (!rawJson || rawJson.length < 20) continue;
    // Quick pre-filter so tiny config scripts aren't parsed unnecessarily
    if (
      !rawJson.includes('"Comment"') &&
      !rawJson.includes('"preferred_body"') &&
      !rawJson.includes('"comment_rendering_instance"') &&
      !rawJson.includes('"Story"')
    ) {
      continue;
    }
    try {
      const parsed = JSON.parse(rawJson) as unknown;
      walkRelayJson(parsed, baseCtx, collected, seenKeys);
    } catch {
      // Ignore malformed JSON chunks
    }
  }

  return collected.slice(0, 60);
}
