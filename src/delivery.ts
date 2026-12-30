import { transcript, type Token, type Plan } from './edl'
import { chapterText } from './studio'
import { captions } from './exports'
import { checksum, zipHeaders } from './projectPackage'
import { tr } from './i18n'

/** A deliverable for the audience. Never put the EDL or the sources in this archive. */
export async function delivery(tokens:Token[],plan:Plan,signal?:AbortSignal){
  const clean=transcript(tokens)
  if(!clean || !plan.total)throw new Error(tr('没有可交付的文稿。','No retained transcript to deliver.'))
  const chapters=chapterText(tokens,plan)
  const items=[
    ['transcript.txt',clean],
    ['captions.srt',captions(tokens,plan,'srt')],
    ['captions.vtt',captions(tokens,plan,'vtt')],
  ]
  if(chapters)items.push(['chapters.txt',chapters])
  const entries=await Promise.all(items.map(async ([path,text])=>{
    const data=new Blob([text])
    return {path,data,size:data.size,crc:await checksum(data,signal,()=>{})}
  }))
  signal?.throwIfAborted()
  const {local,central}=zipHeaders(entries)
  return new Blob([...entries.flatMap(({data},i)=>[local[i],data]),central],{type:'application/zip'})
}
