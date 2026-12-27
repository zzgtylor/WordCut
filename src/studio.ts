import { validLabel, editedAt, fmt, type History, type Plan, type Token, type SavedCut } from './edl'
import { tr } from './i18n'
import { fromTrack, validateArrangement } from './sequence'
import type { Track } from './project'

/** Resolve on the edited clock at read time. No stale timecodes after a move, trim or undo. */
export function markers(tokens: readonly Token[], plan: Plan) {
  const out: { title: string; index: number; time: number }[] = []
  tokens.forEach((t,index) => {
    if (!t.deleted && t.kind === 'word' && t.chapter) {
      const time=editedAt(plan,t.start)
      if (time < plan.total) out.push({ title:t.chapter, index, time })
    }
  })
  return out
}

export function targetWord(tokens: readonly Token[], index: number) {
  const ok=(i:number)=>tokens[i]?.kind==='word' && !tokens[i].deleted && !tokens[i].mediaOnly
  for (let i=Math.max(0,index);i<tokens.length;i++) if(ok(i)) return i
  for (let i=Math.min(index-1,tokens.length-1);i>=0;i--) if(ok(i)) return i
  return -1
}

export function parseClock(value: string, duration: number) {
  const result = /^(?:(\d{1,3}):([0-5]\d)|(\d{1,4})):([0-5]\d(?:\.\d{1,3})?)$/.exec(value.trim().replaceAll('：',':'))
  if (!result) return
  const seconds=Number(result[1]??0)*3600+ Number(result[2]??result[3])*60+Number(result[4])
  return seconds<=duration ? seconds : undefined
}

export function chapterText(tokens: readonly Token[],plan: Plan) {
  const points=markers(tokens,plan)
  if(!points.length) return ''
  const lines = new Map<string,string>()
  if(points[0].time>=1) lines.set('00:00',tr('开场','Intro'))
  for(const point of points){
    const time=fmt(point.time)
    const prior=lines.get(time)
    lines.set(time,prior ? prior+' / '+point.title:point.title)
  }
  return [...lines].map(([time,title])=>time+' '+title).join('\n')
}

export const MAX_VERSIONS = 10
export function saveVersion(h:History,track:Track,label:string,createdAt=Date.now()):History {
  const name=label.trim()
  if(!validLabel(name) || !Number.isSafeInteger(createdAt) || createdAt<0)
    throw new Error(tr('请为这个版本起一个简短的名称。','Give this version a short name.'))
  const prev=h.versions??[]
  if(prev.length>=MAX_VERSIONS)
    throw new Error(tr('已保存 10 个版本。请先移除一个。','Ten versions saved. Remove one before saving another.'))
  const assets=track.assets??[track]
  if (track.partial || assets.some(t=>!t.hash||t.pendingHash))
    throw new Error(tr('请先完成转写和原片校验。','Finish transcription and media verification first.'))
  // Token objects and spans are immutable. Never hold a File, PCM, credentials or another undo log.
  const document=h.sequence ? {tokens:h.tokens,sequence:h.sequence} : fromTrack(h.tokens,assets[0].duration)
  validateArrangement(document,assets.map(t=>t.duration))
  const version = { name,createdAt,hashes:assets.map(t=>t.hash),document }
  return {...h,versions:[version,...prev]}
}

export function versionFor(v:SavedCut,assets:readonly Pick<Track,'hash'|'duration'>[]){
  if(!v || !validLabel(v.name) || !Number.isSafeInteger(v.createdAt)||v.createdAt<0||
    !Array.isArray(v.hashes)||!v.hashes.length||v.hashes.length>assets.length||
    v.hashes.some((h,i)=>!h||assets[i].hash!==h))
    throw new Error(tr('版本与当前素材不匹配。','This version belongs to different media.'))
  validateArrangement(v.document,v.hashes.map((_,i)=>assets[i].duration))
  return v.document
}

export function removeVersion(h:History,index:number):History {
  if(!h.versions?.[index])return h
  const versions=h.versions.filter((_,i)=>index!==i)
  return {...h,versions}
}
