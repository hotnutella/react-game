export function createAudio() {
  let context:AudioContext|undefined;
  let muted=false;
  function unlock(){
    try{context??=new AudioContext();void context.resume().catch(()=>{});}catch{}
  }
  function play(event:string) {
    if(muted||!context||context.state!=='running')return;
    const notes:Record<string,[number,number,number]>={shot:[370,.025,.013],destroy:[140,.08,.04],pickup:[920,.09,.04],dash:[200,.12,.045],hit:[75,.18,.07],end:[110,.3,.04]};
    const note=notes[event];if(!note)return;
    const [frequency,duration,volume]=note,time=context.currentTime;
    const osc=context.createOscillator(),gain=context.createGain();
    osc.type=event==='hit'?'sawtooth':'sine';osc.frequency.setValueAtTime(frequency,time);
    osc.frequency.exponentialRampToValueAtTime(Math.max(30,frequency*(event==='pickup'?1.5:.5)),time+duration);
    gain.gain.setValueAtTime(volume,time);gain.gain.exponentialRampToValueAtTime(.001,time+duration);
    osc.connect(gain);gain.connect(context.destination);osc.start(time);osc.stop(time+duration);
    osc.onended=()=>{osc.disconnect();gain.disconnect();};
  }
  return {unlock,play,toggle(){muted=!muted;return muted;},dispose(){void context?.close();},get muted(){return muted;},get state(){return context?.state??"locked";}};
}
