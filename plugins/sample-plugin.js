// plugins/sample-plugin.js
// Notification Server 샘플 플러그인
'use strict';

const express = require('express');

module.exports = {
  // 초기화 — context: PluginContext, config: 플러그인 설정
  init(ctx, config) {
    ctx.log('info', '샘플 플러그인 초기화');

    // 커스텀 라우트 등록
    const router = express.Router();
    router.get('/hello', (req, res) => {
      res.json({ message: 'Hello from Sample Plugin!', config });
    });
    ctx.registerRoute('', router);

    // 이벤트 구독
    ctx.onEvent('send.success', async (payload) => {
      ctx.log('info', `발송 성공: ${payload.channel} → ${payload.recipient}`);
    });
  },

  destroy() {
    console.log('샘플 플러그인 종료');
  },
};
