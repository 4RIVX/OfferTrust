import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Sparkles, X, ArrowRight, ShieldCheck } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { useAuth } from '../context/AuthContext';

interface GuidanceItem {
  title: string;
  detail: string;
  priority: 'high' | 'medium' | 'info';
  actionLabel?: string;
  actionTo?: string;
}

interface GuidanceResponse {
  role: string;
  summary: string;
  advisoryNotice: string;
  items: GuidanceItem[];
}

export function OfferTrustAssistant() {
  const { profile } = useAuth();
  const profileUid = profile?.uid;
  const profileRole = profile?.role;
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<GuidanceResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !profileUid) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    apiFetch<GuidanceResponse>('/api/assistant/guidance')
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to load assistant guidance.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, profileUid, profileRole]);

  if (!profile) return null;

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-label="Toggle OfferTrust Assistant"
        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-lg transition-colors"
      >
        <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
        <span>Assistant</span>
      </button>

      {open && (
        <section
          aria-label="OfferTrust Contextual Assistant"
          className="fixed right-4 top-16 sm:right-8 z-50 w-[min(24rem,calc(100vw-2rem))] bg-white border border-slate-200 rounded-xl shadow-xl p-4 space-y-3"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-indigo-600 shrink-0" aria-hidden="true" />
              <div>
                <h2 className="text-sm font-semibold text-slate-900">OfferTrust Assistant</h2>
                <p className="text-[11px] text-slate-500">
                  Role-aware guidance ({profile.role.replace(/_/g, ' ')})
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close OfferTrust Assistant"
              className="p-1 text-slate-600 hover:text-slate-700 rounded"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>

          {loading && (
            <p className="text-xs text-slate-500">Analyzing your permitted workspace state...</p>
          )}
          {error && (
            <p
              role="alert"
              className="text-xs text-red-700 bg-red-50 border border-red-200 rounded p-2"
            >
              {error}
            </p>
          )}

          {data && !loading && (
            <>
              <p className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-lg p-2.5 leading-relaxed">
                {data.summary}
              </p>

              <ul className="space-y-2 max-h-64 overflow-y-auto">
                {data.items.map((item, idx) => (
                  <li
                    key={idx}
                    className={`rounded-lg border p-2.5 text-xs space-y-1 ${
                      item.priority === 'high'
                        ? 'border-amber-200 bg-amber-50/60'
                        : 'border-slate-200 bg-white'
                    }`}
                  >
                    <p className="font-semibold text-slate-900">{item.title}</p>
                    <p className="text-slate-600 leading-relaxed">{item.detail}</p>
                    {item.actionLabel && item.actionTo && (
                      <Link
                        to={item.actionTo}
                        onClick={() => setOpen(false)}
                        className="inline-flex items-center gap-1 text-indigo-700 hover:text-indigo-900 font-medium pt-0.5"
                      >
                        <span>{item.actionLabel}</span>
                        <ArrowRight className="w-3 h-3" aria-hidden="true" />
                      </Link>
                    )}
                  </li>
                ))}
              </ul>

              <div className="flex items-start gap-1.5 pt-2 border-t border-slate-100 text-[11px] text-slate-500">
                <ShieldCheck
                  className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5"
                  aria-hidden="true"
                />
                <span>{data.advisoryNotice}</span>
              </div>
            </>
          )}
        </section>
      )}
    </div>
  );
}
