import crypto from 'node:crypto';
import { cleanFacebookPostOrCommentUrl } from '../lib/messenger.ts';
import type {
  CommentInputItem,
  LeadIntent,
  LeadRecord,
  LeadTemperature,
  PaymentPreference,
  PropertyType,
  SourceMethod,
} from '../types/lead.ts';
import {
  extractEgyptianPhones,
  isRealEstateRelevant,
  normalizeArabicDigits,
  sanitizeHttpUrl,
} from './shoroukKnowledge.ts';

interface DistrictRule {
  canonical: string;
  patterns: RegExp[];
}

const DISTRICT_RULES: DistrictRule[] = [
  {
    canonical: 'Al-Burouj (البروج)',
    patterns: [/البروج/i, /بروج/i, /\bburouj\b/i, /\bborouj\b/i, /\bboroug\b/i, /\bel\s*burouj\b/i],
  },
  {
    canonical: 'Sodic East (سوديك ايست)',
    patterns: [/سوديك/i, /\bsodic\b/i, /\bsodic\s*east\b/i],
  },
  {
    canonical: 'El Patio Casa / Prime (الباتيو)',
    patterns: [/الباتيو/i, /باتيو/i, /\bpatio\b/i, /\bpatio\s*(?:casa|prime|5)\b/i, /كاسا/i],
  },
  {
    canonical: 'Granda / Granda Life (جراندا)',
    patterns: [/جراندا/i, /\bgranda\b/i],
  },
  {
    canonical: 'Cleopatra Palace (كليوباترا بالاس)',
    patterns: [/كليوباترا/i, /\bcleopatra\b/i],
  },
  {
    canonical: 'Maadi View (معادي فيو)',
    patterns: [/معادي\s*فيو/i, /المعادي\s*فيو/i, /\bmaadi\s*view\b/i, /\bmaadiview\b/i],
  },
  {
    canonical: 'Merida (ميريدا)',
    patterns: [/ميريدا/i, /\bmerida\b/i],
  },
  {
    canonical: 'Divina Gardens (ديفينا جاردنز)',
    patterns: [/ديفينا/i, /\bdivina\b/i],
  },
  {
    canonical: 'Dar Misr (دار مصر)',
    patterns: [/دار\s*مصر/i, /\bdar\s*misr\b/i, /\bdarmisr\b/i],
  },
  {
    canonical: 'Sakan Misr (سكن مصر)',
    patterns: [/سكن\s*مصر/i, /\bsakan\s*misr\b/i, /\bsakanmisr\b/i],
  },
  {
    canonical: 'Ganna (جنة)',
    patterns: [/كمبوند\s*جنة/i, /مشروع\s*جنة/i, /جنة\s*الشروق/i, /جنه\s*الشروق/i, /\bganna\b/i, /\bjanna\b/i],
  },
  {
    canonical: 'Iskan El Shabab (إسكان الشباب)',
    patterns: [/اسكان\s*الشباب/i, /إسكان\s*الشباب/i, /\biskan\b/i, /\bshabab\b/i, /حي\s*الشباب/i],
  },
  {
    canonical: 'West Shorouk (غرب الشروق)',
    patterns: [/غرب\s*الشروق/i, /\bwest\s*shorouk\b/i],
  },
  {
    canonical: 'El Nadi & Panorama (منطقة النادي)',
    patterns: [/منطقة\s*الناد[يى]/i, /الناد[يى]/i, /بانوراما/i, /\bpanorama\b/i, /\bbue\b/i, /الجامعة\s*البريطانية/i],
  },
  {
    canonical: 'Districts 1–9 (الأحياء ١-٩)',
    patterns: [
      /الحي\s*(?:الأول|الاول|الثاني|التاني|الثالث|التالت|الرابع|الخامس|السادس|السابع|الثامن|التامن|التاسع|\d)/i,
      /ح[يى]\s*(?:اول|أول|تاني|ثاني|تالت|ثالث|رابع|خامس|سادس|سابع|تامن|ثامن|تاسع|\d)/i,
      /الأحياء/i,
      /الاحياء/i,
      /\bdistrict\s*\d?\b/i,
      /\b7ay\b/i,
    ],
  },
];

