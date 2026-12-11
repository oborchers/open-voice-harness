import { createInterface } from 'node:readline';
import { writeFileSync } from 'node:fs';
let servers = [];
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
for await (const line of createInterface({input:process.stdin})) {
  const value = JSON.parse(line);
  if (value.method === 'initialize') send({id:value.id,result:{protocolVersion:1,agentInfo:{version:'2.13.0'}}});
  if (value.method === 'session/new') {
    servers = value.params.mcpServers;
    writeFileSync(process.argv[2], JSON.stringify(servers));
    send({id:value.id,result:{sessionId:'fixture-agent'}});
  }
  if (value.method === 'session/prompt') {
    const server=servers.find(server=>server.type==='http');
    const call=async (id,method,params)=>fetch(server.url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id,method,params})}).then(response=>response.json());
    await call(1,'initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'fake-agent',version:'1'}});
    const catalog=await call(2,'tools/list',{});
    const result=await call(3,'tools/call',{name:catalog.result.tools[0].name,arguments:{text:'owned agent tool call'}});
    send({method:'session/update',params:{sessionId:'fixture-agent',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:JSON.stringify(result.result)}}}});
    send({id:value.id,result:{stopReason:'end_turn'}});
  }
}
