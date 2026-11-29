import { Link } from 'react-router-dom';
import { AlertCircle } from 'lucide-react';

export function NotFoundPage() {
  return (
    <main className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
      <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl p-8 text-center">
        <AlertCircle className="w-10 h-10 text-slate-700 mx-auto mb-4" aria-hidden="true" />
        <h1 className="text-xl font-bold text-slate-950 mb-2">Page Not Found</h1>
        <p className="text-sm text-slate-600 mb-6">
          The requested OfferTrust workspace route does not exist or has moved.
        </p>
        <Link
          to="/"
          className="inline-block px-4 py-2 text-sm font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800"
        >
          Back to OfferTrust
        </Link>
      </div>
    </main>
  );
}
