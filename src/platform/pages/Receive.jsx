// Receive stock: the scanner of ExpiryGuard with the delivery form of the store.
import { useCallback, useRef } from 'react';
import Scan from '../../pages/Scan.jsx';
import { lookupBarcode } from '../../services/barcodeService.js';
import { createSender, request, useApi } from '../api.js';
import { Loaded, units, useSession } from '../ui.jsx';
import ReceiveForm from './ReceiveForm.jsx';

/** A small JPEG of a picture, for the product list. */
async function smallPicture(dataUrl) {
  const img = new Image();
  img.src = dataUrl;
  await img.decode();
  const f = Math.min(1, 480 / Math.max(img.width, img.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(img.width * f);
  canvas.height = Math.round(img.height * f);
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.82);
}

export default function Receive() {
  const { navigate } = useSession();
  const products = useApi('products');
  const send = useRef(null);
  send.current ??= createSender();

  // The store's own products first; the internet only for a barcode nobody has registered yet.
  const identifyCode = useCallback(async (code) => {
    const { product, isCarton } = await request('GET', `lookup?code=${encodeURIComponent(code)}`).catch(() => ({ product: null }));
    if (product) return { ...product, isCarton, known: true, source: 'your products' };
    const online = await lookupBarcode(code).catch(() => null);
    return online?.name ? { name: online.name, brand: online.brand || '', category: online.category || '', source: online.source } : null;
  }, []);

  const receive = async (values, image) => {
    const { usePhoto, name, brand, category, barcode, cartonBarcode, bestBeforeDate, ...rest } = values;
    const saved = await send.current('POST', 'receipts', {
      ...rest, expiryDate: rest.expiryDate || bestBeforeDate, dateKind: !rest.expiryDate && bestBeforeDate ? 'BB' : 'EXP',
      product: rest.productId ? undefined : { name, brand, category, barcode, cartonBarcode }, source: image ? 'SCAN' : 'MANUAL',
    });
    let photo = '';
    if (usePhoto && image) {
      try {
        await send.current('POST', `products/${saved.productId}/image`, { dataUrl: await smallPicture(image) });
      } catch {
        photo = ' The picture could not be saved.';
      }
    }
    return { record: { id: saved.batchId }, message: `${saved.code} ${saved.productName}: ${units(saved.quantity)} ${saved.merged ? `added, ${units(saved.remaining)} in stock` : 'registered'}.${photo}` };
  };

  return (
    <Loaded api={products}>
      {(list) => (
        <Scan
          title="Receive stock" products={list} onSaved={products.reload} navigate={navigate} identifyCode={identifyCode} receive={receive} Review={ReceiveForm} barcodeFirst
          showSaved={(saved) => <a className="btn btn-secondary btn-sm" href={`#/batches/${saved.id}`}>Open the batch</a>}
        />
      )}
    </Loaded>
  );
}
