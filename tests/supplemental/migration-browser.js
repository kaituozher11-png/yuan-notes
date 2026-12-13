// Pass to agent-browser eval on the isolated offline page, with the fixture ZIPs
// served by Vite from test-output/supplemental-2026-12-13.
(async () => {
  const { offlineApi, offlinePdf, offlineRestore } = await import('/src/offlineStore.js');
  const { strFromU8, unzipSync } = await import('/node_modules/.vite/deps/fflate.js');
  const base = '/test-output/supplemental-2026-12-13/';
  const fixture = async name => {
    const response = await fetch(base + name);
    if (!response.ok) throw new Error(`Fixture ${name}: HTTP ${response.status}`);
    return response.blob();
  };
  const bytes = async source => new Uint8Array(await source);
  const valid = await fixture('valid.zip');
  const archive = unzipSync(await bytes(valid.arrayBuffer()));
  const expected = JSON.parse(strFromU8(archive['state.json']));
  const docId = expected.docs[0].id;
  const pdf = archive[`documents/${docId}/preview.pdf`];
  const imagePath = expected.notes[0].blocks[0].parts[2].data;
  const image = 'data:image/png;base64,' + btoa(String.fromCharCode(...archive[imagePath.slice(5)]));
  expected.notes[0].blocks[0].parts[2].data = image;
  expected.notes[0].links[0].annotations[0].data = image;
  const stateAndPdf = async () => ({ state: await offlineApi('/state'), pdf: await bytes(offlinePdf(docId)) });
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const original = await stateAndPdf();
  const migration = {
    fullState: same(original.state, expected),
    pdfBytes: same(original.pdf, pdf),
    text: (await offlineApi(`/docs/${docId}/pages/1/text`)).text,
    documents: original.state.docs.length,
    notes: original.state.notes.length,
    folders: original.state.folders.length,
    markupItems: original.state.docs[0].markup[1].strokes.length + original.state.docs[0].markup[1].stickies.length,
  };
  const badArchives = [];
  for (const name of ['missing-image.zip', 'missing-pdf.zip', 'duplicate-doc.zip']) {
    let error = null;
    try { await offlineRestore(await fixture(name)); }
    catch (failure) { error = failure.message; }
    const after = await stateAndPdf();
    const unchanged = same(after, original);
    badArchives.push({ name, rejected: Boolean(error), unchanged, error });
    if (!unchanged) await offlineRestore(valid);
  }
  return { migration, badArchives };
})()
