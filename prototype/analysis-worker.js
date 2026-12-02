importScripts('analyze.js');
self.onmessage=event=>{
  try{const result=analyze({...event.data,includeRgba:false});const {rgba:_rgba,...transferable}=result;self.postMessage({...transferable,frameId:event.data.frameId,generation:event.data.generation},[result.sample.buffer]);}
  catch(error){self.postMessage({error:error.message,frameId:event.data.frameId,generation:event.data.generation});}
};
