// Full-pixel histogram and explicitly masked bilinear scope sampling.
function analyze(frame){
  const started=performance.now(),{width,height,segments,sampleWidth}=frame,includeRgba=frame.includeRgba!==false;
  const bgra=frame.bytes instanceof Uint8Array?frame.bytes:new Uint8Array(frame.bytes),valid=new Uint8Array(width*height),rgba=includeRgba?new Uint8ClampedArray(width*height*4):null;
  for(const s of segments)for(let y=s.y;y<s.y+s.height;y++)valid.fill(1,y*width+s.x,y*width+s.x+s.width);
  const hist={R:new Uint32Array(256),G:new Uint32Array(256),B:new Uint32Array(256),LUMA:new Uint32Array(256),RGB:new Uint32Array(256)};
  let count=0;
  for(let p=0;p<valid.length;p++){
    if(!valid[p])continue;
    const i=p*4,b=bgra[i],g=bgra[i+1],r=bgra[i+2];
    if(rgba){rgba[i]=r;rgba[i+1]=g;rgba[i+2]=b;rgba[i+3]=bgra[i+3];}
    hist.R[r]++;hist.G[g]++;hist.B[b]++;hist.LUMA[Math.floor(.2126*r+.7152*g+.0722*b)]++;count++;
  }
  for(let i=0;i<256;i++)hist.RGB[i]=hist.R[i]+hist.G[i]+hist.B[i];
  const sw=sampleWidth,sh=Math.max(1,Math.floor(height*sw/width)),sample=new Uint8ClampedArray(sw*sh*4);
  for(let y=0;y<sh;y++)for(let x=0;x<sw;x++){
    const px=(x+.5)*width/sw-.5,py=(y+.5)*height/sh-.5;
    const cx=Math.max(0,Math.min(width-1,Math.round(px))),cy=Math.max(0,Math.min(height-1,Math.round(py)));
    // A sample centered in a display gap stays transparent; nearby pixels cannot fill it.
    if(!valid[cy*width+cx])continue;
    const x0=Math.floor(px),y0=Math.floor(py),fx=px-x0,fy=py-y0;
    let weight=0,r=0,g=0,b=0,a=0;
    for(let dy=0;dy<2;dy++)for(let dx=0;dx<2;dx++){
      const sx=Math.max(0,Math.min(width-1,x0+dx)),sy=Math.max(0,Math.min(height-1,y0+dy)),p=sy*width+sx,source=p*4;
      if(!valid[p])continue;
      const w=(dx?fx:1-fx)*(dy?fy:1-fy);weight+=w;r+=(rgba?rgba[source]:bgra[source+2])*w;g+=(rgba?rgba[source+1]:bgra[source+1])*w;b+=(rgba?rgba[source+2]:bgra[source])*w;a+=bgra[source+3]*w;
    }
    // Normalize by the weights of valid neighbors only, so gaps cannot darken the edge.
    const i=(y*sw+x)*4;if(weight){sample[i]=r/weight;sample[i+1]=g/weight;sample[i+2]=b/weight;sample[i+3]=a/weight;}
  }
  return{width,height,count,invalid:width*height-count,rgba,sample,sw,sh,hist,analysisMs:performance.now()-started};
}
if(typeof module!=='undefined')module.exports={analyze};
