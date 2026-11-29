import type {
  AuditLog,
  EvidenceRecord,
  FraudReport,
  FraudReportStatus,
  Investigation,
  NotificationItem,
} from '../../../src/shared/types.ts';
import type { FirestoreRepositoryContext } from './context.ts';

export async function createFraudReportWithInvestigation(
  context: FirestoreRepositoryContext,
  params: {
    report: FraudReport;
    investigation: Investigation;
    notifications: NotificationItem[];
    audit: AuditLog;
  },
): Promise<FraudReport> {
  try {
    return await context.db.runTransaction(async (tx) => {
      const savedReport: FraudReport = { ...params.report, isDemo: false };
      const savedInv: Investigation = { ...params.investigation, isDemo: false };
      tx.set(context.col('fraudReports').doc(savedReport.id), context.stripUndefined(savedReport));
      tx.set(context.col('investigations').doc(savedInv.id), context.stripUndefined(savedInv));
      for (const notif of params.notifications) {
        tx.set(
          context.col('notifications').doc(notif.id),
          context.stripUndefined({ ...notif, isDemo: false }),
        );
      }
      tx.set(
        context.col('auditLogs').doc(params.audit.id),
        context.stripUndefined({ ...params.audit, isDemo: false }),
      );
      return savedReport;
    });
  } catch (err) {
    context.mapFirestoreError(err, 'createFraudReportWithInvestigation');
  }
}

export async function listFraudReports(
  context: FirestoreRepositoryContext,
  reporterUid?: string,
): Promise<FraudReport[]> {
  try {
    const snap = reporterUid
      ? await context.col('fraudReports').where('reporterUid', '==', reporterUid).get()
      : await context.col('fraudReports').get();
    return snap.docs
      .map((d) => d.data() as FraudReport)
      .filter((r) => !context.isDemoMarked(r))
      .map(context.isProductionRecord)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch (err) {
    context.mapFirestoreError(err, 'listFraudReports');
  }
}

export async function updateFraudReportAndInvestigation(
  context: FirestoreRepositoryContext,
  params: {
    reportId: string;
    status: FraudReportStatus;
    findings: string;
    audit: AuditLog;
  },
): Promise<{ report: FraudReport; investigation: Investigation | null } | null> {
  try {
    return await context.db.runTransaction(async (tx) => {
      const reportRef = context.col('fraudReports').doc(params.reportId);
      const reportSnap = await tx.get(reportRef);
      if (!reportSnap.exists || context.isDemoMarked(reportSnap.data())) return null;

      const invSnap = await tx.get(
        context.col('investigations').where('fraudReportId', '==', params.reportId).limit(1),
      );

      const now = new Date().toISOString();
      const updatedReport: FraudReport = {
        ...context.isProductionRecord(reportSnap.data() as FraudReport),
        status: params.status,
        updatedAt: now,
      };
      tx.set(reportRef, context.stripUndefined(updatedReport));

      let updatedInv: Investigation | null = null;
      if (!invSnap.empty) {
        const invDoc = invSnap.docs[0];
        const invStatus: Investigation['status'] =
          params.status === 'REPORT_SUBMITTED' || params.status === 'APPEALED'
            ? 'UNDER_INVESTIGATION'
            : params.status;
        updatedInv = {
          ...context.isProductionRecord(invDoc.data() as Investigation),
          status: invStatus,
          findings: params.findings,
          updatedAt: now,
        };
        tx.set(invDoc.ref, context.stripUndefined(updatedInv));
      }

      tx.set(
        context.col('auditLogs').doc(params.audit.id),
        context.stripUndefined({ ...params.audit, isDemo: false }),
      );
      return { report: updatedReport, investigation: updatedInv };
    });
  } catch (err) {
    context.mapFirestoreError(err, 'updateFraudReportAndInvestigation');
  }
}

export async function listInvestigationsBundle(context: FirestoreRepositoryContext): Promise<{
  investigations: Investigation[];
  evidenceRecords: EvidenceRecord[];
  fraudReports: FraudReport[];
}> {
  try {
    const [invSnap, evSnap, repSnap] = await Promise.all([
      context.col('investigations').get(),
      context.col('evidenceRecords').get(),
      context.col('fraudReports').get(),
    ]);
    return {
      investigations: invSnap.docs
        .map((d) => d.data() as Investigation)
        .filter((x) => !context.isDemoMarked(x))
        .map(context.isProductionRecord)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      evidenceRecords: evSnap.docs
        .map((d) => d.data() as EvidenceRecord)
        .filter((x) => !context.isDemoMarked(x))
        .map(context.isProductionRecord)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      fraudReports: repSnap.docs
        .map((d) => d.data() as FraudReport)
        .filter((x) => !context.isDemoMarked(x))
        .map(context.isProductionRecord)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    };
  } catch (err) {
    context.mapFirestoreError(err, 'listInvestigationsBundle');
  }
}

export async function addEvidenceRecord(
  context: FirestoreRepositoryContext,
  params: { evidence: EvidenceRecord; audit: AuditLog },
): Promise<EvidenceRecord | null> {
  try {
    return await context.db.runTransaction(async (tx) => {
      const invSnap = await tx.get(
        context.col('investigations').doc(params.evidence.investigationId),
      );
      if (!invSnap.exists || context.isDemoMarked(invSnap.data())) return null;

      const saved: EvidenceRecord = { ...params.evidence, isDemo: false };
      tx.set(context.col('evidenceRecords').doc(saved.id), context.stripUndefined(saved));
      tx.set(
        context.col('auditLogs').doc(params.audit.id),
        context.stripUndefined({ ...params.audit, isDemo: false }),
      );
      return saved;
    });
  } catch (err) {
    context.mapFirestoreError(err, 'addEvidenceRecord');
  }
}
