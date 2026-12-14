// Decode one frame at a time and retain only the latest waiting frame. A busy
// stream must not cancel every completed decode and starve the visible image.
export function createFrameDecoder({decode,commit,onError=()=>{}}){
  let pending=null,decoding=false,closed=false,lastAt=-Infinity;
  async function drain(){
    if(decoding||closed)return;
    decoding=true;
    try{
      while(pending&&!closed){
        const message=pending;pending=null;
        try{
          const picture=await decode(message);
          if(closed)return;
          // A later navigation must not receive the previous document's pixels.
          if(pending&&pending.epoch!==message.epoch)continue;
          if(Number(message.at)<lastAt)continue;
          lastAt=Number(message.at);commit(message,picture);
        }catch(error){if(!closed)onError(error);}
      }
    }finally{decoding=false;}
  }
  return {
    push(message){if(closed||Number(message.at)<lastAt)return;pending=message;void drain();},
    close(){closed=true;pending=null;},
  };
}
