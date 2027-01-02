// One image per product; deliberately sequential to avoid competing OCR workers.
export async function scanBatch(files, recognize, onProgress=()=>{}, signal) {
  const queue=Array.from(files); const results=[];
  for (const [i,file] of queue.entries()) {
    if (signal?.aborted) break;
    try {if (!['image/jpeg','image/png','image/webp'].includes(file.type)) throw new Error('Unsupported image type'); if(file.size>15*1024*1024) throw new Error('Image exceeds 15 MB');
      const data=await recognize(file); results.push({fileName:file.name,ok:true,data});
    } catch(error) {results.push({fileName:file.name,ok:false,error:String(error.message??error)});}
    onProgress({completed:i+1,total:queue.length});
  }
  return results;
}
