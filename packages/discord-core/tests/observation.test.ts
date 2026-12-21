import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readGuild, type Reader } from '../src/observe.ts'
import {
  bindObservation, compareObservation, parseBindings, parseObservation, prepareObservation, serializeBindings, type Bindings,
} from '../src/observation.ts'
import { planChanges, rehearse } from '../src/reconcile.ts'
import { schema } from '../src/schema.ts'

const guildId = '123456789012345670'
const bot = '123456789012345671'
const role = '123456789012345672'
const parent = '123456789012345673'
const channel = '123456789012345674'
const member = '123456789012345675'
const managed = '123456789012345676'
const config = schema.parse({ version: 1, server: {name:'Draft', description:''},
  roles:[{id:'helper', name:'Helper'}], categories:[{
    id:'category', name:'Team', access:'standard', roles:[],
    channels:[{id:'chat',name:'chat',type:'text',slowmode:0,nsfw:false}],
  }] })
const selected: Bindings = { version:1,kind:'discord-bindings',guildId,links:[
  { resourceId:'helper',discordId:role },{ resourceId:'category',discordId:parent },{ resourceId:'chat',discordId:channel },
] }
function fixture() {
  const calls:string[] = []
  const user = { id:bot, bot:true, email:'private' }
  const guild = { id:guildId, name:'Test server', approximate_member_count:23, owner_id:member, roles:[
    { id:guildId, name:'@everyone', position:0, managed:false },
    { id:role, name:'Helper', position:1, managed:false },
    { id:managed, name:'Integration', position:2, managed:true },
  ] }
  type Rule = { id:string, type:number, allow:string, deny:string }
  const channels = [
    {guild_id:guildId,id:channel,name:'chat',type:0,position:1,parent_id:parent,rate_limit_per_user:0,nsfw:false,
      permission_overwrites:[] as Rule[],last_message_id:'private'},
    {guild_id:guildId,id:parent,name:'Team',type:4,position:0,permission_overwrites:[] as Rule[]},
  ]
  const reader: Reader = { async get(route,options) {
    calls.push(route)
    if (route === '/users/@me') return user
    if (route === '/guilds/'+guildId) {
      assert.equal(options?.query?.get('with_counts'),'true')
      return guild
    }
    if (route === '/guilds/'+guildId+'/channels') return channels
    throw Error('Unexpected read')
  } }
  return {calls,user,guild,channels,reader}
}

test('limited GETs strip unrelated fields and replace member identifiers in overwrites',async()=>{
  const { reader,calls,channels } = fixture()
  for (const id of [guildId,role,bot,member]) channels[0].permission_overwrites.push({
    id,type:id===bot||id===member?1:0,allow:'1024',deny:'0',
  })
  const data = await readGuild(reader,guildId)
  assert.deepEqual(calls,['/users/@me','/guilds/'+guildId,'/guilds/'+guildId+'/channels'])
  assert.deepEqual(data.state.roles.map(r=>r.id),[managed,role])
  assert.equal(data.approximateMembers,23)
  assert.deepEqual(data.state.channels[1].permission_overwrites?.map(rule=>rule.id),['offline-guild',role,'offline-bot','member-1'])
  const text = JSON.stringify(data)
  for(const secret of [member,bot,'private','owner_id','last_message_id']) assert.ok(!text.includes(secret))
  assert.deepEqual(parseObservation(text),data)
})

test('links preserve identity across renames and normalize Discord defaults without adopting same names',async()=>{
  const data = await readGuild(fixture().reader,guildId)
  assert.equal((await compareObservation(config,data,{...selected,links:[]})).blocked,true)
  const plan = await compareObservation(config,data,selected)
  assert.deepEqual(plan.changes,[])
  assert.deepEqual(plan.unmanaged.map(item=>item.id),[managed])
  const draft = structuredClone(config)
  draft.categories[0].channels[0].name='new-name'
  draft.categories[0].channels[0].slowmode=5
  assert.deepEqual((await compareObservation(draft,data,selected)).changes.map(c=>c.action),['rename','settings'])
  assert.equal(data.state.roles[1].resourceId,undefined)
  assert.deepEqual(data.state.channels[1].settings,{})
})

