import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {SupervisorDeSessoes} from '../src/sessoes.mjs';
import {abrirFila} from '../src/fila-historico.mjs';
async function cenario(fn){const root=fs.mkdtempSync(path.join(os.tmpdir(),'entrada-respostas-'));const calls=[];const sock={ev:new EventEmitter(),ws:new EventEmitter(),end(){}};const s=new SupervisorDeSessoes({rootDir:root,panelUrl:'https://example.invalid',deviceToken:'test',onLog(){},authFactory:async()=>({state:{creds:{registered:true}},saveCreds:async()=>{}}),versionFactory:async()=>({version:[2,3000,1]}),socketFactory:()=>sock,fetchFn:async(u,o)=>{calls.push({u,body:JSON.parse(o.body)});return new Response(JSON.stringify({result:'accepted',message_id:'real-event-id'}));}});try{await s.iniciarConexao('chip');await fn({root,s,sock,calls});}finally{await s.encerrarTudo();fs.rmSync(root,{recursive:true,force:true});}}
const mensagem=(id,texto)=>({key:{id,remoteJid:'558681638438@s.whatsapp.net',fromMe:false},message: {conversation:texto},messageTimestamp:Math.floor(Date.now()/1000)});
test('resposta automática e resposta manual percorrem a mesma entrada sem filtro de texto',()=>cenario(async({s,sock,calls})=>{
 sock.ev.emit('messages.upsert',{type:'notify',messages:[mensagem('auto','Agradecemos sua mensagem. Estamos fechados.'),mensagem('manual','Bom dia, pode falar.')]});
 await s.escoarHistorico({tipo:'live'});assert.equal(calls.length,2);assert.ok(calls.every(c=>c.body.from_me===false&&c.body.historical===false));assert.equal(s.diagnostico('chip').entradasConfirmadas,2);
}));
test('centenas de arquivos sem sessão não consomem vagas do chip ativo',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'fila-sessao-'));try{
 const f=abrirFila(root);for(let n=0;n<500;n++)f.guardar('antigo-'+n,{instanceId:'revogado',historical:true,msg:JSON.stringify(mensagem('antigo-'+n,'antiga'))});
 f.guardar('atual',{instanceId:'atual',historical:true,msg:JSON.stringify(mensagem('atual','resposta'))});
 const itens=f.listar(2,'history',(_,id)=>id==='atual');assert.equal(itens.length,1);assert.equal(itens[0].valor.instanceId,'atual');assert.equal(f.contagem().history,501);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('stub sem conteúdo fica preservado até notify posterior completar o mesmo evento',()=>cenario(async({s,sock,calls})=>{
 const stub=mensagem('recuperar','');delete stub.message;stub.messageStubType=2;
 sock.ev.emit('messages.upsert',{type:'notify',messages:[stub]});await s.escoarHistorico({tipo:'live'});assert.equal(calls.length,0);assert.equal(s.filaHistorico.contagem().live,1);
 sock.ev.emit('messages.upsert',{type:'notify',messages:[mensagem('recuperar','conteúdo recuperado')]});await s.escoarHistorico({tipo:'live'});
 assert.equal(calls.length,1);assert.equal(calls[0].body.event_id,'recuperar');assert.equal(calls[0].body.body_text,'conteúdo recuperado');assert.equal(s.filaHistorico.contagem().live,0);
}));
test('backoff de identidade não impede outra resposta no mesmo lote',()=>cenario(async({s,sock,calls})=>{
 const lid=mensagem('sem-numero','resposta');lid.key.remoteJid='123456789@lid';
 sock.ev.emit('messages.upsert',{type:'notify',messages:[lid,mensagem('normal','oi')]});await s.escoarHistorico({tipo:'live'});assert.equal(calls.length,1);assert.equal(s.filaHistorico.contagem().live,1);
}));
test('diagnóstico de stanza não expõe número, texto ou segredo e ignora grupos',()=>cenario(async({s,sock})=>{
 sock.ws.emit('CB:message',{attrs:{from:'558681638438@s.whatsapp.net',id:'SEGREDO'},content:'CONTEUDO-PRIVADO'});
 sock.ws.emit('CB:message',{attrs:{from:'123456@g.us'}});
 const d=s.diagnostico('chip');assert.equal(d.stanzasIndividuais,1);assert.ok(d.ultimaStanzaEm);const json=JSON.stringify(d);for(const secret of ['558681638438','SEGREDO','CONTEUDO-PRIVADO'])assert.ok(!json.includes(secret));
}));
