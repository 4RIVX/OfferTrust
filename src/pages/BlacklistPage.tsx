import { useCallback, useEffect, useState } from 'react';
import { AppShell } from '../components/AppShell';
import { FieldError } from '../components/FieldError';
import { StatusBadge } from '../components/StatusBadge';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import { getFormFieldErrors, type FormFieldErrors } from '../lib/formErrors';
import { blacklistDecisionSchema } from '../shared/schemas';
import type {
  BlacklistEntityType,
  BlacklistRecord,
  EvidenceRecord,
  Investigation,
} from '../shared/types';

export function BlacklistPage() {
  const { profile } = useAuth();
  const [records, setRecords] = useState<BlacklistRecord[]>([]);
  const [investigations, setInvestigations] = useState<Investigation[]>([]);
  const [evidence, setEvidence] = useState<EvidenceRecord[]>([]);
  const [entityType, setEntityType] = useState<BlacklistEntityType>('HR');
  const [targetEntityId, setTargetEntityId] = useState('');
  const [targetLabel, setTargetLabel] = useState('');
  const [investigationId, setInvestigationId] = useState('');
  const [evidenceRecordId, setEvidenceRecordId] = useState('');
  const [reason, setReason] = useState('');
  const [status, setStatus] = useState<
    'UNDER_INVESTIGATION' | 'CONFIRMED' | 'SUSPENDED' | 'OVERTURNED'
  >('CONFIRMED');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FormFieldErrors>({});

  const loadData = useCallback(async () => {
    setError(null);
    try {
      const [blRes, invRes] = await Promise.all([
        apiFetch<{ blacklistRecords: BlacklistRecord[] }>('/api/blacklist'),
        apiFetch<{ investigations: Investigation[]; evidenceRecords: EvidenceRecord[] }>(
          '/api/investigations',
        ),
      ]);
      setRecords(blRes.blacklistRecords);
      setInvestigations(invRes.investigations);
      setEvidence(invRes.evidenceRecords);
      setInvestigationId((prev) =>
        prev && invRes.investigations.some((i) => i.id === prev)
          ? prev
          : invRes.investigations[0]?.id || '',
      );
      setEvidenceRecordId((prev) =>
        prev && invRes.evidenceRecords.some((e) => e.id === prev)
          ? prev
          : invRes.evidenceRecords[0]?.id || '',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load restricted blacklist records.');
    }
  }, []);

  useEffect(() => {
    setMessage(null);
    void loadData();
  }, [loadData, profile?.uid]);

  const handleCreateDecision = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setFieldErrors({});
    const validation = blacklistDecisionSchema.safeParse({
      entityType,
      targetEntityId,
      targetLabel: targetLabel.trim() || undefined,
      investigationId,
      evidenceRecordId,
      reason,
      status,
    });
    if (!validation.success) {
      setFieldErrors(getFormFieldErrors(validation.error.issues));
      setError('Please correct the highlighted fields.');
      return;
    }

    try {
      const res = await apiFetch<{ blacklistRecord: BlacklistRecord }>('/api/blacklist/decisions', {
        method: 'POST',
        body: JSON.stringify(validation.data),
      });
      setTargetEntityId('');
      setTargetLabel('');
      setReason('');
      setMessage(`Evidence-based enforcement decision ${res.blacklistRecord.id} recorded.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to record blacklist decision.');
    }
  };

  return (
    <AppShell
      title="Restricted Blacklist Governance"
      breadcrumb="Platform Admin / Evidence-Based Enforcement"
    >
      <div className="space-y-6">
        <section className="bg-white border border-slate-200 rounded-xl p-5 text-sm text-slate-700">
          Blacklist records are strictly restricted to Platform Administrators and never publicly
          searchable. Every decision requires a verified evidence record and active investigation
          reference.
        </section>

        {message && (
          <div
            role="status"
            className="p-4 text-sm text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-xl"
          >
            {message}
          </div>
        )}
        {error && (
          <div
            id="blacklist-form-error"
            role="alert"
            className="p-4 text-sm text-red-800 bg-red-50 border border-red-200 rounded-xl"
          >
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6">
            <h2 className="text-base font-semibold text-slate-950 mb-4">
              Record Enforcement Decision
            </h2>
            <form onSubmit={handleCreateDecision} noValidate className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="bl-type"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Entity Type
                  </label>
                  <select
                    id="bl-type"
                    value={entityType}
                    aria-invalid={Boolean(fieldErrors.entityType)}
                    aria-describedby={fieldErrors.entityType ? 'bl-type-error' : undefined}
                    onChange={(e) => {
                      setEntityType(e.target.value as BlacklistEntityType);
                      setFieldErrors((current) => ({ ...current, entityType: undefined }));
                    }}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="CANDIDATE">Candidate</option>
                    <option value="HR">HR</option>
                    <option value="COMPANY">Company</option>
                  </select>
                  <FieldError id="bl-type-error" error={fieldErrors.entityType} />
                </div>
                <div>
                  <label
                    htmlFor="bl-status"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Decision Status
                  </label>
                  <select
                    id="bl-status"
                    value={status}
                    aria-invalid={Boolean(fieldErrors.status)}
                    aria-describedby={fieldErrors.status ? 'bl-status-error' : undefined}
                    onChange={(e) => {
                      setStatus(e.target.value as typeof status);
                      setFieldErrors((current) => ({ ...current, status: undefined }));
                    }}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="UNDER_INVESTIGATION">Under Investigation</option>
                    <option value="CONFIRMED">Confirmed</option>
                    <option value="SUSPENDED">Suspended</option>
                    <option value="OVERTURNED">Overturned</option>
                  </select>
                  <FieldError id="bl-status-error" error={fieldErrors.status} />
                </div>
              </div>

              <div>
                <label
                  htmlFor="bl-target"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Target Entity ID
                </label>
                <input
                  id="bl-target"
                  required
                  value={targetEntityId}
                  aria-invalid={Boolean(fieldErrors.targetEntityId)}
                  aria-describedby={
                    fieldErrors.targetEntityId ? 'bl-target-error' : undefined
                  }
                  onChange={(e) => {
                    setTargetEntityId(e.target.value);
                    setFieldErrors((current) => ({ ...current, targetEntityId: undefined }));
                  }}
                  placeholder="ext_recruiter_102"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                />
                <FieldError id="bl-target-error" error={fieldErrors.targetEntityId} />
              </div>

              <div>
                <label htmlFor="bl-label" className="block text-xs font-medium text-slate-700 mb-1">
                  Target Descriptor (Internal)
                </label>
                <input
                  id="bl-label"
                  value={targetLabel}
                  aria-invalid={Boolean(fieldErrors.targetLabel)}
                  aria-describedby={fieldErrors.targetLabel ? 'bl-label-error' : undefined}
                  onChange={(e) => {
                    setTargetLabel(e.target.value);
                    setFieldErrors((current) => ({ ...current, targetLabel: undefined }));
                  }}
                  placeholder="Unverified agency domain"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
                <FieldError id="bl-label-error" error={fieldErrors.targetLabel} />
              </div>

              <div>
                <label htmlFor="bl-inv" className="block text-xs font-medium text-slate-700 mb-1">
                  Investigation Reference
                </label>
                <select
                  id="bl-inv"
                  value={investigationId}
                  aria-invalid={Boolean(fieldErrors.investigationId)}
                  aria-describedby={
                    fieldErrors.investigationId ? 'bl-inv-error' : undefined
                  }
                  onChange={(e) => {
                    setInvestigationId(e.target.value);
                    setFieldErrors((current) => ({ ...current, investigationId: undefined }));
                  }}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white font-mono"
                >
                  <option value="">Select an investigation</option>
                  {investigations.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.id} ({i.status})
                    </option>
                  ))}
                </select>
                <FieldError id="bl-inv-error" error={fieldErrors.investigationId} />
              </div>

              <div>
                <label htmlFor="bl-ev" className="block text-xs font-medium text-slate-700 mb-1">
                  Verified Evidence Record
                </label>
                <select
                  id="bl-ev"
                  value={evidenceRecordId}
                  aria-invalid={Boolean(fieldErrors.evidenceRecordId)}
                  aria-describedby={fieldErrors.evidenceRecordId ? 'bl-ev-error' : undefined}
                  onChange={(e) => {
                    setEvidenceRecordId(e.target.value);
                    setFieldErrors((current) => ({ ...current, evidenceRecordId: undefined }));
                  }}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white font-mono"
                >
                  <option value="">Select a verified evidence record</option>
                  {evidence
                    .filter((e) => !investigationId || e.investigationId === investigationId)
                    .map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.id} ({e.evidenceType})
                      </option>
                    ))}
                </select>
                <FieldError id="bl-ev-error" error={fieldErrors.evidenceRecordId} />
              </div>

              <div>
                <label
                  htmlFor="bl-reason"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Evidence-Based Justification
                </label>
                <textarea
                  id="bl-reason"
                  rows={3}
                  required
                  value={reason}
                  aria-invalid={Boolean(fieldErrors.reason)}
                  aria-describedby={fieldErrors.reason ? 'bl-reason-error' : undefined}
                  onChange={(e) => {
                    setReason(e.target.value);
                    setFieldErrors((current) => ({ ...current, reason: undefined }));
                  }}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
                <FieldError id="bl-reason-error" error={fieldErrors.reason} />
              </div>

              <button
                type="submit"
                className="w-full px-4 py-2.5 text-sm font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800"
              >
                Record Blacklist Decision
              </button>
            </form>
          </section>

          <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200">
              <h2 className="text-base font-semibold text-slate-950">Blacklist Ledger</h2>
            </div>
            <div className="divide-y divide-slate-200">
              {records.map((rec) => (
                <div key={rec.id} className="p-5 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-slate-950">
                      {rec.entityType}: {rec.targetLabel || rec.targetEntityId}
                    </span>
                    <StatusBadge status={rec.status} />
                  </div>
                  <p className="text-sm text-slate-700">{rec.reason}</p>
                  <p className="text-xs text-slate-500 font-mono tabular-nums">
                    ID: {rec.id} · Inv: {rec.investigationId} · Evidence: {rec.evidenceRecordId}
                  </p>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>
    </AppShell>
  );
}
