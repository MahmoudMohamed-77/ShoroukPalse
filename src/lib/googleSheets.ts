import { getApp, getApps, initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import type { LeadRecord } from '../types/lead';
import {
  buildMessengerTemplate,
  buildPreparedMessengerUrl,
  buildWhatsAppReadyLink,
  buildWhatsAppTemplate,
  resolveFacebookLinks,
} from './messenger';

export const GOOGLE_SHEETS_SCOPES = [
  'https://www.googleapis.com/auth/spreadsheets',
];

const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
const auth = getAuth(app);

const provider = new GoogleAuthProvider();
for (const scope of GOOGLE_SHEETS_SCOPES) {
  provider.addScope(scope);
}
provider.setCustomParameters({ prompt: 'select_account' });

// Stored strictly in memory (never localStorage or sessionStorage)
let cachedAccessToken: string | null = null;
let cachedAuthMode: 'firebase' | 'gis' | null = null;
let isSigningIn = false;

interface GisTokenResponse {
  access_token?: string;
  error?: string;
  error_description?: string;
}

interface GisTokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: string }) => void;
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        oauth2?: {
          initTokenClient: (config: {
            client_id: string;
            scope: string;
            callback: (response: GisTokenResponse) => void;
            error_callback?: (error: { type?: string; message?: string }) => void;
          }) => GisTokenClient;
        };
      };
    };
  }
}

let gisScriptPromise: Promise<void> | null = null;

export function preloadGoogleIdentityServices(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  if (gisScriptPromise) return gisScriptPromise;

  gisScriptPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://accounts.google.com/gsi/client"]'
    );
    if (existing) {
      if (window.google?.accounts?.oauth2) {
        resolve();
        return;
      }
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener(
        'error',
        () => reject(new Error('Failed to load Google Identity Services.')),
        { once: true }
      );
      return;
    }

    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      gisScriptPromise = null;
      reject(new Error('Failed to load Google Identity Services.'));
    };
    document.head.appendChild(script);
  });

  return gisScriptPromise;
}

export class GoogleAuthExpiredError extends Error {
  constructor(
    message = 'Your Google Sheets session expired. Please sign in again.'
  ) {
    super(message);
    this.name = 'GoogleAuthExpiredError';
  }
}

export class GooglePopupAuthError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'GooglePopupAuthError';
    this.code = code;
  }
}

export function initGoogleSheetsAuth(
  onUserChange: (user: User | null) => void
): () => void {
  return onAuthStateChanged(auth, (user) => {
    if (!user && cachedAuthMode === 'firebase' && !isSigningIn) {
      cachedAccessToken = null;
      cachedAuthMode = null;
    }
    onUserChange(user);
  });
}

export function getGoogleAccessToken(): string | null {
  return cachedAccessToken;
}

export function getGoogleAuthMode(): 'firebase' | 'gis' | null {
  return cachedAuthMode;
}

export function clearGoogleAccessToken(): void {
  cachedAccessToken = null;
  cachedAuthMode = null;
}

export async function signInWithGoogleSheets(): Promise<{
  user: User | null;
  accessToken: string;
  mode: 'firebase';
}> {
  if (isSigningIn) {
    throw new GooglePopupAuthError(
      'auth/cancelled-popup-request',
      'A Google Sign-In popup is already in progress. Please finish or close it first.'
    );
  }

  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    const token = credential?.accessToken ?? null;
    if (!token) {
      throw new Error(
        'Google Sign-In succeeded, but no Google Sheets access token was returned. Please try again and allow spreadsheet access.'
      );
    }
    cachedAccessToken = token;
    cachedAuthMode = 'firebase';
    return { user: result.user, accessToken: token, mode: 'firebase' };
  } catch (err: unknown) {
    const code =
      typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      typeof (err as { code?: unknown }).code === 'string'
        ? (err as { code: string }).code
        : '';

    if (code === 'auth/popup-closed-by-user') {
      throw new GooglePopupAuthError(
        code,
        'The Google Sign-In popup closed before finishing. Inside the preview iframe, your browser may close or isolate cross-origin popups—try "Direct Google Auth" below or open the app in a new tab.'
      );
    }
    if (code === 'auth/popup-blocked') {
      throw new GooglePopupAuthError(
        code,
        'Your browser blocked the Google Sign-In popup. Allow popups for this site, try "Direct Google Auth" below, or open the app in a new tab.'
      );
    }
    if (code === 'auth/cancelled-popup-request') {
      throw new GooglePopupAuthError(
        code,
        'Sign-in was interrupted by another popup request. Please try again.'
      );
    }
    if (code === 'auth/unauthorized-domain') {
      throw new GooglePopupAuthError(
        code,
        'This preview domain is not authorized for Firebase popup sign-in. Try "Direct Google Auth" below or open the app in a new tab.'
      );
    }
    throw err;
  } finally {
    isSigningIn = false;
  }
}

