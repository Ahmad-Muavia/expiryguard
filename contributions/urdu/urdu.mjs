import { createWorker } from 'tesseract.js';
export function normalizeUrduDigits(text) {
  return text.replace(/[۰-۹٠-٩]/g, c=>String(c.charCodeAt(0)-(c.charCodeAt(0)>=0x6f0?0x6f0:0x660)));
}
export async function readUrduAndEnglish(image) {
  const worker=await createWorker(['eng','urd']);
  try {const {data}=await worker.recognize(image); return {text:normalizeUrduDigits(data.text),confidence:data.confidence};}
  finally {await worker.terminate();}
}
