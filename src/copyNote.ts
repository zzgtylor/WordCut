// Copy only on an explicit click. A denied clipboard permission leaves the
// visible note selected, without opening a URL or sending the text anywhere.
export function copyNote(note: HTMLTextAreaElement, zh: boolean) {
  const text = note.value
  return copyText(text, zh, () => {
    if (note.value !== text) return
    note.focus()
    note.select()
  })
}

export async function copyText(text: string, zh: boolean, manual: () => void) {
  if (!text) return ''
  try {
    await navigator.clipboard.writeText(text)
    return zh ? '已复制，尚未发布。' : 'Copied. Nothing has been posted.'
  } catch {
    manual()
    return zh ? '请手动复制选中的记录。' : 'Copy the selected note manually.'
  }
}