const UI_NOISE_LINE_RE =
  /^(?:like|reply|share|see more|see original|rate this translation|top fan|author|edited|write a public comment.*|most relevant|all comments|view more comments.*|view \d+ repl(?:y|ies)|أعجبني|اعجبني|رد|مشاركة|عرض المزيد|عرض الترجمة|أبرز المعجبين|تم التعديل|الأكثر صلة|كل التعليقات|\d+\s*(?:likes?|replies?|comments?|ردود)?)$/i;

const TIMESTAMP_TOKEN_RE =
  /^(?:\d+\s*(?:s|m|h|d|w|y|min|mins|hr|hrs|sec|secs|day|days|wk|wks|د|س|ي|أ)|just now|yesterday|today|الآن|منذ\s+.*)$/i;

function isUiNoiseLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (UI_NOISE_LINE_RE.test(trimmed)) return true;
  if (/^[\p{Emoji}\p{P}\s]+$/u.test(trimmed) && !/[؟?]/.test(trimmed)) return true;
  return false;
}

function splitPastedThreadIntoComments(rawText: string): CommentInputItem[] {
  const normalized = normalizeArabicDigits(rawText).replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const items: CommentInputItem[] = [];

  let currentAuthor = '';
  let currentTimestamp = 'Recent';
  let currentLines: string[] = [];

  const flush = () => {
    const joined = currentLines.join(' ').replace(/\s+/g, ' ').trim();
    if (joined.length >= 2) {
      items.push({
        authorName: currentAuthor || 'Facebook Member',
        timestamp: currentTimestamp || 'Recent',
        text: joined,
      });
    }
    currentAuthor = '';
    currentTimestamp = 'Recent';
    currentLines = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i].trim();
    if (!rawLine) {
      if (currentLines.length > 0) {
        flush();
      }
      continue;
    }

    if (isUiNoiseLine(rawLine)) {
      continue;
    }

    // Pattern 1: "Ahmed El-Masry · 2h" or "Ahmed El-Masry - 2h"
    const headerMatch = rawLine.match(
      /^([^\n·•|]{2,65}?)\s*[·•|]\s*(\d+\s*(?:s|m|h|d|w|y|min|hr|day|wk|د|س|ي)|just now|yesterday|today|recent|منذ\s+[^\n]{1,25})$/i
    );
    if (headerMatch) {
      if (currentLines.length > 0 || currentAuthor) {
        flush();
      }
      currentAuthor = headerMatch[1].trim();
      currentTimestamp = headerMatch[2].trim();
      continue;
    }

    // Pattern 2: Timestamp-only line inside a block
    if (TIMESTAMP_TOKEN_RE.test(rawLine) && currentLines.length === 0 && currentAuthor) {
      currentTimestamp = rawLine;
      continue;
    }

    // Pattern 3: Standalone short author name line right before comment text after a blank line
    const nextLine = (lines[i + 1] ?? '').trim();
    const looksLikeAuthorName =
      !currentAuthor &&
      currentLines.length === 0 &&
      rawLine.length >= 3 &&
      rawLine.length <= 50 &&
      !/[؟?!.:,،\d]/.test(rawLine) &&
      rawLine.split(/\s+/).length <= 5 &&
      nextLine.length > 0 &&
      !isUiNoiseLine(nextLine);

    if (looksLikeAuthorName) {
      currentAuthor = rawLine;
      continue;
    }

    currentLines.push(rawLine);
  }

  flush();

  // Fallback if everything collapsed into 0 items
  if (items.length === 0 && normalized.trim().length > 0) {
    return [{ authorName: 'Facebook Member', timestamp: 'Recent', text: normalized.trim() }];
  }

  return items;
}

function detectDistrict(text: string, postContext: string): string {
  for (const rule of DISTRICT_RULES) {
    if (rule.patterns.some((p) => p.test(text))) {
      return rule.canonical;
    }
  }
  for (const rule of DISTRICT_RULES) {
    if (rule.patterns.some((p) => p.test(postContext))) {
      return rule.canonical;
    }
  }
  return 'El Shorouk General (الشروق عام)';
}

