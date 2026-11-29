import { useCallback, useEffect, useState } from 'react';
import { AppShell } from '../components/AppShell';
import { FieldError } from '../components/FieldError';
import { StatusBadge } from '../components/StatusBadge';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import { getFormFieldErrors, type FormFieldErrors } from '../lib/formErrors';
import { appealSchema } from '../shared/schemas';
import type { Appeal } from '../shared/types';

export function AppealsPage() {
  const { profile, isDemo } = useAuth();
  const [appeals, setAppeals] = useState<Appeal[]>([]);
  const [targetRecordId, setTargetRecordId] = useState(isDemo ? 'bl_demo_1' : '');
  const [targetType, setTargetType] = useState<'BLACKLIST' | 'OFFER_REJECTION'>('BLACKLIST');
  const [statement, setStatement] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FormFieldErrors>({});

  const loadAppeals = useCallback(async () => {
    setError(null);
    try {
      const res = await apiFetch<{ appeals: Appeal[] }>('/api/blacklist/appeals');
      setAppeals(res.appeals);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load appeals.');
    }
  }, []);

  useEffect(() => {
    setMessage(null);
    setTargetRecordId(isDemo ? 'bl_demo_1' : '');
    void loadAppeals();
  }, [isDemo, loadAppeals, profile?.uid]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setFieldErrors({});
    const validation = appealSchema.safeParse({ targetRecordId, targetType, statement });
    if (!validation.success) {
      setFieldErrors(getFormFieldErrors(validation.error.issues));
      setError('Please correct the highlighted fields.');
      return;
    }

    try {
      const res = await apiFetch<{ appeal: Appeal }>('/api/blacklist/appeals', {
        method: 'POST',
        body: JSON.stringify(validation.data),
      });
      setStatement('');
      setMessage(`Appeal ${res.appeal.id} submitted for review.`);
      await loadAppeals();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Appeal submission failed.');
    }
  };

  const handleResolve = async (id: string, status: 'UPHELD' | 'DENIED') => {
    setError(null);
    setMessage(null);
    try {
      await apiFetch<{ appeal: Appeal }>(`/api/blacklist/appeals/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          status,
          resolutionNote:
            status === 'UPHELD'
              ? 'Appeal upheld following secondary document audit; enforcement status overturned.'
              : 'Appeal denied after independent evidence confirmation.',
        }),
      });
      setMessage(`Appeal ${id} marked as ${status}.`);
      await loadAppeals();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to resolve appeal.');
    }
  };

  return (
    <AppShell title="Appeals & Due Process" breadcrumb="Governance / Appeals">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6">
          <h2 className="text-base font-semibold text-slate-950 mb-4">Submit Formal Appeal</h2>
          {message && (
            <div
              role="status"
              className="mb-4 p-3 text-xs text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-lg"
            >
              {message}
            </div>
          )}
          {error && (
            <div
              id="appeal-form-error"
              role="alert"
              className="mb-4 p-3 text-xs text-red-800 bg-red-50 border border-red-200 rounded-lg"
            >
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            <div>
              <label htmlFor="app-type" className="block text-xs font-medium text-slate-700 mb-1">
                Appeal Category
              </label>
              <select
                id="app-type"
                value={targetType}
                aria-invalid={Boolean(fieldErrors.targetType)}
                aria-describedby={fieldErrors.targetType ? 'app-type-error' : undefined}
                onChange={(e) => {
                  setTargetType(e.target.value as 'BLACKLIST' | 'OFFER_REJECTION');
                  setFieldErrors((current) => ({ ...current, targetType: undefined }));
                }}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="BLACKLIST">Blacklist Enforcement Decision</option>
                <option value="OFFER_REJECTION">Offer Verification Rejection</option>
              </select>
              <FieldError id="app-type-error" error={fieldErrors.targetType} />
            </div>
            <div>
              <label htmlFor="app-target" className="block text-xs font-medium text-slate-700 mb-1">
                Target Record ID
              </label>
              <input
                id="app-target"
                required
                value={targetRecordId}
                aria-invalid={Boolean(fieldErrors.targetRecordId)}
                aria-describedby={fieldErrors.targetRecordId ? 'app-target-error' : undefined}
                onChange={(e) => {
                  setTargetRecordId(e.target.value);
                  setFieldErrors((current) => ({ ...current, targetRecordId: undefined }));
                }}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
              />
              <FieldError id="app-target-error" error={fieldErrors.targetRecordId} />
            </div>
            <div>
              <label htmlFor="app-stmt" className="block text-xs font-medium text-slate-700 mb-1">
                Appeal Statement & Counter-Evidence
              </label>
              <textarea
                id="app-stmt"
                rows={4}
                required
                value={statement}
                aria-invalid={Boolean(fieldErrors.statement)}
                aria-describedby={fieldErrors.statement ? 'app-stmt-error' : undefined}
                onChange={(e) => {
                  setStatement(e.target.value);
                  setFieldErrors((current) => ({ ...current, statement: undefined }));
                }}
                placeholder="Provide clarifying evidence, official corporate attestation, or audit context..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
              <FieldError id="app-stmt-error" error={fieldErrors.statement} />
            </div>
            <button
              type="submit"
              className="w-full px-4 py-2.5 text-sm font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800"
            >
              Submit Appeal
            </button>
          </form>
        </section>

        <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200">
            <h2 className="text-base font-semibold text-slate-950">Appeals Queue</h2>
          </div>
          <div className="divide-y divide-slate-200">
            {appeals.length === 0 ? (
              <div className="p-8 text-sm text-slate-500">No appeals submitted.</div>
            ) : (
              appeals.map((a) => (
                <div key={a.id} className="p-5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-slate-950">
                      {a.targetType.replace(/_/g, ' ')} ·{' '}
                      <span className="font-mono text-xs">{a.targetRecordId}</span>
                    </span>
                    <StatusBadge status={a.status} />
                  </div>
                  <p className="text-sm text-slate-700">{a.statement}</p>
                  {a.resolutionNote && (
                    <p className="text-xs text-slate-600 bg-slate-50 p-2.5 rounded border border-slate-200">
                      Resolution: {a.resolutionNote}
                    </p>
                  )}
                  {profile?.role === 'PLATFORM_ADMIN' &&
                    (a.status === 'SUBMITTED' || a.status === 'UNDER_REVIEW') && (
                      <div className="flex items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => void handleResolve(a.id, 'UPHELD')}
                          className="px-3 py-1.5 text-xs font-semibold text-white bg-emerald-800 rounded-lg hover:bg-emerald-700"
                        >
                          Uphold Appeal (Overturn)
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleResolve(a.id, 'DENIED')}
                          className="px-3 py-1.5 text-xs font-semibold text-red-800 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100"
                        >
                          Deny Appeal
                        </button>
                      </div>
                    )}
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </AppShell>
  );
}
