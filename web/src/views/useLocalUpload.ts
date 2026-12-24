import { computed, ref, type Ref } from 'vue';
import { useSession } from '../composables/useSession.js';

export function useLocalUpload(localAudioEnabled: Ref<boolean>, upload: (files: File[]) => void) {
  const { can, guestCan, isGuest } = useSession();
  const isDragging = ref(false);
  // Upload is server-wide. A temporary DJ grant for one room does not apply.
  const hasUploadPermission = computed(() =>
    isGuest.value ? guestCan('uploadLocalAudio') : can('player.queue'),
  );
  const canUpload = computed(() => localAudioEnabled.value && hasUploadPermission.value);

  function handleDrop(event: DragEvent) {
    isDragging.value = false;
    if (canUpload.value) upload(Array.from(event.dataTransfer?.files ?? []));
  }

  function handleFileSelect(event: Event) {
    const input = event.target as HTMLInputElement;
    if (canUpload.value) upload(Array.from(input.files ?? []));
    input.value = '';
  }

  return { hasUploadPermission, canUpload, isDragging, handleDrop, handleFileSelect };
}
