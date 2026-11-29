import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import crypto from 'node:crypto';
import type {
  CommentInputItem,
  LeadIntent,
  LeadRecord,
  LeadTemperature,
  PaymentPreference,
  PropertyType,
  SourceMethod,
} from '../types/lead.ts';
import { cleanFacebookPostOrCommentUrl } from '../lib/messenger.ts';
import {
  extractEgyptianPhones,
  isRealEstateRelevant,
  sanitizeHttpUrl,
  SHOROUK_DISTRICTS,
} from './shoroukKnowledge.ts';

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || !apiKey.trim()) {
    throw new Error(
      'GEMINI_API_KEY is missing. Please configure GEMINI_API_KEY in Settings > Secrets.'
    );
  }
  return new GoogleGenAI({
    apiKey: apiKey.trim(),
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

interface RawExtractedLead {
  inputIndex?: number;
  authorName?: string;
  rawComment?: string;
  commentTimestamp?: string;
  intent?: string;
  temperature?: string;
  propertyType?: string;
  district?: string;
  budgetText?: string;
  budgetMinEgp?: number | null;
  budgetMaxEgp?: number | null;
  areaSqm?: string;
  paymentPreference?: string;
  phoneNumbers?: string[];
  contactChannel?: string;
  urgencySignal?: string;
  aiSummary?: string;
  suggestedReply?: string;
  isBrokerOrSpam?: boolean;
}

const VALID_INTENTS: LeadIntent[] = [
  'Buyer',
  'Renter',
  'Investor',
  'Seller / Owner',
  'Broker / Spam',
];

const VALID_TEMPS: LeadTemperature[] = ['Hot', 'Warm', 'Cold'];

const VALID_PROPERTY_TYPES: PropertyType[] = [
  'Apartment',
  'Villa / Townhouse',
  'Duplex / Penthouse',
  'Commercial / Clinic',
  'Land',
  'Unspecified',
];

const VALID_PAYMENTS: PaymentPreference[] = [
  'Cash',
  'Installments',
  'Mortgage',
  'Rent Monthly',
  'Unspecified',
];

function normalizeEnum<T extends string>(
  value: string | undefined,
  allowed: T[],
  fallback: T
): T {
  if (!value) return fallback;
  const match = allowed.find(
    (item) => item.toLowerCase() === value.trim().toLowerCase()
  );
  return match ?? fallback;
}

const LEAD_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    commentsDetectedCount: {
      type: Type.INTEGER,
      description:
        'Total number of distinct comments or inquiries parsed from the input.',
    },
    leads: {
      type: Type.ARRAY,
      description:
        'Extracted real estate leads and commenters from the Facebook group input.',
      items: {
        type: Type.OBJECT,
        properties: {
          inputIndex: {
            type: Type.INTEGER,
            description:
              'The 1-based index of the matching input item when structured JSON input is provided.',
            nullable: true,
          },
          authorName: {
            type: Type.STRING,
            description:
              'Name of the Facebook user who commented. Use "Facebook Member" if anonymous or missing.',
          },
          rawComment: {
            type: Type.STRING,
            description: 'The exact comment text written by this person.',
          },
          commentTimestamp: {
            type: Type.STRING,
            description:
              'Relative or absolute timestamp if present in the input (e.g., "2h", "Yesterday"), else "Recent".',
          },
          intent: {
            type: Type.STRING,
            description:
              'Exactly one of: "Buyer", "Renter", "Investor", "Seller / Owner", "Broker / Spam".',
          },
          temperature: {
            type: Type.STRING,
            description:
              'Lead quality: "Hot" (explicit budget/phone/ready to view/urgent), "Warm" (asking price/area/payment plan/interested), or "Cold" (vague bump/generic comment like "تفاصيل" with no context).',
          },
          propertyType: {
            type: Type.STRING,
            description:
              'Exactly one of: "Apartment", "Villa / Townhouse", "Duplex / Penthouse", "Commercial / Clinic", "Land", "Unspecified".',
          },
          district: {
            type: Type.STRING,
            description: `Best matching El Shorouk City compound or neighborhood. Prefer one of: ${SHOROUK_DISTRICTS.join(', ')}.`,
          },
          budgetText: {
            type: Type.STRING,
            description:
              'Human-readable budget or price expectation in EGP (e.g. "4.5M – 5.5M EGP", "18,000 EGP/mo", or "Not stated").',
          },
          budgetMinEgp: {
            type: Type.NUMBER,
            description:
              'Minimum budget numeric value in EGP (e.g. 4500000), or null if not stated.',
            nullable: true,
          },
          budgetMaxEgp: {
            type: Type.NUMBER,
            description:
              'Maximum budget numeric value in EGP (e.g. 5500000), or null if not stated.',
            nullable: true,
          },
          areaSqm: {
            type: Type.STRING,
            description:
              'Requested or offered area in square meters (e.g., "140–160 m²" or "Not stated").',
          },
          paymentPreference: {
            type: Type.STRING,
            description:
              'Exactly one of: "Cash", "Installments", "Mortgage", "Rent Monthly", "Unspecified".',
          },
          phoneNumbers: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description:
              'Any Egyptian mobile numbers found in the comment (normalized to 11 digits like 01012345678).',
          },
          contactChannel: {
            type: Type.STRING,
            description:
              'How to reach them: "Phone in comment", "Requested WhatsApp", "Asked for DM / Inbox", or "Reply on comment".',
          },
          urgencySignal: {
            type: Type.STRING,
            description:
              'Short phrase describing urgency or key buying cue (e.g., "Ready for immediate viewing", "Looking for Tamweel Aqary", "Asking for price per meter").',
          },
          aiSummary: {
            type: Type.STRING,
            description:
              'Concise 1-sentence English + Arabic-aware summary of what this lead wants in El Shorouk.',
          },
          suggestedReply: {
            type: Type.STRING,
            description:
              'Polite, high-converting Egyptian Arabic reply tailored to this commenter to invite them to WhatsApp or a viewing.',
          },
          isBrokerOrSpam: {
            type: Type.BOOLEAN,
            description:
              'True if the comment is from a competing real estate broker/marketing company advertising their own listings or spam, false if it is an actual client/owner lead.',
          },
        },
        required: [
          'authorName',
          'rawComment',
          'intent',
          'temperature',
          'propertyType',
          'district',
          'budgetText',
          'areaSqm',
          'paymentPreference',
          'phoneNumbers',
          'contactChannel',
          'urgencySignal',
          'aiSummary',
          'suggestedReply',
          'isBrokerOrSpam',
        ],
      },
    },
  },
  required: ['commentsDetectedCount', 'leads'],
};

