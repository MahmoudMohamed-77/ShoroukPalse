export const SHOROUK_DISTRICTS: string[] = [
  'Al-Burouj (البروج)',
  'Sodic East (سوديك ايست)',
  'El Patio Casa / Prime (الباتيو)',
  'Granda / Granda Life (جراندا)',
  'Cleopatra Palace (كليوباترا بالاس)',
  'Maadi View (معادي فيو)',
  'Merida (ميريدا)',
  'Divina Gardens (ديفينا جاردنز)',
  'Dar Misr (دار مصر)',
  'Sakan Misr (سكن مصر)',
  'Ganna (جنة)',
  'Iskan El Shabab (إسكان الشباب)',
  'West Shorouk (غرب الشروق)',
  'Districts 1–9 (الأحياء ١-٩)',
  'El Nadi & Panorama (منطقة النادي)',
  'El Shorouk General (الشروق عام)',
];

const ARABIC_INDIC_MAP: Record<string, string> = {
  '٠': '0',
  '١': '1',
  '٢': '2',
  '٣': '3',
  '٤': '4',
  '٥': '5',
  '٦': '6',
  '٧': '7',
  '٨': '8',
  '٩': '9',
};

export function normalizeArabicDigits(input: string): string {
  return input.replace(/[٠-٩]/g, (char) => ARABIC_INDIC_MAP[char] ?? char);
}

/**
 * Extracts and normalizes Egyptian mobile numbers (010, 011, 012, 015) from raw comment text.
 */
export function extractEgyptianPhones(text: string): string[] {
  const normalized = normalizeArabicDigits(text);
  const pattern = /(?:\+?20|0020)?[\s.-]*(0?1[0125])[\s.-]*(\d{3,4})[\s.-]*(\d{4,5})/g;
  const found = new Set<string>();

  let match: RegExpExecArray | null;
  while ((match = pattern.exec(normalized)) !== null) {
    const prefix = match[1].startsWith('0') ? match[1] : `0${match[1]}`;
    const digits = `${prefix}${match[2]}${match[3]}`.replace(/\D/g, '');
    if (digits.length === 11 && /^01[0125]\d{8}$/.test(digits)) {
      found.add(digits);
    }
  }

  return Array.from(found);
}

/**
 * Parses a Facebook group URL or raw group ID/slug into a canonical ID and clean URL.
 */
export function parseFacebookGroupInput(rawInput: string): {
  fbGroupId: string;
  cleanUrl: string;
} {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error('Facebook group URL or ID is required.');
  }

  // Handle pure numeric or slug ID
  if (!trimmed.includes('/') && !trimmed.includes(' ')) {
    const sanitized = trimmed.replace(/[^a-zA-Z0-9._-]/g, '');
    if (
      !sanitized ||
      /^(profile\.php|permalink\.php|story\.php)$/i.test(sanitized)
    ) {
      throw new Error(
        'Please paste the full Facebook Group URL (facebook.com/groups/...) or Page URL including ?id=...'
      );
    }
    return {
      fbGroupId: sanitized,
      cleanUrl: `https://www.facebook.com/groups/${sanitized}`,
    };
  }

  let parsedUrl: URL;
  try {
    const withProtocol = /^https?:\/\//i.test(trimmed)
      ? trimmed
      : `https://${trimmed}`;
    parsedUrl = new URL(withProtocol);
  } catch {
    throw new Error('Please enter a valid Facebook group URL or Group ID.');
  }

  const host = parsedUrl.hostname.toLowerCase();
  const isFacebookHost =
    host === 'facebook.com' ||
    host === 'www.facebook.com' ||
    host === 'm.facebook.com' ||
    host === 'web.facebook.com' ||
    host === 'fb.com';

  if (!isFacebookHost) {
    throw new Error('URL must point to facebook.com/groups/...');
  }

  const pathLower = parsedUrl.pathname.toLowerCase().replace(/\/+$/, '') || '/';
  if (pathLower === '/profile.php') {
    const profileId = parsedUrl.searchParams.get('id')?.trim();
    if (!profileId || !/^\d{5,30}$/.test(profileId)) {
      throw new Error(
        'Please paste the full Facebook Group URL (facebook.com/groups/...) or Page URL including ?id=...'
      );
    }
    return {
      fbGroupId: profileId,
      cleanUrl: `https://www.facebook.com/profile.php?id=${profileId}`,
    };
  }

  const segments = parsedUrl.pathname.split('/').filter(Boolean);
  const groupsIdx = segments.findIndex((seg) => seg.toLowerCase() === 'groups');

  if (groupsIdx >= 0 && segments[groupsIdx + 1]) {
    const sanitizedId = segments[groupsIdx + 1].replace(/[^a-zA-Z0-9._-]/g, '');
    if (!sanitizedId || sanitizedId.toLowerCase() === 'profile.php') {
      throw new Error('Invalid Facebook group ID.');
    }
    return {
      fbGroupId: sanitizedId,
      cleanUrl: `https://www.facebook.com/groups/${sanitizedId}`,
    };
  }

  const candidate = segments[0];
  const reserved = new Set([
    'groups',
    'profile.php',
    'permalink.php',
    'story.php',
    'photo',
    'photo.php',
    'stories',
    'watch',
    'reel',
    'reels',
    'login',
    'search',
  ]);

  if (!candidate || reserved.has(candidate.toLowerCase())) {
    throw new Error(
      'Could not find a Facebook Group or Page ID in that URL. Paste a link like facebook.com/groups/375965277432567 or facebook.com/profile.php?id=...'
    );
  }

  const sanitizedSlug = candidate.replace(/[^a-zA-Z0-9._-]/g, '');
  if (!sanitizedSlug) {
    throw new Error('Invalid Facebook group or page slug.');
  }

  return {
    fbGroupId: sanitizedSlug,
    cleanUrl: `https://www.facebook.com/${sanitizedSlug}`,
  };
}

