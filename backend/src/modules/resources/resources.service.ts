import type { Prisma, ResourceLogReason } from '@prisma/client'
import { prisma } from '../../shared/db/prisma'
import { AppError } from '../../shared/errors/app-error'
import { ErrorCode } from '../../shared/errors/error-codes'
import { EconomyService } from '../economy/economy.service'
import { withIdempotency } from '../../shared/db/idempotency'
import { BalanceConfig } from '../../config/balance.config'
import { assertResourceStackInvariant, availableResourceAmount, calcGovernmentResourceEcoExp, calcGovernmentResourcePayout, calcResourceWeight, canReserveResource } from './resources.formulas'

async function logResource(tx: Prisma.TransactionClient, params: {
  characterId: string; resourceTemplateId: string; amountDelta: number; balanceAfter: number
  reasonCode: ResourceLogReason; refType?: string; refId?: string
}) {
  await tx.resourceLog.create({ data: params })
}

/** Больше за один раз не продать (и проверка маршрута, и поле на складе). */
export const SELL_MAX = 10_000

export const ResourcesService = {
  async list(characterId: string) {
    const stacks = await prisma.resourceStack.findMany({
      // Дима 16.11: того, чего нет, не показываем: пустые строки после продажи и крафта висели с нулём.
      where: { characterId, amount: { gt: 0 } }, include: { template: true }, orderBy: { template: { tier: 'asc' } },
    })
    const totalWeight = stacks.reduce((sum, stack) => sum + calcResourceWeight(stack.amount, stack.template.weight), 0)
    // Дима 01.12: продажа со склада количеством — экран считает выручку той же ставкой, что сервер.
    return { items: stacks.map(stack => ({ ...stack, availableAmount: availableResourceAmount(stack.amount, stack.reservedAmount) })), totalWeight, sellRate: BalanceConfig.economy.resources.governmentPayoutRate, sellMax: SELL_MAX }
  },

  async add(tx: Prisma.TransactionClient, params: {
    characterId: string; resourceTemplateId: string; amount: number; reasonCode: ResourceLogReason; refType?: string; refId?: string
  }) {
    if (!Number.isInteger(params.amount) || params.amount <= 0) throw new AppError(ErrorCode.RES_INVALID_AMOUNT, 'Invalid resource amount', 422)
    const stack = await tx.resourceStack.upsert({
      where: { characterId_resourceTemplateId: { characterId: params.characterId, resourceTemplateId: params.resourceTemplateId } },
      update: { amount: { increment: params.amount } },
      create: { characterId: params.characterId, resourceTemplateId: params.resourceTemplateId, amount: params.amount },
    })
    await logResource(tx, {
      characterId: params.characterId,
      resourceTemplateId: params.resourceTemplateId,
      amountDelta: params.amount,
      balanceAfter: stack.amount,
      reasonCode: params.reasonCode,
      refType: params.refType,
      refId: params.refId,
    })
    return stack
  },

  async consume(tx: Prisma.TransactionClient, params: {
    characterId: string; resourceTemplateId: string; amount: number; reasonCode: ResourceLogReason; refType?: string; refId?: string
  }) {
    if (!Number.isInteger(params.amount) || params.amount <= 0) throw new AppError(ErrorCode.RES_INVALID_AMOUNT, 'Invalid resource amount', 422)
    const changed = await tx.resourceStack.updateMany({
      where: { characterId: params.characterId, resourceTemplateId: params.resourceTemplateId, amount: { gte: params.amount } },
      data: { amount: { decrement: params.amount } },
    })
    if (changed.count !== 1) throw new AppError(ErrorCode.RES_INSUFFICIENT, 'Insufficient resources', 409)
    const stack = await tx.resourceStack.findUniqueOrThrow({
      where: { characterId_resourceTemplateId: { characterId: params.characterId, resourceTemplateId: params.resourceTemplateId } },
    })
    if (stack.amount < stack.reservedAmount) throw new AppError(ErrorCode.RES_INVARIANT, 'Reserved resource invariant violated', 409)
    await logResource(tx, {
      characterId: params.characterId,
      resourceTemplateId: params.resourceTemplateId,
      amountDelta: -params.amount,
      balanceAfter: stack.amount,
      reasonCode: params.reasonCode,
      refType: params.refType,
      refId: params.refId,
    })
    return stack
  },

  async reserve(tx: Prisma.TransactionClient, characterId: string, resourceTemplateId: string, amount: number) {
    const stack = await tx.resourceStack.findUnique({ where: { characterId_resourceTemplateId: { characterId, resourceTemplateId } } })
    if (!stack || !canReserveResource(stack.amount, stack.reservedAmount, amount)) {
      throw new AppError(ErrorCode.RES_RESERVED, 'Insufficient available resources', 409)
    }
    const updated = await tx.resourceStack.update({
      where: { characterId_resourceTemplateId: { characterId, resourceTemplateId } },
      data: { reservedAmount: { increment: amount } },
    })
    assertResourceStackInvariant(updated.amount, updated.reservedAmount)
    return updated
  },

  async release(tx: Prisma.TransactionClient, characterId: string, resourceTemplateId: string, amount: number) {
    const changed = await tx.resourceStack.updateMany({
      where: { characterId, resourceTemplateId, reservedAmount: { gte: amount } },
      data: { reservedAmount: { decrement: amount } },
    })
    if (changed.count !== 1) throw new AppError(ErrorCode.RES_INVARIANT, 'Invalid resource release', 409)
    return tx.resourceStack.findUniqueOrThrow({ where: { characterId_resourceTemplateId: { characterId, resourceTemplateId } } })
  },

  async sell(characterId: string, resourceCode: string, amount: number, idempotencyKey: string) {
    return withIdempotency({ characterId, scope: 'resources.sell', key: idempotencyKey, execute: async tx => {
      const template = await tx.resourceTemplate.findUnique({ where: { code: resourceCode } })
      if (!template?.isActive) throw new AppError(ErrorCode.RES_NOT_FOUND, 'Resource is not available', 404)
      const stack = await tx.resourceStack.findUnique({
        where: { characterId_resourceTemplateId: { characterId, resourceTemplateId: template.id } },
      })
      if (!stack || stack.amount - stack.reservedAmount < amount) throw new AppError(ErrorCode.RES_RESERVED, 'Insufficient available resources', 409)
      const payout = calcGovernmentResourcePayout(amount, template.basePrice)
      await this.consume(tx, { characterId, resourceTemplateId: template.id, amount, reasonCode: 'GOVERNMENT_SELL', refType: 'resource' })
      const newBalance = await EconomyService.credit(tx, { characterId, amount: payout, reasonCode: 'RESOURCE_SELL', refType: 'resource', refId: template.id })
      const ecoExpGain = calcGovernmentResourceEcoExp(amount, template.basePrice)
      const economy = await EconomyService.grantEconomicExp(tx, characterId, ecoExpGain)
      return { resourceCode, amount, payout, newBalance, ecoExpGain, ...economy }
    }})
  },
}
