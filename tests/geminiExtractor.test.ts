import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { MockGoogleGenAI, mockGenerateContent } = vi.hoisted(() => {
  const mockGenerateContent = vi.fn();
  return {
    mockGenerateContent,
    MockGoogleGenAI: class {
      models = { generateContent: mockGenerateContent };
    },
  };
});

vi.mock('@google/genai', () => ({
  GoogleGenAI: MockGoogleGenAI,
  Type: {
    OBJECT: 'OBJECT',
    STRING: 'STRING',
    NUMBER: 'NUMBER',
    ARRAY: 'ARRAY',
  },
}));

import { analyzeOfferWithGemini } from '../server/geminiExtractor.ts';

const validExtraction = {
  companyName: 'Northstar Labs',
  candidateName: null,
  jobTitle: 'Platform Engineer',
  annualCtc: 150000,
  fixedCompensation: 130000,
  variableCompensation: 20000,
  offerId: 'NS-101',
  joiningDate: '2026-12-01',
  expiryDate: null,
  issuingAuthority: null,
  anomalyWarnings: [],
};

describe('Gemini offer extraction', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('GEMINI_API_KEY', 'test-api-key');
    vi.stubEnv('GEMINI_MODEL', '');
  });

  afterEach(() => vi.unstubAllEnvs());

  it('returns a validated extraction and uses the configured default model', async () => {
    mockGenerateContent.mockResolvedValueOnce({ text: JSON.stringify(validExtraction) });

    const result = await analyzeOfferWithGemini('A complete sample offer letter for testing.');

    expect(result.status).toBe('COMPLETED');
    expect(result.extraction).toMatchObject(validExtraction);
    expect(mockGenerateContent).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'gemini-3.5-flash-lite' }),
    );
  });

  it('returns an error when the model responds with malformed JSON', async () => {
    mockGenerateContent.mockResolvedValueOnce({ text: '{not valid json' });

    const result = await analyzeOfferWithGemini('A complete sample offer letter for testing.');

    expect(result.status).toBe('ERROR');
    expect(result.extraction).toBeNull();
  });

  it('returns unavailable without calling Gemini when the API key is missing', async () => {
    vi.stubEnv('GEMINI_API_KEY', '');

    const result = await analyzeOfferWithGemini('A complete sample offer letter for testing.');

    expect(result.status).toBe('UNAVAILABLE');
    expect(mockGenerateContent).not.toHaveBeenCalled();
  });

  it('rejects short text without calling Gemini', async () => {
    const result = await analyzeOfferWithGemini('short');

    expect(result.status).toBe('ERROR');
    expect(result.extraction).toBeNull();
    expect(mockGenerateContent).not.toHaveBeenCalled();
  });
});
