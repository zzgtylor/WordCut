const root = document.documentElement
root.lang = navigator.language.toLowerCase().startsWith('zh') ? 'zh' : 'en'
document.getElementById('language').onclick = () => root.lang = root.lang === 'zh' ? 'en' : 'zh'
const players = [...document.querySelectorAll('audio')]
for (const player of players) {
  let stopAt = Infinity
  const button = player.closest('article').querySelector('.play')
  player.addEventListener('play', () => {
    for (const other of players) if (other !== player) other.pause()
  })
  player.addEventListener('pause', () => stopAt = Infinity)
  player.addEventListener('timeupdate', () => {
    if (player.currentTime >= stopAt) player.pause()
  })
  button.addEventListener('click', async () => {
    player.currentTime = 3.25
    stopAt = Number(button.dataset.until)
    try { await player.play() } catch { stopAt = Infinity; player.focus() }
  })
}
