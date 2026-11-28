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
