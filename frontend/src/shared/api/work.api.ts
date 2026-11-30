import { request } from './client'

export interface ProfessionView { code:string; name:string; level:number; exp:number }
/** Госкрафт: рецепт некупленного цеха, делается из своего сырья. */
export interface GovCraftRecipe { id:string; name:string; minutes:number; output:{name:string;amount:number;uses?:number|null}; inputs:{code:string;name:string;need:number;have:number}[]; tool:{code:string;name:string}|null; requiredLevel:number; reason:string|null; quantities?:number[]; maxQuantity?:number }
export interface ProductionObjectView {
  id:string; code:string; name:string; requiredProfessionCode:string; requiredProfessionLevel:number
  shiftDurationMinutes:number; baseSalary:number; baseProductionExp:number; producesResourceCode:string|null
  producesResourceName:string|null; outputAmountMin:number; outputAmountMax:number; locked:boolean; toolAvailable:boolean; requiredToolName?:string|null; equipment:{code:string;name:string;tier:number;requiredToolTier:number}|null; profession:ProfessionView&{learned:boolean}
  craft?:GovCraftRecipe[]|null
  /** Какой уровень какой профессии открывает объект. */
  admission?:{professionCode:string;professionName:string;requiredLevel:number;currentLevel:number}|null
  /** Ставка, которую платят: у частного завода её задаёт владелец. */
  offeredSalary?:number
  /** Цех ещё у государства: цена и что он выпускает. */
  forSaleUsd?:number|null
  products?:string[]
  /** Частный завод: чей он и хватит ли в кассе на зарплату. */
  employer?:{nickname:string|null;isMe:boolean;canPay:boolean}|null
}
/** До какого момента идёт отдых после смены; пусто — можно работать. */
export type RestUntil = string | null
export interface WorkShiftView {
  id:string; status:string; startedAt:string; endsAt:string; baseSalary:number; professionCode:string
  profession:ProfessionView|null; isReady:boolean; remainingSeconds:number; productionObject:{name:string;code:string}; toolInstance:{id:string;usesLeft:number|null;template:{name:string;toolTier:number|null}}|null
}
export const workApi={
 objects:()=>request<{restUntil?:RestUntil;hpGate?:{need:number;have:number}|null;items:ProductionObjectView[];professions:ProfessionView[];daily:{shiftsUsedToday:number;shiftsLimit:number;contractShifts?:number;minutesUsedToday?:number;minutesLimit?:number}}>('/api/work/objects'),
 current:()=>request<{restUntil?:RestUntil;shift:WorkShiftView|null;daily:{shiftsUsedToday:number;shiftsLimit:number;contractShifts?:number;minutesUsedToday?:number;minutesLimit?:number}}>('/api/work/shifts/current'),
 start:(productionObjectId:string,recipeId?:string,quantity=1)=>request<{shift:WorkShiftView;profession:ProfessionView}>('/api/work/shifts/start',{method:'POST',body:recipeId?{productionObjectId,recipeId,...(quantity>1?{quantity}:{})}:{productionObjectId}}),
 claim:(shiftId:string)=>request<{salary:number;professionCode:string;professionExpGain:number;professionExp:number;professionLevel:number;resourceReward:{code:string;amount:number}|null;toolUse:{itemId:string;usesLeft:number}|null;crafted?:{kind:'resource'|'item';name:string;amount:number}|null}>(`/api/work/shifts/${shiftId}/claim`,{method:'POST',headers:{'Idempotency-Key':crypto.randomUUID()}}),
 cancel:(shiftId:string)=>request<{cancelled:boolean}>(`/api/work/shifts/${shiftId}/cancel`,{method:'POST'}),
}
