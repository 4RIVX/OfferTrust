import { GoogleGenAI, Type } from '@google/genai';
import { PDFParse } from 'pdf-parse';
import { aiExtractedOfferSchema } from '../src/shared/schemas.ts';
import type { AIExtractedOfferFields } from '../src/shared/types.ts';

export async function extractPdfText(pdfBuffer: Buffer): Promise<string> {
  const parser = new PDFParse({ data: pdfBuffer });
  try {
    const result = await parser.getText();
    return (result?.text ?? '').trim();
  } finally {
    await parser.destroy();
  }
}

export async function analyzeOfferWithGemini(extractedText: string): Promise<{
  extraction: AIExtractedOfferFields | null;
  status: 'COMPLETED' | 'UNAVAILABLE' | 'ERROR';
  errorMessage?: string;
}> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return {
      extraction: null,
      status: 'UNAVAILABLE',
      errorMessage: 'GEMINI_API_KEY is not configured in server secrets.',
    };
  }

  if (!extractedText || extractedText.length < 12) {
    return {
      extraction: null,
      status: 'ERROR',
      errorMessage: 'PDF contains insufficient extractable text for AI analysis.',
    };
  }

  try {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: `Extract structured recruitment offer details and detect potential anomalies (e.g., inconsistent math, missing issuing authority, suspicious phrasing, altered compensation patterns) from this offer letter text:\n\n${extractedText.slice(0, 12000)}`,
      config: {
        systemInstruction:
          'You are an objective recruitment document extraction assistant. Extract exact fields found in the text. Return null for any field not clearly present. Never invent values. Flag concrete anomalies in anomalyWarnings.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            companyName: { type: Type.STRING, nullable: true },
            candidateName: { type: Type.STRING, nullable: true },
            jobTitle: { type: Type.STRING, nullable: true },
            annualCtc: { type: Type.NUMBER, nullable: true },
            fixedCompensation: { type: Type.NUMBER, nullable: true },
            variableCompensation: { type: Type.NUMBER, nullable: true },
            offerId: { type: Type.STRING, nullable: true },
            joiningDate: { type: Type.STRING, nullable: true },
            expiryDate: { type: Type.STRING, nullable: true },
            issuingAuthority: { type: Type.STRING, nullable: true },
            anomalyWarnings: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
          },
        },
      },
    });

    const rawJson = (response.text ?? '{}').trim();
    const parsedJson = JSON.parse(rawJson);
    const validated = aiExtractedOfferSchema.parse(parsedJson);

    return {
      extraction: {
        ...validated,
        disclaimer:
          'AI-extracted fields are advisory only and are never treated as verified proof without company or administrator confirmation.',
      },
      status: 'COMPLETED',
    };
  } catch (err) {
    return {
      extraction: null,
      status: 'ERROR',
      errorMessage: err instanceof Error ? err.message : 'Gemini extraction failed.',
    };
  }
}
