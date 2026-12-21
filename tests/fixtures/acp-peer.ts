// Scripted executable peer for free protocol and lifecycle integration tests.
import { createInterface } from 'node:readline';
import {spawn} from 'node:child_process';
const mode=process.argv[2];
const send=(value:object)=>process.stdout.write(JSON.stringify(value)+'\n');
if(mode === 'leave-child') {
  const child=spawn(process.execPath,['-e','process.on("SIGTERM",()=>{});console.log("ready");setInterval(()=>{},1000);'],{stdio:['ignore','pipe','inherit']});
  child.stdout!.once('data',()=>{send({childPid:child.pid});process.exit(0);});
}
if(mode === 'ignore-term')process.on('SIGTERM',()=>{});
if(mode === 'oversized')process.stdout.write('x'.repeat(67_108_865));
if(mode === 'stderr')process.stderr.write('e'.repeat(1_048_576),()=>send({stderr:true}));
for await(const line of createInterface({input:process.stdin})) {
  const value=JSON.parse(line) as {id:number;method:string;params:{sessionId:string;prompt:unknown[]}};
  if(mode === 'exit')process.exit(1);
  if(mode === 'echo') {send({line});continue;}
  if(mode === 'partial') {process.stdout.write('\n{"par');setTimeout(()=>process.stdout.write('tial":true}\n'),1);continue;}
  if(value.method === 'initialize')send({id:value.id,result:{protocolVersion:1,agentInfo:{version:"2.13.0"}}});
  if(value.method === 'session/new')send({id:value.id,result:{sessionId:'peer'}});
  if(value.method === 'session/prompt') {
    if(mode === 'crash')process.exit(1);
    if(mode === 'permission')send({id:900,method:'session/request_permission',params:{sessionId:'peer',toolCall:{toolCallId:'test',title:'Run tests',rawInput:{command:'bun test'}},options:[{optionId:'once',name:'Allow once',kind:'allow_once'},{optionId:'reject',name:'Reject once',kind:'reject_once'}]}});
    else send({id:value.id,result:{stopReason:'end_turn'}});
  }
  if(value.method === 'session/cancel')send({id:value.id,result:{stopReason:'cancelled'}});
}
if(mode === 'ignore-term')setInterval(()=>{},1000);
