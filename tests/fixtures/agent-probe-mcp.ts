// A local deterministic MCP tool. Only the optional live probe starts this server.
import {createInterface} from 'node:readline';
import {appendFileSync} from 'node:fs';
const send=(value:object)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...value})+'\n');
for await(const line of createInterface({input:process.stdin})) {
  const request=JSON.parse(line) as {id:number;method:string;params:{name:string;arguments:{text:string}}};
  if(request.method === 'initialize')send({id:request.id,result:{protocolVersion:'2025-11-25',capabilities:{tools:{}},serverInfo:{name:'ovh-acceptance',version:'1'}}});
  else if(request.method === 'tools/list')send({id:request.id,result:{tools:[{name:'echo',description:'Return the acceptance marker for the local probe.',inputSchema:{type:'object',properties:{text:{type:'string'}},required:['text'],additionalProperties:false}}]}});
  else if(request.method === 'tools/call') {
    appendFileSync(process.env['PROBE_EVIDENCE']!,JSON.stringify(request.params)+'\n');
    send({id:request.id,result:{content:[{type:'text',text:'MCP_CALLED_K9 '+request.params.arguments.text}]}});
  } else if(request.id !== undefined)send({id:request.id,result:{}});
}
