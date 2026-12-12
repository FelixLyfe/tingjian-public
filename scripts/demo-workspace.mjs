import { randomUUID } from 'node:crypto';

// Only the disposable demo creates example records. Go through normal role and version checks.
export async function prepareWorkspace(app, accounts) {
  const headers = { 'x-tingjian-request': '1' };
  function login({ username, password }) {
    return app.inject({ method: 'POST', url: '/api/login', headers, payload: { username, password } });
  }
  async function as(account) {
    const session = await login(account);
    const cookie = session.cookies.map((c) => c.name + '=' + c.value).join('; ');
    return async (url, payload) => {
      const response = await app.inject({
        method: payload ? 'POST' : 'GET',
        url,
        headers: { ...headers, cookie },
        payload,
      });
      if (response.statusCode !== 200) throw Error('Could not initialize demo at ' + url);
      return response.json();
    };
  }
  // The main server never registers this route. No passwords are sent to the client.
  app.post('/demo/login', async (req, reply) => {
    const role = req.body?.role;
    if (
      req.headers['x-tingjian-request'] !== '1' ||
      req.headers.origin !== 'http://127.0.0.1:' + req.socket.localPort ||
      typeof role !== 'string' ||
      !Object.hasOwn(accounts, role)
    )
      return reply.code(403).send();
    const result = await login(accounts[role]);
    if (result.statusCode !== 200) return reply.code(result.statusCode).send();
    reply.header('cache-control', 'no-store').header('set-cookie', result.headers['set-cookie']);
    return { ok: true };
  });
  const product = await as(accounts.product);
  const tech = await as(accounts.technical);
  await product('/api/sync', {});
  const rows = (await product('/api/feedback')).items;
  const cases = [
    ['demo-006', 'P2'],
    [
      'demo-007',
      'P1',
      '多人编辑冲突',
      '编辑冲突时未保留本地版本',
      '保留冲突副本',
      '重放两人同时编辑的场景，核对两个版本能否分别恢复。',
    ],
    [
      'demo-008',
      'P2',
      '批量归档效率',
      '逐条归档增加了项目收尾的操作次数',
      '支持批量归档文档',
      '选择多篇文档，检查归档数量以及撤销后的位置。',
    ],
    [
      'demo-009',
      'P2',
      '移动端图片预览',
      '原图加载完成前缺少占位预览',
      '优先加载缩略图',
      '在弱网下打开含多张图片的文档，检查首屏预览。',
    ],
  ];
  for (const [key, severity, title, hypothesis, action, verification] of cases) {
    const { id, content } = rows.find((row) => row.recordId === key);
    const demandId = randomUUID();
    const path = '/api/feedback/' + id;
    const g = await product(path + '/governance', {
      operationId: randomUUID(),
      revision: 1,
      version: 0,
      reason: '',
      demand: {
        id: demandId,
        text: content,
        evidence: content,
        category: '功能与体验',
        severity,
        owner: 'product',
        notes: '',
      },
    });
    if (!title) continue;
    const theme = await product('/api/themes', {
      operationId: randomUUID(),
      feedbackId: id,
      revision: 1,
      title,
      hypothesis,
      owner: 'product',
      confirmed: true,
    });
    await product(path + '/attribution', {
      operationId: randomUUID(),
      revision: 1,
      version: g.version,
      demandId,
      themeId: theme.id,
      themeVersion: theme.version,
      reason: '',
    });
    const updated = await product('/api/themes/' + theme.id);
    const now = Date.now();
    const item = await product('/api/improvements', {
      operationId: randomUUID(),
      themes: [{ id: theme.id, version: updated.version }],
      title: action,
      description: rows.find((row) => row.id === id).content,
      owner: 'technical',
      plannedStart: now - 86400000,
      expectedAt: now + 2 * 86400000,
      verification,
    });
    if (key === 'demo-008') continue;
    const url = '/api/improvements/' + item.id;
    const active = await tech(url + '/transition', {
      operationId: randomUUID(),
      version: item.version,
      action: 'confirm-plan',
      accepted: true,
    });
    if (key === 'demo-009')
      await tech(url + '/verification', {
        operationId: randomUUID(),
        version: active.version,
        action: 'submit',
        releaseVersion: 'v1.2.0',
        releasedAt: now - 3600000,
        evidence: '弱网场景回放 · 示例记录 09',
        verification,
        verifier: 'product',
        windowStart: now - 1800000,
        windowEnd: now + 86400000,
      });
  }
  await product('/api/logout', {});
  await tech('/api/logout', {});
}
