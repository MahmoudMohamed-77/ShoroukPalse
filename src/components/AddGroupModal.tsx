import React, { useState } from 'react';
import { X } from 'lucide-react';
import type { FacebookGroup } from '../types/lead';

const DISTRICT_OPTIONS = [
  'Al-Burouj (البروج)',
  'Sodic East (سوديك ايست)',
  'El Patio Casa / Prime (الباتيو)',
  'Granda / Granda Life (جراندا)',
  'Cleopatra Palace (كليوباترا بالاس)',
  'Maadi View (معادي فيو)',
  'Dar Misr (دار مصر)',
  'Sakan Misr (سكن مصر)',
  'Ganna (جنة)',
  'West Shorouk (غرب الشروق)',
  'Districts 1–9 (الأحياء ١-٩)',
  'El Nadi & Panorama (منطقة النادي)',
];

interface AddGroupModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCreated: (group: FacebookGroup) => void;
}

export const AddGroupModal: React.FC<AddGroupModalProps> = ({
  isOpen,
  onClose,
  onCreated,
}) => {
  const [urlOrId, setUrlOrId] = useState('');
  const [name, setName] = useState('');
  const [notes, setNotes] = useState('');
  const [selectedDistricts, setSelectedDistricts] = useState<string[]>([
    'Al-Burouj (البروج)',
  ]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const toggleDistrict = (district: string) => {
    setSelectedDistricts((prev) =>
      prev.includes(district)
        ? prev.filter((item) => item !== district)
        : [...prev, district]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const res = await fetch('/api/groups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          urlOrId,
          name,
          focusDistricts: selectedDistricts,
          notes,
        }),
      });
      const data = (await res.json()) as { group?: FacebookGroup; error?: string };
      if (!res.ok || !data.group) {
        throw new Error(data.error || 'Could not add Facebook group.');
      }

      onCreated(data.group);
      setUrlOrId('');
      setName('');
      setNotes('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add group.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-group-title"
    >
      <div className="w-full max-w-xl rounded-xl border border-slate-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <h2 id="add-group-title" className="text-base font-semibold text-slate-900">
            Add El Shorouk Facebook Group
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900"
            aria-label="Close modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-5 p-6">
          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
              {error}
            </div>
          )}

          <div>
            <label
              htmlFor="fb-group-url"
              className="mb-1.5 block text-sm font-medium text-slate-700"
            >
              Facebook Group URL or Group ID
            </label>
            <input
              id="fb-group-url"
              type="text"
              required
              value={urlOrId}
              onChange={(e) => setUrlOrId(e.target.value)}
              placeholder="https://www.facebook.com/groups/shorouk.realestate"
              className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#0F766E] focus:outline-none focus:ring-2 focus:ring-[#0F766E]/20"
            />
          </div>

          <div>
            <label
              htmlFor="fb-group-name"
              className="mb-1.5 block text-sm font-medium text-slate-700"
            >
              Group Display Name
            </label>
            <input
              id="fb-group-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g., جروب عقارات الشروق والحي الخامس"
              dir="auto"
              className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#0F766E] focus:outline-none focus:ring-2 focus:ring-[#0F766E]/20"
            />
          </div>

          <div>
            <span className="mb-2 block text-sm font-medium text-slate-700">
              Target El Shorouk Micro-Locations
            </span>
            <div className="flex flex-wrap gap-2">
              {DISTRICT_OPTIONS.map((district) => {
                const active = selectedDistricts.includes(district);
                return (
                  <button
                    key={district}
                    type="button"
                    onClick={() => toggleDistrict(district)}
                    className={`rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      active
                        ? 'border-[#0F766E] bg-[#0F766E]/10 text-[#0F766E]'
                        : 'border-slate-200 bg-slate-50 text-slate-600 hover:border-slate-300 hover:text-slate-900'
                    }`}
                  >
                    {district}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label
              htmlFor="fb-group-notes"
              className="mb-1.5 block text-sm font-medium text-slate-700"
            >
              Monitoring Notes (Optional)
            </label>
            <input
              id="fb-group-notes"
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g., High owner listings, check every morning"
              className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#0F766E] focus:outline-none focus:ring-2 focus:ring-[#0F766E]/20"
            />
          </div>

          <div className="flex items-center justify-end gap-3 border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-[#0F766E] px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-[#0D655E] disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              {submitting ? 'Saving Group...' : 'Save Group'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
