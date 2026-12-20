import { ActivityIndicator, Alert, Platform, Text, View } from 'react-native';
import { useCallback } from 'react';
import { router, useFocusEffect } from 'expo-router';
import Button from './Button';
import { useExportTask } from '../hooks/useExportTask';
import { throwIfExportCancelled } from '../lib/exportTask';
import type { SubmissionSpreadsheet } from '../lib/exportSpreadsheet.native';

type Props = {
  reportId: string;
  teamId: string | null;
  payload: SubmissionSpreadsheet;
  fileNamePrefix: string;
  ready: boolean;
  onNotice: (kind: 'success' | 'error', message: string) => void;
};

export default function SubmissionSpreadsheetActions({ reportId, teamId, payload, fileNamePrefix, ready, onNotice }: Props) {
  const { progress, busy, run, cancel } = useExportTask(error => {
    const message = error instanceof Error ? error.message : 'Unable to create the spreadsheet. Try Save PDF.';
    Alert.alert('Spreadsheet export failed', message);
    onNotice('error', message);
  });

  useFocusEffect(useCallback(() => () => cancel(), [cancel]));

  const exportSpreadsheet = (destination: 'share' | 'chat') => run(async options => {
    if (!ready) throw new Error('Photos or products are not ready. Reload the report before exporting.');
    if (Platform.OS === 'web') {
      const mod = await import('../lib/exportSpreadsheet.web');
      throwIfExportCancelled(options.signal);
      await mod.downloadSubmissionSpreadsheet({
        ...payload, price_per_unit: String(payload.price_per_unit), on_shelf: String(payload.on_shelf),
        priority_level: String(payload.priority_level),
        tags: Array.isArray(payload.tags) ? payload.tags.join(', ') : String(payload.tags ?? ''),
      }, { fileNamePrefix });
      throwIfExportCancelled(options.signal);
      onNotice('success', 'Spreadsheet downloaded');
      return;
    }
    if (destination === 'chat' && !teamId) throw new Error('Cannot send a spreadsheet without a team.');
    const { buildReportSpreadsheet } = await import('../lib/buildReportSpreadsheet.native');
    throwIfExportCancelled(options.signal);
    const path = await buildReportSpreadsheet(payload, fileNamePrefix, options);
    // Cancel/back/unmount must never cause late navigation or a surprise share sheet.
    throwIfExportCancelled(options.signal);
    if (destination === 'chat') {
      router.push({
        pathname: '/chat/send-attachment',
        params: { teamId, submissionId: reportId, localPath: path, fileName: `${fileNamePrefix}.xlsx`, type: 'excel' },
      });
      onNotice('success', 'Choose where to send…');
    } else {
      options.onProgress?.('Opening share options…');
      const { shareFileNative } = await import('../lib/shareFile.native');
      throwIfExportCancelled(options.signal);
      await shareFileNative(path, {
        dialogTitle: 'Share spreadsheet',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        uti: 'org.openxmlformats.spreadsheetml.sheet',
      });
      throwIfExportCancelled(options.signal);
      onNotice('success', 'Spreadsheet ready; delivery depends on your chosen app.');
    }
  });

  return (
    <View style={{ gap: 12 }}>
      <Button title="Share Spreadsheet" onPress={() => { void exportSpreadsheet('share'); }}
        disabled={busy || !ready} fullWidth accessibilityLabel="Share submission spreadsheet" />
      <Button title={Platform.OS === 'web' ? 'Download Spreadsheet' : 'Send Spreadsheet to Chat'}
        onPress={() => { void exportSpreadsheet('chat'); }} disabled={busy || !ready} fullWidth
        accessibilityLabel={Platform.OS === 'web' ? 'Download spreadsheet file' : 'Send spreadsheet to team chat'} />
      {!ready ? <Text>Photos and products must finish loading before spreadsheet export.</Text> : null}
      {progress ? (
        <View style={{ gap: 8 }}>
          <ActivityIndicator accessibilityLabel="Spreadsheet export in progress" />
          <Text accessibilityLiveRegion="polite">{progress}</Text>
          <Button title="Cancel Spreadsheet Export" onPress={cancel} variant="secondary" fullWidth />
        </View>
      ) : null}
    </View>
  );
}
