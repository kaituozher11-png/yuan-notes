import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { pdfDocumentOptions } from './pdfAssets';
import { offlinePdf } from './offlineStore';
import { locateSourceTargets } from './sourceTargets.js';

export async function openAssistantPdf(docId, signal) {
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const source = window.YuanOfflineApp ? { data:await offlinePdf(docId) } : { url:'/api/docs/'+encodeURIComponent(docId)+'/pdf' };
  signal?.throwIfAborted();
  const loading = pdfjs.getDocument({ ...pdfDocumentOptions,...source });
  const stop = () => { void loading.destroy(); };
  signal?.addEventListener('abort',stop,{ once:true });
  async function close() {
    signal?.removeEventListener('abort',stop);
    await loading.destroy();
  }
  try {
    const pdf = await loading.promise;
    return { close, async crop(pageNumber,rect) {
      const page = await pdf.getPage(pageNumber);
      try {
        const base = page.getViewport({scale:1});
        const viewport = page.getViewport({scale:Math.min(3,1400/Math.max(rect.width*base.width,rect.height*base.height))});
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1,Math.ceil(rect.width*viewport.width));
        canvas.height = Math.max(1,Math.ceil(rect.height*viewport.height));
        await page.render({canvas,canvasContext:canvas.getContext('2d'),viewport,
          transform:[1,0,0,1,-rect.x*viewport.width,-rect.y*viewport.height]}).promise;
        signal?.throwIfAborted();
        return canvas.toDataURL('image/jpeg',.85);
      } finally { page.cleanup(); }
    }, async locate(pageNumber,target,quote,withContext=false) {
      signal?.throwIfAborted();
      const page = await pdf.getPage(pageNumber);
      try {
        const content = await page.getTextContent();
        const viewport=page.getViewport({scale:1});
        return {...locateSourceTargets(content.items,page.view,viewport,target,quote,withContext),width:viewport.width,height:viewport.height};
      } finally { page.cleanup(); }
    } };
  } catch (error) { await close(); throw error; }
}
