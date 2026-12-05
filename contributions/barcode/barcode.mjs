export function validRetailBarcode(code) {
  if (!/^\d+$/.test(code) || ![8,12,13,14].includes(code.length)) return false;
  const digits=[...code].map(Number); const check=digits.pop();
  return (10-digits.reverse().reduce((sum,n,i)=>sum+n*(i%2===0?3:1),0)%10)%10===check;
}
export async function readBarcode(image) {
  if (!globalThis.BarcodeDetector) throw new Error('Barcode detection is unavailable in this browser. Enter the barcode manually.');
  const supported=await BarcodeDetector.getSupportedFormats();
  const formats=['ean_13','ean_8','upc_a','itf'].filter(f=>supported.includes(f));
  if (!formats.length) throw new Error('No supported retail barcode formats.');
  const results=await new BarcodeDetector({formats}).detect(image);
  return [...new Set(results.map(r=>r.rawValue).filter(validRetailBarcode))];
}
export async function lookupProduct(code, signal) {
  if (!validRetailBarcode(code)) throw new Error('Invalid barcode checksum.');
  const response=await fetch(`https://world.openfoodfacts.org/api/v2/product/${code}.json?fields=product_name,brands`,{signal});
  if (!response.ok && response.status!==404) throw new Error('Product lookup failed.');
  const data=await response.json();
  return data.status===1 && data.product?.product_name ? {name:data.product.product_name,brand:data.product.brands??'',barcode:code}:null;
}
