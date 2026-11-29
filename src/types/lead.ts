export type LeadIntent =
  | 'Buyer'
  | 'Renter'
  | 'Investor'
  | 'Seller / Owner'
  | 'Broker / Spam';

export type LeadTemperature = 'Hot' | 'Warm' | 'Cold';

export type LeadStatus =
  | 'New'
  | 'Contacted'
  | 'Viewing Scheduled'
  | 'Closed'
  | 'Ignored';

export type PropertyType =
  | 'Apartment'
  | 'Villa / Townhouse'
  | 'Duplex / Penthouse'
  | 'Commercial / Clinic'
  | 'Land'
  | 'Unspecified';

export type PaymentPreference =
  | 'Cash'
  | 'Installments'
  | 'Mortgage'
  | 'Rent Monthly'
  | 'Unspecified';

export type SourceMethod =
  | 'pasted_thread'
  | 'file_import'
  | 'facebook_graph_api';

export type ExtractionEngine = 'auto' | 'local' | 'gemini';

export type AutoSyncStatus = 'idle' | 'success' | 'error' | 'needs_connector';

export interface FacebookGroup {
  id: string;
  fbGroupId: string;
  name: string;
  url: string;
  focusDistricts: string[];
  notes: string;
  createdAt: string;
  lastSyncedAt: string | null;
  totalCommentsScanned: number;
  autoSyncEnabled: boolean;
  syncIntervalMinutes: number;
  todayOnly?: boolean;
  lastAutoSyncStatus: AutoSyncStatus;
  lastAutoSyncMessage: string;
}

export interface AutomationStatus {
  hasGeminiKey: boolean;
  hasLocalExtractor?: boolean;
  defaultEngine?: 'local' | 'gemini';
  hasFacebookCookie: boolean;
  hasApifyToken: boolean;
  hasFacebookToken: boolean;
  hasWebhookSecret: boolean;
}

export interface LeadRecord {
  id: string;
  groupId: string;
  groupName: string;
  authorName: string;
  authorProfileUrl: string;
  rawComment: string;
  postContext: string;
  postUrl: string;
  commentUrl: string;
  commentTimestamp: string;
  intent: LeadIntent;
  temperature: LeadTemperature;
  propertyType: PropertyType;
  district: string;
  budgetText: string;
  budgetMinEgp: number | null;
  budgetMaxEgp: number | null;
  areaSqm: string;
  paymentPreference: PaymentPreference;
  phoneNumbers: string[];
  contactChannel: string;
  urgencySignal: string;
  aiSummary: string;
  suggestedReply: string;
  isBrokerOrSpam: boolean;
  recordKind?: 'comment' | 'page_ad';
  status: LeadStatus;
  brokerNotes: string;
  sourceMethod: SourceMethod;
  extractedAt: string;
}

export interface ExtractionBatch {
  id: string;
  groupId: string;
  groupName: string;
  sourceMethod: SourceMethod;
  engineUsed?: 'local' | 'gemini';
  commentsProcessed: number;
  leadsFound: number;
  hotLeadsFound: number;
  brokersFiltered: number;
  createdAt: string;
}

export interface WorkspacePayload {
  groups: FacebookGroup[];
  leads: LeadRecord[];
  batches: ExtractionBatch[];
}

export interface CommentInputItem {
  authorName?: string;
  authorProfileUrl?: string;
  text: string;
  timestamp?: string;
  createdAtIso?: string;
  recordKind?: 'comment' | 'page_ad';
  postContext?: string;
  postUrl?: string;
  commentUrl?: string;
}
