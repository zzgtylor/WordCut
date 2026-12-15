// Copy only on an explicit click. A denied clipboard permission leaves the
// visible note selected, without opening a URL or sending the text anywhere.
export async function copyNote(note: HTMLTextAreaElement, zh: boolean) {
  const text = note.value
  if (!text) return ''
  try {
    await navigator.clipboard.writeText(text)
    return zh ? '已复制，尚未发布。' : 'Copied. Nothing has been posted.'
  } catch {
    note.focus()
    note.select()
    return zh ? '请手动复制选中的记录。' : 'Copy the selected note manually.'
  }
}
