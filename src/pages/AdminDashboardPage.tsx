import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import type { AuditLog } from '../shared/types';

interface AdminStats {
  totalUsers: number;
  pendingOrgVerifications: number;
  totalOffers: number;
  openFraudReports: number;
  activeBlacklistRecords: number;
  pendingAppeals: number;
}

export function AdminDashboardPage() {
  const { profile } = useAuth();
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setError(null);
    Promise.all([
      apiFetch<{ stats: AdminStats }>('/api/admin/overview'),
      apiFetch<{ auditLogs: AuditLog[] }>('/api/admin/audit-logs?limit=30'),
    ])
      .then(([ov, logs]) => {
        if (!active) return;
        setStats(ov.stats);
        setAuditLogs(logs.auditLogs);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Unable to load admin console.');
      });
    return () => {
      active = false;
    };
  }, [profile?.uid]);

  return (
    <AppShell title="Platform Administration" breadcrumb="Governance / Platform Control">
      <div className="space-y-6">
        {error && (
          <div
            role="alert"
            className="p-4 text-sm text-red-800 bg-red-50 border border-red-200 rounded-xl"
          >
            {error}
          </div>
        )}

        {stats && (
          <section className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs text-slate-500">Users</p>
              <p className="text-2xl font-bold text-slate-950 tabular-nums mt-1">
                {stats.totalUsers}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs text-slate-500">Pending Orgs</p>
              <p className="text-2xl font-bold text-amber-800 tabular-nums mt-1">
                {stats.pendingOrgVerifications}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs text-slate-500">Total Offers</p>
              <p className="text-2xl font-bold text-slate-950 tabular-nums mt-1">
                {stats.totalOffers}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs text-slate-500">Open Fraud</p>
              <p className="text-2xl font-bold text-red-800 tabular-nums mt-1">
                {stats.openFraudReports}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs text-slate-500">Active Blacklist</p>
              <p className="text-2xl font-bold text-red-800 tabular-nums mt-1">
                {stats.activeBlacklistRecords}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs text-slate-500">Open Appeals</p>
              <p className="text-2xl font-bold text-amber-800 tabular-nums mt-1">
                {stats.pendingAppeals}
              </p>
            </div>
          </section>
        )}

        {/* Quick Governance Links */}
        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <Link
            to="/organization/verification"
            className="bg-white border border-slate-200 rounded-xl p-4 hover:border-slate-400 transition-colors"
          >
            <p className="text-sm font-semibold text-slate-950">Organization Verification</p>
            <p className="text-xs text-slate-600 mt-1">Approve or reject company onboarding</p>
          </Link>
          <Link
            to="/investigations"
            className="bg-white border border-slate-200 rounded-xl p-4 hover:border-slate-400 transition-colors"
          >
            <p className="text-sm font-semibold text-slate-950">Investigations</p>
            <p className="text-xs text-slate-600 mt-1">
              Review fraud reports and verified evidence
            </p>
          </Link>
          <Link
            to="/blacklist"
            className="bg-white border border-slate-200 rounded-xl p-4 hover:border-slate-400 transition-colors"
          >
            <p className="text-sm font-semibold text-slate-950">Blacklist Governance</p>
            <p className="text-xs text-slate-600 mt-1">Evidence-backed enforcement ledger</p>
          </Link>
          <Link
            to="/appeals"
            className="bg-white border border-slate-200 rounded-xl p-4 hover:border-slate-400 transition-colors"
          >
            <p className="text-sm font-semibold text-slate-950">Appeals Queue</p>
            <p className="text-xs text-slate-600 mt-1">Review and adjudicate stakeholder appeals</p>
          </Link>
        </section>

        {/* Append-Only Audit Logs */}
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-950">
              Append-Only Security Audit Trail
            </h2>
            <span className="text-xs text-slate-500 tabular-nums">{auditLogs.length} events</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 font-medium text-slate-600">
                  <th className="py-3 px-4">Timestamp</th>
                  <th className="py-3 px-4">Actor Role</th>
                  <th className="py-3 px-4">Action</th>
                  <th className="py-3 px-4">Target</th>
                  <th className="py-3 px-4">Metadata</th>
                  <th className="py-3 px-4">Correlation ID</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {auditLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                      {new Date(log.createdAt).toLocaleString()}
                    </td>
                    <td className="py-2.5 px-4 font-medium text-slate-900">{log.actorRole}</td>
                    <td className="py-2.5 px-4 font-mono text-slate-800">{log.action}</td>
                    <td className="py-2.5 px-4 font-mono text-slate-600">{log.targetEntity}</td>
                    <td className="py-2.5 px-4 text-slate-700">{log.metadataSummary || '—'}</td>
                    <td className="py-2.5 px-4 font-mono text-slate-500">{log.correlationId}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </AppShell>
  );
}
