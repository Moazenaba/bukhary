import { describe, expect, it } from 'vitest';
import { compareVersions, versionState, type Presence } from '../../src/services/monitorApi';

const p = (over: Partial<Presence>): Presence => ({
  userId: 'u', lastSeenAt: null, platform: null, appVersion: null, notificationsEnabled: null, hasDevice: false, testSentAt: null, testAckAt: null, ...over,
});

describe('app version per person', () => {
  it('compares versions part by part', () => {
    expect(compareVersions('1.1.45', '1.1.47')).toBeLessThan(0);
    expect(compareVersions('1.1.100', '1.1.47')).toBeGreaterThan(0);
    expect(compareVersions('1.1.47', '1.1.47')).toBe(0);
  });

  it('newest, older, or never opened; the phone app version wins over the website', () => {
    expect(versionState(p({ androidVersion: '1.1.47', platform: 'web', appVersion: 'web' }), '1.1.47')).toBe('latest');
    expect(versionState(p({ androidVersion: '1.1.45' }), '1.1.47')).toBe('old');
    expect(versionState(p({ platform: 'android', appVersion: '1.1.46' }), '1.1.47')).toBe('old');
    expect(versionState(p({ platform: 'web', appVersion: 'web' }), '1.1.47')).toBe('none');
    expect(versionState(undefined, '1.1.47')).toBe('none');
    expect(versionState(p({ androidVersion: '1.1.45' }), null)).toBeNull();
  });
});
