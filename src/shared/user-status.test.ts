import { describe, expect, it } from 'vitest';

import {
  getStatusDisplay,
  hasAllArchiveAccess,
  isApprovedMember,
  isFormerMember,
  isFriend,
  isMember,
  isStaff,
} from './user-status';

describe('shared.user-status.getStatusDisplay', () => {
  it('returns "newbie" for empty roles', () => {
    const s = getStatusDisplay([]);
    expect(s.code).toBe('newbie');
    expect(s.emoji).toBeTruthy();
    expect(s.text).toBeTruthy();
  });

  it('prefers banned over everything', () => {
    expect(getStatusDisplay(['banned', 'preapproved', 'plus']).code).toBe('banned');
    expect(getStatusDisplay(['selfBanned', 'preapproved']).code).toBe('selfBanned');
  });

  it('returns "super" when present', () => {
    expect(getStatusDisplay(['super', 'admin']).code).toBe('super');
  });

  it('returns "admin" before "preapproved"', () => {
    expect(getStatusDisplay(['admin', 'preapproved']).code).toBe('admin');
  });

  it('returns "preapproved" when approved but not yet a paying member', () => {
    expect(getStatusDisplay(['preapproved']).code).toBe('preapproved');
  });

  it('returns "pending" for applicants', () => {
    expect(getStatusDisplay(['pending']).code).toBe('pending');
  });

  it('returns "rejected" only when not also preapproved/admin', () => {
    expect(getStatusDisplay(['rejected']).code).toBe('rejected');
    expect(getStatusDisplay(['rejected', 'preapproved']).code).toBe('preapproved');
  });

  it('returns "friend" above preapproved, below staff', () => {
    expect(getStatusDisplay(['friend']).code).toBe('friend');
    expect(getStatusDisplay(['friend', 'preapproved']).code).toBe('friend');
    expect(getStatusDisplay(['admin', 'friend']).code).toBe('admin');
  });
});

describe('shared.user-status.isFriend / hasAllArchiveAccess', () => {
  it('isFriend only for the friend role', () => {
    expect(isFriend(['friend'])).toBe(true);
    expect(isFriend(['preapproved'])).toBe(false);
    expect(isFriend(['admin'])).toBe(false);
  });

  it('hasAllArchiveAccess for friends and staff, not paying members', () => {
    expect(hasAllArchiveAccess(['friend'])).toBe(true);
    expect(hasAllArchiveAccess(['admin'])).toBe(true);
    expect(hasAllArchiveAccess(['super'])).toBe(true);
    expect(hasAllArchiveAccess(['preapproved'])).toBe(false);
    expect(hasAllArchiveAccess(['regular'])).toBe(false);
    expect(hasAllArchiveAccess([])).toBe(false);
  });

  it('a friend is an approved member but NOT staff', () => {
    expect(isApprovedMember(['friend'])).toBe(true);
    expect(isStaff(['friend'])).toBe(false);
    expect(isMember(['friend'])).toBe(true);
  });
});

describe('shared.user-status.isMember', () => {
  it('true when preapproved (paying access flows downstream)', () => {
    expect(isMember(['preapproved'])).toBe(true);
  });
  it('false for newbie/pending/rejected/banned', () => {
    expect(isMember([])).toBe(false);
    expect(isMember(['pending'])).toBe(false);
    expect(isMember(['rejected'])).toBe(false);
    expect(isMember(['banned'])).toBe(false);
  });
});

describe('shared.user-status.isApprovedMember', () => {
  it('true for preapproved / paid / staff', () => {
    expect(isApprovedMember(['preapproved'])).toBe(true);
    expect(isApprovedMember(['former'])).toBe(false);
    expect(isFormerMember(['former'])).toBe(true);
    expect(isFormerMember(['former', 'preapproved'])).toBe(false);
    expect(isApprovedMember(['regular'])).toBe(true);
    expect(isApprovedMember(['plus'])).toBe(true);
    expect(isApprovedMember(['super'])).toBe(true);
  });

  it('false for newbie / pending / rejected / banned', () => {
    expect(isApprovedMember([])).toBe(false);
    expect(isApprovedMember(['pending'])).toBe(false);
    expect(isApprovedMember(['rejected'])).toBe(false);
    expect(isApprovedMember(['banned'])).toBe(false);
  });
});

describe('shared.user-status legacy "goblin" role', () => {
  it('is a full approved member, displayed like preapproved', () => {
    expect(isApprovedMember(['goblin'])).toBe(true);
    expect(isMember(['goblin'])).toBe(true);
    expect(getStatusDisplay(['goblin']).code).toBe('preapproved');
  });

  it('outranks pending/rejected so a legacy member is never gated', () => {
    expect(getStatusDisplay(['rejected', 'goblin']).code).toBe('preapproved');
    expect(getStatusDisplay(['pending', 'goblin']).code).toBe('preapproved');
  });

  it('still loses to banned and staff', () => {
    expect(getStatusDisplay(['banned', 'goblin']).code).toBe('banned');
    expect(getStatusDisplay(['admin', 'goblin']).code).toBe('admin');
  });

  it('is not staff and has no comped all-archive access', () => {
    expect(isStaff(['goblin'])).toBe(false);
    expect(hasAllArchiveAccess(['goblin'])).toBe(false);
  });
});

describe('shared.user-status.isStaff', () => {
  it('true for admin/adminPlus/super', () => {
    expect(isStaff(['admin'])).toBe(true);
    expect(isStaff(['adminPlus'])).toBe(true);
    expect(isStaff(['super'])).toBe(true);
  });
  it('false otherwise', () => {
    expect(isStaff([])).toBe(false);
    expect(isStaff(['preapproved'])).toBe(false);
    expect(isStaff(['polls'])).toBe(false);
  });
});
