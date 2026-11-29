import React, { useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  FileSpreadsheet,
  KeyRound,
  Loader2,
  LogOut,
  X,
} from 'lucide-react';
import {
  clearGoogleAccessToken,
  exportLeadsToGoogleSheet,
  getGoogleAccessToken,
  getGoogleAuthMode,
  GoogleAuthExpiredError,
  GooglePopupAuthError,
  initGoogleSheetsAuth,
  preloadGoogleIdentityServices,
  signInWithGoogleIdentityToken,
  signInWithGoogleSheets,
  signOutGoogleSheets,
  type ExportGoogleSheetResult,
} from '../lib/googleSheets';
import type { LeadRecord } from '../types/lead';

interface GoogleSheetsExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  leads: LeadRecord[];
  groupUrlById: Map<string, string>;
  filterSummaryText: string;
  exportCsvUrl: string;
  exportQueryString: string;
}

export const GoogleSheetsExportModal: React.FC<
  GoogleSheetsExportModalProps
> = ({
  isOpen,
  onClose,
  leads,
  groupUrlById,
  filterSummaryText,
  exportCsvUrl,
  exportQueryString,
}) => {
  const [user, setUser] = useState<User | null>(null);
  const [hasToken, setHasToken] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [signingInGis, setSigningInGis] = useState(false);
  const [showFallbackHelp, setShowFallbackHelp] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ExportGoogleSheetResult | null>(null);

  const isInIframe = useMemo(() => {
    if (typeof window === 'undefined') return false;
    try {
      return window.self !== window.top;
    } catch {
      return true;
    }
  }, []);

  const newTabExportUrl = useMemo(() => {
    if (typeof window === 'undefined') return '/';
    const params = new URLSearchParams(exportQueryString);
    params.set('openSheetsExport', '1');
    return `${window.location.origin}${window.location.pathname}?${params.toString()}`;
  }, [exportQueryString]);

  useEffect(() => {
    const unsubscribe = initGoogleSheetsAuth((nextUser) => {
      setUser(nextUser);
      setHasToken(Boolean(getGoogleAccessToken()));
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (isOpen) {
      setError(null);
      setResult(null);
      setShowFallbackHelp(false);
      setHasToken(Boolean(getGoogleAccessToken()));
      void preloadGoogleIdentityServices().catch(() => {});
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleGoogleSignIn = async () => {
    setSigningIn(true);
    setError(null);
    setShowFallbackHelp(false);
    try {
      await signInWithGoogleSheets();
      setHasToken(Boolean(getGoogleAccessToken()));
    } catch (err) {
      if (err instanceof GooglePopupAuthError) {
        setShowFallbackHelp(true);
      }
      setError(
        err instanceof Error
          ? err.message
          : 'Google Sign-In failed. Please try Direct Google Auth below or open the app in a new tab.'
      );
    } finally {
      setSigningIn(false);
    }
  };

  const handleGisSignIn = async () => {
    setSigningInGis(true);
    setError(null);
    try {
      await signInWithGoogleIdentityToken();
      setHasToken(Boolean(getGoogleAccessToken()));
      setShowFallbackHelp(false);
    } catch (err) {
      setShowFallbackHelp(true);
      setError(
        err instanceof Error
          ? err.message
          : 'Direct Google Sheets authorization failed.'
      );
    } finally {
      setSigningInGis(false);
    }
  };

  const handleSignOut = async () => {
    setError(null);
    setResult(null);
    setShowFallbackHelp(false);
    await signOutGoogleSheets();
    setHasToken(false);
  };

  const handleCreateSheet = async () => {
    const token = getGoogleAccessToken();
    if (!token) {
      setHasToken(false);
      setError('Please sign in with Google first to authorize Google Sheets.');
      return;
    }

    if (leads.length === 0) {
      setError(
        'There are no matching leads under your current filters to export.'
      );
      return;
    }

    setExporting(true);
    setError(null);
    setResult(null);

    try {
      const created = await exportLeadsToGoogleSheet({
        accessToken: token,
        leads,
        groupUrlById,
        appBaseUrl: window.location.origin,
        filterLabel: filterSummaryText,
      });
      setResult(created);
    } catch (err) {
      if (err instanceof GoogleAuthExpiredError) {
        clearGoogleAccessToken();
        setHasToken(false);
      }
      setError(
        err instanceof Error
          ? err.message
          : 'Failed to export leads to Google Sheets.'
      );
    } finally {
      setExporting(false);
    }
  };

  const authMode = getGoogleAuthMode();
  const isAuthorized = Boolean(hasToken && (user || authMode === 'gis'));

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="google-sheets-export-title"
    >
      <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#0F766E]/10 text-[#0F766E]">
              <FileSpreadsheet className="h-4 w-4" />
            </div>
            <div>
              <h2
                id="google-sheets-export-title"
                className="text-base font-semibold text-slate-900"
              >
                Export to Google Sheets
              </h2>
              <p className="text-xs text-slate-500">
                Includes ready Arabic WhatsApp &amp; Messenger messages and links
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
            aria-label="Close Google Sheets export dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-6">
          {/* Active Filter Confirmation Box */}
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-medium text-slate-500">
                  Active Pipeline Filters
                </div>
                <div className="mt-0.5 text-sm font-semibold text-slate-900">
                  {filterSummaryText}
                </div>
              </div>
              <div className="text-right">
                <div className="text-xs font-medium text-slate-500">
                  Leads Selected
                </div>
                <div className="font-mono-tabular mt-0.5 text-lg font-bold text-[#0F766E]">
                  {leads.length}
                </div>
              </div>
            </div>
            <p className="mt-2.5 text-xs text-slate-600">
              Columns exported: Lead info, budget, phone, ready WhatsApp message,{' '}
              <span className="font-medium text-slate-800">
                WhatsApp Ready Link
              </span>
              , clickable WhatsApp formula, ready Messenger message &amp; link, and
              Facebook post links.
            </p>
          </div>

          {error && (
            <div className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-3 text-xs leading-relaxed text-red-700">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {result ? (
            <div className="space-y-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4">
              <div className="flex items-start gap-2.5 text-emerald-900">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                <div>
                  <div className="text-sm font-semibold">
                    Google Sheet Created ({result.rowCount} leads)
                  </div>
                  <div className="mt-0.5 text-xs text-emerald-700">
                    {result.title}
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <a
                  href={result.spreadsheetUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F766E] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#0D655E]"
                >
                  Open Google Sheet
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
                <button
                  type="button"
                  onClick={() => setResult(null)}
                  className="rounded-lg border border-emerald-300 bg-white px-3 py-2 text-xs font-medium text-emerald-800 hover:bg-emerald-50"
                >
                  Export Another
                </button>
              </div>
            </div>
          ) : !isAuthorized ? (
            <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 text-center">
              <p className="text-xs text-slate-600">
                Sign in with your Google account to create a formatted Google Sheet
                directly in your Google Drive.
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={() => void handleGoogleSignIn()}
                  disabled={signingIn || signingInGis}
                  className="gsi-material-button inline-flex items-center gap-3 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-800 shadow-xs transition-colors hover:bg-slate-50 disabled:opacity-60"
                >
                  {signingIn ? (
                    <Loader2 className="h-4 w-4 animate-spin text-slate-600" />
                  ) : (
                    <svg
                      className="h-4 w-4 shrink-0"
                      viewBox="0 0 48 48"
                      aria-hidden="true"
                    >
                      <path
                        fill="#EA4335"
                        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                      />
                      <path
                        fill="#4285F4"
                        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                      />
                      <path
                        fill="#FBBC05"
                        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                      />
                      <path
                        fill="#34A853"
                        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                      />
                    </svg>
                  )}
                  <span>
                    {signingIn ? 'Connecting Google...' : 'Sign in with Google'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleGisSignIn()}
                  disabled={signingIn || signingInGis}
                  className="inline-flex items-center gap-2 rounded-lg border border-[#0F766E]/30 bg-[#0F766E]/10 px-3.5 py-2.5 text-xs font-semibold text-[#0F766E] transition-colors hover:bg-[#0F766E]/15 disabled:opacity-60"
                >
                  {signingInGis ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <KeyRound className="h-3.5 w-3.5" />
                  )}
                  {signingInGis ? 'Authorizing...' : 'Direct Google Auth'}
                </button>
              </div>

              {(showFallbackHelp || isInIframe) && (
                <div className="mt-2 space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-left text-[11px] text-slate-600">
                  <p>
                    {isInIframe
                      ? 'Running inside an embedded preview frame: if your browser closes or blocks the Google sign-in popup, try "Direct Google Auth" above, or open the workspace in its own browser tab (preserving your filters):'
                      : 'If your browser blocks the Google sign-in popup, try "Direct Google Auth" above or download the filtered CSV and import it into Google Sheets:'}
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    {isInIframe && (
                      <a
                        href={newTabExportUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-medium text-slate-800 hover:bg-slate-100"
                      >
                        <ExternalLink className="h-3 w-3 text-[#0F766E]" />
                        Open App in New Tab
                      </a>
                    )}
                    <a
                      href={exportCsvUrl}
                      className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-medium text-slate-800 hover:bg-slate-100"
                    >
                      <Download className="h-3 w-3 text-[#0F766E]" />
                      Download Filtered CSV ({leads.length})
                    </a>
                    <a
                      href="https://sheets.new"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-medium text-[#0F766E] hover:bg-slate-100"
                    >
                      Open Blank Google Sheet
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs">
                <div className="min-w-0">
                  <span className="text-slate-500">Signed in as </span>
                  <span className="font-semibold text-slate-900">
                    {user?.email ||
                      user?.displayName ||
                      'Google Sheets Authorized Account'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  className="inline-flex items-center gap-1 font-medium text-slate-600 hover:text-slate-900"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  Sign out
                </button>
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void handleCreateSheet()}
                  disabled={exporting || leads.length === 0}
                  className="inline-flex items-center gap-2 rounded-lg bg-[#0F766E] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#0D655E] disabled:opacity-60"
                >
                  {exporting ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Creating Google Sheet...
                    </>
                  ) : (
                    <>
                      <FileSpreadsheet className="h-3.5 w-3.5" />
                      Create Google Sheet ({leads.length} Leads)
                    </>
                  )}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
