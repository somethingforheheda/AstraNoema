// ZIP interchange for Markdown, CSV and media. Files are read as blobs, never extracted to paths.
export interface ArchiveSource { path: string; size: number; read: (signal?: AbortSignal) => Promise<Blob> }
export type ZipEntryData = Blob | ArrayBuffer | ArrayBufferView | string | ((signal?: AbortSignal) => Blob | Promise<Blob>)
export interface ZipEntry { path: string; data: ZipEntryData }
export type ZipProgress = (index: number, total: number, path: string) => void
export interface DirectoryFileLike extends Blob { readonly name: string; readonly webkitRelativePath?: string }

const enc=new TextEncoder()
const dec=new TextDecoder('utf-8',{fatal:true})
const limit=0xffffffff
const crcTable=Uint32Array.from({length:256},(_,n)=>{
  for(let i=0;i<8;i++)n=n&1?(n>>>1)^0xedb88320:n>>>1
  return n>>>0
})
function update(crc: number,data: Uint8Array): number{
  for(let i=0;i<data.length;i++)crc=(crc>>>8)^crcTable[(crc^data[i])&255]
  return crc
}
// Detect edited CSV files before reusing positional metadata from an export.
export function textCRC32(text: string): number {
  return (update(limit,enc.encode(text))^limit)>>>0
}
function ensure(ok: unknown,reason='ZIP 文件不完整或格式不支持'): asserts ok{
  if(!ok)throw Error(reason)
}
const isAbort=(err: unknown): boolean=>(err instanceof DOMException||err instanceof Error)&&err.name==='AbortError'
const isBlob=(v: unknown): v is Blob=>v instanceof Blob&&Number.isSafeInteger(v.size)&&v.size>=0
function stopIfCancelled(signal?: AbortSignal|null): void{
  if(signal?.aborted)throw new DOMException('已取消','AbortError')
}
function decodeUtf8(bytes: Uint8Array): string{
  try{return dec.decode(bytes)}catch{throw Error('压缩包中有无效的 UTF-8 文件名')}
}
export function filePath(name: unknown): string{
  ensure(typeof name==='string'&&name.length>0,'压缩包中有无效路径')
  const path=name.replaceAll('\\','/').normalize('NFC')
  const items=path.split('/')
  ensure(path.length>0&&path.length<=4096&&enc.encode(path).length<65535&&items.length<=128&&!/^[\w+-]+:|[\u0000-\u001f\u007f]/.test(path)&&
    items.every(x=>x!==''&&x!=='.'&&x!=='..'),'压缩包中有无效路径')
  return path
}
const visible=(name: string): boolean=>!name.split('/').some(x=>x[0]==='.'||x==='__MACOSX')
const readView=async(blob: Blob,position: number,len: number): Promise<DataView>=>{
  ensure(Number.isSafeInteger(position)&&Number.isSafeInteger(len)&&position>=0&&len>=0&&position+len<=blob.size)
  const buf=await blob.slice(position,position+len).arrayBuffer()
  ensure(buf.byteLength===len)
  return new DataView(buf)
}
function validatePaths(sources: ArchiveSource[]): ArchiveSource[]{
  const names=new Set<string>()
  for(const source of sources){
    ensure(!names.has(source.path),'有重复文件路径 '+source.path)
    names.add(source.path)
  }
  return sources
}
export function directoryFiles(files: Iterable<DirectoryFileLike>): ArchiveSource[]{
  ensure(files!=null&&typeof (files as Iterable<unknown>)[Symbol.iterator]==='function','文件夹文件列表无效')
  const sources: ArchiveSource[]=[]
  let count=0
  for(const file of files){
    ensure(++count<65535,'文件数量过多，请分批导入')
    ensure(isBlob(file),'文件夹包含无效文件项')
    const rel=(file as {webkitRelativePath?: unknown}).webkitRelativePath
    if(rel!==undefined&&rel!==null&&rel!=='')ensure(typeof rel==='string','压缩包中有无效路径')
    const path=filePath(rel||(file as {name?: unknown}).name)
    if(visible(path))sources.push({path,size:file.size,read:async(signal?: AbortSignal)=>{stopIfCancelled(signal);return file}})
  }
  return validatePaths(sources)
}
export async function readZip(file: Blob,signal?: AbortSignal|null): Promise<ArchiveSource[]>{
  stopIfCancelled(signal)
  ensure(isBlob(file)&&file.size>=22)
  const offset=Math.max(0,file.size-65557)
  const tail=await readView(file,offset,file.size-offset)
  stopIfCancelled(signal)
  let end=tail.byteLength-22
  while(end>=0&&(tail.getUint32(end,true)!==0x06054b50||end+22+tail.getUint16(end+20,true)!==tail.byteLength))end--
  ensure(end>=0)
  const n=tail.getUint16(end+10,true),len=tail.getUint32(end+12,true),start=tail.getUint32(end+16,true)
  ensure(tail.getUint32(end+4,true)===0&&tail.getUint16(end+8,true)===n,'多卷压缩包请先解压，再导入文件夹')
  ensure(n<65535&&start<limit&&len<limit,'ZIP64 请先解压，再选择导入文件夹')
  ensure(len<=64*1024*1024&&start+len<=offset+end)
  const dir=await readView(file,start,len),files: ArchiveSource[]=[]
  stopIfCancelled(signal)
  let cursor=0
  for(let index=0;index<n;index++){
    stopIfCancelled(signal)
    ensure(cursor+46<=len&&dir.getUint32(cursor,true)===0x02014b50)
    const u16=(i: number)=>dir.getUint16(cursor+i,true),u32=(i: number)=>dir.getUint32(cursor+i,true)
    const flags=u16(8),method=u16(10),crc=u32(16),packed=u32(20),size=u32(24)
    const nameLen=u16(28),step=46+nameLen+u16(30)+u16(32),local=u32(42)
    ensure(size<limit&&packed<limit&&local<limit,'ZIP64 请先解压，再选择导入文件夹')
    ensure(nameLen>0&&cursor+step<=len&&local+30<=start)
    ensure(!(flags&1),'请先自行解压加密文件，再选择导入文件夹')
    const name=decodeUtf8(new Uint8Array(dir.buffer,dir.byteOffset+cursor+46,nameLen))
    cursor+=step
    if(name.endsWith('/')||name.endsWith('\\')){ensure(size===0);filePath(name.replaceAll('\\','/').replace(/\/+$/,''));continue}
    const path=filePath(name)
    if(!visible(path))continue
    if(method===0)ensure(size===packed)
    if(method===8&&size>0)ensure(packed>0)
    // A checked Store entry is an immutable slice of the original archive.
    // Reuse it when staging a large import without retaining expanded data.
    let verifiedSlice: Blob | undefined
    async function read(readSignal?: AbortSignal): Promise<Blob>{
      stopIfCancelled(readSignal)
      if(verifiedSlice)return verifiedSlice
      const header=await readView(file,local,30)
      stopIfCancelled(readSignal)
      const localFlags=header.getUint16(6,true),localNameLen=header.getUint16(26,true)
      ensure(header.getUint32(0,true)===0x04034b50&&header.getUint16(8,true)===method)
      ensure(!(localFlags&1),'请先自行解压加密文件，再选择导入文件夹')
      const first=local+30+localNameLen+header.getUint16(28,true)
      ensure(localNameLen===nameLen&&first+packed<=start)
      const nameView=await readView(file,local+30,localNameLen)
      ensure(decodeUtf8(new Uint8Array(nameView.buffer,nameView.byteOffset,localNameLen))===name,'ZIP 文件头与目录不一致 '+path)
      if(!(localFlags&0x0008)&&!(flags&0x0008)){
        ensure(header.getUint32(14,true)===crc&&header.getUint32(18,true)===packed&&header.getUint32(22,true)===size,'ZIP 文件头校验不一致 '+path)
      }
      const bytes=file.slice(first,first+packed)
      ensure(bytes.size===packed)
      let stream: ReadableStream<Uint8Array>=bytes.stream()
      if(method===8){
        ensure(packed>0,'文件解压失败 '+path)
        try{stream=stream.pipeThrough(new DecompressionStream('deflate-raw') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>)}
        catch{throw Error('此浏览器无法解压。可以解压后导入文件夹。')}
      }else ensure(method===0&&size===packed,'请先解压，再选择导入文件夹')
      let checksum=0xffffffff,total=0
      const checked=stream.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk,controller){
          stopIfCancelled(readSignal)
          total+=chunk.byteLength
          ensure(total<=size,'文件校验失败 '+path)
          checksum=update(checksum,chunk)
          if(method!==0)controller.enqueue(chunk)
        }
      }))
      let data: Blob
      try{data=await new Response(checked).blob()}
      catch(err){
        stopIfCancelled(readSignal)
        if(isAbort(err))throw err
        if(err instanceof Error&&err.message.startsWith('文件校验失败'))throw err
        throw Error('文件解压失败 '+path)
      }
      stopIfCancelled(readSignal)
      ensure(total===size&&((checksum^0xffffffff)>>>0)===crc,'文件校验失败 '+path)
      if(method===0)verifiedSlice=bytes
      return verifiedSlice??data
    }
    files.push({path,size,read})
  }
  ensure(cursor===len)
  return validatePaths(files)
}
async function checksum(blob: Blob,signal?: AbortSignal|null): Promise<number>{
  stopIfCancelled(signal)
  const reader=blob.stream().getReader()
  const cancel=()=>{void reader.cancel().catch(()=>{})}
  signal?.addEventListener('abort',cancel,{once:true})
  let crc=0xffffffff
  try{
    while(true){
      stopIfCancelled(signal)
      const {done,value}=await reader.read()
      stopIfCancelled(signal)
      if(done)return (crc^0xffffffff)>>>0
      crc=update(crc,value)
    }
  }finally{
    signal?.removeEventListener('abort',cancel)
    reader.releaseLock()
  }
}
// A browser fetch receives the same signal. Local readers and custom loaders
// can finish later, so cancellation must also release the export dialog now.
async function entryBlob(entry: ZipEntry,path: string,signal?: AbortSignal|null): Promise<Blob>{
  stopIfCancelled(signal)
  const raw=entry.data
  if(typeof raw!=='function'){
    if(isBlob(raw))return raw
    if(typeof raw==='string'||raw instanceof ArrayBuffer||ArrayBuffer.isView(raw))return new Blob([raw as BlobPart])
    throw Error('导出条目内容无效 '+path)
  }
  if(!signal){const r=await raw();ensure(isBlob(r),'导出附件数据无效 '+path);return r}
  let cancel: (()=>void)|undefined
  const cancelled=new Promise<never>((_,reject)=>{
    cancel=()=>reject(new DOMException('已取消','AbortError'))
    signal.addEventListener('abort',cancel,{once:true})
  })
  const load=Promise.resolve().then(()=>raw(signal))
  load.catch(()=>{})
  try{const r=await Promise.race([load,cancelled]);ensure(isBlob(r),'导出附件数据无效 '+path);return r}
  finally{if(cancel)signal.removeEventListener('abort',cancel)}
}
// Use ZIP Store so media stays as zero-copy blob slices in supporting browsers.
export async function writeZip(entries: readonly ZipEntry[],progress?: ZipProgress|null,signal?: AbortSignal|null): Promise<Blob>{
  stopIfCancelled(signal)
  ensure(Array.isArray(entries),'导出条目列表无效')
  const files: BlobPart[]=[],central: BlobPart[]=[],seen=new Set<string>()
  let offset=0,dirSize=0
  const large='ZIP 超过 4 GiB 或文件数量过多。请使用完整 .ink 备份。'
  ensure(entries.length<65535,large)
  const date=new Date()
  const dateBits=((Math.max(1980,date.getFullYear())-1980)<<9)|((date.getMonth()+1)<<5)|date.getDate()
  const timeBits=(date.getHours()<<11)|(date.getMinutes()<<5)|(date.getSeconds()>>1)
  for(const [i,entry] of entries.entries()){
    stopIfCancelled(signal)
    ensure(entry!==null&&typeof entry==='object'&&!Array.isArray(entry),'导出条目无效')
    const path=filePath(entry.path),name=enc.encode(path)
    ensure(name.length<65535&&!seen.has(path),'重复或无效的文件名 '+path)
    seen.add(path)
    progress?.(i,entries.length,path)
    const blob=await entryBlob(entry,path,signal)
    ensure(isBlob(blob),'导出附件数据无效 '+path)
    ensure(blob.size<limit&&offset+30+name.length+blob.size<limit,large)
    const crc=await checksum(blob,signal)
    stopIfCancelled(signal)
    const local=new DataView(new ArrayBuffer(30)),record=new DataView(new ArrayBuffer(46))
    local.setUint32(0,0x04034b50,true)
    local.setUint16(4,20,true)
    local.setUint16(6,0x800,true)
    local.setUint16(10,timeBits,true)
    local.setUint16(12,dateBits,true)
    local.setUint32(14,crc,true)
    local.setUint32(18,blob.size,true)
    local.setUint32(22,blob.size,true)
    local.setUint16(26,name.length,true)
    record.setUint32(0,0x02014b50,true)
    record.setUint16(4,20,true)
    new Uint8Array(record.buffer,6,26).set(new Uint8Array(local.buffer,4,26))
    record.setUint32(42,offset,true)
    files.push(local,name,blob)
    central.push(record,name)
    offset+=30+name.length+blob.size
    dirSize+=46+name.length
  }
  ensure(dirSize<limit&&offset+dirSize+22<limit,large)
  const end=new DataView(new ArrayBuffer(22))
  end.setUint32(0,0x06054b50,true)
  end.setUint16(8,entries.length,true)
  end.setUint16(10,entries.length,true)
  end.setUint32(12,dirSize,true)
  end.setUint32(16,offset,true)
  return new Blob([...files,...central,end],{type:'application/zip'})
}
