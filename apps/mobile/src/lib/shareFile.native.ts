// Use Expo's native attachment provider on both platforms. React Native Share
// does not attach Android files via its `url` field: never fall back to that.
import { Alert } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';

export type ShareFileOptions = {
  mimeType?: string;
  dialogTitle?: string;
  uti?: string;
  message?: string;
};

const DOCUMENT_TYPES: Record<string, { mimeType: string; uti: string }> = {
  pdf: { mimeType: 'application/pdf', uti: 'com.adobe.pdf' },
  xlsx: {
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    uti: 'org.openxmlformats.spreadsheetml.sheet',
  },
  csv: { mimeType: 'text/csv', uti: 'public.comma-separated-values-text' },
};

function confirmDocumentShare(extension: string, bytes: number): Promise<boolean> {
  const size = bytes < 1024 * 1024
    ? `${Math.max(1, Math.ceil(bytes / 1024))} KB`
    : `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return new Promise((resolve) => {
    Alert.alert(
      `Share ${extension.toUpperCase()} (${size})`,
      'SMS/MMS groups, especially mixed iPhone/Android groups, may reject documents regardless of size. Choose Mail or a messaging app that supports documents; RCS support varies.\n\nFor text-only groups, send a restricted-access link from an approved file service instead. Opening the share sheet does not confirm delivery.',
      [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        { text: 'Choose app', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) }
    );
  });
}

export async function shareFileNative(filePath: string, opts: ShareFileOptions = {}) {
  if (!filePath.startsWith('file://')) {
    throw new Error('Download the attachment to this device before sharing it.');
  }
  const info = await FileSystem.getInfoAsync(filePath);
  if (!info.exists || info.isDirectory || !Number.isFinite(info.size) || info.size <= 0) {
    throw new Error('The attachment is missing or empty. Generate or download it again.');
  }
  if (!(await Sharing.isAvailableAsync())) {
    throw new Error('File sharing is unavailable on this device. No attachment was sent.');
  }

  const originalName = decodeURIComponent(filePath.split('/').pop() || 'attachment');
  const extension = originalName.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase() || '';
  const documentType = DOCUMENT_TYPES[extension];
  if (documentType && !(await confirmDocumentShare(extension, info.size))) return;

  // Keep a unique, correctly named copy in app cache. Do not delete it on share
  // completion: receiving apps may read asynchronously after the sheet closes.
  const baseDir = FileSystem.cacheDirectory;
  if (!baseDir) throw new Error('Unable to prepare an attachment: device cache is unavailable.');
  const directory = `${baseDir}shares/${Date.now()}-${Math.random().toString(36).slice(2)}/`;
  const stem = originalName.replace(/\.[a-z0-9]+$/i, '').replace(/[^a-z0-9_-]+/gi, '-').slice(0, 80) || 'attachment';
  const destination = `${directory}${stem}${extension ? `.${extension}` : ''}`;
  await FileSystem.makeDirectoryAsync(directory, { intermediates: true });
  await FileSystem.copyAsync({ from: filePath, to: destination });
  const copy = await FileSystem.getInfoAsync(destination);
  if (!copy.exists || copy.isDirectory || copy.size !== info.size) {
    throw new Error('Unable to prepare a complete attachment. Please try sharing again.');
  }

  try {
    await Sharing.shareAsync(destination, {
      mimeType: documentType?.mimeType ?? opts.mimeType,
      UTI: documentType?.uti ?? opts.uti,
      dialogTitle: opts.dialogTitle ?? 'Share attachment',
    });
  } catch {
    // Do not open another sheet/print dialog or share a private local URL as text.
    throw new Error('Unable to open file sharing. Your report is unchanged. Try again and choose Mail or another document-capable app.');
  }
}

export default { shareFileNative };
