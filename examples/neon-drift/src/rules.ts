import { ARENA, DASH_COOLDOWN, PLAYER_SPEED, ROUND_SECONDS } from './config';

export type Status = 'ready' | 'playing' | 'paused' | 'won' | 'lost';
export type Point = { x: number; y: number };
export type Enemy = Point & { id: number; kind: 'hunter' | 'lancer'; hp: number; telegraph: number; windup: number; charge: number; cooldown: number; vx: number; vy: number };
export type Bullet = Point & { id: number; vx: number; vy: number; life: number };
export type Pickup = Point & { id: number; life: number };
export type Effect = Point & { id: number; life: number; kind: 'hit'|'pickup'|'dash'|'burst'; value?: number };
export type Input = { x: number; y: number; dash: boolean };
export type GameState = {
  status: Status; elapsed: number; score: number; kills: number; pickupsTaken: number;
  player: Point & { hp: number; dashTime: number; dashCooldown: number; invincible: number; vx: number; vy: number };
  enemies: Enemy[]; bullets: Bullet[]; pickups: Pickup[]; effects: Effect[];
  spawnTimer: number; fireTimer: number; id: number; random: number;
  events: Array<'shot'|'hit'|'pickup'|'dash'|'destroy'|'end'>;
};
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max,n));
const distance = (a: Point, b: Point) => Math.hypot(a.x-b.x,a.y-b.y);
function random(s: GameState) { s.random = (Math.imul(s.random,1664525)+1013904223)>>>0; return s.random/4294967296; }
export function initialState(): GameState {
  return { status:'ready', elapsed:0, score:0, kills:0, pickupsTaken:0,
    player:{x:450,y:326,hp:3,dashTime:0,dashCooldown:0,invincible:0,vx:0,vy:-1},
    enemies:[],bullets:[],pickups:[],effects:[],spawnTimer:.3,fireTimer:0,id:0,random:45154,events:[] };
}
export function startGame(): GameState { const s=initialState();s.status='playing';return s; }
export function phase(s: GameState) { return s.elapsed<35 ? 1 : s.elapsed<80 ? 2 : 3; }
function effect(s:GameState,p:Point,kind:Effect['kind'],value?:number) { s.effects.push({...p,id:++s.id,life:kind==='pickup'?.8:.4,kind,value}); }
function spawn(s:GameState) {
  let p:Point={x:ARENA.left,y:ARENA.top};
  // Spawn on the perimeter, never within 180 units of the player.
  for(let i=0;i<16;i++) {
    const side=Math.floor(random(s)*4),along=random(s);
    p=side<2?{x:side===0?ARENA.left:ARENA.right,y:ARENA.top+along*(ARENA.bottom-ARENA.top)}:
      {x:ARENA.left+along*(ARENA.right-ARENA.left),y:side===2?ARENA.top:ARENA.bottom};
    if(distance(p,s.player)>=180) break;
  }
  if(distance(p,s.player)<180) { p={x:s.player.x<450?ARENA.right:ARENA.left,y:s.player.y<326?ARENA.bottom:ARENA.top}; }
  const kind=s.elapsed>=18 && random(s)<.32?'lancer':'hunter';
  s.enemies.push({...p,id:++s.id,kind,hp:kind==='lancer'?3:1,telegraph:.8,windup:0,charge:0,cooldown:1.6,vx:0,vy:0});
}
export function step(s:GameState,input:Input,seconds:number): GameState {
  s.events=[];
  if(s.status!=='playing') return s;
  const dt=clamp(Number.isFinite(seconds)?seconds:0,0,.06);
  s.elapsed=Math.min(ROUND_SECONDS,s.elapsed+dt);
  const p=s.player, len=Math.hypot(input.x,input.y);
  const mx=len>0?input.x/Math.max(1,len):0, my=len>0?input.y/Math.max(1,len):0;
  p.dashCooldown=Math.max(0,p.dashCooldown-dt);p.invincible=Math.max(0,p.invincible-dt);
  if(input.dash&&p.dashCooldown===0) {
    if(len>0){p.vx=input.x/len;p.vy=input.y/len;}
    p.dashTime=.22;p.dashCooldown=DASH_COOLDOWN;s.events.push('dash');effect(s,p,'dash');
  }
  if(p.dashTime>0) {
    p.dashTime=Math.max(0,p.dashTime-dt);
    p.x+=p.vx*650*dt;p.y+=p.vy*650*dt;
  } else {
    p.x+=mx*PLAYER_SPEED*dt;p.y+=my*PLAYER_SPEED*dt;
    if(len>0){p.vx=input.x/len;p.vy=input.y/len;}
  }
  p.x=clamp(p.x,ARENA.left+14,ARENA.right-14);p.y=clamp(p.y,ARENA.top+14,ARENA.bottom-14);
  s.spawnTimer-=dt;
  if(s.spawnTimer<=0) {
    if(s.enemies.length<34) spawn(s);
    s.spawnTimer=Math.max(.31, .88-s.elapsed*.0048);
  }
  const intensity=s.elapsed/ROUND_SECONDS;
  for(const e of s.enemies) {
    if(e.telegraph>0){e.telegraph=Math.max(0,e.telegraph-dt);continue;}
    const dx=p.x-e.x,dy=p.y-e.y,d=Math.hypot(dx,dy)||1;
    if(e.kind==='lancer') {
      e.cooldown-=dt;
      if(e.charge>0) { e.charge-=dt;e.x+=e.vx*300*dt;e.y+=e.vy*300*dt; }
      else if(e.windup>0) { e.windup-=dt;if(e.windup<=0){e.charge=.65;e.cooldown=2.3;} }
      else if(e.cooldown<=0) {e.windup=.65;e.vx=dx/d;e.vy=dy/d;}
      else {e.x+=dx/d*(50+intensity*20)*dt;e.y+=dy/d*(50+intensity*20)*dt;}
    } else {e.x+=dx/d*(80+intensity*70)*dt;e.y+=dy/d*(80+intensity*70)*dt;}
    e.x=clamp(e.x,ARENA.left,ARENA.right);e.y=clamp(e.y,ARENA.top,ARENA.bottom);
    if(distance(e,p)<(e.kind==='lancer'?29:25)&&p.invincible===0&&p.dashTime===0) {
      p.hp--;p.invincible=1.35;s.events.push('hit');effect(s,p,'hit');
      // Knock enemies back so a single mistake does not cause stacked damage.
      e.x=clamp(e.x-dx/d*65,ARENA.left,ARENA.right);e.y=clamp(e.y-dy/d*65,ARENA.top,ARENA.bottom);
    }
  }
  s.fireTimer-=dt;
  if(s.fireTimer<=0) {
    const target=s.enemies.filter(e=>e.telegraph===0).sort((a,b)=>distance(a,p)-distance(b,p))[0];
    if(target) { const dx=target.x-p.x,dy=target.y-p.y,d=Math.hypot(dx,dy)||1;
      s.bullets.push({id:++s.id,x:p.x,y:p.y,vx:dx/d*620,vy:dy/d*620,life:1.5});s.events.push('shot');
      s.fireTimer=.27;
    }
  }
  for(const b of s.bullets) {
    b.x+=b.vx*dt;b.y+=b.vy*dt;b.life-=dt;
    const enemy=s.enemies.find(e=>e.hp>0&&e.telegraph===0&&distance(e,b)<(e.kind==='lancer'?22:18));
    if(enemy){b.life=0;enemy.hp--;effect(s,enemy,'burst');if(enemy.hp===0){s.kills++;s.score+=10;s.events.push('destroy');s.pickups.push({id:++s.id,x:enemy.x,y:enemy.y,life:9});}}
  }
  s.enemies=s.enemies.filter(e=>e.hp>0);
  s.bullets=s.bullets.filter(b=>b.life>0&&b.x>ARENA.left-20&&b.x<ARENA.right+20&&b.y>ARENA.top-20&&b.y<ARENA.bottom+20);
  for(const item of s.pickups) {
    item.life-=dt;
    if(distance(item,p)<28){item.life=0;s.pickupsTaken++;const value=p.dashTime>0?50:25;s.score+=value;s.events.push('pickup');effect(s,item,'pickup',value);}
  }
  s.pickups=s.pickups.filter(item=>item.life>0).slice(-40);
  s.effects=s.effects.filter(e=>(e.life-=dt)>0).slice(-45);
  if(p.hp<=0){s.status='lost';s.events.push('end');}
  else if(s.elapsed>=ROUND_SECONDS){s.status='won';s.score+=300;s.events.push('end');}
  return s;
}
