import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  MessageCircle,
  Phone,
  Trash2,
  X,
} from 'lucide-react';
import type { LeadRecord, LeadStatus } from '../types/lead';

interface LeadInspectorDrawerProps {
  lead: LeadRecord | null;
  groupUrl?: string;
  onClose: () => void;
  onUpdateLead: (
    leadId: string,
    patch: {
      status?: LeadStatus;
      brokerNotes?: string;
      phoneText?: string;
      postUrl?: string;
    }
  ) => Promise<void>;
  onDeleteLead: (leadId: string) => Promise<void>;
}

const STATUS_OPTIONS: LeadStatus[] = [
  'New',
  'Contacted',
  'Viewing Scheduled',
  'Closed',
  'Ignored',
];

function formatWhatsAppPhone(rawPhone: string): string {
  const digits = rawPhone.replace(/\D/g, '');
  if (digits.startsWith('20') && digits.length === 12) return digits;
  if (digits.startsWith('0') && digits.length === 11) return `2${digits}`;
  return `2${digits}`;
}

function buildWhatsAppTemplate(lead: LeadRecord): string {
  const namePart =
    lead.authorName && lead.authorName !== 'Facebook Member'
      ? ` ${lead.authorName}`
      : '';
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

function getSafeHttpUrl(raw?: string): string | null {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export const LeadInspectorDrawer: React.FC<LeadInspectorDrawerProps> = ({
  lead,
  groupUrl,
  onClose,
  onUpdateLead,
  onDeleteLead,
}) => {
  const [notes, setNotes] = useState('');
  const [phoneInput, setPhoneInput] = useState('');
  const [postUrlInput, setPostUrlInput] = useState('');
  const [whatsappMessage, setWhatsappMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const [copiedReply, setCopiedReply] = useState(false);

  useEffect(() => {
    if (lead) {
      setNotes(lead.brokerNotes || '');
      setPhoneInput(lead.phoneNumbers.join(', '));
      setPostUrlInput(lead.postUrl || '');
      setWhatsappMessage(buildWhatsAppTemplate(lead));
      setCopiedReply(false);
    }
  }, [lead]);

  if (!lead) return null;

  const handleCopyReply = async () => {
    try {
      const textToCopy =
        lead.phoneNumbers.length > 0 ? whatsappMessage : lead.suggestedReply;
      await navigator.clipboard.writeText(textToCopy);
      setCopiedReply(true);
      setTimeout(() => setCopiedReply(false), 1800);
    } catch {
      // Clipboard may be blocked in restricted contexts
    }
  };

  const handleSaveDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onUpdateLead(lead.id, {
        brokerNotes: notes,
        phoneText: phoneInput,
        postUrl: postUrlInput,
      });
    } finally {
      setSaving(false);
    }
  };

  const safePostUrl = getSafeHttpUrl(lead.postUrl);
  const safeCommentUrl = getSafeHttpUrl(lead.commentUrl);
  const safeGroupUrl = getSafeHttpUrl(groupUrl);
  const verificationUrl = safePostUrl || safeCommentUrl || safeGroupUrl;
  const verificationLabel = safePostUrl
    ? 'Verify Original Ad / Post'
    : safeCommentUrl
      ? 'Verify Comment on Facebook'
      : 'Open Facebook Group';

  const primaryPhone = lead.phoneNumbers[0] || '';
  const whatsappUrl = primaryPhone
    ? `https://wa.me/${formatWhatsAppPhone(primaryPhone)}?text=${encodeURIComponent(
        whatsappMessage
      )}`
    : null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-900/30"
      role="dialog"
      aria-modal="true"
      aria-labelledby="inspector-lead-name"
    >
      <div className="flex h-full w-full max-w-xl flex-col border-l border-slate-200 bg-white shadow-2xl">
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-6 py-4">
          <div className="min-w-0">
            <h2
              id="inspector-lead-name"
              className="truncate text-lg font-semibold text-slate-900"
              dir="auto"
            >
              {lead.authorName}
            </h2>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <span>{lead.intent}</span>
              <span aria-hidden="true">·</span>
              <span>{lead.temperature} Priority</span>
              <span aria-hidden="true">·</span>
              <span className="truncate" dir="auto">
                {lead.groupName}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900"
            aria-label="Close lead inspector"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-6 overflow-y-auto p-6">
          {/* Status Segmented Control */}
          <div>
            <span className="mb-2 block text-xs font-medium text-slate-500">
              Pipeline Status
            </span>
            <div className="flex flex-wrap gap-1.5">
              {STATUS_OPTIONS.map((statusOption) => {
                const active = lead.status === statusOption;
                return (
                  <button
                    key={statusOption}
                    type="button"
                    onClick={() => onUpdateLead(lead.id, { status: statusOption })}
                    className={`rounded-md border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      active
                        ? 'border-[#0F766E] bg-[#0F766E] text-white'
                        : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-slate-300 hover:bg-white'
                    }`}
                  >
                    {statusOption}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Direct Contact Actions */}
          {lead.phoneNumbers.length > 0 && (
            <div className="flex flex-wrap items-center gap-2.5 border-y border-slate-200 py-4">
              {lead.phoneNumbers.map((phone) => (
                <a
                  key={phone}
                  href={`tel:${phone}`}
                  className="font-mono-tabular inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
                >
                  <Phone className="h-3.5 w-3.5 text-[#0F766E]" />
                  {phone}
                </a>
              ))}
              {whatsappUrl && (
                <a
                  href={whatsappUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F766E] px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-[#0D655E] whitespace-nowrap shrink-0"
                >
                  <MessageCircle className="h-3.5 w-3.5" />
                  Message on WhatsApp
                </a>
              )}
            </div>
          )}

          {/* Extracted Real Estate Parameters */}
          <div className="grid grid-cols-2 gap-x-6 gap-y-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4 text-sm">
            <div>
              <div className="text-xs text-slate-500">El Shorouk District</div>
              <div className="mt-0.5 font-medium text-slate-900" dir="auto">
                {lead.district}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Property Type</div>
              <div className="mt-0.5 font-medium text-slate-900">
                {lead.propertyType}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Budget / Price</div>
              <div className="font-mono-tabular mt-0.5 font-medium text-slate-900">
                {lead.budgetText}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Target Area</div>
              <div className="font-mono-tabular mt-0.5 font-medium text-slate-900">
                {lead.areaSqm}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Payment Preference</div>
              <div className="mt-0.5 font-medium text-slate-900">
                {lead.paymentPreference}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Contact Channel</div>
              <div className="mt-0.5 font-medium text-slate-900">
                {lead.contactChannel}
              </div>
            </div>
            <div className="col-span-2 border-t border-slate-200 pt-3">
              <div className="text-xs text-slate-500">Key Signal</div>
              <div className="mt-0.5 text-sm text-slate-800">
                {lead.urgencySignal}
              </div>
            </div>
          </div>

          {/* Original Facebook Comment & Ad Link Verification */}
          <div>
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
              <span>Original Facebook Comment</span>
              <div className="flex items-center gap-3">
                <span className="font-mono-tabular">{lead.commentTimestamp}</span>
                {verificationUrl && (
                  <a
                    href={verificationUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-medium text-[#0F766E] hover:underline"
                  >
                    {verificationLabel}
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            </div>
            <div
              dir="auto"
              className="rounded-xl border border-slate-200 bg-white p-4 text-sm leading-relaxed text-slate-900"
            >
              {lead.rawComment}
            </div>
            {lead.postContext && (
              <p dir="auto" className="mt-2 text-xs text-slate-500">
                Post context: {lead.postContext}
              </p>
            )}
            {(safePostUrl || (safeCommentUrl && safeCommentUrl !== safePostUrl)) && (
              <div className="mt-2 flex flex-wrap items-center gap-3 text-xs">
                {safePostUrl && (
                  <a
                    href={safePostUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-slate-600 hover:text-[#0F766E] hover:underline"
                  >
                    <ExternalLink className="h-3 w-3" />
                    <span className="max-w-[360px] truncate">{safePostUrl}</span>
                  </a>
                )}
                {safeCommentUrl && safeCommentUrl !== safePostUrl && (
                  <a
                    href={safeCommentUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-medium text-[#0F766E] hover:underline"
                  >
                    <ExternalLink className="h-3 w-3" />
                    Direct Comment Link
                  </a>
                )}
              </div>
            )}
          </div>

          {/* Pre-Filled WhatsApp / Egyptian Arabic Follow-up */}
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-xs font-medium text-slate-600">
                {lead.phoneNumbers.length > 0
                  ? 'Pre-filled WhatsApp Message Template'
                  : 'Suggested Egyptian Arabic Reply'}
              </span>
              <div className="flex items-center gap-3">
                {lead.phoneNumbers.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setWhatsappMessage(buildWhatsAppTemplate(lead))}
                    className="text-xs font-medium text-slate-500 hover:text-slate-800"
                  >
                    Reset
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleCopyReply}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-[#0F766E] hover:underline"
                >
                  {copiedReply ? (
                    <>
                      <Check className="h-3.5 w-3.5" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      Copy Message
                    </>
                  )}
                </button>
              </div>
            </div>
            {lead.phoneNumbers.length > 0 ? (
              <textarea
                rows={4}
                dir="auto"
                aria-label="Pre-filled WhatsApp message template"
                value={whatsappMessage}
                onChange={(e) => setWhatsappMessage(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-sm leading-relaxed text-slate-800 focus:border-[#0F766E] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#0F766E]/20"
              />
            ) : (
              <div
                dir="auto"
                className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm leading-relaxed text-slate-800"
              >
                {lead.suggestedReply}
              </div>
            )}
          </div>

          {/* Editable Notes & Phone Override */}
          <form onSubmit={handleSaveDetails} className="space-y-4 border-t border-slate-200 pt-5">
            <div>
              <label
                htmlFor="inspector-phone-input"
                className="mb-1.5 block text-xs font-medium text-slate-600"
              >
                Phone Numbers (Egyptian Mobile)
              </label>
              <input
                id="inspector-phone-input"
                type="text"
                value={phoneInput}
                onChange={(e) => setPhoneInput(e.target.value)}
                placeholder="e.g., 01012345678"
                className="font-mono-tabular w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none focus:ring-2 focus:ring-[#0F766E]/20"
              />
            </div>

            <div>
              <label
                htmlFor="inspector-post-url-input"
                className="mb-1.5 block text-xs font-medium text-slate-600"
              >
                Original Ad / Post Link
              </label>
              <input
                id="inspector-post-url-input"
                type="url"
                value={postUrlInput}
                onChange={(e) => setPostUrlInput(e.target.value)}
                placeholder="https://www.facebook.com/groups/.../posts/..."
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none focus:ring-2 focus:ring-[#0F766E]/20"
              />
            </div>

            <div>
              <label
                htmlFor="inspector-broker-notes"
                className="mb-1.5 block text-xs font-medium text-slate-600"
              >
                Broker Follow-Up Notes
              </label>
              <textarea
                id="inspector-broker-notes"
                rows={3}
                dir="auto"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Record call outcome, offered units, or scheduled viewing date in El Shorouk..."
                className="w-full rounded-lg border border-slate-300 bg-white p-3 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none focus:ring-2 focus:ring-[#0F766E]/20"
              />
            </div>

            <div className="flex items-center justify-between pt-1">
              <button
                type="button"
                onClick={() => onDeleteLead(lead.id)}
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium text-red-600 transition-colors hover:bg-red-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Delete Lead
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-slate-800 disabled:opacity-60"
              >
                {saving ? 'Saving...' : 'Save Notes'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};
