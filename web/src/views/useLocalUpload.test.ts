import { afterEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import { useSession } from '../composables/useSession.js';
import { useLocalUpload } from './useLocalUpload.js';

async function refresh(user: unknown) {
  vi.stubGlobal('fetch', async () => Response.json(user));
  await useSession().refreshPermissions();
}

afterEach(() => vi.unstubAllGlobals());

describe('search page local upload', () => {
  const file = new File(['video'], 'clip.mp4', { type: 'video/mp4' });
  const drop = { dataTransfer: { files: [file] } } as unknown as DragEvent;
  const select = () => ({ target: { files: [file], value: file.name } } as unknown as Event);

  it.each([undefined, false, 'true', 1])('keeps queue access without uploading when uploadLocalAudio is %j', async (uploadLocalAudio) => {
    await refresh({ role: 'guest', guest: { addToQueue: true, uploadLocalAudio } });
    const submit = vi.fn();
    const panel = useLocalUpload(ref(true), submit);
    expect(panel.canUpload.value).toBe(false);
    panel.handleDrop(drop);
    panel.handleFileSelect(select());
    expect(submit).not.toHaveBeenCalled();
    expect(useSession().guestCan('addToQueue')).toBe(true);
  });

  it('checks both the local source and current session before submitting files', async () => {
    const enabled = ref(false);
    const submit = vi.fn();
    const panel = useLocalUpload(enabled, submit);
    await refresh({ role: 'guest', guest: { uploadLocalAudio: true, addToQueue: false } });
    expect(panel.canUpload.value).toBe(false);
    panel.handleDrop(drop);
    expect(submit).not.toHaveBeenCalled();
    enabled.value = true;
    expect(panel.canUpload.value).toBe(true);
    panel.handleDrop(drop);
    panel.handleFileSelect(select());
    expect(submit).toHaveBeenCalledTimes(2);
    expect(submit).toHaveBeenCalledWith([file]);
    expect(useSession().guestCan('addToQueue')).toBe(false);
    await refresh({ role: 'guest', guest: {} });
    panel.handleFileSelect(select());
    expect(submit).toHaveBeenCalledTimes(2);
  });

  it('allows admins and members with permanent queue access', async () => {
    const panel = useLocalUpload(ref(true), vi.fn());
    await refresh({ role: 'member', capabilities: ['player.control'] });
    expect(panel.canUpload.value).toBe(false);
    await refresh({ role: 'member', capabilities: ['player.queue'] });
    expect(panel.canUpload.value).toBe(true);
    await refresh({ role: 'admin' });
    expect(panel.canUpload.value).toBe(true);
  });
});
