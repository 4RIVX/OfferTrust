import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('Firestore Security Rules Structural & Dirty-Dozen Invariant Audit', () => {
  const rulesText = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');

  it('enforces default-deny catch-all and rules_version 2', () => {
    expect(rulesText).toContain("rules_version = '2';");
    expect(rulesText).toContain('match /{document=**} {\n      allow read, write: if false;\n    }');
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

  it('prevents privilege escalation on user profiles and self-verification on offers', () => {
    expect(rulesText).toContain("incoming().role in ['CANDIDATE', 'HR', 'COMPANY_ADMIN', 'PLACEMENT_COORDINATOR']");
    expect(rulesText).toContain('incoming().role == existing().role');
    expect(rulesText).toContain('existing().candidateUid != request.auth.uid');
  });

  it('keeps auditLogs and verificationEvents append-only and blacklistRecords restricted to admins', () => {
    expect(rulesText).toMatch(/match \/auditLogs\/\{auditId\}[\s\S]*?allow update, delete: if false;/);
    expect(rulesText).toMatch(/match \/verificationEvents\/\{eventId\}[\s\S]*?allow update, delete: if false;/);
    expect(rulesText).toMatch(/match \/blacklistRecords\/\{blId\}[\s\S]*?allow get: if isValidId\(blId\) && isPlatformAdmin\(\);/);
  });

  it('mandates email_verified == true and strict id regex checks', () => {
    expect(rulesText).toContain('request.auth.token.email_verified == true');
    expect(rulesText).toContain("id.matches('^[a-zA-Z0-9_\\\\-]+$')");
  });
});
