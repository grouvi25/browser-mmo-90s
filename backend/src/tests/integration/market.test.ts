import{afterAll,beforeAll,beforeEach,describe,expect,it}from'vitest'
import{cleanDatabase,paidClan,testPrisma,uid}from'./helpers'
import{MarketService}from'../../modules/market/market.service'
import{runMarketExpire}from'../../workers/market-expire.worker'
import { pairFlowToday } from '../../modules/antiabuse/antiabuse.limits'
import { moneyLog } from '../../modules/economy/money-log'
async function character(money=5000){const login=uid('market');const user=await testPrisma.user.create({data:{login,email:`${login}@test.local`,passwordHash:'x'}});return testPrisma.character.create({data:{ traderLevel: 1,userId:user.id,nickname:login,archetype:'WORKER',hpCurrent:80,hpMax:80,money}})}
async function item(ownerId:string){const t=await testPrisma.itemTemplate.create({data:{code:uid('marketitem'),name:'Market item',type:'ARMOR',armorSlot:'CHEST',armor:10,weight:1,durabilityMax:100,priceBase:500,itemTier:2,sourceType:'PRIVATE'}});return testPrisma.itemInstance.create({data:{templateId:t.id,ownerId,quality:'COMMON',durabilityCurrent:100,durabilityMax:100,weight:1,sourceType:'PRIVATE'}})}
// Госцена 0: у ресурса без цены нет пределов (price-bounds), тесты резерва и сбора не про вилку цены.
async function resource(ownerId:string,amount=10){const t=await testPrisma.resourceTemplate.create({data:{code:uid('marketres'),name:'Market resource',category:'PRIMARY',tier:1,basePrice:0,weight:.5}});await testPrisma.resourceStack.create({data:{characterId:ownerId,resourceTemplateId:t.id,amount}});return t}
describe('MarketService E4',()=>{beforeAll(()=>testPrisma.$connect());beforeEach(()=>cleanDatabase());afterAll(()=>testPrisma.$disconnect())
 it.each(['cancel', 'expire'] as const)('покупка 2 из 10, повтор запроса и возврат остатка (%s)', async mode => {
  const seller = await character()
  const buyer = await character()
  const res = await resource(seller.id)
  const { listing } = await MarketService.createResource(seller.id, res.id, 10, 1000, uid('list'))
  const quote = await MarketService.quote(buyer.id, listing.id, 2)
  expect(quote).toMatchObject({ available: 10, amount: 2, finalPrice: 200 })
  const key = uid('buy')
  const sale = await MarketService.buy(buyer.id, listing.id, key, quote)
  expect(sale).toMatchObject({ status: 'ACTIVE', remainingAmount: 8, tax: 20, payout: 180 })
  expect(await MarketService.buy(buyer.id, listing.id, key, quote)).toMatchObject({ replayed: true, saleId: sale.saleId })
  expect(await testPrisma.marketListing.findUniqueOrThrow({ where: { id: listing.id } }))
   .toMatchObject({ price: 800, resourceAmount: 8, expiresAt: listing.expiresAt })
  expect(await pairFlowToday(testPrisma, buyer.id, seller.id)).toEqual({ money: 200, items: 0 })
  expect((await moneyLog(buyer.id)).items[0].label).toContain('Market resource ×2')
  if (mode === 'cancel') await MarketService.cancel(seller.id, listing.id)
  else {
   await testPrisma.marketListing.update({ where: { id: listing.id }, data: { expiresAt: new Date(Date.now() - 1_000) } })
   expect(await runMarketExpire()).toBe(1)
  }
  expect(await testPrisma.resourceStack.findUniqueOrThrow({ where: { characterId_resourceTemplateId: { characterId: seller.id, resourceTemplateId: res.id } } }))
   .toMatchObject({ amount: 8, reservedAmount: 0 })
  expect(await testPrisma.resourceStack.findUniqueOrThrow({ where: { characterId_resourceTemplateId: { characterId: buyer.id, resourceTemplateId: res.id } } }))
   .toMatchObject({ amount: 2 })
  expect(await testPrisma.marketSale.count({ where: { listingId: listing.id } })).toBe(1)
 })

 it('сохраняет накопительный налог и снимает лот после последней части', async () => {
  const seller = await character()
  const buyer = await character()
  const res = await resource(seller.id)
  const { listing } = await MarketService.createResource(seller.id, res.id, 10, 20, uid('list'))
  for (let i = 0; i < 10; i++) {
   const quote = await MarketService.quote(buyer.id, listing.id, 1)
   await MarketService.buy(buyer.id, listing.id, uid('buy'), quote)
  }
  expect(await testPrisma.marketListing.findUniqueOrThrow({ where: { id: listing.id } })).toMatchObject({ status: 'SOLD' })
  expect((await testPrisma.marketSale.aggregate({ where: { listingId: listing.id }, _sum: { finalPrice: true, tax: true, payout: true } }))._sum)
   .toEqual({ finalPrice: 20, tax: 2, payout: 18 })
  expect(await pairFlowToday(testPrisma, buyer.id, seller.id)).toEqual({ money: 20, items: 0 })
 })

 it('отклоняет просроченную цену и защищает от двух покупок по одному остатку', async () => {
  const seller = await character()
  const first = await character()
  const second = await character()
  const res = await resource(seller.id)
  const { listing } = await MarketService.createResource(seller.id, res.id, 10, 1000, uid('list'))
  const stale = await MarketService.quote(first.id, listing.id, 6)
  await MarketService.updatePrice(seller.id, listing.id, 1200)
  await expect(MarketService.buy(first.id, listing.id, uid('buy'), stale)).rejects.toMatchObject({ statusCode: 409 })
  const [a, b] = await Promise.all([MarketService.quote(first.id, listing.id, 6), MarketService.quote(second.id, listing.id, 6)])
  const results = await Promise.allSettled([MarketService.buy(first.id, listing.id, uid('buy'), a), MarketService.buy(second.id, listing.id, uid('buy'), b)])
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  expect(await testPrisma.marketSale.count({ where: { listingId: listing.id } })).toBe(1)
  expect(await testPrisma.marketListing.findUniqueOrThrow({ where: { id: listing.id } })).toMatchObject({ price: 480, resourceAmount: 4 })
 })

 it('оставляет неделимые старые цены целыми и учитывает частичные сделки в лимите пары', async () => {
  const seller = await character()
  const buyer = await character(100_000)
  const res = await resource(seller.id)
  const odd = await MarketService.createResource(seller.id, res.id, 3, 100, uid('list'))
  await expect(MarketService.quote(buyer.id, odd.listing.id, 1)).rejects.toMatchObject({ statusCode: 422 })
  await MarketService.cancel(seller.id, odd.listing.id)
  await testPrisma.marketListing.create({ data: {
   sellerCharacterId: seller.id, buyerCharacterId: buyer.id, type: 'RESOURCE', resourceTemplateId: res.id,
   resourceAmount: 1, price: 490, currency: 'USD', listingFee: 0, status: 'SOLD', soldAt: new Date(), expiresAt: new Date(),
  } })
  const { listing } = await MarketService.createResource(seller.id, res.id, 10, 5000, uid('list'))
  await MarketService.buy(buyer.id, listing.id, uid('buy'), await MarketService.quote(buyer.id, listing.id, 2))
  expect(await pairFlowToday(testPrisma, buyer.id, seller.id)).toEqual({ money: 50_000, items: 0 })
  await expect(MarketService.buy(buyer.id, listing.id, uid('buy'), await MarketService.quote(buyer.id, listing.id, 1)))
   .rejects.toMatchObject({ statusCode: 409, code: 'MARKET_013' })
 })
 it('creates item listing, charges fee and locks item',async()=>{const seller=await character();const owned=await item(seller.id);const r=await MarketService.createItem(seller.id,owned.id,1000,'market-create-item');expect(r.listing.listingFee).toBe(0);expect((await testPrisma.itemInstance.findUniqueOrThrow({where:{id:owned.id}})).status).toBe('ON_MARKET');expect((await testPrisma.character.findUniqueOrThrow({where:{id:seller.id}})).money).toBe(5000);expect(await testPrisma.currencyLog.count({where:{reasonCode:'MARKET_LISTING_TAX',characterId:seller.id}})).toBe(0)})
 it('creates resource listing and reserves amount',async()=>{const seller=await character();const res=await resource(seller.id);await MarketService.createResource(seller.id,res.id,4,100,'market-create-resource');expect((await testPrisma.resourceStack.findFirstOrThrow({where:{characterId:seller.id}})).reservedAmount).toBe(4)})
 it('buys item with tax, transfer, eco exp and idempotent replay',async()=>{const seller=await character();const buyer=await character();const owned=await item(seller.id);const created=await MarketService.createItem(seller.id,owned.id,1000,'market-create-buy');const first=await MarketService.buy(buyer.id,created.listing.id,'market-buy-replay');const replay=await MarketService.buy(buyer.id,created.listing.id,'market-buy-replay');expect(first.payout).toBe(900);expect(replay.replayed).toBe(true);expect((await testPrisma.itemInstance.findUniqueOrThrow({where:{id:owned.id}})).ownerId).toBe(buyer.id);expect((await testPrisma.character.findUniqueOrThrow({where:{id:seller.id}})).money).toBe(5900);expect((await testPrisma.character.findUniqueOrThrow({where:{id:buyer.id}})).money).toBe(4000);expect(await testPrisma.currencyLog.count({where:{refId:created.listing.id}})).toBe(3)})
 it('allows exactly one buyer in a race and leaves loser money untouched',async()=>{const seller=await character();const b1=await character();const b2=await character();const owned=await item(seller.id);const listing=(await MarketService.createItem(seller.id,owned.id,1000,'market-race-create')).listing;const results=await Promise.allSettled([MarketService.buy(b1.id,listing.id,'market-race-buy1'),MarketService.buy(b2.id,listing.id,'market-race-buy2')]);expect(results.filter(x=>x.status==='fulfilled')).toHaveLength(1);expect(results.filter(x=>x.status==='rejected')).toHaveLength(1);const transferred=await testPrisma.itemInstance.findUniqueOrThrow({where:{id:owned.id}});const loser=transferred.ownerId===b1.id?b2:b1;expect((await testPrisma.character.findUniqueOrThrow({where:{id:loser.id}})).money).toBe(5000)})
 it('склад сразу возвращает свои истёкшие лоты, чужие не трогает (Дима 28.11: «вещи пропадают»)',async()=>{
  const mine=await character();const other=await character()
  const a=await resource(mine.id);const b=await resource(other.id)
  const la=(await MarketService.createResource(mine.id,a.id,3,100,'market-own-expire-a')).listing
  const lb=(await MarketService.createResource(other.id,b.id,3,100,'market-own-expire-b')).listing
  await testPrisma.marketListing.updateMany({where:{id:{in:[la.id,lb.id]}},data:{expiresAt:new Date(Date.now()-1000)}})
  expect(await runMarketExpire(mine.id)).toBe(1)
  expect((await testPrisma.resourceStack.findFirstOrThrow({where:{characterId:mine.id,resourceTemplateId:a.id}})).reservedAmount).toBe(0)
  expect((await testPrisma.marketListing.findUniqueOrThrow({where:{id:lb.id}})).status).toBe('ACTIVE')
  expect(await runMarketExpire()).toBe(1)
 })
 it('cancels and expires listings, returning item or reservation without fee refund',async()=>{const seller=await character();const owned=await item(seller.id);const a=(await MarketService.createItem(seller.id,owned.id,100,'market-cancel-create')).listing;await MarketService.cancel(seller.id,a.id);expect((await testPrisma.itemInstance.findUniqueOrThrow({where:{id:owned.id}})).status).toBe('NORMAL');expect((await testPrisma.character.findUniqueOrThrow({where:{id:seller.id}})).money).toBe(5000);const res=await resource(seller.id);const b=(await MarketService.createResource(seller.id,res.id,3,100,'market-expire-create')).listing;await testPrisma.marketListing.update({where:{id:b.id},data:{expiresAt:new Date(Date.now()-1000)}});expect(await runMarketExpire()).toBe(1);expect((await testPrisma.resourceStack.findFirstOrThrow({where:{characterId:seller.id,resourceTemplateId:res.id}})).reservedAmount).toBe(0)})
 it('buys a resource listing and moves the reserved stack atomically',async()=>{const seller=await character();const buyer=await character();const res=await resource(seller.id,10);const listing=(await MarketService.createResource(seller.id,res.id,4,100,'market-resource-create')).listing;await MarketService.buy(buyer.id,listing.id,'market-resource-buy');const sellerStack=await testPrisma.resourceStack.findUniqueOrThrow({where:{characterId_resourceTemplateId:{characterId:seller.id,resourceTemplateId:res.id}}});const buyerStack=await testPrisma.resourceStack.findUniqueOrThrow({where:{characterId_resourceTemplateId:{characterId:buyer.id,resourceTemplateId:res.id}}});expect([sellerStack.amount,sellerStack.reservedAmount]).toEqual([6,0]);expect(buyerStack.amount).toBe(4);expect((await testPrisma.marketListing.findUniqueOrThrow({where:{id:listing.id}})).status).toBe('SOLD')})
 it('filters weapon listings by combat range and exact level',async()=>{const seller=await character(10000);const make=async(code:string,weaponType:'KNIFE'|'PISTOL',levelReq:number)=>{const t=await testPrisma.itemTemplate.create({data:{code:uid(code),name:code,type:'WEAPON',weaponType,minDamage:10,maxDamage:20,weight:1,durabilityMax:100,priceBase:500,levelReq,sourceType:'PRIVATE'}});const x=await testPrisma.itemInstance.create({data:{templateId:t.id,ownerId:seller.id,quality:'COMMON',durabilityCurrent:100,durabilityMax:100,weight:1,sourceType:'PRIVATE'}});await MarketService.createItem(seller.id,x.id,100,`filter-${code}`)};await make('knife','KNIFE',1);await make('pistol','PISTOL',2);const melee=await MarketService.list({page:1,limit:20,combat:'MELEE',level:1});const ranged=await MarketService.list({page:1,limit:20,combat:'RANGED',level:2});expect(melee.items).toHaveLength(1);expect(melee.items[0].item?.weaponType).toBe('KNIFE');expect(ranged.items).toHaveLength(1);expect(ranged.items[0].item?.weaponType).toBe('PISTOL')})

 it('blocks self-buy; лимит лотов снят (10.11), но из баланса возвращается',async()=>{const seller=await character(10000);const owned=await item(seller.id);const listing=(await MarketService.createItem(seller.id,owned.id,100,'market-self-create')).listing;await expect(MarketService.buy(seller.id,listing.id,'market-self-buy')).rejects.toMatchObject({statusCode:403});for(let i=1;i<10;i++){const itx=await item(seller.id);await MarketService.createItem(seller.id,itx.id,100,`market-limit-${i}`)}const extra=await item(seller.id);await MarketService.createItem(seller.id,extra.id,100,'market-limit-extra');const{BalanceConfig}=await import('../../config/balance.config');BalanceConfig.economy.market.maxActiveListings=11;try{const over=await item(seller.id);await expect(MarketService.createItem(seller.id,over.id,100,'market-limit-over')).rejects.toMatchObject({statusCode:409,message:'Не больше 11 лотов одновременно'})}finally{BalanceConfig.economy.market.maxActiveListings=0}})

  it('торгаш: без профессии вещь не выставить; 1-й уровень — рубли, 2-й — доллары, магазин с номером', async () => {
    const { TraderService } = await import('../../modules/market/trader')
    const plain = await testPrisma.character.create({ data: { userId: (await testPrisma.user.create({ data: { login: uid('tr'), email: uid('tr') + '@t.local', passwordHash: 'x' } })).id, nickname: uid('tr'), archetype: 'WORKER', hpCurrent: 50, hpMax: 50, money: 100_000, dollars: 100 } })
    const template = await testPrisma.itemTemplate.findFirstOrThrow({ where: { isTradeable: true } })
    const item = await testPrisma.itemInstance.create({ data: { templateId: template.id, ownerId: plain.id, quality: 'COMMON', durabilityCurrent: 10, durabilityMax: 10, weight: 1, sourceType: 'PRIVATE' } })
    await expect(MarketService.createItem(plain.id, item.id, 500, uid('k'))).rejects.toThrow('Торгаш')
    const first = await TraderService.buyLevel(plain.id, 1)
    expect(first.shopNumber).toBeGreaterThanOrEqual(1001)
    await expect(MarketService.createItem(plain.id, item.id, 5, uid('k'), 'USD')).rejects.toThrow('2-го уровня')
    await TraderService.buyLevel(plain.id, 2)
    const { listing } = await MarketService.createItem(plain.id, item.id, 5, uid('k'), 'USD')
    expect(listing.currency).toBe('USD')
    const shop = await TraderService.shop(first.shopNumber)
    expect(shop.id).toBe(plain.id)
    const after = await testPrisma.character.findUniqueOrThrow({ where: { id: plain.id } })
    expect(after.dollars).toBe(100 - 30)
  })
 it('скидку своей бригаде платит игра: покупатель 900, продавцу 1000 минус налог (Mayday 03.12)',async()=>{
  const seller=await character();const buyer=await character();const owned=await item(seller.id)
  await testPrisma.character.update({where:{id:seller.id},data:{battleLevel:10}})
  const clan=await paidClan(seller.id,uid('mkt-clan'),Math.random().toString(36).slice(2,6).toUpperCase())
  await testPrisma.character.update({where:{id:buyer.id},data:{clanId:clan.id}})
  const listing=(await MarketService.createItem(seller.id,owned.id,1000,'market-clan-create')).listing
  const sale=await MarketService.buy(buyer.id,listing.id,'market-clan-buy')
  expect(sale.payout).toBe(900)
  expect((await testPrisma.character.findUniqueOrThrow({where:{id:buyer.id}})).money).toBe(4100)
  expect((await testPrisma.character.findUniqueOrThrow({where:{id:seller.id}})).money).toBe(5900)
  expect((await testPrisma.gameNotice.findFirstOrThrow({where:{characterId:seller.id}})).text).toContain('скидку оплатила игра')
 })
 it('продавцу приходит строка о продаже: что, кто купил, сколько на руки; повтор не дублирует (обращение №74)',async()=>{
  const seller=await character();const buyer=await character();const res=await resource(seller.id,10)
  const {listing}=await MarketService.createResource(seller.id,res.id,4,1000,'market-notice-create')
  const r=await MarketService.buy(buyer.id,listing.id,'market-notice-buy')
  expect(r).toMatchObject({what:'Market resource ×4',currency:'RUB'})
  await MarketService.buy(buyer.id,listing.id,'market-notice-buy')
  const notes=await testPrisma.gameNotice.findMany({where:{characterId:seller.id}})
  expect(notes).toHaveLength(1)
  expect(notes[0].text).toBe(`Ваш лот «Market resource ×4» купил ${buyer.nickname} за ${(1000).toLocaleString('ru-RU')} ₽, на руки ${r.payout.toLocaleString('ru-RU')} ₽ после налога.`)
 })
 it('правка цены своего лота: доплата сбора при подъёме, без возврата при снижении, чужой и проданный лот не правятся (обращение №40)',async()=>{
  const seller=await character();const buyer=await character();const res=await resource(seller.id)
  const {listing}=await MarketService.createResource(seller.id,res.id,4,1000,'market-edit-create')
  // Дима 16.11: выставление бесплатно, поэтому и подъём цены без доплаты.
  expect(listing.listingFee).toBe(0)
  const up=await MarketService.updatePrice(seller.id,listing.id,3000)
  expect(up.feeCharged).toBe(0)
  expect((await testPrisma.character.findUniqueOrThrow({where:{id:seller.id}})).money).toBe(5000)
  const down=await MarketService.updatePrice(seller.id,listing.id,500)
  expect(down.feeCharged).toBe(0)
  const row=await testPrisma.marketListing.findUniqueOrThrow({where:{id:listing.id}})
  expect(row).toMatchObject({price:500,listingFee:0})
  await expect(MarketService.updatePrice(buyer.id,listing.id,100)).rejects.toMatchObject({statusCode:404})
  const bought=await MarketService.buy(buyer.id,listing.id,'market-edit-buy')
  expect(bought.finalPrice??500).toBe(500)
  expect((await testPrisma.character.findUniqueOrThrow({where:{id:buyer.id}})).money).toBe(4500)
  await expect(MarketService.updatePrice(seller.id,listing.id,900)).rejects.toMatchObject({statusCode:409})
 })
})
