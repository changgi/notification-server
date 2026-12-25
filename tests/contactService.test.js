// tests/contactService.test.js
// 연락처·그룹 서비스 단위 테스트 (address + channel 모델). 실제 스키마를 쓴다.
const svc = require('../src/contacts/contactService');

beforeAll(() => svc.initContactTables());

describe('upsertContact', () => {
  test('새 연락처를 만든다', () => {
    const c = svc.upsertContact({ address: 'hong@test.com', channel: 'EMAIL', name: '홍길동', variables: { dept: '기록' } });
    expect(c.id).toBeGreaterThan(0);
    expect(c.channel).toBe('EMAIL');
    expect(c.variables).toEqual({ dept: '기록' });
    expect(c.is_active).toBe(1);
  });

  test('주소는 소문자로, 채널은 대문자로 정규화한다', () => {
    const c = svc.upsertContact({ address: 'Kim@Test.COM', channel: 'email' });
    expect(c.address).toBe('kim@test.com');
    expect(c.channel).toBe('EMAIL');
  });

  test('같은 테넌트·주소·채널이면 새로 만들지 않고 갱신한다', () => {
    const a = svc.upsertContact({ address: 'dup@test.com', name: '처음' });
    const b = svc.upsertContact({ address: 'DUP@test.com', name: '나중', variables: { v: 1 } });
    expect(b.id).toBe(a.id);
    expect(b.name).toBe('나중');
    expect(b.variables).toEqual({ v: 1 });
  });

  test('같은 주소라도 채널이 다르면 별개다', () => {
    const sms = svc.upsertContact({ address: '01012345678', channel: 'SMS' });
    const kakao = svc.upsertContact({ address: '01012345678', channel: 'KAKAO' });
    expect(kakao.id).not.toBe(sms.id);
  });

  test('같은 주소라도 테넌트가 다르면 별개다', () => {
    const a = svc.upsertContact({ tenantId: 't1', address: 'same@test.com' });
    const b = svc.upsertContact({ tenantId: 't2', address: 'same@test.com' });
    expect(b.id).not.toBe(a.id);
  });

  test('address 가 없으면 에러', () => {
    expect(() => svc.upsertContact({ name: '이름만' })).toThrow('address 필수');
  });
});

describe('getContact / listContacts', () => {
  test('없는 ID 는 null', () => {
    expect(svc.getContact(999999)).toBeNull();
  });

  test('테넌트별로 격리된다', () => {
    const r = svc.listContacts({ tenantId: 't1' });
    expect(r.pagination.total).toBe(1);
    expect(r.data[0].address).toBe('same@test.com');
  });

  test('채널 필터', () => {
    const r = svc.listContacts({ channel: 'sms' });
    expect(r.data.length).toBe(1);
    expect(r.data.every(c => c.channel === 'SMS')).toBe(true);
  });

  test('주소·이름 검색', () => {
    expect(svc.listContacts({ search: '홍길동' }).data.map(c => c.address)).toEqual(['hong@test.com']);
    expect(svc.listContacts({ search: 'kim@' }).data.length).toBe(1);
  });

  test('페이지네이션', () => {
    const r = svc.listContacts({ page: 1, limit: 2 });
    expect(r.data.length).toBe(2);
    expect(r.pagination.totalPages).toBe(Math.ceil(r.pagination.total / 2));
  });

  test('비활성화한 연락처는 active 필터로 걸러진다', () => {
    const c = svc.upsertContact({ address: 'gone@test.com' });
    svc.deactivateContact(c.id);
    expect(svc.getContact(c.id).is_active).toBe(0);
    expect(svc.listContacts({ active: true }).data.some(x => x.id === c.id)).toBe(false);
    expect(svc.listContacts({ active: false }).data.some(x => x.id === c.id)).toBe(true);
  });

  test('비활성 연락처를 다시 저장하면 활성으로 돌아온다', () => {
    const c = svc.upsertContact({ address: 'gone@test.com' });
    expect(c.is_active).toBe(1);
  });
});

