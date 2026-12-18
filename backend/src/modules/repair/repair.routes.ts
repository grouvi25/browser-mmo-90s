import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify'
import { authenticate } from '../../shared/security/auth-middleware'
import { CharactersRepository } from '../characters/characters.repository'
import { AppError } from '../../shared/errors/app-error'
import { TerritoriesService } from '../territories/territories.service'
import { ErrorCode } from '../../shared/errors/error-codes'
import { ItemsRepository } from '../items/item-instance.repository'
import { calcRepairCost } from '../stats/stats.formulas'
import { withTransaction } from '../../shared/db/transaction'
import { audit } from '../../shared/logger/audit-logger'
import { z } from 'zod'
import { EconomyService } from '../economy/economy.service'
import { ResourcesService } from '../resources/resources.service'
import { needsRepairParts, repairPartsCode, splitRepairParts } from './repair.formulas'
import { BalanceConfig } from '../../config/balance.config'
import type { Prisma } from '@prisma/client'
import { prisma } from '../../shared/db/prisma'
import { PrivateShopsService } from '../private-shops/private-shops.service'
import { upgradePriceBase, type UpgradeBaseTemplate } from '../upgrades/upgrades.price-base'

const PreviewSchema = z.object({ itemInstanceId: z.string().uuid() })
const CommitSchema = z.object({ itemInstanceId: z.string().uuid() })

/**
 * От какой цены считать ремонт (№225): своя repairBasePrice, иначе та же база,
 * что у улучшения. У вещей за доллары (Бита, вещи ЦУМа и Берёзки) рублёвая
 * priceBase условная, 99 999 ₽, поэтому берётся цена госаналога.
 */
async function repairBasePrice(db: Prisma.TransactionClient | typeof prisma, template: UpgradeBaseTemplate & { repairBasePrice: number | null }) {
  return template.repairBasePrice ?? await upgradePriceBase(db, template)
}

function quoteRepair(item: { durabilityMax: number; durabilityCurrent: number; quality: Parameters<typeof calcRepairCost>[2]; upgradeLevel: number }, basePrice: number, discount: number) {
  return calcRepairCost(
    basePrice,
    item.durabilityMax - item.durabilityCurrent,
    item.quality,
    item.upgradeLevel,
    discount,
  )
}

type RepairItem = { durabilityMax: number; durabilityCurrent: number; upgradeLevel: number; template: { itemTier: number; repairResourceCode: string | null } }

/** Ремкомплекты на ремонт: сколько целых и сколько рублей за неполный (№222). */
async function repairParts(db: Prisma.TransactionClient | typeof prisma, item: RepairItem) {
  if (!needsRepairParts(item.template.itemTier, item.upgradeLevel)) return null
  const code = repairPartsCode(item.template.repairResourceCode)
  const resource = await db.resourceTemplate.findUnique({ where: { code } })
  if (!resource || !resource.isActive || !resource.isRepairMaterial) throw AppError.internal(`Repair resource misconfigured: ${code}`)
  // Цена неполного комплекта: самая дешёвая лавка, где он продаётся, иначе базовая.
  const shop = await db.privateShopItem.findFirst({ where: { resourceTemplateId: resource.id, isActive: true }, orderBy: { price: 'asc' }, select: { price: true } })
  const split = splitRepairParts(item.durabilityMax - item.durabilityCurrent, item.durabilityMax, item.template.itemTier, item.upgradeLevel,
    shop?.price ?? resource.basePrice, BalanceConfig.repair.partsFractionInRub)
  return { code, resource, ...split }
}

async function repairPartsPreview(characterId: string, item: Awaited<ReturnType<typeof ItemsRepository.findInstanceById>>) {
  const none = { needsParts: false, requiredParts: [] as { resourceCode: string; resourceName: string; amount: number; available: number; enough: boolean }[], partsEnough: true, partsRub: 0 }
  if (!item) return none
  const parts = await repairParts(prisma, item)
  if (!parts) return none
  if (parts.kits === 0) return { ...none, partsRub: parts.rub }
  const stack = await prisma.resourceStack.findUnique({ where: { characterId_resourceTemplateId: { characterId, resourceTemplateId: parts.resource.id } } })
  const available = Math.max(0, (stack?.amount ?? 0) - (stack?.reservedAmount ?? 0))
  const requiredParts = [{ resourceCode: parts.code, resourceName: parts.resource.name, amount: parts.kits, available, enough: available >= parts.kits }]
  return { needsParts: true, requiredParts, partsEnough: requiredParts.every(part => part.enough), partsRub: parts.rub }
}

