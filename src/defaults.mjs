import { kstTime } from './time.mjs'

// 소담식당 기본 상태. 초기 샘플 예약·통화·주문은 넣지 않는다(실제 KAT 전화 예약과 섞이지 않게).
export function defaultState(now = new Date()) {
  return {
    schema: 1,
    shop: '소담식당',
    open: '11:00',
    close: '21:00',
    capacity: 12,
    menu: '들깨 칼국수 11,000원, 수육 한 접시 25,000원, 만두 8,000원',
    parking: '건물 지하에 2시간 무료로 주차하실 수 있습니다.',
    location: '소담역 2번 출구에서 도보 3분, 소담빌딩 1층입니다.',
    auto: true,
    duration: 90,
    rest: '',
    pause: '',
    until: '',
    last: '21:00',
    holidays: '',
    period: 60,
    interval: 30,
    party: 8,
    extra: '유아 의자는 직원에게 확인해 주세요.',
    tables: [
      { id: 1, seats: 2, name: '1번', pos: 0, group: '창가' },
      { id: 2, seats: 2, name: '2번', pos: 1, group: '창가' },
      { id: 3, seats: 4, name: '3번', pos: 2, group: '' },
      { id: 4, seats: 4, name: '4번', pos: 3, group: '' },
    ],
    book: [],
    calls: [],
    orders: [],
    katEvents: [],
    pendingRecordings: {},
    idempotency: {},
    seq: { bk: 0, call: 0 },
    meta: { schema: 1, seededAt: now.toISOString(), updatedAt: kstTime(now) },
  }
}