const SYSTEM_INSTRUCTION = `You are a senior Egyptian real estate lead intelligence analyst specializing exclusively in El Shorouk City (مدينة الشروق), Cairo.
Your job is to extract structured, actionable lead profiles from Facebook group/page posts, Page ads, and comments.

Rules:
1. Understand Egyptian Arabic, Modern Standard Arabic, Franco-Arabic (e.g., "3ayez sha2a", "bkam el qest", "momken tafasel"), and English fluently.
2. Separate genuine real estate client comments (Buyers, Renters, Investors, Sellers/Owners) from competing Brokers/Marketing comments ("متاح لدينا", "شركة ... العقارية", "للمزيد اتصل ب..."). Mark competing commenter agents as intent="Broker / Spam" and isBrokerOrSpam=true, EXCEPT:
   - If an owner is directly selling/renting their own unit -> intent="Seller / Owner", isBrokerOrSpam=false.
   - If the input item explicitly has recordKind="page_ad", it is an official Ad/Post from the monitored Facebook Page itself -> extract its compound, unit type, price/budget, area, payment plan, phone numbers, and set intent="Seller / Owner", isBrokerOrSpam=false so the ad stays visible in the Page Ads tracker.
3. Detect subtle El Shorouk City locations accurately: Al-Burouj (البروج), Sodic East (سوديك ايست), El Patio Casa/Prime/5 (الباتيو), Granda/Granda Life (جراندا), Cleopatra Palace (كليوباترا بالاس), Maadi View (معادي فيو), Merida (ميريدا), Divina Gardens (ديفينا), Dar Misr (دار مصر), Sakan Misr (سكن مصر), Ganna (جنة), Iskan El Shabab (إسكان الشباب), West Shorouk (غرب الشروق), Districts 1-9 (الحي الأول حتى التاسع / الأحياء), El Nadi / Panorama Shorouk (منطقة النادي / بانوراما).
4. Normalize budgets expressed in Egyptian slang ("5 مليون", "5M", "نص مليون مقدم", "تمويل عقاري", "15 الف ايجار") into clear budgetText and numeric EGP fields when stated.
5. Ignore pure Facebook UI chrome words like "Like", "Reply", "See more", "Top fan", "أعجبني", "رد", "عرض المزيد" when parsing pasted threads—attach each comment cleanly to its author.
6. Skip empty or purely emoji-only noise unless it's a comment on a listing asking for details ("بكم", "التفاصيل", "مهتم", "؟"). If someone just writes "التفاصيل" or "بكام" on a specific postContext, use the postContext to infer the compound, propertyType, and temperature="Warm" or "Cold".
7. Write suggestedReply in warm, professional Egyptian Arabic suitable for replying on Facebook or WhatsApp (concise, 1-2 sentences, no fake promises).
8. STRICT REAL ESTATE FILTER: ONLY extract posts, ads, and comments that are genuinely about real estate (apartments, villas, duplexes, land, commercial/medical units, rentals, compounds, El Shorouk/Cairo properties, or inquiries on a real-estate post). COMPLETELY OMIT unrelated Sponsored ads or off-topic posts (e.g., software/SaaS ads like ElevenLabs, home appliances/Black Friday retail like Raneen, cars, phones, jobs, courses, food).`;

function isQuotaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes('429') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.toLowerCase().includes('quota')
  );
}

function isTransientAvailabilityError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes('503') ||
    msg.includes('unavailable') ||
    msg.includes('high demand') ||
    msg.includes('overloaded') ||
    msg.includes('500') ||
    msg.includes('502') ||
    msg.includes('504') ||
    msg.includes('econnreset') ||
    msg.includes('etimedout') ||
    msg.includes('fetch failed')
  );
}

function isAuthOrBadRequestError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes('400') ||
    msg.includes('403') ||
    msg.includes('API_KEY_INVALID') ||
    msg.includes('PERMISSION_DENIED')
  );
}

async function generateWithModel(model: string, promptText: string): Promise<string> {
  const ai = getGeminiClient();
  let lastError: unknown;
  const backoffMs = [700, 1600];

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents: promptText,
        config: {
          systemInstruction: SYSTEM_INSTRUCTION,
          responseMimeType: 'application/json',
          responseSchema: LEAD_SCHEMA,
          thinkingConfig: {
            thinkingLevel: ThinkingLevel.LOW,
          },
        },
      });
      return response.text ?? '{"commentsDetectedCount":0,"leads":[]}';
    } catch (err) {
      lastError = err;
      if (isAuthOrBadRequestError(err) || isQuotaError(err)) {
        throw err;
      }
      if (!isTransientAvailabilityError(err) || attempt >= backoffMs.length) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, backoffMs[attempt]));
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error('Gemini lead extraction request failed.');
}

async function callGeminiWithRetry(promptText: string): Promise<string> {
  const models = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'];
  let lastError: unknown;

  for (const model of models) {
    try {
      return await generateWithModel(model, promptText);
    } catch (err) {
      lastError = err;
      if (isAuthOrBadRequestError(err)) {
        throw err;
      }
      if (!isQuotaError(err) && !isTransientAvailabilityError(err)) {
        throw err;
      }
      // On 429 RESOURCE_EXHAUSTED or 503 UNAVAILABLE / high demand, fail over to next valid model
    }
  }

  if (isQuotaError(lastError)) {
    throw new Error(
      'Daily free-tier Gemini API quota exceeded (429). Please retry after quota resets or attach a billing-enabled Gemini API key in Settings > Secrets.'
    );
  }

  if (isTransientAvailabilityError(lastError)) {
    throw new Error(
      'Gemini AI is temporarily busy due to high demand (503). Please wait a few seconds and try again.'
    );
  }

  throw lastError instanceof Error
    ? lastError
    : new Error('Gemini lead extraction request failed.');
}

