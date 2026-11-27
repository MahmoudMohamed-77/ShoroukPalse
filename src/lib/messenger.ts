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
>;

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
  const budgetPart =
    lead.budgetText && lead.budgetText !== 'Not stated'
      ? ` بميزانية ${lead.budgetText}`
      : '';

  const intro = `أهلاً بحضرتك${namePart}، بخصوص تعليق حضرتك على جروب "${lead.groupName}" عن وحدة${propertyPart}${districtPart}${budgetPart}.`;
  const followUp =
    lead.suggestedReply?.trim() ||
    'متاح لدينا خيارات مناسبة حالياً، هل يناسب حضرتك إرسال التفاصيل والصور وتحديد موعد للمعاينة؟';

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

  const intro = `أهلاً بحضرتك${namePart}، بخصوص استفسار حضرتك على جروب "${lead.groupName}" عن وحدة${propertyPart}${districtPart}${budgetPart}.`;
  const contractPrep =
    'ممكن تبعتلنا رقم الواتساب أو أنسب وقت للتواصل لتجهيز التفاصيل الكاملة والمعاينة وخطوات التعاقد؟';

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
