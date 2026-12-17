export interface Report {
  version: string;
  checkedAt: string;
  connected: boolean;
  playing: boolean;
  paused: boolean;
  volume: number;
  queueSize: number;
  encryptedVoice: boolean;
  ffmpegAvailable: boolean;
  source: { platform: string; status: string };
  sourceEnabled: boolean | null;
  decodeFailed: boolean;
  last10s: { decoded: number; accepted: number; padding: number; retrying: number; failed: number; unavailable: number };
  toneActive: boolean;
}

const messages: Record<string, string> = {
  risk_control: '平台暂时限制请求，请稍后再试。',
  vip_required: '请检查播放账号的会员权限。',
  no_copyright: '该歌曲不可用，请更换版本。',
  quality_denied: '请降低音质后重试。',
  upstream_request_failed: '音源请求失败，请检查平台连接。',
  provider_verification_required: '请在音乐平台完成验证。',
  unknown: '未取得播放地址，请尝试其他曲目。',
  resolving: '正在获取播放地址，请稍后重新检查。',
};
export function diagnose(r: Report): string {
  if (!r.connected) return '未连接 TeamSpeak，请检查服务器地址、端口和频道。';
  if (!r.volume) return '机器人音量为零，请先调高音量。';
  if (r.sourceEnabled === false || r.source.status === 'disabled') return '上次点歌的音源已关闭，请选择已启用的音源。';
  const f = r.last10s;
  if (f.failed || f.unavailable || f.retrying) return '语音发送出现异常，请检查网络和 TeamSpeak 连接。';
  if (r.paused) return '已暂停，请恢复播放，并检查无人暂停设置。';
  if (messages[r.source.status]) return messages[r.source.status];
  if (!r.ffmpegAvailable) return '无法运行 FFmpeg，请检查安装和执行权限。';
  if (r.decodeFailed) return '上次解码异常中断，请检查 FFmpeg 和取流情况。';
  if (!r.playing) return '当前空闲，可发送测试音以检查语音通路。';
  if (!f.decoded) return '最近没有解码出音频，若持续无声请检查取流和 FFmpeg。';
  return '已向 TeamSpeak 提交音频帧。请听众确认声音，若无声请检查发言权限、频道加密和本机静音。';
}
