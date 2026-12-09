import 'server-only';
import { randomUUID } from 'node:crypto';
import { interpretarAviso } from '@/lib/evolution/aviso';
import { buscarPaginaHistorico } from '@/lib/evolution/cliente';
import { criarClienteDeServico } from '@/lib/supabase/servico';
export function normalizarHistorico(instancia:string,itens:unknown[]) {
 return itens.map(item=>interpretarAviso({event:'MESSAGES_UPSERT',instance:instancia,data:item},new Date(),true)).flatMap(a=>a.tipo==='mensagem'?[{event_id:a.idDoEvento,sender_jid:a.remetente,push_name:a.nome,body_text:a.texto,occurred_at:a.quando,from_me:a.deMim,media:a.arquivo?{kind:a.arquivo.tipo,mime:a.arquivo.conteudo,size:a.arquivo.tamanho,file_name:a.arquivo.nome,duration:a.arquivo.duracao,voice:a.arquivo.voz}:null}]:[]);
}
export async function recuperarHistoricoEvolution() {
 const db=criarClienteDeServico();if(!db)return;
 const {data:jobs,error}=await db.from('evolution_history_recovery').select('*').eq('status','pending').order('updated_at').limit(2);
 if(error)throw new Error('Não foi possível ler fila de recuperação.');
 for(const job of jobs||[]) {
  // Reserva atômica no banco: só um processo recebe este job; a reserva expira sozinha se ele morrer.
  // A busca na Evolution pode levar até 15s; 90s dá margem sem deixar o chip parado por muito tempo.
  const dono=randomUUID();
  const {data:reserva,error:erroReserva}=await db.rpc('claim_evolution_history_recovery',{p_instance_id:job.instance_id,p_owner:dono,p_lease_seconds:90});
  if(erroReserva)throw new Error('Não foi possível reservar a recuperação de histórico.');
  const tomado=reserva?.job as Record<string,unknown>|undefined;
  if(reserva?.claimed!==true||!tomado)continue;
  const concluir=async(pagina:{next:boolean;status:'pending'|'done'|'partial'|'failed';pendentes?:number;erro?:string|null;synced?:string|null})=>{
   const {data,error:erroConclusao}=await db.rpc('complete_evolution_history_recovery',{
    p_instance_id:job.instance_id,p_owner:dono,p_next:pagina.next,p_status:pagina.status,
    p_pending_identity_count:pagina.pendentes ?? null,p_last_error:pagina.erro ?? null,p_synced_at:pagina.synced ?? null,
   });
   // Perder a reserva (expirou) é seguro: o cursor fica com quem reivindicou depois; nada é sobrescrito.
   if(erroConclusao||data?.completed!==true)return false;
   return true;
  };
  try {
   const {data:inst}=await db.from('instances').select('status,provider_instance_name').eq('id',job.instance_id).maybeSingle();
   if(!inst||inst.status==='revoked'||inst.provider_instance_name!==job.instance_name){
    // Chip voltou (ou foi revogado) durante a reserva: anula a tentativa desta rodada para não
    // gastar o orçamento de novas tentativas numa condição de configuração, e libera a reserva.
    await db.rpc('reset_evolution_history_attempts',{p_instance_id:job.instance_id});
    await concluir({next:false,status:'failed',erro:'instance_unavailable'});continue;
   }
   const pagina=await buscarPaginaHistorico(job.instance_name,Number(tomado.next_page));
   if(!pagina.registros.length && Number(tomado.next_page)===1){
    const desistiu=Number(tomado.attempts)>=11;
    await concluir({next:false,status:desistiu?'failed':'pending',pendentes:Number(tomado.pending_identity_count||0),erro:'waiting_provider_history'});
    if(!desistiu)await new Promise(resolve=>setTimeout(resolve,20000));
    continue;
   }
   const mensagens=normalizarHistorico(job.instance_name,pagina.registros);
   const {data:aliases,error:erroAliases}=await db.from('whatsapp_lid_aliases').select('lid,phone_jid').eq('instance_id',job.instance_id);
   if(erroAliases)throw new Error('Falha ao ler identidades verificadas.');
   const mapa=new Map((aliases||[]).map(a=>[a.lid,a.phone_jid]));
   for(const mensagem of mensagens)mensagem.sender_jid=mapa.get(mensagem.sender_jid) || mensagem.sender_jid;

   const {error:erroNomes}=await db.rpc('refresh_evolution_history_names',{p_instance_name:job.instance_name,p_token_sha256:job.token_sha256,p_messages:mensagens});
   if(erroNomes)throw new Error('Falha ao atualizar nomes.');
   const pendentes=(Number(tomado.pending_identity_count) || 0)+mensagens.filter(m=>m.sender_jid.endsWith('@lid')).length;
   const {data:enfileirado,error:falha}=await db.rpc('enqueue_evolution_history',{p_instance_name:job.instance_name,p_token_sha256:job.token_sha256,p_messages:mensagens});
   if(falha||enfileirado?.result==='unauthorized')throw new Error('Falha ao preservar página.');
   // enqueue_evolution_history é idempotente por event_id; se a reserva expirou no meio, repetir a página
   // não duplica mensagens, e o cursor só avança com a reserva válida.
   await concluir({next:true,status:pagina.ultima?(pendentes?'partial':'done'):'pending',pendentes,synced:pagina.ultima?new Date().toISOString():null});
  } catch {
   await concluir({next:false,status:Number(tomado.attempts)>=4?'failed':'pending',erro:'provider_or_storage_error'});
  }
 }
 await db.rpc('process_evolution_history_queue',{p_limit:100});
}

/** Worker exclusivo de histórico: não executa campanhas nem atendimento ao vivo. */
export async function continuarHistoricoEvolution() {
 const db=criarClienteDeServico();if(!db)return;
 const inicio=Date.now();
 for(let volta=0;volta<20 && Date.now()-inicio<30000;volta++) {
  await recuperarHistoricoEvolution();
  const [{count:a},{count:b}]=await Promise.all([
   db.from('evolution_history_recovery').select('instance_id',{head:true,count:'exact'}).eq('status','pending'),
   db.from('evolution_history_queue').select('id',{head:true,count:'exact'}).eq('status','pending')
  ]);
  if(!a&&!b)return;
 }
 const segredo=process.env.CRON_SECRET?.trim();
 const base=(process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.SUPABASE_URL)?.trim();
 if(!segredo||!base)throw new Error('Continuação de histórico sem configuração.');
 const resposta=await fetch(`${base}/functions/v1/evolution-webhook`,{method:'POST',headers:{'x-ienvia-history':segredo},signal:AbortSignal.timeout(10000)});
 if(!resposta.ok)throw new Error('Não foi possível continuar a recuperação; cursor preservado.');
}