/** Где купить детали для ремонта: считаем по витринам лавок, а не списком в коде. */
async function partShops(templates: { id: string; code: string }[]) {
  const out = new Map<string, { shopCode: string; shopName: string; price: number }[]>()
  if (templates.length === 0) return out
  const [rows, shops] = await Promise.all([
    prisma.privateShopItem.findMany({
      where: { resourceTemplateId: { in: templates.map(t => t.id) }, isActive: true },
      select: { shopCode: true, price: true, resourceTemplateId: true },
      orderBy: { price: 'asc' },
    }),
    PrivateShopsService.listShops(),
  ])
  for (const row of rows) {
    const code = templates.find(t => t.id === row.resourceTemplateId)?.code
    if (!code) continue
    out.set(code, [...(out.get(code) ?? []), { shopCode: row.shopCode, shopName: shops.find(s => s.code === row.shopCode)?.name ?? row.shopCode, price: row.price }])
  }
  return out
}

export async function repairRoutes(fastify: FastifyInstance): Promise<void> {

  // GET /api/repair/items — list repairable items
  fastify.get('/items', { preHandler: authenticate },
    async (req: FastifyRequest, reply: FastifyReply) => {
      const char = await CharactersRepository.findByUserId(req.authUser.userId)
      if (!char) throw new AppError(ErrorCode.CHARACTER_NOT_FOUND, 'Персонаж не найден', 404)

      // Скидка Гаражей действует на все три расчёта цены в этом файле:
      // список, предпросмотр и само списание. Показать одну сумму, а
      // списать другую — худшее, что тут можно сделать.
      const repairDiscount = (await TerritoriesService.bonusesForCharacter(char.id)).REPAIR_COST ?? 0
      const items = await ItemsRepository.findByOwner(char.id)
      const repairable = items.filter(i =>
        i.durabilityCurrent < i.durabilityMax &&
        i.status !== 'DELETED' &&
        i.template.isSellable  // repairable check
      )
      const previews = await Promise.all(repairable.map(i => repairPartsPreview(char.id, i)))
      const bases = await Promise.all(repairable.map(i => repairBasePrice(prisma, i.template)))
      const codes = [...new Set(previews.map(p => p.requiredParts[0]?.resourceCode).filter((c): c is string => !!c))]
      const templates = codes.length ? await prisma.resourceTemplate.findMany({ where: { code: { in: codes } }, select: { id: true, code: true } }) : []
      const sold = await partShops(templates)
      return reply.send(repairable.map((i, index) => {
        const parts = previews[index]
        const part = parts.requiredParts[0]
        return {
          ...i,
          repairCost: quoteRepair(i, bases[index], repairDiscount) + parts.partsRub,
          needsParts: parts.needsParts,
          partsResourceCode: part?.resourceCode ?? null,
          requiredPartsAmount: part?.amount ?? 0,
          // Обращение №30: писали только цену в рублях, а отказ был из-за детали.
          partsName: part?.resourceName ?? null,
          partsAvailable: part?.available ?? 0,
          partsEnough: parts.partsEnough,
          partsSoldAt: part ? sold.get(part.resourceCode) ?? [] : [],
        }
      }))
    })

  // POST /api/repair/preview
  fastify.post('/preview', { preHandler: authenticate },
    async (req: FastifyRequest, reply: FastifyReply) => {
      const parsed = PreviewSchema.safeParse(req.body)
      if (!parsed.success) return reply.code(422).send({ code: 'GEN_001', message: 'Validation error' })

      const char = await CharactersRepository.findByUserId(req.authUser.userId)
      if (!char) throw new AppError(ErrorCode.CHARACTER_NOT_FOUND, 'Персонаж не найден', 404)

      const item = await ItemsRepository.findInstanceById(parsed.data.itemInstanceId)
      if (!item) throw AppError.notFound('Item', parsed.data.itemInstanceId)
      if (item.ownerId !== char.id) throw new AppError(ErrorCode.REPAIR_ITEM_NOT_OWNED, 'Это не ваша вещь', 403)
      if (item.durabilityCurrent >= item.durabilityMax) {
        throw new AppError(ErrorCode.REPAIR_NOT_NEEDED, 'Вещь целая, ремонт не нужен', 400)
      }

      const lostDur = item.durabilityMax - item.durabilityCurrent
      const discount = (await TerritoriesService.bonusesForCharacter(char.id)).REPAIR_COST ?? 0
      const parts = await repairPartsPreview(char.id, item)
      const cost = quoteRepair(item, await repairBasePrice(prisma, item.template), discount) + parts.partsRub
      return reply.send({
        item,
        durabilityCurrent: item.durabilityCurrent,
        durabilityMax: item.durabilityMax,
        lostDurability: lostDur,
        repairCost: cost,
        canAfford: char.money >= cost,
        characterMoney: char.money,
        itemTier: item.template.itemTier,
        upgradeLevel: item.upgradeLevel,
        ...parts,
        canRepair: char.money >= cost && parts.partsEnough,
      })
    })

  // POST /api/repair/commit
  fastify.post('/commit', { preHandler: authenticate },
    async (req: FastifyRequest, reply: FastifyReply) => {
      const parsed = CommitSchema.safeParse(req.body)
      if (!parsed.success) return reply.code(422).send({ code: 'GEN_001', message: 'Validation error' })

      const result = await withTransaction(async (tx) => {
        const char = await tx.character.findUnique({
          where: { userId: req.authUser.userId },
        })
        if (!char) throw new AppError(ErrorCode.CHARACTER_NOT_FOUND, 'Персонаж не найден', 404)

        const item = await tx.itemInstance.findUnique({
          where: { id: parsed.data.itemInstanceId },
          include: { template: true },
        })
        if (!item) throw AppError.notFound('Item', parsed.data.itemInstanceId)
        if (item.ownerId !== char.id) throw new AppError(ErrorCode.REPAIR_ITEM_NOT_OWNED, 'Это не ваша вещь', 403)
        if (item.durabilityCurrent >= item.durabilityMax) {
          throw new AppError(ErrorCode.REPAIR_NOT_NEEDED, 'Вещь целая, ремонт не нужен', 400)
        }

        const discount = (await TerritoriesService.bonusesForCharacter(char.id)).REPAIR_COST ?? 0
        const parts = await repairParts(tx, item)
        const cost = quoteRepair(item, await repairBasePrice(tx, item.template), discount) + (parts?.rub ?? 0)
        let partsSpent: { resourceCode: string; amount: number } | null = null
        if (parts && parts.kits > 0) {
          const { code, resource, kits: amount } = parts
          // Причина отказа словами (обращение №59): детали могли быть заняты
          // в начатой смене госцеха, и ремонт падал непонятной ошибкой.
          const stack = await tx.resourceStack.findUnique({ where: { characterId_resourceTemplateId: { characterId: char.id, resourceTemplateId: resource.id } } })
          const have = stack?.amount ?? 0
          const free = have - (stack?.reservedAmount ?? 0)
          if (free < amount) {
            throw new AppError(ErrorCode.RES_INSUFFICIENT,
              `Не хватает «${resource.name}»: нужно ${amount}, свободно ${Math.max(0, free)}` + (have > free ? `, ещё ${have - free} заняты в начатой смене или на рынке` : ''), 409)
          }
          await ResourcesService.consume(tx, { characterId: char.id, resourceTemplateId: resource.id, amount, reasonCode: 'REPAIR_USE', refType: 'repair', refId: item.id })
          partsSpent = { resourceCode: code, amount }
        }

        if (char.money < cost) throw new AppError(ErrorCode.INSUFFICIENT_FUNDS, `Не хватает денег на ремонт: нужно ${cost} ₽, у вас ${char.money} ₽`, 400)

        const newBalance = await EconomyService.debit(tx, {
          characterId: char.id, amount: cost, reasonCode: 'REPAIR_COST', refType: 'repair', refId: item.id,
        })
        await tx.itemInstance.update({
          where: { id: item.id },
          data: { durabilityCurrent: item.durabilityMax, status: 'NORMAL' },
        })

        await tx.repairLog.create({
          data: {
            characterId: char.id,
            itemId: item.id,
            cost,
            durabilityBefore: item.durabilityCurrent,
            durabilityAfter: item.durabilityMax,
          },
        })
        await tx.itemLog.create({
          data: {
            itemId: item.id,
            characterId: char.id,
            actionCode: 'REPAIRED',
            details: { cost, durBefore: item.durabilityCurrent, durAfter: item.durabilityMax, partsSpent },
          },
        })

        audit('item.repaired', { characterId: char.id, itemId: item.id, cost })
        return { itemId: item.id, durabilityAfter: item.durabilityMax, cost, partsSpent, newBalance }
      })

      return reply.send(result)
    })
}
