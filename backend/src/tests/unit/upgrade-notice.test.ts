import { describe, expect, it } from 'vitest'
import { NOTICE_RULES } from '../../modules/chat/notices.hook'

// №189 (Mayday 21.11): строка в чате после Кузницы.
describe('строка в чате после улучшения', () => {
  const rule = NOTICE_RULES.find(r => r.url === '/api/upgrades/commit')!
  it('неудача не пишется как улучшение', () => {
    expect(rule.text({}, { success: false, pointsGain: 0 })).toBe('Улучшение не удалось, ресурсы потрачены.')
  })
  it('новые очки напоминают разложить их', () => {
    expect(rule.text({}, { success: true, pointsGain: 20 })).toBe('Вы улучшили вещь: +20 очков, разложите их на Складе.')
    expect(rule.text({}, { success: true })).toBe('Вы улучшили вещь.')
  })
})
