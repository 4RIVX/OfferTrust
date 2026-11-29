import crypto from 'node:crypto';

const EPHEMERAL_RUNTIME_SECRET = crypto.randomBytes(32).toString('hex');

function getSigningSecret(): string {
  const configured = process.env.SESSION_SIGNING_SECRET?.trim();
  return configured && configured.length >= 16 ? configured : EPHEMERAL_RUNTIME_SECRET;
}

export function sha256Hex(input: Buffer | string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function generateCorrelationId(): string {
  return `cor_${crypto.randomBytes(8).toString('hex')}`;
}

export function generateSafeId(prefix: string): string {
  const cleanPrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '');
  return `${cleanPrefix}_${crypto.randomBytes(6).toString('hex')}`;
}

export function generateInternalOfferId(): string {
  const year = new Date().getUTCFullYear();
  const suffix = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `OT-${year}-${suffix}`;
}

export interface PdfValidationResult {
  valid: boolean;
  reason?: string;
}

export function validatePdfSignature(buffer: Buffer, maxBytes: number): PdfValidationResult {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { valid: false, reason: 'Uploaded file is empty.' };
  }
  if (buffer.length > maxBytes) {
    return {
      valid: false,
      reason: `File exceeds maximum allowed size of ${Math.round(maxBytes / (1024 * 1024))} MB.`,
    };
  }
  if (buffer.length < 16) {
    return { valid: false, reason: 'File is too small to be a valid PDF document.' };
  }
  const header = buffer.subarray(0, 5).toString('ascii');
  if (header !== '%PDF-') {
    return {
      valid: false,
      reason: 'Invalid file signature: document must begin with %PDF- magic bytes.',
    };
  }
  const tailSlice = buffer.subarray(Math.max(0, buffer.length - 1024)).toString('latin1');
  if (!tailSlice.includes('%%EOF') && !buffer.toString('latin1').includes('endobj')) {
    return {
      valid: false,
      reason: 'Malformed PDF structure: missing required PDF object/EOF markers.',
    };
  }
  return { valid: true };
}

export function sanitizeText(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/[<>]/g, '')
    .trim();
}

export interface DemoTokenPayload {
  uid: string;
  email: string;
  isDemo: true;
  exp: number;
}

export function signDemoToken(uid: string, email: string, ttlSeconds = 43200): string {
  const payload: DemoTokenPayload = {
    uid,
    email,
    isDemo: true,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = crypto
    .createHmac('sha256', getSigningSecret())
    .update(encodedPayload)
    .digest('base64url');
  return `demo.${encodedPayload}.${signature}`;
}

export function verifyDemoToken(token: string): DemoTokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'demo') return null;
  const [, encodedPayload, providedSig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(encodedPayload)
    .digest('base64url');

  const providedBuf = Buffer.from(providedSig);
  const expectedBuf = Buffer.from(expectedSig);
  if (providedBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(providedBuf, expectedBuf)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as DemoTokenPayload;
    if (!parsed.uid || !parsed.email || parsed.isDemo !== true) return null;
    if (typeof parsed.exp !== 'number' || parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}
