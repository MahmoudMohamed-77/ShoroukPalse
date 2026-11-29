import type { LeadRecord } from '../types/lead';

const RESERVED_FACEBOOK_PATHS = new Set([
  'groups',
  'permalink.php',
  'story.php',
  'reel',
  'reels',
  'watch',
  'photo',
  'photo.php',
  'events',
  'marketplace',
  'share',
  'search',
  'login',
  'help',
  'pages',
  'ads',
  'gaming',
  'friends',
  'messages',
  'notifications',
  'hashtag',
]);

export function extractMessengerHandle(
  rawProfileOrMessengerUrl?: string
): string | null {
  const trimmed = (rawProfileOrMessengerUrl ?? '').trim();
  if (!trimmed) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    if (/^[a-zA-Z0-9._-]{3,80}$/.test(trimmed) && !trimmed.includes('..')) {
      return trimmed;
    }
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  const host = parsed.hostname.toLowerCase();

  // Direct m.me links
  if (host === 'm.me' || host === 'www.m.me') {
    const slug = parsed.pathname.replace(/^\/+|\/+$/g, '').split('/')[0];
    return slug || null;
  }

  // Direct messenger.com/t/<id>
  if (host === 'messenger.com' || host === 'www.messenger.com') {
    const m = parsed.pathname.match(/^\/t\/([^/?#]+)/i);
    return m?.[1] || null;
  }

  if (!host.endsWith('facebook.com') && host !== 'fb.com') {
    return null;
  }

  // 0. /messages/t/<id> or /messages/e2ee/t/<id>
  const messagesMatch = parsed.pathname.match(
    /^\/messages\/(?:e2ee\/)?t\/([^/?#]+)/i
  );
  if (messagesMatch?.[1]) {
    return messagesMatch[1];
  }

  // 1. /profile.php?id=1000123456789
  if (parsed.pathname === '/profile.php') {
    const id = parsed.searchParams.get('id')?.trim();
    if (id && /^\d{5,30}$/.test(id)) {
      return id;
    }
    return null;
  }

  // 2. /groups/<groupId>/user/<userId>/
  const groupUserMatch = parsed.pathname.match(
    /^\/groups\/[^/]+\/user\/(\d{5,30})\/?/i
  );
  if (groupUserMatch?.[1]) {
    return groupUserMatch[1];
  }

  // 3. /people/<name>/<userId>
  const peopleMatch = parsed.pathname.match(
    /^\/people\/[^/]+\/(\d{5,30})\/?/i
  );
  if (peopleMatch?.[1]) {
    return peopleMatch[1];
  }

  // 4. /<username>
  const segments = parsed.pathname.split('/').filter(Boolean);
  if (segments.length === 1) {
    const handle = segments[0];
    if (
      handle &&
      !RESERVED_FACEBOOK_PATHS.has(handle.toLowerCase()) &&
      /^[a-zA-Z0-9._-]{3,80}$/.test(handle)
    ) {
      return handle;
    }
  }

  return null;
}

export function buildMessengerUrl(
  rawProfileOrMessengerUrl?: string
): string | null {
  const handle = extractMessengerHandle(rawProfileOrMessengerUrl);
  return handle ? `https://m.me/${encodeURIComponent(handle)}` : null;
}

export function buildPreparedMessengerUrl(
  rawProfileOrMessengerUrl?: string,
  preparedMessage?: string
): string | null {
  const handle = extractMessengerHandle(rawProfileOrMessengerUrl);
  if (!handle) return null;

  const trimmedMsg = (preparedMessage ?? '').trim();
  const baseUrl = `https://www.facebook.com/messages/t/${encodeURIComponent(handle)}`;
  if (!trimmedMsg) {
    return baseUrl;
  }
  return `${baseUrl}?sp_msg=${encodeURIComponent(trimmedMsg)}`;
}

export function buildFacebookPeopleSearchUrl(
  authorName?: string
): string | null {
  const clean = (authorName ?? '').trim();
  if (
    !clean ||
    clean.toLowerCase() === 'facebook member' ||
    /^online status indicator/i.test(clean)
  ) {
    return null;
  }
  return `https://www.facebook.com/search/people/?q=${encodeURIComponent(clean)}`;
}

function cleanDisplayAuthor(authorName?: string): string {
  const clean = (authorName ?? '').trim();
  if (
    !clean ||
    clean.toLowerCase() === 'facebook member' ||
    /^online status indicator/i.test(clean)
  ) {
    return '';
  }
  return ` ${clean}`;
}

export type OutreachTemplateInput = Pick<
  LeadRecord,
  | 'authorName'
  | 'groupName'
  | 'district'
  | 'propertyType'
  | 'budgetText'
  | 'suggestedReply'
> & {
  intent?: LeadRecord['intent'];
  areaSqm?: string;
  paymentPreference?: LeadRecord['paymentPreference'];
};

export function buildWhatsAppTemplate(lead: OutreachTemplateInput): string {
  const namePart = cleanDisplayAuthor(lead.authorName);
  const districtPart =
    lead.district && !lead.district.includes('General')
      ? ` في ${lead.district}`
      : ' في مدينة الشروق';
  const propertyPart =
    lead.propertyType && lead.propertyType !== 'Unspecified'
      ? ` (${lead.propertyType})`
      : '';
  const areaPart =
    lead.areaSqm && lead.areaSqm !== 'Not stated' ? ` بمساحة ${lead.areaSqm}` : '';
  const budgetPart =
    lead.budgetText && lead.budgetText !== 'Not stated'
      ? ` بميزانية ${lead.budgetText}`
      : '';

  const isRenter = lead.intent === 'Renter';
  const isSeller = lead.intent === 'Seller / Owner';

  const intro = isRenter
    ? `أهلاً بحضرتك${namePart}، بخصوص طلب الإيجار على جروب "${lead.groupName}" لوحدة${propertyPart}${areaPart}${districtPart}${budgetPart}.`
    : isSeller
      ? `أهلاً بحضرتك${namePart}، بخصوص الوحدة المعروضة على جروب "${lead.groupName}"${propertyPart}${areaPart}${districtPart}${budgetPart}.`
      : `أهلاً بحضرتك${namePart}، بخصوص استفسار حضرتك على جروب "${lead.groupName}" عن وحدة${propertyPart}${areaPart}${districtPart}${budgetPart}.`;

  const defaultFollowUp = isRenter
    ? 'متاح لدينا شقق ووحدات إيجار جديدة ومفروشة جاهزة للمعاينة فوراً في مدينة الشروق. تحب نبعت لحضرتك الصور والتفاصيل وموعد المعاينة؟'
    : isSeller
      ? 'عندنا عملاء جادين جاهزين للمعاينة في مدينة الشروق. ممكن تأكيد السعر النهائي ومواعيد المعاينة المناسبة لحضرتك؟'
      : 'متاح لدينا خيارات مناسبة حالياً، هل يناسب حضرتك إرسال التفاصيل والصور وتحديد موعد للمعاينة؟';

  const followUp = lead.suggestedReply?.trim() || defaultFollowUp;

  return `${intro}\n\n${followUp}`;
}

export function buildMessengerTemplate(lead: OutreachTemplateInput): string {
  const namePart = cleanDisplayAuthor(lead.authorName);
  const districtPart =
    lead.district && !lead.district.includes('General')
      ? ` في ${lead.district}`
      : ' في مدينة الشروق';
  const propertyPart =
    lead.propertyType && lead.propertyType !== 'Unspecified'
      ? ` (${lead.propertyType})`
      : '';
  const budgetPart =
    lead.budgetText && lead.budgetText !== 'Not stated'
      ? ` بميزانية ${lead.budgetText}`
      : '';

  const isRenter = lead.intent === 'Renter';
  const intro = isRenter
    ? `أهلاً بحضرتك${namePart}، بخصوص طلب الإيجار على جروب "${lead.groupName}" لوحدة${propertyPart}${districtPart}${budgetPart}.`
    : `أهلاً بحضرتك${namePart}، بخصوص استفسار حضرتك على جروب "${lead.groupName}" عن وحدة${propertyPart}${districtPart}${budgetPart}.`;
  const contractPrep = isRenter
    ? 'ممكن تبعتلنا رقم الواتساب أو أنسب وقت للتواصل لإرسال صور الوحدات المتاحة وتحديد موعد المعاينة؟'
    : 'ممكن تبعتلنا رقم الواتساب أو أنسب وقت للتواصل لتجهيز التفاصيل الكاملة والمعاينة وخطوات التعاقد؟';

  return `${intro}\n\n${lead.suggestedReply?.trim() || ''}\n${contractPrep}`.trim();
}

export function formatWhatsAppPhone(rawPhone: string): string {
  const digits = rawPhone.replace(/\D/g, '');
  if (digits.startsWith('20') && digits.length === 12) return digits;
  if (digits.startsWith('0') && digits.length === 11) return `2${digits}`;
  return `2${digits}`;
}

export function buildWhatsAppUrl(
  rawPhone?: string,
  preparedMessage?: string
): string | null {
  const clean = (rawPhone ?? '').trim();
  if (!clean) return null;
  const normalized = formatWhatsAppPhone(clean);
  if (normalized.length < 11) return null;
  const msg = (preparedMessage ?? '').trim();
  return msg
    ? `https://wa.me/${normalized}?text=${encodeURIComponent(msg)}`
    : `https://wa.me/${normalized}`;
}

export function buildWhatsAppReadyLink(
  rawPhone?: string,
  preparedMessage?: string
): string {
  const direct = buildWhatsAppUrl(rawPhone, preparedMessage);
  if (direct) return direct;
  const msg = (preparedMessage ?? '').trim();
  return msg ? `https://wa.me/?text=${encodeURIComponent(msg)}` : 'https://wa.me/';
}

const FB_NOISE_QUERY_PARAMS = new Set([
  '__cft__',
  '__cft__[0]',
  '__tn__',
  'ref',
  'refid',
  'fref',
  'hc_ref',
  'notif_t',
  'paipv',
  'eav',
  'mibextid',
  'rdid',
  'share_url',
  'sfnsn',
  '__xts__',
  '__xts__[0]',
  'fbclid',
  '__eep__',
  'comment_tracking',
]);

export function cleanFacebookPostOrCommentUrl(raw?: string): string | null {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return null;

  let parsed: URL;
  try {
    const withProtocol = /^https?:\/\//i.test(trimmed)
      ? trimmed
      : `https://${trimmed}`;
    parsed = new URL(withProtocol);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  const isFb =
    host === 'facebook.com' ||
    host.endsWith('.facebook.com') ||
    host === 'fb.com' ||
    host === 'fb.watch';

  if (!isFb) {
    return parsed.toString();
  }

  for (const key of Array.from(parsed.searchParams.keys())) {
    if (
      FB_NOISE_QUERY_PARAMS.has(key.toLowerCase()) ||
      key.toLowerCase().startsWith('__cft__') ||
      key.toLowerCase().startsWith('__xts__')
    ) {
      parsed.searchParams.delete(key);
    }
  }

  const pathLower = parsed.pathname.toLowerCase().replace(/\/+$/, '') || '/';
  const hasCommentId =
    parsed.searchParams.has('comment_id') ||
    parsed.searchParams.has('reply_comment_id');

  // Reject broken bare Facebook stubs missing required ID query parameters
  if (
    pathLower === '/permalink.php' &&
    !parsed.searchParams.get('story_fbid') &&
    !parsed.searchParams.get('id') &&
    !hasCommentId
  ) {
    return null;
  }
  if (
    pathLower === '/story.php' &&
    !parsed.searchParams.get('story_fbid') &&
    !hasCommentId
  ) {
    return null;
  }
  if (
    pathLower === '/profile.php' &&
    !parsed.searchParams.get('id') &&
    !hasCommentId
  ) {
    return null;
  }
  if (
    (pathLower === '/photo' || pathLower === '/photo.php') &&
    !parsed.searchParams.get('fbid') &&
    !hasCommentId
  ) {
    return null;
  }
  if (pathLower === '/l.php' || pathLower === '/login') {
    return null;
  }

  return parsed.toString();
}

export function resolveFacebookLinks(
  lead: { postUrl?: string; commentUrl?: string },
  groupUrl?: string
): {
  adOrPostUrl: string | null;
  commentDirectUrl: string | null;
  hasExactPost: boolean;
  hasExactComment: boolean;
} {
  const cleanPost = cleanFacebookPostOrCommentUrl(lead.postUrl);
  const cleanComment = cleanFacebookPostOrCommentUrl(lead.commentUrl);
  const cleanGroup = cleanFacebookPostOrCommentUrl(groupUrl);

  const adOrPostUrl = cleanPost || cleanComment || cleanGroup;
  const isDistinctOrTaggedComment = Boolean(
    cleanComment &&
      (cleanComment !== adOrPostUrl ||
        /comment_id=|reply_comment_id=/i.test(cleanComment))
  );

  return {
    adOrPostUrl,
    commentDirectUrl: isDistinctOrTaggedComment ? cleanComment : null,
    hasExactPost: Boolean(cleanPost),
    hasExactComment: isDistinctOrTaggedComment,
  };
}

