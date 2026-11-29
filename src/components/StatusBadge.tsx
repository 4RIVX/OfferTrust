import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Clock,
  Eye,
  FileCheck2,
  ShieldAlert,
  XCircle,
} from 'lucide-react';

interface StatusBadgeProps {
  status: string;
}

const STATUS_MAP: Record<string, { label: string; toneClass: string; Icon: typeof CheckCircle2 }> =
  {
    VERIFIED: {
      label: 'Verified',
      toneClass: 'text-emerald-800 bg-emerald-50 border-emerald-200',
      Icon: CheckCircle2,
    },
    APPROVED: {
      label: 'Approved',
      toneClass: 'text-emerald-800 bg-emerald-50 border-emerald-200',
      Icon: CheckCircle2,
    },
    ACCEPTED: {
      label: 'Accepted',
      toneClass: 'text-emerald-800 bg-emerald-50 border-emerald-200',
      Icon: FileCheck2,
    },
    JOINED: {
      label: 'Joined',
      toneClass: 'text-emerald-800 bg-emerald-50 border-emerald-200',
      Icon: CheckCircle2,
    },
    RESOLVED: {
      label: 'Resolved',
      toneClass: 'text-emerald-800 bg-emerald-50 border-emerald-200',
      Icon: CheckCircle2,
    },
    OVERTURNED: {
      label: 'Overturned',
      toneClass: 'text-emerald-800 bg-emerald-50 border-emerald-200',
      Icon: CheckCircle2,
    },
    UPHELD: {
      label: 'Appeal Upheld',
      toneClass: 'text-emerald-800 bg-emerald-50 border-emerald-200',
      Icon: CheckCircle2,
    },
    ACTIVE: {
      label: 'Active',
      toneClass: 'text-emerald-800 bg-emerald-50 border-emerald-200',
      Icon: CheckCircle2,
    },
    PENDING: {
      label: 'Pending',
      toneClass: 'text-amber-800 bg-amber-50 border-amber-200',
      Icon: Clock,
    },
    VERIFICATION_PENDING: {
      label: 'Verification Pending',
      toneClass: 'text-amber-800 bg-amber-50 border-amber-200',
      Icon: Clock,
    },
    UNDER_REVIEW: {
      label: 'Under Review',
      toneClass: 'text-amber-800 bg-amber-50 border-amber-200',
      Icon: Eye,
    },
    UNDER_INVESTIGATION: {
      label: 'Under Investigation',
      toneClass: 'text-amber-800 bg-amber-50 border-amber-200',
      Icon: ShieldAlert,
    },
    EVIDENCE_REQUESTED: {
      label: 'Evidence Requested',
      toneClass: 'text-amber-800 bg-amber-50 border-amber-200',
      Icon: AlertTriangle,
    },
    DECISION_PENDING: {
      label: 'Decision Pending',
      toneClass: 'text-amber-800 bg-amber-50 border-amber-200',
      Icon: Clock,
    },
    SUBMITTED: {
      label: 'Submitted',
      toneClass: 'text-amber-800 bg-amber-50 border-amber-200',
      Icon: Clock,
    },
    REPORT_SUBMITTED: {
      label: 'Report Submitted',
      toneClass: 'text-amber-800 bg-amber-50 border-amber-200',
      Icon: AlertTriangle,
    },
    OFFERED: {
      label: 'Offered',
      toneClass: 'text-slate-800 bg-slate-100 border-slate-300',
      Icon: FileCheck2,
    },
    REJECTED: {
      label: 'Rejected',
      toneClass: 'text-red-800 bg-red-50 border-red-200',
      Icon: XCircle,
    },
    DENIED: {
      label: 'Denied',
      toneClass: 'text-red-800 bg-red-50 border-red-200',
      Icon: XCircle,
    },
    DECLINED: {
      label: 'Declined',
      toneClass: 'text-slate-700 bg-slate-100 border-slate-300',
      Icon: XCircle,
    },
    WITHDRAWN: {
      label: 'Withdrawn',
      toneClass: 'text-slate-700 bg-slate-100 border-slate-300',
      Icon: Ban,
    },
    REVOKED: {
      label: 'Revoked',
      toneClass: 'text-red-800 bg-red-50 border-red-200',
      Icon: Ban,
    },
    EXPIRED: {
      label: 'Expired',
      toneClass: 'text-slate-700 bg-slate-100 border-slate-300',
      Icon: Clock,
    },
    CONFIRMED: {
      label: 'Confirmed',
      toneClass: 'text-red-800 bg-red-50 border-red-200',
      Icon: ShieldAlert,
    },
    SUSPENDED: {
      label: 'Suspended',
      toneClass: 'text-red-800 bg-red-50 border-red-200',
      Icon: Ban,
    },
    APPEALED: {
      label: 'Appealed',
      toneClass: 'text-amber-800 bg-amber-50 border-amber-200',
      Icon: AlertTriangle,
    },
  };

export function StatusBadge({ status }: StatusBadgeProps) {
  const config = STATUS_MAP[status] ?? {
    label: status.replace(/_/g, ' '),
    toneClass: 'text-slate-700 bg-slate-100 border-slate-200',
    Icon: Clock,
  };
  const { label, toneClass, Icon } = config;

  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 text-xs font-medium border rounded whitespace-nowrap shrink-0 ${toneClass}`}
    >
      <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}