function detectPropertyType(text: string, postContext: string): PropertyType {
  const check = (source: string): PropertyType | null => {
    if (
      /فيلا|فيلات|تاون\s*هاوس|توين\s*هاوس|ستاند\s*الون|\bvilla\b|\btownhouse\b|\btwin\s*house\b|\bstandalone\b/i.test(
        source
      )
    ) {
      return 'Villa / Townhouse';
    }
    if (/دوبلكس|بنتهاوس|روف|\bduplex\b|\bpenthouse\b|\broof\b/i.test(source)) {
      return 'Duplex / Penthouse';
    }
    if (
      /عيادة|عياده|(?:^|\s)محل(?:\s|$|ات)|مكتب\s*(?:إداري|اداري)|وحدة\s*(?:إدارية|ادارية|تجارية)|مركز\s*طبي|وحدة\s*طبية|\bclinic\b|\boffice\b|\bcommercial\b|\bshop\b/i.test(
        source
      )
    ) {
      return 'Commercial / Clinic';
    }
    if (/قطعة\s*أرض|قطعة\s*ارض|(?:^|\s)أرض(?:\s|$)|(?:^|\s)ارض(?:\s|$)|\bland\b|\bplot\b/i.test(source)) {
      return 'Land';
    }
    if (
      /شقة|شقه|ستوديو|استوديو|غرف|غرفتين|دور|\bapartment\b|\bflat\b|\bsha2a\b|\bshaka\b|\bstudio\b/i.test(
        source
      )
    ) {
      return 'Apartment';
    }
    return null;
  };

  return check(text) ?? check(postContext) ?? 'Unspecified';
}

function detectBrokerOrSpam(
  authorName: string,
  text: string,
  recordKind: 'comment' | 'page_ad'
): boolean {
  if (recordKind === 'page_ad') return false;

  const hasDirectOwnerCue =
    /بدون\s*وسطاء|بدون\s*سماسرة|من\s*المالك|مباشر\s*من\s*المالك|شقة\s*ملكي|شقتي|ملكي\s*في/i.test(
      text
    );
  if (hasDirectOwnerCue) return false;

  const brokerAuthor =
    /شركة|للتسويق|للعقارات|العقارية|بروكر|real\s*estate|properties|brokerage|marketing/i.test(
      authorName
    );
  const brokerCopy =
    /متاح\s*لدينا|جميع\s*الوحدات|بأسعار\s*تبدأ\s*من|فريق\s*المبيعات|تواصل\s*معنا\s*الآن|للمزيد\s*اتصل|شركة\s+[^\s]+\s+العقارية|للتسويق\s*العقاري/i.test(
      text
    );

  return brokerAuthor || brokerCopy;
}

function detectIntent(
  text: string,
  isBroker: boolean,
  recordKind: 'comment' | 'page_ad'
): LeadIntent {
  if (recordKind === 'page_ad') return 'Seller / Owner';
  if (isBroker) return 'Broker / Spam';

  if (
    /ايجار|إيجار|للايجار|للإيجار|مفروش|قانون\s*جديد|\brent\b|\begar\b|\bigar\b|\bmonthly\b|شهري[اً]?/i.test(
      text
    )
  ) {
    return 'Renter';
  }

  if (
    /عندي\s*شقة|عندي\s*فيلا|ملكي|بدون\s*وسطاء|من\s*المالك|متاح\s*للبيع|للبيع\s*مباشر|\bfor\s*sale\b|\b3andy\b/i.test(
      text
    )
  ) {
    return 'Seller / Owner';
  }

  if (/استثمار|عائد\s*استثماري|(?:^|\s)محل(?:\s|$|ات)|مكتب\s*(?:إداري|اداري)|وحدة\s*(?:إدارية|ادارية|تجارية)|عيادة|\binvest\b|\broi\b/i.test(text)) {
    return 'Investor';
  }

  return 'Buyer';
}

function detectPaymentPreference(text: string, intent: LeadIntent): PaymentPreference {
  if (intent === 'Renter' || /ايجار|إيجار|شهري|\brent\b|\bmonthly\b/i.test(text)) {
    return 'Rent Monthly';
  }
  if (/تمويل\s*عقاري|مبادرة|\bmortgage\b|\btamweel\b/i.test(text)) {
    return 'Mortgage';
  }
  if (
    /تقسيط|قسط|أقساط|اقساط|مقدم|\ba2sat\b|\bqest\b|\bmoqadem\b|\binstallments?\b/i.test(
      text
    ) &&
    !/خالصة\s*أقساط|خالصه\s*اقساط/i.test(text)
  ) {
    return 'Installments';
  }
  if (/كاش|\bcash\b|خالصة/i.test(text)) {
    return 'Cash';
  }
  return 'Unspecified';
}

