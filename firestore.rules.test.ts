import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('Firestore Security Rules Structural Invariant Audit', () => {
  const rulesText = fs
    .readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8')
    .replace(/\r\n/g, '\n');

  it('enforces default-deny catch-all and rules_version 2 without hardcoded admin emails', () => {
    expect(rulesText).toContain("rules_version = '2';");
    expect(rulesText).toContain(
      'match /{document=**} {\n      allow read, write: if false;\n    }',
    );
    expect(rulesText).not.toContain('arivumathi224');
  });

  it('protects every collection in firebase-blueprint.json with explicit match blocks', () => {
    const blueprint = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'firebase-blueprint.json'), 'utf8'),
    ) as { firestore: Record<string, unknown> };

    for (const collectionPath of Object.keys(blueprint.firestore)) {
      const collectionName = collectionPath.split('/')[1];
      expect(rulesText).toContain(`match /${collectionName}/`);
    }
  });

  it('locks down all client writes so only the backend Admin SDK writes authoritative records', () => {
    expect(rulesText).toMatch(
      /match \/users\/\{userId\}[\s\S]*?allow create, update, delete: if false;/,
    );
    expect(rulesText).toMatch(
      /match \/offers\/\{offerId\}[\s\S]*?allow create, update, delete: if false;/,
    );
    expect(rulesText).toMatch(
      /match \/consentRequests\/\{consentId\}[\s\S]*?allow create, update, delete: if false;/,
    );
    expect(rulesText).toMatch(
      /match \/auditLogs\/\{auditId\}[\s\S]*?allow create, update, delete: if false;/,
    );
  });

  it('restricts blacklist, investigations, and evidence to verified platform admins', () => {
    expect(rulesText).toMatch(
      /match \/blacklistRecords\/\{blId\}[\s\S]*?allow get, list: if isPlatformAdmin\(\);/,
    );
    expect(rulesText).toMatch(
      /match \/investigations\/\{invId\}[\s\S]*?allow get, list: if isPlatformAdmin\(\);/,
    );
    expect(rulesText).toMatch(
      /match \/evidenceRecords\/\{evId\}[\s\S]*?allow get, list: if isPlatformAdmin\(\);/,
    );
  });

  it('mandates email_verified == true, consent grant expiration/revocation checks, and strict id regex checks', () => {
    expect(rulesText).toContain('request.auth.token.email_verified == true');
    expect(rulesText).toContain('hasActiveConsentGrant(offerId)');
    expect(rulesText).toContain("id.matches('^[a-zA-Z0-9_\\\\-]+$')");
  });
});
