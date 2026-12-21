import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { schema } from '@reaperdxni/discord-core'
import type { Observation } from '@reaperdxni/discord-core/observation'
import { compareCommand, observeCommand } from '../src/observations.ts'

test('save only a new local capture and reuse reviewed bindings without loading credentials',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'cc-observe-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const guildId='123456789012345678'
  const discordId='123456789012345679'
  let calls=0
  const read=async ():Promise<Observation>=>{
    calls++
    return {version:1,kind:'discord-observation',guildId,name:'Lab',approximateMembers:null,capturedAt:new Date().toISOString(),
      state:{guild:'offline-guild',bot:'offline-bot',roles:[{id:discordId,name:'Guest',managed:false}],channels:[]}}
  }
  for(const args of [[],[guildId,'../secret'],['0','before'],[guildId,'before','--apply']]){
    await assert.rejects(observeCommand(args,dir,read))
  }
  assert.equal(calls,0)
  assert.match(await observeCommand([guildId,'before'],dir,read),/Read-only/)
  const path=join(dir,'observations','before.observation.json')
  const original=readFileSync(path,'utf8')
  await assert.rejects(observeCommand([guildId,'before'],dir,read),/already exists/)
  assert.equal(calls,1)
  const draft=schema.parse({version:1,server:{name:'Example',description:''},roles:[{id:'r',name:'Visitor'}],categories:[]})
  writeFileSync(join(dir,'observations','server.bindings.json'),JSON.stringify({
    version:1,kind:'discord-bindings',guildId,links:[{resourceId:'r',discordId}],
  }))
  assert.match(await compareCommand(['before','server'],draft,dir),/rename role r/)
  assert.match(await compareCommand(['before'],draft,dir),/No reviewed links/)
  await assert.rejects(compareCommand(['../before'],draft,dir))
  assert.equal(readFileSync(path,'utf8'),original)
})
