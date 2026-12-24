const root = document.documentElement
const toggle = document.querySelector('#language')
if (navigator.language.toLowerCase().startsWith('zh')) root.lang = 'zh'
toggle.hidden = false
toggle.onclick = () => {
  root.lang = root.lang === 'en' ? 'zh' : 'en'
}
const videos = [...document.querySelectorAll('video')]
for (const player of videos) {
  const jump = player.closest('article').querySelector('.jump')
  player.addEventListener('play', () => {
    for (const v of videos) if (v !== player) v.pause()
  })
  jump.hidden = false
  jump.onclick = () => {
    player.currentTime = Number(jump.dataset.start)
    player.play().catch(() => player.focus())
  }
}
