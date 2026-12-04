import { useEffect, useRef, useState } from 'react';
import { Button, Panel, Scene, Sprite, Text, useDiagnosticSnapshot, useGameLoop } from 'react-game';
import { createAudio } from './audio';
import { ARENA, DASH_COOLDOWN, HEIGHT, PLAYER_SPEED, ROUND_SECONDS, WIDTH } from './config';
import { GameState, Input, initialState, phase, startGame, step } from './rules';

type Props={canvas:HTMLCanvasElement};
const asset=(name:string)=>`./assets/${name}.svg`;
const cyan='#7cf9f0',white='#eafaff',muted='#8bafc1',pink='#ff5a91',gold='#ffd76b';
const button={fill:'#163044',hoverFill:'#214d60',pressedFill:'#2c6173',color:white,borderColor:'#386177',borderWidth:1,radius:12,fontSize:23};
function copySnapshot(state:GameState,input:Input) {
  return JSON.parse(JSON.stringify({status:state.status,elapsed:state.elapsed,score:state.score,kills:state.kills,pickupsTaken:state.pickupsTaken,
    player:state.player,enemies:state.enemies,pickups:state.pickups,phase:phase(state),input:{x:input.x,y:input.y},
    config:{PLAYER_SPEED,ROUND_SECONDS},arena:ARENA}));
}
export function NeonDrift({canvas}:Props) {
  const stateRef=useRef(initialState());
  const [frame,setFrame]=useState(0);
  const inputRef=useRef<Input>({x:0,y:0,dash:false});
  const keys=useRef(new Set<string>());
  const joystick=useRef<{pointer:number,x:number,y:number}|null>(null);
  const dashPointer=useRef<number|null>(null);
  const audio=useRef<ReturnType<typeof createAudio>>();
  if(!audio.current)audio.current=createAudio();
  const clear=()=>{keys.current.clear();joystick.current=null;dashPointer.current=null;inputRef.current={x:0,y:0,dash:false};};
  const refresh=()=>setFrame(f=>f+1);
  const pause=()=>{if(stateRef.current.status==='playing'){stateRef.current.status='paused';clear();refresh();}};
  const begin=()=>{clear();audio.current!.unlock();stateRef.current=startGame();canvas.focus({preventScroll:true});refresh();};
  const resume=()=>{clear();audio.current!.unlock();stateRef.current.status='playing';canvas.focus({preventScroll:true});refresh();};
  useEffect(()=>{
    const movement=new Set(['KeyW','KeyA','KeyS','KeyD','ArrowUp','ArrowDown','ArrowLeft','ArrowRight']);
    const keydown=(event:KeyboardEvent)=>{
      if(movement.has(event.code)||['Space','ShiftLeft','ShiftRight','Escape','KeyP'].includes(event.code))event.preventDefault();
      if(['Escape','KeyP'].includes(event.code)&&!event.repeat){if(stateRef.current.status==='paused')resume();else pause();return;}
      if(['Space','Enter'].includes(event.code)&&stateRef.current.status!=='playing'&&!event.repeat){stateRef.current.status==='paused'?resume():begin();return;}
      if(stateRef.current.status!=='playing')return;
      if(movement.has(event.code))keys.current.add(event.code);
      if(['Space','ShiftLeft','ShiftRight'].includes(event.code)&&!event.repeat)inputRef.current.dash=true;
    };
    const keyup=(event:KeyboardEvent)=>keys.current.delete(event.code);
    const position=(event:PointerEvent)=>{const rect=canvas.getBoundingClientRect();return{x:(event.clientX-rect.left)*WIDTH/rect.width,y:(event.clientY-rect.top)*HEIGHT/rect.height};};
    const down=(event:PointerEvent)=>{
      canvas.focus({preventScroll:true});audio.current!.unlock();
      if(stateRef.current.status!=='playing')return;
      const p=position(event);
      if(p.y>558&&p.x<250&&joystick.current===null){joystick.current={pointer:event.pointerId,x:105,y:625};canvas.setPointerCapture(event.pointerId);move(event);event.preventDefault();}
      else if(p.y>560&&p.x>680){dashPointer.current=event.pointerId;inputRef.current.dash=true;canvas.setPointerCapture(event.pointerId);event.preventDefault();}
    };
    const move=(event:PointerEvent)=>{
      if(joystick.current?.pointer!==event.pointerId)return;
      const p=position(event),dx=p.x-joystick.current.x,dy=p.y-joystick.current.y,len=Math.hypot(dx,dy);
      inputRef.current.x=len<8?0:dx/Math.max(52,len);inputRef.current.y=len<8?0:dy/Math.max(52,len);
      event.preventDefault();
    };
    const up=(event:PointerEvent)=>{
      if(joystick.current?.pointer===event.pointerId){joystick.current=null;inputRef.current.x=0;inputRef.current.y=0;}
      if(dashPointer.current===event.pointerId){dashPointer.current=null;inputRef.current.dash=false;}
    };
    const cancel=(event:PointerEvent)=>{up(event);if(event.type==='pointercancel')pause();};
    const visibility=()=>{if(document.hidden)pause();};
    const blur=()=>pause();
    window.addEventListener('keydown',keydown);window.addEventListener('keyup',keyup);window.addEventListener('blur',blur);
    document.addEventListener('visibilitychange',visibility);
    canvas.addEventListener('pointerdown',down);canvas.addEventListener('pointermove',move);canvas.addEventListener('pointerup',up);
    canvas.addEventListener('pointercancel',cancel);canvas.addEventListener('lostpointercapture',up);
    canvas.addEventListener('blur',blur);
    Object.defineProperty(window,'neonDrift',{configurable:true,value:Object.freeze({snapshot:()=>({...copySnapshot(stateRef.current,inputRef.current),audio:{muted:audio.current!.muted,state:audio.current!.state}})})});
    return()=>{clear();window.removeEventListener('keydown',keydown);window.removeEventListener('keyup',keyup);window.removeEventListener('blur',blur);
      document.removeEventListener('visibilitychange',visibility);canvas.removeEventListener('pointerdown',down);canvas.removeEventListener('pointermove',move);
      canvas.removeEventListener('pointerup',up);canvas.removeEventListener('pointercancel',cancel);canvas.removeEventListener('lostpointercapture',up);canvas.removeEventListener('blur',blur);
      delete (window as any).neonDrift;audio.current?.dispose();};
  },[]);
  useGameLoop(dt=>{
    const k=keys.current, input=inputRef.current;
    const keyX=Number(k.has('KeyD')||k.has('ArrowRight'))-Number(k.has('KeyA')||k.has('ArrowLeft'));
    const keyY=Number(k.has('KeyS')||k.has('ArrowDown'))-Number(k.has('KeyW')||k.has('ArrowUp'));
    step(stateRef.current,{x:keyX||input.x,y:keyY||input.y,dash:input.dash},dt);input.dash=false;
    stateRef.current.events.forEach(e=>audio.current!.play(e));
    refresh();
  });
  const compact=canvas.getBoundingClientRect().width<600;
  const s=stateRef.current,p=s.player,active=s.status==='playing',over=s.status==='won'||s.status==='lost';
  useDiagnosticSnapshot(()=>copySnapshot(s,inputRef.current),[frame]);
  const phaseLabel=phase(s)===1?'01 / FIRST CONTACT':phase(s)===2?'02 / CROSS FIRE':'03 / FINAL SURGE';
  const overlayBody=compact
    ? s.status==='ready'?'Survive 120s. Keep moving.\nDash through gold for double points.'
      : s.status==='paused'?'Your run is safe.\nResume when you are ready.'
      : `SCORE ${s.score} / ${s.kills} TAKEDOWNS\n${s.status==='won'?'120s survived. Chase a higher score.':`${s.elapsed.toFixed(1)}s survived. Move and dash.`}`
    : s.status==='ready'?'Survive 120 seconds. Outrun the swarm.\nGrab gold shards — dash pickups score double.'
      : s.status==='paused'?'Your run is safe. Resume when you are ready.\nMove with WASD / arrows or the left touch stick.'
      : `SCORE ${s.score}  /  ${s.kills} TAKEDOWNS\n${s.status==='won'?'120 seconds survived. Try a riskier route next run.':`${s.elapsed.toFixed(1)} seconds survived. Keep moving and use your dash.`}`;
  return <Scene width={WIDTH} height={HEIGHT} backgroundColor="#060e1e">
    <Sprite width={WIDTH} height={HEIGHT} texture={asset('arena')} />
    <Text x={28} y={16} width={280} text="NEON DRIFT" color={white} fontSize={30} fontWeight={800} />
    <Text x={30} y={53} width={280} text={s.status==='ready'?'A TWO-MINUTE SURVIVAL RUN':phaseLabel} color={cyan} fontSize={14} fontWeight={600}/>
    <Text x={315} y={17} width={270} text={`${Math.ceil(ROUND_SECONDS-s.elapsed)}s`} color={white} fontSize={35} fontWeight={700} align="center"/>
    <Text x={315} y={57} width={270} text={`SCORE ${String(s.score).padStart(5,'0')}`} color={gold} fontSize={20} align="center"/>
    <Panel x={28} y={86} width={844} height={3} fill="#24334d" radius={2}/>
    <Panel x={28} y={86} width={Math.max(1,844*s.elapsed/ROUND_SECONDS)} height={3} fill={cyan} radius={2}/>
    <Panel x={30} y={112} width={107} height={36} fill="#071322" radius={8}>
      {[0,1,2].map(n=><Sprite key={n} x={9+n*32} y={7} width={24} height={22} texture={asset('hull')} alpha={p.hp>n?1:.17}/>)}
    </Panel>
    {s.pickups.map(item=><Sprite key={item.id} x={item.x-11} y={item.y-11} width={22} height={22} texture={asset('shard')} alpha={item.life<2?.4+.4*Math.sin(frame*.45):1}/>)}
    {s.enemies.map(e=>e.telegraph>0?<Sprite key={e.id} x={e.x-30} y={e.y-30} width={60} height={60} texture={asset('warning')} alpha={.4+.4*Math.sin(frame*.8)}/>:
      <Sprite key={e.id} x={e.x-(e.kind==='lancer'?23:19)} y={e.y-(e.kind==='lancer'?23:19)} width={e.kind==='lancer'?46:38} height={e.kind==='lancer'?46:38}
        texture={asset(e.kind==='lancer'?(e.windup>0?'lancer-windup':'lancer'):'hunter')} rotation={(Math.atan2(p.y-e.y,p.x-e.x)+Math.PI/2)*180/Math.PI}/>) }
    {s.bullets.map(b=><Sprite key={b.id} x={b.x-5} y={b.y-11} width={10} height={22} texture={asset('bolt')} rotation={(Math.atan2(b.vy,b.vx)+Math.PI/2)*180/Math.PI}/>)}
    {(active||s.status==='paused'||over)&&<>
      {p.dashTime>0&&<Sprite x={p.x-34} y={p.y-34} width={68} height={68} texture={asset('shield')} alpha={.65}/>}
      <Sprite x={p.x-24} y={p.y-24} width={48} height={48} texture={asset('ship')} rotation={(Math.atan2(p.vy,p.vx)+Math.PI/2)*180/Math.PI} alpha={p.invincible>0?(frame%6<3?.35:1):1}/>
    </>}
    {s.effects.map(e=>e.kind==='pickup'?<Text key={e.id} x={e.x-30} y={e.y-45+(e.life-.8)*30} width={60} text={`+${e.value}`} fontSize={22} fontWeight={700} align="center" color={gold}/>:
      <Sprite key={e.id} x={e.x-35} y={e.y-35} width={70} height={70} texture={asset(e.kind==='hit'?'damage':e.kind==='dash'?'shield':'spark')} alpha={e.life/.4}/>)}
    <Panel x={28} y={565} width={844} height={107} fill="#0a1628" borderColor="#263951" borderWidth={1} radius={20}/>
    <Sprite x={47} y={567} width={116} height={116} texture={asset('joystick')}/>
    <Panel x={83+inputRef.current.x*38} y={603+inputRef.current.y*38} width={44} height={44} fill="#2c6980" borderColor={cyan} borderWidth={2} radius={22}/>
    {!compact&&<><Text x={182} y={583} width={470} text="MOVE TO SURVIVE. COLLECT TO SCORE." color={white} fontSize={19} fontWeight={700}/>
    <Text x={182} y={614} width={470} text="WASD / arrows · Space to dash · P to pause" color={muted} fontSize={17}/>
    <Text x={182} y={640} width={470} text="Touch: left stick + DASH · shots fire automatically" color={muted} fontSize={16}/></>}
    <Panel x={737} y={569} width={110} height={104} fill={p.dashCooldown>0?'#142d40':'#194b54'} borderColor={p.dashCooldown>0?'#376175':cyan} borderWidth={2} radius={30}/>
    <Text x={737} y={597} width={106} text={p.dashCooldown>0?p.dashCooldown.toFixed(1):'DASH'} color={cyan} fontSize={24} fontWeight={700} align="center"/>
    <Text x={737} y={632} width={106} text={p.dashCooldown>0?'RECHARGE':'READY'} color={muted} fontSize={12} align="center"/>
    <Panel x={745} y={659} width={Math.max(1,90*(1-p.dashCooldown/DASH_COOLDOWN))} height={3} fill={cyan} radius={2}/>
    <Button {...button} x={compact?280:640} y={compact?569:19} width={compact?150:103} height={compact?104:48} label={audio.current.muted?'Muted':'Sound'} onPress={()=>{audio.current!.unlock();audio.current!.toggle();refresh();}} fontSize={compact?27:19}/>
    <Button {...button} x={compact?450:755} y={compact?569:19} width={compact?150:118} height={compact?104:48} label="Pause" disabled={!active} onPress={pause} fontSize={compact?27:19}/>
    {s.status!=='playing'&&<>
      <Panel x={153} y={151} width={594} height={366} fill="#09182b" borderColor="#38647c" borderWidth={2} radius={24}/>
      <Text x={180} y={174} width={540} text={s.status==='ready'?'REACT GAME / ARCADE 01':s.status==='paused'?'TAKE A BREATH':s.status==='won'?'SIGNAL SECURED':'YOUR RUN ENDS HERE'} color={cyan} fontSize={17} align="center" fontWeight={700}/>
      <Text x={175} y={211} width={550} text={s.status==='ready'?'Neon Drift':s.status==='paused'?'Paused':s.status==='won'?'You made it.':'Hull lost.'} color={white} fontSize={59} fontWeight={800} align="center"/>
      <Text x={187} y={292} width={526} height={80} text={overlayBody} color={muted} fontSize={compact?27:23} lineHeight={32} align="center"/>
      <Button {...button} x={280} y={compact?385:393} width={340} height={compact?108:63} label={s.status==='ready'?'Play Neon Drift':s.status==='paused'?'Resume run':'Play again'} fill={cyan} hoverFill="#b2fff6" pressedFill="#40bdb8" color="#08222c" fontSize={compact?33:26} onPress={s.status==='paused'?resume:begin}/>
      {!compact&&<Text x={185} y={477} width={530} text="3 hull · dash through danger · no login" color={muted} fontSize={18} align="center"/>}
    </>}
  </Scene>;
}
