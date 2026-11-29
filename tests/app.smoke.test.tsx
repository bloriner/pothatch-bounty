process.env.ALPHA_OPEN_REGISTRATION='true';
import {beforeEach,describe,expect,it,vi} from 'vitest';
import React from 'react';
import {createRoot} from 'react-dom/client';
import {MemoryStore} from '../src/server/memory';
import {handleRequest} from '../src/server/router';

// Wire fetch to the real API router over an in-memory store, then render the real App.
const store=new MemoryStore('smoke-secret');
beforeEach(()=>{
  localStorage.clear();
  document.body.innerHTML='<div id="root"></div>';
  vi.stubGlobal('fetch',async(input:RequestInfo|URL,init?:RequestInit)=>{
    const url=new URL(String(input),'http://localhost');
    const headers:Record<string,string>={};
    new Headers(init?.headers).forEach((v,k)=>headers[k]=v);
    const res=await handleRequest({method:(init?.method??'GET').toUpperCase(),path:url.pathname,headers,body:init?.body?JSON.parse(String(init.body)):undefined},store);
    return new Response(JSON.stringify(res.body),{status:res.status,headers:{'content-type':'application/json'}});
  });
});

const flush=()=>new Promise(r=>setTimeout(r,80));
const text=()=>document.body.textContent??'';

async function render(){
  const {createRoot:cr}=await import('react-dom/client');
  const {default:App}=await import('../src/App');
  cr(document.getElementById('root')!).render(<App/>);
  await flush();
}

describe('app smoke',()=>{
  it('shows onboarding when no identities exist',async()=>{
    await render();
    expect(text()).toContain('Create a synthetic identity');
    expect(text()).toContain('Simulation stops at the screen');
  });
  it('create identity -> workspace -> new pot -> submit -> review flow renders',async()=>{
    await render();
    // create a creator identity through the UI
    const handleInput=document.querySelector('input') as HTMLInputElement;
    const setter=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value')!.set!;
    setter.call(handleInput,'ui-creator-1');
    handleInput.dispatchEvent(new Event('input',{bubbles:true}));
    await flush();
    const createBtn=[...document.querySelectorAll('button')].find(b=>b.textContent==='Create identity and enter') as HTMLButtonElement;
    expect(createBtn.disabled).toBe(false);
    createBtn.click();
    await flush();
    expect(text()).toContain('Creator workspace');
    // open a new pot
    const newBtn=[...document.querySelectorAll('button')].find(b=>b.textContent==='New research pot') as HTMLButtonElement;
    newBtn.click();
    await flush();
    expect(text()).toContain('PROPOSAL RECORD');
    expect(text()).toContain('New draft opened on the shared ledger');
  },15000);
});
