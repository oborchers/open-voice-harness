import { createInterface } from 'node:readline';
const send = (value) => process.stdout.write(JSON.stringify({jsonrpc:'2.0',...value})+'\n');
let prompt;
for await (const line of createInterface({input:process.stdin})) {
  const value = JSON.parse(line);
  if(value.method === 'initialize') send({id:value.id,result:{protocolVersion:1,agentInfo:{name:'claude-agent-acp',version:'0.117.1'}}});
  if(value.method === 'session/new') send({id:value.id,result:{sessionId:'claude-peer'}});
  if(value.method === 'session/prompt') {
    prompt=value.id;
    send({id:'permission',method:'session/request_permission',params:{sessionId:'claude-peer',toolCall:{toolCallId:'read',title:'Read probe file'},options:[{optionId:'read-once',name:'Read once',kind:'allow_once'},{optionId:'no-read',name:'Reject once',kind:'reject_once'}]}});
  }
  if(value.id === 'permission') {
    send({method:'session/update',params:{sessionId:'claude-peer',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:value.result.outcome.outcome === 'cancelled' ? 'cancelled' : 'declined:'+value.result.outcome.optionId}}}});
    send({id:prompt,result:{stopReason:'end_turn'}});
  }
}