function formatEgpCompact(value: number, isMonthlyRent: boolean): string {
  if (isMonthlyRent || value < 250_000) {
    return `${Math.round(value).toLocaleString('en-US')} EGP${isMonthlyRent ? '/mo' : ''}`;
  }
  const millions = value / 1_000_000;
  const formatted = Number.isInteger(millions)
    ? millions.toFixed(0)
    : Number(millions.toFixed(2)).toString();
  return `${formatted}M EGP`;
}

function extractBudget(
  rawText: string,
  intent: LeadIntent
): {
  budgetText: string;
  budgetMinEgp: number | null;
  budgetMaxEgp: number | null;
} {
  const text = normalizeArabicDigits(rawText);
  const isRent = intent === 'Renter';

  // Pattern: "2 مليون و850 ألف" or "2 مليون و 850 الف"
  const millionPlusThousand = text.match(
    /(\d+(?:\.\d+)?)\s*(?:مليون|million)\s*(?:و|and|\+)?\s*(\d+(?:\.\d+)?)\s*(?:ألف|الف|k)/i
  );
  if (millionPlusThousand) {
    const val =
      Number(millionPlusThousand[1]) * 1_000_000 +
      Number(millionPlusThousand[2]) * 1_000;
    if (Number.isFinite(val) && val > 0) {
      return {
        budgetText: formatEgpCompact(val, false),
        budgetMinEgp: val,
        budgetMaxEgp: val,
      };
    }
  }

  // Pattern: range in millions e.g. "من 4 لـ 5.5 مليون" or "4 - 5M"
  const millionRange = text.match(
    /(\d+(?:\.\d+)?)\s*(?:[-–]|لـ|ل|إلى|الى|to)\s*(\d+(?:\.\d+)?)\s*(?:مليون|m\b|million)/i
  );
  if (millionRange) {
    const min = Number(millionRange[1]) * 1_000_000;
    const max = Number(millionRange[2]) * 1_000_000;
    if (Number.isFinite(min) && Number.isFinite(max) && max >= min) {
      return {
        budgetText: `${formatEgpCompact(min, false).replace(' EGP', '')} – ${formatEgpCompact(max, false)}`,
        budgetMinEgp: min,
        budgetMaxEgp: max,
      };
    }
  }

  // Pattern: "نص مليون" / "نصف مليون"
  if (/نص(?:ف)?\s*مليون/i.test(text)) {
    return {
      budgetText: '500,000 EGP',
      budgetMinEgp: 500_000,
      budgetMaxEgp: 500_000,
    };
  }

  // Pattern: single million e.g. "5.5 مليون", "2.5M"
  const singleMillion = text.match(/(\d+(?:\.\d+)?)\s*(?:مليون|m\b|million)/i);
  if (singleMillion) {
    const val = Number(singleMillion[1]) * 1_000_000;
    if (Number.isFinite(val) && val > 0) {
      const isDownpayment = /مقدم|moqadem/i.test(text);
      return {
        budgetText: isDownpayment
          ? `${formatEgpCompact(val, false)} downpayment`
          : formatEgpCompact(val, false),
        budgetMinEgp: val,
        budgetMaxEgp: val,
      };
    }
  }

  // Pattern: thousands e.g. "18 ألف شهرياً" or "18k"
  const thousandMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:ألف|الف|k\b|alf)/i);
  if (thousandMatch) {
    const val = Number(thousandMatch[1]) * 1_000;
    if (Number.isFinite(val) && val > 0) {
      return {
        budgetText: formatEgpCompact(val, isRent || /شهري|month/i.test(text)),
        budgetMinEgp: val,
        budgetMaxEgp: val,
      };
    }
  }

  return {
    budgetText: 'Not stated',
    budgetMinEgp: null,
    budgetMaxEgp: null,
  };
}

function extractAreaSqm(rawText: string): string {
  const text = normalizeArabicDigits(rawText);

  const rangeMatch = text.match(
    /(\d{2,4})\s*(?:[-–]|لـ|ل|إلى|الى|to)\s*(\d{2,4})\s*(?:متر|م²|m2|m²|sqm|\bm\b)/i
  );
  if (rangeMatch) {
    return `${rangeMatch[1]}–${rangeMatch[2]} m²`;
  }

  const singleMatch = text.match(
    /(\d{2,4})\s*(?:متر|م²|م\b|m2|m²|sqm)/i
  );
  if (singleMatch) {
    return `${singleMatch[1]} m²`;
  }

  return 'Not stated';
}