export async function signInWithGoogleIdentityToken(): Promise<{
  accessToken: string;
  mode: 'gis';
}> {
  const clientId = (firebaseConfig as { oAuthClientId?: string }).oAuthClientId;
  if (!clientId) {
    throw new Error('Google OAuth Client ID is not configured.');
  }

  await preloadGoogleIdentityServices();
  const oauth2 = window.google?.accounts?.oauth2;
  if (!oauth2) {
    throw new Error(
      'Google Identity Services did not initialize. Please disable any script blocker or open the app in a new tab.'
    );
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const tokenClient = oauth2.initTokenClient({
      client_id: clientId,
      scope: GOOGLE_SHEETS_SCOPES.join(' '),
      callback: (response) => {
        if (settled) return;
        settled = true;
        if (response.error || !response.access_token) {
          reject(
            new GooglePopupAuthError(
              response.error || 'gis_error',
              response.error_description ||
                response.error ||
                'Google authorization did not return an access token.'
            )
          );
          return;
        }
        cachedAccessToken = response.access_token;
        cachedAuthMode = 'gis';
        resolve({ accessToken: response.access_token, mode: 'gis' });
      },
      error_callback: (err) => {
        if (settled) return;
        settled = true;
        const type = err?.type || 'popup_failed';
        reject(
          new GooglePopupAuthError(
            type,
            type === 'popup_closed'
              ? 'Google authorization popup was closed before finishing. If your browser blocks popups inside the preview iframe, click "Open App in New Tab" below.'
              : type === 'popup_failed_to_open'
                ? 'Browser blocked the Google authorization popup. Please allow popups or open the app in a new tab.'
                : err?.message || 'Google authorization failed.'
          )
        );
      },
    });

    tokenClient.requestAccessToken({ prompt: 'consent' });
  });
}

export async function signOutGoogleSheets(): Promise<void> {
  cachedAccessToken = null;
  cachedAuthMode = null;
  if (auth.currentUser) {
    await signOut(auth);
  }
}

function safeSheetText(value: unknown): string {
  const str = String(value ?? '');
  return /^[=+\-@]/.test(str) ? `'${str}` : str;
}

