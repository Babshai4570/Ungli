import React, { useState } from 'react';
import { CheckCircle2, Edit3, Lock, MapPinOff, Plus, RotateCcw } from 'lucide-react';
import type { RestrictedZone } from '../types/ops';

interface RestrictedPlacesViewProps {
  zones: RestrictedZone[];
  isAdmin: boolean;
  adminEmail: string | null;
  onSaveZones: (next: RestrictedZone[]) => void;
}

export const RestrictedPlacesView: React.FC<RestrictedPlacesViewProps> = ({
  zones,
  isAdmin,
  adminEmail,
  onSaveZones,
}) => {
  const [filter, setFilter] = useState<'All' | 'Active' | 'Reopened'>('Active');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);

  const [areaName, setAreaName] = useState('');
  const [district, setDistrict] = useState('Dhaka');
  const [reason, setReason] = useState<RestrictedZone['reason']>('Weather');
  const [severity, setSeverity] = useState<RestrictedZone['severity']>('High');
  const [notes, setNotes] = useState('');

  const resetForm = () => {
    setEditingId(null);
    setAreaName('');
    setDistrict('Dhaka');
    setReason('Weather');
    setSeverity('High');
    setNotes('');
    setShowForm(false);
  };

  const handleOpenAdd = () => {
    resetForm();
    setShowForm(true);
  };

  const handleOpenEdit = (z: RestrictedZone) => {
    setEditingId(z.id);
    setAreaName(z.areaName);
    setDistrict(z.district);
    setReason(z.reason);
    setSeverity(z.severity);
    setNotes(z.notes);
    setShowForm(true);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin || !areaName.trim()) return;
    const now = Date.now();
    if (editingId) {
      const next = zones.map((z) =>
        z.id === editingId
          ? {
              ...z,
              areaName: areaName.trim(),
              district: district.trim() || 'Bangladesh',
              reason,
              severity,
              notes: notes.trim(),
              updatedAt: now,
            }
          : z
      );
      onSaveZones(next);
    } else {
      const newZone: RestrictedZone = {
        id: `rz_${now}_${Math.random().toString(36).slice(2, 6)}`,
        areaName: areaName.trim(),
        district: district.trim() || 'Bangladesh',
        reason,
        severity,
        notes: notes.trim(),
        status: 'Active',
        createdAt: now,
        updatedAt: now,
        createdBy: adminEmail || 'Admin',
      };
      onSaveZones([newZone, ...zones]);
    }
    resetForm();
  };

  const handleToggleStatus = (id: string) => {
    if (!isAdmin) return;
    const now = Date.now();
    onSaveZones(
      zones.map((z) =>
        z.id === id
          ? { ...z, status: z.status === 'Active' ? 'Reopened' : 'Active', updatedAt: now }
          : z
      )
    );
  };

  const visible = zones.filter((z) => (filter === 'All' ? true : z.status === filter));
  const activeCount = zones.filter((z) => z.status === 'Active').length;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-3xl font-extrabold tracking-tight text-[var(--text-main)]">Restricted Places</h1>
          <div className="mt-0.5 flex items-center gap-2 text-[15px] font-bold text-[var(--text-muted)]">
            <span>Weather, Strike &amp; Operational Disruption Zones</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums font-extrabold text-amber-700 dark:text-amber-300">
              {activeCount} Active
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-1">
            {(['Active', 'Reopened', 'All'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setFilter(tab)}
                className={`whitespace-nowrap shrink-0 rounded-md px-3.5 py-1 text-sm font-extrabold transition-colors ${
                  filter === tab
                    ? 'bg-blue-600 text-white'
                    : 'text-[var(--text-sub)] hover:text-[var(--text-main)]'
                }`}
              >
                {tab}
              </button>
            ))}
          </div>

          {isAdmin && (
            <button
              type="button"
              onClick={handleOpenAdd}
              className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3.5 py-2 text-sm font-extrabold text-white transition-colors hover:bg-blue-500"
            >
              <Plus className="h-4 w-4" />
              Add Restricted Zone
            </button>
          )}
        </div>
      </div>

      {!isAdmin && (
        <div className="flex items-center gap-2 rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] px-4 py-3 text-[15px] font-bold text-[var(--text-muted)]">
          <Lock className="h-4 w-4 text-[var(--text-muted)]" />
          <span>Read-only Agent view. Only Admin or Supervisor can add, edit, or reopen restricted zones.</span>
        </div>
      )}

      {isAdmin && showForm && (
        <form
          onSubmit={handleSubmit}
          className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-5 space-y-4"
        >
          <div className="text-lg font-extrabold text-[var(--text-main)]">
            {editingId ? 'Edit Restricted Zone' : 'Add New Restricted Zone'}
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label className="mb-1 block text-[13px] font-extrabold text-[var(--text-sub)]">Area / Hub Name</label>
              <input
                type="text"
                required
                value={areaName}
                onChange={(e) => setAreaName(e.target.value)}
                placeholder="e.g., Sylhet Sunamganj Road"
                className="w-full rounded-md border border-[var(--border-main)] bg-[var(--bg-input)] px-3 py-2 text-[15px] font-bold text-[var(--text-main)] focus:border-blue-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-[13px] font-extrabold text-[var(--text-sub)]">District</label>
              <input
                type="text"
                value={district}
                onChange={(e) => setDistrict(e.target.value)}
                placeholder="Dhaka"
                className="w-full rounded-md border border-[var(--border-main)] bg-[var(--bg-input)] px-3 py-2 text-[15px] font-bold text-[var(--text-main)] focus:border-blue-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-[13px] font-extrabold text-[var(--text-sub)]">Disruption Reason</label>
              <select
                value={reason}
                onChange={(e) => setReason(e.target.value as RestrictedZone['reason'])}
                className="w-full rounded-md border border-[var(--border-main)] bg-[var(--bg-input)] px-3 py-2 text-[15px] font-bold text-[var(--text-main)] focus:border-blue-500 focus:outline-none"
              >
                <option value="Weather">Weather</option>
                <option value="Flood">Flood</option>
                <option value="Strike">Strike</option>
                <option value="Disruption">Disruption</option>
                <option value="Other">Other</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[13px] font-extrabold text-[var(--text-sub)]">Severity</label>
              <select
                value={severity}
                onChange={(e) => setSeverity(e.target.value as RestrictedZone['severity'])}
                className="w-full rounded-md border border-[var(--border-main)] bg-[var(--bg-input)] px-3 py-2 text-[15px] font-bold text-[var(--text-main)] focus:border-blue-500 focus:outline-none"
              >
                <option value="High">High</option>
                <option value="Medium">Medium</option>
                <option value="Low">Low</option>
              </select>
            </div>
          </div>
          <div>
            <label className="mb-1 block text-[13px] font-extrabold text-[var(--text-sub)]">Operational Notes</label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Delivery suspension details, rerouting instruction, expected reopen time..."
              className="w-full rounded-md border border-[var(--border-main)] bg-[var(--bg-input)] px-3 py-2 text-[15px] font-bold text-[var(--text-main)] focus:border-blue-500 focus:outline-none"
            />
          </div>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={resetForm}
              className="whitespace-nowrap shrink-0 rounded-md border border-[var(--border-main)] px-3.5 py-2 text-sm font-extrabold text-[var(--text-sub)] hover:bg-[var(--bg-subtle)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="whitespace-nowrap shrink-0 rounded-md bg-blue-600 px-4 py-2 text-sm font-extrabold text-white hover:bg-blue-500"
            >
              {editingId ? 'Save Changes' : 'Create Zone'}
            </button>
          </div>
        </form>
      )}

      {visible.length === 0 ? (
        <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-12 text-center">
          <MapPinOff className="mx-auto mb-2 h-6 w-6 text-[var(--text-muted)]" />
          <div className="text-lg font-extrabold text-[var(--text-main)]">
            No {filter === 'All' ? '' : filter.toLowerCase()} restricted zones
          </div>
          <div className="mt-1 text-[15px] font-bold text-[var(--text-muted)]">
            All monitored delivery corridors are currently operating normally.
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
          {visible.map((z) => (
            <div
              key={z.id}
              className="flex flex-col justify-between gap-3 rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-4"
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-lg font-extrabold text-[var(--text-main)]">{z.areaName}</h3>
                    <div className="mt-0.5 flex items-center gap-2 text-sm font-bold text-[var(--text-muted)]">
                      <span>{z.district}</span>
                      <span aria-hidden="true">·</span>
                      <span>{z.reason}</span>
                      <span aria-hidden="true">·</span>
                      <span>Severity: {z.severity}</span>
                    </div>
                  </div>
                  <span
                    className={`rounded border px-2.5 py-0.5 text-xs font-extrabold whitespace-nowrap ${
                      z.status === 'Active'
                        ? 'border-red-500/40 bg-red-500/15 text-red-700 dark:text-red-300'
                        : 'border-emerald-500/35 bg-emerald-500/15 text-emerald-800 dark:text-emerald-300'
                    }`}
                  >
                    {z.status}
                  </span>
                </div>
                {z.notes && (
                  <p className="mt-2.5 text-[15px] font-semibold leading-relaxed text-[var(--text-sub)]">
                    {z.notes}
                  </p>
                )}
              </div>

              <div className="flex items-center justify-between border-t border-[var(--border-main)] pt-2.5 text-[13px] font-bold text-[var(--text-muted)]">
                <span className="font-mono">
                  Updated {new Date(z.updatedAt).toLocaleString()}
                </span>
                {isAdmin && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleOpenEdit(z)}
                      className="whitespace-nowrap shrink-0 inline-flex items-center gap-1 rounded border border-[var(--border-main)] px-2.5 py-1 text-[13px] font-extrabold text-[var(--text-main)] hover:bg-[var(--bg-subtle)]"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => handleToggleStatus(z.id)}
                      className={`whitespace-nowrap shrink-0 inline-flex items-center gap-1 rounded border px-2.5 py-1 text-[13px] font-extrabold ${
                        z.status === 'Active'
                          ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-500/25'
                          : 'border-amber-500/40 bg-amber-500/15 text-amber-800 dark:text-amber-300 hover:bg-amber-500/25'
                      }`}
                    >
                      {z.status === 'Active' ? (
                        <>
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Reopen
                        </>
                      ) : (
                        <>
                          <RotateCcw className="h-3.5 w-3.5" />
                          Re-restrict
                        </>
                      )}
                    </button>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
