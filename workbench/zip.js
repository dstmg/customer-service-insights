// Shared by the worker, the file picker and the extension inbox.
const MiB = 1024 * 1024;
export const ZIP_LIMIT = 1024 * MiB;
const limitError = () => Error('ZIP 或解压后总量超过 1 GiB（1024 MiB），请分日期或按类别导出后分次导入');
export function checkZipSize(size) {
  if (!Number.isSafeInteger(size) || size <= 0) throw Error('采集包大小无效');
  if (size > ZIP_LIMIT) throw limitError();
}

const table = Uint32Array.from({length:256}, (_, n) => {
  for (let k=0;k<8;k++) n=(n>>>1)^((n&1)?0xedb88320:0);
  return n>>>0;
});
export function crc32(bytes, previous=0) {
  let c=previous^0xffffffff;
  for (let i=0;i<bytes.length;i++) c=table[(c^bytes[i])&255]^(c>>>8);
  return (c^0xffffffff)>>>0;
}

const utf8 = () => new TextDecoder('utf-8',{fatal:true});
async function directory(blob) {
  const base = Math.max(0, blob.size-65557);
  const tail = new DataView(await blob.slice(base).arrayBuffer());
  let end = tail.byteLength-22;
  while (end>=0 && (tail.getUint32(end,true)!==0x06054b50 ||
    end+22+tail.getUint16(end+20,true)!==tail.byteLength)) end--;
  if (end<0) throw Error('不是有效 ZIP 或文件下载不完整');
  const count = tail.getUint16(end+10,true);
  if (tail.getUint32(end+4,true) || count!==tail.getUint16(end+8,true)) throw Error('不支持分卷 ZIP');
  const start = tail.getUint32(end+16,true), length = tail.getUint32(end+12,true);
  if (count>200 || length>8*MiB) throw Error('ZIP 目录过大或不支持 ZIP64');
  if (start+length!==base+end) throw Error('ZIP 目录损坏');
  const v = new DataView(await blob.slice(start,start+length).arrayBuffer());
  const seen = new Set(), entries=[];
  let p=0,total=0;
  for(let i=0;i<count;i++) {
    if(p+46>length || v.getUint32(p,true)!==0x02014b50) throw Error('ZIP 目录损坏');
    const u16=n=>v.getUint16(p+n,true), u32=n=>v.getUint32(p+n,true);
    const flags=u16(8), method=u16(10), crc=u32(16), packed=u32(20), size=u32(24), offset=u32(42);
    const next=p+46+u16(28)+u16(30)+u16(32);
    if(next>length || offset+30+packed>start) throw Error('ZIP 内容截断');
    const name=utf8().decode(new Uint8Array(v.buffer,p+46,u16(28)));
    p=next;
    if(flags&1) throw Error('不支持加密 ZIP');
    if(![0,8].includes(method)) throw Error('不支持此 ZIP 压缩方式');
    if(!name || name.split(/[\\/]/).includes('..') || /^[/\\]/.test(name) || seen.has(name)) throw Error('ZIP 含重复或不安全文件路径');
    seen.add(name);
    total+=size;
    if(total>ZIP_LIMIT) throw limitError();
    if(method===0 && size!==packed) throw Error('ZIP 文件大小异常');
    entries.push({name,method,crc,packed,size,offset});
  }
  if(p!==length) throw Error('ZIP 目录损坏');
  return {entries,start,total};
}

// Keep just the current text fragment and any unfinished JSON line.
function jsonLines() {
  const messages=[];
  let remainder='';
  function parse(line) {
    if(line.length>8*MiB) throw Error('单条消息异常过长');
    if(line.trim()) messages.push(JSON.parse(line));
  }
  return {
    write(chunk) {
      const lines=(remainder+chunk).split('\n');
      remainder=lines.pop();
      if(remainder.length>8*MiB) throw Error('单条消息异常过长');
      for(const line of lines) parse(line);
    },
    finish(){parse(remainder);return messages;}
  };
}

export async function readZip(input,onProgress=()=>{},csvFactory=null) {
  checkZipSize(input instanceof Blob ? input.size : input.byteLength);
  const blob=input instanceof Blob ? input : new Blob([input]);
  const {entries,start:central,total}=await directory(blob);
  const files=new Map();
  let done=0, processed=0, reported=0;
  for(const {name,method,crc,packed,size,offset} of entries) {
    const header=new DataView(await blob.slice(offset,offset+30).arrayBuffer());
    if(header.getUint32(0,true)!==0x04034b50 || header.getUint16(8,true)!==method ||
      header.getUint16(6,true)&1) throw Error('ZIP 文件头损坏');
    const nl=header.getUint16(26,true), start=offset+30+nl+header.getUint16(28,true);
    if(start+packed>central || utf8().decode(await blob.slice(offset+30,offset+30+nl).arrayBuffer())!==name)
      throw Error('ZIP 文件路径或长度不符');
    let stream=blob.slice(start,start+packed).stream();
    if(method===8) stream=stream.pipeThrough(new DecompressionStream('deflate-raw'));
    const keep=/\.(csv|jsonl|json)$/i.test(name);
    const parser=csvFactory && (/\.jsonl$/i.test(name)?jsonLines():/\.csv$/i.test(name)?csvFactory():null);
    if(csvFactory && /\.json$/i.test(name) && size>16*MiB) throw Error('清单过大');
    const decoder=utf8(), chunks=[];
    const write=s=>{if(parser) parser.write(s);else chunks.push(s);};
    let actual=0, checksum=0;
    const reader=stream.getReader();
    try {
      for(;;) {
        const {done:eof,value}=await reader.read();
        if(eof) break;
        actual+=value.length;
        if(actual>size) throw Error('解压数据大小异常');
        checksum=crc32(value,checksum);
        if(keep) write(decoder.decode(value,{stream:true}));
        processed+=value.length;
        if(processed-reported>=8*MiB){reported=processed;onProgress(done,entries.length,processed,total);}
      }
    } finally {await reader.cancel();}
    if(actual!==size || checksum!==crc) throw Error('ZIP 文件校验失败，请重新下载');
    if(keep) {
      write(decoder.decode());
      files.set(name,parser?parser.finish():chunks.join(''));
    }
    onProgress(++done,entries.length,processed,total);
  }
  return files;
}