function buildHyperlinkFormula(url: string, label: string): string {
  const cleanUrl = url.replace(/"/g, '%22');
  const cleanLabel = label.replace(/"/g, "'");
  return `=HYPERLINK("${cleanUrl}", "${cleanLabel}")`;
}

export interface ExportGoogleSheetResult {
  spreadsheetId: string;
  spreadsheetUrl: string;
  title: string;
  sheetTitle: string;
  rowCount: number;
}

export async function exportLeadsToGoogleSheet(params: {
  accessToken: string;
  leads: LeadRecord[];
  groupUrlById: Map<string, string>;
  appBaseUrl: string;
  filterLabel: string;
}): Promise<ExportGoogleSheetResult> {
  const { accessToken, leads, groupUrlById, appBaseUrl, filterLabel } = params;
  const dateStamp = new Date().toISOString().slice(0, 10);
  const spreadsheetTitle = `ShoroukPulse Leads (${filterLabel}) - ${dateStamp}`;

  // 1. Create the spreadsheet
  const createRes = await fetch('https://sheets.googleapis.com/v4/spreadsheets', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      properties: {
        title: spreadsheetTitle,
      },
    }),
  });

  if (createRes.status === 401) {
    clearGoogleAccessToken();
    throw new GoogleAuthExpiredError();
  }
  if (!createRes.ok) {
    const errText = await createRes.text();
    throw new Error(
      `Failed to create Google Sheet (${createRes.status}): ${errText || createRes.statusText}`
    );
  }

  const created = (await createRes.json()) as {
    spreadsheetId: string;
    spreadsheetUrl: string;
    sheets?: Array<{
      properties?: {
        sheetId?: number;
        title?: string;
      };
    }>;
  };

  const spreadsheetId = created.spreadsheetId;
  const firstSheet = created.sheets?.[0]?.properties;
  const sheetTitle = firstSheet?.title || 'Sheet1';
  const sheetId = typeof firstSheet?.sheetId === 'number' ? firstSheet.sheetId : 0;

  // 2. Build headers & filtered lead rows with ready WhatsApp + Messenger copy & links
  const headers = [
    'Lead Name',
    'Facebook Group',
    'Intent',
    'Temperature',
    'Status',
    'El Shorouk District',
    'Property Type',
    'Budget',
    'Area',
    'Payment',
    'Phone Numbers',
    'WhatsApp Message',
    'WhatsApp Ready Link',
    'Click to WhatsApp',
    'Messenger Message',
    'Messenger Ready Link',
    'Outreach Prep Link',
    'Post / Ad Link',
    'Comment Link',
    'AI Summary',
    'Original Comment',
    'Extracted At',
  ];

  const rows = leads.map((lead) => {
    const whatsappMsg = buildWhatsAppTemplate(lead);
    const whatsappReadyLink = buildWhatsAppReadyLink(
      lead.phoneNumbers[0],
      whatsappMsg
    );
    const messengerMsg = buildMessengerTemplate(lead);
    const messengerReadyLink =
      buildPreparedMessengerUrl(lead.authorProfileUrl, messengerMsg) || '';
    const prepLink = `${appBaseUrl}/?prepareLead=${encodeURIComponent(lead.id)}`;
    const fbLinks = resolveFacebookLinks(lead, groupUrlById.get(lead.groupId));

    return [
      safeSheetText(lead.authorName),
      safeSheetText(lead.groupName),
      safeSheetText(lead.intent),
      safeSheetText(lead.temperature),
      safeSheetText(lead.status),
      safeSheetText(lead.district),
      safeSheetText(lead.propertyType),
      safeSheetText(lead.budgetText),
      safeSheetText(lead.areaSqm),
      safeSheetText(lead.paymentPreference),
      safeSheetText(lead.phoneNumbers.join(' / ')),
      safeSheetText(whatsappMsg),
      whatsappReadyLink,
      buildHyperlinkFormula(
        whatsappReadyLink,
        lead.phoneNumbers.length > 0 ? 'Open WhatsApp' : 'WhatsApp Share Link'
      ),
      safeSheetText(messengerMsg),
      messengerReadyLink,
      prepLink,
      fbLinks.adOrPostUrl || '',
      fbLinks.commentDirectUrl || fbLinks.adOrPostUrl || '',
      safeSheetText(lead.aiSummary),
      safeSheetText(lead.rawComment),
      safeSheetText(lead.extractedAt),
    ];
  });

  const values = [headers, ...rows];
  const range = `${sheetTitle}!A1`;

  // 3. Populate values using actual sheet title from metadata
  const updateRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      spreadsheetId
    )}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`,
    {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        range,
        majorDimension: 'ROWS',
        values,
      }),
    }
  );

  if (updateRes.status === 401) {
    clearGoogleAccessToken();
    throw new GoogleAuthExpiredError();
  }
  if (!updateRes.ok) {
    const errText = await updateRes.text();
    throw new Error(
      `Failed to write rows to Google Sheet (${updateRes.status}): ${errText || updateRes.statusText}`
    );
  }

  // 4. Format header row + freeze row 1 + auto-resize columns (non-fatal if styling fails)
  try {
    await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
        spreadsheetId
      )}:batchUpdate`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          requests: [
            {
              updateSheetProperties: {
                properties: {
                  sheetId,
                  gridProperties: {
                    frozenRowCount: 1,
                  },
                },
                fields: 'gridProperties.frozenRowCount',
              },
            },
            {
              repeatCell: {
                range: {
                  sheetId,
                  startRowIndex: 0,
                  endRowIndex: 1,
                  startColumnIndex: 0,
                  endColumnIndex: headers.length,
                },
                cell: {
                  userEnteredFormat: {
                    backgroundColor: {
                      red: 15 / 255,
                      green: 118 / 255,
                      blue: 110 / 255,
                    },
                    textFormat: {
                      foregroundColor: { red: 1, green: 1, blue: 1 },
                      bold: true,
                    },
                  },
                },
                fields: 'userEnteredFormat(backgroundColor,textFormat)',
              },
            },
            {
              autoResizeDimensions: {
                dimensions: {
                  sheetId,
                  dimension: 'COLUMNS',
                  startIndex: 0,
                  endIndex: headers.length,
                },
              },
            },
          ],
        }),
      }
    );
  } catch {
    // Styling is best-effort; data has already been written
  }

  return {
    spreadsheetId,
    spreadsheetUrl:
      created.spreadsheetUrl ||
      `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`,
    title: spreadsheetTitle,
    sheetTitle,
    rowCount: leads.length,
  };
}
