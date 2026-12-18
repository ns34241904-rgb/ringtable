import { kstDate, kstTime, ymdAdd, stamp } from './time.mjs'

// 원본 ui/app.js의 초기 데모 상태(소담식당)를 그대로 옮긴 기본값.
export function defaultState(now = new Date()) {
  const today = kstDate(now)
  const tomorrow = ymdAdd(today, 1)

  const book = [
    { id: 'bk_sample_1', name: '김하늘', date: today, time: '12:00', num: 2, status: '확정', src: '전화', ids: [1], duration: 90 },
    { id: 'bk_sample_2', name: '이서준', date: today, time: '17:30', num: 4, status: '확정', src: '전화', ids: [3], duration: 90 },
    { id: 'bk_sample_3', name: '박지우', date: today, time: '19:00', num: 3, status: '확정', src: '전화', ids: [3], duration: 90 },
    { id: 'bk_sample_4', name: '최유진', date: tomorrow, time: '12:30', num: 2, status: '확정', src: '전화', ids: [1], duration: 90 },
    { id: 'bk_sample_5', name: '정수현', date: tomorrow, time: '18:00', num: 4, status: '확정', src: '전화', ids: [3], duration: 90 },
  ]

  const rawCalls = [
    ['예약 접수', '10:40', '김하늘 · 오늘 12시 2명 예약', false],
    ['주차 문의', '10:24', '지하 주차장과 무료 이용 시간 안내', false],
    ['메뉴 문의', '10:12', '칼국수 가격 안내', false],
    ['영업시간 문의', '09:55', '영업시간 안내', false],
    ['예약 접수', '09:36', '이서준 · 오늘 17시 30분 4명 예약', false],
    ['민원 문의', '09:15', '직원 상담 요청', true],
  ]
  const calls = rawCalls.map(([title, time, summary, follow], i) => ({
    id: `call_sample_${i + 1}`,
    title, date: today, time, summary, follow,
    review: false,
    ts: stamp(today, time),
  }))

  return {
    schema: 1,
    shop: '소담식당',
    open: '11:00',
    close: '21:00',
    capacity: 12,
    menu: '들깨 칼국수 11,000원, 수육 한 접시 25,000원, 만두 8,000원',
    parking: '건물 지하에 2시간 무료로 주차하실 수 있습니다.',
    location: '소담역 2번 출구에서 도보 3분, 소담빌딩 1층입니다.',
    hello: '안녕하세요. {매장명} 전화 매니저입니다. 무엇을 도와드릴까요?',
    voice: false,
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
    mode: '모든 전화',
    from: '12:00',
    to: '14:00',
    delay: 15,
    enabled: true,
    tables: [
      { id: 1, seats: 2, name: '1번', pos: 0, group: '창가' },
      { id: 2, seats: 2, name: '2번', pos: 1, group: '창가' },
      { id: 3, seats: 4, name: '3번', pos: 2, group: '' },
      { id: 4, seats: 4, name: '4번', pos: 3, group: '' },
    ],
    book,
    calls,
    orders: [],
    katEvents: [],
    pendingRecordings: {},
    idempotency: {},
    seq: { bk: 0, call: 0 },
    meta: { schema: 1, seededAt: now.toISOString(), updatedAt: kstTime(now) },
  }
}
