importScripts('analyze.js');
self.onmessage = event => {
  const { id, name, replaceId, width, height, bytes } = event.data;
  try {
    const analysis = analyze({ width, height, sampleWidth: 320, segments: [{ x: 0, y: 0, width, height }], bytes: new Uint8Array(bytes), includeRgba: false });
    self.postMessage({ id, name, replaceId, width, height, analysis }, [analysis.sample.buffer]);
  } catch (error) {
    self.postMessage({ id, name, replaceId, error: error.message });
  }
};
