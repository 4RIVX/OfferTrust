import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useNavigate } from 'react-router-dom';
import { z } from 'zod';
import { AlertTriangle, CheckCircle2, FileUp, Sparkles } from 'lucide-react';
import { AppShell } from '../components/AppShell';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import { validateCompensationBreakdown } from '../shared/domain';
import { createOfferSchema } from '../shared/schemas';
import type { AIExtractedOfferFields, Offer } from '../shared/types';

type OfferFormValues = z.input<typeof createOfferSchema>;

interface UploadDocumentResponse {
  document: {
    id: string;
    originalFileName: string;
    sizeBytes: number;
    sha256: string;
    duplicateDetected: boolean;
    duplicateOfDocumentId: string | null;
    similarityWarning: boolean;
    similarityScore: number;
    similarDocumentId: string | null;
    extractedTextPreview: string;
    aiStatus: 'COMPLETED' | 'UNAVAILABLE' | 'ERROR' | 'SKIPPED_NO_CONSENT';
    aiError: string | null;
    aiExtraction: AIExtractedOfferFields | null;
  };
}

function createSampleOfferPdfFile(company: string, title: string, ctc: number): File {
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const lines = [
    `${company.toUpperCase()} - OFFICIAL OFFER LETTER`,
    `Offer Reference: OFR-2026-${Math.floor(1000 + Math.random() * 8999)}`,
    `Position: ${title}`,
    `Annual CTC: USD ${ctc}`,
    `Fixed Pay: USD ${Math.round(ctc * 0.85)} | Variable: USD ${Math.round(ctc * 0.15)}`,
    `Joining Date: 2027-02-15 | Expiry Date: 2026-12-31`,
  ];
  const commands = lines
    .map((line, i) => `${i === 0 ? 54 : 0} ${i === 0 ? 740 : -20} Td (${esc(line)}) Tj`)
    .join('\n');
  const stream = `BT\n/F1 11 Tf\n${commands}\nET`;
  const pdf = `%PDF-1.4
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj
2 0 obj
<< /Type /Pages /Kids [3 0 R] /Count 1 >>
endobj
3 0 obj
<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>
endobj
4 0 obj
<< /Length ${stream.length} >>
stream
${stream}
endstream
endobj
5 0 obj
<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>
endobj
trailer
<< /Size 6 /Root 1 0 R >>
%%EOF`;
  return new File([pdf], `${company.replace(/\s+/g, '_')}_Offer_Letter.pdf`, {
    type: 'application/pdf',
  });
}