/**
 * Validates that a URL uses http: or https: and returns a normalized string or ''.
 */
export function sanitizeHttpUrl(raw?: string): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return '';
  try {
    const withProtocol = /^https?:\/\//i.test(trimmed)
      ? trimmed
      : `https://${trimmed}`;
    const parsed = new URL(withProtocol);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    return parsed.toString();
  } catch {
    return '';
  }
}

const GENERIC_POST_CONTEXT_RE =
  /^(?:group post|facebook page ad|facebook ad library \(active ad\)|mixed el shorouk real estate posts, ads, and comments)?$/i;

const REAL_ESTATE_SIGNAL_RE = new RegExp(
  [
    // Arabic property & real estate terms
    'شقة',
    'شقه',
    'شقق',
    'فيلا',
    'فيلات',
    'تاون\\s*هاوس',
    'توين\\s*هاوس',
    'ستاند\\s*الون',
    'دوبلكس',
    'بنتهاوس',
    'روف',
    'ستوديو',
    'استوديو',
    'عيادة',
    'عياده',
    '(?:^|\\s)محل(?:\\s|$|ات)',
    'مكتب\\s*(?:إداري|اداري)',
    'وحدة\\s*(?:إدارية|ادارية|تجارية|سكنية|طبية)',
    'عقار(?:ات)?',
    'كمبوند',
    'كومبوند',
    'تشطيب',
    'سوبر\\s*لوكس',
    'نصف\\s*تشطيب',
    'على\\s*المحارة',
    'استلام\\s*فوري',
    'تمويل\\s*عقاري',
    'وديعة\\s*صيانة',
    'للايجار',
    'للإيجار',
    'ايجار\\s*جديد',
    'قانون\\s*جديد',
    'مفروش(?:ة)?',
    'دور\\s*(?:أرضي|ارضي|متكرر|أول|اول|تاني|ثاني|تالت|ثالث|رابع|خامس)',
    '(?:\\d+|3|4|ثلاث|اربع)\\s*غرف',
    'غرفتين',
    'ريسبشن',
    'متر\\s*مربع',
    'سعر\\s*المتر',
    'بكام\\s*المتر',
    '\\d+\\s*متر',
    'قطعة\\s*أرض',
    'أرض\\s*(?:للبيع|سكنية|تجارية|بناء)',
    'من\\s*المالك',
    'بدون\\s*وسطاء',
    'للتسويق\\s*العقاري',
    'العقارية',
    'معاينة',
    'الشروق',
    'البروج',
    'سوديك',
    'الباتيو',
    'جراندا',
    'كليوباترا\\s*بالاس',
    'معادي\\s*فيو',
    'ميريدا',
    'ديفينا',
    'دار\\s*مصر',
    'سكن\\s*مصر',
    'إسكان\\s*الشباب',
    'اسكان\\s*الشباب',
    'غرب\\s*الشروق',
    'منطقة\\s*النادي',
    'الجامعة\\s*البريطانية',
    'الحي\\s*(?:الأول|الاول|الثاني|التاني|الثالث|التالت|الرابع|الخامس|السادس|السابع|الثامن|التامن|التاسع)',
    // English / Franco-Arabic real estate terms
    '\\b(?:apartment|flat|villa|townhouse|twin\\s*house|duplex|penthouse|real\\s*estate|property|properties|compound|sqm|m2|m²|sha2a|shaka|burouj|borouj|sodic|patio|granda|maadi\\s*view|dar\\s*misr|sakan\\s*misr|shorouk|tamweel|bue)\\b',
  ].join('|'),
  'i'
);