test('reviewed links survive export, rename and move through a clean rehearsal', async () => {
  const { channels, reader } = fixture()
  const extra = '123456789012345677'
  channels.push({ ...channels[0], id: extra, name: 'unrelated' })
  const observation = await readGuild(reader, guildId)
  const draft = structuredClone(config)
  const [chat] = draft.categories[0].channels.splice(0, 1)
  draft.categories.push({
    id: 'destination', name: 'Destination', access: 'standard', roles: [],
    channels: [{ ...chat, name: 'renamed' }],
  })
  const before = structuredClone({ draft, observation, selected })
  const exported = serializeBindings(selected)
  const links = parseBindings(exported)
  assert.deepEqual(links, selected)
  assert.equal(serializeBindings(links), exported)
  assert.throws(() => serializeBindings({ ...selected, guildId: 'invalid' }), /bindings file/)

  const state = prepareObservation(draft, observation, links)
  const baseline = structuredClone(state)
  const plan = await planChanges(draft, state)
  assert.deepEqual(plan, await compareObservation(draft, observation, selected))
  assert.deepEqual(plan.changes.filter(c => c.resourceId === 'chat').map(c => c.action), ['rename', 'move'])
  const result = await rehearse(draft, state)
  assert.deepEqual(result.plan, plan)
  assert.equal(result.remaining, 0)
  const moved = result.state.channels.find(c => c.resourceId === 'chat')
  const destination = result.state.channels.find(c => c.resourceId === 'destination')
  assert.ok(moved && destination)
  assert.equal(moved.id, channel)
  assert.equal(moved.name, 'renamed')
  assert.equal(moved.parent_id, destination.id)
  assert.deepEqual(result.state.channels.find(c => c.id === extra), state.channels.find(c => c.id === extra))
  assert.deepEqual(result.state.roles.find(r => r.id === managed), state.roles.find(r => r.id === managed))
  assert.deepEqual(state, baseline)
  assert.deepEqual({ draft, observation, selected }, before)
  assert.deepEqual(links, selected)
})

test('ambiguous unbound names block rehearsal and duplicate links fail in either direction', async () => {
  const { channels, reader } = fixture()
  const second = '123456789012345678'
  channels.push({ ...channels[0], id: second })
  const data = await readGuild(reader, guildId)
  const state = prepareObservation(config, data, { ...selected, links: selected.links.slice(0, 2) })
  const plan = await planChanges(config, state)
  assert.equal(plan.blocked, true)
  assert.deepEqual(plan.changes.map(c => [c.resourceId, c.action]), [['chat', 'conflict']])
  assert.deepEqual(plan.changes[0].before, [channel, second])
  await assert.rejects(rehearse(config, state), /blocked/)

  const draft = structuredClone(config)
  draft.categories[0].channels.push({ id: 'other', name: 'other', type: 'text' })
  for (const duplicate of [{ resourceId: 'other', discordId: channel }, { resourceId: 'chat', discordId: second }]) {
    assert.throws(() => prepareObservation(draft, data, { ...selected, links: [...selected.links, duplicate] }), /duplicate/)
  }
})

test('unknown, repeated, managed, mismatched and embedded links fail closed',async()=>{
  const data = await readGuild(fixture().reader,guildId)
  const links = selected.links
  for(const change of [{guildId:member},{links:[...links,links[0]]},
    {links:[{resourceId:'helper',discordId:managed}]},{links:[{resourceId:'missing',discordId:role}]},
    {links:[{resourceId:'category',discordId:channel}]},{links:[{resourceId:'chat',discordId:member}]}]) {
    assert.throws(()=>bindObservation(config,data,{...selected,...change}))
    assert.throws(()=>prepareObservation(config,data,{...selected,...change}))
  }
  assert.throws(()=>parseBindings('{"version":1,'+JSON.stringify(selected).slice(1)),/Duplicate/)
  data.state.roles[0].resourceId='helper'
  assert.throws(()=>parseObservation(JSON.stringify(data)),/identity/)
})

test('refuse wrong account, wrong guild, unsafe channels and partial or malformed data',async()=>{
  const wrong = fixture()
  wrong.user.bot=false
  await assert.rejects(readGuild(wrong.reader,guildId),/bot account/)
  assert.equal(wrong.calls.length,1)
  const other = fixture()
  other.guild.id=member
  await assert.rejects(readGuild(other.reader,guildId),/server ID/)
  assert.equal(other.calls.length,2)
  for(const patch of [{guild_id:member},{type:16},{id:role},{permission_overwrites:undefined},
    {parent_id:member},{permission_overwrites:[{id:member,type:0,allow:'0',deny:'1'}]}]){
    const f=fixture()
    Object.assign(f.channels[0],patch)
    await assert.rejects(readGuild(f.reader,guildId))
  }
  await assert.rejects(readGuild({get:async()=>{throw Error('private response')}},guildId),
    (e:Error)=>!e.message.includes('private response') && e.message.includes('Discord read failed'))
})
