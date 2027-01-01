import sharp from 'sharp'

// Neutral transparent geometric frames, varying delays and finite loop count.
export const gifFixture=async()=>{
  const width=240,height=160,pages=4,raw=Buffer.alloc(width*height*pages*4)
  for(let f=0;f<pages;f++)for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const i=((f*height+y)*width+x)*4,q=(x+f*18)%width
    raw[i]=q<80?220:20;raw[i+1]=y<70?160:20;raw[i+2]=q<80?40:200
    raw[i+3]=x<12&&y<12?0:255
  }
  return sharp(raw,{raw:{width,height:height*pages,channels:4,pageHeight:height}}).gif({loop:3,delay:[90,120,170,230]}).toBuffer()
}
