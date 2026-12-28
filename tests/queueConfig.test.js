// tests/queueConfig.test.js
// Redis 사용 가능 여부 판정. 서버가 뜬 직후 요청이 동시에 들어와도 판정이 한 번만, 올바르게 이루어져야 한다.
jest.mock('bull');
jest.mock('ioredis');

function load(client) {
  let mod;
  jest.isolateModules(() => {
    require('ioredis').mockImplementation(() => client);   // 격리된 모듈 묶음 안의 ioredis 를 바꾼다
    mod = require('../src/queue/queueConfig');
  });
  return mod;
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// 실제 ioredis 처럼, 접속 중에 connect() 를 다시 부르면 오류를 낸다
function fakeClient({ connectMs = 30, fail = false } = {}) {
  let state = 'wait';
  const client = {
    on: jest.fn(),
    connect: jest.fn(async () => {
      if (state !== 'wait') throw new Error('Redis is already connecting/connected');
      state = 'connecting';
      await sleep(connectMs);
      if (fail) { state = 'end'; throw new Error('ECONNREFUSED'); }
      state = 'ready';
    }),
    ping: jest.fn(async () => { if (state !== 'ready') throw new Error('not ready'); return 'PONG'; }),
  };
  return client;
}

test('접속이 끝나기 전에 동시에 물어도 모두 "사용 가능"으로 답하고, 접속은 한 번만 한다', async () => {
  const client = fakeClient();
  const { isRedisAvailable } = load(client);
  const answers = await Promise.all([isRedisAvailable(), isRedisAvailable(), isRedisAvailable()]);
  expect(answers).toEqual([true, true, true]);
  expect(client.connect).toHaveBeenCalledTimes(1);
  expect(await isRedisAvailable()).toBe(true);     // 이후에도 그대로
});

test('Redis 가 없으면 모두 "없음"으로 답한다', async () => {
  const client = fakeClient({ fail: true });
  const { isRedisAvailable } = load(client);
  expect(await Promise.all([isRedisAvailable(), isRedisAvailable()])).toEqual([false, false]);
  expect(client.connect).toHaveBeenCalledTimes(1);
});
