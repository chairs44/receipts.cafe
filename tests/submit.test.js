import {test} from 'node:test';
import assert from 'node:assert/strict';
import submit from '../api/submit.js';

test('davidsutrin.xyz may send a message from its own form, other sites may not', async()=>{
  const send=async(method,origin,body)=>{
    const headers={};
    const res={code:0,body:null,setHeader(name,value){headers[name]=value;},status(c){this.code=c;return this;},json(b){this.body=b;return this;},end(){return this;}};
    await submit({method,headers:{host:'receipts.cafe',origin,'content-type':'application/json'},body},res);
    return {code:res.code,error:res.body?.error,allowed:headers['Access-Control-Allow-Origin']};
  };
  assert.deepEqual(await send('OPTIONS','https://davidsutrin.xyz'),{code:204,error:undefined,allowed:'https://davidsutrin.xyz'});
  // An empty message is refused after the origin check, before anything is queued.
  assert.deepEqual(await send('POST','https://davidsutrin.xyz',{message:''}),{code:400,error:'Message is empty.',allowed:'https://davidsutrin.xyz'});
  for(const origin of ['https://evil.example','https://davidsutrin.xyz.evil.example','http://davidsutrin.xyz']){
    assert.equal((await send('OPTIONS',origin)).code,405);
    const refused=await send('POST',origin,{message:''});
    assert.equal(refused.code,403);assert.equal(refused.allowed,undefined);
  }
});
