const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const ts=require('typescript');
require.extensions['.ts']=(mod,file)=>mod._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText,file);
const {startGame,initialState,step}=require('../src/rules.ts');
const {PLAYER_SPEED,ROUND_SECONDS,ARENA}=require('../src/config.ts');
const none={x:0,y:0,dash:false};
const enemy=(s,x,y,extra={})=>({id:++s.id,x,y,kind:'hunter',hp:1,telegraph:0,windup:0,charge:0,cooldown:1,vx:0,vy:0,...extra});
test('movement is normalized and respects arena bounds',()=>{
 const s=startGame();s.spawnTimer=999;const x=s.player.x,y=s.player.y;step(s,{x:1,y:1,dash:false},.05);
 assert.ok(Math.abs(Math.hypot(s.player.x-x,s.player.y-y)-PLAYER_SPEED*.05)<1e-8);
 for(let i=0;i<1000;i++)step(s,{x:1,y:1,dash:false},.04);
 assert.equal(s.player.x,ARENA.right-14);assert.equal(s.player.y,ARENA.bottom-14);
});
test('spawn is telegraphed away from the player and cannot damage immediately',()=>{
 const s=startGame();s.spawnTimer=0;step(s,none,.04);assert.equal(s.enemies.length,1);
 assert.ok(s.enemies[0].telegraph>0);assert.ok(Math.hypot(s.enemies[0].x-s.player.x,s.enemies[0].y-s.player.y)>=180);assert.equal(s.player.hp,3);
});
test('damage grace prevents stacked hits and dash evades contact',()=>{
 const s=startGame();s.spawnTimer=999;s.fireTimer=999;s.enemies=[enemy(s,s.player.x,s.player.y),enemy(s,s.player.x,s.player.y)];
 step(s,none,.04);assert.equal(s.player.hp,2);step(s,none,.04);assert.equal(s.player.hp,2);
 s.player.invincible=0;step(s,{x:1,y:0,dash:true},.04);assert.equal(s.player.hp,2);assert.ok(s.player.dashTime>0);
 const cooldown=s.player.dashCooldown;step(s,{x:1,y:0,dash:true},.04);assert.ok(s.player.dashCooldown<cooldown);
});
test('gold rewards actual pickup and doubles during dash, with no repeat pickup',()=>{
 const s=startGame();s.spawnTimer=999;s.pickups=[{id:++s.id,x:s.player.x,y:s.player.y,life:5}];step(s,none,.01);
 assert.equal(s.score,25);assert.equal(s.pickupsTaken,1);step(s,none,.01);assert.equal(s.score,25);
 s.pickups.push({id:++s.id,x:s.player.x+6.5,y:s.player.y,life:5});step(s,{x:1,y:0,dash:true},.01);assert.equal(s.score,75);
});
test('idle strategy loses before the round ends',()=>{
 const s=startGame();for(let i=0;i<4000&&s.status==='playing';i++)step(s,none,1/30);
 assert.equal(s.status,'lost');assert.ok(s.elapsed<ROUND_SECONDS);assert.equal(s.player.hp,0);assert.ok(s.kills>0);
});
test('pause freezes simulation and terminal outcome cannot award bonus twice',()=>{
 const s=startGame();s.status='paused';step(s,{x:1,y:0,dash:true},1);assert.equal(s.elapsed,0);assert.equal(s.player.x,450);
 s.status='playing';s.spawnTimer=999;s.elapsed=ROUND_SECONDS-.01;step(s,none,.04);assert.equal(s.status,'won');assert.equal(s.score,300);
 step(s,none,.04);assert.equal(s.score,300);assert.equal(initialState().status,'ready');
});
test('large time gaps are bounded rather than teleporting through the arena',()=>{
 const s=startGame();s.spawnTimer=999;step(s,{x:1,y:0,dash:false},99);assert.ok(s.elapsed<=.06);assert.ok(s.player.x<=450+PLAYER_SPEED*.06);
});
test('partial-stick input keeps analog walking but always dashes at full speed',()=>{
 const s=startGame();s.spawnTimer=999;
 const start=s.player.x;step(s,{x:.2,y:0,dash:false},.04);
 assert.ok(Math.abs((s.player.x-start)-PLAYER_SPEED*.2*.04)<1e-8);
 const before=s.player.x;step(s,{x:0,y:0,dash:true},.04);
 assert.ok(Math.abs((s.player.x-before)-650*.04)<1e-8);
 const t=startGame();t.spawnTimer=999;const x=t.player.x;step(t,{x:.2,y:0,dash:true},.04);
 assert.ok(Math.abs((t.player.x-x)-650*.04)<1e-8);
});
