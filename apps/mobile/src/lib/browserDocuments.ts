// Browser file operations only. Never substitute native file:// paths or public
// report uploads when a browser cannot share files.
const attachments = new Map<string, { users: number; timer?: ReturnType<typeof setTimeout> }>();

export function downloadBrowserDocument(blob: Blob, fileName: string) {
  const uri = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = uri;
  anchor.download = fileName;
  try {
    document.body.appendChild(anchor);
    anchor.click();
  } finally {
    anchor.remove();
    // Safari/Firefox may consume the URL after click() returns.
    setTimeout(() => URL.revokeObjectURL(uri), 60_000);
  }
}

/** Call directly from a click, after generation, to retain browser user activation. */
export async function shareBrowserDocument(blob: Blob, fileName: string): Promise<boolean> {
  if (!navigator.share || !navigator.canShare || typeof File === 'undefined') return false;
  const files = [new File([blob], fileName, { type: blob.type })];
  if (!navigator.canShare({ files })) return false;
  await navigator.share({ files });
  return true;
}

export function registerBrowserAttachment(blob: Blob): string {
  const uri = URL.createObjectURL(blob);
  attachments.set(uri, { users: 0 });
  return uri;
}

export function hasBrowserAttachment(uri: string): boolean {
  return attachments.has(uri);
}

export function releaseBrowserAttachment(uri: string) {
  const entry = attachments.get(uri);
  if (entry?.timer !== undefined) clearTimeout(entry.timer);
  if (attachments.delete(uri)) URL.revokeObjectURL(uri);
}

export function retainBrowserAttachment(uri: string): () => void {
  const entry = attachments.get(uri);
  if (!entry) return () => {};
  if (entry.timer !== undefined) clearTimeout(entry.timer);
  entry.users++;
  return () => {
    entry.users--;
    if (!entry.users) entry.timer = setTimeout(() => releaseBrowserAttachment(uri), 0);
  };
}