function scoreTemperature(params: {
  phones: string[];
  budgetMinEgp: number | null;
  district: string;
  propertyType: PropertyType;
  text: string;
}): LeadTemperature {
  const { phones, budgetMinEgp, district, propertyType, text } = params;
  const urgent =
    /ضروري|المعاينة|معاينة|الاسبوع\s*ده|الأسبوع\s*ده|اول\s*الشهر|أول\s*الشهر|استلام\s*فوري|فوري|عاجل|جاهز|ready|urgent|whatsapp|واتساب/i.test(
      text
    );

  if (phones.length > 0 || (budgetMinEgp !== null && urgent)) {
    return 'Hot';
  }
  if (
    budgetMinEgp !== null ||
    propertyType !== 'Unspecified' ||
    district !== 'El Shorouk General (الشروق عام)' ||
    /بكام|بكم|السعر|تفاصيل|ممكن|تمويل|قسط|متر|tafasel|bkam|price/i.test(text)
  ) {
    return 'Warm';
  }
  return 'Cold';
}

function detectContactChannel(phones: string[], text: string): string {
  if (phones.length > 0) return 'Phone in comment';
  if (/واتس|whatsapp|واتساب/i.test(text)) return 'Requested WhatsApp';
  if (/خاص|انبوكس|inbox|dm|رسائل/i.test(text)) return 'Asked for DM / Inbox';
  return 'Reply on comment';
}

function detectUrgencySignal(
  text: string,
  intent: LeadIntent,
  phones: string[],
  payment: PaymentPreference
): string {
  if (intent === 'Broker / Spam') return 'Competing broker / marketing post';
  if (/معاينة|المعاينة|الأسبوع\s*ده|الاسبوع\s*ده/i.test(text)) {
    return 'Ready for immediate viewing';
  }
  if (/من\s*أول\s*الشهر|اول\s*الشهر/i.test(text)) {
    return 'Moving in next month';
  }
  if (payment === 'Mortgage') return 'Asking for Tamweel Aqary / Mortgage';
  if (/بكام\s*المتر|سعر\s*المتر|أسعار/i.test(text)) {
    return 'Asking for price per meter / availability';
  }
  if (phones.length > 0) return 'Shared phone number directly in comment';
  if (/تفاصيل|tafasel|ممكن/i.test(text)) return 'Requested unit details';
  return 'Active El Shorouk group inquiry';
}

function buildSuggestedArabicReply(params: {
  authorName: string;
  intent: LeadIntent;
  district: string;
  propertyType: PropertyType;
  payment: PaymentPreference;
}): string {
  const firstName =
    params.authorName && params.authorName !== 'Facebook Member'
      ? params.authorName.split(/\s+/)[0]
      : '';
  const greeting = firstName ? `أهلاً بحضرتك يا ${firstName}،` : 'أهلاً بحضرتك،';
  const loc =
    params.district !== 'El Shorouk General (الشروق عام)'
      ? ` في ${params.district}`
      : ' في مدينة الشروق';

  if (params.intent === 'Seller / Owner') {
    return `${greeting} مهتمين بالوحدة المعروضة${loc} وعندنا عملاء جاهزين للمعاينة. ممكن نتواصل على الواتساب لتأكيد التفاصيل والمعاينة؟`;
  }
  if (params.intent === 'Renter') {
    return `${greeting} متاح لدينا خيارات إيجار مناسبة${loc} وقريبة من الخدمات. تحب نبعت لحضرتك الصور والتفاصيل وموعد المعاينة؟`;
  }
  const paymentNote =
    params.payment === 'Mortgage'
      ? ' متاح لدينا وحدات تصلح للتمويل العقاري'
      : params.payment === 'Installments'
        ? ' متاح لدينا خطط تقسيط ومقدمات مناسبة'
        : ' متاح لدينا اختيارات مميزة ومباشرة';
  return `${greeting}${paymentNote}${loc}. ممكن رقم الواتساب أو رسالة على الخاص لإرسال الأسعار والصور وتحديد موعد معاينة؟`;
}