const NON_REAL_ESTATE_NOISE_RE = new RegExp(
  [
    // Home appliances & retail promotions (e.g. Raneen, Black Friday)
    'أجهزة\\s*(?:بيتك|منزلية|كهربائية)',
    'أجهزتك',
    'فروع_رنين',
    '\\bرنين\\b',
    'الجمعة_البيضاء',
    'الجمعة\\s*البيضاء',
    'بلاك\\s*فرايدي',
    '\\bblack\\s*friday\\b',
    'غسالة|ثلاجة|بوتاجاز|ديب\\s*فريزر|شاشة\\s*سمارت|ميكروويف|مكنسة',
    'تطبق\\s*الشروط\\s*والأحكام',
    // Software / SaaS / AI / Tech ads (e.g. ElevenLabs)
    'usage-based\\s*pricing',
    '\\$\\s*\\d+(?:\\.\\d+)?\\s*\\/\\s*min',
    'build\\s*first,?\\s*pay\\s*only',
    'elevenlabs',
    '\\b(?:saas|api\\s*key|text-to-speech|voice\\s*ai|llm|sdk)\\b',
    // Automotive, electronics, jobs, courses
    'موبايل\\s*(?:ايفون|سامسونج|شاومي)',
    'سيارة\\s*للبيع|عربية\\s*للبيع',
    'وظيفة\\s*شاغرة|مطلوب\\s*موظفين|فرصة\\s*عمل',
  ].join('|'),
  'i'
);

const SHORT_INQUIRY_RE =
  /تفاصيل|بكام|بكم|السعر|مهتم|tafasel|bkam|price|details|01[0125]\d{8}/i;

/**
 * Returns true only when the post, ad, or comment is genuinely related to real estate.
 * Filters out unrelated Sponsored ads (SaaS/tech, retail/appliances, etc.).
 */
export function isRealEstateRelevant(params: {
  authorName?: string;
  text: string;
  postContext?: string;
}): boolean {
  const text = normalizeArabicDigits(params.text || '').trim();
  const author = normalizeArabicDigits(params.authorName || '').trim();
  const rawCtx = normalizeArabicDigits(params.postContext || '').trim();
  const meaningfulCtx = GENERIC_POST_CONTEXT_RE.test(rawCtx) ? '' : rawCtx;

  const combinedSelf = `${author} ${text}`;

  // Reject clear retail/tech/unrelated ads unless they explicitly talk about real estate
  if (
    NON_REAL_ESTATE_NOISE_RE.test(combinedSelf) &&
    !REAL_ESTATE_SIGNAL_RE.test(combinedSelf)
  ) {
    return false;
  }

  // Strong real estate signal in the text/author itself
  if (REAL_ESTATE_SIGNAL_RE.test(combinedSelf)) {
    return true;
  }

  // Short inquiry comment (e.g. "بكام؟", "التفاصيل", phone) on a real-estate postContext
  if (
    meaningfulCtx &&
    REAL_ESTATE_SIGNAL_RE.test(meaningfulCtx) &&
    SHORT_INQUIRY_RE.test(text)
  ) {
    return true;
  }

  return false;
}