export async function extractLeadsFromInput(params: {
  groupId: string;
  groupName: string;
  postContext?: string;
  postUrl?: string;
  rawText?: string;
  comments?: CommentInputItem[];
  sourceMethod: SourceMethod;
}): Promise<{
  commentsProcessed: number;
  leads: LeadRecord[];
}> {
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

  const inputPayload =
    structuredComments.length > 0
      ? JSON.stringify(
          structuredComments.slice(0, 80).map((c, idx) => ({
            index: idx + 1,
            recordKind: c.recordKind || 'comment',
            authorName: c.authorName || 'Facebook Member',
            timestamp: c.timestamp || 'Recent',
            postContext: c.postContext || params.postContext || '',
            commentText: c.text,
          })),
          null,
          2
        )
      : rawText.slice(0, 28000);

  const prompt = `Facebook Group / Page: ${params.groupName}
Post Context (if provided): ${params.postContext?.trim() || 'Mixed El Shorouk Real Estate posts, ads, and comments'}

Input Data to Parse & Analyze:
${inputPayload}`;

  const rawJson = await callGeminiWithRetry(prompt);

  let parsed: {
    commentsDetectedCount?: number;
    leads?: RawExtractedLead[];
  };
  try {
    parsed = JSON.parse(rawJson.trim()) as {
      commentsDetectedCount?: number;
      leads?: RawExtractedLead[];
    };
  } catch {
    throw new Error('Lead extractor returned malformed JSON. Please retry.');
  }

  const extractedList = Array.isArray(parsed.leads) ? parsed.leads : [];
  const now = new Date().toISOString();

  const normalizedLeads: LeadRecord[] = extractedList
    .filter((item) => typeof item.rawComment === 'string' && item.rawComment.trim().length > 0)
    .map((item, idx): LeadRecord => {
      const commentText = item.rawComment!.trim();
      const regexPhones = extractEgyptianPhones(commentText);
      const aiPhones = Array.isArray(item.phoneNumbers)
        ? item.phoneNumbers.flatMap((p) => extractEgyptianPhones(String(p)))
        : [];
      const mergedPhones = Array.from(new Set([...regexPhones, ...aiPhones]));

      const byIndex =
        typeof item.inputIndex === 'number' &&
        Number.isInteger(item.inputIndex) &&
        item.inputIndex >= 1 &&
        item.inputIndex <= structuredComments.length
          ? structuredComments[item.inputIndex - 1]
          : undefined;
      const byExactText = !byIndex
        ? structuredComments.find(
            (c) =>
              c.text.trim().toLowerCase() === commentText.toLowerCase() ||
              commentText.toLowerCase().includes(c.text.trim().slice(0, 60).toLowerCase())
          )
        : undefined;
      const matchedInput = byIndex ?? byExactText ?? structuredComments[idx];

      const recordKind: 'comment' | 'page_ad' =
        matchedInput?.recordKind === 'page_ad' ? 'page_ad' : 'comment';
      const intent = normalizeEnum(
        item.intent,
        VALID_INTENTS,
        recordKind === 'page_ad' ? 'Seller / Owner' : 'Buyer'
      );
      const isBroker =
        recordKind === 'page_ad'
          ? false
          : Boolean(item.isBrokerOrSpam) || intent === 'Broker / Spam';

      const temperature = normalizeEnum(
        item.temperature,
        VALID_TEMPS,
        mergedPhones.length > 0 ? 'Hot' : 'Warm'
      );

      const resolvedPostUrl =
        cleanFacebookPostOrCommentUrl(matchedInput?.postUrl) || fallbackPostUrl;
      const resolvedCommentUrl =
        cleanFacebookPostOrCommentUrl(matchedInput?.commentUrl) || '';

      return {
        id: `lead_${crypto.randomUUID().slice(0, 10)}`,
        groupId: params.groupId,
        groupName: params.groupName,
        authorName: (item.authorName || matchedInput?.authorName || 'Facebook Member').trim(),
        authorProfileUrl: matchedInput?.authorProfileUrl || '',
        rawComment: commentText,
        postContext: (
          matchedInput?.postContext ||
          params.postContext ||
          ''
        ).trim(),
        postUrl: resolvedPostUrl,
        commentUrl: resolvedCommentUrl,
        commentTimestamp: (
          item.commentTimestamp ||
          matchedInput?.timestamp ||
          'Recent'
        ).trim(),
        intent,
        temperature,
        propertyType: normalizeEnum(
          item.propertyType,
          VALID_PROPERTY_TYPES,
          'Unspecified'
        ),
        district: (item.district || 'El Shorouk General (الشروق عام)').trim(),
        budgetText: (item.budgetText || 'Not stated').trim(),
        budgetMinEgp:
          typeof item.budgetMinEgp === 'number' && Number.isFinite(item.budgetMinEgp)
            ? item.budgetMinEgp
            : null,
        budgetMaxEgp:
          typeof item.budgetMaxEgp === 'number' && Number.isFinite(item.budgetMaxEgp)
            ? item.budgetMaxEgp
            : null,
        areaSqm: (item.areaSqm || 'Not stated').trim(),
        paymentPreference: normalizeEnum(
          item.paymentPreference,
          VALID_PAYMENTS,
          'Unspecified'
        ),
        phoneNumbers: mergedPhones,
        contactChannel: (
          item.contactChannel ||
          (mergedPhones.length > 0 ? 'Phone in comment' : 'Reply on comment')
        ).trim(),
        urgencySignal: (item.urgencySignal || 'Active group inquiry').trim(),
        aiSummary: (item.aiSummary || commentText).trim(),
        suggestedReply: (
          item.suggestedReply ||
          'أهلاً بحضرتك، متاح لدينا خيارات مناسبة في مدينة الشروق. ممكن رقم الواتساب لإرسال التفاصيل والصور؟'
        ).trim(),
        isBrokerOrSpam: isBroker,
        recordKind,
        status: isBroker ? 'Ignored' : 'New',
        brokerNotes: '',
        sourceMethod: params.sourceMethod,
        extractedAt: now,
      };
    })
    .filter((lead) =>
      isRealEstateRelevant({
        authorName: lead.authorName,
        text: lead.rawComment,
        postContext: lead.postContext,
      })
    );

  const commentsProcessed = Math.max(
    structuredComments.length,
    parsed.commentsDetectedCount ?? 0,
    normalizedLeads.length
  );

  return {
    commentsProcessed,
    leads: normalizedLeads,
  };
}
