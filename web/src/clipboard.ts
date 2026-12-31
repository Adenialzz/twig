export async function copyToClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch { /* Fall back to execCommand below. */ }
  }
  const probe = document.createElement('textarea');
  probe.value = text;
  probe.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
  document.body.append(probe);
  probe.select();
  try {
    return typeof document.execCommand === 'function' && document.execCommand('copy');
  } finally {
    probe.remove();
  }
}
