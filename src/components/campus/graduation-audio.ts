// Original processional and synthesized cheering. No remote audio or microphone.
export function processional(){
  const ctx=new AudioContext()
  const out=ctx.createGain()
  out.gain.value=.23;out.connect(ctx.destination)
  function tone(at:number,n:number,length:number,volume:number,slide=0){
    const v=ctx.createOscillator(),env=ctx.createGain()
    v.type=slide?'sine':'triangle'
    v.frequency.value=n
    if(slide)v.frequency.exponentialRampToValueAtTime(n+slide,at+length*.6)
    env.gain.setValueAtTime(0,at)
    env.gain.linearRampToValueAtTime(volume,at+.025)
    env.gain.exponentialRampToValueAtTime(.0001,at+length)
    v.connect(env).connect(out);v.start(at);v.stop(at+length)
  }
  const buffer=ctx.createBuffer(1,Math.floor(ctx.sampleRate*.14),ctx.sampleRate)
  const data=buffer.getChannelData(0)
  for(let i=0;i<data.length;i++)data[i]=(Math.random()-.5)*(1-i/data.length)**3
  function clap(at:number){
    const sample=ctx.createBufferSource()
    sample.buffer=buffer;sample.playbackRate.value=.68+Math.random()*.6
    sample.connect(out);sample.start(at)
  }
  let beat=0,next=ctx.currentTime+.06
  const notes=[392,523,659,784,659,587,523,392,440,523,698,880,784,698,659,523,494,587,784,988,880,784,587,494,523,659,784,1047,784,659,587,523]
  const tick=()=>{
    if(next<ctx.currentTime)next=ctx.currentTime+.06
    while(next<ctx.currentTime+.6){
      tone(next,notes[beat],.51,.48)
      if(beat%4===0){
        const bass=[131,175,196,131][Math.floor(beat/8)]
        for(const ratio of [1,1.25,1.5])tone(next,bass*ratio,1.16,.25)
      }
      if(beat%4===2)clap(next)
      next+=.26;beat=(beat+1)%notes.length
    }
  }
  const timer=window.setInterval(tick,270);tick()
  void ctx.resume()
  const speech=window.speechSynthesis
  speech?.getVoices()
  let chanting=false
  return {cheer(){
    const start=ctx.currentTime
    for(let i=0;i<110;i++)clap(start+Math.random()*3)
    for(let i=0;i<20;i++)tone(start+Math.random()*1.9,220+Math.random()*330,1.32,.11,220+Math.random()*280)
    for(const n of [523,659,784,1047])tone(start+.07,n,2,.38)
    const voice=speech?.getVoices().find(v=>v.localService&&v.lang.startsWith('ar'))
    if(voice&&!speech.speaking&&!speech.pending){
      const chant=new SpeechSynthesisUtterance('ألف مبروك! ألف مبروك التخرّج!')
      chant.lang=voice.lang;chant.voice=voice;chant.volume=.72
      chant.onend=chant.onerror=()=>{chanting=false}
      chanting=true;speech.speak(chant)
    }
  },stop(){
    if(chanting)speech.cancel()
    clearInterval(timer);void ctx.close()
  }}
}