export function UploadOfferPage() {
  useAuth();
  const navigate = useNavigate();
  const [uploadingPdf, setUploadingPdf] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [uploadedDoc, setUploadedDoc] = useState<UploadDocumentResponse['document'] | null>(null);
  const [aiConsent, setAiConsent] = useState(false);

  const {
    register,
    watch,
    setValue,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<OfferFormValues>({
    resolver: zodResolver(createOfferSchema),
    defaultValues: {
      companyName: '',
      jobTitle: '',
      jobLocation: '',
      experienceLevel: 'MID',
      annualCtc: 160000,
      fixedCompensation: 140000,
      variableCompensation: 20000,
      currency: 'USD',
      joiningDate: '2027-02-15',
      expiryDate: '2026-12-31',
      externalOfferCode: '',
      acknowledgeDiscrepancy: false,
    },
  });

  const annualCtc = Number(watch('annualCtc') || 0);
  const fixedComp = Number(watch('fixedCompensation') || 0);
  const varComp = Number(watch('variableCompensation') || 0);
  const compCheck = validateCompensationBreakdown(annualCtc, fixedComp, varComp);

  const processPdfFile = async (file: File) => {
    setUploadError(null);
    setUploadingPdf(true);
    try {
      const formData = new FormData();
      formData.append('file', file);
      formData.append('aiConsent', String(aiConsent));
      const res = await apiFetch<UploadDocumentResponse>('/api/documents/upload', {
        method: 'POST',
        body: formData,
      });
      setUploadedDoc(res.document);

      const ai = res.document.aiExtraction;
      if (ai) {
        if (ai.companyName) setValue('companyName', ai.companyName);
        if (ai.jobTitle) setValue('jobTitle', ai.jobTitle);
        if (ai.annualCtc) setValue('annualCtc', ai.annualCtc);
        if (ai.fixedCompensation) setValue('fixedCompensation', ai.fixedCompensation);
        if (ai.variableCompensation) setValue('variableCompensation', ai.variableCompensation);
        if (ai.offerId) setValue('externalOfferCode', ai.offerId);
        if (ai.joiningDate) setValue('joiningDate', ai.joiningDate);
        if (ai.expiryDate) setValue('expiryDate', ai.expiryDate);
      }
      setValue('documentId', res.document.id);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'PDF validation failed.');
    } finally {
      setUploadingPdf(false);
    }
  };

  const onSubmit = async (values: OfferFormValues) => {
    setSubmitError(null);
    try {
      const res = await apiFetch<{
        offer: Offer;
      }>('/api/offers', {
        method: 'POST',
        body: JSON.stringify(values),
      });
      navigate(`/offers/${res.offer.id}`);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Unable to submit offer.');
    }
  };

  return (
    <AppShell title="Upload Offer Letter" breadcrumb="Candidate / Offer Verification Pipeline">
      <div className="max-w-4xl space-y-6">
        {/* Stage 1-3: Private PDF Upload & Fingerprinting */}
        <section className="bg-white border border-slate-200 rounded-xl p-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-4">
            <div>
              <h2 className="text-base font-semibold text-slate-950">
                01. Private Offer Document Upload (PDF Only)
              </h2>
              <p className="text-sm text-slate-600 mt-0.5">
                Validates %PDF- signature, generates SHA-256 fingerprint, checks duplicates, and
                runs server-side Gemini extraction.
              </p>
            </div>
            <button
              type="button"
              disabled={uploadingPdf}
              onClick={() => {
                const sample = createSampleOfferPdfFile(
                  watch('companyName') || 'Acme Cloud Systems',
                  watch('jobTitle') || 'Cloud Security Engineer',
                  Number(watch('annualCtc') || 172000),
                );
                void processPdfFile(sample);
              }}
              className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 border border-slate-200 rounded-lg hover:bg-slate-200 whitespace-nowrap shrink-0"
            >
              Generate & Upload Sample PDF
            </button>
          </div>

          <label
            htmlFor="offer-pdf-input"
            className="flex flex-col items-center justify-center border-2 border-dashed border-slate-300 rounded-xl p-6 cursor-pointer hover:border-slate-500 hover:bg-slate-50 focus-within:ring-2 focus-within:ring-slate-900 focus-within:border-slate-500 transition-colors"
          >
            <FileUp className="w-6 h-6 text-slate-600 mb-2" aria-hidden="true" />
            <span className="text-sm font-medium text-slate-900">
              {uploadingPdf
                ? 'Validating PDF & Computing SHA-256...'
                : 'Select Offer Letter PDF (Max 5 MB)'}
            </span>
            <span className="text-xs text-slate-500 mt-1">
              Stored privately in server vault — never exposed via public URLs
            </span>
            <input
              id="offer-pdf-input"
              type="file"
              accept="application/pdf,.pdf"
              aria-invalid={Boolean(uploadError)}
              aria-describedby={uploadError ? 'offer-upload-error' : undefined}
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void processPdfFile(file);
              }}
            />
          </label>

          <label className="mt-4 flex items-start gap-2.5 p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-700 cursor-pointer">
            <input
              id="ai-consent-checkbox"
              type="checkbox"
              checked={aiConsent}
              onChange={(e) => setAiConsent(e.target.checked)}
              className="mt-0.5 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
            />
            <span>
              <strong className="text-slate-900">Optional AI Extraction Consent:</strong> I consent
              to server-side Gemini advisory analysis of this offer letter. Direct personal
              identifiers (emails, phone numbers, and government/bank IDs) are redacted before AI
              processing.
            </span>
          </label>

          {uploadError && (
            <div
              id="offer-upload-error"
              role="alert"
              className="mt-4 p-3 text-sm text-red-800 bg-red-50 border border-red-200 rounded-lg"
            >
              {uploadError}
            </div>
          )}

          {uploadedDoc && (
            <div className="mt-4 p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-2.5 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-slate-900 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-700" aria-hidden="true" />
                  {uploadedDoc.originalFileName} ({Math.round(uploadedDoc.sizeBytes / 1024)} KB)
                </span>
                <span className="text-xs font-mono text-slate-600">
                  SHA-256: {uploadedDoc.sha256.slice(0, 20)}...
                </span>
              </div>

              {uploadedDoc.duplicateDetected && (
                <div
                  role="alert"
                  className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-amber-900 text-xs flex items-start gap-2"
                >
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>
                    Exact SHA-256 duplicate detected (matches existing document{' '}
                    <span className="font-mono">{uploadedDoc.duplicateOfDocumentId}</span>). Your
                    submission will be linked and flagged for administrator review.
                  </span>
                </div>
              )}

              {uploadedDoc.similarityWarning && !uploadedDoc.duplicateDetected && (
                <div
                  role="status"
                  className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-amber-900 text-xs flex items-start gap-2"
                >
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>
                    Text similarity warning ({Math.round(uploadedDoc.similarityScore * 100)}% match
                    with existing document). This triggers a verification review notice only.
                  </span>
                </div>
              )}

              {uploadedDoc.aiExtraction ? (
                <div className="p-3 bg-white border border-slate-200 rounded-lg text-xs text-slate-700 space-y-1">
                  <p className="font-semibold text-slate-900 flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-slate-700" aria-hidden="true" />
                    AI Structured Extraction Completed (Advisory Only)
                  </p>
                  <p>{uploadedDoc.aiExtraction.disclaimer}</p>
                </div>
              ) : (
                <p className="text-xs text-slate-500">
                  PDF text extracted ({uploadedDoc.extractedTextPreview.length} chars).{' '}
                  {uploadedDoc.aiError ? `AI extraction note: ${uploadedDoc.aiError}` : ''}
                </p>
              )}
            </div>
          )}
        </section>

        {/* Offer Metadata Form */}
        <section className="bg-white border border-slate-200 rounded-xl p-6">
          <h2 className="text-base font-semibold text-slate-950 mb-4">
            02. Offer & Compensation Details
          </h2>

          {submitError && (
            <div
              role="alert"
              className="mb-4 p-3 text-sm text-red-800 bg-red-50 border border-red-200 rounded-lg"
            >
              {submitError}
            </div>
          )}

          <form onSubmit={handleSubmit(onSubmit)} className="space-y-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="offer-company"
                  className="block text-sm font-medium text-slate-800 mb-1"
                >
                  Company Name
                </label>
                <input
                  id="offer-company"
                  type="text"
                  placeholder="Acme Cloud Systems"
                  {...register('companyName')}
                  aria-invalid={Boolean(errors.companyName)}
                  aria-describedby={errors.companyName ? 'offer-company-error' : undefined}
                  className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg"
                />
                {errors.companyName && (
                  <p id="offer-company-error" className="text-xs text-red-700 mt-1">
                    {errors.companyName.message}
                  </p>
                )}
              </div>

              <div>
                <label
                  htmlFor="offer-code"
                  className="block text-sm font-medium text-slate-800 mb-1"
                >
                  Offer Identifier (from Letter)
                </label>
                <input
                  id="offer-code"
                  type="text"
                  placeholder="OFR-2026-ACME-1200"
                  {...register('externalOfferCode')}
                  aria-invalid={Boolean(errors.externalOfferCode)}
                  aria-describedby={errors.externalOfferCode ? 'offer-code-error' : undefined}
                  className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                />
                {errors.externalOfferCode && (
                  <p id="offer-code-error" className="text-xs text-red-700 mt-1">
                    {errors.externalOfferCode.message}
                  </p>
                )}
              </div>

              <div>
                <label
                  htmlFor="offer-title"
                  className="block text-sm font-medium text-slate-800 mb-1"
                >
                  Job Title
                </label>
                <input
                  id="offer-title"
                  type="text"
                  placeholder="Senior Backend Engineer"
                  {...register('jobTitle')}
                  aria-invalid={Boolean(errors.jobTitle)}
                  aria-describedby={errors.jobTitle ? 'offer-title-error' : undefined}
                  className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg"
                />
                {errors.jobTitle && (
                  <p id="offer-title-error" className="text-xs text-red-700 mt-1">
                    {errors.jobTitle.message}
                  </p>
                )}
              </div>

              <div>
                <label
                  htmlFor="offer-location"
                  className="block text-sm font-medium text-slate-800 mb-1"
                >
                  Job Location
                </label>
                <input
                  id="offer-location"
                  type="text"
                  placeholder="San Francisco, CA"
                  {...register('jobLocation')}
                  aria-invalid={Boolean(errors.jobLocation)}
                  aria-describedby={errors.jobLocation ? 'offer-location-error' : undefined}
                  className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg"
                />
                {errors.jobLocation && (
                  <p id="offer-location-error" className="text-xs text-red-700 mt-1">
                    {errors.jobLocation.message}
                  </p>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
              <div>
                <label
                  htmlFor="offer-ctc"
                  className="block text-sm font-medium text-slate-800 mb-1"
                >
                  Annual CTC (USD)
                </label>
                <input
                  id="offer-ctc"
                  type="number"
                  {...register('annualCtc')}
                  aria-invalid={Boolean(errors.annualCtc)}
                  aria-describedby={errors.annualCtc ? 'offer-ctc-error' : undefined}
                  className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg font-mono tabular-nums"
                />
                {errors.annualCtc && (
                  <p id="offer-ctc-error" className="text-xs text-red-700 mt-1">
                    {errors.annualCtc.message}
                  </p>
                )}
              </div>
              <div>
                <label
                  htmlFor="offer-fixed"
                  className="block text-sm font-medium text-slate-800 mb-1"
                >
                  Fixed Compensation
                </label>
                <input
                  id="offer-fixed"
                  type="number"
                  {...register('fixedCompensation')}
                  aria-invalid={Boolean(errors.fixedCompensation)}
                  aria-describedby={errors.fixedCompensation ? 'offer-fixed-error' : undefined}
                  className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg font-mono tabular-nums"
                />
                {errors.fixedCompensation && (
                  <p id="offer-fixed-error" className="text-xs text-red-700 mt-1">
                    {errors.fixedCompensation.message}
                  </p>
                )}
              </div>
              <div>
                <label
                  htmlFor="offer-var"
                  className="block text-sm font-medium text-slate-800 mb-1"
                >
                  Variable Compensation
                </label>
                <input
                  id="offer-var"
                  type="number"
                  {...register('variableCompensation')}
                  aria-invalid={Boolean(errors.variableCompensation)}
                  aria-describedby={errors.variableCompensation ? 'offer-var-error' : undefined}
                  className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg font-mono tabular-nums"
                />
                {errors.variableCompensation && (
                  <p id="offer-var-error" className="text-xs text-red-700 mt-1">
                    {errors.variableCompensation.message}
                  </p>
                )}
              </div>
              <div>
                <label
                  htmlFor="offer-level"
                  className="block text-sm font-medium text-slate-800 mb-1"
                >
                  Experience Level
                </label>
                <select
                  id="offer-level"
                  {...register('experienceLevel')}
                  className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="ENTRY">Entry</option>
                  <option value="MID">Mid</option>
                  <option value="SENIOR">Senior</option>
                  <option value="LEAD">Lead</option>
                  <option value="EXECUTIVE">Executive</option>
                </select>
              </div>
            </div>

            {compCheck.hasDiscrepancyWarning && (
              <div
                role="alert"
                className="p-4 bg-amber-50 border border-amber-200 rounded-lg space-y-2"
              >
                <p className="text-sm font-medium text-amber-900">{compCheck.warningMessage}</p>
                <label className="inline-flex items-center gap-2 text-xs text-amber-900">
                  <input type="checkbox" {...register('acknowledgeDiscrepancy')} />
                  <span>Acknowledge compensation discrepancy warning and submit for review</span>
                </label>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="offer-joining"
                  className="block text-sm font-medium text-slate-800 mb-1"
                >
                  Joining Date
                </label>
                <input
                  id="offer-joining"
                  type="date"
                  {...register('joiningDate')}
                  aria-invalid={Boolean(errors.joiningDate)}
                  aria-describedby={errors.joiningDate ? 'offer-joining-error' : undefined}
                  className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg"
                />
                {errors.joiningDate && (
                  <p id="offer-joining-error" className="text-xs text-red-700 mt-1">
                    {errors.joiningDate.message}
                  </p>
                )}
              </div>
              <div>
                <label
                  htmlFor="offer-expiry"
                  className="block text-sm font-medium text-slate-800 mb-1"
                >
                  Offer Expiry Date
                </label>
                <input
                  id="offer-expiry"
                  type="date"
                  {...register('expiryDate')}
                  aria-invalid={Boolean(errors.expiryDate)}
                  aria-describedby={errors.expiryDate ? 'offer-expiry-error' : undefined}
                  className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg"
                />
                {errors.expiryDate && (
                  <p id="offer-expiry-error" className="text-xs text-red-700 mt-1">
                    {errors.expiryDate.message}
                  </p>
                )}
              </div>
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => navigate('/dashboard/candidate')}
                className="px-4 py-2 text-sm font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-100"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSubmitting}
                className="px-6 py-2.5 text-sm font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-60"
              >
                {isSubmitting ? 'Submitting Offer...' : 'Submit for Verification'}
              </button>
            </div>
          </form>
        </section>
      </div>
    </AppShell>
  );
}
