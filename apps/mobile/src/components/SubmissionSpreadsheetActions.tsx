import { ActivityIndicator, Alert, Platform, Text, View } from 'react-native';
import { useCallback, useState } from 'react';
import { router, useFocusEffect } from 'expo-router';
import Button from './Button';
import { useExportTask } from '../hooks/useExportTask';
import { throwIfExportCancelled } from '../lib/exportTask';
import type { SubmissionSpreadsheet } from '../lib/exportSpreadsheet.native';
import { downloadBrowserDocument, shareBrowserDocument, registerBrowserAttachment, releaseBrowserAttachment } from '../lib/browserDocuments';

type Props = {
  reportId: string;
  teamId: string | null;
  payload: SubmissionSpreadsheet;
  fileNamePrefix: string;
  ready: boolean;
  onNotice: (kind: 'success' | 'error', message: string) => void;
};

export default function SubmissionSpreadsheetActions({ reportId, teamId, payload, fileNamePrefix, ready, onNotice }: Props) {
  const [prepared, setPrepared] = useState<{ blob: Blob; fileName: string } | null>(null);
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
      if (destination === 'chat' && !teamId) throw new Error('Cannot send a spreadsheet without a team.');
      setPrepared(null);
      const file = await mod.buildSubmissionExcelBlob({
        ...payload, price_per_unit: String(payload.price_per_unit), on_shelf: String(payload.on_shelf),
        priority_level: String(payload.priority_level),
        tags: Array.isArray(payload.tags) ? payload.tags.join(', ') : String(payload.tags ?? ''),
      }, { ...options, fileNamePrefix });
      throwIfExportCancelled(options.signal);
      if (destination === 'chat') {
        const uri = registerBrowserAttachment(file.blob);
        try {
          router.push({ pathname: '/chat/send-attachment', params: {
            teamId, submissionId: reportId, localPath: uri, fileName: file.fileName, type: 'excel',
          } });
        } catch (error) { releaseBrowserAttachment(uri); throw error; }
      } else {
        setPrepared(file);
        onNotice('success', 'Spreadsheet ready. Choose Download or Share file below.');
      }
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

  const downloadPrepared = () => {
    if (!prepared) return;
    try { downloadBrowserDocument(prepared.blob, prepared.fileName); }
    catch { onNotice('error', 'This browser prevented the download. Allow downloads or try another supported browser.'); }
  };

  const sharePrepared = async () => {
    if (!prepared) return;
    try {
      if (!(await shareBrowserDocument(prepared.blob, prepared.fileName))) {
        onNotice('error', 'This browser cannot share this file directly. Use Download Spreadsheet, then Mail or a document-capable messaging app.');
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return;
      onNotice('error', 'Sharing is unavailable. Use Download Spreadsheet, then share through Mail or a document-capable app.');
    }
  };

  return (
    <View style={{ gap: 12 }}>
      <Button title={Platform.OS === 'web' ? 'Prepare Spreadsheet' : 'Share Spreadsheet'} onPress={() => { void exportSpreadsheet('share'); }}
        disabled={busy || !ready} fullWidth accessibilityLabel="Share submission spreadsheet" />
      <Button title="Send Spreadsheet to Chat"
        onPress={() => { void exportSpreadsheet('chat'); }} disabled={busy || !ready} fullWidth
        accessibilityLabel="Send spreadsheet to team chat" />
      {prepared ? <View style={{ gap: 8 }}>
        <Button title="Download Spreadsheet" onPress={downloadPrepared} fullWidth />
        <Button title="Share Prepared File" onPress={() => { void sharePrepared(); }} fullWidth />
        <Text>SMS/MMS may reject documents. Use Mail or a messaging app that supports files.</Text>
      </View> : null}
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