export function extractLeadsLocally(params: {
  groupId: string;
  groupName: string;
  postContext?: string;
  postUrl?: string;
  rawText?: string;
  comments?: CommentInputItem[];
  sourceMethod: SourceMethod;
}): {
  commentsProcessed: number;
  leads: LeadRecord[];
} {
  const structuredComments = (params.comments ?? []).filter(
    (c) => typeof c.text === 'string' && c.text.trim().length > 0
  );
  const rawText = (params.rawText ?? '').trim();

  if (structuredComments.length === 0 && !rawText) {
    throw new Error('Provide either pasted group comments or a structured comment list.');
  }

  let fallbackPostUrl = sanitizeHttpUrl(params.postUrl);
  if (!fallbackPostUrl && rawText) {
    const fbLinkMatch = rawText.match(
      /https?:\/\/(?:www\.|m\.|web\.)?(?:facebook\.com|fb\.com)\/[^\s<>"')]+/i
    );
    if (fbLinkMatch) {
      fallbackPostUrl = sanitizeHttpUrl(fbLinkMatch[0]);
    }
  }

  const itemsToAnalyze =
    structuredComments.length > 0
      ? structuredComments.slice(0, 80)
      : splitPastedThreadIntoComments(rawText).slice(0, 80);

  const now = new Date().toISOString();

  const leads: LeadRecord[] = itemsToAnalyze
    .filter((item) => {
      const commentText = item.text.trim();
      if (commentText.length < 2) return false;
      const postCtx = (item.postContext || params.postContext || '').trim();
      return isRealEstateRelevant({
        authorName: item.authorName,
        text: commentText,
        postContext: postCtx,
      });
    })
    .map((item) => {
      const commentText = item.text.trim();
      const postCtx = (item.postContext || params.postContext || '').trim();
      const authorName = (item.authorName || 'Facebook Member').trim();
      const recordKind: 'comment' | 'page_ad' =
        item.recordKind === 'page_ad' ? 'page_ad' : 'comment';

      const phones = extractEgyptianPhones(commentText);
      const isBroker = detectBrokerOrSpam(authorName, commentText, recordKind);
      const intent = detectIntent(commentText, isBroker, recordKind);
      const district = detectDistrict(commentText, postCtx);
      const propertyType = detectPropertyType(commentText, postCtx);
      const paymentPreference = detectPaymentPreference(commentText, intent);
      const budget = extractBudget(commentText, intent);
      const areaSqm = extractAreaSqm(commentText);
      const temperature = scoreTemperature({
        phones,
        budgetMinEgp: budget.budgetMinEgp,
        district,
        propertyType,
        text: commentText,
      });

      const resolvedPostUrl =
        cleanFacebookPostOrCommentUrl(item.postUrl) || fallbackPostUrl;
      const resolvedCommentUrl =
        cleanFacebookPostOrCommentUrl(item.commentUrl) || '';

      const summaryParts = [
        `${intent}`,
        propertyType !== 'Unspecified' ? `seeking/offering ${propertyType}` : 'inquiry',
        areaSqm !== 'Not stated' ? `(${areaSqm})` : '',
        `in ${district}`,
        budget.budgetText !== 'Not stated' ? `— budget ${budget.budgetText}` : '',
        paymentPreference !== 'Unspecified' ? `(${paymentPreference})` : '',
      ].filter(Boolean);

      return {
        id: `lead_${crypto.randomUUID().slice(0, 10)}`,
        groupId: params.groupId,
        groupName: params.groupName,
        authorName,
        authorProfileUrl: item.authorProfileUrl || '',
        rawComment: commentText,
        postContext: postCtx,
        postUrl: resolvedPostUrl,
        commentUrl: resolvedCommentUrl,
        commentTimestamp: (item.timestamp || 'Recent').trim(),
        intent,
        temperature,
        propertyType,
        district,
        budgetText: budget.budgetText,
        budgetMinEgp: budget.budgetMinEgp,
        budgetMaxEgp: budget.budgetMaxEgp,
        areaSqm,
        paymentPreference,
        phoneNumbers: phones,
        contactChannel: detectContactChannel(phones, commentText),
        urgencySignal: detectUrgencySignal(commentText, intent, phones, paymentPreference),
        aiSummary: summaryParts.join(' '),
        suggestedReply: buildSuggestedArabicReply({
          authorName,
          intent,
          district,
          propertyType,
          payment: paymentPreference,
        }),
        isBrokerOrSpam: isBroker,
        recordKind,
        status: isBroker ? 'Ignored' : 'New',
        brokerNotes: '',
        sourceMethod: params.sourceMethod,
        extractedAt: now,
      };
    });

  return {
    commentsProcessed: itemsToAnalyze.length,
    leads,
  };
}
