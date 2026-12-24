/** Текст в буфер; запасной путь — для старых браузеров и WebView без разрешения. */
export async function writeClipboard(text: string) {
  try { await navigator.clipboard.writeText(text); return } catch { /* старый браузер или нет разрешения */ }
  const area = document.createElement('textarea')
  area.value = text
  area.style.position = 'fixed'
  area.style.opacity = '0'
  document.body.appendChild(area)
  area.select()
  const done = document.execCommand('copy')
  area.remove()
  if (!done) throw new Error('copy failed')
}
