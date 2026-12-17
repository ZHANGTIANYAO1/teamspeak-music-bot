import { describe, expect, it } from 'vitest';
import { diagnose, type Report } from './roomDiagnostics.js';

const report: Report = {
  version: '1.18.0', checkedAt: 'now', connected: true, playing: true, paused: false, volume: 70,
  queueSize: 1, encryptedVoice: false, ffmpegAvailable: true, toneActive: false, decodeFailed: false,
  sourceEnabled: true, source: { platform: 'netease', status: 'ready' },
  last10s: { decoded: 100, accepted: 100, retrying: 0, failed: 0, unavailable: 0, padding: 0 },
};
describe('playback diagnosis', () => {
  it('distinguishes voice faults from missing decoded frames and listener confirmation', () => {
    expect(diagnose({ ...report, connected: false })).toContain('未连接');
    expect(diagnose({ ...report, last10s: { ...report.last10s, failed: 1 } })).toContain('语音发送');
    expect(diagnose({ ...report, last10s: { ...report.last10s, decoded: 0, accepted: 0, padding: 100 } })).toContain('没有解码');
    expect(diagnose(report)).toContain('听众确认');
  });
  it('explains disabled source, account, volume, pause and dependency problems', () => {
    expect(diagnose({ ...report, sourceEnabled: false })).toContain('已关闭');
    expect(diagnose({ ...report, source: { platform: 'qq', status: 'vip_required' } })).toContain('会员');
    expect(diagnose({ ...report, volume: 0 })).toContain('音量');
    expect(diagnose({ ...report, paused: true })).toContain('暂停');
    expect(diagnose({ ...report, ffmpegAvailable: false })).toContain('FFmpeg');
  });
});
