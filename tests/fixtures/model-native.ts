import { profileText, taskText } from '@ovh/core';
import type { ModelHttp } from '@ovh/core/contracts';

// Standalone probe: all provider modules must survive bundling and deferred import.
globalThis.fetch = Object.assign(() => Promise.reject(new Error('Network disabled')), {
  preconnect() {},
});
const { sdkModelProvider } = await import('@ovh/agents');
for (const adapter of ['anthropic', 'openai', 'openai-compatible']) {
  const http: ModelHttp = () => Promise.resolve(Response.json(adapter === 'anthropic' ? {
    id:'msg_fixture',type:'message',role:'assistant',model:'fixture',content:[{type:'text',text:'Done'}],stop_reason:'end_turn',stop_sequence:null,usage:{input_tokens:1,output_tokens:1},
  } : adapter === 'openai' ? {
    id: 'resp_fixture', created_at: 1, model: 'fixture', status: 'completed',
    output: [{ type: 'message', id: 'msg_fixture', role: 'assistant', content: [
      { type: 'output_text', text: 'Done', annotations: [] },
    ] }],
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
  } : {
    id:'chat_fixture',object:'chat.completion',created:1,model:'fixture',choices:[{index:0,message:{role:'assistant',content:'Done'},finish_reason:'stop'}],usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2},
  }));
  const provider = sdkModelProvider({config:{adapter,model:'fixture',base_url:'http://127.0.0.1/v1',stream:false},http,key:()=>Promise.resolve('fixture')});
  const result = await provider.turn({instructions:profileText('Rules'),task:taskText('Work'),exchanges:[],tools:[],maxOutputTokens:10},new AbortController().signal);
  if(result.text!=='Done'||result.tokens!==2)throw new Error('Standalone provider failed');
}
console.log('Three standalone model adapters passed with global network disabled');
