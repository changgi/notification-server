// tests/contactService.test.js
process.env.NODE_ENV = 'test';

// ── 인메모리 DB 목 ──────────────────────────
jest.mock('../src/db/database', () => {
  const Database = require('better-sqlite3');
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE IF NOT EXISTS contacts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id TEXT NOT NULL DEFAULT 'default',
      name TEXT, email TEXT, phone TEXT,
      tags TEXT DEFAULT '[]', variables TEXT DEFAULT '{}',
      email_subscribed INTEGER DEFAULT 1, sms_subscribed INTEGER DEFAULT 1,
      kakao_subscribed INTEGER DEFAULT 1, is_active INTEGER DEFAULT 1,
      created_at DATETIME DEFAULT (datetime('now')),
      updated_at DATETIME DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS contact_groups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id TEXT NOT NULL DEFAULT 'default',
      name TEXT NOT NULL, description TEXT, color TEXT DEFAULT '#6c63ff',
      is_active INTEGER DEFAULT 1,
      created_at DATETIME DEFAULT (datetime('now')),
      updated_at DATETIME DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS contact_group_members (
      group_id INTEGER NOT NULL, contact_id INTEGER NOT NULL,
      added_at DATETIME DEFAULT (datetime('now')),
      PRIMARY KEY (group_id, contact_id)
    );
    CREATE TABLE IF NOT EXISTS contact_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contact_id INTEGER, tenant_id TEXT DEFAULT 'default',
      event TEXT NOT NULL, channel TEXT, log_id INTEGER, detail TEXT,
      created_at DATETIME DEFAULT (datetime('now'))
    );
  `);
  return db;
});

const {
  initContactTables,
  createContact, getContact, listContacts, updateContact, deleteContact,
  setSubscription, createGroup, getGroup, listGroups, deleteGroup,
  addToGroup, removeFromGroup, getGroupMembers,
  importCsv, exportCsv, groupsToRecipients,
} = require('../src/contacts/contactService');

// initContactTables는 이미 목 DB에 테이블이 있으므로 스킵
beforeAll(() => { try { initContactTables(); } catch {} });

// ── 연락처 CRUD ──────────────────────────────
describe('createContact', () => {
  test('이메일로 생성', () => {
    const c = createContact({ email: 'test@example.com', name: '홍길동' });
    expect(c.id).toBeGreaterThan(0);
    expect(c.email).toBe('test@example.com');
    expect(c.name).toBe('홍길동');
    expect(c.tags).toEqual([]);
  });

  test('전화번호로 생성', () => {
    const c = createContact({ phone: '01012345678' });
    expect(c.phone).toBe('01012345678');
  });

  test('태그 + 변수 포함 생성', () => {
    const c = createContact({
      email: 'tagged@example.com',
      tags: ['교육생', '2025'],
      variables: { dept: '정보화담당관' },
    });
    expect(c.tags).toContain('교육생');
    expect(c.variables.dept).toBe('정보화담당관');
  });

  test('email/phone 모두 없으면 에러', () => {
    expect(() => createContact({ name: '오류' })).toThrow('email 또는 phone');
  });
});

describe('getContact / updateContact / deleteContact', () => {
  let id;
  beforeAll(() => { id = createContact({ email: `crud${Date.now()}@test.com`, name: '수정테스트' }).id; });

  test('getContact', () => {
    const c = getContact(id);
    expect(c.name).toBe('수정테스트');
  });

  test('updateContact', () => {
    const updated = updateContact(id, { name: '수정완료', tags: ['updated'] });
    expect(updated.name).toBe('수정완료');
    expect(updated.tags).toContain('updated');
  });

  test('deleteContact → getContact null', () => {
    deleteContact(id);
    expect(getContact(id)).toBeNull();
  });
});

describe('listContacts', () => {
  const tid = 'tenant_list_test';
  beforeAll(() => {
    createContact({ tenantId: tid, email: 'a@list.com', name: '아', tags: ['A'] });
    createContact({ tenantId: tid, email: 'b@list.com', name: '나', tags: ['B'] });
    createContact({ tenantId: tid, phone: '01099999999', smsSubscribed: 0 });
  });

  test('전체 목록', () => {
    const { data, total } = listContacts({ tenantId: tid });
    expect(total).toBe(3);
    expect(data.length).toBe(3);
  });

  test('이름 검색', () => {
    const { data } = listContacts({ tenantId: tid, search: '아' });
    expect(data.every(c => c.name?.includes('아'))).toBe(true);
  });

  test('태그 필터', () => {
    const { data } = listContacts({ tenantId: tid, tag: 'B' });
    expect(data.length).toBe(1);
    expect(data[0].email).toBe('b@list.com');
  });

  test('구독 필터 (sms)', () => {
    const { data } = listContacts({ tenantId: tid, subscribed: 'sms' });
    // smsSubscribed=0인 연락처 제외
    expect(data.every(c => c.sms_subscribed === 1)).toBe(true);
  });
});

describe('setSubscription', () => {
  const tid = 'tenant_sub_test';
  let email;
  beforeAll(() => {
    email = `sub${Date.now()}@test.com`;
    createContact({ tenantId: tid, email });
  });

  test('EMAIL 구독 취소', () => {
    const changed = setSubscription(email, 'EMAIL', false, tid);
    expect(changed).toBe(1);
    const c = listContacts({ tenantId: tid, search: email }).data[0];
    expect(c.email_subscribed).toBe(0);
  });

  test('ALL 구독 재개', () => {
    setSubscription(email, 'ALL', true, tid);
    const c = listContacts({ tenantId: tid, search: email }).data[0];
    expect(c.email_subscribed).toBe(1);
    expect(c.sms_subscribed).toBe(1);
  });
});

// ── 그룹 ─────────────────────────────────────
describe('Group CRUD', () => {
  const tid = 'tenant_group_test';
  let groupId, c1, c2;

  beforeAll(() => {
    const g = createGroup({ tenantId: tid, name: '테스트 그룹', color: '#ff0000' });
    groupId  = g.id;
    c1 = createContact({ tenantId: tid, email: `g1_${Date.now()}@t.com` });
    c2 = createContact({ tenantId: tid, email: `g2_${Date.now()}@t.com` });
  });

  test('그룹 생성', () => {
    const g = getGroup(groupId);
    expect(g.name).toBe('테스트 그룹');
    expect(g.color).toBe('#ff0000');
  });

  test('listGroups', () => {
    const groups = listGroups(tid);
    expect(groups.some(g => g.id === groupId)).toBe(true);
  });

  test('addToGroup / getGroupMembers', () => {
    addToGroup(groupId, [c1.id, c2.id]);
    const members = getGroupMembers(groupId);
    expect(members.length).toBe(2);
    expect(members.map(m => m.id)).toContain(c1.id);
  });

  test('removeFromGroup', () => {
    removeFromGroup(groupId, [c2.id]);
    const members = getGroupMembers(groupId);
    expect(members.length).toBe(1);
    expect(members[0].id).toBe(c1.id);
  });

  test('deleteGroup', () => {
    deleteGroup(groupId);
    expect(getGroup(groupId)).toBeNull();
    // 멤버도 삭제됨
    expect(getGroupMembers(groupId)).toEqual([]);
  });
});

// ── CSV Import ────────────────────────────────
describe('importCsv', () => {
  const tid = 'tenant_csv_test';

  test('정상 CSV 가져오기', () => {
    const csv = `name,email,phone,tags,dept
홍길동,hong@csv.com,01011111111,교육생;2025,기록관리과
이순신,lee@csv.com,,교육생,`;
    const result = importCsv(csv, tid);
    expect(result.created).toBe(2);
    expect(result.skipped).toBe(0);

    const { data } = listContacts({ tenantId: tid, search: 'hong@csv.com' });
    expect(data[0].tags).toContain('교육생');
    expect(data[0].variables.dept).toBe('기록관리과');
  });

  test('중복 이메일은 skipped', () => {
    const csv = `name,email\n중복,hong@csv.com`;
    const result = importCsv(csv, tid);
    expect(result.skipped).toBe(1);
  });

  test('email/phone 없으면 에러 처리', () => {
    const csv = `name,email\n이름만,`;
    const result = importCsv(csv, tid);
    expect(result.skipped).toBe(1);
    expect(result.errors[0].reason).toMatch(/email 또는 phone/);
  });
});

// ── exportCsv ─────────────────────────────────
describe('exportCsv', () => {
  test('BOM 포함 CSV 문자열 반환', () => {
    const csv = exportCsv('default');
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('email');
  });
});

// ── groupsToRecipients ────────────────────────
describe('groupsToRecipients', () => {
  const tid = 'tenant_gtr_test';
  let gid;

  beforeAll(() => {
    const g = createGroup({ tenantId: tid, name: 'GTR 그룹' });
    gid = g.id;
    const c1 = createContact({ tenantId: tid, email: `gtr1_${Date.now()}@t.com`, name: '갑' });
    const c2 = createContact({ tenantId: tid, email: `gtr2_${Date.now()}@t.com`, name: '을', emailSubscribed: 0 });
    addToGroup(gid, [c1.id, c2.id]);
  });

  test('구독 중인 EMAIL 수신자만 반환', () => {
    const recipients = groupsToRecipients([gid], 'EMAIL');
    expect(recipients.length).toBe(1); // emailSubscribed=0 제외
    expect(recipients[0].variables.name).toBe('갑');
  });
});
