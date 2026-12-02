'use strict';
const { load, quiet } = require('./harness.cjs');
const { config: defaults } = require('../../src/config');
function fixture(opts = {}) {
  const routes = new Map();
  const calls = { db:[], consume:[], refund:[], render:[], enqueue:[], publicUrl:[], fetch:[] };
  const router = { use() {} };
  for (const verb of ['get','post','put','delete']) router[verb] = (url, ...handlers) => routes.set(`${verb} ${url}`, handlers.flat().at(-1));
  const data = Buffer.from('%PDF-unit-fixture');
  const render = {
    render: async (spec) => {
      calls.render.push(spec);
      if (opts.renderError) throw opts.renderError;
      return { buffer:data,durationMs:3,content:opts.content || {textChars:12,images:0,painted:0},debug:undefined };
    },
    applyMetadata: async (buf) => buf, countPages:async()=>2,
    encrypt:async(buf)=>buf, addWatermark:async(buf)=>buf,
    mergePdfs:async()=>({buffer:data,pageCounts:opts.pageCounts || [1,1]}),
    ...opts.render,
  };
  const db = { query:async(...args)=> {
    calls.db.push(args);
    if (opts.db) return opts.db(...args);
    if (/SELECT/.test(args[0])) return {rows:[]};
    return {rows:[],rowCount:1};
  } };
  const api = load('api.js', {
    express:{Router:()=>router}, './db':db, './render':render,
    './config':{config:{...defaults, publicUrl:'https://unit.invalid',...opts.config},PLANS:require('../../src/config').PLANS},
    './auth':{
      authenticate:async()=>{throw new Error('Invoke authentication separately');},
      consumeCredits:async(...args)=>{calls.consume.push(args);return {used:1,limit:10,remaining:9};},
      refundCredits:async(...args)=>{calls.refund.push(args);},
    },
    './jobs':{enqueue:async(...args)=>{calls.enqueue.push(args);if(opts.enqueueError)throw opts.enqueueError;return 'job_unit';}},
    './net':{assertPublicUrl:async(...args)=>{calls.publicUrl.push(args);if(opts.urlError)throw opts.urlError;return new URL(args[0]);}},
  }, { console:quiet, fetch:async(...args)=>{calls.fetch.push(args);if(opts.fetch)return opts.fetch(...args);throw new Error('No fetch mock configured');} });
  async function invoke(route, body = {}, extra = {}) {
    const response = { statusCode:200, headers:{},body:null,
      set(k,v){if(typeof k==='object')Object.assign(this.headers,k);else this.headers[k]=v;return this;},
      status(code){this.statusCode=code;return this;},
      json(value){this.body=value;return this;},end(value){this.body=value;return this;},
    };
    let error;
    const request = {body,account:{id:7,plan:'free'},params:{},id:'unit-request',headers:{},protocol:'https',get:()=>undefined,...extra};
    await routes.get(route)(request,response,(e)=>{error=e;});
    if(error)throw error;
    return response;
  }
  return {api, calls, invoke, data};
}
module.exports = { fixture };
