// Persist only validated data, never unrelated files from the user's ZIP.
// One bounded chunk at a time avoids a single huge JSON string or IDB object.
const encoder=new TextEncoder();
export function encodedStream(parts){
  return new ReadableStream({
    pull(controller){
      let block='';
      while(block.length<256*1024){
        const next=parts.next();
        if(next.done){
          if(block)controller.enqueue(encoder.encode(block));
          controller.close();
          return;
        }
        block+=next.value;
      }
      controller.enqueue(encoder.encode(block));
    }
  });
}

function* lines(data){
  const {batches,chats,...base}=data;
  yield JSON.stringify(base)+'\n';
  for(const {records,...batch} of batches){
    yield JSON.stringify(['b',batch])+'\n';
    for(const record of records)yield JSON.stringify(['r',record])+'\n';
  }
  for(const {messages,...chat} of chats){
    yield JSON.stringify(['c',chat])+'\n';
    for(const message of messages)yield JSON.stringify(['m',message])+'\n';
  }
}
export async function packData(data){
  const stream=encodedStream(lines(data)).pipeThrough(new CompressionStream('gzip'));
  return new Response(stream).blob();
}
export async function unpackData(blob){
  const reader=blob.stream().pipeThrough(new DecompressionStream('gzip'))
    .pipeThrough(new TextDecoderStream('utf-8',{fatal:true})).getReader();
  let data,batch,chat,tail='',count=0;
  const invalid=()=>Error('大包历史记录不完整，请从原 ZIP 恢复');
  try{
    for(;;){
      const {value,done}=await reader.read();
      if(done)break;
      const rows=(tail+value).split('\n');
      tail=rows.pop();
      for(const row of rows){
        if(!data){data={...JSON.parse(row),batches:[],chats:[]};continue;}
        const [type,item]=JSON.parse(row);
        switch(type){
          case 'b':batch={...item,records:[]};data.batches.push(batch);break;
          case 'r':batch.records.push(item);break;
          case 'c':chat={...item,messages:[]};data.chats.push(chat);break;
          case 'm':chat.messages.push(item);count++;break;
          default:throw invalid();
        }
      }
    }
  }finally{await reader.cancel();}
  if(tail||!data?.batches.length||data.messageCount!==count)throw invalid();
  return data;
}