describe('importContactsCsv', () => {
  test('address·channel·name 외의 열은 변수로 들어간다', () => {
    const csv = 'address,channel,name,dept\ncsv1@test.com,EMAIL,일번,총무\n01099990001,SMS,이번,기록\n';
    const r = svc.importContactsCsv(csv, { tenantId: 'csv' });
    expect(r).toMatchObject({ imported: 2, skipped: 0 });
    const list = svc.listContacts({ tenantId: 'csv' }).data;
    expect(list.find(c => c.address === 'csv1@test.com').variables).toEqual({ dept: '총무' });
    expect(list.find(c => c.address === '01099990001').channel).toBe('SMS');
  });

  test('recipient 열 이름도 받는다', () => {
    const r = svc.importContactsCsv('recipient,name\ncsv2@test.com,삼번', { tenantId: 'csv' });
    expect(r.imported).toBe(1);
  });

  test('주소가 빈 행은 건너뛴다', () => {
    const r = svc.importContactsCsv('address,name\n,이름만\ncsv3@test.com,사번', { tenantId: 'csv' });
    expect(r).toMatchObject({ imported: 1, skipped: 1 });
  });

  test('address 열이 없으면 에러', () => {
    expect(() => svc.importContactsCsv('email,name\na@test.com,x')).toThrow('address 또는 recipient');
  });

  test('빈 CSV 는 에러', () => {
    expect(() => svc.importContactsCsv('  \n ')).toThrow('비어');
  });
});

describe('그룹', () => {
  let group, a, b, sms;
  beforeAll(() => {
    group = svc.createGroup({ tenantId: 'g', name: '교육 대상자', description: '2026 과정' });
    a = svc.upsertContact({ tenantId: 'g', address: 'ga@test.com', name: '가' });
    b = svc.upsertContact({ tenantId: 'g', address: 'gb@test.com', name: '나' });
    sms = svc.upsertContact({ tenantId: 'g', address: '01011112222', channel: 'SMS' });
  });

  test('이름 없이 만들면 에러, 같은 테넌트에서 이름이 겹치면 에러', () => {
    expect(() => svc.createGroup({ tenantId: 'g' })).toThrow('name 필수');
    expect(() => svc.createGroup({ tenantId: 'g', name: '교육 대상자' })).toThrow();
  });

  test('멤버를 추가하면 member_count 에 반영된다 (중복 추가는 무시)', () => {
    svc.addContactsToGroup(group.id, [a.id, b.id, sms.id]);
    svc.addContactsToGroup(group.id, [a.id]);
    expect(svc.listGroups('g').find(x => x.id === group.id).member_count).toBe(3);
  });

  test('getGroupRecipients 는 활성 멤버만 돌려준다', () => {
    svc.deactivateContact(b.id);
    const r = svc.getGroupRecipients(group.id);
    expect(r.map(x => x.recipient).sort()).toEqual(['01011112222', 'ga@test.com']);
  });

  test('groupsToRecipients 는 채널로 거르고 그룹 간 중복을 없앤다', () => {
    const g2 = svc.createGroup({ tenantId: 'g', name: '두 번째 그룹' });
    svc.addContactsToGroup(g2.id, [a.id]);
    expect(svc.groupsToRecipients([group.id, g2.id], 'EMAIL').map(x => x.recipient)).toEqual(['ga@test.com']);
    expect(svc.groupsToRecipients([group.id, g2.id], 'SMS').map(x => x.recipient)).toEqual(['01011112222']);
  });

  test('멤버 제거', () => {
    svc.removeContactFromGroup(group.id, a.id);
    expect(svc.getGroupRecipients(group.id).map(x => x.recipient)).toEqual(['01011112222']);
  });

  test('그룹을 지우면 멤버 연결도 사라지고 연락처는 남는다', () => {
    svc.deleteGroup(group.id);
    expect(svc.listGroups('g').some(x => x.id === group.id)).toBe(false);
    expect(svc.getGroupRecipients(group.id)).toEqual([]);
    expect(svc.getContact(sms.id)).not.toBeNull();
  });
});
