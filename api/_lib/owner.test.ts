import { describe, expect, it } from 'vitest';
import { checkOwner, parseAllowedUids, resolveLineTestTarget } from './owner';

describe('parseAllowedUids', () => {
  it('splits by comma and whitespace and drops blanks', () => {
    expect(parseAllowedUids(' uidA, uidB\nuidC ,, ')).toEqual(['uidA', 'uidB', 'uidC']);
  });

  it('returns an empty list when unset', () => {
    expect(parseAllowedUids(undefined)).toEqual([]);
    expect(parseAllowedUids('   ')).toEqual([]);
  });
});

describe('checkOwner', () => {
  it('allows any signed-in user but marks them unverified when no allow-list is set', () => {
    expect(checkOwner('someone', [])).toEqual({ allowed: true, ownerVerified: false });
  });

  it('allows only listed UIDs once the allow-list is set', () => {
    expect(checkOwner('uidA', ['uidA'])).toEqual({ allowed: true, ownerVerified: true });
    expect(checkOwner('stranger', ['uidA'])).toEqual({ allowed: false, ownerVerified: false });
  });
});

describe('resolveLineTestTarget', () => {
  it('lets a verified owner test another LINE user ID', () => {
    expect(resolveLineTestTarget('Unew', 'Userver', true)).toBe('Unew');
  });

  it('falls back to the server ID when the owner sends none', () => {
    expect(resolveLineTestTarget('', 'Userver', true)).toBe('Userver');
  });

  it('ignores a requested ID from an unverified caller', () => {
    expect(resolveLineTestTarget('Uattacker', 'Userver', false)).toBe('Userver');
  });
});
